mod config;
mod models;
mod plates;
mod poller;
mod robot_client;
mod routes;
mod tips;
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
    if config.admin_pin == "1234" {
        tracing::warn!(
            "ADMIN_PIN is using the default '1234'; set a custom ADMIN_PIN in .env for production use"
        );
    }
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

    let initial_robot_url = if config.robot_url.to_lowercase().contains("mock-robot") {
        config.robot_url.clone()
    } else if let Some(saved) = crate::poller::load_saved_robot_url(&pool).await {
        tracing::info!(
            "Loaded persisted robot_url from DB: {} (env default: {})",
            saved,
            config.robot_url
        );
        saved
    } else {
        config.robot_url.clone()
    };
    let robot = RobotClient::new(initial_robot_url, config.opentrons_version.clone());
    let (events_tx, _) = broadcast::channel(128);

    let state = AppState {
        pool,
        config: config.clone(),
        robot,
        events_tx,
        maintenance_mode: Arc::new(AtomicBool::new(false)),
        run_launch_lock: Arc::new(tokio::sync::Mutex::new(())),
        started_at: chrono::Utc::now(),
    };

    spawn_background_poller(state.clone());

    let app = routes::build_router(state)
        .layer(CorsLayer::new().allow_origin(Any).allow_methods(Any).allow_headers(Any))
        .layer(TraceLayer::new_for_http());

    let listener = tokio::net::TcpListener::bind(&config.bind_addr).await?;
    tracing::info!("Listening on http://{}", config.bind_addr);
    axum::serve(listener, app).await?;

    Ok(())
}
