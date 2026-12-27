-- Store exact 96-well tip presence bitmask (column-major: index c*8 + r, '1'=present, '0'=empty)
-- so users can check/uncheck individual wells in the web dashboard and protocols can recycle
-- scattered tips with p1 while keeping 8-channel ALL / PARTIAL_COLUMN 100% collision-free.
ALTER TABLE tip_inventory
    ADD COLUMN IF NOT EXISTS present_mask TEXT NOT NULL DEFAULT repeat('1', 96);

UPDATE tip_inventory
SET present_mask = repeat('0', LEAST(96, GREATEST(0, used_tips)))
                || repeat('1', 96 - LEAST(96, GREATEST(0, used_tips)))
WHERE length(present_mask) <> 96 OR present_mask = repeat('1', 96) AND used_tips > 0;
