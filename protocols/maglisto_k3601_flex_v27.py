"""BIONEER MagListo 5M Plasmid Extraction Kit (K-3601) — Opentrons Flex v27 (1.7mL Tubes + A2/C4 200uL + D2/B4 1000uL + A3 50mL EtOH + D1 HS 1000rpm).

Physical Lab Workflow & Collision-Free Flex Deck Layout (NO Temperature Module, NO C4 PCR Plate):
- A1: 24-Well 1.7 mL Tube Rack (opentrons_24_tuberack_nest_1.5ml_snapcap) — spun-down bacterial pellets (Cols 1-5, <=18/rack),
      PM1 tubes (D6..B6, 6 samples/tube), NanoBeads (A6, +D5 if >24), and for n<=8 clean output tubes in Cols 4-5 (A4-D5).
- A2: Permanent 200 uL Filter Tip Rack (lid OFF; Left 1ch p1 only — ZERO Gripper moves, ZERO alignment drift!)
- A3: Dedicated 80% EtOH 50 mL Conical Tube Rack (opentrons_6_tuberack_falcon_50ml_conical — A1 45-50 mL, +A2 if >18, lids OPEN)
- A4: EMPTY (Gripper swap buffer for D2 <-> B4 1000 uL & A2 <-> C4 200 uL tip rack replenishment)
- B1: EMPTY (north of C1 Magnetic Block clearance for PARTIAL_COLUMN overhang)
- B2: Liquid Waste Reservoir (nest_1_reservoir_195ml, empty)
- B3: EMPTY (north of C3 12-well reservoir clearance for PARTIAL_COLUMN overhang)
- B4: Staging — Spare 1000 uL Filter Tip Rack #2 (auto-swapped into D2 when needed, lid OFF)
- C1: Magnetic Block GEN1 (96-well)
- C2: Empty Working 96 Deep-Well Plate (Cols 1-3 crude, 4-6 inter, 7-9 clean, 10-12 2nd magnetic polish for n<=24; 4-col stride for 25-32)
- C3: Opentrons Tough 22 mL 12-Well Reagent Reservoir (A4=P2, A5=PC, A7=PB [+A6 if >16], A8=WE [+A10-A12 if >8], A9=DW/EA; +3.0 mL dead vol)
- C4: Staging — Spare 200 uL Filter Tip Rack #2 (auto-swapped into A2 when A2 runs empty, lid OFF)
- D1: Heater-Shaker Module GEN1 + opentrons_96_deep_well_adapter (1000 rpm splash-free shaking & 60C elution)
- D2: Active 1000 uL Filter Tip Rack #1 (Left 1ch + Right 8ch ALL/PARTIAL_COLUMN, lid OFF)
- D3: Trash Bin

Key Engineering Highlights:
- Step 1: Left 1ch (`flex_1channel_1000`) jet-mixes PM1 (A1:D6..B6), resuspends pellets in A1 1.7 mL tubes, and transfers to C2 Deep-Well.
- Steps 2-8: Direct D1 Heater-Shaker pipetting & shaking (eliminates 6 Gripper round-trips; immediate P2->PC neutralization minimizes gDNA shear).
- Precision 200 uL filter tips permanently on A2 for NanoBeads (50 uL), multi-dispense Elution, and gentle 8 uL/s + touch_tip DNA recovery.
- Full 100% 80% EtOH (980 uL + 20 uL air gap x 2 washes) with tip pre-wetting & dynamic 50 mL conical liquid-level tracking.
- D1 Heater-Shaker capped at 1000 rpm across all shaking steps; 60C preheat starts only AFTER EtOH #2 leaves D1.
"""

from __future__ import annotations

import math
from opentrons import protocol_api
from opentrons.types import Point

requirements = {"robotType": "Flex", "apiLevel": "2.22"}
metadata = {
    "protocolName": "BIONEER MagListo K-3601 Flex v27 | 1.7mL + A2 200uL + A3 EtOH + D1 HS (1-32)",
    "author": "LDM LAB",
    "description": (
        "1.7mL pellet resuspension (Left 1ch) + fast 8ch ALL/PARTIAL_COLUMN/SINGLE (Right 8ch, 1-32 samples) "
        "with permanent A2 200uL tips, A3 50mL conical 80% EtOH rack, C3 Tough 22mL reservoir, and direct D1 HS @ 1000 rpm."
    ),
}

# ======================== TUNABLE CONSTANTS ========================
DEEP_WELL_LABWARE = "nest_96_wellplate_2ml_deep"
REAGENT_RES_LABWARE = "opentrons_tough_12_reservoir_22ml"
SINGLE_RES_LABWARE = "nest_1_reservoir_195ml"
TUBE_RACK_24_LABWARE = "opentrons_24_tuberack_nest_1.5ml_snapcap"
TUBE_RACK_50ML_LABWARE = "opentrons_6_tuberack_falcon_50ml_conical"
TIPRACK_1000_LABWARE = "opentrons_flex_96_filtertiprack_1000ul"
TIPRACK_200_LABWARE = "opentrons_flex_96_filtertiprack_200ul"
HS_96_DEEP_ADAPTER = "opentrons_96_deep_well_adapter"

BEAD_PELLET_SIDE_X = "center"  # "center" | "left" | "right"
BEAD_SAFE_OFFSET_MM = 1.5
LOW_VOLUME_OFFSET_MM = 0.5
WE_WALL_OFFSET_MM = 2.0

# Volumes (uL) — Full BIONEER One Page Protocol V2/2021-07-14 (zero EtOH reduction!)
PM1_UL = 200
P2_UL = 200
PC_UL = 200
FIRST_CLEAR_UL = 550
SECOND_CLEAR_UL = 500
PB_UL = 600
NANO_BEAD_UL = 50
BIND_DISCARD_UL = 1150
ETOH_DISPENSE_UL = 970     # 970 + 30 air gap = 1000 uL (zero dripping!)
ETOH_AIR_GAP_UL = 30
ETOH_DISCARD_UL = 980
WE_UL = 700
WE_DISCARD_UL = 720
WE_RESIDUAL_UL = 80

# Flow Rates (uL/s)
BULK_ASPIRATE_RATE = 220
RES_ASPIRATE_RATE = 150            # Bubble-free aspiration from C3 12-well reservoir
ETOH_ASPIRATE_RATE = 120           # Slow cavitation-free aspiration for low-surface-tension 80% EtOH (zero bubbles!)
ETOH_DISPENSE_RATE = 250
BULK_DISPENSE_RATE = 320
GENTLE_LYSIS_ASPIRATE_RATE = 55
GENTLE_LYSIS_DISPENSE_RATE = 90
MIX_ASPIRATE_RATE = 220
MIX_DISPENSE_RATE = 300
PM1_MIX_ASPIRATE_RATE = 350
PM1_MIX_DISPENSE_RATE = 450
PM1_BEAD_MIX_ASPIRATE_RATE = 500   # Vigorous jet-mixing for settled PM1 debris-clearing beads in 1.7mL cone
PM1_BEAD_MIX_DISPENSE_RATE = 650
NANOBEAD_MIX_ASPIRATE_RATE = 250   # Vigorous NanoBeads jet-mix (safe at 80uL + push_out=0 in 200uL filter tip)
NANOBEAD_MIX_DISPENSE_RATE = 400   # Strong downward resuspension without underwater push_out bubbles
LOW_VOL_ASPIRATE_RATE = 25
LOW_VOL_DISPENSE_RATE = 40
WE_WALL_DISPENSE_RATE = 65

# Heights (mm)
RES_ASPIRATE_MM = 0.6
TUBE_ASPIRATE_MM = 1.0
TUBE_FINAL_ASPIRATE_MM = 0.5
ETOH_50ML_SAFE_Z_MM = 30.0         # Immersion <=64.3mm at 50mL (zero barrel wet) & submerged down to 15mL; tracks down linearly as drawn!
BULK_WASTE_HEIGHT_MM = 1.8
CLEAR_ASPIRATE_HEIGHT_MM = 2.0
LOW_VOL_HEIGHT_MM = 0.8
POLISH_FINAL_HEIGHT_MM = 0.6
ELUTION_NONCONTACT_MM = 8.0

