-- Track remaining tips on permanent A2 (200 uL) and active D2 (1000 uL) racks across runs
-- so the server can pre-check tip availability, alert when B4 spare rack is required,
-- and pass exact starting offsets (d2_used_cols, a2_used_tips) to the protocol.
CREATE TABLE IF NOT EXISTS tip_inventory (
    rack_slot TEXT PRIMARY KEY,
    tip_type TEXT NOT NULL,
    capacity INTEGER NOT NULL DEFAULT 96,
    used_tips INTEGER NOT NULL DEFAULT 0,
    used_cols INTEGER NOT NULL DEFAULT 0,
    last_run_id BIGINT REFERENCES runs(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO tip_inventory (rack_slot, tip_type, capacity, used_tips, used_cols)
VALUES
    ('D2_1000', '1000ul', 96, 0, 0),
    ('A2_200', '200ul', 96, 0, 0)
ON CONFLICT (rack_slot) DO NOTHING;
