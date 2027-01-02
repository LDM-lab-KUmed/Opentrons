use std::convert::Infallible;
use std::path::Path;
use std::sync::atomic::Ordering;

use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::sse::{Event, KeepAlive, Sse};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use chrono::Utc;
use futures_util::stream::Stream;
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio_stream::wrappers::BroadcastStream;
use tokio_stream::StreamExt;
use uuid::Uuid;

use crate::models::{
    Batch, BatchDetailResponse, CreateSampleRequestInput, CreateSampleRequestResponse,
    DeleteSampleRequestQuery, MaintenanceModeInput, Protocol, QuickRunInput, RegisterProtocolInput,
    RobotLog, RunActionInput, RunRecord, SampleRequest, SseEvent, TriggerRunInput,
    UpdateGapPolicyInput, UpdateRequestStatusInput, UpdateSampleRequestInput,
    WellAssignmentWithRequester,
};
use crate::plates;
use crate::poller::{
    ensure_today_batches, record_system_error, sync_run_errors_from_robot, try_auto_discover_robot,
    AppState,
};
use crate::tips;
use crate::well_mapper::assign_wells;

pub fn build_router(state: AppState) -> Router {
    Router::new()
        .route("/api/health", get(health))
        .route("/api/meta", get(meta))
        .route("/api/robot/discover", post(discover_robot_endpoint))
        .route("/api/robot/camera/snapshot", get(capture_robot_camera_snapshot))
        .route("/api/events", get(sse_events))
        // Tip inventory tracking & auto-offset planning
        .route("/api/tips/status", get(tips::get_tip_status))
        .route("/api/tips/reset", post(tips::reset_tip_inventory))
        .route("/api/tips/set", post(tips::set_tip_inventory))
        .route("/api/tips/sync-from-logs", post(tips::sync_tips_from_logs))
        // C2 96-well deep-well plate reuse tracking & planner
        .route("/api/plate/status", get(plates::get_plate_status))
        .route("/api/plate/set", post(plates::set_plate_inventory))
        .route("/api/plate/reset", post(plates::reset_plate_inventory))
        .route("/api/plate/sync-from-logs", post(plates::sync_plate_from_logs))
        // Batches & Reservation Tab
        .route("/api/batches/today", get(get_today_batches))
        .route("/api/batches", get(list_batches))
        .route("/api/batches/:id", get(get_batch_detail))
        .route("/api/batches/:id/requests", get(list_batch_requests).post(create_sample_request))
        .route("/api/requests/:id", patch(update_sample_request).delete(delete_sample_request))
        // Operator control & Quick Run (Admin PIN protected)
        .route("/api/batches/:id/gap-policy", patch(update_gap_policy))
        .route("/api/batches/:id/lock", post(lock_batch))
        .route("/api/batches/:id/reopen", post(reopen_batch))
        .route("/api/batches/:id/requests/:req_id/status", post(update_request_status))
        .route("/api/batches/:id/run", post(trigger_run))
        .route("/api/quick-runs", post(trigger_quick_run))
        .route("/api/runs/recent", get(list_recent_runs))
        .route("/api/runs/:id/action", post(issue_run_action))
        // History, CSV, Logs, Protocols, Deploy Lock
        .route("/api/batches/:id/csv", get(download_batch_csv))
        .route("/api/logs", get(list_logs))
        .route("/api/protocols", get(list_protocols).post(register_protocol))
        .route("/api/protocols/files", get(list_protocol_files))
        .route("/api/protocols/files/:filename", get(get_protocol_file_content))
        .route("/api/deploy/status", get(deploy_status))
        .route("/api/deploy/maintenance", post(set_maintenance_mode))
        .with_state(state)
}

fn sha256_hex(input: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(input.as_bytes());
    hex::encode(hasher.finalize())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn is_admin(headers: &HeaderMap, state: &AppState) -> bool {
    headers
        .get("x-admin-pin")
        .and_then(|v| v.to_str().ok())
        .map(|pin| constant_time_eq(pin.as_bytes(), state.config.admin_pin.as_bytes()))
        .unwrap_or(false)
}

pub(crate) fn require_admin(headers: &HeaderMap, state: &AppState) -> Result<(), (StatusCode, Json<Value>)> {
    if is_admin(headers, state) {
        Ok(())
    } else {
        Err((
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "담당자 PIN(X-Admin-Pin)이 필요합니다." })),
        ))
    }
}

pub(crate) fn err_resp(status: StatusCode, msg: impl Into<String>) -> (StatusCode, Json<Value>) {
    (status, Json(json!({ "error": msg.into() })))
}

async fn recalc_total_samples(state: &AppState, batch_id: i64) -> Result<i32, sqlx::Error> {
    let total: i64 = sqlx::query_scalar(
        r#"
        SELECT COALESCE(SUM(sample_count), 0)
        FROM sample_requests
        WHERE batch_id = $1 AND status IN ('queued', 'assigned')
        "#,
    )
    .bind(batch_id)
    .fetch_one(&state.pool)
    .await?;

    let total_i32 = total as i32;
    sqlx::query("UPDATE batches SET total_samples = $1 WHERE id = $2")
        .bind(total_i32)
        .bind(batch_id)
        .execute(&state.pool)
        .await?;
    Ok(total_i32)
}

async fn active_run_count(state: &AppState) -> i64 {
    sqlx::query_scalar::<_, i64>(
        "SELECT COUNT(*) FROM runs WHERE status NOT IN ('succeeded', 'failed', 'stopped')",
    )
    .fetch_one(&state.pool)
    .await
    .unwrap_or(0)
}

async fn health(State(state): State<AppState>) -> Json<Value> {
    let db_ok = sqlx::query_scalar::<_, i32>("SELECT 1")
        .fetch_one(&state.pool)
        .await
        .is_ok();
    let robot_health = state.robot.health().await;
    let active_runs = active_run_count(&state).await;
    let maintenance = state.maintenance_mode.load(Ordering::SeqCst);

    Json(json!({
        "ok": db_ok,
        "db": if db_ok { "connected" } else { "error" },
        "robot_url": state.robot.current_url(),
        "robot": match robot_health {
            Ok(v) if state.robot.is_mock() || !crate::robot_client::RobotClient::is_mock_health_payload(&v) => {
                json!({ "connected": true, "info": v })
            }
            Ok(_) => json!({ "connected": false, "error": "mock-robot ignored in real Flex mode; scanning for real Flex..." }),
            Err(e) => json!({ "connected": false, "error": e }),
        },
        "active_runs": active_runs,
        "maintenance_mode": maintenance,
        "deploy_locked": active_runs > 0,
        "commit_hash": state.config.git_commit_hash,
        "commit_message": state.config.git_commit_message,
        "deployed_at": state.started_at.to_rfc3339(),
    }))
}

async fn discover_robot_endpoint(State(state): State<AppState>) -> Json<Value> {
    if state.robot.is_mock() {
        return Json(json!({
            "found": true,
            "robot_url": state.robot.current_url(),
            "message": "가상 로봇(mock-robot) 모드입니다."
        }));
    }
    match try_auto_discover_robot(&state).await {
        Some((url, info)) => Json(json!({
            "found": true,
            "robot_url": url,
            "robot_info": info,
        })),
        None => Json(json!({
            "found": false,
            "robot_url": state.robot.current_url(),
            "message": "같은 서브넷에서 응답하는 Opentrons Flex를 찾지 못했습니다. 장비 전원/랜선을 확인해 주세요."
        })),
    }
}

async fn capture_robot_camera_snapshot(State(state): State<AppState>) -> Response {
    match state.robot.capture_camera_picture().await {
        Ok((bytes, content_type)) => (
            StatusCode::OK,
            [
                (header::CONTENT_TYPE, content_type),
                (header::CACHE_CONTROL, "no-store, max-age=0".to_string()),
            ],
            bytes,
        )
            .into_response(),
        Err(err) => (
            StatusCode::BAD_GATEWAY,
            Json(json!({
                "error": format!("로봇 카메라 촬영 실패: {}", err),
                "robot_url": state.robot.current_url()
            })),
        )
            .into_response(),
    }
}

async fn meta(State(state): State<AppState>) -> Json<Value> {
    let protocols = sqlx::query_as::<_, Protocol>(
        "SELECT id, name, file_path, commit_hash, batch_mode, assay_type, vendor_kit, is_active, deployed_at FROM protocols WHERE is_active = TRUE ORDER BY deployed_at DESC",
    )
    .fetch_all(&state.pool)
    .await
    .unwrap_or_default();

    Json(json!({
        "commit_hash": state.config.git_commit_hash,
        "commit_message": state.config.git_commit_message,
        "deployed_at": state.started_at.to_rfc3339(),
        "github_repo_url": state.config.github_repo_url,
        "rollback_workflow_url": format!("{}/actions/workflows/ci_cd.yml", state.config.github_repo_url.trim_end_matches('/')),
        "default_gap_policy": state.config.default_gap_policy,
        "morning_run_time": state.config.morning_run_time,
        "morning_cutoff_time": state.config.morning_cutoff_time,
        "afternoon_run_time": state.config.afternoon_run_time,
        "afternoon_cutoff_time": state.config.afternoon_cutoff_time,
        "robot_url": state.robot.current_url(),
        "active_protocols": protocols,
    }))
}

