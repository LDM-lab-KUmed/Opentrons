use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, NaiveDate, NaiveTime, TimeZone, Utc};
use chrono_tz::Asia::Seoul;
use serde_json::{json, Value};
use sqlx::PgPool;
use tokio::sync::broadcast;

use crate::config::AppConfig;
use crate::models::{RunRecord, SseEvent};
use crate::robot_client::RobotClient;

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: AppConfig,
    pub robot: RobotClient,
    pub events_tx: broadcast::Sender<SseEvent>,
    pub maintenance_mode: Arc<AtomicBool>,
}

fn parse_kst_datetime(date: NaiveDate, hhmm: &str, fallback_h: u32, fallback_m: u32) -> DateTime<Utc> {
    let time = NaiveTime::parse_from_str(hhmm, "%H:%M")
        .unwrap_or_else(|_| NaiveTime::from_hms_opt(fallback_h, fallback_m, 0).unwrap());
    let naive_dt = date.and_time(time);
    Seoul
        .from_local_datetime(&naive_dt)
        .single()
        .map(|dt| dt.with_timezone(&Utc))
        .unwrap_or_else(Utc::now)
}

/// Ensures today's KST MORNING_OV and AFTERNOON_FAST batches exist in PostgreSQL.
pub async fn ensure_today_batches(pool: &PgPool, config: &AppConfig) -> Result<NaiveDate, sqlx::Error> {
    let today_kst = Utc::now().with_timezone(&Seoul).date_naive();

    let morning_cutoff = parse_kst_datetime(today_kst, &config.morning_cutoff_time, 10, 0);
    let morning_run = parse_kst_datetime(today_kst, &config.morning_run_time, 10, 30);

    let afternoon_cutoff = parse_kst_datetime(today_kst, &config.afternoon_cutoff_time, 15, 0);
    let afternoon_run = parse_kst_datetime(today_kst, &config.afternoon_run_time, 15, 30);

    sqlx::query(
        r#"
        INSERT INTO batches (batch_date, mode, cutoff_at, scheduled_run_at, gap_policy, status)
        VALUES ($1, 'MORNING_OV', $2, $3, $4, 'open')
        ON CONFLICT (batch_date, mode) DO NOTHING
        "#,
    )
    .bind(today_kst)
    .bind(morning_cutoff)
    .bind(morning_run)
    .bind(&config.default_gap_policy)
    .execute(pool)
    .await?;

    sqlx::query(
        r#"
        INSERT INTO batches (batch_date, mode, cutoff_at, scheduled_run_at, gap_policy, status)
        VALUES ($1, 'AFTERNOON_FAST', $2, $3, $4, 'open')
        ON CONFLICT (batch_date, mode) DO NOTHING
        "#,
    )
    .bind(today_kst)
    .bind(afternoon_cutoff)
    .bind(afternoon_run)
    .bind(&config.default_gap_policy)
    .execute(pool)
    .await?;

    Ok(today_kst)
}

async fn send_webhook(webhook_url: &str, text: &str) {
    let client = reqwest::Client::new();
    // Compatible with Slack (`text`) and Discord (`content`) webhooks
    let payload = json!({
        "text": text,
        "content": text,
    });
    if let Err(err) = client.post(webhook_url).json(&payload).send().await {
        tracing::warn!("failed to send webhook notification: {}", err);
    }
}

