"""BIONEER MagListo 5M Plasmid Extraction Kit (K-3601) — Opentrons Flex v27 (Hybrid 8ch + 1ch).

Automatic Pipette Optimization by Sample Count (supports 2, 4, 6, 8, 10, 12, 14, 16 ... 32):
- Full 8-sample columns (N // 8) -> Right 8-channel pipette (parallel high-speed, A2/A3 + Staging A4/B4).
- Remainder samples (N % 8: e.g. 2, 4, 6) -> Left 1-channel pipette (exact N tips on C3 / A1 right-side,
  ZERO wasted tips, ZERO wasted reagents, ZERO partial-nozzle back-wall bounds errors).

Deck layout (LDM Lab Opentrons Flex):
- A1: 200 uL Filter Tip Rack (Cols 1-8 for 8ch, Cols 12->9 for 1ch)
- A2, A3: 1000 uL Filter Tip Racks (8ch active)
- C3: 1000 uL Filter Tip Rack (1ch dedicated for remainder 2/4/6 samples, or 8ch overflow)
- A4, B4: 1000 uL Staging Area spares; C4: empty Gripper swap slot
- B1: Heater-Shaker Module GEN1 + opentrons_96_deep_well_adapter
- B2: 12-well Reagent Reservoir (nest_12_reservoir_15ml)
- B3: Liquid Waste Reservoir (nest_1_reservoir_195ml)
- C1: Magnetic Block GEN1
- C2: Working 96 Deep-Well Plate (Cols 1-4 crude, 5-8 intermediate, 9-12 clean)
- D1: Temperature Module GEN2 + 24-well Aluminum Block
- D2: Clean 96-well PCR Elution Output Plate
- D3: Trash Bin
"""

from __future__ import annotations

import math
from opentrons import protocol_api
from opentrons.types import Point

