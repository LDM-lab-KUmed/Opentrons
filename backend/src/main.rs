mod config;
mod models;
mod poller;
mod robot_client;
mod routes;
mod well_mapper;

use std::sync::atomic::AtomicBool;
use std::sync::Arc;

use sqlx::postgres::PgPoolOptions;
use tokio::sync::broadcast;
use tower_http::cors::{Any, CorsLayer};
use tower_http::trace::TraceLayer;
use tracing_subscriber::EnvFilter;

use crate::config::AppConfig;
use crate::poller::{ensure_today_batches, spawn_background_poller, AppState};
use crate::robot_client::RobotClient;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let _ = dotenvy::dotenv();

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| EnvFilter::new("opentrons_backend=info,tower_http=info")),
        )
        .init();

    let config = AppConfig::from_env();
    tracing::info!(
        "Starting Opentrons backend (bind={}, robot={}, commit={})",
        config.bind_addr,
        config.robot_url,
        config.git_commit_hash
    );

    let pool = PgPoolOptions::new()
        .max_connections(10)
        .connect(&config.database_url)
        .await?;

    // Run SQLx migrations automatically on startup
    sqlx::migrate!("./migrations").run(&pool).await?;
    tracing::info!("SQLx migrations applied successfully");

    // Ensure today's KST morning & afternoon batches exist immediately
    ensure_today_batches(&pool, &config).await?;

    let robot = RobotClient::new(config.robot_url.clone(), config.opentrons_version.clone());
    let (events_tx, _) = broadcast::channel(128);

    let state = AppState {
        pool,
        config: config.clone(),
        robot,
        events_tx,
        maintenance_mode: Arc::new(AtomicBool::new(false)),
    };

    spawn_background_poller(state.clone());

    let mut app = routes::build_router(state);

    if let Some(static_dir) = &config.static_dir {
        let index_file = format!("{}/index.html", static_dir.trim_end_matches('/'));
        tracing::info!("Serving frontend SPA from {}", static_dir);
        let serve_dir = tower_http::services::ServeDir::new(static_dir)
            .not_found_service(tower_http::services::ServeFile::new(index_file));
        app = app.fallback_service(serve_dir);
    }

    let app = app
        .layer(CorsLayer::new().allow_origin(Any).allow_methods(Any).allow_headers(Any))
        .layer(TraceLayer::new_for_http());

    let listener = tokio::net::TcpListener::bind(&config.bind_addr).await?;
    tracing::info!("Listening on http://{}", config.bind_addr);
    axum::serve(listener, app).await?;

    Ok(())
}