async fn sse_events(
    State(state): State<AppState>,
) -> Sse<impl Stream<Item = Result<Event, Infallible>>> {
    let rx = state.events_tx.subscribe();
    let stream = BroadcastStream::new(rx).filter_map(|msg| match msg {
        Ok(ev) => {
            let data = serde_json::to_string(&ev).unwrap_or_else(|_| "{}".to_string());
            Some(Ok(Event::default().event(ev.event_type).data(data)))
        }
        Err(_) => None,
    });
    Sse::new(stream).keep_alive(KeepAlive::default())
}

async fn get_today_batches(
    State(state): State<AppState>,
) -> Result<Json<Vec<Batch>>, (StatusCode, Json<Value>)> {
    let today_kst = ensure_today_batches(&state.pool, &state.config)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let batches = sqlx::query_as::<_, Batch>(
        r#"
        SELECT id, batch_date, mode, cutoff_at, scheduled_run_at, gap_policy, status,
               total_samples, created_at, locked_at
        FROM batches
        WHERE batch_date = $1
        ORDER BY CASE WHEN mode = 'MORNING_OV' THEN 0 ELSE 1 END
        "#,
    )
    .bind(today_kst)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(batches))
}

async fn list_batches(
    State(state): State<AppState>,
) -> Result<Json<Vec<Batch>>, (StatusCode, Json<Value>)> {
    let _ = ensure_today_batches(&state.pool, &state.config).await;
    let batches = sqlx::query_as::<_, Batch>(
        r#"
        SELECT id, batch_date, mode, cutoff_at, scheduled_run_at, gap_policy, status,
               total_samples, created_at, locked_at
        FROM batches
        ORDER BY batch_date DESC, CASE WHEN mode = 'MORNING_OV' THEN 0 ELSE 1 END
        LIMIT 60
        "#,
    )
    .fetch_all(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(batches))
}

async fn get_batch_detail(
    State(state): State<AppState>,
    AxumPath(batch_id): AxumPath<i64>,
) -> Result<Json<BatchDetailResponse>, (StatusCode, Json<Value>)> {
    let batch = sqlx::query_as::<_, Batch>(
        r#"
        SELECT id, batch_date, mode, cutoff_at, scheduled_run_at, gap_policy, status,
               total_samples, created_at, locked_at
        FROM batches WHERE id = $1
        "#,
    )
    .bind(batch_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "배치를 찾을 수 없습니다."))?;

    let requests = sqlx::query_as::<_, SampleRequest>(
        r#"
        SELECT id, batch_id, requester_name, sample_count, sample_prefix, note, status,
               created_at, updated_at
        FROM sample_requests
        WHERE batch_id = $1
        ORDER BY created_at ASC
        "#,
    )
    .bind(batch_id)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let wells = sqlx::query_as::<_, WellAssignmentWithRequester>(
        r#"
        SELECT w.id, w.batch_id, w.request_id, r.requester_name, w.plate_index,
               w.well_pos, w.slot_type, w.sample_label, w.is_flagged
        FROM well_assignments w
        LEFT JOIN sample_requests r ON r.id = w.request_id
        WHERE w.batch_id = $1
        ORDER BY w.plate_index ASC, w.id ASC
        "#,
    )
    .bind(batch_id)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let latest_run = sqlx::query_as::<_, RunRecord>(
        r#"
        SELECT id, batch_id, protocol_id, run_mode, assay_type, protocol_name, sample_count,
               elution_volume_ul, commit_hash, opentrons_run_id, status, triggered_by,
               checklist_snapshot, error_summary, progress_pct, current_step, total_steps,
               step_title, step_detail, executed_commands, started_at, ended_at
        FROM runs
        WHERE batch_id = $1
        ORDER BY started_at DESC
        LIMIT 1
        "#,
    )
    .bind(batch_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(BatchDetailResponse {
        batch,
        requests,
        wells,
        latest_run,
    }))
}

async fn list_batch_requests(
    State(state): State<AppState>,
    AxumPath(batch_id): AxumPath<i64>,
) -> Result<Json<Vec<SampleRequest>>, (StatusCode, Json<Value>)> {
    let requests = sqlx::query_as::<_, SampleRequest>(
        r#"
        SELECT id, batch_id, requester_name, sample_count, sample_prefix, note, status,
               created_at, updated_at
        FROM sample_requests
        WHERE batch_id = $1
        ORDER BY created_at ASC
        "#,
    )
    .bind(batch_id)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(requests))
}

async fn create_sample_request(
    State(state): State<AppState>,
    AxumPath(batch_id): AxumPath<i64>,
    Json(input): Json<CreateSampleRequestInput>,
) -> Result<(StatusCode, Json<CreateSampleRequestResponse>), (StatusCode, Json<Value>)> {
    let name = input.requester_name.trim();
    let prefix = input.sample_prefix.trim();
    let note = input.note.trim();
    if name.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, "신청자 이름을 입력하세요."));
    }
    if name.chars().count() > 60 {
        return Err(err_resp(StatusCode::BAD_REQUEST, "신청자 이름은 60자 이내로 입력하세요."));
    }
    if prefix.chars().count() > 40 {
        return Err(err_resp(StatusCode::BAD_REQUEST, "샘플 접두어는 40자 이내로 입력하세요."));
    }
    if note.chars().count() > 300 {
        return Err(err_resp(StatusCode::BAD_REQUEST, "메모는 300자 이내로 입력하세요."));
    }
    if input.sample_count <= 0 || input.sample_count > 96 {
        return Err(err_resp(StatusCode::BAD_REQUEST, "샘플 수는 1~96 사이여야 합니다."));
    }

    let batch = sqlx::query_as::<_, Batch>(
        r#"
        SELECT id, batch_date, mode, cutoff_at, scheduled_run_at, gap_policy, status,
               total_samples, created_at, locked_at
        FROM batches WHERE id = $1
        "#,
    )
    .bind(batch_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "배치를 찾을 수 없습니다."))?;

    let initial_status = if batch.status == "open" {
        "queued"
    } else if batch.status == "locked" {
        // Late request: automatically placed in deferred queue for operator review
        "deferred"
    } else {
        return Err(err_resp(
            StatusCode::CONFLICT,
            format!("현재 배치 상태({})에서는 신청할 수 없습니다.", batch.status),
        ));
    };

    let edit_token = Uuid::new_v4().simple().to_string();
    let token_hash = sha256_hex(&edit_token);

    let req_row = sqlx::query_as::<_, SampleRequest>(
        r#"
        INSERT INTO sample_requests (batch_id, requester_name, sample_count, sample_prefix, note, edit_token_hash, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        RETURNING id, batch_id, requester_name, sample_count, sample_prefix, note, status, created_at, updated_at
        "#,
    )
    .bind(batch_id)
    .bind(name)
    .bind(input.sample_count)
    .bind(input.sample_prefix.trim())
    .bind(input.note.trim())
    .bind(&token_hash)
    .bind(initial_status)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = recalc_total_samples(&state, batch_id).await;
    let _ = state.events_tx.send(SseEvent {
        event_type: "request_created".to_string(),
        batch_id: Some(batch_id),
        run_id: None,
        status: Some(initial_status.to_string()),
        message: Some(format!("{} ({}개)", name, input.sample_count)),
        timestamp: Utc::now(),
    });

    Ok((
        StatusCode::CREATED,
        Json(CreateSampleRequestResponse {
            request: req_row,
            edit_token,
        }),
    ))
}

