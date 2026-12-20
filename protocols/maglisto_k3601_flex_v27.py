"""BIONEER MagListo 5M Plasmid Extraction Kit (K-3601) — Opentrons Flex v27 (Heater-Shaker Optimized).

Deck layout (matches lab Flex hardware + Heater-Shaker GEN1 on B1):
- A1: 200 uL Filter Tip Rack (low-volume beads, elution DW, final recovery)
- A2, A3, C3: 1000 uL Filter Tip Racks (active)
- A4, B4: 1000 uL Filter Tip Racks (Staging Area spares); C4: empty Gripper swap slot
- B1: Heater-Shaker Module GEN1 + opentrons_96_deep_well_adapter
      (Also supports custom 24-well 1.7 mL tube rack via labware/*.json for tube-based workflows)
- B2: 12-well Reagent Reservoir (nest_12_reservoir_15ml)
- B3: Liquid Waste Reservoir (nest_1_reservoir_195ml)
- C1: Magnetic Block GEN1
- C2: Working 96 Deep-Well Plate (Cols 1-4 crude, 5-8 intermediate, 9-12 clean)
- D1: Temperature Module GEN2 + 24-well Aluminum Block
- D2: Clean 96-well PCR Elution Output Plate
- D3: Trash Bin

Key improvements over v26:
1. Matches physical Flex deck (removed absent Thermocycler & Absorbance Reader; C1 MagBlock, D1 TempMod, B1 Heater-Shaker).
2. Unified signed X-offset across move_liquid & waste_column (default center=0.0 mm for 96-ring MagBlock GEN1).
3. Eliminated hardcoded y=-13.5 mm partial-nozzle hack (full 8-channel centered at y=0).
4. Eliminated PM1 >1000 uL single-aspirate overflow (8-channel column-wise dispense from B2:A1).
5. Heater-Shaker P2/PC gentle shaking (default 1000 rpm, configurable 400-1800 rpm to avoid gDNA shearing)
   + saves tips by dispensing P2/PC above liquid with a single tip column.
6. Non-blocking background 60C preheating on Heater-Shaker during EtOH wash -> zero heat-up wait at elution!
7. 80% EtOH split into 500 uL x 2 + 20 uL air gap; ultra-low 25 uL/s flow rate for WE 25 uL residual & elution recovery;
   30 s settle + secondary residual removal + configurable air-dry step (default 3 min).
8. Runtime parameters via add_parameters() for central server integration (MORNING_OV / AFTERNOON_FAST, 1-32 samples).
"""

from __future__ import annotations

import math
from opentrons import protocol_api
from opentrons.types import Point

requirements = {"robotType": "Flex", "apiLevel": "2.22"}
metadata = {
    "protocolName": "BIONEER MagListo K-3601 Flex v27 | Heater-Shaker + 8ch (1-32 samples)",
    "author": "LDM-lab-KUmed Automation",
    "description": (
        "Optimized BIONEER MagListo 5M Plasmid Miniprep for Opentrons Flex "
        "(B1 Heater-Shaker, C1 MagBlock GEN1, D1 TempMod GEN2, D3 Trash, A4-C4 Staging, Gripper). "
        "Single 96-deep-well plate (Cols 1-4 crude, 5-8 intermediate, 9-12 clean) -> D2 96-well elution plate."
    ),
}

# ======================== TUNABLE CONSTANTS ========================
DEEP_WELL_LABWARE = "nest_96_wellplate_2ml_deep"
ELUTION_PLATE_LABWARE = "opentrons_96_wellplate_200ul_pcr_full_skirt"
REAGENT_RES_LABWARE = "nest_12_reservoir_15ml"
WASTE_RES_LABWARE = "nest_1_reservoir_195ml"
TIPRACK_200_LABWARE = "opentrons_flex_96_filtertiprack_200ul"
TIPRACK_1000_LABWARE = "opentrons_flex_96_filtertiprack_1000ul"
TEMP_24_BLOCK_LABWARE = "opentrons_24_aluminumblock_nest_1.5ml_snapcap"
HS_96_DEEP_ADAPTER = "opentrons_96_deep_well_adapter"

# Magnetic Block GEN1 uses 96 ring magnets (beads form a ring around the wall).
# Set "center" (0.0 mm) for symmetric ring magnets, or "left"/"right" after physical validation.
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
ETOH_SPLIT_UL = 500  # 500 uL x 2 = 1000 uL with air gap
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

