use chrono::{DateTime, NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sqlx::FromRow;

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct Protocol {
    pub id: i64,
    pub name: String,
    pub file_path: String,
    pub commit_hash: String,
    pub batch_mode: String,
    pub assay_type: String,
    pub vendor_kit: String,
    pub is_active: bool,
    pub deployed_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct Batch {
    pub id: i64,
    pub batch_date: NaiveDate,
    pub mode: String,
    pub cutoff_at: DateTime<Utc>,
    pub scheduled_run_at: DateTime<Utc>,
    pub gap_policy: String,
    pub status: String,
    pub total_samples: i32,
    pub created_at: DateTime<Utc>,
    pub locked_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct SampleRequest {
    pub id: i64,
    pub batch_id: i64,
    pub requester_name: String,
    pub sample_count: i32,
    pub sample_prefix: String,
    pub note: String,
    pub status: String,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct WellAssignmentWithRequester {
    pub id: i64,
    pub batch_id: i64,
    pub request_id: Option<i64>,
    pub requester_name: Option<String>,
    pub plate_index: i32,
    pub well_pos: String,
    pub slot_type: String,
    pub sample_label: String,
    pub is_flagged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct RunRecord {
    pub id: i64,
    pub batch_id: Option<i64>,
    pub protocol_id: Option<i64>,
    pub run_mode: String,
    pub assay_type: String,
    pub protocol_name: String,
    pub sample_count: i32,
    pub elution_volume_ul: i32,
    pub commit_hash: String,
    pub opentrons_run_id: String,
    pub status: String,
    pub triggered_by: String,
    pub checklist_snapshot: Value,
    pub error_summary: Option<String>,
    pub started_at: DateTime<Utc>,
    pub ended_at: Option<DateTime<Utc>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct RobotLog {
    pub id: i64,
    pub run_id: Option<i64>,
    pub log_level: String,
    pub error_code: Option<String>,
    pub error_type: Option<String>,
    pub detail: String,
    pub raw_payload: Value,
    pub created_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SseEvent {
    pub event_type: String,
    pub batch_id: Option<i64>,
    pub run_id: Option<i64>,
    pub status: Option<String>,
    pub message: Option<String>,
    pub timestamp: DateTime<Utc>,
}

// --- API Request / Response DTOs ---

#[derive(Debug, Deserialize)]
pub struct CreateSampleRequestInput {
    pub requester_name: String,
    pub sample_count: i32,
    #[serde(default)]
    pub sample_prefix: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Debug, Serialize)]
pub struct CreateSampleRequestResponse {
    pub request: SampleRequest,
    pub edit_token: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateSampleRequestInput {
    pub requester_name: Option<String>,
    pub sample_count: Option<i32>,
    pub sample_prefix: Option<String>,
    pub note: Option<String>,
    pub edit_token: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct DeleteSampleRequestQuery {
    pub edit_token: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateGapPolicyInput {
    pub gap_policy: String,
}

#[derive(Debug, Deserialize)]
pub struct UpdateRequestStatusInput {
    pub status: String,
}

#[derive(Debug, Deserialize)]
pub struct TriggerRunInput {
    pub triggered_by: String,
    pub checklist_snapshot: Value,
    #[serde(default)]
    pub protocol_id: Option<i64>,
    #[serde(default)]
    pub sample_count: Option<i32>,
    #[serde(default)]
    pub elution_volume_ul: Option<i32>,
    #[serde(default)]
    pub mock_outcome: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct QuickRunInput {
    pub assay_type: String, // miniprep | pcr_purification | gel_purification | midiprep
    #[serde(default)]
    pub protocol_id: Option<i64>,
    pub sample_count: i32,
    #[serde(default)]
    pub elution_volume_ul: Option<i32>,
    #[serde(default)]
    pub batch_mode: Option<String>,
    pub triggered_by: String,
    pub checklist_snapshot: Value,
    #[serde(default)]
    pub mock_outcome: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct RunActionInput {
    pub action: String, // play | pause | stop
}

#[derive(Debug, Deserialize)]
pub struct RegisterProtocolInput {
    pub name: String,
    pub file_path: String,
    pub batch_mode: String,
    #[serde(default = "default_assay_type")]
    pub assay_type: String,
    #[serde(default)]
    pub vendor_kit: String,
    pub commit_hash: Option<String>,
}

fn default_assay_type() -> String {
    "miniprep".to_string()
}

#[derive(Debug, Deserialize)]
pub struct MaintenanceModeInput {
    pub enabled: bool,
}

#[derive(Debug, Serialize)]
pub struct BatchDetailResponse {
    pub batch: Batch,
    pub requests: Vec<SampleRequest>,
    pub wells: Vec<WellAssignmentWithRequester>,
    pub latest_run: Option<RunRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, FromRow)]
pub struct TipInventoryRow {
    pub rack_slot: String,
    pub tip_type: String,
    pub capacity: i32,
    pub used_tips: i32,
    pub used_cols: i32,
    pub present_mask: String,
    pub last_run_id: Option<i64>,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TipRackSummary {
    pub rack_slot: String,
    pub tip_type: String,
    pub capacity: i32,
    pub used_tips: i32,
    pub remaining_tips: i32,
    pub used_cols: i32,
    pub remaining_cols: i32,
    pub needed_tips: i32,
    pub needed_cols: i32,
    pub needs_spare_or_refill: bool,
    pub present_mask: String,
    pub updated_at: DateTime<Utc>,
}

#[derive(Debug, Serialize)]
pub struct TipStatusResponse {
    pub kit: String,
    pub sample_count: i32,
    pub elution_volume_ul: i32,
    pub d2_1000: TipRackSummary,
    pub a2_200: TipRackSummary,
    pub b4_spare_required: bool,
    pub c4_spare_required: bool,
    pub recommendation_ko: String,
}

#[derive(Debug, Deserialize)]
pub struct TipStatusQuery {
    #[serde(default)]
    pub kit: Option<String>,
    #[serde(default)]
    pub sample_count: Option<i32>,
    #[serde(default)]
    pub elution_volume_ul: Option<i32>,
}

#[derive(Debug, Deserialize)]
pub struct TipResetInput {
    pub rack_slot: String, // "D2_1000" | "A2_200" | "ALL"
}

#[derive(Debug, Deserialize)]
pub struct TipSetInput {
    pub d2_used_cols: Option<i32>,      // 0..=12
    pub a2_used_tips: Option<i32>,      // 0..=96
    pub d2_present_mask: Option<String>, // 96-char '0'/'1' column-major
    pub a2_present_mask: Option<String>, // 96-char '0'/'1' column-major
}