async fn update_sample_request(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(req_id): AxumPath<i64>,
    Json(input): Json<UpdateSampleRequestInput>,
) -> Result<Json<SampleRequest>, (StatusCode, Json<Value>)> {
    let row: Option<(i64, String, String, String)> = sqlx::query_as(
        r#"
        SELECT r.batch_id, r.edit_token_hash, r.status, b.status
        FROM sample_requests r
        JOIN batches b ON b.id = r.batch_id
        WHERE r.id = $1
        "#,
    )
    .bind(req_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let (batch_id, stored_hash, req_status, batch_status) =
        row.ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "신청 내역을 찾을 수 없습니다."))?;

    if batch_status != "open" {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "마감된 배치의 신청은 수정할 수 없습니다.",
        ));
    }
    if req_status == "cancelled" {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "이미 취소된 신청은 수정할 수 없습니다.",
        ));
    }

    let admin = is_admin(&headers, &state);
    let token_ok = input
        .edit_token
        .as_deref()
        .map(|t| constant_time_eq(sha256_hex(t).as_bytes(), stored_hash.as_bytes()))
        .unwrap_or(false);

    if !admin && !token_ok {
        return Err(err_resp(
            StatusCode::UNAUTHORIZED,
            "본인 수정 토큰 또는 담당자 PIN이 필요합니다.",
        ));
    }

    if let Some(ref name) = input.requester_name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(err_resp(StatusCode::BAD_REQUEST, "신청자 이름은 비워둘 수 없습니다."));
        }
        if trimmed.chars().count() > 60 {
            return Err(err_resp(StatusCode::BAD_REQUEST, "신청자 이름은 60자 이내로 입력하세요."));
        }
    }
    if let Some(ref prefix) = input.sample_prefix {
        if prefix.trim().chars().count() > 40 {
            return Err(err_resp(StatusCode::BAD_REQUEST, "샘플 접두어는 40자 이내로 입력하세요."));
        }
    }
    if let Some(ref note) = input.note {
        if note.trim().chars().count() > 300 {
            return Err(err_resp(StatusCode::BAD_REQUEST, "메모는 300자 이내로 입력하세요."));
        }
    }

    if let Some(count) = input.sample_count {
        if !(1..=96).contains(&count) {
            return Err(err_resp(StatusCode::BAD_REQUEST, "샘플 수는 1~96 사이여야 합니다."));
        }
    }

    let updated = sqlx::query_as::<_, SampleRequest>(
        r#"
        UPDATE sample_requests
        SET requester_name = COALESCE($1, requester_name),
            sample_count   = COALESCE($2, sample_count),
            sample_prefix  = COALESCE($3, sample_prefix),
            note           = COALESCE($4, note),
            updated_at     = NOW()
        WHERE id = $5
        RETURNING id, batch_id, requester_name, sample_count, sample_prefix, note, status, created_at, updated_at
        "#,
    )
    .bind(input.requester_name.as_deref().map(str::trim))
    .bind(input.sample_count)
    .bind(input.sample_prefix.as_deref().map(str::trim))
    .bind(input.note.as_deref().map(str::trim))
    .bind(req_id)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = recalc_total_samples(&state, batch_id).await;
    let _ = state.events_tx.send(SseEvent {
        event_type: "request_created".to_string(),
        batch_id: Some(batch_id),
        run_id: None,
        status: Some(updated.status.clone()),
        message: Some(format!("신청 수정: {} ({}개)", updated.requester_name, updated.sample_count)),
        timestamp: Utc::now(),
    });
    Ok(Json(updated))
}

async fn delete_sample_request(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(req_id): AxumPath<i64>,
    Query(query): Query<DeleteSampleRequestQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let row: Option<(i64, String, String, String)> = sqlx::query_as(
        r#"
        SELECT r.batch_id, r.edit_token_hash, r.status, b.status
        FROM sample_requests r
        JOIN batches b ON b.id = r.batch_id
        WHERE r.id = $1
        "#,
    )
    .bind(req_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let (batch_id, stored_hash, req_status, batch_status) =
        row.ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "신청 내역을 찾을 수 없습니다."))?;

    if batch_status != "open" {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "마감된 배치의 신청은 취소할 수 없습니다.",
        ));
    }

    let admin = is_admin(&headers, &state);
    let token_ok = query
        .edit_token
        .as_deref()
        .map(|t| constant_time_eq(sha256_hex(t).as_bytes(), stored_hash.as_bytes()))
        .unwrap_or(false);

    if !admin && !token_ok {
        return Err(err_resp(
            StatusCode::UNAUTHORIZED,
            "본인 취소 토큰 또는 담당자 PIN이 필요합니다.",
        ));
    }

    if req_status == "cancelled" {
        return Ok(Json(json!({ "ok": true, "cancelled_id": req_id })));
    }

    sqlx::query("UPDATE sample_requests SET status = 'cancelled', updated_at = NOW() WHERE id = $1")
        .bind(req_id)
        .execute(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = recalc_total_samples(&state, batch_id).await;
    let _ = state.events_tx.send(SseEvent {
        event_type: "request_created".to_string(),
        batch_id: Some(batch_id),
        run_id: None,
        status: Some("cancelled".to_string()),
        message: Some(format!("신청 취소 (#{})", req_id)),
        timestamp: Utc::now(),
    });
    Ok(Json(json!({ "ok": true, "cancelled_id": req_id })))
}

async fn update_gap_policy(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(batch_id): AxumPath<i64>,
    Json(input): Json<UpdateGapPolicyInput>,
) -> Result<Json<Batch>, (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;
    if !matches!(
        input.gap_policy.as_str(),
        "none" | "one_well" | "new_column" | "one_column"
    ) {
        return Err(err_resp(StatusCode::BAD_REQUEST, "지원하지 않는 gap_policy 값입니다."));
    }

    let updated = sqlx::query_as::<_, Batch>(
        r#"
        UPDATE batches
        SET gap_policy = $1
        WHERE id = $2 AND status = 'open'
        RETURNING id, batch_date, mode, cutoff_at, scheduled_run_at, gap_policy, status,
                  total_samples, created_at, locked_at
        "#,
    )
    .bind(&input.gap_policy)
    .bind(batch_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or_else(|| {
        err_resp(
            StatusCode::CONFLICT,
            "접수 중(open) 상태의 배치에서만 gap_policy를 변경할 수 있습니다.",
        )
    })?;

    let _ = state.events_tx.send(SseEvent {
        event_type: "batch_locked".to_string(),
        batch_id: Some(batch_id),
        run_id: None,
        status: Some(updated.status.clone()),
        message: Some(format!("빈칸 규칙 변경: {}", updated.gap_policy)),
        timestamp: Utc::now(),
    });

    Ok(Json(updated))
}

async fn lock_batch(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(batch_id): AxumPath<i64>,
) -> Result<Json<BatchDetailResponse>, (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;

    let mut tx = state
        .pool
        .begin()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let batch = sqlx::query_as::<_, Batch>(
        r#"
        SELECT id, batch_date, mode, cutoff_at, scheduled_run_at, gap_policy, status,
               total_samples, created_at, locked_at
        FROM batches WHERE id = $1 FOR UPDATE
        "#,
    )
    .bind(batch_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "배치를 찾을 수 없습니다."))?;

    // Guard: prevent silent well re-calculation after lock
    if batch.status != "open" {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "이미 마감/확정된 배치는 웰 좌표를 재계산할 수 없습니다. 필요 시 명시적으로 재개(reopen)하세요.",
        ));
    }

    let requests = sqlx::query_as::<_, SampleRequest>(
        r#"
        SELECT id, batch_id, requester_name, sample_count, sample_prefix, note, status,
               created_at, updated_at
        FROM sample_requests
        WHERE batch_id = $1 AND status = 'queued'
        ORDER BY created_at ASC
        "#,
    )
    .bind(batch_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if requests.is_empty() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "접수된 샘플이 없어 마감할 수 없습니다.",
        ));
    }

    let mapping = assign_wells(&requests, &batch.gap_policy, false);

    sqlx::query("DELETE FROM well_assignments WHERE batch_id = $1")
        .bind(batch_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    for well in &mapping.wells {
        sqlx::query(
            r#"
            INSERT INTO well_assignments (batch_id, request_id, plate_index, well_pos, slot_type, sample_label)
            VALUES ($1, $2, $3, $4, $5, $6)
            "#,
        )
        .bind(batch_id)
        .bind(well.request_id)
        .bind(well.plate_index)
        .bind(&well.well_pos)
        .bind(&well.slot_type)
        .bind(&well.sample_label)
        .execute(&mut *tx)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }

    for req_id in &mapping.assigned_request_ids {
        sqlx::query("UPDATE sample_requests SET status = 'assigned', updated_at = NOW() WHERE id = $1")
            .bind(req_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }

    for req_id in &mapping.deferred_request_ids {
        sqlx::query("UPDATE sample_requests SET status = 'deferred', updated_at = NOW() WHERE id = $1")
            .bind(req_id)
            .execute(&mut *tx)
            .await
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }

    let assigned_samples: i32 = mapping
        .wells
        .iter()
        .filter(|w| w.slot_type == "sample")
        .count() as i32;

    sqlx::query(
        r#"
        UPDATE batches
        SET status = 'locked', locked_at = NOW(), total_samples = $1
        WHERE id = $2
        "#,
    )
    .bind(assigned_samples)
    .bind(batch_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    tx.commit()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = state.events_tx.send(SseEvent {
        event_type: "batch_locked".to_string(),
        batch_id: Some(batch_id),
        run_id: None,
        status: Some("locked".to_string()),
        message: Some(format!("{}개 샘플 배정 완료", assigned_samples)),
        timestamp: Utc::now(),
    });

    get_batch_detail(State(state), AxumPath(batch_id)).await
}

async fn reopen_batch(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(batch_id): AxumPath<i64>,
) -> Result<Json<BatchDetailResponse>, (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;

    let _launch_guard = state.run_launch_lock.try_lock().map_err(|_| {
        err_resp(
            StatusCode::CONFLICT,
            "현재 로봇으로 프로토콜을 전송 중이어서 마감을 해제할 수 없습니다. 잠시 후 다시 시도하세요.",
        )
    })?;

    let mut tx = state
        .pool
        .begin()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let status: Option<String> = sqlx::query_scalar("SELECT status FROM batches WHERE id = $1 FOR UPDATE")
        .bind(batch_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let status = status.ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "배치를 찾을 수 없습니다."))?;
    if status != "locked" && status != "failed" {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "마감(locked) 또는 실패(failed) 상태의 배치만 재개할 수 있습니다.",
        ));
    }

    // Guard: never wipe well_assignments while a staged/running Flex job references this batch
    let batch_active_runs: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM runs WHERE batch_id = $1 AND status NOT IN ('succeeded', 'failed', 'stopped')",
    )
    .bind(batch_id)
    .fetch_one(&mut *tx)
    .await
    .unwrap_or(0);
    if batch_active_runs > 0 {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "실행 대기/진행 중인 로봇 작업을 먼저 중단한 뒤 마감을 해제하세요.",
        ));
    }

    sqlx::query("DELETE FROM well_assignments WHERE batch_id = $1")
        .bind(batch_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    sqlx::query(
        "UPDATE sample_requests SET status = 'queued', updated_at = NOW() WHERE batch_id = $1 AND status IN ('assigned', 'deferred')",
    )
    .bind(batch_id)
    .execute(&mut *tx)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    sqlx::query("UPDATE batches SET status = 'open', locked_at = NULL WHERE id = $1")
        .bind(batch_id)
        .execute(&mut *tx)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    tx.commit()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = recalc_total_samples(&state, batch_id).await;
    let _ = state.events_tx.send(SseEvent {
        event_type: "batch_locked".to_string(),
        batch_id: Some(batch_id),
        run_id: None,
        status: Some("open".to_string()),
        message: Some("배치 마감이 해제되었습니다.".to_string()),
        timestamp: Utc::now(),
    });
    drop(_launch_guard);
    get_batch_detail(State(state), AxumPath(batch_id)).await
}