requirements = {"robotType": "Flex", "apiLevel": "2.22"}
metadata = {
    "protocolName": "BIONEER MagListo K-3601 Flex v27 | Hybrid 8ch+1ch (2-32 samples)",
    "author": "LDM-lab-KUmed Automation",
    "description": (
        "Hybrid 8ch+1ch BIONEER MagListo 5M Miniprep for Opentrons Flex. "
        "Optimizes tip & reagent usage automatically for 2, 4, 6, 8, 10, 12, 14, 16..32 samples."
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
        description="Auto-optimizes 8ch + 1ch pipettes for 2,4,6,8,10,12,14,16..32.",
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

    if not protocol.is_simulating() and not p.wet_run_confirmed:
        raise RuntimeError(
            "SAFETY LOCK: Confirm tip-rack lids are removed and deck configuration matches "
            "(B1 Heater-Shaker, C1 MagBlock, D1 TempMod, D2 Elution, D3 Trash, A4-C4 Staging) "
            "before setting wet_run_confirmed=True."
        )

    n_samples = int(p.sample_count)
    full_cols = n_samples // 8        # 0..4 columns handled by Right 8-channel
    rem_samples = n_samples % 8       # 0..7 remainder wells handled by Left 1-channel
    total_cols = math.ceil(n_samples / 8)
    if total_cols > 4:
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
        hs = protocol.load_module("heaterShakerModuleV1", "B1")
        hs_adapter = hs.load_adapter(HS_96_DEEP_ADAPTER)

    mag = protocol.load_module("magneticBlockV1", "C1")
    temp_mod = protocol.load_module("temperature module gen2", "D1")
    temp_mod.load_labware(TEMP_24_BLOCK_LABWARE)
    trash = protocol.load_trash_bin("D3")

    tiprack_200 = protocol.load_labware(TIPRACK_200_LABWARE, "A1")
    tiprack_1000_1 = protocol.load_labware(TIPRACK_1000_LABWARE, "A2")
    tiprack_1000_2 = protocol.load_labware(TIPRACK_1000_LABWARE, "A3")
    tiprack_1000_3 = protocol.load_labware(TIPRACK_1000_LABWARE, "C3")
    staging_1000_1 = protocol.load_labware(TIPRACK_1000_LABWARE, "A4")
    staging_1000_2 = protocol.load_labware(TIPRACK_1000_LABWARE, "B4")

    res = protocol.load_labware(REAGENT_RES_LABWARE, "B2", label="Reagent Reservoir (12-well)")
    waste = protocol.load_labware(WASTE_RES_LABWARE, "B3", label="Liquid Waste")["A1"]
    plate = protocol.load_labware(DEEP_WELL_LABWARE, "C2", label="MagListo Working Deep-Well Plate")
    elution_plate = protocol.load_labware(ELUTION_PLATE_LABWARE, "D2", label="Elution Output Plate (96-well)")

    p1 = protocol.load_instrument("flex_1channel_1000", "left")
    p8 = protocol.load_instrument("flex_8channel_1000", "right")
    for pip in (p1, p8):
        pip.flow_rate.aspirate = BULK_ASPIRATE_RATE
        pip.flow_rate.dispense = BULK_DISPENSE_RATE

    # ======================== HYBRID TIP MANAGEMENT ========================
    # 8ch uses A2, A3 (+ C3 if rem_samples == 0) + Staging A4/B4 (swap via C4)
    # 1ch uses C3 (all 96 single tips) for 1000uL and A1 cols 12->9 for 200uL
    active_8ch_racks = [tiprack_1000_1, tiprack_1000_2] + ([tiprack_1000_3] if rem_samples == 0 else [])
    staging_racks = [(staging_1000_1, "A4"), (staging_1000_2, "B4")]
    empty_swap_slot = "C4"

    q8_1000 = [w for r in active_8ch_racks for w in r.rows()[0]]
    q8_200 = list(tiprack_200.rows()[0] if rem_samples == 0 else tiprack_200.rows()[0][:8])

    q1_1000 = [w for col in tiprack_1000_3.columns() for w in col] if rem_samples > 0 else []
    q1_200 = [w for col in reversed(tiprack_200.columns()[8:]) for w in col]  # Cols 12->9 for 1ch

    tips_used = {"1000": 0, "200": 0}

    def pick_tip(pip: protocol_api.InstrumentContext, size: int) -> None:
        nonlocal q8_1000, empty_swap_slot
        if pip is p8:
            if size == 1000:
                if not q8_1000:
                    if not staging_racks:
                        raise RuntimeError("Out of 1000 uL 8-channel tip racks.")
                    next_rack, origin = staging_racks.pop(0)
                    old_rack = active_8ch_racks[0]
                    protocol.move_labware(old_rack, empty_swap_slot, use_gripper=True)
                    protocol.move_labware(next_rack, "A2", use_gripper=True)
                    empty_swap_slot = origin
                    active_8ch_racks[0] = next_rack
                    q8_1000 = list(next_rack.rows()[0])
                p8.pick_up_tip(q8_1000.pop(0))
                tips_used["1000"] += 8
            else:
                p8.pick_up_tip(q8_200.pop(0))
                tips_used["200"] += 8
        else:
            if size == 1000:
                p1.pick_up_tip(q1_1000.pop(0))
                tips_used["1000"] += 1
            else:
                p1.pick_up_tip(q1_200.pop(0))
                tips_used["200"] += 1

    def drop_tip(pip: protocol_api.InstrumentContext) -> None:
        if pip.has_tip:
            pip.drop_tip(trash)

    # ======================== WELL TARGETS (HYBRID) ========================
    # 8-channel column tops (0..full_cols-1)
    crude_8 = [plate.rows()[0][i] for i in range(0, full_cols)]
    inter_8 = [plate.rows()[0][i] for i in range(4, 4 + full_cols)]
    clean_8 = [plate.rows()[0][i] for i in range(8, 8 + full_cols)]
    out_8 = [elution_plate.rows()[0][i] for i in range(0, full_cols)]

    # 1-channel individual remainder wells (column `full_cols`, rows 0..rem_samples-1)
    crude_1 = plate.columns()[full_cols][:rem_samples] if rem_samples > 0 else []
    inter_1 = plate.columns()[4 + full_cols][:rem_samples] if rem_samples > 0 else []
    clean_1 = plate.columns()[8 + full_cols][:rem_samples] if rem_samples > 0 else []
    out_1 = elution_plate.columns()[full_cols][:rem_samples] if rem_samples > 0 else []

    # Unified target tuples: (pipette, crude, inter, clean, out, col_idx)
    targets: list[tuple[protocol_api.InstrumentContext, protocol_api.Well, protocol_api.Well, protocol_api.Well, protocol_api.Well, int]] = []
    for idx in range(full_cols):
        targets.append((p8, crude_8[idx], inter_8[idx], clean_8[idx], out_8[idx], idx))
    for w_crude, w_inter, w_clean, w_out in zip(crude_1, inter_1, clean_1, out_1):
        targets.append((p1, w_crude, w_inter, w_clean, w_out, full_cols))

    # Reagent reservoir wells (B2)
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

    def mix_well(
        pip: protocol_api.InstrumentContext,
        well: protocol_api.Well,
        cycles: int,
        vol: float,
        asp_rate: float,
        disp_rate: float,
        z_mm: float = 1.5,
    ) -> None:
        prev = (pip.flow_rate.aspirate, pip.flow_rate.dispense)
        pip.flow_rate.aspirate = asp_rate
        pip.flow_rate.dispense = disp_rate
        try:
            for _ in range(cycles):
                pip.aspirate(vol, well.bottom(z_mm))
                pip.dispense(vol, well.bottom(max(1.0, z_mm - 0.5)))
            pip.blow_out(well.top(-3))
        finally:
            pip.flow_rate.aspirate, pip.flow_rate.dispense = prev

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

    def waste_target(
        pip: protocol_api.InstrumentContext,
        src: protocol_api.Well,
        total_ul: float,
        height_mm: float,
        x_mm: float,
        asp_rate: float = BULK_ASPIRATE_RATE,
    ) -> None:
        prev_asp = pip.flow_rate.aspirate
        pip.flow_rate.aspirate = asp_rate
        try:
            remain = total_ul
            while remain > 0:
                amt = min(800.0, remain)
                pip.aspirate(amt, src.bottom(height_mm).move(Point(x=x_mm, y=0, z=0)))
                pip.dispense(amt, waste.top(-4))
                pip.blow_out(waste.top(-4))
                remain -= amt
        finally:
            pip.flow_rate.aspirate = prev_asp

    def dispense_above_all(
        src_fn,
        vol: float,
        tip_size: int,
        well_selector,
        x_offset: float = 0.0,
        disp_rate: float | None = None,
        premix_src: tuple[protocol_api.Well, int, float] | None = None,
    ) -> None:
        """Dispenses reagent above liquid reusing 1 tip per pipette type (8ch and/or 1ch)."""
        for pip_type in (p8, p1):
            group = [t for t in targets if t[0] is pip_type]
            if not group:
                continue
            prev_disp = pip_type.flow_rate.dispense
            if disp_rate is not None:
                pip_type.flow_rate.dispense = disp_rate
            try:
                pick_tip(pip_type, tip_size)
                if premix_src is not None:
                    mix_well(pip_type, premix_src[0], premix_src[1], premix_src[2], MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
                for t in group:
                    src = src_fn(t[5])
                    dst = well_selector(t)
                    pip_type.aspirate(vol, src.bottom(RES_ASPIRATE_MM))
                    pip_type.dispense(vol, dst.top(-3).move(Point(x=x_offset, y=0, z=0)))
                    pip_type.blow_out(dst.top(-3))
                drop_tip(pip_type)
            finally:
                pip_type.flow_rate.dispense = prev_disp

    mode_desc = f"{full_cols}x8ch + {rem_samples}x1ch"
    protocol.pause(
        f"[MagListo v27 Hybrid | {p.batch_mode} | {n_samples} samples ({mode_desc})] "
        "VERIFY: (1) Tip-rack lids removed on A1/A2/A3/C3/A4/B4 (C4 empty); "
        "(2) C2 pellets loaded column-major; (3) B2 reservoir A1-A12 filled; "
        "(4) B1 HS, B3 Waste, C1 MagBlock, D1 TempMod, D2 Elution Plate, D3 Trash."
    )

    # ======================== STEP 1: PM1 RESUSPENSION ========================
    for pip, crude, _, _, _, _ in targets:
        pick_tip(pip, 1000)
        mix_well(pip, pm1, 3, 400, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
        pip.aspirate(PM1_UL, pm1.bottom(RES_ASPIRATE_MM))
        pip.dispense(PM1_UL, crude.bottom(2.0))
        mix_well(pip, crude, 6, 160, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
        drop_tip(pip)

    # ======================== STEP 2: P2 LYSIS ========================
    if p.use_heater_shaker and hs is not None:
        dispense_above_all(lambda _: p2, P2_UL, 1000, lambda t: t[1])
        shake_plate("C2", p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "P2 gentle lysis shaking on B1")
    else:
        for pip, crude, _, _, _, _ in targets:
            pick_tip(pip, 1000)
            pip.aspirate(P2_UL, p2.bottom(RES_ASPIRATE_MM))
            pip.dispense(P2_UL, crude.top(-3))
            mix_well(pip, crude, 5, 250, GENTLE_LYSIS_ASPIRATE_RATE, GENTLE_LYSIS_DISPENSE_RATE, z_mm=2.0)
            drop_tip(pip)
        protocol.delay(seconds=45, msg="Gentle alkaline lysis incubation")

    # ======================== STEP 3: PC NEUTRALIZATION ========================
    if p.use_heater_shaker and hs is not None:
        dispense_above_all(lambda _: pc, PC_UL, 1000, lambda t: t[1])
        shake_plate(mag, p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "PC gentle neutralization shaking -> C1")
    else:
        for pip, crude, _, _, _, _ in targets:
            pick_tip(pip, 1000)
            pip.aspirate(PC_UL, pc.bottom(RES_ASPIRATE_MM))
            pip.dispense(PC_UL, crude.top(-3))
            mix_well(pip, crude, 5, 350, GENTLE_LYSIS_ASPIRATE_RATE, GENTLE_LYSIS_DISPENSE_RATE, z_mm=2.0)
            drop_tip(pip)
        protocol.move_labware(plate, mag, use_gripper=True)

    # ======================== STEP 4: DUAL MAGNETIC CLARIFICATION ========================
    protocol.delay(minutes=DEBRIS_MAG_1_MIN, msg="First debris magnetic clearing on C1")
    for pip, crude, inter, _, _, _ in targets:
        pick_tip(pip, 1000)
        pip.aspirate(FIRST_CLEAR_UL, crude.bottom(CLEAR_ASPIRATE_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
        pip.dispense(FIRST_CLEAR_UL, inter.top(-3))
        pip.blow_out(inter.top(-3))
        drop_tip(pip)

    protocol.delay(minutes=DEBRIS_MAG_2_MIN, msg="Second debris magnetic clearing on C1")
    for pip, _, inter, clean, _, _ in targets:
        pick_tip(pip, 1000)
        pip.aspirate(SECOND_CLEAR_UL, inter.bottom(CLEAR_ASPIRATE_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
        pip.dispense(SECOND_CLEAR_UL, clean.top(-3))
        pip.blow_out(clean.top(-3))
        drop_tip(pip)

    protocol.move_labware(plate, "C2", use_gripper=True)

    # ======================== STEP 5: PB + NANO BEADS BINDING ========================
    dispense_above_all(lambda col_idx: pb_wells[min(1, col_idx // 2)], PB_UL, 1000, lambda t: t[3])
    dispense_above_all(
        lambda _: bead_well,
        NANO_BEAD_UL,
        200,
        lambda t: t[3],
        premix_src=(bead_well, 8, 150),
    )

    for pip, _, _, clean, _, _ in targets:
        pick_tip(pip, 1000)
        mix_well(pip, clean, 10, 750, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
        drop_tip(pip)

    protocol.move_labware(plate, mag, use_gripper=True)
    protocol.delay(minutes=BIND_MAG_MIN, msg="DNA binding bead collection on C1")

    for pip, _, _, clean, _, _ in targets:
        pick_tip(pip, 1000)
        waste_target(pip, clean, BIND_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
        drop_tip(pip)

    if p.use_heater_shaker and hs is not None:
        hs.set_target_temperature(60)

    # ======================== STEP 6 & 7: 80% EtOH WASH x2 ========================
    for wash_num in (1, 2):
        protocol.move_labware(plate, "C2", use_gripper=True)
        for pip, _, _, clean, _, col_idx in targets:
            etoh_src = etoh_wells[min(len(etoh_wells) - 1, (wash_num - 1) + (col_idx // 2))]
            pick_tip(pip, 1000)
            for _ in range(2):
                pip.aspirate(ETOH_SPLIT_UL, etoh_src.bottom(RES_ASPIRATE_MM))
                pip.air_gap(ETOH_AIR_GAP_UL)
                pip.dispense(ETOH_SPLIT_UL + ETOH_AIR_GAP_UL, clean.top(-3))
                pip.blow_out(clean.top(-3))
            mix_well(pip, clean, 8, 700, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
            drop_tip(pip)

        protocol.move_labware(plate, mag, use_gripper=True)
        protocol.delay(minutes=ETOH_MAG_MIN, msg=f"80% EtOH wash #{wash_num} bead settling")

        for pip, _, _, clean, _, _ in targets:
            pick_tip(pip, 1000)
            waste_target(pip, clean, ETOH_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
            drop_tip(pip)

    # ======================== STEP 8: OPTIONAL WE WASH & DRY ========================
    if not p.skip_we_wash:
        dispense_above_all(
            lambda col_idx: we_wells[min(1, col_idx // 2)],
            WE_UL,
            1000,
            lambda t: t[3],
            x_offset=we_x,
            disp_rate=WE_WALL_DISPENSE_RATE,
        )
        protocol.delay(minutes=WE_MAG_MIN, msg="WE wash contact on C1 Magnetic Block")
        for pip, _, _, clean, _, _ in targets:
            pick_tip(pip, 1000)
            waste_target(pip, clean, WE_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
            protocol.delay(seconds=30, msg="Residual drainage before secondary aspiration")
            waste_target(pip, clean, WE_RESIDUAL_UL, LOW_VOL_HEIGHT_MM, low_x, asp_rate=LOW_VOL_ASPIRATE_RATE)
            drop_tip(pip)
    else:
        protocol.delay(seconds=30, msg="EtOH drainage before secondary residual removal")
        for pip, _, _, clean, _, _ in targets:
            pick_tip(pip, 200)
            waste_target(pip, clean, WE_RESIDUAL_UL, LOW_VOL_HEIGHT_MM, low_x, asp_rate=LOW_VOL_ASPIRATE_RATE)
            drop_tip(pip)

    if p.air_dry_minutes > 0:
        protocol.delay(minutes=p.air_dry_minutes, msg=f"Air-drying beads on C1 ({p.air_dry_minutes} min)")

    # ======================== STEP 9: 60C ELUTION ========================
    protocol.move_labware(plate, "C2", use_gripper=True)
    for pip, _, _, clean, _, _ in targets:
        pick_tip(pip, 200)
        pip.aspirate(elution_add_ul, elution_buf.bottom(RES_ASPIRATE_MM))
        pip.dispense(elution_add_ul, clean.bottom(1.0))
        mix_well(pip, clean, 10, max(10, int(elution_add_ul * 0.7)), LOW_VOL_ASPIRATE_RATE * 2, LOW_VOL_DISPENSE_RATE * 2, z_mm=0.8)
        drop_tip(pip)

    if p.use_heater_shaker and hs is not None and hs_adapter is not None:
        hs.open_labware_latch()
        protocol.move_labware(plate, hs_adapter, use_gripper=True)
        hs.close_labware_latch()
        hs.wait_for_temperature()
        hs.set_and_wait_for_shake_speed(ELUTION_SHAKE_RPM)
        protocol.delay(minutes=ELUTION_60C_MIN, msg="60C heated elution shaking on B1")
        hs.deactivate_shaker()
        hs.deactivate_heater()
        hs.open_labware_latch()
        protocol.move_labware(plate, mag, use_gripper=True)
    else:
        protocol.delay(minutes=2.0, msg="Room-temperature elution incubation")
        protocol.move_labware(plate, mag, use_gripper=True)

    protocol.delay(minutes=ELUTION_MAG_MIN, msg="Final magnetic separation")

    # ======================== STEP 10: ULTRA-LOW-SPEED RECOVERY ========================
    for pip, _, _, clean, out_well, _ in targets:
        prev = (pip.flow_rate.aspirate, pip.flow_rate.dispense)
        pip.flow_rate.aspirate = LOW_VOL_ASPIRATE_RATE
        pip.flow_rate.dispense = LOW_VOL_DISPENSE_RATE
        try:
            pick_tip(pip, 200)
            pip.aspirate(elution_recovery_ul, clean.bottom(LOW_VOL_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
            pip.dispense(elution_recovery_ul, out_well.bottom(1.0))
            pip.blow_out(out_well.top(-2))
            drop_tip(pip)
        finally:
            pip.flow_rate.aspirate, pip.flow_rate.dispense = prev

    protocol.comment(
        f"DONE [MagListo v27 Hybrid | {p.batch_mode} | {n_samples} samples ({mode_desc})]: "
        f"Eluates in D2 ({elution_recovery_ul} uL). "
        f"Tips used: {tips_used['1000']}x 1000uL + {tips_used['200']}x 200uL."
    )
