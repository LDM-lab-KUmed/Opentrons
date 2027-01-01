use std::collections::HashMap;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, NaiveDate, NaiveTime, TimeZone, Utc};
use chrono_tz::Asia::Seoul;
use serde_json::{json, Value};
use sqlx::PgPool;
use tokio::sync::broadcast;

use crate::config::AppConfig;
use crate::models::{default_total_steps, RunProgressPayload, RunRecord, SseEvent};
use crate::robot_client::RobotClient;

#[derive(Clone)]
pub struct AppState {
    pub pool: PgPool,
    pub config: AppConfig,
    pub robot: RobotClient,
    pub events_tx: broadcast::Sender<SseEvent>,
    pub maintenance_mode: Arc<AtomicBool>,
    pub run_launch_lock: Arc<tokio::sync::Mutex<()>>,
    pub started_at: DateTime<Utc>,
}

fn parse_kst_datetime(date: NaiveDate, hhmm: &str, fallback_h: u32, fallback_m: u32) -> DateTime<Utc> {
    let time = NaiveTime::parse_from_str(hhmm, "%H:%M")
        .unwrap_or_else(|_| NaiveTime::from_hms_opt(fallback_h, fallback_m, 0).unwrap_or(NaiveTime::MIN));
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
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(5))
        .build()
    {
        Ok(c) => c,
        Err(err) => {
            tracing::warn!("failed to build webhook client: {}", err);
            return;
        }
    };
    // Compatible with Slack (`text`) and Discord (`content`) webhooks
    let payload = json!({
        "text": text,
        "content": text,
    });
    if let Err(err) = client.post(webhook_url).json(&payload).send().await {
        tracing::warn!("failed to send webhook notification: {}", err);
    }
}

const MAX_ERRORS_PER_RUN: i64 = 50;
const MAX_PAYLOAD_BYTES: usize = 8192;

/// Unwraps nested `wrappedErrors[0]` when Opentrons wraps a hardware error (e.g. 3003 TipPickupFailed)
/// inside a generic 4000 ExceptionInProtocolError, while preserving the full raw JSON in `raw_payload`.
pub fn extract_root_error(err_val: &Value) -> (Option<String>, Option<String>, String) {
    let mut cur = err_val;
    for _ in 0..4 {
        let code = cur["errorCode"].as_str().unwrap_or("");
        let etype = cur["errorType"].as_str().unwrap_or("");
        let is_wrapper = code == "4000"
            || code.is_empty()
            || etype.eq_ignore_ascii_case("ExceptionInProtocolError")
            || etype.eq_ignore_ascii_case("GeneralError");
        if is_wrapper {
            if let Some(first_wrapped) = cur["wrappedErrors"].as_array().and_then(|arr| arr.first()) {
                cur = first_wrapped;
                continue;
            }
        }
        break;
    }

    let err_code = cur["errorCode"]
        .as_str()
        .or_else(|| err_val["errorCode"].as_str())
        .map(|s| s.to_string());
    let err_type = cur["errorType"]
        .as_str()
        .or_else(|| err_val["errorType"].as_str())
        .map(|s| s.to_string());
    let raw_detail = cur["detail"]
        .as_str()
        .or_else(|| err_val["detail"].as_str())
        .unwrap_or("Unknown robot error");
    let detail: String = raw_detail.chars().take(2000).collect();
    (err_code, err_type, detail)
}

fn bound_error_payload(err_val: &Value, err_id: &str, err_code: &Option<String>, err_type: &Option<String>, detail: &str) -> Value {
    let serialized = serde_json::to_string(err_val).unwrap_or_default();
    if serialized.len() <= MAX_PAYLOAD_BYTES {
        return err_val.clone();
    }
    let truncated_detail: String = detail.chars().take(1500).collect();
    json!({
        "id": err_id,
        "errorCode": err_code,
        "errorType": err_type,
        "detail": truncated_detail,
        "truncated": true,
        "originalBytes": serialized.len(),
    })
}

/// Permanently records any pre-run, protocol analysis, action, or robot communication error in PostgreSQL.
pub async fn record_system_error(
    pool: &PgPool,
    run_id: Option<i64>,
    error_code: &str,
    error_type: &str,
    detail: &str,
    raw_payload: Value,
) {
    let bounded_detail: String = detail.chars().take(2000).collect();
    let _ = sqlx::query(
        r#"
        INSERT INTO robot_logs (run_id, log_level, error_code, error_type, detail, raw_payload)
        VALUES ($1, 'error', $2, $3, $4, $5)
        "#,
    )
    .bind(run_id)
    .bind(error_code)
    .bind(error_type)
    .bind(&bounded_detail)
    .bind(&raw_payload)
    .execute(pool)
    .await;
}

