"""BioFACT DaBead™ Plasmid Miniprep — Opentrons Flex v1 (Fast 8ch ALL + PARTIAL_COLUMN).

Hardware & Collision-Free Partial-Column Deck Layout (NO Temperature Module — identical to MagListo v27):
- A1: 1000 uL Filter Tip Rack #1 (Full 8ch `ALL`, lid OFF)
- A2: EMPTY (keeps north of B2 Waste clear for `PARTIAL_COLUMN` overhang)
- A3: 1000 uL Filter Tip Rack #2 (Full 8ch `ALL`, lid OFF)
- A4: Staging — 1000 uL Spare Tip Rack (only needed for 26/28/30 samples)
- B1: EMPTY (keeps north of C1 Magnetic Block clear for `PARTIAL_COLUMN` overhang)
- B2: Liquid Waste Reservoir (nest_1_reservoir_195ml)
- B3: EMPTY (keeps north of C3 12-Well Reservoir clear for `PARTIAL_COLUMN` overhang)
- B4: Staging — Empty swap buffer slot
- C1: Magnetic Block GEN1 (96-well)
- C2: Working 96 Deep-Well Plate (Cols 1-4 crude, Cols 5-8 clean)
- C3: 12-Well Reagent Reservoir (A1=P1, A2=P2, A3=N3, A4-A5=Binding, A6=DaBead, A7-A9=80% EtOH, A10=Elution/DW)
- C4: Staging — Clean 96-well PCR Elution Plate (auto-moved by Gripper to C2 at Step 9)
- D1: Heater-Shaker Module GEN1 + opentrons_96_deep_well_adapter (96-well plate shaking & 56C elution)
- D2: 1000 uL Filter Tip Rack #3 (Partial 2/4/6-tip packed pickup, or Full 8ch overflow when N % 8 == 0)
- D3: Trash Bin

Speed + Contamination-Free Tip Optimization:
- 100% 8-channel execution (`ALL` + `PARTIAL_COLUMN` for 2/4/6 samples in 1 parallel pass).
- D1 Heater-Shaker shakes all wells simultaneously for P2 lysis (30s), N3 neutralization (30s),
  Binding + DaBeads (60s), 80% EtOH washes #1 & #2 (40s), and 56C heated elution (90s).
- Background 56C preheating on D1 starts AFTER 80% EtOH Wash #2 leaves D1 (never heats 80% EtOH).
- Contactless top-dispense (`top(-3)`) for pure reagents + per-sample parked waste tips (`return_tip()`).
- Fresh clean tips for Step 1 P1, Step 4 cleared lysate, final residual EtOH removal, Step 8 elution, and Step 9 DNA recovery.
"""

from __future__ import annotations

import math
from opentrons import protocol_api
from opentrons.types import Point

requirements = {"robotType": "Flex", "apiLevel": "2.22"}
metadata = {
    "protocolName": "BioFACT DaBead Miniprep Flex v1 | Fast 8ch + D1 Heater-Shaker (2-32)",
    "author": "LDM-lab-KUmed Automation",
    "description": (
        "Fast tip-saving 8-channel (ALL + PARTIAL_COLUMN) BioFACT DaBead Miniprep with D1 Heater-Shaker "
        "(96-well adapter) and C1 Magnetic Block. Supports 2..32 samples with zero cross-contamination."
    ),
}

# ======================== TUNABLE CONSTANTS ========================
DEEP_WELL_LABWARE = "nest_96_wellplate_2ml_deep"
ELUTION_PLATE_LABWARE = "opentrons_96_wellplate_200ul_pcr_full_skirt"
REAGENT_RES_LABWARE = "nest_12_reservoir_15ml"
WASTE_RES_LABWARE = "nest_1_reservoir_195ml"
TIPRACK_1000_LABWARE = "opentrons_flex_96_filtertiprack_1000ul"
HS_96_DEEP_ADAPTER = "opentrons_96_deep_well_adapter"