# Optimized timings
LYSIS_SHAKE_SEC = 30
DEBRIS_MAG_1_MIN = 2.5
DEBRIS_MAG_2_MIN = 1.5
BIND_MAG_MIN = 2.5
ETOH_MAG_MIN = 1.5
WE_MAG_MIN = 1.5
ELUTION_60C_MIN = 1.0
ELUTION_SHAKE_RPM = 1000
ELUTION_MAG_MIN = 1.5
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
        description="Total samples arranged column-major in Cols 1-4.",
        default=8,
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
        display_name="Use B1 Heater-Shaker",
        description="Use B1 Heater-Shaker for P2/PC gentle shake and 60C elution.",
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


def run(protocol: protocol_api.ProtocolContext) -> None:
    p = protocol.params

    # Safety lock on real robot (skipped during opentrons_simulate CI)
    if not protocol.is_simulating() and not p.wet_run_confirmed:
        raise RuntimeError(
            "SAFETY LOCK: Confirm tip-rack lids are removed, deck configuration "
            "(B1 Heater-Shaker, C1 MagBlock, D1 TempMod, D3 Trash, A4-C4 Staging) matches physical hardware, "
            "and Labware Offsets are validated before setting wet_run_confirmed=True."
        )

    num_cols = math.ceil(p.sample_count / 8)
    if not (1 <= num_cols <= 4):
        raise ValueError("v27 single-plate dual-clarification supports 1 to 32 samples (1 to 4 columns).")

    if p.elution_volume_ul > 0:
        elution_add_ul = max(15, p.elution_volume_ul)
    else:
        elution_add_ul = 30 if p.batch_mode == "MORNING_OV" else 15

    elution_recovery_ul = max(10, elution_add_ul - (8 if elution_add_ul >= 30 else 3))

    # ======================== DECK & MODULES ========================
    hs = None
    hs_adapter = None
    if p.use_heater_shaker:
        hs = protocol.load_module("heaterShakerModuleV1", "B1")
        hs_adapter = hs.load_adapter(HS_96_DEEP_ADAPTER)

    mag = protocol.load_module("magneticBlockV1", "C1")
    temp_mod = protocol.load_module("temperature module gen2", "D1")
    temp_mod.load_labware(TEMP_24_BLOCK_LABWARE)
    trash = protocol.load_trash_bin("D3")

    # Tip racks: A1 (200 uL), A2/A3/C3 (1000 uL active), A4/B4 (1000 uL staging spares, C4 empty swap slot)
    tiprack_200 = protocol.load_labware(TIPRACK_200_LABWARE, "A1")
    tiprack_1000_1 = protocol.load_labware(TIPRACK_1000_LABWARE, "A2")
    tiprack_1000_2 = protocol.load_labware(TIPRACK_1000_LABWARE, "A3")
    tiprack_1000_3 = protocol.load_labware(TIPRACK_1000_LABWARE, "C3")
    staging_1000_1 = protocol.load_labware(TIPRACK_1000_LABWARE, "A4")
    staging_1000_2 = protocol.load_labware(TIPRACK_1000_LABWARE, "B4")

    # Working labware
    res = protocol.load_labware(REAGENT_RES_LABWARE, "B2", label="Reagent Reservoir (12-well)")
    waste = protocol.load_labware(WASTE_RES_LABWARE, "B3", label="Liquid Waste")["A1"]
    plate = protocol.load_labware(DEEP_WELL_LABWARE, "C2", label="MagListo Working Deep-Well Plate")
    elution_plate = protocol.load_labware(ELUTION_PLATE_LABWARE, "D2", label="Elution Output Plate (96-well)")

    # Pipettes
    _p1000_1ch = protocol.load_instrument("flex_1channel_1000", "left", tip_racks=[tiprack_200, tiprack_1000_1])
    p1000_8ch = protocol.load_instrument(
        "flex_8channel_1000",
        "right",
        tip_racks=[tiprack_1000_1, tiprack_1000_2, tiprack_1000_3],
    )
    p1000_8ch.flow_rate.aspirate = BULK_ASPIRATE_RATE
    p1000_8ch.flow_rate.dispense = BULK_DISPENSE_RATE

    # Automatic Gripper staging tip-rack replenishment (C4 -> A4 -> B4)
    active_1000_racks = [tiprack_1000_1, tiprack_1000_2, tiprack_1000_3]
    staging_racks = [(staging_1000_1, "A4"), (staging_1000_2, "B4")]
    empty_swap_slot = "C4"
    tip_1000_queue = [w for r in active_1000_racks for w in r.rows()[0]]
    tip_200_queue = list(tiprack_200.rows()[0])
    used_tips_1000 = 0
    used_tips_200 = 0

    def pick_1000_tip() -> None:
        nonlocal tip_1000_queue, used_tips_1000, empty_swap_slot
        if not tip_1000_queue:
            if not staging_racks:
                raise RuntimeError("Out of 1000 uL tip racks (active + staging exhausted).")
            next_rack, next_origin_slot = staging_racks.pop(0)
            old_rack = active_1000_racks[0]
            protocol.move_labware(old_rack, empty_swap_slot, use_gripper=True)
            protocol.move_labware(next_rack, "A2", use_gripper=True)
            empty_swap_slot = next_origin_slot
            active_1000_racks[0] = next_rack
            tip_1000_queue = list(next_rack.rows()[0])
        p1000_8ch.pick_up_tip(tip_1000_queue.pop(0))
        used_tips_1000 += 8

    def pick_200_tip() -> None:
        nonlocal used_tips_200
        if not tip_200_queue:
            raise RuntimeError("Out of 200 uL filter tips in A1.")
        p1000_8ch.pick_up_tip(tip_200_queue.pop(0))
        used_tips_200 += 8

    def drop_tip() -> None:
        if p1000_8ch.has_tip:
            p1000_8ch.drop_tip(trash)

    # Reagent reservoir layout (B2: 12-well, 15 mL each)
    pm1 = res["A1"]
    p2 = res["A2"]
    pc = res["A3"]
    pb_wells = [res["A4"], res["A5"]]
    bead_well = res["A6"]
    etoh_wells = [res["A7"], res["A8"], res["A9"]]
    we_wells = [res["A10"], res["A11"]]
    elution_buf = res["A12"]

    # Column groups on single 96-deep-well plate (C2) & output plate (D2)
    crude_cols = [plate.rows()[0][i] for i in range(0, num_cols)]         # Cols 1..num_cols
    inter_cols = [plate.rows()[0][i] for i in range(4, 4 + num_cols)]     # Cols 5..4+num_cols
    clean_cols = [plate.rows()[0][i] for i in range(8, 8 + num_cols)]     # Cols 9..8+num_cols
    output_cols = [elution_plate.rows()[0][i] for i in range(0, num_cols)]

    safe_x = _signed_x(BEAD_SAFE_OFFSET_MM)
    low_x = _signed_x(LOW_VOLUME_OFFSET_MM)
    we_x = _signed_x(WE_WALL_OFFSET_MM)

    def mix_well(well: protocol_api.Well, cycles: int, vol: float, asp_rate: float, disp_rate: float, z_mm: float = 1.5) -> None:
        prev = (p1000_8ch.flow_rate.aspirate, p1000_8ch.flow_rate.dispense)
        p1000_8ch.flow_rate.aspirate = asp_rate
        p1000_8ch.flow_rate.dispense = disp_rate
        try:
            for _ in range(cycles):
                p1000_8ch.aspirate(vol, well.bottom(z_mm))
                p1000_8ch.dispense(vol, well.bottom(max(1.0, z_mm - 0.5)))
            p1000_8ch.blow_out(well.top(-3))
        finally:
            p1000_8ch.flow_rate.aspirate, p1000_8ch.flow_rate.dispense = prev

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

    def waste_column(src: protocol_api.Well, total_ul: float, height_mm: float, x_mm: float, asp_rate: float = BULK_ASPIRATE_RATE) -> None:
        prev_asp = p1000_8ch.flow_rate.aspirate
        p1000_8ch.flow_rate.aspirate = asp_rate
        try:
            remain = total_ul
            while remain > 0:
                amt = min(800.0, remain)
                p1000_8ch.aspirate(amt, src.bottom(height_mm).move(Point(x=x_mm, y=0, z=0)))
                p1000_8ch.dispense(amt, waste.top(-4))
                p1000_8ch.blow_out(waste.top(-4))
                remain -= amt
        finally:
            p1000_8ch.flow_rate.aspirate = prev_asp

    # ======================== PRE-RUN CHECKLIST PAUSE ========================
    protocol.pause(
        f"[MagListo v27 | {p.batch_mode} | {p.sample_count} samples ({num_cols} col) | HS={'ON' if p.use_heater_shaker else 'OFF'}] "
        "VERIFY BEFORE START: "
        "(1) A1 200uL & A2/A3/C3/A4/B4 1000uL tip-rack lids REMOVED (keep C4 empty as swap slot); "
        "(2) C2 Deep-Well Plate Cols 1-4 contain spun-down bacterial pellets; "
        "(3) B2 12-well reservoir filled: A1 PM1(+RNase A, mixed), A2 P2 (clear, 56C warmed if precipitated), "
        "A3 PC, A4-A5 PB, A6 NanoBeads, A7-A9 fresh 80% EtOH, A10-A11 WE, A12 DW/EA; "
        "(4) B1 Heater-Shaker(+96 Deep Well Adapter), B3 empty Waste, C1 MagBlock, D1 TempMod, D2 clean 96-well Elution Plate, D3 Trash Bin."
    )

    # ======================== STEP 1: PM1 RESUSPENSION ========================
    protocol.comment("Step 1: Dispense PM1 (200 uL) and resuspend bacterial pellets")
    for col in crude_cols:
        pick_1000_tip()
        mix_well(pm1, 3, 400, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
        p1000_8ch.aspirate(PM1_UL, pm1.bottom(RES_ASPIRATE_MM))
        p1000_8ch.dispense(PM1_UL, col.bottom(2.0))
        mix_well(col, 6, 160, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
        drop_tip()

    # ======================== STEP 2: P2 LYSIS ========================
    if p.use_heater_shaker and hs is not None:
        protocol.comment(f"Step 2: Dispense P2 (200 uL) above liquid and shake gently ({p.lysis_shake_rpm} rpm x {LYSIS_SHAKE_SEC}s)")
        pick_1000_tip()
        for col in crude_cols:
            p1000_8ch.aspirate(P2_UL, p2.bottom(RES_ASPIRATE_MM))
            p1000_8ch.dispense(P2_UL, col.top(-3))
            p1000_8ch.blow_out(col.top(-3))
        drop_tip()
        shake_plate("C2", p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "P2 gentle lysis shaking on B1 Heater-Shaker")
    else:
        protocol.comment("Step 2: Add P2 (200 uL) and gently pipette-mix (Heater-Shaker disabled)")
        for col in crude_cols:
            pick_1000_tip()
            p1000_8ch.aspirate(P2_UL, p2.bottom(RES_ASPIRATE_MM))
            p1000_8ch.dispense(P2_UL, col.top(-3))
            mix_well(col, 5, 250, GENTLE_LYSIS_ASPIRATE_RATE, GENTLE_LYSIS_DISPENSE_RATE, z_mm=2.0)
            drop_tip()
        protocol.delay(seconds=45, msg="Gentle alkaline lysis incubation")

    # ======================== STEP 3: PC NEUTRALIZATION ========================
    if p.use_heater_shaker and hs is not None:
        protocol.comment(f"Step 3: Dispense PC (200 uL) above liquid, shake gently, and move directly to C1 MagBlock")
        pick_1000_tip()
        for col in crude_cols:
            p1000_8ch.aspirate(PC_UL, pc.bottom(RES_ASPIRATE_MM))
            p1000_8ch.dispense(PC_UL, col.top(-3))
            p1000_8ch.blow_out(col.top(-3))
        drop_tip()
        shake_plate(mag, p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "PC gentle neutralization shaking on B1 Heater-Shaker")
    else:
        protocol.comment("Step 3: Add PC (200 uL) and gently pipette-mix, then move to C1 MagBlock")
        for col in crude_cols:
            pick_1000_tip()
            p1000_8ch.aspirate(PC_UL, pc.bottom(RES_ASPIRATE_MM))
            p1000_8ch.dispense(PC_UL, col.top(-3))
            mix_well(col, 5, 350, GENTLE_LYSIS_ASPIRATE_RATE, GENTLE_LYSIS_DISPENSE_RATE, z_mm=2.0)
            drop_tip()
        protocol.move_labware(plate, mag, use_gripper=True)

    # ======================== STEP 4: DUAL MAGNETIC CLARIFICATION ========================
    protocol.comment("Step 4: Dual debris clarification on C1 Magnetic Block")
    protocol.delay(minutes=DEBRIS_MAG_1_MIN, msg="First debris magnetic clearing on C1")

    for src, dst in zip(crude_cols, inter_cols):
        pick_1000_tip()
        p1000_8ch.aspirate(FIRST_CLEAR_UL, src.bottom(CLEAR_ASPIRATE_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
        p1000_8ch.dispense(FIRST_CLEAR_UL, dst.top(-3))
        p1000_8ch.blow_out(dst.top(-3))
        drop_tip()

    protocol.delay(minutes=DEBRIS_MAG_2_MIN, msg="Second debris magnetic clearing on C1")
    for src, dst in zip(inter_cols, clean_cols):
        pick_1000_tip()
        p1000_8ch.aspirate(SECOND_CLEAR_UL, src.bottom(CLEAR_ASPIRATE_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
        p1000_8ch.dispense(SECOND_CLEAR_UL, dst.top(-3))
        p1000_8ch.blow_out(dst.top(-3))
        drop_tip()

    protocol.move_labware(plate, "C2", use_gripper=True)

    # ======================== STEP 5: PB + MAGNETIC NANO BEADS BINDING ========================
    protocol.comment("Step 5: Add PB (600 uL) and Magnetic NanoBeads (50 uL) to clean wells")
    pick_1000_tip()
    for idx, col in enumerate(clean_cols):
        pb_src = pb_wells[idx // 2]
        p1000_8ch.aspirate(PB_UL, pb_src.bottom(RES_ASPIRATE_MM))
        p1000_8ch.dispense(PB_UL, col.top(-3))
        p1000_8ch.blow_out(col.top(-3))
    drop_tip()

    pick_200_tip()
    mix_well(bead_well, 8, 150, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
    for col in clean_cols:
        p1000_8ch.aspirate(NANO_BEAD_UL, bead_well.bottom(RES_ASPIRATE_MM))
        p1000_8ch.dispense(NANO_BEAD_UL, col.top(-3))
        p1000_8ch.blow_out(col.top(-3))
    drop_tip()

    for col in clean_cols:
        pick_1000_tip()
        mix_well(col, 10, 750, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
        drop_tip()

    protocol.move_labware(plate, mag, use_gripper=True)
    protocol.delay(minutes=BIND_MAG_MIN, msg="DNA binding bead collection on C1")

    for col in clean_cols:
        pick_1000_tip()
        waste_column(col, BIND_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
        drop_tip()

    # Non-blocking background preheat on B1 Heater-Shaker so 60C is ready by Step 9
    if p.use_heater_shaker and hs is not None:
        protocol.comment("Preheating B1 Heater-Shaker to 60C in background during EtOH washes")
        hs.set_target_temperature(60)

    # ======================== STEP 6 & 7: 80% EtOH WASH x2 (500 uL x2 + AIR GAP) ========================
    for wash_num in (1, 2):
        protocol.comment(f"Step {5 + wash_num}: 80% EtOH Wash #{wash_num} (500 uL x 2 + air gap; tip reused for mix)")
        protocol.move_labware(plate, "C2", use_gripper=True)

        for idx, col in enumerate(clean_cols):
            etoh_src = etoh_wells[min(len(etoh_wells) - 1, (wash_num - 1) + (idx // 2))]
            pick_1000_tip()
            for _ in range(2):
                p1000_8ch.aspirate(ETOH_SPLIT_UL, etoh_src.bottom(RES_ASPIRATE_MM))
                p1000_8ch.air_gap(ETOH_AIR_GAP_UL)
                p1000_8ch.dispense(ETOH_SPLIT_UL + ETOH_AIR_GAP_UL, col.top(-3))
                p1000_8ch.blow_out(col.top(-3))
            mix_well(col, 8, 700, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
            drop_tip()

        protocol.move_labware(plate, mag, use_gripper=True)
        protocol.delay(minutes=ETOH_MAG_MIN, msg=f"80% EtOH wash #{wash_num} bead settling")

        for col in clean_cols:
            pick_1000_tip()
            waste_column(col, ETOH_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
            drop_tip()

    # ======================== STEP 8: OPTIONAL WE WASH & RESIDUAL REMOVAL ========================
    if not p.skip_we_wash:
        protocol.comment("Step 8: On-magnet WE wash (700 uL slow wall dispense, no mix)")
        prev_disp = p1000_8ch.flow_rate.dispense
        p1000_8ch.flow_rate.dispense = WE_WALL_DISPENSE_RATE
        try:
            pick_1000_tip()
            for idx, col in enumerate(clean_cols):
                we_src = we_wells[idx // 2]
                p1000_8ch.aspirate(WE_UL, we_src.bottom(RES_ASPIRATE_MM))
                p1000_8ch.dispense(WE_UL, col.top(-3).move(Point(x=we_x, y=0, z=0)))
                p1000_8ch.blow_out(col.top(-3))
            drop_tip()
        finally:
            p1000_8ch.flow_rate.dispense = prev_disp

        protocol.delay(minutes=WE_MAG_MIN, msg="WE wash contact on C1 Magnetic Block")

        for col in clean_cols:
            pick_1000_tip()
            waste_column(col, WE_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
            protocol.delay(seconds=30, msg="Residual liquid drainage before secondary aspiration")
            waste_column(col, WE_RESIDUAL_UL, LOW_VOL_HEIGHT_MM, low_x, asp_rate=LOW_VOL_ASPIRATE_RATE)
            drop_tip()
    else:
        protocol.comment("Step 8: WE wash skipped (A/B test); performing secondary EtOH residual removal")
        protocol.delay(seconds=30, msg="EtOH wall drainage before secondary residual removal")
        for col in clean_cols:
            pick_200_tip()
            waste_column(col, WE_RESIDUAL_UL, LOW_VOL_HEIGHT_MM, low_x, asp_rate=LOW_VOL_ASPIRATE_RATE)
            drop_tip()

    if p.air_dry_minutes > 0:
        protocol.delay(minutes=p.air_dry_minutes, msg=f"Air-drying beads on C1 ({p.air_dry_minutes} min)")

    # ======================== STEP 9: 60C ELUTION (DW / EA) ========================
    protocol.comment(f"Step 9: Elution with {elution_add_ul} uL ({p.batch_mode}); reuse 200 uL tip for mix")
    protocol.move_labware(plate, "C2", use_gripper=True)

    for col in clean_cols:
        pick_200_tip()
        p1000_8ch.aspirate(elution_add_ul, elution_buf.bottom(RES_ASPIRATE_MM))
        p1000_8ch.dispense(elution_add_ul, col.bottom(1.0))
        mix_vol = max(10, int(elution_add_ul * 0.7))
        mix_well(col, 10, mix_vol, LOW_VOL_ASPIRATE_RATE * 2, LOW_VOL_DISPENSE_RATE * 2, z_mm=0.8)
        drop_tip()

    if p.use_heater_shaker and hs is not None and hs_adapter is not None:
        hs.open_labware_latch()
        protocol.move_labware(plate, hs_adapter, use_gripper=True)
        hs.close_labware_latch()
        hs.wait_for_temperature()
        hs.set_and_wait_for_shake_speed(ELUTION_SHAKE_RPM)
        protocol.delay(minutes=ELUTION_60C_MIN, msg="60C heated elution shaking on B1 Heater-Shaker")
        hs.deactivate_shaker()
        hs.deactivate_heater()
        hs.open_labware_latch()
        protocol.move_labware(plate, mag, use_gripper=True)
    else:
        protocol.delay(minutes=2.0, msg="Room-temperature elution incubation (Heater-Shaker disabled)")
        protocol.move_labware(plate, mag, use_gripper=True)

    protocol.delay(minutes=ELUTION_MAG_MIN, msg="Final magnetic separation before eluate recovery")

    # ======================== STEP 10: ULTRA-LOW-SPEED ELUATE RECOVERY ========================
    protocol.comment(f"Step 10: Recovering {elution_recovery_ul} uL clean plasmid DNA into D2 96-well plate")
    prev_rates = (p1000_8ch.flow_rate.aspirate, p1000_8ch.flow_rate.dispense)
    p1000_8ch.flow_rate.aspirate = LOW_VOL_ASPIRATE_RATE
    p1000_8ch.flow_rate.dispense = LOW_VOL_DISPENSE_RATE
    try:
        for src, dst in zip(clean_cols, output_cols):
            pick_200_tip()
            p1000_8ch.aspirate(elution_recovery_ul, src.bottom(LOW_VOL_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
            p1000_8ch.dispense(elution_recovery_ul, dst.bottom(1.0))
            p1000_8ch.blow_out(dst.top(-2))
            drop_tip()
    finally:
        p1000_8ch.flow_rate.aspirate, p1000_8ch.flow_rate.dispense = prev_rates

    protocol.comment(
        f"DONE [MagListo v27 HS={'ON' if p.use_heater_shaker else 'OFF'} | {p.batch_mode} | {p.sample_count} samples ({num_cols} cols)]: "
        f"Eluates in D2 Cols 1-{num_cols} (target {elution_recovery_ul} uL). "
        f"Tips used: {used_tips_1000}x 1000uL + {used_tips_200}x 200uL."
    )
