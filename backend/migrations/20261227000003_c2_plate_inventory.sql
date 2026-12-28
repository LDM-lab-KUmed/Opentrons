CREATE TABLE IF NOT EXISTS plate_inventory (
    slot TEXT PRIMARY KEY,
    plate_label TEXT NOT NULL DEFAULT 'C2 96 Deep-Well #1',
    used_mask TEXT NOT NULL DEFAULT REPEAT('0', 96),
    preferred_start_col INTEGER NOT NULL DEFAULT 0,
    preferred_start_row INTEGER NOT NULL DEFAULT 0,
    reuse_count INTEGER NOT NULL DEFAULT 0,
    last_run_id BIGINT REFERENCES runs(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO plate_inventory (slot, plate_label, used_mask, preferred_start_col, preferred_start_row, reuse_count)
VALUES ('C2_DEEPWELL', 'C2 96 Deep-Well #1', REPEAT('0', 96), 0, 0, 0)
ON CONFLICT (slot) DO NOTHING;

ALTER TABLE runs
    ADD COLUMN IF NOT EXISTS c2_used_wells_mask TEXT;