async fn update_request_status(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath((batch_id, req_id)): AxumPath<(i64, i64)>,
    Json(input): Json<UpdateRequestStatusInput>,
) -> Result<Json<SampleRequest>, (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;
    if !matches!(input.status.as_str(), "queued" | "deferred" | "cancelled") {
        return Err(err_resp(StatusCode::BAD_REQUEST, "허용되지 않는 상태값입니다."));
    }

    let batch_status: Option<String> = sqlx::query_scalar("SELECT status FROM batches WHERE id = $1")
        .bind(batch_id)
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if batch_status.as_deref() != Some("open") {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "늦은 신청 편입/이월은 배치를 재개(open)한 상태에서 수행하세요.",
        ));
    }

    let updated = sqlx::query_as::<_, SampleRequest>(
        r#"
        UPDATE sample_requests
        SET status = $1, updated_at = NOW()
        WHERE id = $2 AND batch_id = $3
        RETURNING id, batch_id, requester_name, sample_count, sample_prefix, note, status, created_at, updated_at
        "#,
    )
    .bind(&input.status)
    .bind(req_id)
    .bind(batch_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "신청 내역을 찾을 수 없습니다."))?;

    let _ = recalc_total_samples(&state, batch_id).await;
    let _ = state.events_tx.send(SseEvent {
        event_type: "request_created".to_string(),
        batch_id: Some(batch_id),
        run_id: None,
        status: Some(updated.status.clone()),
        message: Some(format!("신청 상태 변경: {} -> {}", updated.requester_name, updated.status)),
        timestamp: Utc::now(),
    });
    Ok(Json(updated))
}

fn csv_escape(field: &str) -> String {
    let cleaned = field.replace(['\r', '\n'], " ");
    let safe = if cleaned.starts_with(['=', '+', '-', '@']) {
        format!("'{}", cleaned)
    } else {
        cleaned
    };
    if safe.contains([',', '"']) {
        format!("\"{}\"", safe.replace('"', "\"\""))
    } else {
        safe
    }
}

fn build_well_map_csv(wells: &[WellAssignmentWithRequester]) -> String {
    let mut out = String::from("plate_index,well_pos,slot_type,requester_name,sample_label\n");
    for w in wells {
        let requester = w.requester_name.as_deref().unwrap_or("");
        out.push_str(&format!(
            "{},{},{},{},{}\n",
            w.plate_index,
            w.well_pos,
            w.slot_type,
            csv_escape(requester),
            csv_escape(&w.sample_label)
        ));
    }
    out
}

async fn ensure_launch_ready(
    state: &AppState,
    triggered_by: &str,
) -> Result<(), (StatusCode, Json<Value>)> {
    if state.maintenance_mode.load(Ordering::SeqCst) {
        return Err(err_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            "현재 배포 유지보수 잠금 상태입니다. 잠시 후 다시 시도하세요.",
        ));
    }
    let actor = triggered_by.trim();
    if actor.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, "실행 담당자 이름을 입력하세요."));
    }
    if actor.chars().count() > 60 {
        return Err(err_resp(StatusCode::BAD_REQUEST, "실행 담당자 이름은 60자 이내로 입력하세요."));
    }
    if active_run_count(state).await > 0 {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "이미 실행 중인 오픈트론 작업이 있습니다.",
        ));
    }
    Ok(())
}

fn validate_elution_volume(elution_ul: Option<i32>) -> Result<(), (StatusCode, Json<Value>)> {
    if let Some(v) = elution_ul {
        if !(0..=100).contains(&v) {
            return Err(err_resp(
                StatusCode::BAD_REQUEST,
                format!("용출 버퍼 양은 0~100 µL 사이여야 합니다 (입력값: {}).", v),
            ));
        }
    }
    Ok(())
}

fn normalize_a1_well(raw: Option<&str>) -> Result<Option<String>, (StatusCode, Json<Value>)> {
    let Some(s) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let upper = s.to_ascii_uppercase();
    let bytes = upper.as_bytes();
    if bytes.len() == 2 && matches!(bytes[0], b'A'..=b'D') && matches!(bytes[1], b'1'..=b'6') {
        Ok(Some(upper))
    } else {
        Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!("A1 24구 튜브랙 위치 형식이 올바르지 않습니다 (A1~D6만 가능, 입력값: {}).", s),
        ))
    }
}

fn validate_a1_reagent_wells(
    pm1_well: Option<&str>,
    bead_well: Option<&str>,
) -> Result<(Option<String>, Option<String>), (StatusCode, Json<Value>)> {
    let pm1 = normalize_a1_well(pm1_well)?;
    let bead = normalize_a1_well(bead_well)?;
    let eff_pm1 = pm1.as_deref().unwrap_or("D6");
    let eff_bead = bead.as_deref().unwrap_or("A6");
    if (pm1.is_some() || bead.is_some()) && eff_pm1 == eff_bead {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!("A1 PM1 위치({})와 NanoBeads 위치({})는 같을 수 없습니다.", eff_pm1, eff_bead),
        ));
    }
    Ok((pm1, bead))
}

fn load_protocol_bytes(
    state: &AppState,
    p: &Protocol,
) -> Result<(String, Vec<u8>), (StatusCode, Json<Value>)> {
    if !is_safe_protocol_filename(&p.file_path) {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!("안전하지 않은 프로토콜 파일명입니다: {}", p.file_path),
        ));
    }
    let full_path = Path::new(&state.config.protocols_dir).join(&p.file_path);
    let bytes = std::fs::read(&full_path).map_err(|e| {
        err_resp(
            StatusCode::BAD_REQUEST,
            format!("프로토콜 파일({})을 읽을 수 없습니다: {}", p.file_path, e),
        )
    })?;
    let fname = Path::new(&p.file_path)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("protocol.py")
        .to_string();
    Ok((fname, bytes))
}