/// Persists all robot run errors (`data.errors`) and command errors (`GET /runs/{id}/commandErrors`) into `robot_logs`.
pub async fn persist_robot_errors(
    state: &AppState,
    run: &RunRecord,
    remote: &Value,
    new_status: &str,
) -> Option<String> {
    let mut latest_err_summary: Option<String> = run.error_summary.clone();
    let mut all_errors: Vec<Value> = Vec::new();
    if let Some(run_errs) = remote["data"]["errors"].as_array() {
        all_errors.extend(run_errs.iter().cloned());
    }
    if new_status != "idle" {
        if let Ok(cmd_errors) = state.robot.get_command_errors(&run.opentrons_run_id).await {
            all_errors.extend(cmd_errors);
        }
    }

    if all_errors.is_empty() {
        return latest_err_summary;
    }

    let mut stored_error_count: i64 = sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM robot_logs WHERE run_id = $1 AND log_level = 'error'",
    )
    .bind(run.id)
    .fetch_one(&state.pool)
    .await
    .unwrap_or(0);

    for err_val in all_errors {
        if stored_error_count >= MAX_ERRORS_PER_RUN {
            break;
        }
        let err_id = err_val["id"].as_str().unwrap_or("");
        let (err_code, err_type, detail) = extract_root_error(&err_val);

        // 2-layer idempotent dedup: by UUID if present, else by (run_id, error_code, detail)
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
            sqlx::query_scalar::<_, bool>(
                r#"
                SELECT EXISTS(
                    SELECT 1 FROM robot_logs
                    WHERE run_id = $1
                      AND log_level = 'error'
                      AND COALESCE(error_code, '') = $2
                      AND detail = $3
                )
                "#,
            )
            .bind(run.id)
            .bind(err_code.as_deref().unwrap_or(""))
            .bind(&detail)
            .fetch_one(&state.pool)
            .await
            .unwrap_or(false)
        };

        if !exists {
            let bounded_payload =
                bound_error_payload(&err_val, err_id, &err_code, &err_type, &detail);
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
            .bind(&bounded_payload)
            .execute(&state.pool)
            .await;
            stored_error_count += 1;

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
                status: Some(new_status.to_string()),
                message: latest_err_summary.clone(),
                timestamp: Utc::now(),
            });
        }
    }

    latest_err_summary
}

/// Fetches latest errors from the Flex for a run and flushes them into PostgreSQL before stopping/closing.
pub async fn sync_run_errors_from_robot(state: &AppState, run: &RunRecord) -> Option<String> {
    let remote = match state.robot.get_run(&run.opentrons_run_id).await {
        Ok(v) => v,
        Err(_) => return run.error_summary.clone(),
    };
    let remote_status = remote["data"]["status"]
        .as_str()
        .unwrap_or(&run.status);
    let summary = persist_robot_errors(state, run, &remote, remote_status).await;
    if summary != run.error_summary {
        let _ = sqlx::query("UPDATE runs SET error_summary = $1 WHERE id = $2")
            .bind(&summary)
            .bind(run.id)
            .execute(&state.pool)
            .await;
    }
    summary
}

async fn prune_old_logs(pool: &PgPool) {
    // Tiered DB retention (keeps runs/batches/well_assignments intact, prevents robot_logs bloat):
    // 1. Routine 'info' logs: prune after 30 days
    // 2. Minor/recovered errors (run eventually 'succeeded'): prune after 14 days
    // 3. Severe / run-stopping errors (failed/stopped/pre-run): prune after 90 days
    let _ = sqlx::query(
        r#"
        DELETE FROM robot_logs rl
        WHERE
            (rl.log_level <> 'error' AND rl.created_at < NOW() - INTERVAL '30 days')
         OR (rl.log_level = 'error'  AND rl.created_at < NOW() - INTERVAL '90 days')
         OR (
                rl.log_level = 'error'
            AND rl.created_at < NOW() - INTERVAL '14 days'
            AND rl.run_id IS NOT NULL
            AND EXISTS (
                SELECT 1 FROM runs r
                WHERE r.id = rl.run_id AND r.status = 'succeeded'
            )
         )
        "#,
    )
    .execute(pool)
    .await;
}

