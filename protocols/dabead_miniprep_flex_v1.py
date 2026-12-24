"""BioFACT DaBead™ Plasmid Miniprep — Opentrons Flex v1 (1.7mL Tubes + 200uL/1000uL + B3 EtOH + D1 HS 1000rpm).

Physical Lab Workflow & Collision-Free Flex Deck Layout (identical to MagListo v27):
- A1: 24-Well 1.7 mL Tube Rack (spun-down bacterial pellets, supernatant discarded, lids OPEN)
- A2: EMPTY (north of B2 Waste clearance + Gripper swap buffer)
- A3: EMPTY (north of B3 80% EtOH clearance)
- A4: Staging — 200 uL Filter Tip Rack (lid OFF; Gripper auto-swaps to D2 for DaBeads, Elution & DNA Recovery!)
- B1: EMPTY (north of C1 MagBlock clearance)
- B2: Liquid Waste Reservoir (nest_1_reservoir_195ml, empty)
- B3: Dedicated 80% EtOH 50mL Conical Tube Rack (opentrons_6_tuberack_falcon_50ml_conical — A1 45-50 mL, +A2 if >22 samples)
- B4: Staging — 1000 uL Filter Tip Rack #2 (auto-swapped into D2 when needed)
- C1: Magnetic Block GEN1 (96-well)
- C2: Empty Working 96 Deep-Well Plate (Cols 1-4 crude from A1 tubes, Cols 5-8 clean, Cols 9-12 2nd polish)
- C3: 12-Well Reagent Reservoir (A1=P1, A2=P2, A3=N3, A4-A5=Binding, A6=DaBead, A7=N3#2, A10=Elution/DW)
- C4: EMPTY (No PCR Plate needed — 2nd magnetic polish runs in-plate on C2 Cols 9-12!)
- D1: Heater-Shaker Module GEN1 + opentrons_96_deep_well_adapter (1000 rpm splash-free shaking & 56C elution)
- D2: 1000 uL Filter Tip Rack #2 (Right 8ch `PARTIAL_COLUMN` 2/4/6-tip + Full overflow, lid OFF)
- D3: Trash Bin
"""

from __future__ import annotations

import math
from opentrons import protocol_api
from opentrons.types import Point

requirements = {"robotType": "Flex", "apiLevel": "2.22"}
metadata = {
    "protocolName": "BioFACT DaBead Miniprep Flex v1 | 1.7mL + 200uL Precision + D1 HS (1-32)",
    "author": "LDM LAB",
    "description": (
        "1.7mL pellet resuspension (Left 1ch) + fast 8ch ALL/PARTIAL_COLUMN/SINGLE (Right 8ch, 1-32 samples) "
        "with 200uL precision tips, B3 50mL conical 80% EtOH rack, and D1 Heater-Shaker @ 1000 rpm."
    ),
}

# ======================== TUNABLE CONSTANTS ========================
DEEP_WELL_LABWARE = "nest_96_wellplate_2ml_deep"
ELUTION_PLATE_LABWARE = "opentrons_96_wellplate_200ul_pcr_full_skirt"
REAGENT_RES_LABWARE = "opentrons_tough_12_reservoir_22ml"
SINGLE_RES_LABWARE = "nest_1_reservoir_195ml"
TUBE_RACK_24_LABWARE = "opentrons_24_tuberack_nest_1.5ml_snapcap"
TUBE_RACK_50ML_LABWARE = "opentrons_6_tuberack_falcon_50ml_conical"
TIPRACK_1000_LABWARE = "opentrons_flex_96_filtertiprack_1000ul"
TIPRACK_200_LABWARE = "opentrons_flex_96_filtertiprack_200ul"
HS_96_DEEP_ADAPTER = "opentrons_96_deep_well_adapter"

P1_UL = 200
P2_UL = 200
N3_UL = 300
CLEAR_TRANSFER_UL = 600
BIND_BUFFER_UL = 400
DABEAD_UL = 30
BIND_DISCARD_UL = 1030
ETOH_DISPENSE_UL = 800
ETOH_AIR_GAP_UL = 20
ETOH_DISCARD_UL = 820
RESIDUAL_REMOVE_UL = 80

BULK_ASPIRATE_RATE = 220
BULK_DISPENSE_RATE = 320
GENTLE_ASPIRATE_RATE = 55
GENTLE_DISPENSE_RATE = 90
MIX_ASPIRATE_RATE = 220
MIX_DISPENSE_RATE = 300
P1_MIX_ASPIRATE_RATE = 350
P1_MIX_DISPENSE_RATE = 450
DABEAD_MIX_ASPIRATE_RATE = 350
DABEAD_MIX_DISPENSE_RATE = 500
LOW_VOL_ASPIRATE_RATE = 25
LOW_VOL_DISPENSE_RATE = 40

RES_ASPIRATE_MM = 0.8
TUBE_ASPIRATE_MM = 1.0
TUBE_FINAL_ASPIRATE_MM = 0.5
BULK_WASTE_HEIGHT_MM = 1.8
CLEAR_HEIGHT_MM = 2.0
LOW_VOL_HEIGHT_MM = 0.8
POLISH_FINAL_HEIGHT_MM = 0.6
ELUTION_NONCONTACT_MM = 8.0