async fn trigger_run(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(batch_id): AxumPath<i64>,
    Json(input): Json<TriggerRunInput>,
) -> Result<(StatusCode, Json<RunRecord>), (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;

    let _launch_guard = state.run_launch_lock.try_lock().map_err(|_| {
        err_resp(
            StatusCode::CONFLICT,
            "다른 작업이 현재 로봇으로 프로토콜을 전송 중입니다. 잠시 후 다시 시도하세요.",
        )
    })?;

    ensure_launch_ready(&state, &input.triggered_by).await?;
    validate_elution_volume(input.elution_volume_ul)?;

    let batch = sqlx::query_as::<_, Batch>(
        r#"
        SELECT id, batch_date, mode, cutoff_at, scheduled_run_at, gap_policy, status,
               total_samples, created_at, locked_at
        FROM batches WHERE id = $1
        "#,
    )
    .bind(batch_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "배치를 찾을 수 없습니다."))?;

    if batch.status != "locked" && batch.status != "failed" {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "배치를 먼저 마감(locked)한 뒤 실행할 수 있습니다.",
        ));
    }

    let wells = sqlx::query_as::<_, WellAssignmentWithRequester>(
        r#"
        SELECT w.id, w.batch_id, w.request_id, r.requester_name, w.plate_index,
               w.well_pos, w.slot_type, w.sample_label, w.is_flagged
        FROM well_assignments w
        LEFT JOIN sample_requests r ON r.id = w.request_id
        WHERE w.batch_id = $1
        ORDER BY w.plate_index ASC, w.id ASC
        "#,
    )
    .bind(batch_id)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if wells.is_empty() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "배정된 웰이 없어 실행할 수 없습니다.",
        ));
    }

    // Resolve active protocol for this batch mode (optional during mock-robot testing)
    let protocol: Option<Protocol> = if let Some(pid) = input.protocol_id {
        let found = sqlx::query_as::<_, Protocol>(
            "SELECT id, name, file_path, commit_hash, batch_mode, assay_type, vendor_kit, is_active, deployed_at FROM protocols WHERE id = $1",
        )
        .bind(pid)
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| {
            err_resp(
                StatusCode::NOT_FOUND,
                format!("지정한 프로토콜(ID #{})을 찾을 수 없습니다.", pid),
            )
        })?;
        Some(found)
    } else {
        sqlx::query_as::<_, Protocol>(
            "SELECT id, name, file_path, commit_hash, batch_mode, assay_type, vendor_kit, is_active, deployed_at FROM protocols WHERE batch_mode = $1 AND is_active = TRUE ORDER BY deployed_at DESC LIMIT 1",
        )
        .bind(&batch.mode)
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    };

    let (protocol_filename, protocol_bytes, protocol_id, protocol_name, assay_type, commit_hash) = match protocol {
        Some(p) => {
            let (fname, bytes) = load_protocol_bytes(&state, &p)?;
            (fname, bytes, Some(p.id), p.name, p.assay_type, p.commit_hash)
        }
        None => {
            if !state.config.robot_url.contains("mock") && !state.config.robot_url.contains("127.0.0.1") && !state.config.robot_url.contains("localhost") {
                return Err(err_resp(
                    StatusCode::BAD_REQUEST,
                    format!("{} 모드에 활성화된 프로토콜이 없습니다. 탭 3에서 프로토콜을 등록하세요.", batch.mode),
                ));
            }
            let stub = format!(
                "# Mock-only dry-run stub (batch_mode={})\nrequirements = {{'robotType': 'Flex', 'apiLevel': '2.22'}}\ndef run(protocol): pass\n",
                batch.mode
            );
            (
                format!("mock_{}.py", batch.mode.to_lowercase()),
                stub.into_bytes(),
                None,
                format!("Mock {}", batch.mode),
                "miniprep".to_string(),
                state.config.git_commit_hash.clone(),
            )
        }
    };

    let assigned_sample_count = wells.iter().filter(|w| w.slot_type == "sample").count() as i32;
    let max_samples = if assay_type == "miniprep" { 32 } else { 96 };
    let effective_sample_count = match input.sample_count {
        Some(n) => {
            if !(1..=max_samples).contains(&n) {
                return Err(err_resp(
                    StatusCode::BAD_REQUEST,
                    format!("{} 실행 샘플 수는 1~{} 사이여야 합니다 (입력값: {}).", assay_type, max_samples, n),
                ));
            }
            n
        }
        None => {
            if assigned_sample_count > max_samples {
                return Err(err_resp(
                    StatusCode::BAD_REQUEST,
                    format!(
                        "배정된 샘플({}개)이 {} 1회 최대 용량({}개)을 초과합니다. 실행 샘플 수를 1~{}개로 지정하거나 나누어 실행하세요.",
                        assigned_sample_count, assay_type, max_samples, max_samples
                    ),
                ));
            }
            assigned_sample_count.max(1)
        }
    };

    let protocol_text = String::from_utf8_lossy(&protocol_bytes).into_owned();
    let is_mock_robot = state.robot.is_mock();
    if !is_mock_robot {
        let healthy_real = state
            .robot
            .health()
            .await
            .map(|v| !crate::robot_client::RobotClient::is_mock_health_payload(&v))
            .unwrap_or(false);
        if !healthy_real {
            let _ = try_auto_discover_robot(&state).await;
        }
    }

    let remote_protocol_id = match state
        .robot
        .upload_protocol_and_labware(&protocol_filename, protocol_bytes, &state.config.labware_dir)
        .await
    {
        Ok(id) => id,
        Err(e) => {
            let code = if e.contains("analysis") { "4000" } else { "5000" };
            record_system_error(
                &state.pool,
                None,
                code,
                "ProtocolUploadOrAnalysisFailed",
                &e,
                json!({"stage": "trigger_run.upload", "batch_id": batch_id, "protocol": protocol_filename, "triggered_by": input.triggered_by}),
            )
            .await;
            return Err(err_resp(StatusCode::BAD_GATEWAY, e));
        }
    };

    let (rt_files, data_file_id) = if protocol_text.contains("well_map_csv") || is_mock_robot {
        let csv_str = build_well_map_csv(&wells);
        let fid = match state
            .robot
            .upload_data_file(&format!("batch_{}_wells.csv", batch_id), csv_str.into_bytes())
            .await
        {
            Ok(id) => id,
            Err(e) => {
                record_system_error(
                    &state.pool,
                    None,
                    "5000",
                    "DataFileUploadFailed",
                    &e,
                    json!({"stage": "trigger_run.data_file", "batch_id": batch_id}),
                )
                .await;
                return Err(err_resp(StatusCode::BAD_GATEWAY, e));
            }
        };
        (json!({ "well_map_csv": fid }), Some(fid))
    } else {
        (json!({}), None)
    };

    let (pm1_well_opt, bead_well_opt) =
        validate_a1_reagent_wells(input.pm1_well.as_deref(), input.bead_well.as_deref())?;
    let mut rt_params = json!({
        "batch_mode": batch.mode,
        "sample_count": effective_sample_count,
    });
    if let Some(elution_ul) = input.elution_volume_ul {
        rt_params["elution_volume_ul"] = json!(elution_ul);
    }
    if let Some(w) = pm1_well_opt.filter(|_| protocol_text.contains("variable_name=\"pm1_well\"")) {
        rt_params["pm1_well"] = json!(w);
    }
    if let Some(w) = bead_well_opt.filter(|_| protocol_text.contains("variable_name=\"bead_well\"")) {
        rt_params["bead_well"] = json!(w);
    }
    tips::inject_protocol_runtime_params(
        &state.pool,
        &protocol_text,
        &mut rt_params,
        is_mock_robot,
        input.mock_outcome.as_deref(),
    )
    .await;

    let opentrons_run_id = match state
        .robot
        .create_run(&remote_protocol_id, rt_params, rt_files)
        .await
    {
        Ok(id) => id,
        Err(e) => {
            record_system_error(
                &state.pool,
                None,
                "4000",
                "CreateRunFailed",
                &e,
                json!({"stage": "trigger_run.create_run", "batch_id": batch_id, "protocol": protocol_filename}),
            )
            .await;
            return Err(err_resp(StatusCode::BAD_GATEWAY, e));
        }
    };

    if let Ok(offsets) = state.robot.get_labware_offsets().await {
        let _ = state.robot.attach_labware_offsets(&opentrons_run_id, &offsets).await;
    }

    // Do NOT auto-send "play": leave the run staged ("idle") on Flex so the operator
    // can review deck/parameters on the touchscreen or Opentrons App before starting.
    let effective_elution_ul = match input.elution_volume_ul {
        Some(v) if v > 0 => v.clamp(15, 100),
        _ => {
            if batch.mode == "MORNING_OV" {
                30
            } else {
                15
            }
        }
    };
    let init_total_steps = crate::models::default_total_steps(&assay_type, &protocol_name);
    let init_step_title = Some("장비 시작(Play) 대기 중".to_string());
    let run_record = sqlx::query_as::<_, RunRecord>(
        r#"
        INSERT INTO runs (batch_id, protocol_id, run_mode, assay_type, protocol_name, sample_count,
                          elution_volume_ul, commit_hash, opentrons_run_id, status, triggered_by,
                          checklist_snapshot, total_steps, step_title)
        VALUES ($1, $2, 'batch', $3, $4, $5, $6, $7, $8, 'idle', $9, $10, $11, $12)
        RETURNING id, batch_id, protocol_id, run_mode, assay_type, protocol_name, sample_count,
                  elution_volume_ul, commit_hash, opentrons_run_id, status, triggered_by,
                  checklist_snapshot, error_summary, progress_pct, current_step, total_steps,
                  step_title, step_detail, executed_commands, started_at, ended_at
        "#,
    )
    .bind(batch_id)
    .bind(protocol_id)
    .bind(&assay_type)
    .bind(&protocol_name)
    .bind(effective_sample_count)
    .bind(effective_elution_ul)
    .bind(&commit_hash)
    .bind(&opentrons_run_id)
    .bind(input.triggered_by.trim())
    .bind(&input.checklist_snapshot)
    .bind(init_total_steps)
    .bind(&init_step_title)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = sqlx::query(
        r#"
        INSERT INTO robot_logs (run_id, log_level, detail, raw_payload)
        VALUES ($1, 'info', $2, $3)
        "#,
    )
    .bind(run_record.id)
    .bind(format!(
        "Batch protocol staged (idle) by {} ({}, {} samples, elution={} uL)",
        run_record.triggered_by,
        protocol_name,
        effective_sample_count,
        effective_elution_ul
    ))
    .bind(json!({"protocol_id": remote_protocol_id, "data_file_id": data_file_id}))
    .execute(&state.pool)
    .await;

    let _ = state.events_tx.send(SseEvent {
        event_type: "run_staged".to_string(),
        batch_id: Some(batch_id),
        run_id: Some(run_record.id),
        status: Some("idle".to_string()),
        message: Some(format!("프로토콜 전송 완료 · 설정 확인 후 시작 대기 ({})", run_record.triggered_by)),
        timestamp: Utc::now(),
    });

    Ok((StatusCode::CREATED, Json(run_record)))
}

