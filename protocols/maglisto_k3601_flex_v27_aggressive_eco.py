"""BIONEER MagListo 5M Plasmid Extraction Kit (K-3601) — Opentrons Flex v27 [AGGRESSIVE ECO / 적극 절약].

Physical Flex hardware layout (verified with lab robot):
- A1: 200 uL Filter Tip Rack (lid OFF; 4 samples -> 6 tips A1-F1)
- A2 (+ A3/C3/Staging A4/B4 loaded only as needed): 1000 uL Filter Tip Rack (lid OFF; 4 samples -> 17 tips Cols 1-3)
- B1: 24-well 1.5/1.7 mL Tube Rack (opentrons_24_tuberack_nest_1.5ml_snapcap)
      - Col 1 (A1-D1): 4 spun-down bacterial pellets in 1.7 mL tubes (lids OPEN) for Step 1 PM1 resuspension
      - Col 6 (A6, B6): Small-volume reagents (A6: NanoBeads 400 uL, B6: Elution DW/EA 300 uL, lids OPEN)
- B2: 12-well Reagent Reservoir (nest_12_reservoir_15ml)
      - A1 PM1 (2.5 mL), A2 P2 (2.5 mL), A3 PC (2.5 mL), A4 PB (4.0 mL), A7 80% EtOH (10.0 mL), A10 WE (4.5 mL)
- B3: Liquid Waste Reservoir (nest_1_reservoir_195ml, empty)
- C1: Magnetic Block GEN1 (96-well, empty — Gripper moves C2 plate here)
- C2: Working 96 Deep-Well Plate (nest_96_wellplate_2ml_deep, starts EMPTY when starting from B1 1.7 mL tubes)
- D1: Heater-Shaker Module GEN1 + opentrons_96_deep_well_adapter (NO Temperature Module on deck)
- D2: Clean 96-well PCR Elution Output Plate (opentrons_96_wellplate_200ul_pcr_full_skirt; output A1-D1)
- D3: Trash Bin (empty)

Tip-saving optimizations (4 samples: 17x 1000 uL + 6x 200 uL = 23 tips total):
- Step 1: Same 1000 uL tip/sample adds PM1 (200 uL) into B1 1.7 mL tube, resuspends pellet (8x mix), and transfers 200 uL into C2 (A1-D1)
- Step 2 & 3: Shared 1000 uL tip above liquid + gentle shake on D1 Heater-Shaker (1000 rpm x 30s)
- Step 4a -> 4b: Same sample's clarification tip parked (return_tip) and reused from 4a (A1-D1 -> A5-D5) to 4b (A5-D5 -> A9-D9)
- Step 5: Shared PB + NanoBeads above liquid, binding mix on D1 Heater-Shaker (1200 rpm x 2 min), dedicated parked waste tips
- Step 6 & 7: Single parked shared EtOH tip + D1 Heater-Shaker shaking (1100 rpm x 45s) + parked waste tips
  (60C background preheat starts AFTER EtOH Wash #2 leaves D1 Heater-Shaker — never heats 80% EtOH!)
- Step 8: Shared WE tip + parked waste tips final discard & 25 uL residual removal
- Step 9: Shared 200 uL tip dispenses Elution DW/EA at bottom(5.0) + 60C D1 Heater-Shaker (1200 rpm x 90s)
- Step 10: Fresh 200 uL tips recover clean DNA into D2 (A1-D1)
"""

from __future__ import annotations

import math
from opentrons import protocol_api
from opentrons.types import Point

requirements = {"robotType": "Flex", "apiLevel": "2.22"}
metadata = {
    "protocolName": "BIONEER MagListo K-3601 Flex v27 [Aggressive Eco / D1-HS + B1-1.7mL]",
    "author": "LDM-lab-KUmed Automation",
    "description": (
        "Aggressive tip-saving BIONEER MagListo 5M Miniprep for Opentrons Flex "
        "(C1 MagBlock, D1 Heater-Shaker + 96 Deep-Well Adapter, B1 24-well 1.7mL tube pellets -> C2 plate, B2 12-well reservoir). "
        "4 samples: 17x 1000uL + 6x 200uL = 23 tips."
    ),
}

# ======================== TUNABLE CONSTANTS ========================
DEEP_WELL_LABWARE = "nest_96_wellplate_2ml_deep"
ELUTION_PLATE_LABWARE = "opentrons_96_wellplate_200ul_pcr_full_skirt"
REAGENT_RES_LABWARE = "nest_12_reservoir_15ml"
WASTE_RES_LABWARE = "nest_1_reservoir_195ml"
TIPRACK_200_LABWARE = "opentrons_flex_96_filtertiprack_200ul"
TIPRACK_1000_LABWARE = "opentrons_flex_96_filtertiprack_1000ul"
TUBE_RACK_24_LABWARE = "opentrons_24_tuberack_nest_1.5ml_snapcap"
HS_96_DEEP_ADAPTER = "opentrons_96_deep_well_adapter"