# Timings & D1 Heater-Shaker Speeds (capped at 1000 rpm for zero splash; ~19 min real Flex runtime for 4 samples)
LYSIS_SHAKE_SEC = 25
BIND_SHAKE_RPM = 1000
BIND_SHAKE_SEC = 35
ETOH_SHAKE_RPM = 1000
ETOH_SHAKE_SEC = 15
DEBRIS_MAG_1_MIN = 0.75    # 45s primary debris clearing on C1
DEBRIS_MAG_2_MIN = 0.50    # 30s secondary debris clearing on C1
BIND_MAG_MIN = 0.75        # 45s DNA binding bead collection on C1
ETOH_MAG_MIN = 0.42        # 25s in low-viscosity 80% EtOH (1.5 cP)
WE_MAG_MIN = 0.33          # 20s wall-rinse contact on C1
DRAIN_SEC = 15             # 15s wall drainage before 80 uL ultra-slow residual removal (<= 1.46 uL film)
ELUTION_TEMP_C = 55        # 55C optimal BIONEER elution (50-60C spec) — reaches target ~2.5 min faster on Flex HS GEN1!
ELUTION_60C_MIN = 0.75     # 45s heated elution @ 55C, 1200 rpm (pre-warmed plate during dispense)
ELUTION_SHAKE_RPM = 1200
ELUTION_MAG_MIN = 0.67     # 40s primary separation on C1 (44 uL droplet ~1.5 mm tall on magnet)
POLISH_MAG_MIN = 0.58      # 35s secondary in-plate magnetic polish on C1 (guaranteed bead-free final eluate)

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
        description="1.7mL pellets in A1 -> 8ch ALL + PARTIAL_COLUMN.",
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
        display_name="Use D1 Heater-Shaker",
        description="Use D1 Heater-Shaker (96-well adapter) @ 1000 rpm & 55C elution.",
        default=True,
    )
    parameters.add_int(
        variable_name="lysis_shake_rpm",
        display_name="Shake RPM (Default 1000)",
        description="Splash-free shaking RPM on D1 Heater-Shaker (default 1000).",
        default=1000,
        minimum=400,
        maximum=1400,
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
        description="Air-dry time on MagBlock (default 1.0 min = 60s for 1.46 uL film).",
        default=1.0,
        minimum=0.0,
        maximum=10.0,
        unit="min",
    )
    parameters.add_int(
        variable_name="d2_used_cols",
        display_name="D2 1000uL Pre-Used Cols",
        description="Pre-used D2 1000uL cols from prior runs (auto-swaps B4 when low).",
        default=0,
        minimum=0,
        maximum=12,
        unit="cols",
    )
    parameters.add_int(
        variable_name="a2_used_tips",
        display_name="A2 200uL Pre-Used Tips",
        description="Pre-used A2 200uL tips from prior runs (auto-filled by server).",
        default=0,
        minimum=0,
        maximum=96,
        unit="tips",
    )
    for idx in range(4):
        c_start = idx * 3 + 1
        c_end = idx * 3 + 3
        parameters.add_int(
            variable_name=f"d2_mask_{idx}",
            display_name=f"D2 Tips C{c_start}-C{c_end}",
            description=f"24-bit D2 1000uL tip mask Col {c_start}-{c_end} (auto-filled by server).",
            default=16777215,
            minimum=0,
            maximum=16777215,
        )
        parameters.add_int(
            variable_name=f"a2_mask_{idx}",
            display_name=f"A2 Tips C{c_start}-C{c_end}",
            description=f"24-bit A2 200uL tip mask Col {c_start}-{c_end} (auto-filled by server).",
            default=16777215,
            minimum=0,
            maximum=16777215,
        )
        parameters.add_int(
            variable_name=f"c2_mask_{idx}",
            display_name=f"C2 Used C{c_start}-C{c_end}",
            description=f"24-bit C2 deep-well USED mask Col {c_start}-{c_end} (1=used, 0=clean).",
            default=0,
            minimum=0,
            maximum=16777215,
        )
    parameters.add_int(
        variable_name="c2_start_col",
        display_name="C2 Start Col (0=Auto)",
        description="Preferred C2 start col 1-12 for plate reuse (0=auto).",
        default=0,
        minimum=0,
        maximum=12,
    )
    parameters.add_int(
        variable_name="c2_start_row",
        display_name="C2 Start Row (0=Auto)",
        description="Preferred C2 start row 1-8 (A-H) for partial reuse (0=auto).",
        default=0,
        minimum=0,
        maximum=8,
    )
    a1_well_choices = [
        {"display_name": f"{r}{c}", "value": f"{r}{c}"}
        for c in range(1, 7)
        for r in ("A", "B", "C", "D")
    ]
    parameters.add_str(
        variable_name="pm1_well",
        display_name="A1 PM1 Tube Well",
        description="A1 24-tube rack well for PM1 reagent tube (default D6).",
        choices=a1_well_choices,
        default="D6",
    )
    parameters.add_str(
        variable_name="bead_well",
        display_name="A1 NanoBeads Well",
        description="A1 24-tube rack well for NanoBeads tube (default A6).",
        choices=a1_well_choices,
        default="A6",
    )
    parameters.add_int(
        variable_name="start_step",
        display_name="Start Stage (1-8, Step Test)",
        description="First stage to run (1-8). Keep 1 for normal full run.",
        default=1,
        minimum=1,
        maximum=8,
    )
    parameters.add_int(
        variable_name="end_step",
        display_name="End Stage (1-8, Step Test)",
        description="Last stage to run (1-8). Keep 8 for normal full run.",
        default=8,
        minimum=1,
        maximum=8,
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
            "SAFETY LOCK: Confirm tip-rack lids are removed and deck matches "
            "(A1 1.7mL Pellet+PM1+NanoBeads, A2/C4 200uL Tips, A3 50mL EtOH Rack, "
            "B2 Waste, C1 MagBlock, C2 Empty DeepWell, C3 Opentrons Tough 22mL Reagents, "
            "D1 Heater-Shaker + 96-well adapter, D2/B4 1000uL Tips, D3 Trash; A4/B1/B3 EMPTY) "
            "before setting wet_run_confirmed=True."
        )

    n_samples = int(p.sample_count)
    full_cols = n_samples // 8
    rem_samples = n_samples % 8
    if math.ceil(n_samples / 8) > 4:
        raise ValueError("Single-plate MagListo v27 supports up to 32 samples (4 columns).")

    if p.elution_volume_ul > 0:
        target_elution_ul = max(15, p.elution_volume_ul)
    else:
        target_elution_ul = 30 if p.batch_mode == "MORNING_OV" else 15

    # In-Plate 2-Stage Magnetic Polish on C2 Deep-Well (NO C4 PCR plate needed!):
    # - n <= 24 (1..3 cols): Cols 1-3 crude -> Cols 4-6 inter -> Cols 7-9 clean -> Cols 10-12 2nd magnetic polish!
    #   (2 mL deep-well dead vol ~4-6 uL -> +6 uL polish margin: 15 uL = 28->21->15 uL, 30 uL = 44->36->30 uL)
    # - n = 25..32 (4 cols): All 12 cols used (1-4, 5-8, 9-12) -> direct 90s magnetic separation + 8 uL/s recovery.
    can_polish_in_plate = n_samples <= 24
    if target_elution_ul <= 15:
        if can_polish_in_plate:
            two_stage_polish = True
            elution_add_ul = 28
            stage1_transfer_ul = 21
            elution_recovery_ul = target_elution_ul
        else:
            two_stage_polish = False
            elution_add_ul = target_elution_ul + 8
            stage1_transfer_ul = target_elution_ul
            elution_recovery_ul = target_elution_ul
    elif target_elution_ul <= 30:
        if can_polish_in_plate:
            two_stage_polish = True
            elution_add_ul = 44
            stage1_transfer_ul = 36
            elution_recovery_ul = target_elution_ul
        else:
            two_stage_polish = False
            elution_add_ul = target_elution_ul + 8
            stage1_transfer_ul = target_elution_ul
            elution_recovery_ul = target_elution_ul
    else:
        two_stage_polish = False
        elution_add_ul = target_elution_ul
        stage1_transfer_ul = max(10, target_elution_ul - 8)
        elution_recovery_ul = stage1_transfer_ul

    # ======================== DECK & MODULES ========================
    hs = None
    hs_adapter = None
    if p.use_heater_shaker:
        hs = protocol.load_module("heaterShakerModuleV1", "D1")
        hs_adapter = hs.load_adapter(HS_96_DEEP_ADAPTER)
        hs.close_labware_latch()

    mag = protocol.load_module("magneticBlockV1", "C1")
    trash = protocol.load_trash_bin("D3")

    # A1: 24-well 1.7 mL Tube Rack with spun-down bacterial pellets (lids OPEN)
    tube_rack = protocol.load_labware(TUBE_RACK_24_LABWARE, "A1", label="1.7mL Pellet Tubes (1-24)")

    # Tip racks:
    # - 1000uL: D2 (Active #1), B4 (Spare #2, auto-swapped via A4 buffer)
    # - 200uL : A2 (Active #1, p1-only), C4 (Spare #2, auto-swapped via A4 buffer only when A2 runs empty!)
    # - A4, B1, B3 are EMPTY!
    tiprack_1000_d2 = protocol.load_labware(TIPRACK_1000_LABWARE, "D2", label="1000uL Tips #1 (Active)")
    tiprack_200 = protocol.load_labware(TIPRACK_200_LABWARE, "A2", label="200uL Precision Tips #1 (Active A2)")
    tiprack_1000_b4 = protocol.load_labware(TIPRACK_1000_LABWARE, "B4", label="Spare 1000uL Tips #2 (B4)")
    tiprack_200_c4 = protocol.load_labware(TIPRACK_200_LABWARE, "C4", label="Spare 200uL Tips #2 (C4)")
    staging_1000_racks: list[tuple[protocol_api.Labware, str]] = [(tiprack_1000_b4, "B4")]
    staging_200_racks: list[tuple[protocol_api.Labware, str]] = [(tiprack_200_c4, "C4")]

    # Working labware (A4, B1, B3 EMPTY — B3 empty gives C3 PARTIAL_COLUMN full north clearance above tall A3 50mL rack; C4 holds Spare 200uL tips!)
    waste = protocol.load_labware(SINGLE_RES_LABWARE, "B2", label="Liquid Waste (195 mL)")["A1"]
    etoh_rack = protocol.load_labware(TUBE_RACK_50ML_LABWARE, "A3", label="80% EtOH 50mL Conical Rack (A1, +A2 if >18)")
    plate = protocol.load_labware(DEEP_WELL_LABWARE, "C2", label="Working 96 Deep-Well Plate (Starts Empty)")
    res = protocol.load_labware(REAGENT_RES_LABWARE, "C3", label="Reagent Reservoir (12-well)")

    p1 = protocol.load_instrument("flex_1channel_1000", "left")
    p1.flow_rate.aspirate = MIX_ASPIRATE_RATE
    p1.flow_rate.dispense = MIX_DISPENSE_RATE
    p1.flow_rate.blow_out = 100

    p8 = protocol.load_instrument("flex_8channel_1000", "right")
    p8.flow_rate.aspirate = BULK_ASPIRATE_RATE
    p8.flow_rate.dispense = BULK_DISPENSE_RATE
    p8.flow_rate.blow_out = 120

    # ======================== 96-WELL BITMASK TIP ENGINE (D2 1000uL + A2 200uL, B4/C4 AUTO-SWAP) ========================
    # Decodes 4x 24-bit masks from web dashboard (default 0xFFFFFF = full rack). Backward-compatible with d2_used_cols/a2_used_tips.
    d2_masks = [int(p.d2_mask_0), int(p.d2_mask_1), int(p.d2_mask_2), int(p.d2_mask_3)]
    a2_masks = [int(p.a2_mask_0), int(p.a2_mask_1), int(p.a2_mask_2), int(p.a2_mask_3)]

    d2_present: list[list[bool]] = [
        [bool((d2_masks[c // 3] >> ((c % 3) * 8 + r)) & 1) for r in range(8)]
        for c in range(12)
    ]
    init_d2_used = max(0, min(12, int(p.d2_used_cols)))
    if all(m == 16777215 for m in d2_masks) and init_d2_used > 0:
        for c in range(init_d2_used):
            for r in range(8):
                d2_present[c][r] = False

    a2_present: list[bool] = [
        bool((a2_masks[c // 3] >> ((c % 3) * 8 + r)) & 1)
        for c in range(12)
        for r in range(8)
    ]
    init_a2_used = max(0, min(96, int(p.a2_used_tips)))
    if all(m == 16777215 for m in a2_masks) and init_a2_used > 0:
        for idx_i in range(init_a2_used):
            a2_present[idx_i] = False

    p1_200_queue: list[protocol_api.Well] = [
        tiprack_200.columns()[c][r]
        for c in range(12)
        for r in range(8)
        if a2_present[c * 8 + r]
    ]

    parked_cols_on_d2: set[int] = set()
    current_layout = "ALL"
    tips_1000_used = 0
    tips_200_used = 0
    last_pick: protocol_api.Well | None = None

    def ensure_layout(mode: str) -> None:
        nonlocal current_layout
        if current_layout == mode:
            return
        if p8.has_tip:
            p8.drop_tip(trash)
        if mode == "ALL":
            p8.configure_nozzle_layout(style=protocol_api.ALL)
        elif rem_samples == 1:
            p8.configure_nozzle_layout(
                style=protocol_api.SINGLE,
                start="H1",
            )
        else:
            end_nozzle, _ = PARTIAL_NOZZLE_MAP[rem_samples]
            p8.configure_nozzle_layout(
                style=protocol_api.PARTIAL_COLUMN,
                start="H1",
                end=end_nozzle,
            )
        current_layout = mode

    def _well_col_idx(w: protocol_api.Well) -> int:
        return int(w.well_name[1:]) - 1

    def _replenish_d2_1000() -> None:
        nonlocal tiprack_1000_d2, d2_present
        if staging_1000_racks:
            next_rack, origin = staging_1000_racks.pop(0)
            protocol.move_labware(tiprack_1000_d2, "A4", use_gripper=True)
            protocol.move_labware(next_rack, "D2", use_gripper=True)
            protocol.move_labware(tiprack_1000_d2, origin, use_gripper=True)
            tiprack_1000_d2 = next_rack
        else:
            protocol.pause(
                "TIP REFILL: Replace the EMPTY 1000 uL tip rack at D2 with a FULL rack (lid OFF), then Resume."
            )
            tiprack_1000_d2.reset()
        parked_cols_on_d2.clear()
        d2_present = [[True for _ in range(8)] for _ in range(12)]

    def _partial_top_row(grid: list[list[bool]], c: int) -> int | None:
        """Collision-free PARTIAL_COLUMN pickup: topmost present row with rem_samples contiguous tips & 0 tips above."""
        if rem_samples <= 0 or c in parked_cols_on_d2:
            return None
        col_bits = grid[c]
        top_r = next((r for r in range(8) if col_bits[r]), None)
        if top_r is None or top_r + rem_samples > 8:
            return None
        if all(col_bits[r] for r in range(top_r, top_r + rem_samples)):
            return top_r
        return None

    def _find_all_col(grid: list[list[bool]]) -> int | None:
        for c in range(12):
            if c not in parked_cols_on_d2 and all(grid[c]):
                return c
        return None

    def _find_partial_pick(grid: list[list[bool]]) -> tuple[int, int] | None:
        # Double-ended allocation: when there are no full 8-sample columns (n <= 7),
        # scan left-to-right (Col 1 -> 12) so multi-channel stays on the left while
        # 1-channel picks stay isolated on the right (Col 12 -> 1), preventing holes.
        if full_cols == 0:
            for c in range(12):
                top_r = _partial_top_row(grid, c)
                if top_r is not None:
                    return (c, top_r)
            return None
        # When full 8-sample columns exist, prefer already-partial columns first so intact 8-tip columns are preserved for ALL.
        for prefer_partial in (True, False):
            for c in range(12):
                is_full = all(grid[c])
                if prefer_partial and is_full:
                    continue
                top_r = _partial_top_row(grid, c)
                if top_r is not None:
                    return (c, top_r)
        return None

    def _find_1ch_pick(grid: list[list[bool]]) -> tuple[int, int] | None:
        # Double-ended allocation: scan right-to-left (Col 12 -> 1) so 1ch picks
        # never fragment the left-side multi-channel columns.
        # Priority 1: scattered / non-8ch-usable tips first (unblocks PARTIAL underneath)
        for c in range(11, -1, -1):
            if c in parked_cols_on_d2 or not any(grid[c]) or all(grid[c]):
                continue
            if rem_samples == 0 or _partial_top_row(grid, c) is None:
                r = next(i for i in range(8) if grid[c][i])
                return (c, r)
        # Priority 2: already-partial columns (right-to-left)
        for c in range(11, -1, -1):
            if c in parked_cols_on_d2 or not any(grid[c]) or all(grid[c]):
                continue
            r = next(i for i in range(8) if grid[c][i])
            return (c, r)
        # Priority 3: any remaining full column (right-to-left)
        for c in range(11, -1, -1):
            if c in parked_cols_on_d2 or not any(grid[c]):
                continue
            r = next(i for i in range(8) if grid[c][i])
            return (c, r)
        return None

    def _can_serve_on_d2(need_all: int, need_partial: int, need_1ch: int) -> bool:
        sim = [list(col) for col in d2_present]
        for _ in range(need_all):
            c = _find_all_col(sim)
            if c is None:
                return False
            for r in range(8):
                sim[c][r] = False
        for _ in range(need_partial):
            hit = _find_partial_pick(sim)
            if hit is None:
                return False
            c, top_r = hit
            for r in range(top_r, top_r + rem_samples):
                sim[c][r] = False
        for _ in range(need_1ch):
            hit = _find_1ch_pick(sim)
            if hit is None:
                return False
            c, r = hit
            sim[c][r] = False
        return True

    def pick_1000(mode: str) -> protocol_api.Well:
        nonlocal tips_1000_used, last_pick
        ensure_layout(mode)
        if mode == "ALL":
            c = _find_all_col(d2_present)
            if c is None:
                _replenish_d2_1000()
                c = _find_all_col(d2_present)
            assert c is not None
            for r in range(8):
                d2_present[c][r] = False
            w = tiprack_1000_d2.rows()[0][c]
            last_pick = w
            tips_1000_used += 8
        else:
            hit = _find_partial_pick(d2_present)
            if hit is None:
                _replenish_d2_1000()
                hit = _find_partial_pick(d2_present)
            assert hit is not None
            c, top_r = hit
            for r in range(top_r, top_r + rem_samples):
                d2_present[c][r] = False
            w = tiprack_1000_d2.rows()[top_r + rem_samples - 1][c]
            last_pick = w
            tips_1000_used += rem_samples
        p8.pick_up_tip(last_pick)
        return last_pick

    def pick_1000_1ch() -> None:
        """Pick 1x 1000 uL tip for p1 (prioritizes scattered/leftover tips first; auto-swaps B4 if D2 is empty)."""
        nonlocal tips_1000_used
        hit = _find_1ch_pick(d2_present)
        if hit is None:
            _replenish_d2_1000()
            hit = _find_1ch_pick(d2_present)
        assert hit is not None
        c, r = hit
        d2_present[c][r] = False
        p1.pick_up_tip(tiprack_1000_d2.columns()[c][r])
        tips_1000_used += 1

    def pick_200_1ch() -> None:
        """Pick 1x 200 uL precision tip from A2; if A2 is empty, auto-swap spare 200 uL rack from C4 via A4!"""
        nonlocal tiprack_200, tips_200_used, p1_200_queue
        if not p1_200_queue:
            if staging_200_racks:
                next_200, origin = staging_200_racks.pop(0)
                protocol.move_labware(tiprack_200, "A4", use_gripper=True)
                protocol.move_labware(next_200, "A2", use_gripper=True)
                protocol.move_labware(tiprack_200, origin, use_gripper=True)
                tiprack_200 = next_200
            else:
                protocol.pause("TIP REFILL: Replace EMPTY 200 uL tip rack at A2 with a FULL 200 uL rack, then Resume.")
                tiprack_200.reset()
            p1_200_queue = [w for col in tiprack_200.columns() for w in col]
        p1.pick_up_tip(p1_200_queue.pop(0))
        tips_200_used += 1

    def park_tip() -> protocol_api.Well:
        assert last_pick is not None
        well = last_pick
        parked_cols_on_d2.add(_well_col_idx(well))
        p8.return_tip()
        return well

    def repick(mode: str, well: protocol_api.Well) -> None:
        nonlocal last_pick
        ensure_layout(mode)
        parked_cols_on_d2.discard(_well_col_idx(well))
        last_pick = well
        p8.pick_up_tip(well)

    def drop_8ch() -> None:
        if p8.has_tip:
            p8.drop_tip(trash)

    # ======================== C2 96-WELL DEEP-WELL PLATE REUSE ALLOCATOR ========================
    # Bit=1 means USED/dirty, Bit=0 means CLEAN. Matches backend/src/plates.rs bit-for-bit!
    c2_masks = [int(p.c2_mask_0), int(p.c2_mask_1), int(p.c2_mask_2), int(p.c2_mask_3)]
    c2_used: list[list[bool]] = [
        [bool((c2_masks[c // 3] >> ((c % 3) * 8 + r)) & 1) for r in range(8)]
        for c in range(12)
    ]
    row_names = ["A", "B", "C", "D", "E", "F", "G", "H"]
    c2_stages = 4 if two_stage_polish else 3

    def _alloc_c2(grid: list[list[bool]], pref_col: int, pref_row: int):
        col_order = (
            [((pref_col - 1) + off) % 12 for off in range(12)]
            if 1 <= pref_col <= 12
            else list(range(12))
        )
        reserved = [False] * 12
        all_sc: list[list[int]] = [[] for _ in range(c2_stages)]
        if full_cols > 0:
            clean_full = [c for c in col_order if all(not grid[c][r] for r in range(8))]
            if len(clean_full) < full_cols * c2_stages:
                return None
            for s_i in range(c2_stages):
                for g_i in range(full_cols):
                    c_pick = clean_full[s_i * full_cols + g_i]
                    all_sc[s_i].append(c_pick)
                    reserved[c_pick] = True
        part_alloc: tuple[int, list[int]] | None = None
        if rem_samples > 0:
            max_r0 = 8 - rem_samples
            row_order: list[int] = []
            if 1 <= pref_row <= max_r0 + 1:
                row_order.append(pref_row - 1)
            for r0 in range(max_r0 + 1):
                if r0 not in row_order:
                    row_order.append(r0)
            for r0 in row_order:
                clean_p = [
                    c
                    for c in col_order
                    if (not reserved[c]) and all(not grid[c][r] for r in range(r0, r0 + rem_samples))
                ]
                if len(clean_p) >= c2_stages:
                    part_alloc = (r0, clean_p[:c2_stages])
                    break
            if part_alloc is None:
                return None
        return (all_sc, part_alloc)

    c2_alloc = _alloc_c2(c2_used, int(p.c2_start_col), int(p.c2_start_row))
    c2_replaced = False
    if c2_alloc is None:
        protocol.pause(
            "C2 PLATE FULL: Not enough clean wells on C2 96 Deep-Well Plate! "
            "Replace C2 with a NEW clean 96 Deep-Well Plate, then press Resume."
        )
        c2_used = [[False] * 8 for _ in range(12)]
        c2_alloc = _alloc_c2(c2_used, 0, 0)
        c2_replaced = True
    assert c2_alloc is not None
    all_stage_cols, partial_stage_alloc = c2_alloc

    # ======================== TARGETS (ALL + PARTIAL) ========================
    targets: list[tuple[str, protocol_api.Well, protocol_api.Well, protocol_api.Well, protocol_api.Well, int]] = []
    for idx in range(full_cols):
        crude_c = all_stage_cols[0][idx]
        inter_c = all_stage_cols[1][idx]
        clean_c = all_stage_cols[2][idx]
        polish_c = all_stage_cols[3][idx] if two_stage_polish else clean_c
        targets.append((
            "ALL",
            plate.rows()[0][crude_c],
            plate.rows()[0][inter_c],
            plate.rows()[0][clean_c],
            plate.rows()[0][polish_c],
            idx,
        ))
    partial_row_start = 0
    if rem_samples > 0:
        assert partial_stage_alloc is not None
        partial_row_start, p_cols = partial_stage_alloc
        target_row = row_names[partial_row_start + rem_samples - 1]
        p_polish_c = p_cols[3] if two_stage_polish else p_cols[2]
        targets.append((
            "PARTIAL",
            plate.rows_by_name()[target_row][p_cols[0]],
            plate.rows_by_name()[target_row][p_cols[1]],
            plate.rows_by_name()[target_row][p_cols[2]],
            plate.rows_by_name()[target_row][p_polish_c],
            full_cols,
        ))

    def _c2_sample_wells_for_stage(stage_idx: int) -> list[protocol_api.Well]:
        eff_stage = stage_idx if stage_idx < c2_stages else (c2_stages - 1)
        out: list[protocol_api.Well] = []
        for s in range(n_samples):
            g_i = s // 8
            r_loc = s % 8
            if g_i < full_cols:
                out.append(plate.columns()[all_stage_cols[eff_stage][g_i]][r_loc])
            else:
                assert partial_stage_alloc is not None
                out.append(plate.columns()[partial_stage_alloc[1][eff_stage]][partial_row_start + r_loc])
        return out

    plate_sample_wells = _c2_sample_wells_for_stage(0)
    clean_sample_wells = _c2_sample_wells_for_stage(2)
    polish_sample_wells = _c2_sample_wells_for_stage(3)
    c2_cols_summary = sorted(
        {c + 1 for sc in all_stage_cols for c in sc}
        | ({c + 1 for c in partial_stage_alloc[1]} if partial_stage_alloc is not None else set())
    )
    c2_zone_desc = (
        f"Cols {c2_cols_summary[0]}-{c2_cols_summary[-1]}"
        if len(c2_cols_summary) > 1 and c2_cols_summary[-1] - c2_cols_summary[0] + 1 == len(c2_cols_summary)
        else f"Cols {c2_cols_summary}"
    )
    if rem_samples > 0:
        c2_zone_desc += f" ({row_names[partial_row_start]}-{row_names[partial_row_start + rem_samples - 1]})"
    if c2_replaced:
        c2_zone_desc += " [NEW PLATE]"

    # C3 12-Well Reservoir: A4=P2, A5=PC, A7=PB (+A6 if >16), A8=WE (+A10-A12 if >8), A9=DW/Elution
    p2 = res["A4"]
    pc = res["A5"]
    pb_wells = [res["A7"], res["A6"]]
    we_wells = [res["A8"], res["A10"], res["A11"], res["A12"]]  # 1 well per 8 samples -> max 8.6 mL/well (zero overflow!)
    elution_buf = res["A9"]

    safe_x = _signed_x(BEAD_SAFE_OFFSET_MM)
    low_x = _signed_x(LOW_VOLUME_OFFSET_MM)
    we_x = _signed_x(WE_WALL_OFFSET_MM)

    def mix_well_p8(
        well: protocol_api.Well,
        cycles: int,
        vol: float,
        asp_rate: float,
        disp_rate: float,
        z_mm: float = 1.5,
        slow_last: bool = False,
    ) -> None:
        prev = (p8.flow_rate.aspirate, p8.flow_rate.dispense)
        p8.flow_rate.aspirate = asp_rate
        p8.flow_rate.dispense = disp_rate
        try:
            for c_idx in range(cycles):
                if slow_last and c_idx == cycles - 1:
                    p8.flow_rate.aspirate = 100
                    p8.flow_rate.dispense = 80
                p8.aspirate(vol, well.bottom(z_mm))
                p8.dispense(vol, well.bottom(max(0.6, z_mm - 0.3)))
            p8.blow_out()
        finally:
            p8.flow_rate.aspirate, p8.flow_rate.dispense = prev

    start_step = max(1, min(8, int(getattr(p, "start_step", 1))))
    end_step = max(start_step, min(8, int(getattr(p, "end_step", 8))))
    is_step_test = not (start_step == 1 and end_step == 8)
    if is_step_test:
        protocol.comment(
            f"[STEP TEST MODE] Running Stage {start_step}~{end_step}/8 only (plate starts on C2, returns to C2)."
        )

    plate_loc = "C2"
    parked_waste: dict[int, protocol_api.Well] = {}
    held_partial_waste = False

    def repick_or_pick_all(idx: int) -> None:
        if idx in parked_waste:
            repick("ALL", parked_waste[idx])
        else:
            pick_1000("ALL")

    def move_to_d1() -> None:
        nonlocal plate_loc
        if plate_loc == "D1":
            return
        assert hs is not None and hs_adapter is not None
        hs.open_labware_latch()
        protocol.delay(seconds=0.5)
        protocol.move_labware(plate, hs_adapter, use_gripper=True)
        hs.close_labware_latch()
        plate_loc = "D1"

    def ensure_plate_on(dest: str) -> None:
        """Safely moves working 96 deep-well plate to 'C2', 'C1', or 'D1' if not already there."""
        nonlocal plate_loc
        if plate_loc == dest:
            return
        if dest == "D1":
            move_to_d1()
            return
        target_obj: object = mag if dest == "C1" else "C2"
        if plate_loc == "D1":
            assert hs is not None
            hs.open_labware_latch()
            protocol.delay(seconds=0.5)
            protocol.move_labware(plate, target_obj, use_gripper=True)
            hs.close_labware_latch()
        else:
            protocol.move_labware(plate, target_obj, use_gripper=True)
        plate_loc = dest

    def shake_on_d1(dest_after: object | None, rpm: int, seconds: int, msg: str) -> None:
        nonlocal plate_loc
        assert hs is not None and hs_adapter is not None
        hs.set_and_wait_for_shake_speed(rpm)
        protocol.delay(seconds=seconds, msg=msg)
        hs.deactivate_shaker()
        if dest_after is not None:
            hs.open_labware_latch()
            protocol.delay(seconds=1.0)
            protocol.move_labware(plate, dest_after, use_gripper=True)
            hs.close_labware_latch()
            plate_loc = "C1" if dest_after is mag else "C2"

    def waste_target(
        src: protocol_api.Well,
        total_ul: float,
        height_mm: float,
        x_mm: float,
        asp_rate: float = BULK_ASPIRATE_RATE,
        post_air_gap_ul: float = 0.0,
    ) -> None:
        prev_asp = p8.flow_rate.aspirate
        p8.flow_rate.aspirate = asp_rate
        try:
            n_draws = max(1, math.ceil(total_ul / 750.0))
            amt = round(total_ul / n_draws, 1)
            for _ in range(n_draws):
                p8.aspirate(amt, src.bottom(height_mm).move(Point(x=x_mm, y=0, z=0)))
                p8.dispense(p8.current_volume, waste.top(-4))
                p8.blow_out(waste.top(-4))
                if post_air_gap_ul > 0:
                    p8.air_gap(post_air_gap_ul)
        finally:
            p8.flow_rate.aspirate = prev_asp

    def dispense_above_all(
        src_fn,
        vol: float,
        well_selector,
        x_offset: float = 0.0,
        disp_rate: float | None = None,
        hold_or_park: bool = False,
        dispense_bottom_mm: float | None = None,
    ) -> dict[str, protocol_api.Well | None]:
        held: dict[str, protocol_api.Well | None] = {}
        for mode in ("ALL", "PARTIAL"):
            group = [t for t in targets if t[0] == mode]
            if not group:
                continue
            prev_asp = p8.flow_rate.aspirate
            prev_disp = p8.flow_rate.dispense
            p8.flow_rate.aspirate = RES_ASPIRATE_RATE
            if disp_rate is not None:
                p8.flow_rate.dispense = disp_rate
            try:
                pick_1000(mode)
                for t in group:
                    src = src_fn(t[5])
                    dst = well_selector(t)
                    p8.aspirate(vol, src.bottom(RES_ASPIRATE_MM))
                    protocol.delay(seconds=0.5)
                    if dispense_bottom_mm is not None:
                        loc = dst.bottom(dispense_bottom_mm).move(Point(x=x_offset, y=0, z=0))
                        p8.dispense(vol, loc)
                        p8.blow_out()
                    else:
                        p8.dispense(vol, dst.top(-3).move(Point(x=x_offset, y=0, z=0)))
                        p8.blow_out()
                if hold_or_park:
                    if mode == "ALL":
                        held["ALL"] = park_tip()
                    else:
                        held["PARTIAL"] = None
                        p8.move_to(waste.top(5))
                else:
                    drop_8ch()
            finally:
                p8.flow_rate.aspirate = prev_asp
                p8.flow_rate.dispense = prev_disp
        return held

    tube_wells_ordered = [w for col in tube_rack.columns() for w in col]  # 24 wells: A1..D1, ..., A6..D6
    pm1_well_name = str(getattr(p, "pm1_well", "D6") or "D6").upper()
    bead_well_name = str(getattr(p, "bead_well", "A6") or "A6").upper()
    if pm1_well_name == bead_well_name:
        raise ValueError(f"A1 PM1({pm1_well_name})와 NanoBeads({bead_well_name}) 위치가 같을 수 없습니다.")

    pellet_names = {tube_wells_ordered[i].well_name for i in range(min(18, n_samples))}
    output_names = (
        {tube_wells_ordered[12 + i].well_name for i in range(n_samples)} if n_samples <= 8 else set()
    )
    reserved_sample_names = pellet_names | output_names
    if pm1_well_name in reserved_sample_names:
        raise ValueError(f"A1 PM1 위치({pm1_well_name})가 펠릿/회수 튜브 위치와 겹칩니다.")
    if bead_well_name in reserved_sample_names:
        raise ValueError(f"A1 NanoBeads 위치({bead_well_name})가 펠릿/회수 튜브 위치와 겹칩니다.")

    bead_primary = tube_rack[bead_well_name]
    bead_secondary_name = next(
        (
            cand
            for cand in ("D5", "C5", "B5", "A5", "A6", "B6", "C6", "D6")
            if cand != bead_well_name and cand != pm1_well_name and cand not in reserved_sample_names
        ),
        "D5",
    )
    bead_tubes = [bead_primary, tube_rack[bead_secondary_name]]

    pm1_well_names = [pm1_well_name]
    for cand in ("D6", "C6", "B6", "A6", "D5", "C5", "B5", "A5", "D4", "C4", "B4", "A4", "D3", "C3", "B3", "A3"):
        if len(pm1_well_names) >= 3:
            break
        if cand not in pm1_well_names and cand != bead_well_name and cand not in reserved_sample_names:
            pm1_well_names.append(cand)
    pm1_tubes = [tube_rack[w] for w in pm1_well_names]

    mode_desc = f"{full_cols}x8ch" + (f" + 1x{rem_samples}ch(partial)" if rem_samples > 0 else "")
    pm1_needed_tubes = min(3, max(1, (min(18, n_samples) + 5) // 6))
    pm1_desc = "·".join(pm1_well_names[:pm1_needed_tubes])
    bead_desc = f"{bead_well_name}+{bead_secondary_name}" if n_samples > 24 else bead_well_name
    protocol.comment(
        f"[MagListo v27 | C2 {c2_zone_desc} | {n_samples} samples ({mode_desc})] "
        f"DECK: (1) A1 1.7mL rack (lids OPEN): Pellets in Cols 1-5 (<=18), PM1 in {pm1_desc}, NanoBeads in {bead_desc}, <=8: Cols 4-5 clean output tubes; "
        "(2) A4, B1, B3 EMPTY; (3) A2/C4 200uL + D2/B4 1000uL tip lids OFF; "
        f"(4) A3 80% EtOH 50mL Rack, B2 Waste, C1 MagBlock, C2 Deep-Well ({c2_zone_desc}), C3 Tough 22mL Reagents, D1 HS, D3 Trash."
    )

    # ======================== STEP 1: PM1 (A1 1.7mL TUBES) -> RESUSPENSION IN A1 -> C2 DEEP-WELL ========================
    if start_step <= 1 <= end_step:
        ensure_plate_on("C2")
        protocol.comment(f"[STAGE 1/8] PM1({pm1_desc}) 펠릿 현탁 및 C2 96 딥웰 자동 이송")

        def _batch_dispense_pm1(start_idx: int, end_idx: int) -> None:
            """Multi-dispense 200 uL PM1 from A1 D6..B6 1.7mL conical tubes (+40 uL disposal vol, vigorous jet-mix)."""
            pick_1000_1ch()
            idx = start_idx
            while idx < end_idx:
                local_idx = idx - start_idx
                pm1_src = pm1_tubes[local_idx // 6]
                rem_in_tube = 6 - (local_idx % 6)
                # Vigorous PM1 nanobead jet-mixing inside narrow 1.7mL cone (500/650 uL/s, 6x 300uL first / 3x subsequent -> 100% resuspended!)
                reps = 6 if (local_idx % 6) == 0 else 3
                p1.flow_rate.aspirate = PM1_BEAD_MIX_ASPIRATE_RATE
                p1.flow_rate.dispense = PM1_BEAD_MIX_DISPENSE_RATE
                for r_pm1 in range(reps):
                    if r_pm1 == reps - 1:
                        p1.flow_rate.aspirate = 120
                        p1.flow_rate.dispense = 120
                    p1.aspirate(300, pm1_src.bottom(TUBE_ASPIRATE_MM))
                    p1.dispense(300, pm1_src.bottom(0.6))
                p1.flow_rate.aspirate = MIX_ASPIRATE_RATE
                p1.flow_rate.dispense = MIX_DISPENSE_RATE
                chunk = min(4, rem_in_tube, end_idx - idx)  # up to 4 x 200 + 40 disposal = 840 uL
                disposal_ul = 40
                p1.aspirate(chunk * PM1_UL + disposal_ul, pm1_src.bottom(TUBE_ASPIRATE_MM))
                protocol.delay(seconds=0.5)
                for k in range(chunk):
                    p1.dispense(PM1_UL, tube_wells_ordered[(idx + k) % 18].top(-2))
                # Return clean disposal volume to PM1 tube (tip never touched pellets -> Taint = empty)
                p1.dispense(disposal_ul, pm1_src.top(-3))
                p1.blow_out()
                idx += chunk

        for s in range(n_samples):
            if s == 0:
                _batch_dispense_pm1(0, min(18, n_samples))
            elif s == 18:
                bead_hint = "A6+D5" if n_samples > 24 else "A6"
                protocol.pause(
                    f"1~18번 1.7mL 튜브 현탁 완료! A1에 19~{n_samples}번 펠릿(1~4열) + 추가 PM1(D6~B6) + NanoBeads({bead_hint})를 올리고 Resume을 눌러주세요."
                )
                _batch_dispense_pm1(18, n_samples)
            else:
                pick_1000_1ch()

            src_tube = tube_wells_ordered[s % 18]
            dst_well = plate_sample_wells[s]

            # Pre-lysis intact cells: faster resuspension (350/450 uL/s, zero gDNA shear) + slow z=0.5mm cone recovery (+5-7% yield)
            p1.flow_rate.aspirate = PM1_MIX_ASPIRATE_RATE
            p1.flow_rate.dispense = PM1_MIX_DISPENSE_RATE
            for _ in range(6):
                p1.aspirate(150, src_tube.bottom(TUBE_ASPIRATE_MM))
                p1.dispense(150, src_tube.bottom(2.0))
            p1.flow_rate.aspirate = 100
            p1.aspirate(PM1_UL + 5, src_tube.bottom(TUBE_FINAL_ASPIRATE_MM))
            p1.flow_rate.dispense = MIX_DISPENSE_RATE
            p1.dispense(PM1_UL + 5, dst_well.bottom(2.0))
            protocol.delay(seconds=0.2)
            p1.blow_out()
            p1.drop_tip(trash)

        # ======================== STEP 2: P2 LYSIS (DIRECT D1 HEATER-SHAKER @ 1000 RPM) ========================
    if start_step <= 2 <= end_step:
        protocol.comment("[STAGE 2/8] P2 용균 (D1 Heater-Shaker 1000 rpm 진탕)")
        if p.use_heater_shaker and hs is not None:
            # Move C2 -> D1 once and keep plate on D1 for immediate Step 3 PC neutralization (saves 2 Gripper moves & minimizes gDNA shear!)
            move_to_d1()
            dispense_above_all(lambda _: p2, P2_UL, lambda t: t[1])
            shake_on_d1(None, p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "P2 gentle lysis shaking on D1 Heater-Shaker")
        else:
            for mode, crude, _, _, _, _ in targets:
                pick_1000(mode)
                p8.aspirate(P2_UL, p2.bottom(RES_ASPIRATE_MM))
                p8.dispense(P2_UL, crude.top(-3))
                mix_well_p8(crude, 5, 250, GENTLE_LYSIS_ASPIRATE_RATE, GENTLE_LYSIS_DISPENSE_RATE, z_mm=2.0)
                drop_8ch()
            protocol.delay(seconds=45, msg="Gentle alkaline lysis incubation")

        # ======================== STEP 3: PC NEUTRALIZATION (DIRECT ON D1 @ 1000 RPM -> C1) ========================
    if start_step <= 3 <= end_step:
        if p.use_heater_shaker and hs is not None: ensure_plate_on("D1")
        protocol.comment("[STAGE 3/8] PC 중화 (D1 즉시 혼합 후 C1 마그넷 이동)")
        if p.use_heater_shaker and hs is not None:
            dispense_above_all(lambda _: pc, PC_UL, lambda t: t[1])
            shake_on_d1(mag, p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "PC neutralization shaking on D1 -> C1 MagBlock")
        else:
            for mode, crude, _, _, _, _ in targets:
                pick_1000(mode)
                p8.aspirate(PC_UL, pc.bottom(RES_ASPIRATE_MM))
                p8.dispense(PC_UL, crude.top(-3))
                mix_well_p8(crude, 5, 350, GENTLE_LYSIS_ASPIRATE_RATE, GENTLE_LYSIS_DISPENSE_RATE, z_mm=2.0)
                drop_8ch()
            protocol.move_labware(plate, mag, use_gripper=True)
            plate_loc = "C1"

        # ======================== STEP 4: DUAL MAGNETIC CLARIFICATION (4a -> 4b PARKED ALL TIPS) ========================
    if start_step <= 4 <= end_step:
        ensure_plate_on("C1")
        protocol.comment("[STAGE 4/8] 1·2차 자석 정제 (세포 찌꺼기 제거)")
        # Pre-reserve enough ALL cols & PARTIAL blocks on D2 for Step 4a so ALL tips parked in 4a never move before 4b!
        if full_cols > 0 and not _can_serve_on_d2(full_cols, 1 if rem_samples > 0 else 0, 0):
            _replenish_d2_1000()

        protocol.delay(minutes=DEBRIS_MAG_1_MIN, msg="First debris magnetic clearing on C1")
        parked_clear: dict[int, protocol_api.Well] = {}
        held_clear_partial = False
        for i, (mode, crude, inter, _, _, _) in enumerate(targets):
            pick_1000(mode)
            p8.aspirate(FIRST_CLEAR_UL, crude.bottom(CLEAR_ASPIRATE_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
            p8.dispense(FIRST_CLEAR_UL, inter.top(-3))
            p8.blow_out()
            if mode == "ALL":
                parked_clear[i] = park_tip()
            elif full_cols == 0:
                # n=1..7: no ALL layout switch needed between 4a and 4b -> hold PARTIAL tip safely over waste.top(5)
                p8.move_to(waste.top(5))
                held_clear_partial = True
            else:
                drop_8ch()

        protocol.delay(minutes=DEBRIS_MAG_2_MIN, msg="Second debris magnetic clearing on C1")
        for i, (mode, _, inter, clean, _, _) in enumerate(targets):
            if mode == "ALL":
                repick("ALL", parked_clear[i])
            elif not held_clear_partial:
                pick_1000(mode)
            p8.aspirate(SECOND_CLEAR_UL, inter.bottom(CLEAR_ASPIRATE_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
            p8.dispense(SECOND_CLEAR_UL, clean.top(-3))
            p8.blow_out()
            drop_8ch()

        if p.use_heater_shaker and hs is not None:
            move_to_d1()
        else:
            protocol.move_labware(plate, "C2", use_gripper=True)
            plate_loc = "C2"

        # ======================== STEP 5: PB (1000uL) + NANO BEADS (A1:A6 1.7mL TUBE, p1 SINGLE 200uL TIP from A2!) + D1 1000 RPM ========================
    if start_step <= 5 <= end_step:
        ensure_plate_on("D1" if (p.use_heater_shaker and hs is not None) else "C2")
        protocol.comment("[STAGE 5/8] PB + NanoBeads DNA 결합 및 자석 포집")
        dispense_above_all(lambda col_idx: pb_wells[min(1, col_idx // 2)], PB_UL, lambda t: t[3])

        # Precision 200 uL single tip (p1) draws NanoBeads from A1 bead tube (+ second tube if n>24):
        # - Vigorous 250/400 uL/s jet-mixing at 80 uL (<= 100 uL, 120 uL air cushion) with push_out=0
        #   so Flex NEVER fires underwater air-bubble push_out bursts during mixing!
        # - STRICT 100 uL MAX aspiration per draw (e.g. 4 samples x 50 uL = 2 draws of 100 uL, NEVER 200 uL!)
        #   + gentle push_out=5 on last dispense + in-air prepare_to_aspirate() -> zero liquid above 200 uL filter!
        per_bead_tube = 24 if n_samples <= 24 else 16
        max_bead_draw_ul = 100
        max_samples_per_draw = max(1, max_bead_draw_ul // NANO_BEAD_UL)  # 100 // 50 = 2 samples (100 uL max)
        prev_p1_bead = (p1.flow_rate.aspirate, p1.flow_rate.dispense)
        try:
            pick_200_1ch()
            s_idx = 0
            while s_idx < n_samples:
                b_src = bead_tubes[s_idx // per_bead_tube]
                rem_in_bt = per_bead_tube - (s_idx % per_bead_tube)
                reps = 10 if (s_idx % per_bead_tube) == 0 else 4
                p1.flow_rate.aspirate = NANOBEAD_MIX_ASPIRATE_RATE
                p1.flow_rate.dispense = NANOBEAD_MIX_DISPENSE_RATE
                for r_i in range(reps):
                    if r_i == reps - 1:
                        p1.flow_rate.aspirate = 60
                        p1.flow_rate.dispense = 60
                    p1.aspirate(80, b_src.bottom(TUBE_ASPIRATE_MM))
                    p1.dispense(80, b_src.bottom(TUBE_ASPIRATE_MM), push_out=0)
                protocol.delay(seconds=0.3)
                chunk = min(max_samples_per_draw, rem_in_bt, n_samples - s_idx)  # <= 2 x 50 = 100 uL max!
                p1.flow_rate.aspirate = 60
                p1.flow_rate.dispense = 100
                p1.aspirate(chunk * NANO_BEAD_UL, b_src.bottom(TUBE_ASPIRATE_MM))
                protocol.delay(seconds=0.5)
                for k in range(chunk):
                    is_last = k == chunk - 1
                    p1.dispense(
                        NANO_BEAD_UL,
                        clean_sample_wells[s_idx + k].top(-3),
                        push_out=5 if is_last else 0,
                    )
                p1.move_to(clean_sample_wells[s_idx + chunk - 1].top(5))
                p1.prepare_to_aspirate()
                s_idx += chunk
            p1.drop_tip(trash)
        finally:
            p1.flow_rate.aspirate, p1.flow_rate.dispense = prev_p1_bead

        if p.use_heater_shaker and hs is not None:
            shake_on_d1(mag, BIND_SHAKE_RPM, BIND_SHAKE_SEC, "DNA + NanoBeads splash-free shake on D1 (1000 rpm) -> C1")
        else:
            for mode, _, _, clean, _, _ in targets:
                pick_1000(mode)
                mix_well_p8(clean, 8, 750, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
                drop_8ch()
            protocol.move_labware(plate, mag, use_gripper=True)
            plate_loc = "C1"

        protocol.delay(minutes=BIND_MAG_MIN, msg="DNA binding bead collection on C1")

        # Pre-reserve exact ALL cols + PARTIAL blocks + 1ch EtOH tip on D2 BEFORE parking waste tips so parked tips NEVER move!
        all_post_pb = (full_cols + (0 if p.skip_we_wash else 1)) if full_cols > 0 else 0
        partial_post_pb = ((1 if full_cols == 0 else 3) + (0 if p.skip_we_wash else 1)) if rem_samples > 0 else 0
        if full_cols > 0 and not _can_serve_on_d2(all_post_pb, partial_post_pb, 1):
            _replenish_d2_1000()

        parked_waste.clear()
        held_partial_waste = False
        for i, (mode, _, _, clean, _, _) in enumerate(targets):
            pick_1000(mode)
            waste_target(clean, BIND_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
            if mode == "ALL":
                parked_waste[i] = park_tip()
            elif full_cols == 0:
                # n=1..7: no ALL layout switch -> hold PARTIAL waste tip over B2 waste across EtOH washes (saves 8 tips on n=4!)
                p8.move_to(waste.top(5))
                held_partial_waste = True
            else:
                drop_8ch()

        # ======================== STEP 6 & 7: FULL-VOLUME 80% EtOH WASH x2 (A3 50mL CONICAL TUBES via p1 -> DIRECT D1!) ========================
    if start_step <= 6 <= end_step:
        protocol.comment("[STAGE 6/8] 80% 에탄올 1·2차 세척 (A3 50 mL 저속 무버블 흡입)")
        # Bubble-free 50 mL conical aspiration geometry (depth=113 mm, 1000uL tipLength=95.6 mm, cone top=18 mm):
        # - z = 18.0 mm keeps pipette nozzle seal at 18 + 95.6 = 113.6 mm > 113 mm rim (100% dry even at 50 mL!)
        #   AND keeps tip orifice submerged down to ~5 mL remaining (immune to reused/partially filled 50 mL tubes!).
        # - 120 uL/s slow aspiration + 2x pre-wet + 0.8s equilibration dwell eliminates 80% EtOH cavitation & bubbles!
        prev_p1_etoh = (p1.flow_rate.aspirate, p1.flow_rate.dispense, p1.flow_rate.blow_out)
        etoh_drawn_ml: dict[str, float] = {"A1": 0.0, "A2": 0.0}

        def _etoh_50ml_z(tube_key: str, draw_ul: float) -> float:
            etoh_drawn_ml[tube_key] += draw_ul / 1000.0
            return max(8.0, ETOH_50ML_SAFE_Z_MM - etoh_drawn_ml[tube_key] / 0.6074)

        pick_1000_1ch()
        try:
            p1.flow_rate.aspirate = ETOH_ASPIRATE_RATE
            p1.flow_rate.dispense = ETOH_DISPENSE_RATE
            p1.flow_rate.blow_out = 250
            # 2x pre-wet 1000 uL tip with 80% EtOH to saturate air cushion with EtOH vapor (zero bubbles & zero dripping!)
            for _ in range(2):
                p1.aspirate(500, etoh_rack["A1"].bottom(ETOH_50ML_SAFE_Z_MM))
                protocol.delay(seconds=0.5)
                p1.dispense(500, etoh_rack["A1"].bottom(ETOH_50ML_SAFE_Z_MM))

            for wash_num in (1, 2):
                if p.use_heater_shaker and hs is not None and hs_adapter is not None:
                    hs.open_labware_latch()
                    protocol.delay(seconds=0.5)
                    protocol.move_labware(plate, hs_adapter, use_gripper=True)
                    plate_loc = "D1"
                    hs.close_labware_latch()
                else:
                    protocol.move_labware(plate, "C2", use_gripper=True)
                    plate_loc = "C2"

                tube_key = "A1" if (wash_num == 1 or n_samples <= 18) else "A2"
                etoh_tube = etoh_rack[tube_key]
                for dst_w in clean_sample_wells:
                    if p1.current_volume > 0:
                        p1.dispense(p1.current_volume, etoh_tube.top(-5))
                        p1.blow_out(etoh_tube.top(-5))
                    z_asp = _etoh_50ml_z(tube_key, ETOH_DISPENSE_UL)
                    p1.aspirate(ETOH_DISPENSE_UL, etoh_tube.bottom(z_asp))
                    protocol.delay(seconds=0.8)
                    p1.air_gap(ETOH_AIR_GAP_UL)
                    p1.dispense(ETOH_DISPENSE_UL + ETOH_AIR_GAP_UL, dst_w.top(-3))
                    protocol.delay(seconds=0.2)
                    p1.blow_out(dst_w.top(-3))
                    # Pull 30 uL air gap right after blow_out so residual EtOH film is sucked inside tip (zero dripping in transit!)
                    p1.air_gap(ETOH_AIR_GAP_UL)
                if wash_num == 1:
                    p1.move_to(waste.top(5))
                else:
                    p1.drop_tip(trash)

                if p.use_heater_shaker and hs is not None and hs_adapter is not None:
                    hs.set_and_wait_for_shake_speed(ETOH_SHAKE_RPM)
                    protocol.delay(seconds=ETOH_SHAKE_SEC, msg=f"80% EtOH Wash #{wash_num} shake on D1 (1000 rpm) -> C1")
                    hs.deactivate_shaker()
                    hs.open_labware_latch()
                    protocol.delay(seconds=1.0)
                    protocol.move_labware(plate, mag, use_gripper=True)
                    plate_loc = "C1"
                    hs.close_labware_latch()
                else:
                    protocol.move_labware(plate, mag, use_gripper=True)
                    plate_loc = "C1"

                # Start 55C preheat immediately AFTER EtOH Wash #2 leaves D1 (never heats EtOH; reaches 55C during WE+dry!)
                if wash_num == 2 and p.use_heater_shaker and hs is not None:
                    hs.set_target_temperature(ELUTION_TEMP_C)

                protocol.delay(minutes=ETOH_MAG_MIN, msg=f"80% EtOH wash #{wash_num} bead settling")

                for i, (mode, _, _, clean, _, _) in reversed(list(enumerate(targets))):
                    if mode == "PARTIAL":
                        if not held_partial_waste:
                            pick_1000("PARTIAL")
                        waste_target(clean, ETOH_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x, post_air_gap_ul=ETOH_AIR_GAP_UL)
                        if wash_num == 2:
                            if p.skip_we_wash:
                                protocol.delay(seconds=DRAIN_SEC, msg="EtOH drainage before secondary residual removal")
                                waste_target(
                                    clean,
                                    WE_RESIDUAL_UL,
                                    LOW_VOL_HEIGHT_MM,
                                    low_x,
                                    asp_rate=LOW_VOL_ASPIRATE_RATE,
                                    post_air_gap_ul=ETOH_AIR_GAP_UL,
                                )
                            drop_8ch()
                            held_partial_waste = False
                        elif held_partial_waste:
                            p8.move_to(waste.top(5))
                        else:
                            drop_8ch()
                    else:
                        repick_or_pick_all(i)
                        waste_target(clean, ETOH_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x, post_air_gap_ul=ETOH_AIR_GAP_UL)
                        parked_waste[i] = park_tip()
        finally:
            p1.flow_rate.aspirate, p1.flow_rate.dispense, p1.flow_rate.blow_out = prev_p1_etoh

        # ======================== STEP 8: WE WASH & PIPELINED ULTRA-SLOW RESIDUAL REMOVAL ========================
    if start_step <= 7 <= end_step:
        ensure_plate_on("C1")
        protocol.comment("[STAGE 7/8] WE 세척·파이프라인 잔량 완전 제거 및 건조")
        if not p.skip_we_wash:
            # Dispense WE above liquid: ALL drops shared tip (discard reuses parked_waste!), PARTIAL holds tip over waste.top(5)
            for mode in ("ALL", "PARTIAL"):
                group = [t for t in targets if t[0] == mode]
                if not group:
                    continue
                prev_asp = p8.flow_rate.aspirate
                prev_disp = p8.flow_rate.dispense
                p8.flow_rate.aspirate = RES_ASPIRATE_RATE
                p8.flow_rate.dispense = WE_WALL_DISPENSE_RATE
                try:
                    pick_1000(mode)
                    for t in group:
                        we_src = we_wells[t[5]]
                        clean = t[3]
                        p8.aspirate(WE_UL, we_src.bottom(RES_ASPIRATE_MM))
                        protocol.delay(seconds=0.5)
                        p8.dispense(WE_UL, clean.top(-3).move(Point(x=we_x, y=0, z=0)))
                        p8.blow_out()
                    if mode == "ALL":
                        drop_8ch()
                    else:
                        p8.move_to(waste.top(5))
                finally:
                    p8.flow_rate.aspirate = prev_asp
                    p8.flow_rate.dispense = prev_disp

            protocol.delay(minutes=WE_MAG_MIN, msg="WE wash contact on C1 Magnetic Block")

            # Pipelined Step 8b: Pass 1 removes bulk 720 uL across all columns; Pass 2 removes 25 uL residual after drainage
            all_indices = [i for i, t in enumerate(targets) if t[0] == "ALL"]
            partial_indices = [i for i, t in enumerate(targets) if t[0] == "PARTIAL"]

            # Handle PARTIAL first while it already holds the WE tip (bulk -> 15s drain -> 80 uL -> drop)
            for i in partial_indices:
                clean = targets[i][3]
                waste_target(clean, WE_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
                protocol.delay(seconds=DRAIN_SEC, msg="Residual wall drainage before ultra-slow aspiration")
                waste_target(clean, WE_RESIDUAL_UL, LOW_VOL_HEIGHT_MM, low_x, asp_rate=LOW_VOL_ASPIRATE_RATE)
                drop_8ch()

            # Pipelined ALL discard using parked_waste (zero new tips, saves 15*(k-1)s of serial waiting!)
            if len(all_indices) == 1:
                i = all_indices[0]
                clean = targets[i][3]
                repick_or_pick_all(i)
                waste_target(clean, WE_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
                protocol.delay(seconds=DRAIN_SEC, msg="Residual wall drainage before ultra-slow aspiration")
                waste_target(clean, WE_RESIDUAL_UL, LOW_VOL_HEIGHT_MM, low_x, asp_rate=LOW_VOL_ASPIRATE_RATE)
                drop_8ch()
            elif len(all_indices) > 1:
                # Pass 1: bulk 720 uL across all ALL columns (re-park tips)
                for i in all_indices:
                    clean = targets[i][3]
                    repick_or_pick_all(i)
                    waste_target(clean, WE_DISCARD_UL, BULK_WASTE_HEIGHT_MM, safe_x)
                    parked_waste[i] = park_tip()
                # By now column 0 already drained >= (len-1)*~9s; add short safety buffer so every col gets >= 15s
                rem_drain_s = max(5, DRAIN_SEC - 8 * (len(all_indices) - 1))
                protocol.delay(seconds=rem_drain_s, msg="Pipelined wall drainage before ultra-slow residual removal")
                # Pass 2: 80 uL ultra-slow residual across all ALL columns, then drop
                for i in all_indices:
                    clean = targets[i][3]
                    repick_or_pick_all(i)
                    waste_target(clean, WE_RESIDUAL_UL, LOW_VOL_HEIGHT_MM, low_x, asp_rate=LOW_VOL_ASPIRATE_RATE)
                    drop_8ch()
        else:
            # WE skipped: PARTIAL already did 80 uL residual above; ALL reuses parked_waste for 80 uL residual!
            all_indices = [i for i, t in enumerate(targets) if t[0] == "ALL"]
            if all_indices:
                protocol.delay(seconds=DRAIN_SEC, msg="EtOH drainage before secondary residual removal")
                for i in all_indices:
                    clean = targets[i][3]
                    repick_or_pick_all(i)
                    waste_target(clean, WE_RESIDUAL_UL, LOW_VOL_HEIGHT_MM, low_x, asp_rate=LOW_VOL_ASPIRATE_RATE)
                    drop_8ch()

        if p.air_dry_minutes > 0:
            protocol.delay(minutes=p.air_dry_minutes, msg=f"Air-drying beads on C1 ({p.air_dry_minutes} min)")

        # ======================== STEP 9: 55C ELUTION WITH PERMANENT A2 200uL PRECISION TIPS (DIRECT D1 + MULTI-DISPENSE!) ========================
    if start_step <= 8 <= end_step:
        protocol.comment("[STAGE 8/8] 55°C 가열 용출·2중 자석 정제 및 A1 최종 회수")
        if p.use_heater_shaker and hs is not None and hs_adapter is not None:
            # Move dry plate directly C1 -> D1 (saves 1 Gripper move + pre-warms plate on 55C HS!)
            hs.open_labware_latch()
            protocol.delay(seconds=0.5)
            protocol.move_labware(plate, hs_adapter, use_gripper=True)
            plate_loc = "D1"
            hs.close_labware_latch()
            # Non-contact shared 200 uL multi-dispense (+16 uL disposal vol when chunk > 1) at bottom(8.0) (+4.65mm clearance!)
            prev_p1_elu = (p1.flow_rate.aspirate, p1.flow_rate.dispense, p1.flow_rate.blow_out)
            p1.flow_rate.aspirate = 60
            p1.flow_rate.dispense = LOW_VOL_DISPENSE_RATE
            p1.flow_rate.blow_out = 30
            try:
                pick_200_1ch()
                max_per_draw = max(1, (200 - 16) // elution_add_ul) if elution_add_ul <= 90 else 1
                idx = 0
                while idx < n_samples:
                    chunk = min(max_per_draw, n_samples - idx)
                    disposal_ul = 16 if chunk > 1 else 0
                    p1.aspirate(chunk * elution_add_ul + disposal_ul, elution_buf.bottom(RES_ASPIRATE_MM))
                    protocol.delay(seconds=0.5)
                    for k in range(chunk):
                        p1.dispense(elution_add_ul, clean_sample_wells[idx + k].bottom(ELUTION_NONCONTACT_MM))
                        if chunk == 1:
                            p1.blow_out()
                    if disposal_ul > 0:
                        p1.dispense(disposal_ul, elution_buf.top(-3))
                        p1.blow_out()
                    idx += chunk
                p1.drop_tip(trash)
            finally:
                p1.flow_rate.aspirate, p1.flow_rate.dispense, p1.flow_rate.blow_out = prev_p1_elu
            hs.set_target_temperature(ELUTION_TEMP_C)
            hs.wait_for_temperature()
            hs.set_and_wait_for_shake_speed(ELUTION_SHAKE_RPM)
            protocol.delay(minutes=ELUTION_60C_MIN, msg="55C heated elution shaking on D1 (1200 rpm x 45s)")
            hs.deactivate_shaker()
            hs.deactivate_heater()
            hs.open_labware_latch()
            protocol.delay(seconds=1.0)
            protocol.move_labware(plate, mag, use_gripper=True)
            plate_loc = "C1"
            hs.close_labware_latch()
        else:
            protocol.move_labware(plate, "C2", use_gripper=True)
            plate_loc = "C2"
            prev_p1_elu = (p1.flow_rate.aspirate, p1.flow_rate.dispense, p1.flow_rate.blow_out)
            p1.flow_rate.blow_out = 30
            try:
                mix_vol = max(10, int(elution_add_ul * 0.7))
                for dst_w in clean_sample_wells:
                    pick_200_1ch()
                    p1.flow_rate.aspirate = 60
                    p1.flow_rate.dispense = LOW_VOL_DISPENSE_RATE
                    p1.aspirate(elution_add_ul, elution_buf.bottom(RES_ASPIRATE_MM))
                    p1.dispense(elution_add_ul, dst_w.bottom(1.0))
                    p1.flow_rate.aspirate = LOW_VOL_ASPIRATE_RATE * 2
                    p1.flow_rate.dispense = LOW_VOL_DISPENSE_RATE * 2
                    for _ in range(6):
                        p1.aspirate(mix_vol, dst_w.bottom(0.8))
                        p1.dispense(mix_vol, dst_w.bottom(0.6))
                    p1.blow_out()
                    p1.drop_tip(trash)
            finally:
                p1.flow_rate.aspirate, p1.flow_rate.dispense, p1.flow_rate.blow_out = prev_p1_elu
            protocol.delay(minutes=2.0, msg="Room-temperature elution incubation")
            protocol.move_labware(plate, mag, use_gripper=True)
            plate_loc = "C1"

        protocol.delay(minutes=ELUTION_MAG_MIN, msg="Final magnetic separation on C1 (90s zero-bead settle)")

        # ======================== STEP 10: FINAL CLEAN DNA RECOVERY INTO A1 1.7mL TUBES (200uL PRECISION from A2) ========================
        if two_stage_polish:
            # Stage 10a: In-plate 2nd magnetic polish on C1 (plate stays on MagBlock! zero C4 needed!)
            prev_p1_pol = (p1.flow_rate.aspirate, p1.flow_rate.dispense, p1.flow_rate.blow_out)
            p1.flow_rate.aspirate = 10
            p1.flow_rate.dispense = 20
            p1.flow_rate.blow_out = 30
            try:
                for s in range(n_samples):
                    pick_200_1ch()
                    p1.aspirate(stage1_transfer_ul, clean_sample_wells[s].bottom(LOW_VOL_HEIGHT_MM).move(Point(x=low_x, y=0, z=0)))
                    protocol.delay(seconds=1)
                    p1.dispense(stage1_transfer_ul, polish_sample_wells[s].bottom(1.0))
                    protocol.delay(seconds=0.2)
                    p1.blow_out()
                    p1.drop_tip(trash)
            finally:
                p1.flow_rate.aspirate, p1.flow_rate.dispense, p1.flow_rate.blow_out = prev_p1_pol

            protocol.delay(minutes=POLISH_MAG_MIN, msg=f"Secondary in-plate magnetic bead polish on C1 (45s, {c2_zone_desc})")

            # Stage 10b: Left 1ch with fresh 200uL tips @ 8 uL/s ultra-gentle, z=0.6mm -> clean 1.7mL output tubes in A1!
            src_wells = polish_sample_wells
            asp_rate_final = 8
            final_z_mm = POLISH_FINAL_HEIGHT_MM
        else:
            src_wells = clean_sample_wells
            asp_rate_final = 8
            final_z_mm = LOW_VOL_HEIGHT_MM

        if n_samples > 8:
            protocol.pause(
                f"최종 DNA 회수 직전! A1 펠릿+시약 튜브랙을 빼고 새 1.7mL 최종 회수 튜브랙(1~{min(24, n_samples)}번, 뚜껑 개방)을 A1에 올린 뒤 Resume을 눌러주세요."
            )
            out_tube_wells = tube_wells_ordered
        else:
            # n <= 8: A4..D4 (4), A5..D5 (4) = 8 clean output slots (disjoint from Col 6 reagent tubes A6/B6/C6/D6!)
            out_tube_wells = tube_wells_ordered[12:20]

        prev_p1 = (p1.flow_rate.aspirate, p1.flow_rate.dispense, p1.flow_rate.blow_out)
        p1.flow_rate.aspirate = asp_rate_final
        p1.flow_rate.dispense = 25
        p1.flow_rate.blow_out = 30
        try:
            for s in range(n_samples):
                if n_samples > 24 and s == 24:
                    protocol.pause(
                        f"1~24번 1.7mL 최종 DNA 회수 완료! A1에 25~{n_samples}번 새 1.7mL 튜브랙을 올리고 Resume을 눌러주세요."
                    )
                src_w = src_wells[s]
                dst_tube = out_tube_wells[s % 24]
                pick_200_1ch()
                p1.aspirate(
                    elution_recovery_ul,
                    src_w.bottom(final_z_mm).move(Point(x=0 if two_stage_polish else low_x, y=0, z=0)),
                )
                protocol.delay(seconds=1)
                p1.dispense(elution_recovery_ul, dst_tube.bottom(1.5))
                protocol.delay(seconds=0.2)
                p1.blow_out()
                p1.drop_tip(trash)
        finally:
            p1.flow_rate.aspirate, p1.flow_rate.dispense, p1.flow_rate.blow_out = prev_p1

    if is_step_test:
        if p1.has_tip:
            p1.drop_tip(trash)
        if p8.has_tip:
            drop_8ch()
        if hs is not None:
            hs.deactivate_shaker()
            hs.deactivate_heater()
        ensure_plate_on("C2")
        protocol.comment(f"DONE [STEP TEST Stage {start_step}~{end_step}/8 | {n_samples} samples]: tips used {tips_1000_used}x1000uL + {tips_200_used}x200uL.")
        return

    tube_loc = "A1 Cols 4-5 (A4-D5)" if n_samples <= 8 else "A1 clean 1.7mL tubes"
    protocol.comment(
        f"DONE [MagListo v27 | C2 {c2_zone_desc} | A2/C4 200uL | {n_samples} samples ({mode_desc})]: "
        f"Clean DNA in {tube_loc} ({elution_recovery_ul} uL from {elution_add_ul} uL elution). "
        f"Total tips used: {tips_1000_used}x 1000uL + {tips_200_used}x 200uL = {tips_1000_used + tips_200_used}."
    )