async fn trigger_quick_run(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<QuickRunInput>,
) -> Result<(StatusCode, Json<RunRecord>), (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;

    let _launch_guard = state.run_launch_lock.try_lock().map_err(|_| {
        err_resp(
            StatusCode::CONFLICT,
            "다른 작업이 현재 로봇으로 프로토콜을 전송 중입니다. 잠시 후 다시 시도하세요.",
        )
    })?;

    ensure_launch_ready(&state, &input.triggered_by).await?;

    if !matches!(
        input.assay_type.as_str(),
        "miniprep" | "pcr_purification" | "gel_purification" | "midiprep"
    ) {
        return Err(err_resp(StatusCode::BAD_REQUEST, "지원하지 않는 실험 종류입니다."));
    }

    let max_samples = if input.assay_type == "miniprep" { 32 } else { 96 };
    if !(1..=max_samples).contains(&input.sample_count) {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!("샘플 수는 1~{} 사이여야 합니다.", max_samples),
        ));
    }
    validate_elution_volume(input.elution_volume_ul)?;

    let protocol: Option<Protocol> = if let Some(pid) = input.protocol_id {
        let found = sqlx::query_as::<_, Protocol>(
            "SELECT id, name, file_path, commit_hash, batch_mode, assay_type, vendor_kit, is_active, deployed_at FROM protocols WHERE id = $1",
        )
        .bind(pid)
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .ok_or_else(|| {
            err_resp(
                StatusCode::NOT_FOUND,
                format!("지정한 프로토콜(ID #{})을 찾을 수 없습니다.", pid),
            )
        })?;
        if found.assay_type != input.assay_type {
            return Err(err_resp(
                StatusCode::BAD_REQUEST,
                format!(
                    "선택한 프로토콜({})은 '{}' 실험용입니다 ('{}'과 불일치).",
                    found.name, found.assay_type, input.assay_type
                ),
            ));
        }
        Some(found)
    } else {
        sqlx::query_as::<_, Protocol>(
            "SELECT id, name, file_path, commit_hash, batch_mode, assay_type, vendor_kit, is_active, deployed_at FROM protocols WHERE assay_type = $1 AND is_active = TRUE ORDER BY deployed_at DESC LIMIT 1",
        )
        .bind(&input.assay_type)
        .fetch_optional(&state.pool)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    };

    let (protocol_filename, protocol_bytes, protocol_id, protocol_name, commit_hash) = match protocol {
        Some(p) => {
            let (fname, bytes) = load_protocol_bytes(&state, &p)?;
            (fname, bytes, Some(p.id), p.name, p.commit_hash)
        }
        None => {
            if !state.config.robot_url.contains("mock") && !state.config.robot_url.contains("127.0.0.1") && !state.config.robot_url.contains("localhost") {
                return Err(err_resp(
                    StatusCode::BAD_REQUEST,
                    format!("선택한 실험({})에 등록된 프로토콜 파일이 아직 없습니다. 탭 3에서 .py 파일을 등록해 주세요.", input.assay_type),
                ));
            }
            let stub = format!(
                "# Mock Quick Run stub (assay={})\nrequirements = {{'robotType': 'Flex', 'apiLevel': '2.22'}}\ndef run(protocol): pass\n",
                input.assay_type
            );
            (
                format!("mock_{}.py", input.assay_type),
                stub.into_bytes(),
                None,
                format!("{} (테스트 모드)", input.assay_type),
                state.config.git_commit_hash.clone(),
            )
        }
    };

    let protocol_text = String::from_utf8_lossy(&protocol_bytes).into_owned();
    let is_mock_robot = state.robot.is_mock();
    if !is_mock_robot {
        let healthy_real = state
            .robot
            .health()
            .await
            .map(|v| !crate::robot_client::RobotClient::is_mock_health_payload(&v))
            .unwrap_or(false);
        if !healthy_real {
            let _ = try_auto_discover_robot(&state).await;
        }
    }

    let remote_protocol_id = match state
        .robot
        .upload_protocol_and_labware(&protocol_filename, protocol_bytes, &state.config.labware_dir)
        .await
    {
        Ok(id) => id,
        Err(e) => {
            let code = if e.contains("analysis") { "4000" } else { "5000" };
            record_system_error(
                &state.pool,
                None,
                code,
                "ProtocolUploadOrAnalysisFailed",
                &e,
                json!({"stage": "quick_run.upload", "assay_type": input.assay_type, "sample_count": input.sample_count, "protocol": protocol_filename, "triggered_by": input.triggered_by}),
            )
            .await;
            return Err(err_resp(StatusCode::BAD_GATEWAY, e));
        }
    };

    let (pm1_well_opt, bead_well_opt) =
        validate_a1_reagent_wells(input.pm1_well.as_deref(), input.bead_well.as_deref())?;
    let mut rt_params = json!({
        "batch_mode": input.batch_mode.as_deref().unwrap_or("MORNING_OV"),
        "sample_count": input.sample_count,
    });
    if let Some(elution_ul) = input.elution_volume_ul.filter(|v| (0..=100).contains(v)) {
        rt_params["elution_volume_ul"] = json!(elution_ul);
    }
    if let Some(w) = pm1_well_opt.filter(|_| protocol_text.contains("variable_name=\"pm1_well\"")) {
        rt_params["pm1_well"] = json!(w);
    }
    if let Some(w) = bead_well_opt.filter(|_| protocol_text.contains("variable_name=\"bead_well\"")) {
        rt_params["bead_well"] = json!(w);
    }
    let init_total_steps = crate::models::default_total_steps(&input.assay_type, &protocol_name);
    let max_stage = init_total_steps.max(1);
    let step_range: Option<(i32, i32)> = match (input.start_step, input.end_step) {
        (Some(s), Some(e)) => Some((s, e)),
        (Some(s), None) => Some((s, s)),
        (None, Some(e)) => Some((1, e)),
        (None, None) => None,
    };
    let mut is_step_test = false;
    let mut display_protocol_name = protocol_name.clone();
    if let Some((s, e)) = step_range {
        if s < 1 || e < s || e > max_stage {
            return Err(err_resp(
                StatusCode::BAD_REQUEST,
                format!("단계 테스트 범위가 올바르지 않습니다 (1~{} 범위, 시작 <= 종료).", max_stage),
            ));
        }
        if !protocol_text.contains("variable_name=\"start_step\"")
            || !protocol_text.contains("variable_name=\"end_step\"")
        {
            return Err(err_resp(
                StatusCode::BAD_REQUEST,
                "선택한 프로토콜 파일은 아직 단계별 부분 실행(start_step/end_step)을 지원하지 않습니다.",
            ));
        }
        if !(s == 1 && e == max_stage) {
            is_step_test = true;
            rt_params["start_step"] = json!(s);
            rt_params["end_step"] = json!(e);
            let range_tag = if s == e {
                format!("Step {}", s)
            } else {
                format!("Step {}~{}", s, e)
            };
            display_protocol_name = format!("[단계 테스트 {}] {}", range_tag, protocol_name);
        }
    }
    tips::inject_protocol_runtime_params(
        &state.pool,
        &protocol_text,
        &mut rt_params,
        is_mock_robot,
        input.mock_outcome.as_deref(),
    )
    .await;

    let opentrons_run_id = match state
        .robot
        .create_run(&remote_protocol_id, rt_params, json!({}))
        .await
    {
        Ok(id) => id,
        Err(e) => {
            record_system_error(
                &state.pool,
                None,
                "4000",
                "CreateRunFailed",
                &e,
                json!({"stage": "quick_run.create_run", "assay_type": input.assay_type, "sample_count": input.sample_count, "protocol": protocol_filename}),
            )
            .await;
            return Err(err_resp(StatusCode::BAD_GATEWAY, e));
        }
    };

    if let Ok(offsets) = state.robot.get_labware_offsets().await {
        let _ = state.robot.attach_labware_offsets(&opentrons_run_id, &offsets).await;
    }

    // Stage only ("idle"): operator reviews settings on Flex/App before pressing Play.
    let effective_elution_ul = match input.elution_volume_ul {
        Some(v) if v > 0 => v.clamp(15, 100),
        _ => {
            if input.batch_mode.as_deref() == Some("AFTERNOON_FAST") {
                15
            } else {
                30
            }
        }
    };
    let run_mode_val = if is_step_test { "step_test" } else { "quick" };
    let init_step_title = Some(if is_step_test {
        "단계 테스트 시작(Play) 대기 중".to_string()
    } else {
        "장비 시작(Play) 대기 중".to_string()
    });
    let run_record = sqlx::query_as::<_, RunRecord>(
        r#"
        INSERT INTO runs (batch_id, protocol_id, run_mode, assay_type, protocol_name, sample_count,
                          elution_volume_ul, commit_hash, opentrons_run_id, status, triggered_by,
                          checklist_snapshot, total_steps, step_title)
        VALUES (NULL, $1, $2, $3, $4, $5, $6, $7, $8, 'idle', $9, $10, $11, $12)
        RETURNING id, batch_id, protocol_id, run_mode, assay_type, protocol_name, sample_count,
                  elution_volume_ul, commit_hash, opentrons_run_id, status, triggered_by,
                  checklist_snapshot, error_summary, progress_pct, current_step, total_steps,
                  step_title, step_detail, executed_commands, started_at, ended_at
        "#,
    )
    .bind(protocol_id)
    .bind(run_mode_val)
    .bind(&input.assay_type)
    .bind(&display_protocol_name)
    .bind(input.sample_count)
    .bind(effective_elution_ul)
    .bind(&commit_hash)
    .bind(&opentrons_run_id)
    .bind(input.triggered_by.trim())
    .bind(&input.checklist_snapshot)
    .bind(init_total_steps)
    .bind(&init_step_title)
    .fetch_one(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let _ = sqlx::query(
        r#"
        INSERT INTO robot_logs (run_id, log_level, detail, raw_payload)
        VALUES ($1, 'info', $2, $3)
        "#,
    )
    .bind(run_record.id)
    .bind(format!(
        "Quick protocol staged (idle) by {} ({}, {} samples, elution={} uL)",
        run_record.triggered_by,
        protocol_name,
        input.sample_count,
        effective_elution_ul
    ))
    .bind(json!({"protocol_id": remote_protocol_id, "assay_type": input.assay_type}))
    .execute(&state.pool)
    .await;

    let _ = state.events_tx.send(SseEvent {
        event_type: "run_staged".to_string(),
        batch_id: None,
        run_id: Some(run_record.id),
        status: Some("idle".to_string()),
        message: Some(format!("프로토콜 전송 완료 · 설정 확인 대기 ({} · {}개)", protocol_name, input.sample_count)),
        timestamp: Utc::now(),
    });

    Ok((StatusCode::CREATED, Json(run_record)))
}