BEAD_PELLET_SIDE_X = "center"  # "center" | "left" | "right"
BEAD_SAFE_OFFSET_MM = 1.5
LOW_VOLUME_OFFSET_MM = 0.5
WE_WALL_OFFSET_MM = 2.0

# Volumes (uL)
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
ETOH_USABLE_PER_WELL_UL = 12000.0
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
TUBE_ASPIRATE_MM = 0.8
BULK_WASTE_HEIGHT_MM = 3.5
CLEAR_ASPIRATE_HEIGHT_MM = 2.0
LOW_VOL_HEIGHT_MM = 0.8
ELUTION_NONCONTACT_MM = 5.0  # Low enough for 15-30 uL droplet to reach bottom, above dry beads

# Timings & Heater-Shaker speeds
LYSIS_SHAKE_SEC = 30
DEBRIS_MAG_1_MIN = 2.5
DEBRIS_MAG_2_MIN = 1.5
BIND_SHAKE_RPM = 1200
BIND_SHAKE_SEC = 120
BIND_MAG_MIN = 2.5
ETOH_SHAKE_RPM = 1100
ETOH_SHAKE_SEC = 45
ETOH_MAG_MIN = 1.5
WE_MAG_MIN = 1.5
ELUTION_60C_MIN = 1.5
ELUTION_SHAKE_RPM = 1200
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
        description="Total samples (default 4: B1 1.7mL tubes A1-D1 -> C2 A1-D1).",
        default=4,
        minimum=1,
        maximum=32,
        unit="samples",
    )
    parameters.add_bool(
        variable_name="start_from_b1_tubes",
        display_name="Start Pellets in B1 1.7mL",
        description="ON: Resuspend pellets in B1 24-well 1.7mL tubes (1-20 samples) and transfer to C2.",
        default=True,
    )
    parameters.add_str(
        variable_name="pipette_mode",
        display_name="Pipette Mode",
        description="AUTO uses Left 1ch for 1-7 samples and Right 8ch for 8-32 samples (plate steps).",
        choices=[
            {"display_name": "Auto (1-7: 1ch / 8-32: 8ch)", "value": "AUTO"},
            {"display_name": "Force 1-Channel (Left)", "value": "SINGLE_1CH"},
            {"display_name": "Force 8-Channel (Right)", "value": "MULTI_8CH"},
        ],
        default="AUTO",
    )
    parameters.add_bool(
        variable_name="small_reagents_in_b1",
        display_name="Use B1 Tubes (Beads/DW, 1ch)",
        description="In 1ch mode, aspirate NanoBeads from B1:A6 and Elution DW/EA from B1:B6 to save reagent.",
        default=True,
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
        display_name="Use D1 Heater-Shaker",
        description="Use D1 Heater-Shaker (+ 96 Deep-Well Adapter) for lysis, bind, EtOH wash, and 60C elution.",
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
        description="Air-dry duration on C1 Magnetic Block after final wash.",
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
            "SAFETY LOCK: Confirm tip-rack lids are removed, B1 1.7mL tube lids are OPEN, "
            "deck configuration (C1 MagBlock, D1 Heater-Shaker + 96 Deep-Well Adapter, D3 Trash) matches physical hardware, "
            "and Labware Offsets (LPC) are validated before setting wet_run_confirmed=True."
        )

    num_cols = math.ceil(p.sample_count / 8)
    if not (1 <= p.sample_count <= 32):
        raise ValueError("v27 single-plate dual-clarification supports 1 to 32 samples (1 to 4 columns).")

    if p.start_from_b1_tubes and p.sample_count > 20:
        raise ValueError("B1 24-well 1.7mL tube rack supports up to 20 sample pellets (Cols 1-5) while keeping Col 6 free.")

    if p.pipette_mode == "SINGLE_1CH":
        use_1ch = True
    elif p.pipette_mode == "MULTI_8CH":
        use_1ch = False
    else:
        use_1ch = p.sample_count < 8

    use_b1_small_tubes = use_1ch and p.small_reagents_in_b1

    if p.elution_volume_ul > 0:
        elution_add_ul = max(15, p.elution_volume_ul)
    else:
        elution_add_ul = 30 if p.batch_mode == "MORNING_OV" else 15

    elution_recovery_ul = max(10, elution_add_ul - (8 if elution_add_ul >= 30 else 3))

    # ======================== DECK & MODULES ========================
    # Matches physical lab Flex: C1 = Magnetic Block GEN1, D1 = Heater-Shaker GEN1 (+ 96 Deep-Well Adapter)
    mag = protocol.load_module("magneticBlockV1", "C1")

    hs = None
    hs_adapter = None
    if p.use_heater_shaker:
        hs = protocol.load_module("heaterShakerModuleV1", "D1")
        hs_adapter = hs.load_adapter(HS_96_DEEP_ADAPTER)

    trash = protocol.load_trash_bin("D3")

    # Calculate exact 1000 uL tip racks needed (Aggressive Eco)
    n_units = p.sample_count if use_1ch else num_cols
    tips_per_pick = 1 if use_1ch else 8
    step1_tips = p.sample_count if p.start_from_b1_tubes else (n_units * tips_per_pick)
    plate_picks_1000 = (
        (1 if p.use_heater_shaker else n_units)  # Step 2: P2
        + (1 if p.use_heater_shaker else n_units)  # Step 3: PC
        + n_units  # Step 4: Dual clarification (4a tip parked & reused for 4b)
        + 1 + (0 if p.use_heater_shaker else n_units) + n_units  # Step 5: PB + (mix if HS OFF) + parked waste tip
        + (1 if p.use_heater_shaker else 2 * n_units)  # Step 6 & 7: parked shared EtOH tip
        + (1 if not p.skip_we_wash else 0)  # Step 8: WE add
    )
    # If Step 1 uses 1ch (tubes) while Steps 2-10 use 8ch, reserve whole columns for 1ch tips
    step1_reserved_tips = (math.ceil(step1_tips / 8) * 8) if (p.start_from_b1_tubes and not use_1ch) else step1_tips
    total_1000_tips_est = step1_reserved_tips + (plate_picks_1000 * tips_per_pick)
    needed_1000_racks = max(1, math.ceil(total_1000_tips_est / 96))

    tiprack_200 = protocol.load_labware(TIPRACK_200_LABWARE, "A1")
    active_1000_slots = ["A2", "A3", "C3"]
    staging_1000_slots = ["A4", "B4"]

    active_1000_racks: list[protocol_api.Labware] = []
    for slot in active_1000_slots[: min(needed_1000_racks, len(active_1000_slots))]:
        active_1000_racks.append(protocol.load_labware(TIPRACK_1000_LABWARE, slot))

    staging_racks: list[tuple[protocol_api.Labware, str]] = []
    if needed_1000_racks > len(active_1000_slots):
        extra = needed_1000_racks - len(active_1000_slots)
        if extra > len(staging_1000_slots):
            raise ValueError(f"Requested run requires {needed_1000_racks}x 1000 uL tip racks (max 5 supported).")
        for slot in staging_1000_slots[:extra]:
            staging_racks.append((protocol.load_labware(TIPRACK_1000_LABWARE, slot), slot))

    loaded_1000_slots = [r.parent for r in active_1000_racks] + [s for _, s in staging_racks]

    # B1 24-well 1.5/1.7 mL Tube Rack (sample pellets A1-D1 + optional small reagents A6/B6)
    tube_rack = None
    if p.start_from_b1_tubes or use_b1_small_tubes:
        tube_rack = protocol.load_labware(TUBE_RACK_24_LABWARE, "B1", label="B1 24-well 1.7mL Tube Rack")

    # Working labware
    res = protocol.load_labware(REAGENT_RES_LABWARE, "B2", label="Reagent Reservoir (12-well)")
    waste = protocol.load_labware(WASTE_RES_LABWARE, "B3", label="Liquid Waste")["A1"]
    plate = protocol.load_labware(DEEP_WELL_LABWARE, "C2", label="MagListo Working Deep-Well Plate")
    elution_plate = protocol.load_labware(ELUTION_PLATE_LABWARE, "D2", label="Elution Output Plate (96-well)")

    # Pipettes
    p1000_1ch = protocol.load_instrument(
        "flex_1channel_1000",
        "left",
        tip_racks=[tiprack_200] + active_1000_racks,
    )
    p1000_8ch = protocol.load_instrument(
        "flex_8channel_1000",
        "right",
        tip_racks=[tiprack_200] + active_1000_racks,
    )
    p1000_1ch.flow_rate.aspirate = BULK_ASPIRATE_RATE
    p1000_1ch.flow_rate.dispense = BULK_DISPENSE_RATE
    p1000_8ch.flow_rate.aspirate = BULK_ASPIRATE_RATE
    p1000_8ch.flow_rate.dispense = BULK_DISPENSE_RATE
    pip = p1000_1ch if use_1ch else p1000_8ch

    # Tip queues (if Step 1 uses 1ch tubes while plate steps use 8ch, reserve first N columns of A2 for 1ch)
    empty_swap_slot = "C4"
    used_tips_1000 = 0
    used_tips_200 = 0
    parked_racks: set[protocol_api.Labware] = set()

    if use_1ch:
        tip_1000_1ch_queue = [w for r in active_1000_racks for w in r.wells()]
        tip_1000_queue = tip_1000_1ch_queue
        tip_200_queue = list(tiprack_200.wells())
    else:
        reserved_1ch_cols = math.ceil(p.sample_count / 8) if p.start_from_b1_tubes else 0
        tip_1000_1ch_queue = [
            w for col in active_1000_racks[0].columns()[:reserved_1ch_cols] for w in col
        ]
        tip_1000_queue = list(active_1000_racks[0].rows()[0][reserved_1ch_cols:]) + [
            w for r in active_1000_racks[1:] for w in r.rows()[0]
        ]
        tip_200_queue = list(tiprack_200.rows()[0])

    def pick_1000_tip_1ch() -> protocol_api.Well:
        nonlocal used_tips_1000
        if not tip_1000_1ch_queue:
            raise RuntimeError("Out of 1000 uL 1ch tips for Step 1 tube resuspension.")
        tip_well = tip_1000_1ch_queue.pop(0)
        p1000_1ch.pick_up_tip(tip_well)
        used_tips_1000 += 1
        return tip_well

    def pick_1000_tip() -> protocol_api.Well:
        nonlocal tip_1000_queue, used_tips_1000, empty_swap_slot
        if not tip_1000_queue:
            if not staging_racks:
                raise RuntimeError("Out of 1000 uL tip racks (active + staging exhausted).")
            next_rack, next_origin_slot = staging_racks.pop(0)
            swap_idx = next(
                (i for i, r in enumerate(active_1000_racks) if r not in parked_racks),
                0,
            )
            old_rack = active_1000_racks[swap_idx]
            target_slot = str(old_rack.parent)
            protocol.move_labware(old_rack, empty_swap_slot, use_gripper=True)
            protocol.move_labware(next_rack, target_slot, use_gripper=True)
            empty_swap_slot = next_origin_slot
            active_1000_racks[swap_idx] = next_rack
            tip_1000_queue = list(next_rack.wells()) if use_1ch else list(next_rack.rows()[0])
        tip_well = tip_1000_queue.pop(0)
        pip.pick_up_tip(tip_well)
        used_tips_1000 += tips_per_pick
        return tip_well

    def pick_200_tip() -> protocol_api.Well:
        nonlocal used_tips_200
        if not tip_200_queue:
            raise RuntimeError("Out of 200 uL filter tips in A1.")
        tip_well = tip_200_queue.pop(0)
        pip.pick_up_tip(tip_well)
        used_tips_200 += tips_per_pick
        return tip_well

    def park_tip(tip_well: protocol_api.Well) -> None:
        if pip.has_tip:
            parked_racks.add(tip_well.parent)
            pip.return_tip()

    def drop_tip(active_pip: protocol_api.InstrumentContext | None = None) -> None:
        target_pip = active_pip or pip
        if target_pip.has_tip:
            target_pip.drop_tip(trash)

    # Reagents
    pm1 = res["A1"]
    p2 = res["A2"]
    pc = res["A3"]
    pb_wells = [res["A4"], res["A5"]]
    etoh_wells = [res["A7"], res["A8"], res["A9"]]
    we_wells = [res["A10"], res["A11"]]

    if use_b1_small_tubes and tube_rack is not None:
        bead_well = tube_rack["A6"]
        elution_buf = tube_rack["B6"]
        small_asp_mm = TUBE_ASPIRATE_MM
        bead_mix_z_mm = 1.0
    else:
        bead_well = res["A6"]
        elution_buf = res["A12"]
        small_asp_mm = RES_ASPIRATE_MM
        bead_mix_z_mm = 1.5

    etoh_remaining_ul = [ETOH_USABLE_PER_WELL_UL for _ in etoh_wells]
    etoh_well_idx = 0

    def next_etoh_well(draw_per_tip_ul: float) -> protocol_api.Well:
        nonlocal etoh_well_idx, etoh_remaining_ul
        needed_total_ul = draw_per_tip_ul * tips_per_pick
        while etoh_well_idx < len(etoh_wells) and etoh_remaining_ul[etoh_well_idx] < needed_total_ul:
            etoh_well_idx += 1
        if etoh_well_idx >= len(etoh_wells):
            protocol.pause(
                "80% EtOH in B2 A7-A9 depleted. Please refill B2 A7-A9 with fresh 80% EtOH (14 mL each) and press Resume."
            )
            etoh_remaining_ul = [ETOH_USABLE_PER_WELL_UL for _ in etoh_wells]
            etoh_well_idx = 0
        etoh_remaining_ul[etoh_well_idx] -= needed_total_ul
        return etoh_wells[etoh_well_idx]

    def _slice_wells(lw: protocol_api.Labware, start_col: int, col_span: int = 4) -> list[protocol_api.Well]:
        return [w for col in lw.columns()[start_col : start_col + col_span] for w in col][: p.sample_count]

    crude_wells_individual = _slice_wells(plate, 0, 4)
    sample_tubes = _slice_wells(tube_rack, 0, 5) if (p.start_from_b1_tubes and tube_rack is not None) else []

    if use_1ch:
        crude_targets = crude_wells_individual
        inter_targets = _slice_wells(plate, 4, 4)
        clean_targets = _slice_wells(plate, 8, 4)
        output_targets = _slice_wells(elution_plate, 0, 4)
        target_summary = f"{crude_targets[0].well_name}-{crude_targets[-1].well_name}"
    else:
        crude_targets = [plate.rows()[0][i] for i in range(0, num_cols)]
        inter_targets = [plate.rows()[0][i] for i in range(4, 4 + num_cols)]
        clean_targets = [plate.rows()[0][i] for i in range(8, 8 + num_cols)]
        output_targets = [elution_plate.rows()[0][i] for i in range(0, num_cols)]
        target_summary = f"Cols 1-{num_cols}"

    def _col_group(idx: int) -> int:
        col_idx = (idx // 8) if use_1ch else idx
        return col_idx // 2

    safe_x = _signed_x(BEAD_SAFE_OFFSET_MM)
    low_x = _signed_x(LOW_VOLUME_OFFSET_MM)
    we_x = _signed_x(WE_WALL_OFFSET_MM)

    def mix_well(
        well: protocol_api.Well,
        cycles: int,
        vol: float,
        asp_rate: float,
        disp_rate: float,
        z_mm: float = 1.5,
        active_pip: protocol_api.InstrumentContext | None = None,
    ) -> None:
        target_pip = active_pip or pip
        prev = (target_pip.flow_rate.aspirate, target_pip.flow_rate.dispense)
        target_pip.flow_rate.aspirate = asp_rate
        target_pip.flow_rate.dispense = disp_rate
        try:
            for _ in range(cycles):
                target_pip.aspirate(vol, well.bottom(z_mm))
                target_pip.dispense(vol, well.bottom(max(0.8, z_mm - 0.5)))
            target_pip.blow_out(well.top(-3))
        finally:
            target_pip.flow_rate.aspirate, target_pip.flow_rate.dispense = prev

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

    # ======================== PRE-RUN CHECKLIST PAUSE ========================
    pellet_loc_msg = (
        f"B1 1.7mL tubes ({sample_tubes[0].well_name}-{sample_tubes[-1].well_name}, LIDS OPEN) -> C2 starts EMPTY"
        if p.start_from_b1_tubes
        else f"C2 Deep-Well Plate ({target_summary}) contains pellets"
    )
    small_reagent_msg = (
        "B1 1.7mL tubes (LIDS OPEN): A6 NanoBeads (400 uL), B6 DW/EA (300 uL)"
        if use_b1_small_tubes
        else "B2 A6 NanoBeads, B2 A12 DW/EA"
    )
    protocol.pause(
        f"[MagListo v27 AGGRESSIVE ECO | {'1ch' if use_1ch else '8ch'} | {p.batch_mode} | {p.sample_count} samples ({target_summary}) | D1 HS={'ON' if p.use_heater_shaker else 'OFF'}] "
        f"VERIFY BEFORE START: "
        f"(1) Tip-rack lids REMOVED on A1 (200uL) & {'/'.join(str(s) for s in loaded_1000_slots)} (1000uL)"
        f"{' (keep C4 empty)' if staging_racks else ''}; "
        f"(2) Pellets: {pellet_loc_msg}; "
        f"(3) B2 12-well reservoir filled: A1 PM1, A2 P2, A3 PC, A4(-A5) PB, A7(-A9) 80% EtOH, A10(-A11) WE; "
        f"Small reagents: {small_reagent_msg}; "
        f"(4) C1 96-well MagBlock (empty), D1 Heater-Shaker (+ 96 Deep-Well Adapter, empty), B3 empty Waste, D2 clean Elution Plate, D3 Trash."
    )

    # ======================== STEP 1: PM1 RESUSPENSION (B1 1.7 mL TUBES -> C2 PLATE) ========================
    if p.start_from_b1_tubes:
        protocol.comment("Step 1 [Aggressive Eco]: Add PM1 (200 uL) into B1 1.7 mL tubes, resuspend pellets (8x mix), transfer to C2 plate")
        for tube, dst_well in zip(sample_tubes, crude_wells_individual):
            pick_1000_tip_1ch()
            mix_well(pm1, 3, 300, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.0, active_pip=p1000_1ch)
            p1000_1ch.aspirate(PM1_UL, pm1.bottom(RES_ASPIRATE_MM))
            p1000_1ch.dispense(PM1_UL, tube.bottom(2.0))
            mix_well(tube, 8, 160, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.2, active_pip=p1000_1ch)
            # Transfer resuspended cells from B1 1.7 mL tube into C2 96 deep-well plate using same tip
            p1000_1ch.aspirate(PM1_UL, tube.bottom(TUBE_ASPIRATE_MM))
            p1000_1ch.dispense(PM1_UL, dst_well.bottom(2.0))
            p1000_1ch.blow_out(dst_well.top(-3))
            drop_tip(p1000_1ch)
    else:
        protocol.comment("Step 1 [Aggressive Eco]: Dispense PM1 (200 uL) directly into C2 plate and resuspend pellets")
        pm1_mix_vol = 300 if use_1ch else 400
        pm1_mix_z = 1.0 if use_1ch else 2.0
        for target in crude_targets:
            pick_1000_tip()
            mix_well(pm1, 3, pm1_mix_vol, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=pm1_mix_z)
            pip.aspirate(PM1_UL, pm1.bottom(RES_ASPIRATE_MM))
            pip.dispense(PM1_UL, target.bottom(2.0))
            mix_well(target, 6, 160, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
            drop_tip()

    # ======================== STEP 2: P2 LYSIS ========================
    if p.use_heater_shaker and hs is not None:
        protocol.comment(f"Step 2: Dispense P2 (200 uL) above liquid (1 shared tip) and shake on D1 HS ({p.lysis_shake_rpm} rpm x {LYSIS_SHAKE_SEC}s)")
        pick_1000_tip()
        for target in crude_targets:
            pip.aspirate(P2_UL, p2.bottom(RES_ASPIRATE_MM))
            pip.dispense(P2_UL, target.top(-3))
            pip.blow_out(target.top(-3))
        drop_tip()
        shake_plate("C2", p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "P2 gentle lysis shaking on D1 Heater-Shaker")
    else:
        protocol.comment("Step 2: Add P2 (200 uL) and gently pipette-mix (Heater-Shaker disabled)")
        for target in crude_targets:
            pick_1000_tip()
            pip.aspirate(P2_UL, p2.bottom(RES_ASPIRATE_MM))
            pip.dispense(P2_UL, target.top(-3))
            mix_well(target, 5, 250, GENTLE_LYSIS_ASPIRATE_RATE, GENTLE_LYSIS_DISPENSE_RATE, z_mm=2.0)
            drop_tip()
        protocol.delay(seconds=45, msg="Gentle alkaline lysis incubation")

    # ======================== STEP 3: PC NEUTRALIZATION ========================
    if p.use_heater_shaker and hs is not None:
        protocol.comment("Step 3: Dispense PC (200 uL) above liquid (1 shared tip), shake on D1 HS, and move to C1 MagBlock")
        pick_1000_tip()
        for target in crude_targets:
            pip.aspirate(PC_UL, pc.bottom(RES_ASPIRATE_MM))
            pip.dispense(PC_UL, target.top(-3))
            pip.blow_out(target.top(-3))
        drop_tip()
        shake_plate(mag, p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "PC gentle neutralization shaking on D1 Heater-Shaker")
    else:
        protocol.comment("Step 3: Add PC (200 uL) and gently pipette-mix, then move to C1 MagBlock")
        for target in crude_targets:
            pick_1000_tip()
            pip.aspirate(PC_UL, pc.bottom(RES_ASPIRATE_MM))
            pip.dispense(PC_UL, target.top(-3))
            mix_well(target, 5, 350, GENTLE_LYSIS_ASPIRATE_RATE, GENTLE_LYSIS_DISPENSE_RATE, z_mm=2.0)
            drop_tip()
        protocol.move_labware(plate, mag, use_gripper=True)

    # ======================== STEP 4: DUAL MAGNETIC CLARIFICATION (PARKED 4a -> 4b) ========================
    protocol.comment("Step 4 [Aggressive Eco]: Dual clarification on C1 (same sample's 4a tip parked & reused for 4b)")
    protocol.delay(minutes=DEBRIS_MAG_1_MIN, msg="First debris magnetic clearing on C1")
    clarify_tips: list[protocol_api.Well] = []
    for src, dst in zip(crude_targets, inter_targets):
        tw = pick_1000_tip()
        pip.aspirate(FIRST_CLEAR_UL, src.bottom(CLEAR_ASPIRATE_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
        pip.dispense(FIRST_CLEAR_UL, dst.top(-3))
        pip.blow_out(dst.top(-3))
        park_tip(tw)
        clarify_tips.append(tw)

    protocol.delay(minutes=DEBRIS_MAG_2_MIN, msg="Second debris magnetic clearing on C1")
    for src, dst, tw in zip(inter_targets, clean_targets, clarify_tips):
        pip.pick_up_tip(tw)
        pip.aspirate(SECOND_CLEAR_UL, src.bottom(CLEAR_ASPIRATE_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
        pip.dispense(SECOND_CLEAR_UL, dst.top(-3))
        pip.blow_out(dst.top(-3))
        drop_tip()

    protocol.move_labware(plate, "C2", use_gripper=True)

    # ======================== STEP 5: PB + NANOBEADS BINDING (D1 HS MIX + PARKED WASTE TIPS) ========================
    protocol.comment("Step 5 [Aggressive Eco]: Add PB & NanoBeads above liquid, mix on D1 HS, park dedicated waste tips")
    pick_1000_tip()
    for idx, target in enumerate(clean_targets):
        pb_src = pb_wells[_col_group(idx)]
        pip.aspirate(PB_UL, pb_src.bottom(RES_ASPIRATE_MM))
        pip.dispense(PB_UL, target.top(-3))
        pip.blow_out(target.top(-3))
    drop_tip()

    pick_200_tip()
    mix_well(bead_well, 8, 150, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=bead_mix_z_mm)
    for target in clean_targets:
        pip.aspirate(NANO_BEAD_UL, bead_well.bottom(small_asp_mm))
        pip.dispense(NANO_BEAD_UL, target.top(-3))
        pip.blow_out(target.top(-3))
    drop_tip()

    if p.use_heater_shaker and hs is not None:
        shake_plate(mag, BIND_SHAKE_RPM, BIND_SHAKE_SEC, "DNA + NanoBeads binding shake on D1 Heater-Shaker")
    else:
        for target in clean_targets:
            pick_1000_tip()
            mix_well(target, 10, 750, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
            drop_tip()
        protocol.move_labware(plate, mag, use_gripper=True)

    protocol.delay(minutes=BIND_MAG_MIN, msg="DNA binding bead collection on C1")

    waste_tips: list[protocol_api.Well] = []
    for target in clean_targets:
        tw = pick_1000_tip()
        waste_target(target, BIND_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
        park_tip(tw)
        waste_tips.append(tw)

    # ======================== STEP 6 & 7: 80% EtOH WASH x2 (1 SHARED PARKED TIP + D1 HS MIX) ========================
    shared_etoh_tip: protocol_api.Well | None = None
    for wash_num in (1, 2):
        protocol.comment(f"Step {5 + wash_num} [Aggressive Eco]: 80% EtOH Wash #{wash_num} (shared tip + D1 HS shake; parked waste tips)")
        protocol.move_labware(plate, "C2", use_gripper=True)

        if p.use_heater_shaker and hs is not None:
            if shared_etoh_tip is None:
                shared_etoh_tip = pick_1000_tip()
            else:
                pip.pick_up_tip(shared_etoh_tip)
            for target in clean_targets:
                etoh_src = next_etoh_well(ETOH_SPLIT_UL * 2)
                for _ in range(2):
                    pip.aspirate(ETOH_SPLIT_UL, etoh_src.bottom(RES_ASPIRATE_MM))
                    pip.air_gap(ETOH_AIR_GAP_UL)
                    pip.dispense(ETOH_SPLIT_UL + ETOH_AIR_GAP_UL, target.top(-3))
                    pip.blow_out(target.top(-3))
            if wash_num == 1:
                park_tip(shared_etoh_tip)
            else:
                drop_tip()
            shake_plate(mag, ETOH_SHAKE_RPM, ETOH_SHAKE_SEC, f"80% EtOH Wash #{wash_num} shaking on D1 Heater-Shaker")
        else:
            for target in clean_targets:
                etoh_src = next_etoh_well(ETOH_SPLIT_UL * 2)
                pick_1000_tip()
                for _ in range(2):
                    pip.aspirate(ETOH_SPLIT_UL, etoh_src.bottom(RES_ASPIRATE_MM))
                    pip.air_gap(ETOH_AIR_GAP_UL)
                    pip.dispense(ETOH_SPLIT_UL + ETOH_AIR_GAP_UL, target.top(-3))
                    pip.blow_out(target.top(-3))
                mix_well(target, 8, 700, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
                drop_tip()
            protocol.move_labware(plate, mag, use_gripper=True)

        # Start non-blocking 60C preheat AFTER EtOH Wash #2 leaves D1 Heater-Shaker (never heat EtOH!)
        if wash_num == 2 and p.use_heater_shaker and hs is not None:
            protocol.comment("Preheating D1 Heater-Shaker to 60C in background during EtOH #2 settle, WE wash & air-dry")
            hs.set_target_temperature(60)

        protocol.delay(minutes=ETOH_MAG_MIN, msg=f"80% EtOH wash #{wash_num} bead settling")

        for target, tw in zip(clean_targets, waste_tips):
            pip.pick_up_tip(tw)
            waste_target(target, ETOH_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
            if wash_num == 2 and p.skip_we_wash:
                protocol.delay(seconds=30, msg="EtOH wall drainage before secondary residual removal")
                waste_target(target, WE_RESIDUAL_UL, LOW_VOL_HEIGHT_MM, low_x, asp_rate=LOW_VOL_ASPIRATE_RATE)
                drop_tip()
            else:
                park_tip(tw)

    # ======================== STEP 8: OPTIONAL WE WASH & FINAL RESIDUAL REMOVAL ========================
    if not p.skip_we_wash:
        protocol.comment("Step 8 [Aggressive Eco]: On-magnet WE wash (1 shared tip) + parked waste tip final discard")
        prev_disp = pip.flow_rate.dispense
        pip.flow_rate.dispense = WE_WALL_DISPENSE_RATE
        try:
            pick_1000_tip()
            for idx, target in enumerate(clean_targets):
                we_src = we_wells[_col_group(idx)]
                pip.aspirate(WE_UL, we_src.bottom(RES_ASPIRATE_MM))
                pip.dispense(WE_UL, target.top(-3).move(Point(x=we_x, y=0, z=0)))
                pip.blow_out(target.top(-3))
            drop_tip()
        finally:
            pip.flow_rate.dispense = prev_disp

        protocol.delay(minutes=WE_MAG_MIN, msg="WE wash contact on C1 Magnetic Block")

        for target, tw in zip(clean_targets, waste_tips):
            pip.pick_up_tip(tw)
            waste_target(target, WE_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
            protocol.delay(seconds=30, msg="Residual liquid drainage before secondary aspiration")
            waste_target(target, WE_RESIDUAL_UL, LOW_VOL_HEIGHT_MM, low_x, asp_rate=LOW_VOL_ASPIRATE_RATE)
            drop_tip()

    if p.air_dry_minutes > 0:
        protocol.delay(minutes=p.air_dry_minutes, msg=f"Air-drying beads on C1 ({p.air_dry_minutes} min)")

    # ======================== STEP 9: 60C ELUTION (1 SHARED 200 uL TIP + D1 60C HS MIX) ========================
    protocol.comment(f"Step 9 [Aggressive Eco]: Elution with {elution_add_ul} uL ({p.batch_mode}); 1 shared 200 uL tip + D1 60C HS shake")
    protocol.move_labware(plate, "C2", use_gripper=True)

    if p.use_heater_shaker and hs is not None and hs_adapter is not None:
        pick_200_tip()
        for target in clean_targets:
            pip.aspirate(elution_add_ul, elution_buf.bottom(small_asp_mm))
            pip.dispense(elution_add_ul, target.bottom(ELUTION_NONCONTACT_MM))
            pip.blow_out(target.bottom(ELUTION_NONCONTACT_MM))
        drop_tip()

        hs.open_labware_latch()
        protocol.move_labware(plate, hs_adapter, use_gripper=True)
        hs.close_labware_latch()
        hs.wait_for_temperature()
        hs.set_and_wait_for_shake_speed(ELUTION_SHAKE_RPM)
        protocol.delay(minutes=ELUTION_60C_MIN, msg="60C heated elution shaking on D1 Heater-Shaker (90s)")
        hs.deactivate_shaker()
        hs.deactivate_heater()
        hs.open_labware_latch()
        protocol.move_labware(plate, mag, use_gripper=True)
    else:
        for target in clean_targets:
            pick_200_tip()
            pip.aspirate(elution_add_ul, elution_buf.bottom(small_asp_mm))
            pip.dispense(elution_add_ul, target.bottom(1.0))
            mix_vol = max(10, int(elution_add_ul * 0.7))
            mix_well(target, 10, mix_vol, LOW_VOL_ASPIRATE_RATE * 2, LOW_VOL_DISPENSE_RATE * 2, z_mm=0.8)
            drop_tip()
        protocol.delay(minutes=2.0, msg="Room-temperature elution incubation (Heater-Shaker disabled)")
        protocol.move_labware(plate, mag, use_gripper=True)

    protocol.delay(minutes=ELUTION_MAG_MIN, msg="Final magnetic separation before eluate recovery")

    # ======================== STEP 10: ULTRA-LOW-SPEED ELUATE RECOVERY (FRESH 200 uL TIPS) ========================
    protocol.comment(f"Step 10: Recovering {elution_recovery_ul} uL clean plasmid DNA into D2 96-well plate")
    prev_rates = (pip.flow_rate.aspirate, pip.flow_rate.dispense)
    pip.flow_rate.aspirate = LOW_VOL_ASPIRATE_RATE
    pip.flow_rate.dispense = LOW_VOL_DISPENSE_RATE
    try:
        for src, dst in zip(clean_targets, output_targets):
            pick_200_tip()
            pip.aspirate(elution_recovery_ul, src.bottom(LOW_VOL_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
            pip.dispense(elution_recovery_ul, dst.bottom(1.0))
            pip.blow_out(dst.top(-2))
            drop_tip()
    finally:
        pip.flow_rate.aspirate, pip.flow_rate.dispense = prev_rates

    protocol.comment(
        f"DONE [MagListo v27 AGGRESSIVE ECO {'1ch' if use_1ch else '8ch'} | D1-HS={'ON' if p.use_heater_shaker else 'OFF'} | B1-Tubes={'ON' if p.start_from_b1_tubes else 'OFF'} | {p.batch_mode} | {p.sample_count} samples ({target_summary})]: "
        f"Eluates in D2 ({target_summary}, target {elution_recovery_ul} uL). "
        f"Tips used: {used_tips_1000}x 1000uL + {used_tips_200}x 200uL."
    )
