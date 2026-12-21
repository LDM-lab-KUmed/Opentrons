"""BioFACT DaBead™ Plasmid Miniprep — Opentrons Flex v1 (Optimized 8-channel + Heater-Shaker).

IMPORTANT:
This is an Opentrons Flex automation draft structured for the BioFACT DaBead™ Magnetic Bead
Plasmid Miniprep workflow on the lab's standard Flex deck. Before wet runs, verify exact
kit-lot buffer volumes (Resuspension / Lysis / Neutralization / Binding + DaBead / Wash / Elution)
against your BioFACT DaBead manual and run a water test + NanoDrop/gel comparison.

Deck layout (identical to MagListo v27 so operators never move modules between kits):
- A1: 200 uL Filter Tip Rack
- A2, A3, C3: 1000 uL Filter Tip Racks (active)
- A4, B4: 1000 uL Filter Tip Racks (Staging Area spares); C4: empty Gripper swap slot
- B1: Heater-Shaker Module GEN1 + opentrons_96_deep_well_adapter
- B2: 12-well Reagent Reservoir (nest_12_reservoir_15ml)
      A1=Buffer P1(+RNase A), A2=Buffer P2(Lysis), A3=Buffer N3/P3(Neutralization),
      A4-A5=Binding Buffer, A6=DaBead Magnetic Beads, A7-A9=80% EtOH Wash, A10=Elution Buffer/DW
- B3: Liquid Waste Reservoir (nest_1_reservoir_195ml)
- C1: Magnetic Block GEN1
- C2: Working 96 Deep-Well Plate (Cols 1-4 crude lysate, Cols 5-8 clean binding/wash/elution)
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
    "protocolName": "BioFACT DaBead Miniprep Flex v1 | Heater-Shaker + 8ch (1-32 samples)",
    "author": "LDM-lab-KUmed Automation",
    "description": (
        "BioFACT DaBead Magnetic Bead Plasmid Miniprep for Opentrons Flex "
        "(B1 Heater-Shaker, C1 MagBlock GEN1, D1 TempMod GEN2, D3 Trash, A4-C4 Staging, Gripper). "
        "Cols 1-4 crude -> Cols 5-8 clean binding/wash/elution -> D2 96-well elution plate."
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

# Volumes (uL) — adjust to match exact BioFACT DaBead kit lot insert if needed
P1_UL = 200
P2_UL = 200
N3_UL = 300
CLEAR_TRANSFER_UL = 600
BIND_BUFFER_UL = 400
DABEAD_UL = 30
BIND_DISCARD_UL = 980
ETOH_SPLIT_UL = 400       # 400 uL x 2 = 800 uL per wash (with air gap)
ETOH_AIR_GAP_UL = 20
ETOH_DISCARD_UL = 820
RESIDUAL_REMOVE_UL = 25

# Flow rates (uL/s)
BULK_ASPIRATE_RATE = 180
BULK_DISPENSE_RATE = 280
GENTLE_ASPIRATE_RATE = 50
GENTLE_DISPENSE_RATE = 80
MIX_ASPIRATE_RATE = 220
MIX_DISPENSE_RATE = 320
LOW_VOL_ASPIRATE_RATE = 25
LOW_VOL_DISPENSE_RATE = 40

# Heights (mm)
RES_ASPIRATE_MM = 0.8
BULK_WASTE_HEIGHT_MM = 3.5
CLEAR_HEIGHT_MM = 2.0
LOW_VOL_HEIGHT_MM = 0.8

# Timings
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

    num_cols = math.ceil(p.sample_count / 8)
    if not (1 <= num_cols <= 4):
        raise ValueError("DaBead Flex v1 supports 1 to 32 samples (1 to 4 columns).")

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

    _p1000_1ch = protocol.load_instrument("flex_1channel_1000", "left", tip_racks=[tiprack_200, tiprack_1000_1])
    p1000_8ch = protocol.load_instrument(
        "flex_8channel_1000",
        "right",
        tip_racks=[tiprack_1000_1, tiprack_1000_2, tiprack_1000_3],
    )
    p1000_8ch.flow_rate.aspirate = BULK_ASPIRATE_RATE
    p1000_8ch.flow_rate.dispense = BULK_DISPENSE_RATE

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
                raise RuntimeError("Out of 1000 uL tip racks.")
            next_rack, next_origin = staging_racks.pop(0)
            old_rack = active_1000_racks[0]
            protocol.move_labware(old_rack, empty_swap_slot, use_gripper=True)
            protocol.move_labware(next_rack, "A2", use_gripper=True)
            empty_swap_slot = next_origin
            active_1000_racks[0] = next_rack
            tip_1000_queue = list(next_rack.rows()[0])
        p1000_8ch.pick_up_tip(tip_1000_queue.pop(0))
        used_tips_1000 += 8

    def pick_200_tip() -> None:
        nonlocal used_tips_200
        if not tip_200_queue:
            raise RuntimeError("Out of 200 uL filter tips.")
        p1000_8ch.pick_up_tip(tip_200_queue.pop(0))
        used_tips_200 += 8

    def drop_tip() -> None:
        if p1000_8ch.has_tip:
            p1000_8ch.drop_tip(trash)

    # Reservoir wells (B2)
    buf_p1 = res["A1"]
    buf_p2 = res["A2"]
    buf_n3 = res["A3"]
    bind_wells = [res["A4"], res["A5"]]
    bead_well = res["A6"]
    etoh_wells = [res["A7"], res["A8"], res["A9"]]
    elution_buf = res["A10"]

    crude_cols = [plate.rows()[0][i] for i in range(0, num_cols)]         # Cols 1..num_cols
    clean_cols = [plate.rows()[0][i] for i in range(4, 4 + num_cols)]     # Cols 5..4+num_cols
    output_cols = [elution_plate.rows()[0][i] for i in range(0, num_cols)]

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

    def waste_column(src: protocol_api.Well, total_ul: float, height_mm: float, asp_rate: float = BULK_ASPIRATE_RATE) -> None:
        prev_asp = p1000_8ch.flow_rate.aspirate
        p1000_8ch.flow_rate.aspirate = asp_rate
        try:
            remain = total_ul
            while remain > 0:
                amt = min(800.0, remain)
                p1000_8ch.aspirate(amt, src.bottom(height_mm))
                p1000_8ch.dispense(amt, waste.top(-4))
                p1000_8ch.blow_out(waste.top(-4))
                remain -= amt
        finally:
            p1000_8ch.flow_rate.aspirate = prev_asp

    protocol.pause(
        f"[BioFACT DaBead v1 | {p.batch_mode} | {p.sample_count} samples ({num_cols} col)] "
        "VERIFY BEFORE START: "
        "(1) Tip-rack lids REMOVED on A1/A2/A3/C3/A4/B4 (C4 empty); "
        "(2) C2 Deep-Well Plate Cols 1-4 contain bacterial pellets; "
        "(3) B2 reservoir: A1 P1(+RNase A), A2 P2, A3 N3/P3, A4-A5 Binding Buffer, A6 DaBead, A7-A9 80% EtOH, A10 Elution/DW; "
        "(4) B1 Heater-Shaker, B3 empty Waste, C1 MagBlock, D2 clean 96-well Elution Plate."
    )

    # Step 1: P1 Resuspension
    for col in crude_cols:
        pick_1000_tip()
        p1000_8ch.aspirate(P1_UL, buf_p1.bottom(RES_ASPIRATE_MM))
        p1000_8ch.dispense(P1_UL, col.bottom(2.0))
        mix_well(col, 6, 160, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
        drop_tip()

    # Step 2: P2 Alkaline Lysis
    if p.use_heater_shaker and hs is not None:
        pick_1000_tip()
        for col in crude_cols:
            p1000_8ch.aspirate(P2_UL, buf_p2.bottom(RES_ASPIRATE_MM))
            p1000_8ch.dispense(P2_UL, col.top(-3))
            p1000_8ch.blow_out(col.top(-3))
        drop_tip()
        shake_plate("C2", p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "DaBead P2 gentle lysis shake")
    else:
        for col in crude_cols:
            pick_1000_tip()
            p1000_8ch.aspirate(P2_UL, buf_p2.bottom(RES_ASPIRATE_MM))
            p1000_8ch.dispense(P2_UL, col.top(-3))
            mix_well(col, 5, 250, GENTLE_ASPIRATE_RATE, GENTLE_DISPENSE_RATE, z_mm=2.0)
            drop_tip()
        protocol.delay(seconds=45, msg="DaBead lysis incubation")

    # Step 3: N3 Neutralization
    if p.use_heater_shaker and hs is not None:
        pick_1000_tip()
        for col in crude_cols:
            p1000_8ch.aspirate(N3_UL, buf_n3.bottom(RES_ASPIRATE_MM))
            p1000_8ch.dispense(N3_UL, col.top(-3))
            p1000_8ch.blow_out(col.top(-3))
        drop_tip()
        shake_plate(mag, p.lysis_shake_rpm, LYSIS_SHAKE_SEC, "DaBead N3 neutralization shake")
    else:
        for col in crude_cols:
            pick_1000_tip()
            p1000_8ch.aspirate(N3_UL, buf_n3.bottom(RES_ASPIRATE_MM))
            p1000_8ch.dispense(N3_UL, col.top(-3))
            mix_well(col, 5, 350, GENTLE_ASPIRATE_RATE, GENTLE_DISPENSE_RATE, z_mm=2.0)
            drop_tip()
        protocol.move_labware(plate, mag, use_gripper=True)

    # Step 4: Debris settling & cleared lysate transfer (if manual spin is required by kit, pause here)
    protocol.delay(minutes=DEBRIS_SETTLE_MIN, msg="Debris clearing on C1")
    for src, dst in zip(crude_cols, clean_cols):
        pick_1000_tip()
        p1000_8ch.aspirate(CLEAR_TRANSFER_UL, src.bottom(CLEAR_HEIGHT_MM))
        p1000_8ch.dispense(CLEAR_TRANSFER_UL, dst.top(-3))
        p1000_8ch.blow_out(dst.top(-3))
        drop_tip()

    protocol.move_labware(plate, "C2", use_gripper=True)

    # Step 5: Binding Buffer + DaBead Magnetic Beads
    pick_1000_tip()
    for idx, col in enumerate(clean_cols):
        p1000_8ch.aspirate(BIND_BUFFER_UL, bind_wells[idx // 2].bottom(RES_ASPIRATE_MM))
        p1000_8ch.dispense(BIND_BUFFER_UL, col.top(-3))
        p1000_8ch.blow_out(col.top(-3))
    drop_tip()

    pick_200_tip()
    mix_well(bead_well, 8, 120, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=1.5)
    for col in clean_cols:
        p1000_8ch.aspirate(DABEAD_UL, bead_well.bottom(RES_ASPIRATE_MM))
        p1000_8ch.dispense(DABEAD_UL, col.top(-3))
        p1000_8ch.blow_out(col.top(-3))
    drop_tip()

    for col in clean_cols:
        pick_1000_tip()
        mix_well(col, 10, 700, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
        drop_tip()

    protocol.move_labware(plate, mag, use_gripper=True)
    protocol.delay(minutes=BIND_MAG_MIN, msg="DaBead DNA binding collection on C1")
    for col in clean_cols:
        pick_1000_tip()
        waste_column(col, BIND_DISCARD_UL, BULK_WASTE_HEIGHT_MM)
        drop_tip()

    if p.use_heater_shaker and hs is not None:
        hs.set_target_temperature(56)

    # Step 6 & 7: 80% EtOH Wash x2 (split 400 uL x 2 + air gap)
    for wash_num in (1, 2):
        protocol.move_labware(plate, "C2", use_gripper=True)
        for idx, col in enumerate(clean_cols):
            etoh_src = etoh_wells[min(len(etoh_wells) - 1, (wash_num - 1) + (idx // 2))]
            pick_1000_tip()
            for _ in range(2):
                p1000_8ch.aspirate(ETOH_SPLIT_UL, etoh_src.bottom(RES_ASPIRATE_MM))
                p1000_8ch.air_gap(ETOH_AIR_GAP_UL)
                p1000_8ch.dispense(ETOH_SPLIT_UL + ETOH_AIR_GAP_UL, col.top(-3))
                p1000_8ch.blow_out(col.top(-3))
            mix_well(col, 8, 600, MIX_ASPIRATE_RATE, MIX_DISPENSE_RATE, z_mm=2.0)
            drop_tip()

        protocol.move_labware(plate, mag, use_gripper=True)
        protocol.delay(minutes=ETOH_MAG_MIN, msg=f"DaBead 80% EtOH wash #{wash_num} settling")
        for col in clean_cols:
            pick_1000_tip()
            waste_column(col, ETOH_DISCARD_UL, BULK_WASTE_HEIGHT_MM)
            if wash_num == 2:
                protocol.delay(seconds=30, msg="Wall drainage before residual removal")
                waste_column(col, RESIDUAL_REMOVE_UL, LOW_VOL_HEIGHT_MM, asp_rate=LOW_VOL_ASPIRATE_RATE)
            drop_tip()

    if p.air_dry_minutes > 0:
        protocol.delay(minutes=p.air_dry_minutes, msg=f"Air-drying DaBeads ({p.air_dry_minutes} min)")

    # Step 8: Elution (56C on Heater-Shaker or RT)
    protocol.move_labware(plate, "C2", use_gripper=True)
    for col in clean_cols:
        pick_200_tip()
        p1000_8ch.aspirate(elution_add_ul, elution_buf.bottom(RES_ASPIRATE_MM))
        p1000_8ch.dispense(elution_add_ul, col.bottom(1.0))
        mix_well(col, 10, max(10, int(elution_add_ul * 0.7)), LOW_VOL_ASPIRATE_RATE * 2, LOW_VOL_DISPENSE_RATE * 2, z_mm=0.8)
        drop_tip()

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

    # Step 9: Ultra-low-speed recovery into D2 96-well elution plate
    prev_rates = (p1000_8ch.flow_rate.aspirate, p1000_8ch.flow_rate.dispense)
    p1000_8ch.flow_rate.aspirate = LOW_VOL_ASPIRATE_RATE
    p1000_8ch.flow_rate.dispense = LOW_VOL_DISPENSE_RATE
    try:
        for src, dst in zip(clean_cols, output_cols):
            pick_200_tip()
            p1000_8ch.aspirate(elution_recovery_ul, src.bottom(LOW_VOL_HEIGHT_MM).move(Point(x=0, y=0, z=0)))
            p1000_8ch.dispense(elution_recovery_ul, dst.bottom(1.0))
            p1000_8ch.blow_out(dst.top(-2))
            drop_tip()
    finally:
        p1000_8ch.flow_rate.aspirate, p1000_8ch.flow_rate.dispense = prev_rates

    protocol.comment(
        f"DONE [BioFACT DaBead v1 | {p.batch_mode} | {p.sample_count} samples ({num_cols} cols)]: "
        f"Eluates in D2 Cols 1-{num_cols} (target {elution_recovery_ul} uL). "
        f"Tips used: {used_tips_1000}x 1000uL + {used_tips_200}x 200uL."
    )
