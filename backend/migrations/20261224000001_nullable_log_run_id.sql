-- Allow storing pre-run / launch / protocol analysis errors in robot_logs even before a run row exists.
ALTER TABLE robot_logs
    ALTER COLUMN run_id DROP NOT NULL;

CREATE INDEX IF NOT EXISTS idx_robot_logs_level_created
    ON robot_logs (log_level, created_at DESC);