async fn list_recent_runs(
    State(state): State<AppState>,
) -> Result<Json<Vec<RunRecord>>, (StatusCode, Json<Value>)> {
    let runs = sqlx::query_as::<_, RunRecord>(
        r#"
        SELECT id, batch_id, protocol_id, run_mode, assay_type, protocol_name, sample_count,
               elution_volume_ul, commit_hash, opentrons_run_id, status, triggered_by,
               checklist_snapshot, error_summary, progress_pct, current_step, total_steps,
               step_title, step_detail, executed_commands, started_at, ended_at
        FROM runs
        ORDER BY started_at DESC
        LIMIT 30
        "#,
    )
    .fetch_all(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(runs))
}

async fn issue_run_action(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(run_id): AxumPath<i64>,
    Json(input): Json<RunActionInput>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;
    if !matches!(input.action.as_str(), "play" | "pause" | "stop") {
        return Err(err_resp(StatusCode::BAD_REQUEST, "action은 play, pause, stop 중 하나여야 합니다."));
    }

    let run = sqlx::query_as::<_, RunRecord>(
        r#"
        SELECT id, batch_id, protocol_id, run_mode, assay_type, protocol_name, sample_count,
               elution_volume_ul, commit_hash, opentrons_run_id, status, triggered_by,
               checklist_snapshot, error_summary, progress_pct, current_step, total_steps,
               step_title, step_detail, executed_commands, started_at, ended_at
        FROM runs WHERE id = $1
        "#,
    )
    .bind(run_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "실행 기록을 찾을 수 없습니다."))?;

    if matches!(run.status.as_str(), "succeeded" | "failed" | "stopped") {
        return Err(err_resp(
            StatusCode::CONFLICT,
            format!("이미 종료된 작업({})에는 제어 명령을 보낼 수 없습니다.", run.status),
        ));
    }

    // Before stopping, flush all latest Flex run & command errors into PostgreSQL so zero errors are lost on E-Stop!
    if input.action == "stop" {
        let _ = sync_run_errors_from_robot(&state, &run).await;
    }

    if let Err(e) = state
        .robot
        .issue_action(&run.opentrons_run_id, &input.action)
        .await
    {
        record_system_error(
            &state.pool,
            Some(run.id),
            "5000",
            "RunActionFailed",
            &e,
            json!({"action": input.action, "opentrons_run_id": run.opentrons_run_id}),
        )
        .await;
        return Err(err_resp(StatusCode::BAD_GATEWAY, e));
    }

    match input.action.as_str() {
        "play" => {
            let _ = sqlx::query("UPDATE runs SET status = 'running' WHERE id = $1")
                .bind(run.id)
                .execute(&state.pool)
                .await;
            if let Some(bid) = run.batch_id {
                let _ = sqlx::query("UPDATE batches SET status = 'running' WHERE id = $1")
                    .bind(bid)
                    .execute(&state.pool)
                    .await;
            }
        }
        "pause" => {
            let _ = sqlx::query("UPDATE runs SET status = 'paused' WHERE id = $1")
                .bind(run.id)
                .execute(&state.pool)
                .await;
        }
        "stop" => {
            // Re-sync one more time right after stop in case Flex emitted a final error on stop
            let _ = sync_run_errors_from_robot(&state, &run).await;
            let _ = sqlx::query("UPDATE runs SET status = 'stopped', ended_at = NOW() WHERE id = $1")
                .bind(run.id)
                .execute(&state.pool)
                .await;
            if let Some(bid) = run.batch_id {
                let _ = sqlx::query(
                    "UPDATE batches SET status = 'failed' WHERE id = $1 AND status = 'running'",
                )
                .bind(bid)
                .execute(&state.pool)
                .await;
            }
        }
        _ => {}
    }

    let next_status = match input.action.as_str() {
        "play" => "running",
        "pause" => "paused",
        "stop" => "stopped",
        _ => run.status.as_str(),
    };

    let _ = sqlx::query(
        "INSERT INTO robot_logs (run_id, log_level, detail, raw_payload) VALUES ($1, 'info', $2, $3)",
    )
    .bind(run.id)
    .bind(format!("Operator issued action: {}", input.action))
    .bind(json!({"action": input.action}))
    .execute(&state.pool)
    .await;

    let _ = state.events_tx.send(SseEvent {
        event_type: "run_status".to_string(),
        batch_id: run.batch_id,
        run_id: Some(run.id),
        status: Some(next_status.to_string()),
        message: Some(format!("작업 제어 명령 실행: {}", input.action)),
        timestamp: Utc::now(),
    });

    Ok(Json(json!({ "ok": true, "run_id": run.id, "action": input.action })))
}

fn is_safe_protocol_filename(name: &str) -> bool {
    let trimmed = name.trim();
    !trimmed.is_empty()
        && !trimmed.contains("..")
        && !trimmed.contains('/')
        && !trimmed.contains('\\')
        && trimmed.ends_with(".py")
}