pub fn spawn_background_poller(state: AppState) {
    tokio::spawn(async move {
        let mut tick_count: u64 = 0;
        loop {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            tick_count += 1;

            // Every ~60 seconds, ensure today's KST batches exist
            if tick_count % 40 == 1 {
                if let Err(e) = ensure_today_batches(&state.pool, &state.config).await {
                    tracing::warn!("ensure_today_batches error: {}", e);
                }
            }

            let active_runs: Vec<RunRecord> = match sqlx::query_as::<_, RunRecord>(
                r#"
                SELECT id, batch_id, protocol_id, run_mode, assay_type, protocol_name, sample_count,
                       commit_hash, opentrons_run_id, status, triggered_by, checklist_snapshot,
                       error_summary, started_at, ended_at
                FROM runs
                WHERE status IN ('idle', 'running', 'paused', 'awaiting-recovery', 'stop-requested')
                ORDER BY started_at DESC
                "#,
            )
            .fetch_all(&state.pool)
            .await
            {
                Ok(rows) => rows,
                Err(e) => {
                    tracing::error!("poller query active runs failed: {}", e);
                    continue;
                }
            };

            for run in active_runs {
                let remote = match state.robot.get_run(&run.opentrons_run_id).await {
                    Ok(v) => v,
                    Err(e) => {
                        tracing::warn!("poll run {} failed: {}", run.opentrons_run_id, e);
                        continue;
                    }
                };

                let new_status = remote["data"]["status"]
                    .as_str()
                    .unwrap_or(&run.status)
                    .to_string();

                let mut latest_err_summary: Option<String> = run.error_summary.clone();
                let mut all_errors: Vec<Value> = Vec::new();
                if let Some(run_errs) = remote["data"]["errors"].as_array() {
                    all_errors.extend(run_errs.iter().cloned());
                }
                if let Ok(cmd_errors) = state.robot.get_command_errors(&run.opentrons_run_id).await {
                    all_errors.extend(cmd_errors);
                }
                for err_val in all_errors {
                        let err_id = err_val["id"].as_str().unwrap_or("");
                        let err_code = err_val["errorCode"].as_str().map(|s| s.to_string());
                        let err_type = err_val["errorType"].as_str().map(|s| s.to_string());
                        let detail = err_val["detail"]
                            .as_str()
                            .unwrap_or("Unknown robot error")
                            .to_string();

                        let exists: bool = if !err_id.is_empty() {
                            sqlx::query_scalar::<_, bool>(
                                r#"
                                SELECT EXISTS(
                                    SELECT 1 FROM robot_logs
                                    WHERE run_id = $1 AND raw_payload->>'id' = $2
                                )
                                "#,
                            )
                            .bind(run.id)
                            .bind(err_id)
                            .fetch_one(&state.pool)
                            .await
                            .unwrap_or(false)
                        } else {
                            false
                        };

                        if !exists {
                            let _ = sqlx::query(
                                r#"
                                INSERT INTO robot_logs (run_id, log_level, error_code, error_type, detail, raw_payload)
                                VALUES ($1, 'error', $2, $3, $4, $5)
                                "#,
                            )
                            .bind(run.id)
                            .bind(&err_code)
                            .bind(&err_type)
                            .bind(&detail)
                            .bind(&err_val)
                            .execute(&state.pool)
                            .await;

                            latest_err_summary = Some(format!(
                                "[{}] {}: {}",
                                err_code.as_deref().unwrap_or("ERR"),
                                err_type.as_deref().unwrap_or("RobotError"),
                                detail
                            ));

                            let _ = state.events_tx.send(SseEvent {
                                event_type: "robot_error".to_string(),
                                batch_id: run.batch_id,
                                run_id: Some(run.id),
                                status: Some(new_status.clone()),
                                message: latest_err_summary.clone(),
                                timestamp: Utc::now(),
                            });
                        }
                }

                if new_status != run.status || latest_err_summary != run.error_summary {
                    let is_terminal = matches!(
                        new_status.as_str(),
                        "succeeded" | "failed" | "stopped"
                    );
                    let ended_at: Option<DateTime<Utc>> = if is_terminal {
                        Some(Utc::now())
                    } else {
                        None
                    };

                    let _ = sqlx::query(
                        r#"
                        UPDATE runs
                        SET status = $1, error_summary = $2, ended_at = COALESCE($3, ended_at)
                        WHERE id = $4
                        "#,
                    )
                    .bind(&new_status)
                    .bind(&latest_err_summary)
                    .bind(ended_at)
                    .bind(run.id)
                    .execute(&state.pool)
                    .await;

                    if let Some(batch_id) = run.batch_id {
                        let batch_status = match new_status.as_str() {
                            "succeeded" => Some("completed"),
                            "failed" | "stopped" => Some("failed"),
                            "running" | "paused" | "awaiting-recovery" => Some("running"),
                            _ => None,
                        };
                        if let Some(bs) = batch_status {
                            let _ = sqlx::query("UPDATE batches SET status = $1 WHERE id = $2")
                                .bind(bs)
                                .bind(batch_id)
                                .execute(&state.pool)
                                .await;
                        }
                    }

                    let _ = sqlx::query(
                        r#"
                        INSERT INTO robot_logs (run_id, log_level, detail, raw_payload)
                        VALUES ($1, 'info', $2, $3)
                        "#,
                    )
                    .bind(run.id)
                    .bind(format!("Run status changed: {} -> {}", run.status, new_status))
                    .bind(json!({"from": run.status, "to": new_status, "progress": remote["data"]["progress"]}))
                    .execute(&state.pool)
                    .await;

                    let _ = state.events_tx.send(SseEvent {
                        event_type: "run_status".to_string(),
                        batch_id: run.batch_id,
                        run_id: Some(run.id),
                        status: Some(new_status.clone()),
                        message: latest_err_summary.clone(),
                        timestamp: Utc::now(),
                    });

                    if matches!(
                        new_status.as_str(),
                        "succeeded" | "failed" | "paused" | "awaiting-recovery"
                    ) {
                        if let Some(url) = &state.config.webhook_url {
                            let summary = latest_err_summary
                                .as_deref()
                                .unwrap_or("No errors");
                            let msg = format!(
                                "[Opentrons Flex] Run #{} ({} / {}) -> **{}** (Triggered by: {}) | {}",
                                run.id, run.assay_type, run.protocol_name, new_status, run.triggered_by, summary
                            );
                            send_webhook(url, &msg).await;
                        }
                    }
                } else {
                    let progress: &Value = &remote["data"]["progress"];
                    if !progress.is_null() {
                        let _ = state.events_tx.send(SseEvent {
                            event_type: "run_progress".to_string(),
                            batch_id: run.batch_id,
                            run_id: Some(run.id),
                            status: Some(new_status),
                            message: Some(progress.to_string()),
                            timestamp: Utc::now(),
                        });
                    }
                }
            }
        }
    });
}
