export type BatchMode = 'MORNING_OV' | 'AFTERNOON_FAST';
export type ProtocolBatchMode = 'MORNING_OV' | 'AFTERNOON_FAST' | 'ANY';
export type AssayType = 'miniprep' | 'pcr_purification' | 'gel_purification' | 'midiprep';
export type GapPolicy = 'none' | 'one_well' | 'new_column' | 'one_column';

export interface Batch {
  id: number;
  batch_date: string;
  mode: BatchMode;
  cutoff_at: string;
  scheduled_run_at: string;
  gap_policy: GapPolicy;
  status: string;
  total_samples: number;
  created_at: string;
  locked_at: string | null;
}

export interface SampleRequest {
  id: number;
  batch_id: number;
  requester_name: string;
  sample_count: number;
  sample_prefix: string;
  note: string;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface WellAssignment {
  id: number;
  batch_id: number;
  request_id: number | null;
  requester_name: string | null;
  plate_index: number;
  well_pos: string;
  slot_type: 'sample' | 'blank' | 'control' | 'empty';
  sample_label: string;
  is_flagged: boolean;
}

export interface RunRecord {
  id: number;
  batch_id: number | null;
  protocol_id: number | null;
  run_mode: 'batch' | 'quick' | string;
  assay_type: AssayType | string;
  protocol_name: string;
  sample_count: number;
  elution_volume_ul?: number;
  commit_hash: string;
  opentrons_run_id: string;
  status: string;
  triggered_by: string;
  checklist_snapshot: Record<string, boolean>;
  error_summary: string | null;
  progress_pct?: number;
  current_step?: number;
  total_steps?: number;
  step_title?: string | null;
  step_detail?: string | null;
  executed_commands?: number;
  started_at: string;
  ended_at: string | null;
}

export interface RunProgressEvent {
  run_id: number;
  batch_id: number | null;
  status: string;
  progress_pct: number;
  current_step: number;
  total_steps: number;
  step_title: string | null;
  step_detail: string | null;
  executed_commands: number;
}

export interface BatchDetail {
  batch: Batch;
  requests: SampleRequest[];
  wells: WellAssignment[];
  latest_run: RunRecord | null;
}

export interface RobotLog {
  id: number;
  run_id: number | null;
  log_level: string;
  error_code: string | null;
  error_type: string | null;
  detail: string;
  raw_payload: unknown;
  created_at: string;
}

export interface Protocol {
  id: number;
  name: string;
  file_path: string;
  commit_hash: string;
  batch_mode: ProtocolBatchMode;
  assay_type: AssayType;
  vendor_kit: string;
  is_active: boolean;
  deployed_at: string;
}

export interface HealthResponse {
  ok: boolean;
  db: string;
  robot_url?: string;
  robot: {
    connected: boolean;
    info?: { name?: string; robot_model?: string; api_version?: string };
    error?: string;
  };
  active_runs: number;
  maintenance_mode: boolean;
  deploy_locked: boolean;
  commit_hash: string;
  commit_message?: string;
  deployed_at?: string;
}

export interface MetaResponse {
  commit_hash: string;
  commit_message?: string;
  deployed_at?: string;
  github_repo_url: string;
  rollback_workflow_url: string;
  default_gap_policy: GapPolicy;
  morning_run_time: string;
  morning_cutoff_time: string;
  afternoon_run_time: string;
  afternoon_cutoff_time: string;
  robot_url: string;
  active_protocols: Protocol[];
}

export interface TipRackSummary {
  rack_slot: string;
  tip_type: string;
  capacity: number;
  used_tips: number;
  remaining_tips: number;
  used_cols: number;
  remaining_cols: number;
  needed_tips: number;
  needed_cols: number;
  needs_spare_or_refill: boolean;
  present_mask: string;
  updated_at: string;
}

export interface TipRunLogItem {
  id: number;
  protocol_name: string;
  sample_count: number;
  elution_volume_ul: number;
  tips_1000_used: number;
  tips_200_used: number;
  started_at: string;
}

export interface TipStatusResponse {
  kit: string;
  sample_count: number;
  elution_volume_ul: number;
  d2_1000: TipRackSummary;
  a2_200: TipRackSummary;
  b4_spare_required: boolean;
  c4_spare_required: boolean;
  remaining_runs_estimate?: number;
  log_sync_needed?: boolean;
  recent_runs?: TipRunLogItem[];
  recommendation_ko: string;
}

export interface PlateAlternativeOption {
  start_col: number;
  start_row: number;
  label_ko: string;
  cols_used: number[];
}

export interface PlatePlanSummary {
  needs_new_plate: boolean;
  stages: number;
  stage_names: string[];
  planned_mask: string;
  next_used_mask: string;
  planned_well_count: number;
  chosen_start_col: number;
  chosen_start_row: number;
  summary_ko: string;
}

export interface PlateRunLogItem {
  id: number;
  protocol_name: string;
  sample_count: number;
  elution_volume_ul: number;
  triggered_by: string;
  status: string;
  c2_used_wells_mask: string | null;
  started_at: string;
  ended_at: string | null;
}

export interface PlateStatusResponse {
  slot: string;
  plate_label: string;
  kit: string;
  sample_count: number;
  elution_volume_ul: number;
  used_mask: string;
  used_wells: number;
  remaining_wells: number;
  reuse_count: number;
  preferred_start_col: number;
  preferred_start_row: number;
  plan: PlatePlanSummary;
  alternatives: PlateAlternativeOption[];
  recent_runs: PlateRunLogItem[];
  updated_at: string;
}