async fn download_batch_csv(
    State(state): State<AppState>,
    AxumPath(batch_id): AxumPath<i64>,
) -> Result<Response, (StatusCode, Json<Value>)> {
    let batch = sqlx::query_as::<_, Batch>(
        r#"
        SELECT id, batch_date, mode, cutoff_at, scheduled_run_at, gap_policy, status,
               total_samples, created_at, locked_at
        FROM batches WHERE id = $1
        "#,
    )
    .bind(batch_id)
    .fetch_optional(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
    .ok_or_else(|| err_resp(StatusCode::NOT_FOUND, "배치를 찾을 수 없습니다."))?;

    let wells = sqlx::query_as::<_, WellAssignmentWithRequester>(
        r#"
        SELECT w.id, w.batch_id, w.request_id, r.requester_name, w.plate_index,
               w.well_pos, w.slot_type, w.sample_label, w.is_flagged
        FROM well_assignments w
        LEFT JOIN sample_requests r ON r.id = w.request_id
        WHERE w.batch_id = $1
        ORDER BY w.plate_index ASC, w.id ASC
        "#,
    )
    .bind(batch_id)
    .fetch_all(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let csv = format!("\u{FEFF}{}", build_well_map_csv(&wells));
    let filename = format!("plate_map_{}_{}.csv", batch.batch_date, batch.mode);
    Ok((
        [
            (header::CONTENT_TYPE, "text/csv; charset=utf-8".to_string()),
            (
                header::CONTENT_DISPOSITION,
                format!("attachment; filename=\"{}\"", filename),
            ),
        ],
        csv,
    )
        .into_response())
}

#[derive(Debug, Deserialize)]
struct LogFilter {
    error_code: Option<String>,
    run_id: Option<i64>,
    level: Option<String>,
}

async fn list_logs(
    State(state): State<AppState>,
    Query(filter): Query<LogFilter>,
) -> Result<Json<Vec<RobotLog>>, (StatusCode, Json<Value>)> {
    let logs = sqlx::query_as::<_, RobotLog>(
        r#"
        SELECT id, run_id, log_level, error_code, error_type, detail, raw_payload, created_at
        FROM robot_logs
        WHERE ($1::TEXT IS NULL OR error_code = $1)
          AND ($2::BIGINT IS NULL OR run_id = $2)
          AND ($3::TEXT IS NULL OR log_level = $3)
        ORDER BY created_at DESC
        LIMIT 200
        "#,
    )
    .bind(
        filter
            .error_code
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
    )
    .bind(filter.run_id)
    .bind(
        filter
            .level
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
    )
    .fetch_all(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(logs))
}

async fn list_protocols(
    State(state): State<AppState>,
) -> Result<Json<Vec<Protocol>>, (StatusCode, Json<Value>)> {
    let list = sqlx::query_as::<_, Protocol>(
        "SELECT id, name, file_path, commit_hash, batch_mode, assay_type, vendor_kit, is_active, deployed_at FROM protocols ORDER BY assay_type ASC, deployed_at DESC LIMIT 50",
    )
    .fetch_all(&state.pool)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(list))
}

async fn register_protocol(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<RegisterProtocolInput>,
) -> Result<(StatusCode, Json<Protocol>), (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;
    let proto_name = input.name.trim();
    if proto_name.is_empty() {
        return Err(err_resp(StatusCode::BAD_REQUEST, "프로토콜 이름을 입력하세요."));
    }
    if proto_name.chars().count() > 100 || input.vendor_kit.trim().chars().count() > 80 {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "프로토콜 이름은 100자, 키트/제조사는 80자 이내로 입력하세요.",
        ));
    }
    if !is_safe_protocol_filename(&input.file_path) {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "file_path는 상위 경로(..)나 슬래시 없는 .py 파일명이어야 합니다.",
        ));
    }
    let full_path = Path::new(&state.config.protocols_dir).join(input.file_path.trim());
    if !full_path.is_file() {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            format!(
                "protocols/{} 파일이 서버에 존재하지 않습니다. 파일명을 확인하세요.",
                input.file_path.trim()
            ),
        ));
    }
    if !matches!(input.batch_mode.as_str(), "MORNING_OV" | "AFTERNOON_FAST" | "ANY") {
        return Err(err_resp(
            StatusCode::BAD_REQUEST,
            "batch_mode는 MORNING_OV, AFTERNOON_FAST 또는 ANY여야 합니다.",
        ));
    }
    if !matches!(
        input.assay_type.as_str(),
        "miniprep" | "pcr_purification" | "gel_purification" | "midiprep"
    ) {
        return Err(err_resp(StatusCode::BAD_REQUEST, "지원하지 않는 실험 종류입니다."));
    }

    let mut tx = state
        .pool
        .begin()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    if input.batch_mode != "ANY" {
        sqlx::query("UPDATE protocols SET is_active = FALSE WHERE batch_mode = $1 AND assay_type = $2 AND is_active = TRUE")
            .bind(&input.batch_mode)
            .bind(&input.assay_type)
            .execute(&mut *tx)
            .await
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    }

    let commit_hash = input
        .commit_hash
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| state.config.git_commit_hash.clone());

    let row = sqlx::query_as::<_, Protocol>(
        r#"
        INSERT INTO protocols (name, file_path, commit_hash, batch_mode, assay_type, vendor_kit, is_active)
        VALUES ($1, $2, $3, $4, $5, $6, TRUE)
        RETURNING id, name, file_path, commit_hash, batch_mode, assay_type, vendor_kit, is_active, deployed_at
        "#,
    )
    .bind(input.name.trim())
    .bind(input.file_path.trim())
    .bind(commit_hash)
    .bind(&input.batch_mode)
    .bind(&input.assay_type)
    .bind(input.vendor_kit.trim())
    .fetch_one(&mut *tx)
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    tx.commit()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok((StatusCode::CREATED, Json(row)))
}

async fn list_protocol_files(
    State(state): State<AppState>,
) -> Result<Json<Vec<Value>>, (StatusCode, Json<Value>)> {
    let dir = Path::new(&state.config.protocols_dir);
    let mut files: Vec<Value> = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) == Some("py") {
                if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
                    files.push(json!({
                        "file_path": name,
                        "size_bytes": size,
                        "exists": true
                    }));
                }
            }
        }
    }
    files.sort_by(|a, b| {
        a["file_path"]
            .as_str()
            .unwrap_or("")
            .cmp(b["file_path"].as_str().unwrap_or(""))
    });
    Ok(Json(files))
}

async fn get_protocol_file_content(
    State(state): State<AppState>,
    AxumPath(filename): AxumPath<String>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    if !is_safe_protocol_filename(&filename) {
        return Err(err_resp(StatusCode::BAD_REQUEST, "올바른 .py 파일명이 아닙니다."));
    }
    let full_path = Path::new(&state.config.protocols_dir).join(&filename);
    let content = std::fs::read_to_string(&full_path).map_err(|_| {
        err_resp(
            StatusCode::NOT_FOUND,
            format!("protocols/{} 파일을 찾을 수 없습니다.", filename),
        )
    })?;
    Ok(Json(json!({
        "file_path": filename,
        "content": content
    })))
}

async fn deploy_status(State(state): State<AppState>) -> Json<Value> {
    let active = active_run_count(&state).await;
    let maintenance = state.maintenance_mode.load(Ordering::SeqCst);
    Json(json!({
        "active_runs": active,
        "deploy_locked": active > 0,
        "maintenance_mode": maintenance,
        "commit_hash": state.config.git_commit_hash,
    }))
}

async fn set_maintenance_mode(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(input): Json<MaintenanceModeInput>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    require_admin(&headers, &state)?;
    if input.enabled && active_run_count(&state).await > 0 {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "실행 중인 로봇 작업이 있어 유지보수 잠금을 켤 수 없습니다.",
        ));
    }
    state.maintenance_mode.store(input.enabled, Ordering::SeqCst);
    Ok(Json(json!({ "ok": true, "maintenance_mode": input.enabled })))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_constant_time_eq() {
        assert!(constant_time_eq(b"1234", b"1234"));
        assert!(!constant_time_eq(b"1234", b"1235"));
        assert!(!constant_time_eq(b"1234", b"12345"));
        assert!(constant_time_eq(b"", b""));
    }

    #[test]
    fn test_is_safe_protocol_filename() {
        assert!(is_safe_protocol_filename("maglisto_k3601_flex_v27.py"));
        assert!(!is_safe_protocol_filename("../secret.py"));
        assert!(!is_safe_protocol_filename("sub/file.py"));
        assert!(!is_safe_protocol_filename("sub\\file.py"));
        assert!(!is_safe_protocol_filename("not_python.txt"));
        assert!(!is_safe_protocol_filename("   "));
    }

    #[test]
    fn test_csv_escape_formula_and_rfc4180() {
        assert_eq!(csv_escape("normal_label"), "normal_label");
        assert_eq!(csv_escape("=CMD|' /C calc'!A0"), "'=CMD|' /C calc'!A0");
        assert_eq!(csv_escape("+SUM(A1:A2)"), "'+SUM(A1:A2)");
        assert_eq!(csv_escape("a,b\"c\nd"), "\"a,b\"\"c d\"");
    }
}
