"""BIONEER MagListo 5M Plasmid Extraction Kit (K-3601) — Opentrons Flex v27 (100% 8ch ALL + PARTIAL_COLUMN).

Ultra-Fast Tip-Saving 8-Channel Pipette Engine (supports 2, 4, 6, 8, 10, 12, 14, 16 .. 32 samples):
- Full 8-sample columns (N // 8) -> Right 8-channel `ALL` (8 tips at once).
- Remainder 2 / 4 / 6 samples (N % 8) -> Right 8-channel `PARTIAL_COLUMN` (exact 2 / 4 / 6 tips at once!).
  Zero slow 1-channel well-by-well loops, zero wasted tips, zero wasted reagents, zero collision!

Collision-Free Partial-Column Flex Deck Layout (A2 / B1 / B3 kept clear north of partial-accessed slots):
- A1: Heater-Shaker Module GEN1 + opentrons_96_deep_well_adapter
- A2: EMPTY (keeps north of B2 Waste clear for `PARTIAL_COLUMN`)
- A3: 1000 uL Filter Tip Rack #1 (Full 8ch `ALL`)
- A4: Staging — 1000 uL Spare Tip Rack #1
- B1: EMPTY (keeps north of C1 Magnetic Block clear for `PARTIAL_COLUMN`)
- B2: Liquid Waste Reservoir (nest_1_reservoir_195ml)
- B3: EMPTY (keeps north of C3 12-Well Reservoir clear for `PARTIAL_COLUMN`)
- B4: Staging — 1000 uL Spare Tip Rack #2 (for 32 samples)
- C1: Magnetic Block GEN1
- C2: Working 96 Deep-Well Plate (Cols 1-4 crude, 5-8 intermediate, 9-12 clean)
- C3: 12-Well Reagent Reservoir (nest_12_reservoir_15ml)
- C4: Staging — Clean 96-well PCR Elution Plate (auto-moved by Gripper to C2 at Step 10!)
- D1: Temperature Module GEN2 + 24-well Aluminum Block
- D2: 1000 uL Filter Tip Rack #2 (Partial 2/4/6-tip pickup + Full 8ch overflow)
- D3: Trash Bin
"""

from __future__ import annotations

import math
from opentrons import protocol_api
from opentrons.types import Point

requirements = {"robotType": "Flex", "apiLevel": "2.22"}
metadata = {
    "protocolName": "BIONEER MagListo K-3601 Flex v27 | 8ch Partial+Full (2-32 samples)",
    "author": "LDM-lab-KUmed Automation",
    "description": (
        "100% 8-channel (ALL + PARTIAL_COLUMN) BIONEER MagListo 5M Miniprep for Opentrons Flex. "
        "Picks exact 2/4/6/8 tips in parallel for 2,4,6,8,10,12,14,16..32 samples."
    ),
}

# ======================== TUNABLE CONSTANTS ========================
DEEP_WELL_LABWARE = "nest_96_wellplate_2ml_deep"
ELUTION_PLATE_LABWARE = "opentrons_96_wellplate_200ul_pcr_full_skirt"
REAGENT_RES_LABWARE = "nest_12_reservoir_15ml"
WASTE_RES_LABWARE = "nest_1_reservoir_195ml"
TIPRACK_1000_LABWARE = "opentrons_flex_96_filtertiprack_1000ul"
TEMP_24_BLOCK_LABWARE = "opentrons_24_aluminumblock_nest_1.5ml_snapcap"
HS_96_DEEP_ADAPTER = "opentrons_96_deep_well_adapter"

BEAD_PELLET_SIDE_X = "center"  # "center" | "left" | "right"
BEAD_SAFE_OFFSET_MM = 1.5
LOW_VOLUME_OFFSET_MM = 0.5
WE_WALL_OFFSET_MM = 2.0

# Volumes (uL) — BIONEER One Page Protocol V2/2021-07-14
PM1_UL = 200
P2_UL = 200
PC_UL = 200
FIRST_CLEAR_UL = 550
SECOND_CLEAR_UL = 500
PB_UL = 600
NANO_BEAD_UL = 50
BIND_DISCARD_UL = 1100
ETOH_SPLIT_UL = 500
ETOH_AIR_GAP_UL = 20
ETOH_DISCARD_UL = 1000
WE_UL = 700
WE_DISCARD_UL = 720
WE_RESIDUAL_UL = 25

