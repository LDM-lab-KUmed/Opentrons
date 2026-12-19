-- Initial schema for Opentrons Flex central automation server
-- All timestamps use TIMESTAMPTZ (application operates in Asia/Seoul)
-- Migrations follow expand-and-contract rules for safe app rollbacks.

CREATE TABLE IF NOT EXISTS protocols (
    id BIGSERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    file_path TEXT NOT NULL,
    commit_hash TEXT NOT NULL,
    batch_mode TEXT NOT NULL CHECK (batch_mode IN ('MORNING_OV', 'AFTERNOON_FAST')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    deployed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_protocols_mode_active
    ON protocols (batch_mode, is_active, deployed_at DESC);

CREATE TABLE IF NOT EXISTS batches (
    id BIGSERIAL PRIMARY KEY,
    batch_date DATE NOT NULL,
    mode TEXT NOT NULL CHECK (mode IN ('MORNING_OV', 'AFTERNOON_FAST')),
    cutoff_at TIMESTAMPTZ NOT NULL,
    scheduled_run_at TIMESTAMPTZ NOT NULL,
    gap_policy TEXT NOT NULL DEFAULT 'new_column'
        CHECK (gap_policy IN ('none', 'one_well', 'new_column', 'one_column')),
    status TEXT NOT NULL DEFAULT 'open'
        CHECK (status IN ('open', 'locked', 'running', 'completed', 'failed', 'cancelled')),
    total_samples INTEGER NOT NULL DEFAULT 0 CHECK (total_samples >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    locked_at TIMESTAMPTZ,
    UNIQUE (batch_date, mode)
);

CREATE INDEX IF NOT EXISTS idx_batches_date_mode
    ON batches (batch_date DESC, mode);

CREATE TABLE IF NOT EXISTS sample_requests (
    id BIGSERIAL PRIMARY KEY,
    batch_id BIGINT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
    requester_name TEXT NOT NULL,
    sample_count INTEGER NOT NULL CHECK (sample_count > 0 AND sample_count <= 96),
    sample_prefix TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    edit_token_hash TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued'
        CHECK (status IN ('queued', 'assigned', 'deferred', 'cancelled')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sample_requests_batch_id
    ON sample_requests (batch_id, created_at ASC);

CREATE TABLE IF NOT EXISTS well_assignments (
    id BIGSERIAL PRIMARY KEY,
    batch_id BIGINT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
    request_id BIGINT REFERENCES sample_requests(id) ON DELETE SET NULL,
    plate_index INTEGER NOT NULL DEFAULT 1 CHECK (plate_index >= 1),
    well_pos TEXT NOT NULL,
    slot_type TEXT NOT NULL CHECK (slot_type IN ('sample', 'blank', 'control', 'empty')),
    sample_label TEXT NOT NULL DEFAULT '',
    is_flagged BOOLEAN NOT NULL DEFAULT FALSE,
    UNIQUE (batch_id, plate_index, well_pos)
);

CREATE INDEX IF NOT EXISTS idx_well_assignments_batch_id
    ON well_assignments (batch_id, plate_index, id ASC);

CREATE TABLE IF NOT EXISTS runs (
    id BIGSERIAL PRIMARY KEY,
    batch_id BIGINT NOT NULL REFERENCES batches(id) ON DELETE CASCADE,
    protocol_id BIGINT REFERENCES protocols(id) ON DELETE SET NULL,
    commit_hash TEXT NOT NULL,
    opentrons_run_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'idle',
    triggered_by TEXT NOT NULL,
    checklist_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    error_summary TEXT,
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ended_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_runs_batch_id
    ON runs (batch_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_runs_status
    ON runs (status);

CREATE TABLE IF NOT EXISTS robot_logs (
    id BIGSERIAL PRIMARY KEY,
    run_id BIGINT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    log_level TEXT NOT NULL DEFAULT 'info',
    error_code TEXT,
    error_type TEXT,
    detail TEXT NOT NULL,
    raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_robot_logs_run_id
    ON robot_logs (run_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_robot_logs_error_code
    ON robot_logs (error_code) WHERE error_code IS NOT NULL;