async fn auto_close_run(state: &AppState, run: &RunRecord, reason: &str) {
    record_system_error(
        &state.pool,
        Some(run.id),
        "5000",
        "RunAutoClosed",
        reason,
        json!({"opentrons_run_id": run.opentrons_run_id, "previous_status": run.status, "reason": reason}),
    )
    .await;
    let _ = sqlx::query(
        "UPDATE runs SET status = 'stopped', ended_at = NOW(), error_summary = COALESCE(error_summary, $1) WHERE id = $2 AND status NOT IN ('succeeded', 'failed', 'stopped')",
    )
    .bind(reason)
    .bind(run.id)
    .execute(&state.pool)
    .await;
    if let Some(batch_id) = run.batch_id {
        let _ = sqlx::query(
            "UPDATE batches SET status = 'failed' WHERE id = $1 AND status = 'running'",
        )
        .bind(batch_id)
        .execute(&state.pool)
        .await;
    }
    let _ = state.events_tx.send(SseEvent {
        event_type: "run_status".to_string(),
        batch_id: run.batch_id,
        run_id: Some(run.id),
        status: Some("stopped".to_string()),
        message: Some(reason.to_string()),
        timestamp: Utc::now(),
    });
}

const MAGLISTO_STAGE_BRACKETS: [i32; 9] = [2, 16, 23, 31, 46, 61, 76, 88, 99];
const DABEAD_STAGE_BRACKETS: [i32; 8] = [2, 16, 24, 38, 45, 61, 84, 99];

#[derive(Debug, Clone)]
struct LiveRunTracker {
    next_cursor: usize,
    executed_commands: i32,
    stage_cmd_count: i32,
    current_step: i32,
    total_steps: i32,
    step_title: Option<String>,
    latest_detail: Option<String>,
    done_summary: Option<String>,
    max_pct: i32,
    last_sent: Option<RunProgressPayload>,
}

impl LiveRunTracker {
    fn from_run(run: &RunRecord) -> Self {
        let init_total = if run.total_steps > 0 {
            run.total_steps
        } else {
            default_total_steps(&run.assay_type, &run.protocol_name)
        };
        Self {
            next_cursor: 0,
            executed_commands: 0,
            stage_cmd_count: 0,
            current_step: run.current_step,
            total_steps: init_total,
            step_title: run.step_title.clone(),
            latest_detail: run.step_detail.clone(),
            done_summary: None,
            max_pct: run.progress_pct.clamp(0, 100),
            last_sent: None,
        }
    }
}

pub fn parse_stage_marker(msg: &str) -> Option<(i32, i32, String)> {
    let trimmed = msg.trim();
    let rest = trimmed.strip_prefix("[STAGE ")?;
    let (ratio_part, title_part) = rest.split_once(']')?;
    let (step_str, total_str) = ratio_part.trim().split_once('/')?;
    let step: i32 = step_str.trim().parse().ok()?;
    let total: i32 = total_str.trim().parse().ok()?;
    if step < 1 || total < step || total > 50 {
        return None;
    }
    Some((step, total, title_part.trim().to_string()))
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        let mut out: String = s.chars().take(max_chars).collect();
        out.push('…');
        out
    }
}

fn estimate_stage_commands(step: i32, total_steps: i32, sample_count: i32) -> i32 {
    let n = sample_count.clamp(1, 32);
    if total_steps == 8 {
        match step {
            1 => 10 + n * 21,
            2 | 3 => 16,
            4 => 18,
            5 => 36 + (n / 3) * 8,
            6 => 28 + n * 8,
            7 => 22,
            8 => 24 + n * 16,
            _ => 25,
        }
    } else if total_steps == 7 {
        match step {
            1 => 8 + n * 21,
            2 | 3 => 16,
            4 => 10,
            5 => 36 + (n / 5) * 8,
            6 => 28 + n * 8,
            7 => 24 + n * 16,
            _ => 25,
        }
    } else {
        25
    }
}

#[allow(clippy::too_many_arguments)]
pub fn compute_stage_progress_pct(
    status: &str,
    current_step: i32,
    total_steps: i32,
    stage_cmd_count: i32,
    executed_commands: i32,
    sample_count: i32,
    active_wait_ratio: Option<f64>,
    prev_pct: i32,
) -> i32 {
    if status == "succeeded" {
        return 100;
    }
    if status == "idle" && executed_commands == 0 && current_step == 0 {
        return 0;
    }
    if total_steps > 0 && current_step >= 1 {
        let s = current_step.clamp(1, total_steps) as usize;
        let (start_pct, end_pct) = if total_steps == 8 {
            (MAGLISTO_STAGE_BRACKETS[s - 1], MAGLISTO_STAGE_BRACKETS[s])
        } else if total_steps == 7 {
            (DABEAD_STAGE_BRACKETS[s - 1], DABEAD_STAGE_BRACKETS[s])
        } else {
            (
                2 + (((s as i32 - 1) * 97) / total_steps),
                2 + ((s as i32 * 97) / total_steps),
            )
        };
        let span = (end_pct - start_pct).max(1) as f64;
        let est = estimate_stage_commands(current_step, total_steps, sample_count).max(8) as f64;
        let cmd_frac = (stage_cmd_count as f64 / est).clamp(0.0, 0.90);
        let frac = if let Some(w) = active_wait_ratio {
            (cmd_frac + (0.96 - cmd_frac) * 0.45 * w.clamp(0.0, 1.0)).clamp(0.0, 0.96)
        } else {
            cmd_frac
        };
        let raw = start_pct + (span * frac).round() as i32;
        raw.clamp(start_pct, 99).max(prev_pct).min(99)
    } else if executed_commands > 0 {
        if total_steps > 0 {
            (1 + (executed_commands / 12)).clamp(1, 2).max(prev_pct).min(99)
        } else {
            ((executed_commands * 95) / (executed_commands + 40))
                .clamp(1, 95)
                .max(prev_pct)
                .min(99)
        }
    } else {
        prev_pct.clamp(0, 99)
    }
}