P1_UL = 200
P2_UL = 200
N3_UL = 300
CLEAR_TRANSFER_UL = 600
BIND_BUFFER_UL = 400
DABEAD_UL = 30
BIND_DISCARD_UL = 980
ETOH_SPLIT_UL = 400
ETOH_AIR_GAP_UL = 20
ETOH_DISCARD_UL = 820
RESIDUAL_REMOVE_UL = 25

BULK_ASPIRATE_RATE = 220
BULK_DISPENSE_RATE = 320
GENTLE_ASPIRATE_RATE = 55
GENTLE_DISPENSE_RATE = 90
MIX_ASPIRATE_RATE = 250
MIX_DISPENSE_RATE = 350
LOW_VOL_ASPIRATE_RATE = 25
LOW_VOL_DISPENSE_RATE = 40

RES_ASPIRATE_MM = 0.8
BULK_WASTE_HEIGHT_MM = 3.5
CLEAR_HEIGHT_MM = 2.0
LOW_VOL_HEIGHT_MM = 0.8

LYSIS_SHAKE_SEC = 30
BIND_SHAKE_RPM = 1200
BIND_SHAKE_SEC = 60
ETOH_SHAKE_RPM = 1100
ETOH_SHAKE_SEC = 40
DEBRIS_SETTLE_MIN = 2.5
BIND_MAG_MIN = 2.0
ETOH_MAG_MIN = 1.25
ELUTION_HEAT_MIN = 1.5
ELUTION_SHAKE_RPM = 1100
ELUTION_MAG_MIN = 1.25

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
        display_name="Use D1 Heater-Shaker",
        description="Use D1 Heater-Shaker (96-well adapter) for fast shaking & 56C elution.",
        default=True,
    )
    parameters.add_int(
        variable_name="lysis_shake_rpm",
        display_name="P2/N3 Shake RPM",
        description="Gentle RPM (default 1000) to avoid gDNA shearing.",
        default=1000,
        minimum=400,
        maximum=1800,
        unit="rpm",
    )
    parameters.add_float(
        variable_name="air_dry_minutes",
        display_name="Ethanol Air-Dry Time",
        description="Air-dry duration on Magnetic Block after 2nd EtOH wash.",
        default=2.5,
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


def _build_partial_tip_queue(rack: protocol_api.Labware, rem: int) -> list[protocol_api.Well]:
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
            "SAFETY LOCK: Verify BioFACT DaBead buffer volumes and deck layout "
            "(D1 Heater-Shaker + 96-well adapter, C1 MagBlock, C2 DeepWell, C3 Reservoir, "
            "B2 Waste, A1/A3/D2 1000uL Tips, C4 Elution Plate; A2/B1/B3 EMPTY) "
            "before setting wet_run_confirmed=True."
        )

    n_samples = int(p.sample_count)
    full_cols = n_samples // 8
    rem_samples = n_samples % 8
    if math.ceil(n_samples / 8) > 4:
        raise ValueError("DaBead Flex v1 supports up to 32 samples (4 columns).")

    if p.elution_volume_ul > 0:
        elution_add_ul = max(15, p.elution_volume_ul)
    else:
        elution_add_ul = 30 if p.batch_mode == "MORNING_OV" else 15
    elution_recovery_ul = max(10, elution_add_ul - (8 if elution_add_ul >= 30 else 3))

    # D1: Heater-Shaker GEN1 + 96 Deep-Well Adapter (NO Temperature Module on robot!)
    hs = None
    hs_adapter = None
    if p.use_heater_shaker:
        hs = protocol.load_module("heaterShakerModuleV1", "D1")
        hs_adapter = hs.load_adapter(HS_96_DEEP_ADAPTER)
        hs.close_labware_latch()

    mag = protocol.load_module("magneticBlockV1", "C1")
    trash = protocol.load_trash_bin("D3")

    tiprack_a1 = protocol.load_labware(TIPRACK_1000_LABWARE, "A1", label="1000uL Tips #1 (8ch Full)")
    tiprack_a3 = protocol.load_labware(TIPRACK_1000_LABWARE, "A3", label="1000uL Tips #2 (8ch Full)")
    tiprack_part = protocol.load_labware(TIPRACK_1000_LABWARE, "D2", label="1000uL Tips #3 (Partial/Full)")

    staging_racks: list[tuple[protocol_api.Labware, str]] = []
    if rem_samples >= 5:
        staging_racks.append(
            (protocol.load_labware(TIPRACK_1000_LABWARE, "A4", label="Staging 1000uL Spare"), "A4")
        )

    waste = protocol.load_labware(WASTE_RES_LABWARE, "B2", label="Liquid Waste")["A1"]
    plate = protocol.load_labware(DEEP_WELL_LABWARE, "C2", label="DaBead Working Deep-Well Plate")
    res = protocol.load_labware(REAGENT_RES_LABWARE, "C3", label="DaBead Reagent Reservoir (12-well)")
    elution_plate = protocol.load_labware(ELUTION_PLATE_LABWARE, "C4", label="Elution Output Plate (Staging -> C2)")

    p8 = protocol.load_instrument("flex_8channel_1000", "right")
    p8.flow_rate.aspirate = BULK_ASPIRATE_RATE
    p8.flow_rate.dispense = BULK_DISPENSE_RATE

    deck_full = [tiprack_a1, tiprack_a3] + ([tiprack_part] if rem_samples == 0 else [])
    full_queue: list[tuple[protocol_api.Labware, protocol_api.Well]] = [
        (r, w) for r in deck_full for w in r.rows()[0]
    ]
    partial_queue = _build_partial_tip_queue(tiprack_part, rem_samples) if rem_samples > 0 else []

    current_layout = "ALL"
    tips_used = 0
    last_pick: protocol_api.Well | None = None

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

    def _swap_rack_via_staging(old_rack: protocol_api.Labware) -> protocol_api.Labware:
        next_rack, origin = staging_racks.pop(0)
        home = old_rack.parent
        protocol.move_labware(old_rack, "A2", use_gripper=True)
        protocol.move_labware(next_rack, home, use_gripper=True)
        protocol.move_labware(old_rack, origin, use_gripper=True)
        return next_rack

    def reserve(mode: str, k: int) -> None:
        nonlocal full_queue, partial_queue, tiprack_part
        if k <= 0:
            return
        if mode == "ALL":
            if len(full_queue) >= k:
                return
            if staging_racks:
                old = deck_full.pop(0)
                new = _swap_rack_via_staging(old)
                deck_full.append(new)
                full_queue = [(r, w) for (r, w) in full_queue if r is not old] + [(new, w) for w in new.rows()[0]]
            else:
                protocol.pause(
                    "TIP REFILL: Replace EMPTY 1000 uL tip racks at A1 & A3 with FULL racks (lids OFF), then Resume."
                )
                for r in deck_full:
                    r.reset()
                full_queue = [(r, w) for r in deck_full for w in r.rows()[0]]
        else:
            if len(partial_queue) >= k:
                return
            if staging_racks:
                tiprack_part = _swap_rack_via_staging(tiprack_part)
            else:
                protocol.pause("TIP REFILL: Replace EMPTY 1000 uL tip rack at D2 with a FULL rack (lid OFF), then Resume.")
                tiprack_part.reset()
            partial_queue = _build_partial_tip_queue(tiprack_part, rem_samples)

    def pick_8ch(mode: str) -> protocol_api.Well:
        nonlocal tips_used, last_pick
        ensure_layout(mode)
        reserve(mode, 1)
        if mode == "ALL":
            last_pick = full_queue.pop(0)[1]
            tips_used += 8
        else:
            last_pick = partial_queue.pop(0)
            tips_used += rem_samples
        p8.pick_up_tip(last_pick)
        return last_pick

    def park_tip() -> protocol_api.Well:
        assert last_pick is not None
        well = last_pick
        p8.return_tip()
        return well

    def repick(mode: str, well: protocol_api.Well) -> None:
        nonlocal last_pick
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
            elution_plate.rows()[0][idx],
            idx,
        ))
    if rem_samples > 0:
        _, target_row = PARTIAL_NOZZLE_MAP[rem_samples]
        targets.append((
            "PARTIAL",
            plate.rows_by_name()[target_row][full_cols],
            plate.rows_by_name()[target_row][4 + full_cols],
            elution_plate.rows_by_name()[target_row][full_cols],
            full_cols,
        ))

    buf_p1 = res["A1"]
    buf_p2 = res["A2"]
    buf_n3 = res["A3"]
    bind_wells = [res["A4"], res["A5"]]
    bead_well = res["A6"]
    etoh_wells = [res["A7"], res["A8"], res["A9"]]
    elution_buf = res["A10"]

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
        hs.close_labware_latch()  # Always re-close latch so D2 adjacent slot stays collision-free!

    def waste_target(src: protocol_api.Well, total_ul: float, height_mm: float, asp_rate: float = BULK_ASPIRATE_RATE) -> None:
        prev_asp = p8.flow_rate.aspirate
        p8.flow_rate.aspirate = asp_rate
        try:
            remain = total_ul
            while remain > 0:
                amt = min(850.0, remain)
                p8.aspirate(amt, src.bottom(height_mm))
                p8.dispense(amt, waste.top(-4))
                p8.blow_out(waste.top(-4))
                remain -= amt
        finally:
            p8.flow_rate.aspirate = prev_asp

    def dispense_above_all(src_fn, vol: float, well_selector, premix_src: tuple[protocol_api.Well, int, float] | None = None) -> None:
        for mode in ("ALL", "PARTIAL"):
            group = [t for t in targets if t[0] == mode]
            if not group:
                continue
            pick_8ch(mode)
            if premix_src is not None:
                mix_well(premix_src[0], premix_src[1], premix_src[2], MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
            for t in group:
                src = src_fn(t[4])
                dst = well_selector(t)
                p8.aspirate(vol, src.bottom(RES_ASPIRATE_MM))
                p8.dispense(vol, dst.top(-3))
                p8.blow_out(dst.top(-3))
            drop_8ch()

    mode_desc = f"{full_cols}x8ch" + (f" + 1x{rem_samples}ch(partial)" if rem_samples > 0 else "")
    protocol.pause(
        f"[BioFACT DaBead v1 Fast 8ch | {p.batch_mode} | {n_samples} samples ({mode_desc})] "
        "VERIFY: (1) A2, B1, B3 EMPTY; (2) A1, A3, D2 1000uL tip-rack lids REMOVED; "
        "(3) D1 Heater-Shaker (+96 Deep-Well adapter), C1 MagBlock, B2 Waste, C2 pellets, C3 Reagents A1-A10, C4 Elution Plate, D3 Trash."
    )

    # Step 1: P1 Resuspension
    for mode, crude, _, _, _ in targets:
        pick_8ch(mode)
        p8.aspirate(P1_UL, buf_p1.bottom(RES_ASPIRATE_MM))
        p8.dispense(P1_UL, crude.bottom(2.0))
        mix_well(crude, 6, 160, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
        drop_8ch()

    # Step 2: P2 Lysis (D1 Heater-Shaker)
    if p.use_heater_shaker and hs is not None:
        dispense_above_all(lambda _: buf_p2, P2_UL, lambda t: t[1])
        shake_plate("C2", p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "DaBead P2 gentle lysis shake on D1")
    else:
        for mode, crude, _, _, _ in targets:
            pick_8ch(mode)
            p8.aspirate(P2_UL, buf_p2.bottom(RES_ASPIRATE_MM))
            p8.dispense(P2_UL, crude.top(-3))
            mix_well(crude, 5, 250, GENTLE_ASPIRATE_RATE, GENTLE_DISPENSE_RATE, z_mm=2.0)
            drop_8ch()
        protocol.delay(seconds=45, msg="DaBead lysis incubation")

    # Step 3: N3 Neutralization (D1 Heater-Shaker -> C1)
    if p.use_heater_shaker and hs is not None:
        dispense_above_all(lambda _: buf_n3, N3_UL, lambda t: t[1])
        shake_plate(mag, p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "DaBead N3 neutralization shake on D1 -> C1")
    else:
        for mode, crude, _, _, _ in targets:
            pick_8ch(mode)
            p8.aspirate(N3_UL, buf_n3.bottom(RES_ASPIRATE_MM))
            p8.dispense(N3_UL, crude.top(-3))
            mix_well(crude, 5, 350, GENTLE_ASPIRATE_RATE, GENTLE_DISPENSE_RATE, z_mm=2.0)
            drop_8ch()
        protocol.move_labware(plate, mag, use_gripper=True)

    # Step 4: Cleared lysate transfer
    protocol.delay(minutes=DEBRIS_SETTLE_MIN, msg="Debris clearing on C1")
    for mode, crude, clean, _, _ in targets:
        pick_8ch(mode)
        p8.aspirate(CLEAR_TRANSFER_UL, crude.bottom(CLEAR_HEIGHT_MM))
        p8.dispense(CLEAR_TRANSFER_UL, clean.top(-3))
        p8.blow_out(clean.top(-3))
        drop_8ch()

    protocol.move_labware(plate, "C2", use_gripper=True)

    # Step 5: Binding Buffer + DaBead (D1 Heater-Shaker)
    dispense_above_all(lambda col_idx: bind_wells[min(1, col_idx // 2)], BIND_BUFFER_UL, lambda t: t[2])
    dispense_above_all(lambda _: bead_well, DABEAD_UL, lambda t: t[2], premix_src=(bead_well, 6, 120))

    if full_cols:
        reserve("ALL", full_cols + 2)

    if p.use_heater_shaker and hs is not None:
        shake_plate(mag, BIND_SHAKE_RPM, BIND_SHAKE_SEC, "DaBead DNA binding fast shake on D1 -> C1")
    else:
        for mode, _, clean, _, _ in targets:
            pick_8ch(mode)
            mix_well(clean, 8, 700, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
            drop_8ch()
        protocol.move_labware(plate, mag, use_gripper=True)

    protocol.delay(minutes=BIND_MAG_MIN, msg="DaBead DNA binding collection on C1")
    parked_waste: dict[int, protocol_api.Well] = {}
    for i, (mode, _, clean, _, _) in enumerate(targets):
        pick_8ch(mode)
        waste_target(clean, BIND_DISCARD_UL, BULK_WASTE_HEIGHT_MM)
        if mode == "ALL":
            parked_waste[i] = park_tip()
        else:
            drop_8ch()

    # Step 6 & 7: 80% EtOH Wash x2 (Contactless + D1 Shaking)
    parked_etoh_all: protocol_api.Well | None = None
    for wash_num in (1, 2):
        protocol.move_labware(plate, "C2", use_gripper=True)
        for mode in ("ALL", "PARTIAL"):
            group = [t for t in targets if t[0] == mode]
            if not group:
                continue
            if mode == "ALL":
                if wash_num == 1:
                    pick_8ch("ALL")
                else:
                    assert parked_etoh_all is not None
                    repick("ALL", parked_etoh_all)
            else:
                pick_8ch("PARTIAL")
            for t in group:
                clean = t[2]
                col_idx = t[4]
                etoh_src = etoh_wells[min(len(etoh_wells) - 1, (wash_num - 1) + (col_idx // 2))]
                for _ in range(2):
                    p8.aspirate(ETOH_SPLIT_UL, etoh_src.bottom(RES_ASPIRATE_MM))
                    p8.air_gap(ETOH_AIR_GAP_UL)
                    p8.dispense(ETOH_SPLIT_UL + ETOH_AIR_GAP_UL, clean.top(-3))
                    p8.blow_out(clean.top(-3))
            if mode == "ALL":
                if wash_num == 1:
                    parked_etoh_all = park_tip()
                else:
                    drop_8ch()
            # PARTIAL keeps clean EtOH tip attached on p8 to discard right after settling!

        if p.use_heater_shaker and hs is not None:
            shake_plate(mag, ETOH_SHAKE_RPM, ETOH_SHAKE_SEC, f"DaBead 80% EtOH Wash #{wash_num} shake on D1 -> C1")
        else:
            protocol.move_labware(plate, mag, use_gripper=True)

        # Start non-blocking 56C preheat AFTER EtOH Wash #2 leaves D1
        if wash_num == 2 and p.use_heater_shaker and hs is not None:
            hs.set_target_temperature(56)

        protocol.delay(minutes=ETOH_MAG_MIN, msg=f"DaBead 80% EtOH wash #{wash_num} settling")
        for i, (mode, _, clean, _, _) in reversed(list(enumerate(targets))):
            if mode == "PARTIAL":
                waste_target(clean, ETOH_DISCARD_UL, BULK_WASTE_HEIGHT_MM)
                drop_8ch()
            else:
                repick("ALL", parked_waste[i])
                waste_target(clean, ETOH_DISCARD_UL, BULK_WASTE_HEIGHT_MM)
                if wash_num == 1:
                    parked_waste[i] = park_tip()
                else:
                    drop_8ch()

    # Fresh clean tip for final ultra-slow 25 uL residual ethanol removal
    protocol.delay(seconds=20, msg="Wall drainage before ultra-slow residual removal")
    for mode, _, clean, _, _ in targets:
        pick_8ch(mode)
        waste_target(clean, RESIDUAL_REMOVE_UL, LOW_VOL_HEIGHT_MM, asp_rate=LOW_VOL_ASPIRATE_RATE)
        drop_8ch()

    if p.air_dry_minutes > 0:
        protocol.delay(minutes=p.air_dry_minutes, msg=f"Air-drying DaBeads ({p.air_dry_minutes} min)")

    # Step 8: Elution (56C on D1 Heater-Shaker or RT)
    protocol.move_labware(plate, "C2", use_gripper=True)
    for mode, _, clean, _, _ in targets:
        pick_8ch(mode)
        p8.aspirate(elution_add_ul, elution_buf.bottom(RES_ASPIRATE_MM))
        p8.dispense(elution_add_ul, clean.bottom(1.0))
        mix_well(clean, 6, max(10, int(elution_add_ul * 0.7)), LOW_VOL_ASPIRATE_RATE * 2, LOW_VOL_DISPENSE_RATE * 2, z_mm=0.8)
        drop_8ch()

    if p.use_heater_shaker and hs is not None and hs_adapter is not None:
        hs.open_labware_latch()
        protocol.move_labware(plate, hs_adapter, use_gripper=True)
        hs.close_labware_latch()
        hs.wait_for_temperature()
        hs.set_and_wait_for_shake_speed(ELUTION_SHAKE_RPM)
        protocol.delay(minutes=ELUTION_HEAT_MIN, msg="DaBead 56C elution shake on D1")
        hs.deactivate_shaker()
        hs.deactivate_heater()
        hs.open_labware_latch()
        protocol.move_labware(plate, mag, use_gripper=True)
        hs.close_labware_latch()
    else:
        protocol.delay(minutes=2.0, msg="DaBead RT elution incubation")
        protocol.move_labware(plate, mag, use_gripper=True)

    protocol.delay(minutes=ELUTION_MAG_MIN, msg="Final DaBead magnetic separation")

    # Step 9: Auto-move Elution Plate C4 -> C2 & Ultra-Low-Speed Sterile Recovery
    protocol.move_labware(elution_plate, "C2", use_gripper=True)
    for mode, _, clean, out_well, _ in targets:
        prev = (p8.flow_rate.aspirate, p8.flow_rate.dispense)
        p8.flow_rate.aspirate = LOW_VOL_ASPIRATE_RATE
        p8.flow_rate.dispense = LOW_VOL_DISPENSE_RATE
        try:
            pick_8ch(mode)
            p8.aspirate(elution_recovery_ul, clean.bottom(LOW_VOL_HEIGHT_MM).move(Point(x=0, y=0, z=0)))
            p8.dispense(elution_recovery_ul, out_well.bottom(1.0))
            p8.blow_out(out_well.top(-2))
            drop_8ch()
        finally:
            p8.flow_rate.aspirate, p8.flow_rate.dispense = prev

    protocol.comment(
        f"DONE [BioFACT DaBead v1 Fast 8ch | {p.batch_mode} | {n_samples} samples ({mode_desc})]: "
        f"Eluates in C2 ({elution_recovery_ul} uL). Total tips used: {tips_used}x 1000uL."
    )
