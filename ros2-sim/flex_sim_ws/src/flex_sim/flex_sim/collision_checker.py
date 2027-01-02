"""Opentrons Flex 3D kinematic simulator & real-time collision/overhang checker.

Evaluates every protocol motion segment (retract -> XY transit -> plunge) in 3D space
and detects:
  - MANIFOLD_OVERHANG_COLLISION: 8-channel unused nozzle overhang hitting adjacent slot labware
  - TRANSIT_CLEARANCE_COLLISION: Pipette tip or gripper/carried plate clipping tall deck items
  - LATCH_COLLISION: Moving labware to/from Heater-Shaker while labware latch is closed
  - Z_DECK_LIMIT: Tip or nozzle plunging below deck surface (z < 0 mm)
"""

from __future__ import annotations

import copy
import json
from dataclasses import dataclass, field
from typing import Any, Iterator

from .deck_geometry import (
    AABB,
    EIGHT_CH_PITCH_MM,
    MOUNT_OFFSET_X_MM,
    NOZZLE_ROW_INDEX,
    SLOT_ORIGINS_MM,
    TIP_LENGTH_MM,
    DeckItem,
    expand_target_wells,
    get_item_aabb_mm,
    get_item_origin_mm,
    get_safe_flow_rates_ul_s,
    get_well_liquid_spec,
    get_well_liquid_surface_z_mm,
    get_well_world_mm,
    infer_tip_type,
)
from .protocol_parser import ParsedProtocol, SimAction

GANTRY_MAX_Z_MM = 250.0
SAFE_TRANSIT_MARGIN_MM = 15.0
INTERP_STEP_MM = 18.0


@dataclass
class PipetteState:
    pipette_id: str
    mount: str  # "left" | "right"
    channels: int  # 1 or 8
    has_tip: bool = False
    tip_length_mm: float = 0.0
    tip_type: str = ""
    # Active nozzle range for 8ch (0=A1 north-most .. 7=H1 south-most)
    active_row_start: int = 0
    active_row_end: int = 0
    primary_row: int = 0
    carried_liquid_ul: float = 0.0
    carried_liquid_color: tuple[float, float, float, float] | None = None


@dataclass
class CollisionEvent:
    command_index: int
    command_type: str
    collision_type: str
    severity: str  # "ERROR" | "WARNING"
    moving_part: str
    obstacle_id: str
    obstacle_name: str
    obstacle_slot: str
    detail: str
    overlap_box_mm: AABB | None = None


@dataclass
class BubbleRiskEvent:
    command_index: int
    command_type: str
    risk_type: str  # "AIR_ASPIRATION" | "UNDERWATER_BLOWOUT" | "UNDERWATER_PUSHOUT" | "HIGH_FLOW_CAVITATION" | "HIGH_FLOW_JETTING" | "HIGH_DROP_SPLASH"
    labware_name: str
    slot: str
    well_name: str
    foam_level: float
    detail: str


@dataclass
class SimFrame:
    """Single interpolated 3D kinematic snapshot for ROS 2 publishing & collision checking."""

    command_index: int
    command_type: str
    stage_comment: str
    gantry_x_mm: float
    gantry_y_mm: float
    left_z_mm: float
    right_z_mm: float
    gripper_z_mm: float
    gripper_jaw_open: bool
    carried_labware_id: str | None
    carried_origin_mm: tuple[float, float, float] | None
    active_mount: str  # "left" | "right" | "gripper" | "none"
    left_has_tip: bool
    left_tip_length_mm: float
    right_has_tip: bool
    right_tip_length_mm: float
    right_active_rows: tuple[int, int]
    items_snapshot: dict[str, DeckItem]
    left_tip_liquid_ul: float = 0.0
    left_tip_liquid_color: tuple[float, float, float, float] | None = None
    right_tip_liquid_ul: float = 0.0
    right_tip_liquid_color: tuple[float, float, float, float] | None = None
    new_collisions: list[CollisionEvent] = field(default_factory=list)
    new_bubble_risks: list[BubbleRiskEvent] = field(default_factory=list)