pub fn describe_command(cmd: &Value, now: DateTime<Utc>) -> (Option<String>, Option<f64>) {
    let cmd_type = cmd["commandType"].as_str().unwrap_or("");
    let params = &cmd["params"];
    let status = cmd["status"].as_str().unwrap_or("");

    match cmd_type {
        "waitForResume" | "pause" => {
            let msg = params["message"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("장비 화면 또는 대시보드에서 재개(Resume) 대기 중");
            (Some(format!("⏸ 확인/대기: {}", truncate_chars(msg, 120))), None)
        }
        "waitForDuration" | "delay" => {
            let secs = params["seconds"]
                .as_f64()
                .or_else(|| params["minutes"].as_f64().map(|m| m * 60.0))
                .unwrap_or(0.0);
            if secs < 2.0 {
                return (None, None);
            }
            let label = params["message"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("타이머 대기");
            if status == "running" {
                let started = cmd["startedAt"]
                    .as_str()
                    .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
                    .map(|dt| dt.with_timezone(&Utc));
                if let Some(st) = started {
                    let elapsed = ((now - st).num_milliseconds().max(0) as f64) / 1000.0;
                    let rem = (secs - elapsed).ceil().max(0.0) as i64;
                    let ratio = (elapsed / secs).clamp(0.0, 1.0);
                    return (
                        Some(format!(
                            "⏱ {} (남은 시간 {}초 / 총 {}초)",
                            truncate_chars(label, 72),
                            rem,
                            secs.round() as i64
                        )),
                        Some(ratio),
                    );
                }
                (
                    Some(format!(
                        "⏱ {} ({}초 대기 중)",
                        truncate_chars(label, 72),
                        secs.round() as i64
                    )),
                    None,
                )
            } else {
                (
                    Some(format!(
                        "⏱ {} ({}초 완료)",
                        truncate_chars(label, 72),
                        secs.round() as i64
                    )),
                    None,
                )
            }
        }
        "heaterShaker/setAndWaitForShakeSpeed" => {
            let rpm = params["rpm"].as_i64().unwrap_or(1000);
            (
                Some(format!("🔄 D1 Heater-Shaker {} rpm 진탕 중", rpm)),
                None,
            )
        }
        "heaterShaker/setTargetTemperature" => {
            let c = params["celsius"].as_f64().unwrap_or(60.0);
            (
                Some(format!("🌡 D1 Heater-Shaker {:.0}°C 가열/예열 중", c)),
                None,
            )
        }
        "heaterShaker/waitForTemperature" => (
            Some("🌡 D1 Heater-Shaker 목표 온도 도달 대기 중".to_string()),
            None,
        ),
        "heaterShaker/deactivateShaker" => {
            (Some("D1 Heater-Shaker 진탕 정지".to_string()), None)
        }
        "moveLabware" => {
            let loc = &params["newLocation"];
            let detail = if let Some(slot) = loc["slotName"]
                .as_str()
                .or_else(|| loc["addressableAreaName"].as_str())
            {
                format!("🦾 그리퍼 플레이트 이동 → {}", slot)
            } else if loc["moduleId"].is_string() {
                "🦾 그리퍼 플레이트 모듈(C1/D1) 이동 중".to_string()
            } else {
                "🦾 그리퍼 랩웨어 이동 중".to_string()
            };
            (Some(detail), None)
        }
        "pickUpTip" => (Some("피펫 팁 장착 중".to_string()), None),
        "dropTip" | "dropTipInPlace" => (Some("사용한 팁 폐기 중".to_string()), None),
        "returnTip" => (Some("재사용 팁 D2 임시 파킹 중".to_string()), None),
        "aspirate" | "aspirateInPlace" => {
            if let Some(v) = params["volume"].as_f64() {
                (Some(format!("💧 {:.0} µL 흡입 중", v)), None)
            } else {
                (Some("💧 시약/샘플 흡입 중".to_string()), None)
            }
        }
        "dispense" | "dispenseInPlace" => {
            if let Some(v) = params["volume"].as_f64() {
                (Some(format!("💧 {:.0} µL 분주 중", v)), None)
            } else {
                (Some("💧 시약/샘플 분주 중".to_string()), None)
            }
        }
        "configureNozzleLayout" => (Some("8채널 노즐 레이아웃 전환 중".to_string()), None),
        _ => (None, None),
    }
}

async fn sync_live_run_progress(
    state: &AppState,
    run: &RunRecord,
    remote: &Value,
    new_status: &str,
    trackers: &mut HashMap<i64, LiveRunTracker>,
) {
    let tracker = trackers
        .entry(run.id)
        .or_insert_with(|| LiveRunTracker::from_run(run));
    let now = Utc::now();

    let mut active_running_detail: Option<String> = None;
    let mut active_wait_ratio: Option<f64> = None;

    const PAGE_LEN: usize = 50;
    for _page in 0..25 {
        let body = match state
            .robot
            .get_run_commands(&run.opentrons_run_id, tracker.next_cursor, PAGE_LEN)
            .await
        {
            Ok(v) => v,
            Err(_) => break,
        };
        let Some(cmds) = body["data"].as_array() else {
            break;
        };
        if cmds.is_empty() {
            break;
        }

        let mut saw_non_succeeded = false;
        for cmd in cmds {
            let cmd_status = cmd["status"].as_str().unwrap_or("");
            let cmd_type = cmd["commandType"].as_str().unwrap_or("");

            if cmd_status == "succeeded" {
                tracker.next_cursor += 1;
                tracker.executed_commands += 1;
                tracker.stage_cmd_count += 1;

                if cmd_type == "comment" {
                    if let Some(msg) = cmd["params"]["message"].as_str() {
                        if let Some((step, total, title)) = parse_stage_marker(msg) {
                            tracker.current_step = step;
                            tracker.total_steps = total;
                            tracker.step_title = Some(title);
                            tracker.stage_cmd_count = 0;
                            tracker.latest_detail = None;
                        } else if msg.trim_start().starts_with("DONE") {
                            tracker.done_summary = Some(msg.trim().to_string());
                        }
                    }
                } else {
                    let (desc, _) = describe_command(cmd, now);
                    if let Some(d) = desc {
                        tracker.latest_detail = Some(d);
                    }
                }
            } else if cmd_status == "running" {
                saw_non_succeeded = true;
                let (desc, wait_ratio) = describe_command(cmd, now);
                active_running_detail = desc;
                active_wait_ratio = wait_ratio;
                break;
            } else {
                saw_non_succeeded = true;
                break;
            }
        }

        if saw_non_succeeded || cmds.len() < PAGE_LEN {
            break;
        }
    }

    // Fallback to mock-only `data.progress` if `/commands` had 0 commands
    if tracker.executed_commands == 0 && tracker.current_step == 0 {
        let mock_prog = &remote["data"]["progress"];
        if let (Some(step), Some(total)) = (
            mock_prog["step"].as_i64(),
            mock_prog["total"].as_i64().filter(|&t| t > 0),
        ) {
            if step > 0 {
                tracker.current_step = step as i32;
                tracker.total_steps = total as i32;
            }
        }
    }

    let pct = compute_stage_progress_pct(
        new_status,
        tracker.current_step,
        tracker.total_steps,
        tracker.stage_cmd_count,
        tracker.executed_commands,
        run.sample_count,
        active_wait_ratio,
        tracker.max_pct,
    );
    tracker.max_pct = pct;

    if new_status == "succeeded" {
        if tracker.total_steps > 0 {
            tracker.current_step = tracker.total_steps;
        }
        tracker.step_title = Some("모든 추출 공정 정상 완료".to_string());
    } else if tracker.step_title.is_none() {
        tracker.step_title = match new_status {
            "idle" => Some("장비 시작(Play) 대기 중".to_string()),
            "running" => Some("초기 덱/팁 검증 및 준비 중".to_string()),
            "paused" => Some("사용자 확인(Resume) 대기 중".to_string()),
            _ => None,
        };
    }

    let effective_detail = if new_status == "succeeded" {
        tracker
            .done_summary
            .clone()
            .or_else(|| Some("프로토콜 모든 단계가 에러 없이 완료되었습니다.".to_string()))
    } else {
        active_running_detail.or_else(|| tracker.latest_detail.clone())
    };

    let payload = RunProgressPayload {
        run_id: run.id,
        batch_id: run.batch_id,
        status: new_status.to_string(),
        progress_pct: tracker.max_pct,
        current_step: tracker.current_step,
        total_steps: tracker.total_steps,
        step_title: tracker.step_title.clone(),
        step_detail: effective_detail,
        executed_commands: tracker.executed_commands.max(run.executed_commands),
    };

    let db_differs = payload.progress_pct != run.progress_pct
        || payload.current_step != run.current_step
        || payload.total_steps != run.total_steps
        || payload.step_title != run.step_title
        || payload.step_detail != run.step_detail
        || payload.executed_commands != run.executed_commands;

    if db_differs {
        let _ = sqlx::query(
            r#"
            UPDATE runs
            SET progress_pct = $1,
                current_step = $2,
                total_steps = $3,
                step_title = $4,
                step_detail = $5,
                executed_commands = $6
            WHERE id = $7
            "#,
        )
        .bind(payload.progress_pct)
        .bind(payload.current_step)
        .bind(payload.total_steps)
        .bind(&payload.step_title)
        .bind(&payload.step_detail)
        .bind(payload.executed_commands)
        .bind(run.id)
        .execute(&state.pool)
        .await;
    }

    if tracker.last_sent.as_ref() != Some(&payload) {
        if let Ok(json_msg) = serde_json::to_string(&payload) {
            let _ = state.events_tx.send(SseEvent {
                event_type: "run_progress".to_string(),
                batch_id: run.batch_id,
                run_id: Some(run.id),
                status: Some(new_status.to_string()),
                message: Some(json_msg),
                timestamp: now,
            });
        }
        tracker.last_sent = Some(payload);
    }
}

pub async fn load_saved_robot_url(pool: &PgPool) -> Option<String> {
    sqlx::query_scalar::<_, String>("SELECT value FROM robot_settings WHERE key = 'robot_url'")
        .fetch_optional(pool)
        .await
        .ok()
        .flatten()
        .map(|s| s.trim().trim_end_matches('/').to_string())
        .filter(|s| !s.is_empty())
}

pub async fn save_robot_url(pool: &PgPool, url: &str) {
    let clean = url.trim().trim_end_matches('/');
    if clean.is_empty() {
        return;
    }
    let _ = sqlx::query(
        r#"
        INSERT INTO robot_settings (key, value, updated_at)
        VALUES ('robot_url', $1, NOW())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
        "#,
    )
    .bind(clean)
    .execute(pool)
    .await;
}

/// Automatically locates an Opentrons Flex on the local `/24` subnet when the current
/// DHCP IP is unreachable, updates `state.robot`, persists to PostgreSQL, and broadcasts SSE.
pub async fn try_auto_discover_robot(state: &AppState) -> Option<(String, Value)> {
    if state.robot.is_mock() {
        return None;
    }
    let prev_url = state.robot.current_url();
    let mut extras = vec![state.config.robot_url.clone()];
    if let Some(saved) = load_saved_robot_url(&state.pool).await {
        extras.push(saved);
    }
    // Include latest known lab DHCP IP as a fast priority probe if on same subnet
    if prev_url.contains("10.5.79.") || state.config.robot_url.contains("10.5.79.") {
        extras.push("http://10.5.79.111:31950".to_string());
    }

    let found = state.robot.discover_robot(&extras).await?;
    let (ref new_url, _) = found;
    save_robot_url(&state.pool, new_url).await;
    if new_url != &prev_url {
        tracing::info!(
            "Robot DHCP IP updated automatically: {} -> {}",
            prev_url,
            new_url
        );
        let _ = state.events_tx.send(SseEvent {
            event_type: "robot_ip_updated".to_string(),
            batch_id: None,
            run_id: None,
            status: Some("connected".to_string()),
            message: Some(new_url.clone()),
            timestamp: Utc::now(),
        });
    }
    Some(found)
}

async fn is_real_robot_healthy(state: &AppState) -> bool {
    match state.robot.health().await {
        Ok(body) => !RobotClient::is_mock_health_payload(&body),
        Err(_) => false,
    }
}

pub fn spawn_background_poller(state: AppState) {
    tokio::spawn(async move {
        let mut tick_count: u64 = 0;
        let mut trackers: HashMap<i64, LiveRunTracker> = HashMap::new();
        // Immediate startup connectivity check + DHCP auto-discovery if unreachable or accidentally pointed at mock-robot
        if !state.robot.is_mock() && !is_real_robot_healthy(&state).await {
            let _ = try_auto_discover_robot(&state).await;
        }
        loop {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            tick_count += 1;

            // Every ~15 seconds (10 ticks @ 1.5s), if real Flex is unreachable or pointed at mock-robot, auto-discover new DHCP IP
            if tick_count % 10 == 1 && !state.robot.is_mock() {
                if !is_real_robot_healthy(&state).await {
                    let _ = try_auto_discover_robot(&state).await;
                }
            }

            // Every ~60 seconds, ensure today's KST batches exist
            if tick_count % 40 == 1 {
                if let Err(e) = ensure_today_batches(&state.pool, &state.config).await {
                    tracing::warn!("ensure_today_batches error: {}", e);
                }
            }

            // Once per day (~24h = 57,600 ticks @ 1.5s), prune verbose info logs (error logs kept forever)
            if tick_count % 57_600 == 1 {
                prune_old_logs(&state.pool).await;
            }

            // Poll ALL non-terminal runs (including blocked-by-open-door, awaiting-recovery-paused, finishing!)
            let active_runs: Vec<RunRecord> = match sqlx::query_as::<_, RunRecord>(
                r#"
                SELECT id, batch_id, protocol_id, run_mode, assay_type, protocol_name, sample_count,
                       elution_volume_ul, commit_hash, opentrons_run_id, status, triggered_by,
                       checklist_snapshot, error_summary, progress_pct, current_step, total_steps,
                       step_title, step_detail, executed_commands, started_at, ended_at
                FROM runs
                WHERE status NOT IN ('succeeded', 'failed', 'stopped')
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

            trackers.retain(|rid, _| active_runs.iter().any(|r| r.id == *rid));

            for run in active_runs {
                // Safeguard: auto-close ghost `idle` runs abandoned for >24 hours so poller never leaks HTTP traffic
                if run.status == "idle" && (Utc::now() - run.started_at) > chrono::Duration::hours(24) {
                    auto_close_run(&state, &run, "24시간 이상 미실행으로 자동 종료됨").await;
                    trackers.remove(&run.id);
                    continue;
                }

                let remote = match state.robot.get_run(&run.opentrons_run_id).await {
                    Ok(v) => v,
                    Err(e) => {
                        // Safeguard: if Flex rebooted and no longer has this run (HTTP 404), mark stopped instead of polling forever
                        if e.contains("status 404") {
                            auto_close_run(&state, &run, "장비 재부팅 또는 실행 만료(404)로 자동 종료됨").await;
                            trackers.remove(&run.id);
                        } else {
                            tracing::warn!("poll run {} failed: {}", run.opentrons_run_id, e);
                        }
                        continue;
                    }
                };

                let new_status = remote["data"]["status"]
                    .as_str()
                    .unwrap_or(&run.status)
                    .to_string();

                let latest_err_summary = persist_robot_errors(&state, &run, &remote, &new_status).await;

                // Incremental command-stream sync (runs while active AND performs final drain on terminal transition!)
                sync_live_run_progress(&state, &run, &remote, &new_status, &mut trackers).await;

                let is_terminal = matches!(
                    new_status.as_str(),
                    "succeeded" | "failed" | "stopped"
                );

                if new_status != run.status || latest_err_summary != run.error_summary {
                    let ended_at: Option<DateTime<Utc>> = if is_terminal {
                        Some(Utc::now())
                    } else {
                        None
                    };

                    let update_res = sqlx::query(
                        r#"
                        UPDATE runs
                        SET status = $1, error_summary = $2, ended_at = COALESCE($3, ended_at)
                        WHERE id = $4 AND status NOT IN ('succeeded', 'failed', 'stopped')
                        "#,
                    )
                    .bind(&new_status)
                    .bind(&latest_err_summary)
                    .bind(ended_at)
                    .bind(run.id)
                    .execute(&state.pool)
                    .await;

                    if new_status == "succeeded"
                        && run.assay_type == "miniprep"
                        && run.run_mode != "step_test"
                        && update_res.as_ref().map(|r| r.rows_affected()).unwrap_or(0) > 0
                    {
                        let kit_key = crate::tips::detect_kit_key("", &run.protocol_name);
                        let eff_elution = run.elution_volume_ul.clamp(15, 100);
                        crate::tips::record_tip_consumption(
                            &state.pool,
                            run.id,
                            kit_key,
                            run.sample_count,
                            eff_elution,
                        )
                        .await;
                        crate::plates::record_c2_plate_consumption(
                            &state.pool,
                            run.id,
                            kit_key,
                            run.sample_count,
                            eff_elution,
                        )
                        .await;
                    }

                    if let Some(batch_id) = run.batch_id {
                        match new_status.as_str() {
                            "succeeded" => {
                                let _ = sqlx::query("UPDATE batches SET status = 'completed' WHERE id = $1")
                                    .bind(batch_id)
                                    .execute(&state.pool)
                                    .await;
                            }
                            "failed" => {
                                let _ = sqlx::query("UPDATE batches SET status = 'failed' WHERE id = $1")
                                    .bind(batch_id)
                                    .execute(&state.pool)
                                    .await;
                            }
                            "stopped" => {
                                // Only mark batch failed if it had already started running; cancelling an idle staged run keeps batch `locked`.
                                let _ = sqlx::query(
                                    "UPDATE batches SET status = 'failed' WHERE id = $1 AND status = 'running'",
                                )
                                .bind(batch_id)
                                .execute(&state.pool)
                                .await;
                            }
                            "running" | "paused" | "awaiting-recovery" => {
                                let _ = sqlx::query("UPDATE batches SET status = 'running' WHERE id = $1")
                                    .bind(batch_id)
                                    .execute(&state.pool)
                                    .await;
                            }
                            _ => {}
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
                    .bind(json!({"from": run.status, "to": new_status}))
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
                        if let Some(url) = state.config.webhook_url.clone() {
                            let summary = latest_err_summary
                                .as_deref()
                                .unwrap_or("No errors");
                            let msg = format!(
                                "[Opentrons Flex] Run #{} ({} / {}) -> **{}** (Triggered by: {}) | {}",
                                run.id, run.assay_type, run.protocol_name, new_status, run.triggered_by, summary
                            );
                            tokio::spawn(async move {
                                send_webhook(&url, &msg).await;
                            });
                        }
                    }
                }

                if is_terminal {
                    trackers.remove(&run.id);
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{
        compute_stage_progress_pct, describe_command, extract_root_error, parse_stage_marker,
    };
    use chrono::{TimeZone, Utc};
    use serde_json::json;

    #[test]
    fn extracts_direct_hardware_error() {
        let v = json!({
            "errorCode": "3003",
            "errorType": "TipPickupFailed",
            "detail": "No tip detected on nozzle"
        });
        let (code, etype, detail) = extract_root_error(&v);
        assert_eq!(code.as_deref(), Some("3003"));
        assert_eq!(etype.as_deref(), Some("TipPickupFailed"));
        assert_eq!(detail, "No tip detected on nozzle");
    }

    #[test]
    fn unwraps_protocol_exception_to_root_hardware_error() {
        let v = json!({
            "errorCode": "4000",
            "errorType": "ExceptionInProtocolError",
            "detail": "Protocol failed",
            "wrappedErrors": [
                {
                    "errorCode": "3003",
                    "errorType": "TipPickupFailed",
                    "detail": "200uL tip not seated"
                }
            ]
        });
        let (code, etype, detail) = extract_root_error(&v);
        assert_eq!(code.as_deref(), Some("3003"));
        assert_eq!(etype.as_deref(), Some("TipPickupFailed"));
        assert_eq!(detail, "200uL tip not seated");
    }

    #[test]
    fn parses_stage_markers_and_rejects_ordinary_comments() {
        assert_eq!(
            parse_stage_marker("[STAGE 1/8] PM1 펠릿 현탁 및 C2 96 딥웰 자동 이송"),
            Some((
                1,
                8,
                "PM1 펠릿 현탁 및 C2 96 딥웰 자동 이송".to_string()
            ))
        );
        assert_eq!(
            parse_stage_marker("  [STAGE 7/7] 56°C 가열 용출·2중 자석 정제 및 A1 최종 회수 "),
            Some((
                7,
                7,
                "56°C 가열 용출·2중 자석 정제 및 A1 최종 회수".to_string()
            ))
        );
        assert_eq!(parse_stage_marker("DONE [MagListo v27]: Clean DNA"), None);
        assert_eq!(parse_stage_marker("[STAGE 9/8] invalid"), None);
    }

    #[test]
    fn stage_progress_is_monotonic_and_reaches_100_on_success() {
        let mut pct = 0;
        for step in 1..=8 {
            let p_start = compute_stage_progress_pct("running", step, 8, 0, step * 20, 4, None, pct);
            assert!(p_start >= pct, "stage {} start regressed", step);
            let p_mid =
                compute_stage_progress_pct("running", step, 8, 12, step * 20 + 12, 4, Some(0.5), p_start);
            assert!(p_mid >= p_start && p_mid < 100);
            pct = p_mid;
        }
        let done = compute_stage_progress_pct("succeeded", 8, 8, 40, 220, 4, None, pct);
        assert_eq!(done, 100);
    }

    #[test]
    fn describes_live_running_delay_with_countdown() {
        let now = Utc.with_ymd_and_hms(2026, 12, 28, 3, 0, 25).unwrap();
        let cmd = json!({
            "commandType": "waitForDuration",
            "status": "running",
            "startedAt": "2026-12-28T03:00:00+00:00",
            "params": {
                "seconds": 60.0,
                "message": "First debris magnetic clearing on C1"
            }
        });
        let (desc, ratio) = describe_command(&cmd, now);
        let text = desc.expect("should describe >2s delay");
        assert!(text.contains("남은 시간 35초 / 총 60초"));
        assert!((ratio.unwrap() - (25.0 / 60.0)).abs() < 1e-6);

        // Micro-delays (<2s) are ignored so UI action label does not flicker
        let micro = json!({
            "commandType": "waitForDuration",
            "status": "running",
            "params": { "seconds": 0.5 }
        });
        assert_eq!(describe_command(&micro, now), (None, None));
    }
}

