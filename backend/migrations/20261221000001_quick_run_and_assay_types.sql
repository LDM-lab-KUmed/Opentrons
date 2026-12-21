-- Expand-and-contract migration: add Quick Run support and assay_type / vendor_kit to protocols & runs.

ALTER TABLE protocols
    ADD COLUMN IF NOT EXISTS assay_type TEXT NOT NULL DEFAULT 'miniprep',
    ADD COLUMN IF NOT EXISTS vendor_kit TEXT NOT NULL DEFAULT '';

-- Allow protocols to be mapped to 'ANY' (for Quick Run / PCR / Gel / Midiprep) as well as MORNING_OV / AFTERNOON_FAST
ALTER TABLE protocols DROP CONSTRAINT IF EXISTS protocols_batch_mode_check;
ALTER TABLE protocols
    ADD CONSTRAINT protocols_batch_mode_check
    CHECK (batch_mode IN ('MORNING_OV', 'AFTERNOON_FAST', 'ANY'));

ALTER TABLE protocols DROP CONSTRAINT IF EXISTS protocols_assay_type_check;
ALTER TABLE protocols
    ADD CONSTRAINT protocols_assay_type_check
    CHECK (assay_type IN ('miniprep', 'pcr_purification', 'gel_purification', 'midiprep'));

-- Allow runs without a reservation batch (Quick Run mode)
ALTER TABLE runs ALTER COLUMN batch_id DROP NOT NULL;

ALTER TABLE runs
    ADD COLUMN IF NOT EXISTS run_mode TEXT NOT NULL DEFAULT 'batch',
    ADD COLUMN IF NOT EXISTS assay_type TEXT NOT NULL DEFAULT 'miniprep',
    ADD COLUMN IF NOT EXISTS protocol_name TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS sample_count INTEGER NOT NULL DEFAULT 0;

-- Seed default built-in miniprep protocols if not already present
INSERT INTO protocols (name, file_path, commit_hash, batch_mode, assay_type, vendor_kit, is_active)
SELECT '바이오니아 MagListo 5M Miniprep (v27)', 'maglisto_k3601_flex_v27.py', 'builtin', 'MORNING_OV', 'miniprep', 'BIONEER MagListo K-3601', TRUE
WHERE NOT EXISTS (SELECT 1 FROM protocols WHERE file_path = 'maglisto_k3601_flex_v27.py' AND batch_mode = 'MORNING_OV');

INSERT INTO protocols (name, file_path, commit_hash, batch_mode, assay_type, vendor_kit, is_active)
SELECT '바이오니아 MagListo 5M Miniprep (v27)', 'maglisto_k3601_flex_v27.py', 'builtin', 'AFTERNOON_FAST', 'miniprep', 'BIONEER MagListo K-3601', TRUE
WHERE NOT EXISTS (SELECT 1 FROM protocols WHERE file_path = 'maglisto_k3601_flex_v27.py' AND batch_mode = 'AFTERNOON_FAST');

INSERT INTO protocols (name, file_path, commit_hash, batch_mode, assay_type, vendor_kit, is_active)
SELECT '바이오팩트 DaBead™ Miniprep (v1)', 'dabead_miniprep_flex_v1.py', 'builtin', 'ANY', 'miniprep', 'BioFACT DaBead Miniprep', TRUE
WHERE NOT EXISTS (SELECT 1 FROM protocols WHERE file_path = 'dabead_miniprep_flex_v1.py');