class FlexKinematicSimulator:
    """Steps through a ParsedProtocol, producing interpolated SimFrames and 3D CollisionEvents."""

    def __init__(self, parsed: ParsedProtocol, near_miss_margin_mm: float = 0.0) -> None:
        self.parsed = parsed
        self.near_miss_margin_mm = near_miss_margin_mm
        self.items: dict[str, DeckItem] = copy.deepcopy(parsed.initial_items)
        self.pipettes: dict[str, PipetteState] = {}
        self.mount_to_pip: dict[str, PipetteState] = {}

        for pid, info in parsed.pipettes.items():
            ch = int(info.get("channels", 1))
            ps = PipetteState(
                pipette_id=pid,
                mount=str(info.get("mount", "left")),
                channels=ch,
                active_row_start=0,
                active_row_end=7 if ch == 8 else 0,
                primary_row=0,
            )
            self.pipettes[pid] = ps
            self.mount_to_pip[ps.mount] = ps

        # Gantry initial home pose (mm)
        self.gantry_x_mm = 250.0
        self.gantry_y_mm = 200.0
        self.left_z_mm = GANTRY_MAX_Z_MM
        self.right_z_mm = GANTRY_MAX_Z_MM
        self.gripper_z_mm = GANTRY_MAX_Z_MM
        self.gripper_jaw_open = True
        self.carried_labware_id: str | None = None
        self.current_stage = "Initialized"
        self.collisions: list[CollisionEvent] = []
        self.bubble_risks: list[BubbleRiskEvent] = []
        self._pending_bubble_risks: list[BubbleRiskEvent] = []
        self._reported_pairs: set[tuple[int, str, str]] = set()
        self.last_labware_id: dict[str, str | None] = {
            "left": None,
            "right": None,
            "gripper": None,
        }
        self._preseed_reagent_wells()

    def _preseed_reagent_wells(self) -> None:
        """Pre-fill reagent/source wells (A3 EtOH, C3 reagents, A1 PM1/beads) that are aspirated
        before any dispense if the protocol did not explicitly call load_liquid()."""
        dispensed_before_asp: set[tuple[str, str]] = set()
        for action in self.parsed.actions:
            ctype = action.command_type
            params = action.params
            lw_id = str(params.get("labwareId", ""))
            wname = str(params.get("wellName", ""))
            if not lw_id or not wname or lw_id not in self.items:
                continue
            lw = self.items[lw_id]
            if ctype == "dispense":
                dispensed_before_asp.add((lw_id, wname))
            elif ctype == "aspirate":
                if (lw_id, wname) in dispensed_before_asp:
                    continue
                if wname in lw.well_volumes_ul:
                    continue
                _, _, _, _, _, seed_vol = get_well_liquid_spec(lw, wname)
                if seed_vol > 0.0:
                    lw.well_volumes_ul[wname] = seed_vol
                    lw.well_colors_rgba.setdefault(wname, lw.default_liquid_color_rgba())

    def _deck_max_z_mm(self, exclude_ids: set[str] | None = None) -> float:
        exclude_ids = exclude_ids or set()
        max_z = 60.0
        for iid, item in self.items.items():
            if iid in exclude_ids:
                continue
            box = get_item_aabb_mm(item, self.items)
            if box and box.z_max > max_z:
                max_z = box.z_max
        return max_z

    def _build_moving_aabbs(self, active_mount: str) -> list[tuple[str, AABB]]:
        """Build 3D bounding boxes for the moving end-effector (manifold, overhang, tips, gripper)."""
        boxes: list[tuple[str, AABB]] = []

        if active_mount == "left":
            p = self.mount_to_pip.get("left")
            if p:
                nx = self.gantry_x_mm + MOUNT_OFFSET_X_MM["left"]
                ny = self.gantry_y_mm
                nz = self.left_z_mm
                # Pipette body
                boxes.append(("left_pipette_body", AABB(nx - 19.0, ny - 21.0, nz + 5.0, nx + 19.0, ny + 21.0, nz + 150.0)))
                if p.has_tip and p.tip_length_mm > 0:
                    boxes.append(("left_tip", AABB(nx - 3.5, ny - 3.5, nz - p.tip_length_mm, nx + 3.5, ny + 3.5, nz)))

        elif active_mount == "right":
            p = self.mount_to_pip.get("right")
            if p:
                nx = self.gantry_x_mm + MOUNT_OFFSET_X_MM["right"]
                # right_pipette_link origin is at row 0 (A1, north-most), extending -63 mm south to H1 (row 7)
                a1_y = self.gantry_y_mm
                h1_y = a1_y - 7.0 * EIGHT_CH_PITCH_MM
                nz = self.right_z_mm
                # Full 8-channel manifold (always physically present, even in PARTIAL_COLUMN!)
                boxes.append(("right_8ch_manifold", AABB(nx - 11.0, h1_y - 5.0, nz + 2.0, nx + 11.0, a1_y + 5.0, nz + 45.0)))
                # Unused overhanging nozzles check (separate label for clear diagnostics!)
                for row_idx in range(8):
                    ry = a1_y - row_idx * EIGHT_CH_PITCH_MM
                    if row_idx < p.active_row_start or row_idx > p.active_row_end:
                        boxes.append((
                            f"right_8ch_unused_nozzle_row{row_idx}",
                            AABB(nx - 4.5, ry - 4.0, nz, nx + 4.5, ry + 4.0, nz + 22.0),
                        ))
                    elif p.has_tip and p.tip_length_mm > 0:
                        boxes.append((
                            f"right_tip_row{row_idx}",
                            AABB(nx - 3.5, ry - 3.5, nz - p.tip_length_mm, nx + 3.5, ry + 3.5, nz),
                        ))

        elif active_mount == "gripper":
            gx = self.gantry_x_mm + MOUNT_OFFSET_X_MM["gripper"]
            gy = self.gantry_y_mm
            gz = self.gripper_z_mm
            boxes.append(("gripper_jaws", AABB(gx - 70.0, gy - 28.0, gz, gx + 70.0, gy + 28.0, gz + 40.0)))
            if self.carried_labware_id and self.carried_labware_id in self.items:
                lw = self.items[self.carried_labware_id]
                dx, dy, dz = lw.dimensions_mm
                boxes.append((
                    f"carried_labware({lw.load_name})",
                    AABB(gx - dx * 0.5, gy - dy * 0.5, gz - 10.0, gx + dx * 0.5, gy + dy * 0.5, gz - 10.0 + dz),
                ))

        return boxes

    def _check_collisions(
        self,
        action: SimAction,
        active_mount: str,
        phase: str,  # "retract" | "transit" | "plunge"
        target_labware_id: str | None = None,
    ) -> list[CollisionEvent]:
        events: list[CollisionEvent] = []
        moving_boxes = self._build_moving_aabbs(active_mount)

        # Determine which deck items are allowed to be touched:
        # - During retract: the labware we are lifting straight UP out of
        # - During plunge: the target labware we are descending straight DOWN into
        exempt_ids: set[str] = set()
        if self.carried_labware_id:
            exempt_ids.add(self.carried_labware_id)

        def _add_stack(lid: str | None) -> None:
            cur = lid
            while cur and cur in self.items:
                exempt_ids.add(cur)
                cur = self.items[cur].parent_id

        if phase == "retract":
            _add_stack(self.last_labware_id.get(active_mount))
            _add_stack(target_labware_id)
        elif phase == "plunge":
            _add_stack(target_labware_id)

        # 1) Deck floor Z < 0 check
        for part_name, mbox in moving_boxes:
            if mbox.z_min < -1.0:
                key = (action.index, part_name, "deck_floor")
                if key not in self._reported_pairs:
                    self._reported_pairs.add(key)
                    ev = CollisionEvent(
                        command_index=action.index,
                        command_type=action.command_type,
                        collision_type="Z_DECK_LIMIT",
                        severity="ERROR",
                        moving_part=part_name,
                        obstacle_id="deck_base",
                        obstacle_name="Deck Surface",
                        obstacle_slot="DECK",
                        detail=f"{part_name} plunged below deck surface (z={mbox.z_min:.1f} mm)",
                        overlap_box_mm=AABB(mbox.x_min, mbox.y_min, -2.0, mbox.x_max, mbox.y_max, 2.0),
                    )
                    self.collisions.append(ev)
                    events.append(ev)

        # 2) Obstacle intersection check against all non-exempt deck items
        for iid, item in self.items.items():
            if iid in exempt_ids:
                continue
            obox = get_item_aabb_mm(item, self.items)
            if obox is None:
                continue
            for part_name, mbox in moving_boxes:
                # During plunge, ignore active tips against trash bin interior if dropping tip
                if action.command_type in ("moveToAddressableAreaForDropTip", "dropTipInPlace") and item.kind == "trash":
                    continue
                if mbox.intersects(obox, margin_mm=self.near_miss_margin_mm):
                    key = (action.index, part_name, iid)
                    if key in self._reported_pairs:
                        continue
                    self._reported_pairs.add(key)

                    if "unused_nozzle" in part_name or "manifold" in part_name:
                        ctype = "MANIFOLD_OVERHANG_COLLISION"
                    else:
                        ctype = "TRANSIT_CLEARANCE_COLLISION"

                    overlap = mbox.intersection_box(obox) or mbox
                    ev = CollisionEvent(
                        command_index=action.index,
                        command_type=action.command_type,
                        collision_type=ctype,
                        severity="ERROR",
                        moving_part=part_name,
                        obstacle_id=iid,
                        obstacle_name=item.load_name,
                        obstacle_slot=item.slot,
                        detail=(
                            f"[{phase}] {part_name} collides with {item.load_name} "
                            f"in slot {item.slot} (z_moving={mbox.z_min:.1f}..{mbox.z_max:.1f} mm, "
                            f"z_obs={obox.z_min:.1f}..{obox.z_max:.1f} mm)"
                        ),
                        overlap_box_mm=overlap,
                    )
                    self.collisions.append(ev)
                    events.append(ev)

        return events

    def _emit_frame(
        self,
        action: SimAction,
        active_mount: str,
        phase: str,
        target_labware_id: str | None = None,
    ) -> SimFrame:
        new_cols = self._check_collisions(action, active_mount, phase, target_labware_id)
        left_p = self.mount_to_pip.get("left")
        right_p = self.mount_to_pip.get("right")

        carried_origin = None
        if self.carried_labware_id and self.carried_labware_id in self.items:
            lw = self.items[self.carried_labware_id]
            gx = self.gantry_x_mm + MOUNT_OFFSET_X_MM["gripper"]
            gy = self.gantry_y_mm
            carried_origin = (
                gx - lw.dimensions_mm[0] * 0.5,
                gy - lw.dimensions_mm[1] * 0.5,
                self.gripper_z_mm - 10.0,
            )

        new_bubbles = self._pending_bubble_risks
        self._pending_bubble_risks = []

        return SimFrame(
            command_index=action.index,
            command_type=action.command_type,
            stage_comment=self.current_stage,
            gantry_x_mm=self.gantry_x_mm,
            gantry_y_mm=self.gantry_y_mm,
            left_z_mm=self.left_z_mm,
            right_z_mm=self.right_z_mm,
            gripper_z_mm=self.gripper_z_mm,
            gripper_jaw_open=self.gripper_jaw_open,
            carried_labware_id=self.carried_labware_id,
            carried_origin_mm=carried_origin,
            active_mount=active_mount,
            left_has_tip=bool(left_p and left_p.has_tip),
            left_tip_length_mm=left_p.tip_length_mm if left_p else 0.0,
            right_has_tip=bool(right_p and right_p.has_tip),
            right_tip_length_mm=right_p.tip_length_mm if right_p else 0.0,
            right_active_rows=(right_p.active_row_start, right_p.active_row_end) if right_p else (0, 0),
            items_snapshot=copy.deepcopy(self.items),
            left_tip_liquid_ul=left_p.carried_liquid_ul if left_p else 0.0,
            left_tip_liquid_color=left_p.carried_liquid_color if left_p else None,
            right_tip_liquid_ul=right_p.carried_liquid_ul if right_p else 0.0,
            right_tip_liquid_color=right_p.carried_liquid_color if right_p else None,
            new_collisions=new_cols,
            new_bubble_risks=new_bubbles,
        )

    def _interpolate_move(
        self,
        action: SimAction,
        active_mount: str,
        target_gx: float,
        target_gy: float,
        target_z: float,
        safe_z: float,
        target_labware_id: str | None = None,
    ) -> Iterator[SimFrame]:
        """Execute 3-phase gantry move: retract Z -> XY transit -> plunge Z."""
        safe_z = min(GANTRY_MAX_Z_MM, max(safe_z, target_z))

        def get_z() -> float:
            if active_mount == "left":
                return self.left_z_mm
            if active_mount == "right":
                return self.right_z_mm
            return self.gripper_z_mm

        def set_z(val: float) -> None:
            val = max(0.0, min(GANTRY_MAX_Z_MM, val))
            if active_mount == "left":
                self.left_z_mm = val
            elif active_mount == "right":
                self.right_z_mm = val
            else:
                self.gripper_z_mm = val

        # Ensure inactive Z-axes stay parked safely at top
        if active_mount != "left":
            self.left_z_mm = GANTRY_MAX_Z_MM
        if active_mount != "right":
            self.right_z_mm = GANTRY_MAX_Z_MM
        if active_mount != "gripper":
            self.gripper_z_mm = GANTRY_MAX_Z_MM

        # Phase 1: Retract Z
        z0 = get_z()
        if abs(safe_z - z0) > 1.0:
            steps = max(2, int(abs(safe_z - z0) / INTERP_STEP_MM))
            for i in range(1, steps + 1):
                set_z(z0 + (safe_z - z0) * (i / steps))
                yield self._emit_frame(action, active_mount, "retract", target_labware_id)

        # Phase 2: XY Transit
        x0, y0 = self.gantry_x_mm, self.gantry_y_mm
        dist_xy = ((target_gx - x0) ** 2 + (target_gy - y0) ** 2) ** 0.5
        if dist_xy > 1.0:
            steps = max(2, int(dist_xy / INTERP_STEP_MM))
            for i in range(1, steps + 1):
                t = i / steps
                self.gantry_x_mm = x0 + (target_gx - x0) * t
                self.gantry_y_mm = y0 + (target_gy - y0) * t
                yield self._emit_frame(action, active_mount, "transit", target_labware_id)

        # Phase 3: Plunge Z
        z1 = get_z()
        if abs(target_z - z1) > 1.0:
            steps = max(2, int(abs(target_z - z1) / INTERP_STEP_MM))
            for i in range(1, steps + 1):
                set_z(z1 + (target_z - z1) * (i / steps))
                yield self._emit_frame(action, active_mount, "plunge", target_labware_id)
        else:
            yield self._emit_frame(action, active_mount, "plunge", target_labware_id)

        self.last_labware_id[active_mount] = target_labware_id

    def _compute_pipette_gantry_target(
        self,
        pip: PipetteState,
        world_x: float,
        world_y: float,
        world_z: float,
    ) -> tuple[float, float, float]:
        """Convert desired tip-bottom (world_x, world_y, world_z) into gantry (gx, gy, nozzle_z)."""
        gx = world_x - MOUNT_OFFSET_X_MM[pip.mount]
        if pip.mount == "right":
            # In right_pipette_link, row `primary_row` is at y = -primary_row * 9 mm relative to A1 (gantry_y)
            gy = world_y + pip.primary_row * EIGHT_CH_PITCH_MM
        else:
            gy = world_y
        nozzle_z = world_z + (pip.tip_length_mm if pip.has_tip else 0.0)
        return (gx, gy, nozzle_z)

    def run_frames(self) -> Iterator[SimFrame]:
        """Yield interpolated SimFrames for the entire protocol."""
        for action in self.parsed.actions:
            ctype = action.command_type
            params = action.params

            if ctype == "comment":
                self.current_stage = action.comment or self.current_stage
                yield self._emit_frame(action, "none", "transit")
                continue

            if ctype == "configureNozzleLayout":
                pid = str(params.get("pipetteId", ""))
                pip = self.pipettes.get(pid)
                cfg = params.get("configurationParams") or {}
                if pip and pip.channels == 8:
                    style = str(cfg.get("style", "ALL")).upper()
                    if style == "ALL":
                        pip.active_row_start, pip.active_row_end, pip.primary_row = 0, 7, 0
                    else:
                        prim = str(cfg.get("primaryNozzle", "H1"))[0].upper()
                        front = str(cfg.get("frontRightNozzle", cfg.get("backLeftNozzle", prim)))[0].upper()
                        r1 = NOZZLE_ROW_INDEX.get(prim, 7)
                        r2 = NOZZLE_ROW_INDEX.get(front, r1)
                        pip.active_row_start = min(r1, r2)
                        pip.active_row_end = max(r1, r2)
                        pip.primary_row = r1
                continue

            if ctype == "heaterShaker/openLabwareLatch":
                mid = str(params.get("moduleId", ""))
                if mid in self.items:
                    self.items[mid].latch_open = True
                continue

            if ctype == "heaterShaker/closeLabwareLatch":
                mid = str(params.get("moduleId", ""))
                if mid in self.items:
                    self.items[mid].latch_open = False
                continue

            if ctype in ("heaterShaker/setTargetTemperature", "heaterShaker/setAndWaitForTemperature"):
                mid = str(params.get("moduleId", ""))
                if mid in self.items:
                    self.items[mid].target_temp_c = float(params.get("celsius", 25.0))
                yield self._emit_frame(action, "none", "transit")
                continue

            if ctype == "heaterShaker/deactivateHeater":
                mid = str(params.get("moduleId", ""))
                if mid in self.items:
                    self.items[mid].target_temp_c = 25.0
                continue

            if ctype == "heaterShaker/setAndWaitForShakeSpeed":
                mid = str(params.get("moduleId", ""))
                if mid in self.items:
                    self.items[mid].shake_rpm = int(params.get("rpm", 0))
                yield self._emit_frame(action, "none", "transit")
                continue

            if ctype == "heaterShaker/deactivateShaker":
                mid = str(params.get("moduleId", ""))
                if mid in self.items:
                    self.items[mid].shake_rpm = 0
                yield self._emit_frame(action, "none", "transit")
                continue

            if ctype == "waitForDuration":
                # Foam gradually settles during incubation / settling waits
                for item in self.items.values():
                    for wn in list(item.well_foam_level.keys()):
                        item.well_foam_level[wn] *= 0.80
                        if item.well_foam_level[wn] < 0.03:
                            del item.well_foam_level[wn]
                continue

            # Pipette well-targeted commands
            if ctype in ("pickUpTip", "aspirate", "dispense", "blowout", "touchTip", "moveToWell"):
                pid = str(params.get("pipetteId", ""))
                lw_id = str(params.get("labwareId", ""))
                well_name = str(params.get("wellName", "A1"))
                pip = self.pipettes.get(pid)
                lw = self.items.get(lw_id)
                if not pip or not lw:
                    continue

                wloc = params.get("wellLocation") or {}
                origin_kind = str(wloc.get("origin", "top" if ctype == "pickUpTip" else "bottom"))
                offset = wloc.get("offset") or {}
                wx, wy, wz = get_well_world_mm(lw, self.items, well_name, origin_kind, offset)

                gx, gy, nz = self._compute_pipette_gantry_target(pip, wx, wy, wz)
                safe_z = self._deck_max_z_mm() + (pip.tip_length_mm if pip.has_tip else 0.0) + SAFE_TRANSIT_MARGIN_MM

                yield from self._interpolate_move(action, pip.mount, gx, gy, nz, safe_z, target_labware_id=lw_id)

                flow_rate = float(params.get("flowRate", 0.0) or 0.0)
                max_safe_asp, max_safe_disp, is_waste = get_safe_flow_rates_ul_s(lw)

                if ctype == "pickUpTip":
                    ttype = infer_tip_type(lw.load_name)
                    pip.has_tip = True
                    pip.tip_type = ttype
                    pip.tip_length_mm = TIP_LENGTH_MM.get(ttype, 95.6)
                    pip.carried_liquid_ul = 0.0
                    pip.carried_liquid_color = None
                elif ctype == "aspirate":
                    vol = float(params.get("volume", 0.0))
                    targets = expand_target_wells(
                        lw, well_name, pip.channels, pip.active_row_start, pip.active_row_end, pip.primary_row
                    )
                    for t_well, mult in targets:
                        _, _, _, _, _, seed_vol = get_well_liquid_spec(lw, t_well)
                        if t_well not in lw.well_volumes_ul and seed_vol > 0.0:
                            lw.well_volumes_ul[t_well] = seed_vol
                            lw.well_colors_rgba.setdefault(t_well, lw.default_liquid_color_rgba())
                        cur_v = lw.well_volumes_ul.get(t_well, 0.0)
                        new_v = max(0.0, cur_v - vol * mult)

                        if not is_waste:
                            surf_before = get_well_liquid_surface_z_mm(lw, self.items, t_well, cur_v)
                            surf_after = get_well_liquid_surface_z_mm(lw, self.items, t_well, new_v)
                            # 1) Air aspiration: tip above meniscus before or after draw
                            if wz > surf_before + 1.5 or (cur_v > 0.0 and wz > surf_after + 1.5):
                                self._record_bubble_risk(
                                    action, lw, t_well, "AIR_ASPIRATION", 0.45,
                                    f"Tip z={wz:.1f} mm exceeds liquid meniscus (before={surf_before:.1f} mm, after={surf_after:.1f} mm) during {vol:.0f} uL aspirate",
                                )
                            # 2) High-flow cavitation (especially 80% EtOH / surfactant reservoirs)
                            if flow_rate > max_safe_asp:
                                self._record_bubble_risk(
                                    action, lw, t_well, "HIGH_FLOW_CAVITATION", 0.30,
                                    f"Aspirate flowRate {flow_rate:.0f} uL/s > safe limit {max_safe_asp:.0f} uL/s in {lw.load_name}",
                                )

                        lw.well_volumes_ul[t_well] = new_v
                        pip.carried_liquid_color = lw.well_colors_rgba.get(t_well, lw.default_liquid_color_rgba())
                    tip_cap = 200.0 if pip.tip_type == "200ul" else 1000.0
                    pip.carried_liquid_ul = min(tip_cap, pip.carried_liquid_ul + vol)
                    yield self._emit_frame(action, pip.mount, "plunge", target_labware_id=lw_id)
                elif ctype == "dispense":
                    vol = float(params.get("volume", 0.0))
                    push_out = float(params.get("pushOut", 0.0) or 0.0)
                    targets = expand_target_wells(
                        lw, well_name, pip.channels, pip.active_row_start, pip.active_row_end, pip.primary_row
                    )
                    for t_well, mult in targets:
                        _, _, _, _, max_vol_ul, _ = get_well_liquid_spec(lw, t_well)
                        prev_v = lw.well_volumes_ul.get(t_well, 0.0)
                        new_v = prev_v + vol * mult
                        surf_after = get_well_liquid_surface_z_mm(lw, self.items, t_well, new_v)

                        if not is_waste:
                            # 3a) Underwater pushOut injects air cushion beneath meniscus
                            if push_out > 0.0 and wz < surf_after + 0.5:
                                self._record_bubble_risk(
                                    action, lw, t_well, "UNDERWATER_PUSHOUT", 0.40,
                                    f"Dispense pushOut={push_out:.1f} uL executed underwater (tip z={wz:.1f} mm < meniscus {surf_after:.1f} mm)",
                                )
                            # 3b) High-flow jetting
                            if flow_rate > max_safe_disp:
                                self._record_bubble_risk(
                                    action, lw, t_well, "HIGH_FLOW_JETTING", 0.25,
                                    f"Dispense flowRate {flow_rate:.0f} uL/s > safe limit {max_safe_disp:.0f} uL/s in {lw.load_name}",
                                )
                            # 4) High-drop splash into existing liquid
                            if prev_v > 10.0 and wz > surf_after + 12.0 and flow_rate >= 250.0:
                                self._record_bubble_risk(
                                    action, lw, t_well, "HIGH_DROP_SPLASH", 0.30,
                                    f"High-speed dispense ({flow_rate:.0f} uL/s) from {wz - surf_after:.1f} mm above liquid surface causes splash bubbles",
                                )

                        lw.well_volumes_ul[t_well] = new_v
                        if "195ml" in lw.load_name.lower():
                            lw.well_colors_rgba[t_well] = lw.default_liquid_color_rgba()
                        elif pip.carried_liquid_color is not None:
                            lw.well_colors_rgba[t_well] = pip.carried_liquid_color
                        else:
                            lw.well_colors_rgba.setdefault(t_well, lw.default_liquid_color_rgba())

                        if new_v > max_vol_ul * 1.02:
                            key = (action.index, f"overflow_{t_well}", lw_id)
                            if key not in self._reported_pairs:
                                self._reported_pairs.add(key)
                                obox = get_item_aabb_mm(lw, self.items)
                                self.collisions.append(
                                    CollisionEvent(
                                        command_index=action.index,
                                        command_type=action.command_type,
                                        collision_type="WELL_OVERFLOW",
                                        severity="WARNING",
                                        moving_part=f"{pip.mount}_pipette",
                                        obstacle_id=lw_id,
                                        obstacle_name=lw.load_name,
                                        obstacle_slot=lw.slot,
                                        detail=(
                                            f"Well {t_well} in {lw.load_name} (slot {lw.slot}) "
                                            f"overflowed: {new_v:.1f} uL > {max_vol_ul:.1f} uL capacity"
                                        ),
                                        overlap_box_mm=obox,
                                    )
                                )
                    pip.carried_liquid_ul = max(0.0, pip.carried_liquid_ul - vol)
                    yield self._emit_frame(action, pip.mount, "plunge", target_labware_id=lw_id)
                elif ctype == "blowout":
                    targets = expand_target_wells(
                        lw, well_name, pip.channels, pip.active_row_start, pip.active_row_end, pip.primary_row
                    )
                    if not is_waste:
                        for t_well, _ in targets:
                            cur_v = lw.well_volumes_ul.get(t_well, 0.0)
                            if cur_v > 1.0:
                                surf_z = get_well_liquid_surface_z_mm(lw, self.items, t_well, cur_v)
                                if wz < surf_z + 1.0:
                                    self._record_bubble_risk(
                                        action, lw, t_well, "UNDERWATER_BLOWOUT", 0.55,
                                        f"Blowout executed submerged in {cur_v:.0f} uL liquid (tip z={wz:.1f} mm < meniscus {surf_z:.1f} mm)",
                                    )
                    pip.carried_liquid_ul = 0.0
                    yield self._emit_frame(action, pip.mount, "plunge", target_labware_id=lw_id)
                continue

            if ctype in ("moveToAddressableAreaForDropTip", "dropTipInPlace", "dropTip"):
                pid = str(params.get("pipetteId", ""))
                pip = self.pipettes.get(pid)
                if not pip:
                    continue
                if ctype == "moveToAddressableAreaForDropTip":
                    tx, ty, _ = SLOT_ORIGINS_MM.get("D3", (328.0, 0.0, 0.0))
                    gx, gy, nz = self._compute_pipette_gantry_target(pip, tx + 64.0, ty + 42.0, 95.0)
                    safe_z = self._deck_max_z_mm() + (pip.tip_length_mm if pip.has_tip else 0.0) + SAFE_TRANSIT_MARGIN_MM
                    yield from self._interpolate_move(action, pip.mount, gx, gy, nz, safe_z)
                else:
                    pip.has_tip = False
                    pip.tip_length_mm = 0.0
                    pip.carried_liquid_ul = 0.0
                    pip.carried_liquid_color = None
                    yield self._emit_frame(action, pip.mount, "retract")
                continue

            if ctype == "moveLabware":
                lw_id = str(params.get("labwareId", ""))
                new_loc = params.get("newLocation") or {}
                lw = self.items.get(lw_id)
                if not lw:
                    continue

                # Check Heater-Shaker latch state on source and destination
                src_mod = self._find_parent_module(lw)
                if src_mod and "heatershaker" in src_mod.load_name.lower() and not src_mod.latch_open:
                    self._record_latch_collision(action, lw, src_mod, "picking up from")

                dst_slot, dst_parent = self._resolve_new_location(new_loc)
                dst_mod = self._find_module_by_parent(dst_parent)
                if dst_mod and "heatershaker" in dst_mod.load_name.lower() and not dst_mod.latch_open:
                    self._record_latch_collision(action, lw, dst_mod, "placing onto")

                # Compute pickup center
                ox, oy, oz = get_item_origin_mm(lw, self.items)
                dx, dy, dz = lw.dimensions_mm
                pick_gx = (ox + dx * 0.5) - MOUNT_OFFSET_X_MM["gripper"]
                pick_gy = oy + dy * 0.5
                pick_gz = oz + 12.0
                safe_z = self._deck_max_z_mm(exclude_ids={lw_id}) + dz + SAFE_TRANSIT_MARGIN_MM

                # Move open gripper to pickup
                self.gripper_jaw_open = True
                yield from self._interpolate_move(action, "gripper", pick_gx, pick_gy, pick_gz, safe_z, target_labware_id=lw_id)

                # Close jaws & lift labware
                self.gripper_jaw_open = False
                self.carried_labware_id = lw_id
                lw.slot = "gripper"
                lw.parent_id = None

                # Compute dropoff center
                tmp_item = copy.deepcopy(lw)
                tmp_item.slot = dst_slot
                tmp_item.parent_id = dst_parent
                dox, doy, doz = get_item_origin_mm(tmp_item, self.items)
                drop_gx = (dox + dx * 0.5) - MOUNT_OFFSET_X_MM["gripper"]
                drop_gy = doy + dy * 0.5
                drop_gz = doz + 12.0

                yield from self._interpolate_move(action, "gripper", drop_gx, drop_gy, drop_gz, safe_z, target_labware_id=dst_parent)

                # Release labware
                lw.slot = dst_slot
                lw.parent_id = dst_parent
                self.carried_labware_id = None
                self.gripper_jaw_open = True
                yield self._emit_frame(action, "gripper", "retract", target_labware_id=lw_id)

    def _find_parent_module(self, item: DeckItem) -> DeckItem | None:
        cur = item.parent_id
        while cur and cur in self.items:
            p = self.items[cur]
            if p.kind == "module":
                return p
            cur = p.parent_id
        return None

    def _find_module_by_parent(self, parent_id: str | None) -> DeckItem | None:
        cur = parent_id
        while cur and cur in self.items:
            p = self.items[cur]
            if p.kind == "module":
                return p
            cur = p.parent_id
        return None

    def _resolve_new_location(self, loc: dict[str, Any]) -> tuple[str, str | None]:
        if "slotName" in loc:
            return (str(loc["slotName"]), None)
        if "moduleId" in loc:
            mid = str(loc["moduleId"])
            return (self.items[mid].slot if mid in self.items else "D1", mid)
        if "labwareId" in loc:
            lid = str(loc["labwareId"])
            return (self.items[lid].slot if lid in self.items else "D1", lid)
        return ("offDeck", None)

    def _record_latch_collision(
        self,
        action: SimAction,
        lw: DeckItem,
        mod: DeckItem,
        verb: str,
    ) -> None:
        obox = get_item_aabb_mm(mod, self.items)
        ev = CollisionEvent(
            command_index=action.index,
            command_type=action.command_type,
            collision_type="LATCH_COLLISION",
            severity="ERROR",
            moving_part=f"gripper({lw.load_name})",
            obstacle_id=mod.item_id,
            obstacle_name=mod.load_name,
            obstacle_slot=mod.slot,
            detail=f"Gripper {verb} Heater-Shaker ({mod.slot}) while labware latch is CLOSED!",
            overlap_box_mm=obox,
        )
        self.collisions.append(ev)

    def _record_bubble_risk(
        self,
        action: SimAction,
        lw: DeckItem,
        well_name: str,
        risk_type: str,
        foam_delta: float,
        detail: str,
    ) -> None:
        new_foam = min(1.0, lw.well_foam_level.get(well_name, 0.0) + foam_delta)
        lw.well_foam_level[well_name] = new_foam
        ev = BubbleRiskEvent(
            command_index=action.index,
            command_type=action.command_type,
            risk_type=risk_type,
            labware_name=lw.load_name,
            slot=lw.slot,
            well_name=well_name,
            foam_level=round(new_foam, 2),
            detail=detail,
        )
        self.bubble_risks.append(ev)
        self._pending_bubble_risks.append(ev)

    def run_headless_check(self) -> dict[str, Any]:
        """Run the entire protocol without sleeping and return a structured collision + bubble report."""
        frame_count = 0
        for _ in self.run_frames():
            frame_count += 1
        return {
            "protocol": self.parsed.protocol_name,
            "total_commands": len(self.parsed.actions),
            "simulated_frames": frame_count,
            "collision_count": len(self.collisions),
            "bubble_risk_count": len(self.bubble_risks),
            "status": "PASS" if not self.collisions else "COLLISION_DETECTED",
            "collisions": [
                {
                    "command_index": c.command_index,
                    "command_type": c.command_type,
                    "collision_type": c.collision_type,
                    "severity": c.severity,
                    "moving_part": c.moving_part,
                    "obstacle_name": c.obstacle_name,
                    "obstacle_slot": c.obstacle_slot,
                    "detail": c.detail,
                }
                for c in self.collisions
            ],
            "bubble_risks": [
                {
                    "command_index": b.command_index,
                    "command_type": b.command_type,
                    "risk_type": b.risk_type,
                    "labware_name": b.labware_name,
                    "slot": b.slot,
                    "well_name": b.well_name,
                    "foam_level": b.foam_level,
                    "detail": b.detail,
                }
                for b in self.bubble_risks
            ],
        }