# Flow rates (uL/s)
BULK_ASPIRATE_RATE = 180
BULK_DISPENSE_RATE = 280
GENTLE_LYSIS_ASPIRATE_RATE = 50
GENTLE_LYSIS_DISPENSE_RATE = 80
MIX_ASPIRATE_RATE = 220
MIX_DISPENSE_RATE = 320
LOW_VOL_ASPIRATE_RATE = 25
LOW_VOL_DISPENSE_RATE = 40
WE_WALL_DISPENSE_RATE = 60

# Heights (mm)
RES_ASPIRATE_MM = 0.8
BULK_WASTE_HEIGHT_MM = 3.5
CLEAR_ASPIRATE_HEIGHT_MM = 2.0
LOW_VOL_HEIGHT_MM = 0.8

# Timings
LYSIS_SHAKE_SEC = 30
DEBRIS_MAG_1_MIN = 2.5
DEBRIS_MAG_2_MIN = 1.5
BIND_MAG_MIN = 2.5
ETOH_MAG_MIN = 1.5
WE_MAG_MIN = 1.5
ELUTION_60C_MIN = 1.0
ELUTION_SHAKE_RPM = 1000
ELUTION_MAG_MIN = 1.5

# Map remainder count (1..7) -> (end_nozzle for start="H1", target row letter for A..row)
PARTIAL_NOZZLE_MAP: dict[int, tuple[str, str]] = {
    1: ("H1", "A"),
    2: ("G1", "B"),
    3: ("F1", "C"),
    4: ("E1", "D"),
    5: ("D1", "E"),
    6: ("C1", "F"),
    7: ("B1", "G"),
}
# ===================================================================


def add_parameters(parameters: protocol_api.Parameters) -> None:
    parameters.add_str(
        variable_name="batch_mode",
        display_name="Batch Mode",
        description="MORNING_OV (30 uL elution) or AFTERNOON_FAST (15 uL -> ~12 uL).",
        choices=[
            {"display_name": "Morning OV (30 uL)", "value": "MORNING_OV"},
            {"display_name": "Afternoon Fast (~12 uL)", "value": "AFTERNOON_FAST"},
        ],
        default="MORNING_OV",
    )
    parameters.add_int(
        variable_name="sample_count",
        display_name="Sample Count (1-32)",
        description="8ch ALL + PARTIAL_COLUMN (2,4,6,8,10,12,14,16..32).",
        default=4,
        minimum=1,
        maximum=32,
        unit="samples",
    )
    parameters.add_int(
        variable_name="elution_volume_ul",
        display_name="Elution Volume (0=Auto)",
        description="0 uses batch_mode default (30/15 uL). Otherwise 15-100 uL.",
        default=0,
        minimum=0,
        maximum=100,
        unit="uL",
    )
    parameters.add_bool(
        variable_name="use_heater_shaker",
        display_name="Use A1 Heater-Shaker",
        description="Use A1 Heater-Shaker for P2/PC gentle shake and 60C elution.",
        default=True,
    )
    parameters.add_int(
        variable_name="lysis_shake_rpm",
        display_name="P2/PC Shake RPM",
        description="Gentle RPM (default 1000) to avoid gDNA shearing.",
        default=1000,
        minimum=400,
        maximum=1800,
        unit="rpm",
    )
    parameters.add_bool(
        variable_name="skip_we_wash",
        display_name="Skip WE Wash (A/B Test)",
        description="Skip WE buffer and rely on 2x EtOH + air dry.",
        default=False,
    )
    parameters.add_float(
        variable_name="air_dry_minutes",
        display_name="Ethanol Air-Dry Time",
        description="Air-dry duration on Magnetic Block after final wash.",
        default=3.0,
        minimum=0.0,
        maximum=10.0,
        unit="min",
    )
    parameters.add_bool(
        variable_name="wet_run_confirmed",
        display_name="Wet Run Safety Confirmed",
        description="Toggle ON after physical deck/tip-lid/offset verification.",
        default=False,
    )


def _signed_x(magnitude_mm: float) -> float:
    if BEAD_PELLET_SIDE_X == "left":
        return +magnitude_mm
    if BEAD_PELLET_SIDE_X == "right":
        return -magnitude_mm
    return 0.0