LYSIS_SHAKE_SEC = 30
BIND_SHAKE_RPM = 1000
BIND_SHAKE_SEC = 60
ETOH_SHAKE_RPM = 1000
ETOH_SHAKE_SEC = 30
DEBRIS_SETTLE_MIN = 2.0
BIND_MAG_MIN = 1.5
ETOH_MAG_MIN = 1.0
ELUTION_HEAT_MIN = 1.5
ELUTION_SHAKE_RPM = 1200
ELUTION_MAG_MIN = 1.5
POLISH_MAG_MIN = 1.5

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
        description="Use D1 Heater-Shaker (96-well adapter) @ 1000 rpm & 56C elution.",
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
    parameters.add_float(
        variable_name="air_dry_minutes",
        display_name="Ethanol Air-Dry Time",
        description="Air-dry duration on Magnetic Block after 2nd EtOH wash (default 2.0 min for 1.46 uL film).",
        default=2.0,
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


def _build_partial_tip_queue(
    rack: protocol_api.Labware, rem: int, reverse_cols: bool = False
) -> list[protocol_api.Well]:
    rows = ["A", "B", "C", "D", "E", "F", "G", "H"]
    pick_rows: list[str] = []
    idx = rem - 1
    while idx < 8:
        pick_rows.append(rows[idx])
        idx += rem
    col_order = list(range(11, -1, -1)) if reverse_cols else list(range(12))
    queue: list[protocol_api.Well] = []
    for col in col_order:
        for r in pick_rows:
            queue.append(rack.rows_by_name()[r][col])
    return queue


def run(protocol: protocol_api.ProtocolContext) -> None:
    p = protocol.params

    if not protocol.is_simulating() and not p.wet_run_confirmed:
        raise RuntimeError(
            "SAFETY LOCK: Verify BioFACT DaBead buffer volumes and deck layout "
            "(A1 1.7mL Pellet Tubes, D1 Heater-Shaker + 96-well adapter, C1 MagBlock, "
            "C2 Empty DeepWell, C3 12-Well Reagents, B2 Waste, B3 80% EtOH, "
            "D2/B4 1000uL Tips, A4 200uL Tips, C4 Polish PCR Plate; A2/A3/B1 EMPTY) "
            "before setting wet_run_confirmed=True."
        )

    n_samples = int(p.sample_count)
    full_cols = n_samples // 8
    rem_samples = n_samples % 8
    if math.ceil(n_samples / 8) > 4:
        raise ValueError("DaBead Flex v1 supports up to 32 samples (4 columns).")

    if p.elution_volume_ul > 0:
        target_elution_ul = max(15, p.elution_volume_ul)
    else:
        target_elution_ul = 30 if p.batch_mode == "MORNING_OV" else 15

    # In-Plate 2-Stage Magnetic Polish on C2 Deep-Well Cols 9-12 (NO C4 PCR plate needed for ALL n=1..32!):
    # - 15 uL target -> elute in 28 uL, transfer 21 uL to Cols 9-12 on C1, re-magnetize 90s, collect exact 15 uL!
    # - 30 uL target -> elute in 44 uL, transfer 36 uL to Cols 9-12 on C1, re-magnetize 90s, collect exact 30 uL!
    if target_elution_ul <= 15:
        two_stage_polish = True
        elution_add_ul = 28
        stage1_transfer_ul = 21
        elution_recovery_ul = target_elution_ul
    elif target_elution_ul <= 30:
        two_stage_polish = True
        elution_add_ul = 44
        stage1_transfer_ul = 36
        elution_recovery_ul = target_elution_ul
    else:
        two_stage_polish = False
        elution_add_ul = target_elution_ul
        stage1_transfer_ul = max(10, target_elution_ul - 8)
        elution_recovery_ul = stage1_transfer_ul

    hs = None
    hs_adapter = None
    if p.use_heater_shaker:
        hs = protocol.load_module("heaterShakerModuleV1", "D1")
        hs_adapter = hs.load_adapter(HS_96_DEEP_ADAPTER)
        hs.close_labware_latch()

    mag = protocol.load_module("magneticBlockV1", "C1")
    trash = protocol.load_trash_bin("D3")

    tube_rack = protocol.load_labware(TUBE_RACK_24_LABWARE, "A1", label="1.7mL Pellet Tubes (1-24)")
    tiprack_1000_d2 = protocol.load_labware(TIPRACK_1000_LABWARE, "D2", label="1000uL Tips #1 (Active)")
    tiprack_200 = protocol.load_labware(TIPRACK_200_LABWARE, "A4", label="Staging 200uL Precision Tips")
    tiprack_1000_b4 = protocol.load_labware(TIPRACK_1000_LABWARE, "B4", label="Staging 1000uL Tips #2")
    staging_1000_racks: list[tuple[protocol_api.Labware, str]] = [(tiprack_1000_b4, "B4")]

    waste = protocol.load_labware(SINGLE_RES_LABWARE, "B2", label="Liquid Waste (195 mL)")["A1"]
    etoh_rack = protocol.load_labware(
        TUBE_RACK_50ML_LABWARE, "A3", label="80% EtOH 50mL Conical Rack (A1, +A2 if >22)"
    )
    plate = protocol.load_labware(DEEP_WELL_LABWARE, "C2", label="DaBead Deep-Well Plate (Starts Empty)")
    res = protocol.load_labware(REAGENT_RES_LABWARE, "C3", label="DaBead Reagent Reservoir (12-well)")

    p1 = protocol.load_instrument("flex_1channel_1000", "left")
    p1.flow_rate.aspirate = MIX_ASPIRATE_RATE
    p1.flow_rate.dispense = MIX_DISPENSE_RATE

    p8 = protocol.load_instrument("flex_8channel_1000", "right")
    p8.flow_rate.aspirate = BULK_ASPIRATE_RATE
    p8.flow_rate.dispense = BULK_DISPENSE_RATE

    step1_cols = math.ceil(n_samples / 8)
    p1_tip_queue = [w for col in range(step1_cols) for w in tiprack_1000_d2.columns()[col]]

    full_1000_cols_avail = list(range(step1_cols, 12))
    full_1000_queue: list[protocol_api.Well] = [tiprack_1000_d2.rows()[0][c] for c in full_1000_cols_avail]
    partial_1000_queue = _build_partial_tip_queue(tiprack_1000_d2, rem_samples, reverse_cols=True) if rem_samples > 0 else []
    used_partial_cols_on_d2: set[int] = set()
    used_full_cols_on_d2: set[int] = set(range(step1_cols))

    full_200_queue = list(tiprack_200.rows()[0])
    partial_200_queue = _build_partial_tip_queue(tiprack_200, rem_samples, reverse_cols=True) if rem_samples > 0 else []
    d2_has_200 = False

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

    def mount_200_on_d2(want_200: bool) -> None:
        nonlocal d2_has_200
        if d2_has_200 == want_200:
            return
        if want_200:
            protocol.move_labware(tiprack_1000_d2, "A2", use_gripper=True)
            protocol.move_labware(tiprack_200, "D2", use_gripper=True)
            protocol.move_labware(tiprack_1000_d2, "A4", use_gripper=True)
        else:
            protocol.move_labware(tiprack_200, "A2", use_gripper=True)
            protocol.move_labware(tiprack_1000_d2, "D2", use_gripper=True)
            protocol.move_labware(tiprack_200, "A4", use_gripper=True)
        d2_has_200 = want_200

    def _replenish_d2_1000() -> None:
        nonlocal tiprack_1000_d2, full_1000_queue, partial_1000_queue, p1_tip_queue
        mount_200_on_d2(False)
        if staging_1000_racks:
            next_rack, origin = staging_1000_racks.pop(0)
            protocol.move_labware(tiprack_1000_d2, "A2", use_gripper=True)
            protocol.move_labware(next_rack, "D2", use_gripper=True)
            protocol.move_labware(tiprack_1000_d2, origin, use_gripper=True)
            tiprack_1000_d2 = next_rack
        else:
            protocol.pause(
                "TIP REFILL: Replace the EMPTY 1000 uL tip rack at D2 with a FULL rack (lid OFF), then Resume."
            )
            tiprack_1000_d2.reset()
        used_full_cols_on_d2.clear()
        used_partial_cols_on_d2.clear()
        p1_tip_queue = []
        full_1000_queue = list(tiprack_1000_d2.rows()[0])
        partial_1000_queue = _build_partial_tip_queue(tiprack_1000_d2, rem_samples, reverse_cols=True) if rem_samples > 0 else []

    def _well_col_idx(w: protocol_api.Well) -> int:
        return int(w.well_name[1:]) - 1

    def _avail_full_1000() -> list[protocol_api.Well]:
        return [w for w in full_1000_queue if _well_col_idx(w) not in used_partial_cols_on_d2]

    def _avail_partial_1000() -> list[protocol_api.Well]:
        return [w for w in partial_1000_queue if _well_col_idx(w) not in used_full_cols_on_d2]

    def reserve_1000(mode: str, k: int) -> None:
        if k <= 0:
            return
        mount_200_on_d2(False)
        if mode == "ALL":
            if len(_avail_full_1000()) < k:
                _replenish_d2_1000()
        else:
            if len(_avail_partial_1000()) < k:
                _replenish_d2_1000()

    def pick_1000(mode: str) -> protocol_api.Well:
        nonlocal tips_1000_used, last_pick, full_1000_queue, partial_1000_queue
        mount_200_on_d2(False)
        ensure_layout(mode)
        if mode == "ALL":
            avail = _avail_full_1000()
            if not avail:
                _replenish_d2_1000()
                avail = _avail_full_1000()
            w = avail[0]
            full_1000_queue.remove(w)
            used_full_cols_on_d2.add(_well_col_idx(w))
            last_pick = w
            tips_1000_used += 8
        else:
            avail = _avail_partial_1000()
            if not avail:
                _replenish_d2_1000()
                avail = _avail_partial_1000()
            w = avail[0]
            partial_1000_queue.remove(w)
            used_partial_cols_on_d2.add(_well_col_idx(w))
            last_pick = w
            tips_1000_used += rem_samples
        p8.pick_up_tip(last_pick)
        return last_pick

    def pick_1000_1ch() -> None:
        nonlocal tips_1000_used, p1_tip_queue
        mount_200_on_d2(False)
        if not p1_tip_queue:
            free_cols = [
                c for c in range(12)
                if c not in used_full_cols_on_d2 and c not in used_partial_cols_on_d2
            ]
            if not free_cols:
                _replenish_d2_1000()
                free_cols = list(range(12))
            c = free_cols[0]
            used_full_cols_on_d2.add(c)
            p1_tip_queue = list(tiprack_1000_d2.columns()[c])
        p1.pick_up_tip(p1_tip_queue.pop(0))
        tips_1000_used += 1

    used_full_200_cols: set[int] = set()
    used_partial_200_cols: set[int] = set()
    p1_200_queue: list[protocol_api.Well] = []

    def _reset_200_rack() -> None:
        nonlocal full_200_queue, partial_200_queue
        protocol.pause("TIP REFILL: Replace EMPTY 200 uL tip rack at D2 with a FULL 200 uL rack, then Resume.")
        tiprack_200.reset()
        used_full_200_cols.clear()
        used_partial_200_cols.clear()
        full_200_queue = list(tiprack_200.rows()[0])
        partial_200_queue = _build_partial_tip_queue(tiprack_200, rem_samples, reverse_cols=True) if rem_samples > 0 else []

    def pick_200(mode: str) -> protocol_api.Well:
        nonlocal tips_200_used, last_pick
        mount_200_on_d2(True)
        ensure_layout(mode)
        if mode == "ALL":
            avail = [w for w in full_200_queue if _well_col_idx(w) not in used_partial_200_cols]
            if not avail:
                _reset_200_rack()
                avail = list(full_200_queue)
            w = avail[0]
            full_200_queue.remove(w)
            used_full_200_cols.add(_well_col_idx(w))
            last_pick = w
            tips_200_used += 8
        else:
            avail = [w for w in partial_200_queue if _well_col_idx(w) not in used_full_200_cols]
            if not avail:
                _reset_200_rack()
                avail = list(partial_200_queue)
            w = avail[0]
            partial_200_queue.remove(w)
            used_partial_200_cols.add(_well_col_idx(w))
            last_pick = w
            tips_200_used += rem_samples
        p8.pick_up_tip(last_pick)
        return last_pick

    def pick_200_1ch() -> None:
        nonlocal tips_200_used, p1_200_queue
        mount_200_on_d2(True)
        if not p1_200_queue:
            free_cols = [
                c for c in range(12)
                if c not in used_full_200_cols and c not in used_partial_200_cols
            ]
            if not free_cols:
                _reset_200_rack()
                free_cols = list(range(12))
            c = free_cols[0]
            used_full_200_cols.add(c)
            p1_200_queue = list(tiprack_200.columns()[c])
        p1.pick_up_tip(p1_200_queue.pop(0))
        tips_200_used += 1

    def park_tip() -> protocol_api.Well:
        assert last_pick is not None
        well = last_pick
        p8.return_tip()
        return well

    def repick(mode: str, well: protocol_api.Well, use_200: bool = False) -> None:
        nonlocal last_pick
        mount_200_on_d2(use_200)
        ensure_layout(mode)
        last_pick = well
        p8.pick_up_tip(well)

    def drop_8ch() -> None:
        if p8.has_tip:
            p8.drop_tip(trash)

    targets: list[tuple[str, protocol_api.Well, protocol_api.Well, protocol_api.Well, int]] = []
    for idx in range(full_cols):
        targets.append((
            "ALL",
            plate.rows()[0][idx],
            plate.rows()[0][4 + idx],
            plate.rows()[0][8 + idx],
            idx,
        ))
    if rem_samples > 0:
        _, target_row = PARTIAL_NOZZLE_MAP[rem_samples]
        targets.append((
            "PARTIAL",
            plate.rows_by_name()[target_row][full_cols],
            plate.rows_by_name()[target_row][4 + full_cols],
            plate.rows_by_name()[target_row][8 + full_cols],
            full_cols,
        ))

    buf_p1 = res["A1"]
    buf_p2 = res["A2"]
    buf_n3_wells = [res["A3"], res["A7"]]  # A3: samples 1-16, A7: samples 17-32 -> max 6.2 mL/well
    bind_wells = [res["A4"], res["A5"]]
    bead_well = res["A6"]
    elution_buf = res["A10"]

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
        hs.close_labware_latch()

    def waste_target(src: protocol_api.Well, total_ul: float, height_mm: float, asp_rate: float = BULK_ASPIRATE_RATE) -> None:
        prev_asp = p8.flow_rate.aspirate
        p8.flow_rate.aspirate = asp_rate
        try:
            remain = total_ul
            while remain > 0:
                amt = min(1000.0, remain)
                p8.aspirate(amt, src.bottom(height_mm))
                p8.dispense(amt, waste.top(-4))
                p8.blow_out(waste.top(-4))
                remain -= amt
        finally:
            p8.flow_rate.aspirate = prev_asp

    def dispense_above_all(
        src_fn,
        vol: float,
        well_selector,
        use_200: bool = False,
        premix_src: tuple[protocol_api.Well, int, float] | None = None,
        disp_rate: float | None = None,
        dispense_bottom_mm: float | None = None,
        hold_or_park: bool = False,
    ) -> dict[str, protocol_api.Well | None]:
        picker = pick_200 if use_200 else pick_1000
        held: dict[str, protocol_api.Well | None] = {}
        for mode in ("ALL", "PARTIAL"):
            group = [t for t in targets if t[0] == mode]
            if not group:
                continue
            prev_disp = p8.flow_rate.dispense
            if disp_rate is not None:
                p8.flow_rate.dispense = disp_rate
            try:
                picker(mode)
                for idx_in_group, t in enumerate(group):
                    if premix_src is not None:
                        reps = premix_src[1] if idx_in_group == 0 else 4
                        mix_well_p8(
                            premix_src[0],
                            reps,
                            premix_src[2],
                            DABEAD_MIX_ASPIRATE_RATE,
                            DABEAD_MIX_DISPENSE_RATE,
                            z_mm=RES_ASPIRATE_MM,
                            slow_last=True,
                        )
                    src = src_fn(t[4])
                    dst = well_selector(t)
                    p8.aspirate(vol, src.bottom(RES_ASPIRATE_MM))
                    if dispense_bottom_mm is not None:
                        loc = dst.bottom(dispense_bottom_mm)
                        p8.dispense(vol, loc)
                        p8.blow_out(loc)
                    else:
                        p8.dispense(vol, dst.top(-3))
                        p8.blow_out(dst.top(-3))
                if hold_or_park:
                    if mode == "ALL":
                        held["ALL"] = park_tip()
                    else:
                        held["PARTIAL"] = None
                        p8.move_to(waste.top(5))
                else:
                    drop_8ch()
            finally:
                p8.flow_rate.dispense = prev_disp
        return held

    mode_desc = f"{full_cols}x8ch" + (f" + 1x{rem_samples}ch(partial)" if rem_samples > 0 else "")
    protocol.pause(
        f"[BioFACT DaBead v1 | 1.7mL Tubes + 200uL Precision + A3 50mL EtOH | {n_samples} samples ({mode_desc})] "
        "VERIFY: (1) A1 1.7mL pellet tubes (lids OPEN, <=12: Cols 4-6 clean output tubes); (2) A2, B1, B3, C4 EMPTY; "
        "(3) D2/B4 1000uL + A4 200uL tip lids REMOVED; "
        "(4) A3 80% EtOH 50mL Conical Rack (A1 45-50mL, +A2 if >22, lids OPEN), B2 Empty Waste, C1 MagBlock, C2 EMPTY Deep-Well, C3 Reagents (A1-A7, A10), D1 HS (1000 rpm), D3 Trash."
    )

    # Step 1: P1 Multi-Dispense (+40 uL disposal vol) + Resuspension in A1 1.7mL tubes -> C2 Deep-Well
    tube_wells_ordered = [w for col in tube_rack.columns() for w in col]
    plate_sample_wells = [plate.columns()[s // 8][s % 8] for s in range(n_samples)]

    def _batch_dispense_p1(start_idx: int, end_idx: int) -> None:
        p1.pick_up_tip(p1_tip_queue.pop(0))
        nonlocal tips_1000_used
        tips_1000_used += 1
        idx = start_idx
        while idx < end_idx:
            chunk = min(4, end_idx - idx)
            disposal_ul = 40
            p1.aspirate(chunk * P1_UL + disposal_ul, buf_p1.bottom(RES_ASPIRATE_MM))
            for k in range(chunk):
                p1.dispense(P1_UL, tube_wells_ordered[(idx + k) % 24].top(-2))
            p1.dispense(disposal_ul, buf_p1.top(-3))
            p1.blow_out(buf_p1.top(-3))
            idx += chunk

    for s in range(n_samples):
        if s == 0:
            _batch_dispense_p1(0, min(24, n_samples))
        elif s == 24:
            protocol.pause(
                f"1~24번 1.7mL 튜브 현탁 완료! A1에 25~{n_samples}번 펠릿 튜브랙을 올리고 Resume을 눌러주세요."
            )
            _batch_dispense_p1(24, n_samples)
        else:
            p1.pick_up_tip(p1_tip_queue.pop(0))
            tips_1000_used += 1

        src_tube = tube_wells_ordered[s % 24]
        dst_well = plate_sample_wells[s]

        p1.flow_rate.aspirate = P1_MIX_ASPIRATE_RATE
        p1.flow_rate.dispense = P1_MIX_DISPENSE_RATE
        for _ in range(6):
            p1.aspirate(150, src_tube.bottom(TUBE_ASPIRATE_MM))
            p1.dispense(150, src_tube.bottom(2.0))
        p1.flow_rate.aspirate = 100
        p1.aspirate(P1_UL + 5, src_tube.bottom(TUBE_FINAL_ASPIRATE_MM))
        p1.flow_rate.dispense = MIX_DISPENSE_RATE
        p1.dispense(P1_UL + 5, dst_well.bottom(2.0))
        p1.blow_out(dst_well.top(-3))
        p1.drop_tip(trash)

    # Step 2: P2 Lysis (D1 Heater-Shaker @ 1000 rpm)
    if p.use_heater_shaker and hs is not None:
        dispense_above_all(lambda _: buf_p2, P2_UL, lambda t: t[1])
        shake_plate("C2", p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "DaBead P2 gentle lysis shake on D1 (1000 rpm)")
    else:
        for mode, crude, _, _, _ in targets:
            pick_1000(mode)
            p8.aspirate(P2_UL, buf_p2.bottom(RES_ASPIRATE_MM))
            p8.dispense(P2_UL, crude.top(-3))
            mix_well_p8(crude, 5, 250, GENTLE_ASPIRATE_RATE, GENTLE_DISPENSE_RATE, z_mm=2.0)
            drop_8ch()
        protocol.delay(seconds=45, msg="DaBead lysis incubation")

    # Step 3: N3 Neutralization (D1 @ 1000 rpm -> C1)
    if p.use_heater_shaker and hs is not None:
        dispense_above_all(lambda col_idx: buf_n3_wells[min(1, col_idx // 2)], N3_UL, lambda t: t[1])
        shake_plate(mag, p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "DaBead N3 neutralization shake on D1 -> C1")
    else:
        for mode, crude, _, _, col_idx in targets:
            pick_1000(mode)
            p8.aspirate(N3_UL, buf_n3_wells[min(1, col_idx // 2)].bottom(RES_ASPIRATE_MM))
            p8.dispense(N3_UL, crude.top(-3))
            mix_well_p8(crude, 5, 350, GENTLE_ASPIRATE_RATE, GENTLE_DISPENSE_RATE, z_mm=2.0)
            drop_8ch()
        protocol.move_labware(plate, mag, use_gripper=True)

    # Step 4: Cleared lysate transfer
    protocol.delay(minutes=DEBRIS_SETTLE_MIN, msg="Debris clearing on C1")
    for mode, crude, clean, _, _ in targets:
        pick_1000(mode)
        p8.aspirate(CLEAR_TRANSFER_UL, crude.bottom(CLEAR_HEIGHT_MM))
        p8.dispense(CLEAR_TRANSFER_UL, clean.top(-3))
        p8.blow_out(clean.top(-3))
        drop_8ch()

    protocol.move_labware(plate, "C2", use_gripper=True)

    # Step 5: Binding Buffer (1000uL) + DaBead (200uL Precision, 80 uL @ z=0.8mm submerged premix!) + D1 @ 1000 rpm
    dispense_above_all(lambda col_idx: bind_wells[min(1, col_idx // 2)], BIND_BUFFER_UL, lambda t: t[2])
    dispense_above_all(
        lambda _: bead_well,
        DABEAD_UL,
        lambda t: t[2],
        use_200=True,
        premix_src=(bead_well, 10, 80),
    )
    mount_200_on_d2(False)

    if p.use_heater_shaker and hs is not None:
        shake_plate(mag, BIND_SHAKE_RPM, BIND_SHAKE_SEC, "DaBead DNA binding shake on D1 (1000 rpm) -> C1")
    else:
        for mode, _, clean, _, _ in targets:
            pick_1000(mode)
            mix_well_p8(clean, 8, 700, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
            drop_8ch()
        protocol.move_labware(plate, mag, use_gripper=True)

    protocol.delay(minutes=BIND_MAG_MIN, msg="DaBead DNA binding collection on C1")

    # Pre-reserve exact untouched columns on D2 AFTER Step 5 mixing so parked waste tips NEVER move (HS=True & HS=False)!
    all_post_bind = full_cols if full_cols > 0 else 0
    partial_post_bind = (1 if full_cols == 0 else 3) if rem_samples > 0 else 0
    p1_etoh_col = 1 if len(p1_tip_queue) == 0 else 0
    need_cols = all_post_bind + partial_post_bind + p1_etoh_col
    free_d2_cols = 12 - len(used_full_cols_on_d2 | used_partial_cols_on_d2)
    if free_d2_cols < need_cols:
        _replenish_d2_1000()

    parked_waste: dict[int, protocol_api.Well] = {}
    held_partial_waste = False
    for i, (mode, _, clean, _, _) in enumerate(targets):
        pick_1000(mode)
        waste_target(clean, BIND_DISCARD_UL, BULK_WASTE_HEIGHT_MM)
        if mode == "ALL":
            parked_waste[i] = park_tip()
        elif full_cols == 0:
            p8.move_to(waste.top(5))
            held_partial_waste = True
        else:
            drop_8ch()

    # Step 6 & 7: Full-Volume 80% EtOH Wash x2 (B3 50mL Conical Tubes via p1) + Reused Residual Removal
    # Dynamic liquid-level tracking inside 50 mL Falcon conical tube (depth=113 mm, A=607.4 mm^2, h_cone=18 mm):
    # - Starts at conservative 45 mL (user fills 45-50 mL). Keeps tip 15-25 mm submerged & pipette barrel >45 mm dry!
    # - n <= 22: 1 tube (B3:A1, <=35.2 mL drawn); n > 22: 2 tubes (B3:A1 Wash #1, B3:A2 Wash #2, <=25.6 mL each).
    clean_sample_wells = [plate.columns()[4 + (s // 8)][s % 8] for s in range(n_samples)]
    etoh_tube_vol_ml: dict[str, float] = {"A1": 45.0, "A2": 45.0}

    def _etoh_50ml_z_mm(tube_key: str, draw_ul: float) -> float:
        etoh_tube_vol_ml[tube_key] = max(2.0, etoh_tube_vol_ml[tube_key] - draw_ul / 1000.0)
        v_ml = etoh_tube_vol_ml[tube_key]
        h_mm = 18.0 + (v_ml - 3.64) / 0.6074 if v_ml > 3.64 else 18.0 * ((v_ml / 3.64) ** (1.0 / 3.0))
        return max(5.0, min(72.0, h_mm - 18.0))

    prev_p1_etoh = (p1.flow_rate.aspirate, p1.flow_rate.dispense)
    pick_1000_1ch()
    try:
        for wash_num in (1, 2):
            protocol.move_labware(plate, "C2", use_gripper=True)
            tube_key = "A1" if (wash_num == 1 or n_samples <= 22) else "A2"
            etoh_tube = etoh_rack[tube_key]
            p1.flow_rate.aspirate = BULK_ASPIRATE_RATE
            p1.flow_rate.dispense = BULK_DISPENSE_RATE
            for dst_w in clean_sample_wells:
                z_asp = _etoh_50ml_z_mm(tube_key, ETOH_DISPENSE_UL)
                p1.aspirate(ETOH_DISPENSE_UL, etoh_tube.bottom(z_asp))
                p1.air_gap(ETOH_AIR_GAP_UL)
                p1.dispense(ETOH_DISPENSE_UL + ETOH_AIR_GAP_UL, dst_w.top(-3))
                p1.blow_out(dst_w.top(-3))
            if wash_num == 1:
                p1.move_to(waste.top(5))
            else:
                p1.drop_tip(trash)

            if p.use_heater_shaker and hs is not None:
                shake_plate(mag, ETOH_SHAKE_RPM, ETOH_SHAKE_SEC, f"DaBead 80% EtOH Wash #{wash_num} shake on D1 (1000 rpm) -> C1")
            else:
                protocol.move_labware(plate, mag, use_gripper=True)

            if wash_num == 2 and p.use_heater_shaker and hs is not None:
                hs.set_target_temperature(56)

            protocol.delay(minutes=ETOH_MAG_MIN, msg=f"DaBead 80% EtOH wash #{wash_num} settling")
            for i, (mode, _, clean, _, _) in reversed(list(enumerate(targets))):
                if mode == "PARTIAL":
                    if not held_partial_waste:
                        pick_1000("PARTIAL")
                    waste_target(clean, ETOH_DISCARD_UL, BULK_WASTE_HEIGHT_MM)
                    if wash_num == 2:
                        protocol.delay(seconds=20, msg="Wall drainage before ultra-slow residual removal")
                        waste_target(clean, RESIDUAL_REMOVE_UL, LOW_VOL_HEIGHT_MM, asp_rate=LOW_VOL_ASPIRATE_RATE)
                        drop_8ch()
                        held_partial_waste = False
                    elif held_partial_waste:
                        p8.move_to(waste.top(5))
                    else:
                        drop_8ch()
                else:
                    repick("ALL", parked_waste[i])
                    waste_target(clean, ETOH_DISCARD_UL, BULK_WASTE_HEIGHT_MM)
                    parked_waste[i] = park_tip()
    finally:
        p1.flow_rate.aspirate, p1.flow_rate.dispense = prev_p1_etoh

    # Pipelined ultra-slow 25 uL residual ethanol removal reusing ALL parked_waste (zero extra tips!)
    all_indices = [i for i, t in enumerate(targets) if t[0] == "ALL"]
    if all_indices:
        rem_drain_s = 20 if len(all_indices) == 1 else max(5, 20 - 8 * (len(all_indices) - 1))
        protocol.delay(seconds=rem_drain_s, msg="Pipelined wall drainage before ultra-slow residual removal")
        for i in all_indices:
            clean = targets[i][2]
            repick("ALL", parked_waste[i])
            waste_target(clean, RESIDUAL_REMOVE_UL, LOW_VOL_HEIGHT_MM, asp_rate=LOW_VOL_ASPIRATE_RATE)
            drop_8ch()

    if p.air_dry_minutes > 0:
        protocol.delay(minutes=p.air_dry_minutes, msg=f"Air-drying DaBeads ({p.air_dry_minutes} min)")

    # Step 8: 56C Elution with 200uL Precision Tips (shared non-contact + D1 1200 rpm x 90s when HS ON)
    protocol.move_labware(plate, "C2", use_gripper=True)
    held_elute_200: dict[str, protocol_api.Well | None] = {}
    if p.use_heater_shaker and hs is not None and hs_adapter is not None:
        held_elute_200 = dispense_above_all(
            lambda _: elution_buf,
            elution_add_ul,
            lambda t: t[2],
            use_200=True,
            disp_rate=LOW_VOL_DISPENSE_RATE,
            dispense_bottom_mm=ELUTION_NONCONTACT_MM,
            hold_or_park=two_stage_polish,
        )
        hs.open_labware_latch()
        protocol.move_labware(plate, hs_adapter, use_gripper=True)
        hs.close_labware_latch()
        hs.wait_for_temperature()
        hs.set_and_wait_for_shake_speed(ELUTION_SHAKE_RPM)
        protocol.delay(minutes=ELUTION_HEAT_MIN, msg="DaBead 56C elution shake on D1 (1200 rpm x 90s)")
        hs.deactivate_shaker()
        hs.deactivate_heater()
        hs.open_labware_latch()
        protocol.move_labware(plate, mag, use_gripper=True)
        hs.close_labware_latch()
    else:
        for mode, _, clean, _, _ in targets:
            pick_200(mode)
            p8.aspirate(elution_add_ul, elution_buf.bottom(RES_ASPIRATE_MM))
            p8.dispense(elution_add_ul, clean.bottom(1.0))
            mix_well_p8(clean, 6, max(10, int(elution_add_ul * 0.7)), LOW_VOL_ASPIRATE_RATE * 2, LOW_VOL_DISPENSE_RATE * 2, z_mm=0.8)
            drop_8ch()
        protocol.delay(minutes=2.0, msg="DaBead RT elution incubation")
        protocol.move_labware(plate, mag, use_gripper=True)

    protocol.delay(minutes=ELUTION_MAG_MIN, msg="Final DaBead magnetic separation (90s zero-bead settle)")

    # Step 9: Final Clean DNA Recovery into A1 1.7mL Tubes (200uL Precision)
    if two_stage_polish:
        # In-plate 2nd magnetic polish on C1 (plate stays on MagBlock! Cols 5-8 -> Cols 9-12, zero C4 needed!)
        for mode, _, clean, polish_well, col_idx in reversed(targets):
            prev = (p8.flow_rate.aspirate, p8.flow_rate.dispense)
            p8.flow_rate.aspirate = 10
            p8.flow_rate.dispense = 20
            try:
                if mode == "PARTIAL" and "PARTIAL" in held_elute_200 and p8.has_tip:
                    pass
                elif mode == "ALL" and col_idx == 0 and held_elute_200.get("ALL") is not None:
                    repick("ALL", held_elute_200["ALL"], use_200=True)
                else:
                    pick_200(mode)
                p8.aspirate(stage1_transfer_ul, clean.bottom(LOW_VOL_HEIGHT_MM).move(Point(x=0, y=0, z=0)))
                protocol.delay(seconds=1)
                p8.dispense(stage1_transfer_ul, polish_well.bottom(1.0))
                p8.blow_out(polish_well.bottom(5.0))
                drop_8ch()
            finally:
                p8.flow_rate.aspirate, p8.flow_rate.dispense = prev

        protocol.delay(minutes=POLISH_MAG_MIN, msg="Secondary in-plate magnetic bead polish on C1 (90s, Cols 9-12)")

        src_wells = [plate.columns()[8 + (s // 8)][s % 8] for s in range(n_samples)]
        asp_rate_final = 8
        final_z_mm = POLISH_FINAL_HEIGHT_MM
    else:
        src_wells = [plate.columns()[4 + (s // 8)][s % 8] for s in range(n_samples)]
        asp_rate_final = 8
        final_z_mm = LOW_VOL_HEIGHT_MM

    if n_samples > 12:
        protocol.pause(
            f"최종 DNA 회수 직전! A1 펠릿 튜브랙을 빼고 새 1.7mL 최종 회수 튜브랙(1~{min(24, n_samples)}번, 뚜껑 개방)을 A1에 올린 뒤 Resume을 눌러주세요."
        )
        out_tube_wells = tube_wells_ordered
    else:
        out_tube_wells = tube_wells_ordered[12:]

    prev_p1 = (p1.flow_rate.aspirate, p1.flow_rate.dispense)
    p1.flow_rate.aspirate = asp_rate_final
    p1.flow_rate.dispense = 25
    try:
        for s in range(n_samples):
            if n_samples > 24 and s == 24:
                protocol.pause(
                    f"1~24번 1.7mL 최종 DNA 회수 완료! A1에 25~{n_samples}번 새 1.7mL 튜브랙을 올리고 Resume을 눌러주세요."
                )
            src_w = src_wells[s]
            dst_tube = out_tube_wells[s % 24]
            pick_200_1ch()
            p1.aspirate(elution_recovery_ul, src_w.bottom(final_z_mm))
            p1.dispense(elution_recovery_ul, dst_tube.bottom(1.5))
            p1.blow_out(dst_tube.top(-2))
            p1.drop_tip(trash)
    finally:
        p1.flow_rate.aspirate, p1.flow_rate.dispense = prev_p1

    tube_loc = "A1 Cols 4-6 (right half)" if n_samples <= 12 else "A1 clean 1.7mL tubes"
    protocol.comment(
        f"DONE [BioFACT DaBead v1 | 1.7mL -> 1.7mL | 200uL Precision | {n_samples} samples ({mode_desc})]: "
        f"Clean DNA in {tube_loc} ({elution_recovery_ul} uL from {elution_add_ul} uL elution). "
        f"Total tips used: {tips_1000_used}x 1000uL + {tips_200_used}x 200uL = {tips_1000_used + tips_200_used}."
    )