def main_cli() -> None:
    """Standalone CLI entry point (`flex-sim-check`) for headless 3D collision verification."""
    import argparse
    from .protocol_parser import build_demo_maglisto_analysis, load_protocol_for_sim, parse_analysis_json

    ap = argparse.ArgumentParser(description="Opentrons Flex 3D Kinematic & Collision Checker")
    ap.add_argument("protocol", nargs="?", default="", help="Path to protocol .py or analysis .json (omit for built-in demo)")
    ap.add_argument("--labware-dir", default=None, help="Optional custom labware JSON directory")
    ap.add_argument("--sample-count", type=int, default=4, help="Runtime parameter sample_count")
    ap.add_argument("--tube-lid-margin-mm", type=float, default=0.0, help="Extra Z height (mm) for open 1.5/1.7 mL tube lids")
    ap.add_argument("--near-miss-mm", type=float, default=0.0, help="Extra collision safety margin (mm)")
    args = ap.parse_args()

    if args.protocol:
        parsed = load_protocol_for_sim(
            args.protocol,
            labware_dir=args.labware_dir,
            rtp_values={"sample_count": args.sample_count},
            tube_lid_margin_mm=args.tube_lid_margin_mm,
        )
    else:
        parsed = parse_analysis_json(
            build_demo_maglisto_analysis(),
            protocol_name="demo_maglisto_v27",
            tube_lid_margin_mm=args.tube_lid_margin_mm,
        )

    sim = FlexKinematicSimulator(parsed, near_miss_margin_mm=args.near_miss_mm)
    report = sim.run_headless_check()
    print(json.dumps(report, indent=2, ensure_ascii=False))
    if report["collision_count"] > 0:
        raise SystemExit(2)


if __name__ == "__main__":
    main_cli()