def _build_partial_tip_queue(rack: protocol_api.Labware, rem: int) -> list[protocol_api.Well]:
    """Pack multiple partial pickups cleanly per column (e.g., 4x 2-tip or 2x 4-tip per column)."""
    rows = ["A", "B", "C", "D", "E", "F", "G", "H"]
    pick_rows: list[str] = []
    idx = rem - 1
    while idx < 8:
        pick_rows.append(rows[idx])
        idx += rem
    queue: list[protocol_api.Well] = []
    for col in range(12):
        for r in pick_rows:
            queue.append(rack.rows_by_name()[r][col])
    return queue


def run(protocol: protocol_api.ProtocolContext) -> None:
    p = protocol.params

    if not protocol.is_simulating() and not p.wet_run_confirmed:
        raise RuntimeError(
            "SAFETY LOCK: Confirm tip-rack lids are removed and deck layout matches "
            "(A1 Heater-Shaker, C1 MagBlock, C2 DeepWell, C3 Reservoir, B2 Waste, D2 Partial Tips, C4 Elution) "
            "before setting wet_run_confirmed=True."
        )

    n_samples = int(p.sample_count)
    full_cols = n_samples // 8
    rem_samples = n_samples % 8
    if math.ceil(n_samples / 8) > 4:
        raise ValueError("Single-plate MagListo v27 supports up to 32 samples (4 columns).")

    if p.elution_volume_ul > 0:
        elution_add_ul = max(15, p.elution_volume_ul)
    else:
        elution_add_ul = 30 if p.batch_mode == "MORNING_OV" else 15
    elution_recovery_ul = max(10, elution_add_ul - (8 if elution_add_ul >= 30 else 3))

    # ======================== DECK & MODULES ========================
    hs = None
    hs_adapter = None
    if p.use_heater_shaker:
        hs = protocol.load_module("heaterShakerModuleV1", "A1")
        hs_adapter = hs.load_adapter(HS_96_DEEP_ADAPTER)

    mag = protocol.load_module("magneticBlockV1", "C1")
    temp_mod = protocol.load_module("temperature module gen2", "D1")
    temp_mod.load_labware(TEMP_24_BLOCK_LABWARE)
    trash = protocol.load_trash_bin("D3")

    # Tip racks: A3 (Full 8ch #1), D2 (Partial 2/4/6-tip + Full overflow), A4/B4 (Staging spares)
    tiprack_full_1 = protocol.load_labware(TIPRACK_1000_LABWARE, "A3", label="1000uL Tips #1 (8ch)")
    tiprack_part = protocol.load_labware(TIPRACK_1000_LABWARE, "D2", label="1000uL Tips #2 (Partial/Full)")
    staging_1 = protocol.load_labware(TIPRACK_1000_LABWARE, "A4", label="Staging 1000uL #1")
    staging_2 = protocol.load_labware(TIPRACK_1000_LABWARE, "B4", label="Staging 1000uL #2")

    # Working labware (A2, B1, B3 intentionally empty for PARTIAL_COLUMN clearance!)
    waste = protocol.load_labware(WASTE_RES_LABWARE, "B2", label="Liquid Waste")["A1"]
    plate = protocol.load_labware(DEEP_WELL_LABWARE, "C2", label="MagListo Working Deep-Well Plate")
    res = protocol.load_labware(REAGENT_RES_LABWARE, "C3", label="Reagent Reservoir (12-well)")
    elution_plate = protocol.load_labware(ELUTION_PLATE_LABWARE, "C4", label="Elution Output Plate (Staging -> C2)")

    p8 = protocol.load_instrument("flex_8channel_1000", "right")
    p8.flow_rate.aspirate = BULK_ASPIRATE_RATE
    p8.flow_rate.dispense = BULK_DISPENSE_RATE

    # ======================== 8ch ALL + PARTIAL_COLUMN TIP ENGINE ========================
    active_full_racks = [tiprack_full_1] + ([tiprack_part] if rem_samples == 0 else [])
    staging_racks = [(staging_1, "A4"), (staging_2, "B4")]
    empty_swap_slot = "A2"  # Used only when rem_samples == 0 (e.g. 24-32 samples)
    full_queue = [w for r in active_full_racks for w in r.rows()[0]]
    partial_queue = _build_partial_tip_queue(tiprack_part, rem_samples) if rem_samples > 0 else []

    current_layout = "ALL"
    tips_used = 0

    def ensure_layout(mode: str) -> None:
        nonlocal current_layout
        if current_layout == mode:
            return
        if p8.has_tip:
            p8.drop_tip(trash)
        if mode == "ALL":
            p8.configure_nozzle_layout(style=protocol_api.ALL)
        else:
            end_nozzle, _ = PARTIAL_NOZZLE_MAP[rem_samples]
            p8.configure_nozzle_layout(
                style=protocol_api.PARTIAL_COLUMN,
                start="H1",
                end=end_nozzle,
            )
        current_layout = mode

    def pick_8ch(mode: str) -> None:
        nonlocal full_queue, partial_queue, tiprack_part, empty_swap_slot, tips_used
        ensure_layout(mode)
        if mode == "ALL":
            if not full_queue:
                if not staging_racks:
                    # All on-deck + staging racks used (e.g. MagListo 32 samples): one in-place manual refill.
                    protocol.pause(
                        "TIP REFILL: Replace the EMPTY 1000 uL tip rack(s) at "
                        + " & ".join(r.parent for r in active_full_racks)
                        + " with FULL racks (lids removed), then press Resume."
                    )
                    for r in active_full_racks:
                        r.reset()
                    full_queue = [w for r in active_full_racks for w in r.rows()[0]]
                    p8.pick_up_tip(full_queue.pop(0))
                    tips_used += 8
                    return
                next_rack, origin = staging_racks.pop(0)
                old_rack = active_full_racks[0]
                protocol.move_labware(old_rack, empty_swap_slot, use_gripper=True)
                protocol.move_labware(next_rack, "A3", use_gripper=True)
                empty_swap_slot = origin
                active_full_racks[0] = next_rack
                full_queue = list(next_rack.rows()[0])
            p8.pick_up_tip(full_queue.pop(0))
            tips_used += 8
        else:
            if not partial_queue:
                if not staging_racks:
                    protocol.pause(
                        "TIP REFILL: Replace the EMPTY 1000 uL tip rack at D2 with a FULL rack "
                        "(lid removed), then press Resume."
                    )
                    tiprack_part.reset()
                    partial_queue = _build_partial_tip_queue(tiprack_part, rem_samples)
                    p8.pick_up_tip(partial_queue.pop(0))
                    tips_used += rem_samples
                    return
                next_rack, origin = staging_racks.pop(0)
                protocol.move_labware(tiprack_part, empty_swap_slot, use_gripper=True)
                protocol.move_labware(next_rack, "D2", use_gripper=True)
                empty_swap_slot = origin
                tiprack_part = next_rack
                partial_queue = _build_partial_tip_queue(tiprack_part, rem_samples)
            p8.pick_up_tip(partial_queue.pop(0))
            tips_used += rem_samples

    def drop_8ch() -> None:
        if p8.has_tip:
            p8.drop_tip(trash)

    # ======================== TARGETS (ALL + PARTIAL) ========================
    # Each target: (mode, crude_well, inter_well, clean_well, out_well, col_idx)
    targets: list[tuple[str, protocol_api.Well, protocol_api.Well, protocol_api.Well, protocol_api.Well, int]] = []
    for idx in range(full_cols):
        targets.append((
            "ALL",
            plate.rows()[0][idx],
            plate.rows()[0][4 + idx],
            plate.rows()[0][8 + idx],
            elution_plate.rows()[0][idx],
            idx,
        ))
    if rem_samples > 0:
        _, target_row = PARTIAL_NOZZLE_MAP[rem_samples]
        targets.append((
            "PARTIAL",
            plate.rows_by_name()[target_row][full_cols],
            plate.rows_by_name()[target_row][4 + full_cols],
            plate.rows_by_name()[target_row][8 + full_cols],
            elution_plate.rows_by_name()[target_row][full_cols],
            full_cols,
        ))

    pm1 = res["A1"]
    p2 = res["A2"]
    pc = res["A3"]
    pb_wells = [res["A4"], res["A5"]]
    bead_well = res["A6"]
    etoh_wells = [res["A7"], res["A8"], res["A9"]]
    we_wells = [res["A10"], res["A11"]]
    elution_buf = res["A12"]

    safe_x = _signed_x(BEAD_SAFE_OFFSET_MM)
    low_x = _signed_x(LOW_VOLUME_OFFSET_MM)
    we_x = _signed_x(WE_WALL_OFFSET_MM)

    def mix_well(well: protocol_api.Well, cycles: int, vol: float, asp_rate: float, disp_rate: float, z_mm: float = 1.5) -> None:
        prev = (p8.flow_rate.aspirate, p8.flow_rate.dispense)
        p8.flow_rate.aspirate = asp_rate
        p8.flow_rate.dispense = disp_rate
        try:
            for _ in range(cycles):
                p8.aspirate(vol, well.bottom(z_mm))
                p8.dispense(vol, well.bottom(max(1.0, z_mm - 0.5)))
            p8.blow_out(well.top(-3))
        finally:
            p8.flow_rate.aspirate, p8.flow_rate.dispense = prev

    def shake_plate(dest_after: object, rpm: int, seconds: int, msg: str) -> None:
        assert hs is not None and hs_adapter is not None
        hs.open_labware_latch()
        protocol.move_labware(plate, hs_adapter, use_gripper=True)
        hs.close_labware_latch()
        hs.set_and_wait_for_shake_speed(rpm)
        protocol.delay(seconds=seconds, msg=msg)
        hs.deactivate_shaker()
        hs.open_labware_latch()
        protocol.move_labware(plate, dest_after, use_gripper=True)

    def waste_target(src: protocol_api.Well, total_ul: float, height_mm: float, x_mm: float, asp_rate: float = BULK_ASPIRATE_RATE) -> None:
        prev_asp = p8.flow_rate.aspirate
        p8.flow_rate.aspirate = asp_rate
        try:
            remain = total_ul
            while remain > 0:
                amt = min(800.0, remain)
                p8.aspirate(amt, src.bottom(height_mm).move(Point(x=x_mm, y=0, z=0)))
                p8.dispense(amt, waste.top(-4))
                p8.blow_out(waste.top(-4))
                remain -= amt
        finally:
            p8.flow_rate.aspirate = prev_asp

    def dispense_above_all(
        src_fn,
        vol: float,
        well_selector,
        x_offset: float = 0.0,
        disp_rate: float | None = None,
        premix_src: tuple[protocol_api.Well, int, float] | None = None,
    ) -> None:
        for mode in ("ALL", "PARTIAL"):
            group = [t for t in targets if t[0] == mode]
            if not group:
                continue
            prev_disp = p8.flow_rate.dispense
            if disp_rate is not None:
                p8.flow_rate.dispense = disp_rate
            try:
                pick_8ch(mode)
                if premix_src is not None:
                    mix_well(premix_src[0], premix_src[1], premix_src[2], MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
                for t in group:
                    src = src_fn(t[5])
                    dst = well_selector(t)
                    p8.aspirate(vol, src.bottom(RES_ASPIRATE_MM))
                    p8.dispense(vol, dst.top(-3).move(Point(x=x_offset, y=0, z=0)))
                    p8.blow_out(dst.top(-3))
                drop_8ch()
            finally:
                p8.flow_rate.dispense = prev_disp

    mode_desc = f"{full_cols}x8ch" + (f" + 1x{rem_samples}ch(partial)" if rem_samples > 0 else "")
    protocol.pause(
        f"[MagListo v27 8ch-Partial | {p.batch_mode} | {n_samples} samples ({mode_desc})] "
        "VERIFY: (1) A2, B1, B3 EMPTY for partial-nozzle clearance; "
        "(2) A3 & D2 1000uL tip-rack lids REMOVED (A4/B4 staging spares); "
        "(3) A1 Heater-Shaker, B2 Waste, C1 MagBlock, C2 Deep-Well pellets, C3 12-Well Reagents, C4 Elution Plate, D3 Trash."
    )

    # ======================== STEP 1: PM1 RESUSPENSION ========================
    for mode, crude, _, _, _, _ in targets:
        pick_8ch(mode)
        mix_well(pm1, 3, 400, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
        p8.aspirate(PM1_UL, pm1.bottom(RES_ASPIRATE_MM))
        p8.dispense(PM1_UL, crude.bottom(2.0))
        mix_well(crude, 6, 160, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
        drop_8ch()

    # ======================== STEP 2: P2 LYSIS ========================
    if p.use_heater_shaker and hs is not None:
        dispense_above_all(lambda _: p2, P2_UL, lambda t: t[1])
        shake_plate("C2", p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "P2 gentle lysis shaking on A1")
    else:
        for mode, crude, _, _, _, _ in targets:
            pick_8ch(mode)
            p8.aspirate(P2_UL, p2.bottom(RES_ASPIRATE_MM))
            p8.dispense(P2_UL, crude.top(-3))
            mix_well(crude, 5, 250, GENTLE_LYSIS_ASPIRATE_RATE, GENTLE_LYSIS_DISPENSE_RATE, z_mm=2.0)
            drop_8ch()
        protocol.delay(seconds=45, msg="Gentle alkaline lysis incubation")

    # ======================== STEP 3: PC NEUTRALIZATION ========================
    if p.use_heater_shaker and hs is not None:
        dispense_above_all(lambda _: pc, PC_UL, lambda t: t[1])
        shake_plate(mag, p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "PC gentle neutralization shaking -> C1")
    else:
        for mode, crude, _, _, _, _ in targets:
            pick_8ch(mode)
            p8.aspirate(PC_UL, pc.bottom(RES_ASPIRATE_MM))
            p8.dispense(PC_UL, crude.top(-3))
            mix_well(crude, 5, 350, GENTLE_LYSIS_ASPIRATE_RATE, GENTLE_LYSIS_DISPENSE_RATE, z_mm=2.0)
            drop_8ch()
        protocol.move_labware(plate, mag, use_gripper=True)

    # ======================== STEP 4: DUAL MAGNETIC CLARIFICATION ========================
    protocol.delay(minutes=DEBRIS_MAG_1_MIN, msg="First debris magnetic clearing on C1")
    for mode, crude, inter, _, _, _ in targets:
        pick_8ch(mode)
        p8.aspirate(FIRST_CLEAR_UL, crude.bottom(CLEAR_ASPIRATE_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
        p8.dispense(FIRST_CLEAR_UL, inter.top(-3))
        p8.blow_out(inter.top(-3))
        drop_8ch()

    protocol.delay(minutes=DEBRIS_MAG_2_MIN, msg="Second debris magnetic clearing on C1")
    for mode, _, inter, clean, _, _ in targets:
        pick_8ch(mode)
        p8.aspirate(SECOND_CLEAR_UL, inter.bottom(CLEAR_ASPIRATE_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
        p8.dispense(SECOND_CLEAR_UL, clean.top(-3))
        p8.blow_out(clean.top(-3))
        drop_8ch()

    protocol.move_labware(plate, "C2", use_gripper=True)

    # ======================== STEP 5: PB + NANO BEADS BINDING ========================
    dispense_above_all(lambda col_idx: pb_wells[min(1, col_idx // 2)], PB_UL, lambda t: t[3])
    dispense_above_all(lambda _: bead_well, NANO_BEAD_UL, lambda t: t[3], premix_src=(bead_well, 8, 150))

    for mode, _, _, clean, _, _ in targets:
        pick_8ch(mode)
        mix_well(clean, 10, 750, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
        drop_8ch()

    protocol.move_labware(plate, mag, use_gripper=True)
    protocol.delay(minutes=BIND_MAG_MIN, msg="DNA binding bead collection on C1")

    for mode, _, _, clean, _, _ in targets:
        pick_8ch(mode)
        waste_target(clean, BIND_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
        drop_8ch()

    if p.use_heater_shaker and hs is not None:
        hs.set_target_temperature(60)

    # ======================== STEP 6 & 7: 80% EtOH WASH x2 ========================
    for wash_num in (1, 2):
        protocol.move_labware(plate, "C2", use_gripper=True)
        for mode, _, _, clean, _, col_idx in targets:
            etoh_src = etoh_wells[min(len(etoh_wells) - 1, (wash_num - 1) + (col_idx // 2))]
            pick_8ch(mode)
            for _ in range(2):
                p8.aspirate(ETOH_SPLIT_UL, etoh_src.bottom(RES_ASPIRATE_MM))
                p8.air_gap(ETOH_AIR_GAP_UL)
                p8.dispense(ETOH_SPLIT_UL + ETOH_AIR_GAP_UL, clean.top(-3))
                p8.blow_out(clean.top(-3))
            mix_well(clean, 8, 700, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
            drop_8ch()

        protocol.move_labware(plate, mag, use_gripper=True)
        protocol.delay(minutes=ETOH_MAG_MIN, msg=f"80% EtOH wash #{wash_num} bead settling")

        for mode, _, _, clean, _, _ in targets:
            pick_8ch(mode)
            waste_target(clean, ETOH_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
            drop_8ch()

    # ======================== STEP 8: OPTIONAL WE WASH & DRY ========================
    if not p.skip_we_wash:
        dispense_above_all(
            lambda col_idx: we_wells[min(1, col_idx // 2)],
            WE_UL,
            lambda t: t[3],
            x_offset=we_x,
            disp_rate=WE_WALL_DISPENSE_RATE,
        )
        protocol.delay(minutes=WE_MAG_MIN, msg="WE wash contact on C1 Magnetic Block")
        for mode, _, _, clean, _, _ in targets:
            pick_8ch(mode)
            waste_target(clean, WE_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
            protocol.delay(seconds=30, msg="Residual drainage before secondary aspiration")
            waste_target(clean, WE_RESIDUAL_UL, LOW_VOL_HEIGHT_MM, low_x, asp_rate=LOW_VOL_ASPIRATE_RATE)
            drop_8ch()
    else:
        protocol.delay(seconds=30, msg="EtOH drainage before secondary residual removal")
        for mode, _, _, clean, _, _ in targets:
            pick_8ch(mode)
            waste_target(clean, WE_RESIDUAL_UL, LOW_VOL_HEIGHT_MM, low_x, asp_rate=LOW_VOL_ASPIRATE_RATE)
            drop_8ch()

    if p.air_dry_minutes > 0:
        protocol.delay(minutes=p.air_dry_minutes, msg=f"Air-drying beads on C1 ({p.air_dry_minutes} min)")

    # ======================== STEP 9: 60C ELUTION ========================
    protocol.move_labware(plate, "C2", use_gripper=True)
    for mode, _, _, clean, _, _ in targets:
        pick_8ch(mode)
        p8.aspirate(elution_add_ul, elution_buf.bottom(RES_ASPIRATE_MM))
        p8.dispense(elution_add_ul, clean.bottom(1.0))
        mix_well(clean, 10, max(10, int(elution_add_ul * 0.7)), LOW_VOL_ASPIRATE_RATE * 2, LOW_VOL_DISPENSE_RATE * 2, z_mm=0.8)
        drop_8ch()

    if p.use_heater_shaker and hs is not None and hs_adapter is not None:
        hs.open_labware_latch()
        protocol.move_labware(plate, hs_adapter, use_gripper=True)
        hs.close_labware_latch()
        hs.wait_for_temperature()
        hs.set_and_wait_for_shake_speed(ELUTION_SHAKE_RPM)
        protocol.delay(minutes=ELUTION_60C_MIN, msg="60C heated elution shaking on A1")
        hs.deactivate_shaker()
        hs.deactivate_heater()
        hs.open_labware_latch()
        protocol.move_labware(plate, mag, use_gripper=True)
    else:
        protocol.delay(minutes=2.0, msg="Room-temperature elution incubation")
        protocol.move_labware(plate, mag, use_gripper=True)

    protocol.delay(minutes=ELUTION_MAG_MIN, msg="Final magnetic separation")

    # ======================== STEP 10: AUTO-MOVE ELUTION PLATE C4 -> C2 & RECOVER ========================
    protocol.move_labware(elution_plate, "C2", use_gripper=True)
    for mode, _, _, clean, out_well, _ in targets:
        prev = (p8.flow_rate.aspirate, p8.flow_rate.dispense)
        p8.flow_rate.aspirate = LOW_VOL_ASPIRATE_RATE
        p8.flow_rate.dispense = LOW_VOL_DISPENSE_RATE
        try:
            pick_8ch(mode)
            p8.aspirate(elution_recovery_ul, clean.bottom(LOW_VOL_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
            p8.dispense(elution_recovery_ul, out_well.bottom(1.0))
            p8.blow_out(out_well.top(-2))
            drop_8ch()
        finally:
            p8.flow_rate.aspirate, p8.flow_rate.dispense = prev

    protocol.comment(
        f"DONE [MagListo v27 8ch-Partial | {p.batch_mode} | {n_samples} samples ({mode_desc})]: "
        f"Eluates in C2 ({elution_recovery_ul} uL). Total tips used: {tips_used}x 1000uL."
    )
