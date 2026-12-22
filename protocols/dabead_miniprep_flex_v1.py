"""BioFACT DaBead™ Plasmid Miniprep — Opentrons Flex v1 (Hybrid 8ch + 1ch).

Automatic Pipette Optimization by Sample Count (supports 2, 4, 6, 8, 10, 12, 14, 16 ... 32):
- Full 8-sample columns (N // 8) -> Right 8-channel pipette (parallel high-speed).
- Remainder samples (N % 8: e.g. 2, 4, 6) -> Left 1-channel pipette (exact N tips on C3 / A1 right-side,
  ZERO wasted tips, ZERO wasted reagents, ZERO partial-nozzle bounds errors).

Deck layout (identical to MagListo v27):
- A1: 200 uL Filter Tip Rack (Cols 1-8 for 8ch, Cols 12->9 for 1ch)
- A2, A3: 1000 uL Filter Tip Racks (8ch active)
- C3: 1000 uL Filter Tip Rack (1ch dedicated for remainder 2/4/6 samples, or 8ch overflow)
- A4, B4: 1000 uL Staging Area spares; C4: empty Gripper swap slot
- B1: Heater-Shaker Module GEN1 + opentrons_96_deep_well_adapter
- B2: 12-well Reagent Reservoir (A1=P1, A2=P2, A3=N3, A4-A5=Binding, A6=DaBead, A7-A9=80% EtOH, A10=Elution/DW)
- B3: Liquid Waste Reservoir
- C1: Magnetic Block GEN1
- C2: Working 96 Deep-Well Plate (Cols 1-4 crude, Cols 5-8 clean)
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
    "protocolName": "BioFACT DaBead Miniprep Flex v1 | Hybrid 8ch+1ch (2-32 samples)",
    "author": "LDM-lab-KUmed Automation",
    "description": (
        "Hybrid 8ch+1ch BioFACT DaBead Magnetic Bead Plasmid Miniprep for Opentrons Flex. "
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

BULK_ASPIRATE_RATE = 180
BULK_DISPENSE_RATE = 280
GENTLE_ASPIRATE_RATE = 50
GENTLE_DISPENSE_RATE = 80
MIX_ASPIRATE_RATE = 220
MIX_DISPENSE_RATE = 320
LOW_VOL_ASPIRATE_RATE = 25
LOW_VOL_DISPENSE_RATE = 40

RES_ASPIRATE_MM = 0.8
BULK_WASTE_HEIGHT_MM = 3.5
CLEAR_HEIGHT_MM = 2.0
LOW_VOL_HEIGHT_MM = 0.8

LYSIS_SHAKE_SEC = 30
DEBRIS_SETTLE_MIN = 3.0
BIND_MAG_MIN = 2.5
ETOH_MAG_MIN = 1.5
ELUTION_HEAT_MIN = 2.0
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
        description="Use B1 Heater-Shaker for gentle lysis shake and 56C elution.",
        default=True,
    )
    parameters.add_int(
        variable_name="lysis_shake_rpm",
        display_name="Lysis Shake RPM",
        description="Gentle RPM (default 1000) to avoid gDNA shearing.",
        default=1000,
        minimum=400,
        maximum=1800,
        unit="rpm",
    )
    parameters.add_float(
        variable_name="air_dry_minutes",
        display_name="Ethanol Air-Dry Time",
        description="Air-dry duration on Magnetic Block after final EtOH wash.",
        default=3.0,
        minimum=0.0,
        maximum=10.0,
        unit="min",
    )
    parameters.add_bool(
        variable_name="wet_run_confirmed",
        display_name="Wet Run Safety Confirmed",
        description="Toggle ON after physical deck/tip-lid/kit-insert verification.",
        default=False,
    )


def run(protocol: protocol_api.ProtocolContext) -> None:
    p = protocol.params

    if not protocol.is_simulating() and not p.wet_run_confirmed:
        raise RuntimeError(
            "SAFETY LOCK: Verify BioFACT DaBead buffer volumes, tip-rack lids removed, "
            "and deck configuration (B1 HS, C1 MagBlock, D1 TempMod, D2 Elution, D3 Trash) "
            "before setting wet_run_confirmed=True."
        )

    n_samples = int(p.sample_count)
    full_cols = n_samples // 8
    rem_samples = n_samples % 8
    if math.ceil(n_samples / 8) > 4:
        raise ValueError("DaBead Flex v1 supports 1 to 32 samples (4 columns).")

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

    res = protocol.load_labware(REAGENT_RES_LABWARE, "B2", label="DaBead Reagent Reservoir (12-well)")
    waste = protocol.load_labware(WASTE_RES_LABWARE, "B3", label="Liquid Waste")["A1"]
    plate = protocol.load_labware(DEEP_WELL_LABWARE, "C2", label="DaBead Working Deep-Well Plate")
    elution_plate = protocol.load_labware(ELUTION_PLATE_LABWARE, "D2", label="Elution Output Plate (96-well)")

    p1 = protocol.load_instrument("flex_1channel_1000", "left")
    p8 = protocol.load_instrument("flex_8channel_1000", "right")
    for pip in (p1, p8):
        pip.flow_rate.aspirate = BULK_ASPIRATE_RATE
        pip.flow_rate.dispense = BULK_DISPENSE_RATE

    active_8ch_racks = [tiprack_1000_1, tiprack_1000_2] + ([tiprack_1000_3] if rem_samples == 0 else [])
    staging_racks = [(staging_1000_1, "A4"), (staging_1000_2, "B4")]
    empty_swap_slot = "C4"

    q8_1000 = [w for r in active_8ch_racks for w in r.rows()[0]]
    q8_200 = list(tiprack_200.rows()[0] if rem_samples == 0 else tiprack_200.rows()[0][:8])
    q1_1000 = [w for col in tiprack_1000_3.columns() for w in col] if rem_samples > 0 else []
    q1_200 = [w for col in reversed(tiprack_200.columns()[8:]) for w in col]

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

    crude_8 = [plate.rows()[0][i] for i in range(0, full_cols)]
    clean_8 = [plate.rows()[0][i] for i in range(4, 4 + full_cols)]
    out_8 = [elution_plate.rows()[0][i] for i in range(0, full_cols)]

    crude_1 = plate.columns()[full_cols][:rem_samples] if rem_samples > 0 else []
    clean_1 = plate.columns()[4 + full_cols][:rem_samples] if rem_samples > 0 else []
    out_1 = elution_plate.columns()[full_cols][:rem_samples] if rem_samples > 0 else []

    targets: list[tuple[protocol_api.InstrumentContext, protocol_api.Well, protocol_api.Well, protocol_api.Well, int]] = []
    for idx in range(full_cols):
        targets.append((p8, crude_8[idx], clean_8[idx], out_8[idx], idx))
    for w_crude, w_clean, w_out in zip(crude_1, clean_1, out_1):
        targets.append((p1, w_crude, w_clean, w_out, full_cols))

    buf_p1 = res["A1"]
    buf_p2 = res["A2"]
    buf_n3 = res["A3"]
    bind_wells = [res["A4"], res["A5"]]
    bead_well = res["A6"]
    etoh_wells = [res["A7"], res["A8"], res["A9"]]
    elution_buf = res["A10"]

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
        asp_rate: float = BULK_ASPIRATE_RATE,
    ) -> None:
        prev_asp = pip.flow_rate.aspirate
        pip.flow_rate.aspirate = asp_rate
        try:
            remain = total_ul
            while remain > 0:
                amt = min(800.0, remain)
                pip.aspirate(amt, src.bottom(height_mm))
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
        premix_src: tuple[protocol_api.Well, int, float] | None = None,
    ) -> None:
        for pip_type in (p8, p1):
            group = [t for t in targets if t[0] is pip_type]
            if not group:
                continue
            pick_tip(pip_type, tip_size)
            if premix_src is not None:
                mix_well(pip_type, premix_src[0], premix_src[1], premix_src[2], MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
            for t in group:
                src = src_fn(t[4])
                dst = well_selector(t)
                pip_type.aspirate(vol, src.bottom(RES_ASPIRATE_MM))
                pip_type.dispense(vol, dst.top(-3))
                pip_type.blow_out(dst.top(-3))
            drop_tip(pip_type)

    mode_desc = f"{full_cols}x8ch + {rem_samples}x1ch"
    protocol.pause(
        f"[BioFACT DaBead v1 Hybrid | {p.batch_mode} | {n_samples} samples ({mode_desc})] "
        "VERIFY: (1) Tip-rack lids removed on A1/A2/A3/C3/A4/B4 (C4 empty); "
        "(2) C2 pellets loaded column-major; (3) B2 reservoir A1-A10 filled; "
        "(4) B1 HS, B3 Waste, C1 MagBlock, D2 Elution Plate, D3 Trash."
    )

    # Step 1: P1 Resuspension
    for pip, crude, _, _, _ in targets:
        pick_tip(pip, 1000)
        pip.aspirate(P1_UL, buf_p1.bottom(RES_ASPIRATE_MM))
        pip.dispense(P1_UL, crude.bottom(2.0))
        mix_well(pip, crude, 6, 160, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
        drop_tip(pip)

    # Step 2: P2 Lysis
    if p.use_heater_shaker and hs is not None:
        dispense_above_all(lambda _: buf_p2, P2_UL, 1000, lambda t: t[1])
        shake_plate("C2", p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "DaBead P2 gentle lysis shake")
    else:
        for pip, crude, _, _, _ in targets:
            pick_tip(pip, 1000)
            pip.aspirate(P2_UL, buf_p2.bottom(RES_ASPIRATE_MM))
            pip.dispense(P2_UL, crude.top(-3))
            mix_well(pip, crude, 5, 250, GENTLE_ASPIRATE_RATE, GENTLE_DISPENSE_RATE, z_mm=2.0)
            drop_tip(pip)
        protocol.delay(seconds=45, msg="DaBead lysis incubation")

    # Step 3: N3 Neutralization
    if p.use_heater_shaker and hs is not None:
        dispense_above_all(lambda _: buf_n3, N3_UL, 1000, lambda t: t[1])
        shake_plate(mag, p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "DaBead N3 neutralization shake -> C1")
    else:
        for pip, crude, _, _, _ in targets:
            pick_tip(pip, 1000)
            pip.aspirate(N3_UL, buf_n3.bottom(RES_ASPIRATE_MM))
            pip.dispense(N3_UL, crude.top(-3))
            mix_well(pip, crude, 5, 350, GENTLE_ASPIRATE_RATE, GENTLE_DISPENSE_RATE, z_mm=2.0)
            drop_tip(pip)
        protocol.move_labware(plate, mag, use_gripper=True)

    # Step 4: Cleared lysate transfer
    protocol.delay(minutes=DEBRIS_SETTLE_MIN, msg="Debris clearing on C1")
    for pip, crude, clean, _, _ in targets:
        pick_tip(pip, 1000)
        pip.aspirate(CLEAR_TRANSFER_UL, crude.bottom(CLEAR_HEIGHT_MM))
        pip.dispense(CLEAR_TRANSFER_UL, clean.top(-3))
        pip.blow_out(clean.top(-3))
        drop_tip(pip)

    protocol.move_labware(plate, "C2", use_gripper=True)

    # Step 5: Binding Buffer + DaBead
    dispense_above_all(lambda col_idx: bind_wells[min(1, col_idx // 2)], BIND_BUFFER_UL, 1000, lambda t: t[2])
    dispense_above_all(
        lambda _: bead_well,
        DABEAD_UL,
        200,
        lambda t: t[2],
        premix_src=(bead_well, 8, 120),
    )

    for pip, _, clean, _, _ in targets:
        pick_tip(pip, 1000)
        mix_well(pip, clean, 10, 700, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
        drop_tip(pip)

    protocol.move_labware(plate, mag, use_gripper=True)
    protocol.delay(minutes=BIND_MAG_MIN, msg="DaBead DNA binding collection on C1")
    for pip, _, clean, _, _ in targets:
        pick_tip(pip, 1000)
        waste_target(pip, clean, BIND_DISCARD_UL, BULK_WASTE_HEIGHT_MM)
        drop_tip(pip)

    if p.use_heater_shaker and hs is not None:
        hs.set_target_temperature(56)

    # Step 6 & 7: 80% EtOH Wash x2
    for wash_num in (1, 2):
        protocol.move_labware(plate, "C2", use_gripper=True)
        for pip, _, clean, _, col_idx in targets:
            etoh_src = etoh_wells[min(len(etoh_wells) - 1, (wash_num - 1) + (col_idx // 2))]
            pick_tip(pip, 1000)
            for _ in range(2):
                pip.aspirate(ETOH_SPLIT_UL, etoh_src.bottom(RES_ASPIRATE_MM))
                pip.air_gap(ETOH_AIR_GAP_UL)
                pip.dispense(ETOH_SPLIT_UL + ETOH_AIR_GAP_UL, clean.top(-3))
                pip.blow_out(clean.top(-3))
            mix_well(pip, clean, 8, 600, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
            drop_tip(pip)

        protocol.move_labware(plate, mag, use_gripper=True)
        protocol.delay(minutes=ETOH_MAG_MIN, msg=f"DaBead 80% EtOH wash #{wash_num} settling")
        for pip, _, clean, _, _ in targets:
            pick_tip(pip, 1000)
            waste_target(pip, clean, ETOH_DISCARD_UL, BULK_WASTE_HEIGHT_MM)
            if wash_num == 2:
                protocol.delay(seconds=30, msg="Wall drainage before residual removal")
                waste_target(pip, clean, RESIDUAL_REMOVE_UL, LOW_VOL_HEIGHT_MM, asp_rate=LOW_VOL_ASPIRATE_RATE)
            drop_tip(pip)

    if p.air_dry_minutes > 0:
        protocol.delay(minutes=p.air_dry_minutes, msg=f"Air-drying DaBeads ({p.air_dry_minutes} min)")

    # Step 8: Elution (56C on B1 or RT)
    protocol.move_labware(plate, "C2", use_gripper=True)
    for pip, _, clean, _, _ in targets:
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
        hs.set_and_wait_for_shake_speed(1000)
        protocol.delay(minutes=ELUTION_HEAT_MIN, msg="DaBead 56C elution shake")
        hs.deactivate_shaker()
        hs.deactivate_heater()
        hs.open_labware_latch()
        protocol.move_labware(plate, mag, use_gripper=True)
    else:
        protocol.delay(minutes=2.0, msg="DaBead RT elution incubation")
        protocol.move_labware(plate, mag, use_gripper=True)

    protocol.delay(minutes=ELUTION_MAG_MIN, msg="Final DaBead magnetic separation")

    # Step 9: Ultra-low-speed recovery
    for pip, _, clean, out_well, _ in targets:
        prev = (pip.flow_rate.aspirate, pip.flow_rate.dispense)
        pip.flow_rate.aspirate = LOW_VOL_ASPIRATE_RATE
        pip.flow_rate.dispense = LOW_VOL_DISPENSE_RATE
        try:
            pick_tip(pip, 200)
            pip.aspirate(elution_recovery_ul, clean.bottom(LOW_VOL_HEIGHT_MM).move(Point(x=0, y=0, z=0)))
            pip.dispense(elution_recovery_ul, out_well.bottom(1.0))
            pip.blow_out(out_well.top(-2))
            drop_tip(pip)
        finally:
            pip.flow_rate.aspirate, pip.flow_rate.dispense = prev

    protocol.comment(
        f"DONE [BioFACT DaBead v1 Hybrid | {p.batch_mode} | {n_samples} samples ({mode_desc})]: "
        f"Eluates in D2 ({elution_recovery_ul} uL). "
        f"Tips used: {tips_used['1000']}x 1000uL + {tips_used['200']}x 200uL."
    )
