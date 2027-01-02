"""ROS 2 Trajectory Player & 3D Scene Publisher for Opentrons Flex.

Publishes:
  - /joint_states                (sensor_msgs/JointState)        -> drives robot_state_publisher / Flex URDF
  - /flex_sim/deck_markers       (visualization_msgs/MarkerArray)-> deck slots, modules, labware, active tips
  - /flex_sim/liquid_markers     (visualization_msgs/MarkerArray)-> real-time 3D per-well liquid levels
  - /flex_sim/trajectory_markers (visualization_msgs/MarkerArray)-> 3D motion trail of active end-effector
  - /flex_sim/collision_markers  (visualization_msgs/MarkerArray)-> bright red 3D overlap boxes on collisions
  - /flex_sim/status             (std_msgs/String)               -> JSON telemetry (stage, command, liquid, collisions)
"""

from __future__ import annotations

import json
import os
from collections import deque

import rclpy
from ament_index_python.packages import get_package_share_directory
from geometry_msgs.msg import Point
from rclpy.node import Node
from sensor_msgs.msg import JointState
from std_msgs.msg import ColorRGBA, String
from visualization_msgs.msg import Marker, MarkerArray

from .collision_checker import CollisionEvent, FlexKinematicSimulator, SimFrame
from .deck_geometry import (
    DEFAULT_LIQUID_COLORS,
    EIGHT_CH_PITCH_MM,
    MOUNT_OFFSET_X_MM,
    SLAS_X_MM,
    SLAS_Y_MM,
    SLOT_ORIGINS_MM,
    estimate_well_coords_mm,
    get_item_aabb_mm,
    get_item_origin_mm,
    get_well_liquid_spec,
    mm_to_m,
)
from .protocol_parser import (
    build_demo_maglisto_analysis,
    load_protocol_for_sim,
    parse_analysis_json,
)
from .web_server import SimPlaybackController, start_web_ui_server


class FlexTrajectoryPlayerNode(Node):
    def __init__(self) -> None:
        super().__init__("flex_trajectory_player")

        self.declare_parameter("protocol_path", os.getenv("SIM_PROTOCOL_PATH", ""))
        self.declare_parameter("labware_dir", os.getenv("SIM_LABWARE_DIR", ""))
        self.declare_parameter("sample_count", int(os.getenv("SIM_SAMPLE_COUNT", "4")))
        self.declare_parameter("playback_hz", float(os.getenv("SIM_PLAYBACK_HZ", "15.0")))
        self.declare_parameter("loop", os.getenv("SIM_LOOP", "true").lower() == "true")
        self.declare_parameter("tube_lid_margin_mm", float(os.getenv("SIM_TUBE_LID_MARGIN_MM", "0.0")))
        self.declare_parameter("near_miss_mm", float(os.getenv("SIM_NEAR_MISS_MM", "0.0")))
        self.declare_parameter("web_port", int(os.getenv("SIM_WEB_PORT", "8766")))

        proto_path = self.get_parameter("protocol_path").get_parameter_value().string_value
        lw_dir = self.get_parameter("labware_dir").get_parameter_value().string_value or None
        sample_count = self.get_parameter("sample_count").get_parameter_value().integer_value
        playback_hz = max(1.0, self.get_parameter("playback_hz").get_parameter_value().double_value)
        self.loop = self.get_parameter("loop").get_parameter_value().bool_value
        tube_lid_margin_mm = self.get_parameter("tube_lid_margin_mm").get_parameter_value().double_value
        near_miss_mm = self.get_parameter("near_miss_mm").get_parameter_value().double_value
        web_port = self.get_parameter("web_port").get_parameter_value().integer_value

        self.get_logger().info(f"Loading protocol for ROS 2 simulation: {proto_path or '(built-in demo)'}")
        if proto_path and os.path.exists(proto_path):
            self.parsed = load_protocol_for_sim(
                proto_path,
                labware_dir=lw_dir,
                rtp_values={"sample_count": sample_count},
                tube_lid_margin_mm=tube_lid_margin_mm,
            )
        else:
            self.get_logger().warn("Protocol path not set or missing; running built-in MagListo v27 demo.")
            self.parsed = parse_analysis_json(
                build_demo_maglisto_analysis(),
                protocol_name="demo_maglisto_v27",
                tube_lid_margin_mm=tube_lid_margin_mm,
            )

        self.near_miss_mm = near_miss_mm
        self._build_frames(playback_hz)

        self.joint_pub = self.create_publisher(JointState, "/joint_states", 10)
        self.deck_pub = self.create_publisher(MarkerArray, "/flex_sim/deck_markers", 10)
        self.liquid_pub = self.create_publisher(MarkerArray, "/flex_sim/liquid_markers", 10)
        self.traj_pub = self.create_publisher(MarkerArray, "/flex_sim/trajectory_markers", 10)
        self.col_pub = self.create_publisher(MarkerArray, "/flex_sim/collision_markers", 10)
        self.status_pub = self.create_publisher(String, "/flex_sim/status", 10)

        self.trail: deque[tuple[float, float, float]] = deque(maxlen=250)
        self.accumulated_collisions: list[CollisionEvent] = []
        self.accumulated_bubble_risks = 0
        self._last_frame_idx = -1

        # Start dedicated Web Simulator & ROS 2 Step Controller UI
        from pathlib import Path
        try:
            html_path = Path(get_package_share_directory("flex_sim")) / "web" / "index.html"
        except Exception:
            html_path = Path(__file__).resolve().parents[1] / "web" / "index.html"
        self.web_server = start_web_ui_server(self.controller, html_path, host="0.0.0.0", port=web_port)

        self.timer = self.create_timer(1.0 / playback_hz, self._on_tick)
        self.get_logger().info(
            f"Ready! {len(self.frames)} frames, {self.total_collisions} 3D collisions, "
            f"{self.total_bubble_risks} bubble risks detected.\n"
            f"  -> Dedicated Web Simulator UI: http://localhost:{web_port}\n"
            f"  -> Foxglove WebSocket Bridge:  ws://localhost:8765"
        )

    @property
    def frame_idx(self) -> int:
        return self.controller.frame_idx

    def _build_frames(self, playback_hz: float) -> None:
        sim = FlexKinematicSimulator(self.parsed, near_miss_margin_mm=self.near_miss_mm)
        self.frames: list[SimFrame] = list(sim.run_frames())
        self.total_collisions = len(sim.collisions)
        self.total_bubble_risks = len(sim.bubble_risks)
        if not self.frames:
            raise RuntimeError("No simulation frames generated from protocol.")
        self.controller = SimPlaybackController(
            parsed=self.parsed,
            frames=self.frames,
            collisions=sim.collisions,
            bubble_risks=sim.bubble_risks,
            base_hz=playback_hz,
            start_paused=False,
        )

    def _on_tick(self) -> None:
        frame = self.controller.advance_tick(loop=self.loop)
        cur_idx = self.controller.frame_idx
        if cur_idx < self._last_frame_idx or abs(cur_idx - self._last_frame_idx) > 20:
            self.trail.clear()
        self._last_frame_idx = cur_idx
        now = self.get_clock().now().to_msg()

        # 1. Publish JointStates for URDF robot_state_publisher
        js = JointState()
        js.header.stamp = now
        js.name = [
            "gantry_y_joint",
            "gantry_x_joint",
            "left_pipette_z_joint",
            "right_pipette_z_joint",
            "gripper_z_joint",
            "gripper_jaw_left_joint",
            "gripper_jaw_right_joint",
        ]
        jaw_offset = -0.015 if frame.gripper_jaw_open else 0.004
        js.position = [
            mm_to_m(frame.gantry_y_mm),
            mm_to_m(frame.gantry_x_mm),
            mm_to_m(frame.left_z_mm),
            mm_to_m(frame.right_z_mm),
            mm_to_m(frame.gripper_z_mm),
            jaw_offset,
            -jaw_offset,
        ]
        self.joint_pub.publish(js)

        # 2. Publish Real-Time Per-Well Liquid Level & Foam Cap Markers
        active_wells, total_ul, foamy_wells = self._publish_liquid_markers(frame, now)

        # 3. Publish Deck Slots + Wireframe Labware + Active Tips + Floating 3D Stage HUD
        self._publish_deck_markers(frame, now, active_wells, foamy_wells, total_ul)

        # 4. Publish 3D Motion Trail
        self._publish_trail_marker(frame, now)

        # 5. Publish Collision Markers & Log Bubble Risks
        if frame.new_collisions:
            self.accumulated_collisions.extend(frame.new_collisions)
            for c in frame.new_collisions:
                self.get_logger().error(f"[3D COLLISION] {c.collision_type}: {c.detail}")
        if frame.new_bubble_risks:
            self.accumulated_bubble_risks += len(frame.new_bubble_risks)
            for b in frame.new_bubble_risks:
                self.get_logger().warn(f"[BUBBLE RISK] {b.risk_type} ({b.slot}:{b.well_name}): {b.detail}")
        self._publish_collision_markers(now)

        # 6. Publish JSON Status
        status_msg = String()
        status_msg.data = json.dumps(
            {
                "protocol": self.parsed.protocol_name,
                "frame": cur_idx + 1,
                "total_frames": len(self.frames),
                "paused": self.controller.paused,
                "speed": self.controller.speed,
                "command_index": frame.command_index,
                "command_type": frame.command_type,
                "stage": frame.stage_comment,
                "active_mount": frame.active_mount,
                "active_liquid_wells": active_wells,
                "foamy_wells": foamy_wells,
                "total_liquid_ml": round(total_ul / 1000.0, 2),
                "collisions_so_far": len(self.accumulated_collisions),
                "total_collisions_in_run": self.total_collisions,
                "bubble_risks_so_far": self.accumulated_bubble_risks,
                "total_bubble_risks_in_run": self.total_bubble_risks,
            },
            ensure_ascii=False,
        )
        self.status_pub.publish(status_msg)

    @staticmethod
    def _make_wireframe_box_points(cx: float, cy: float, cz: float, dx: float, dy: float, dz: float) -> list[Point]:
        """Return 24 Points (12 line segments) forming a 3D wireframe box in meters."""
        x0, x1 = mm_to_m(cx - dx * 0.5), mm_to_m(cx + dx * 0.5)
        y0, y1 = mm_to_m(cy - dy * 0.5), mm_to_m(cy + dy * 0.5)
        z0, z1 = mm_to_m(cz - dz * 0.5), mm_to_m(cz + dz * 0.5)
        c = [
            Point(x=x0, y=y0, z=z0), Point(x=x1, y=y0, z=z0),
            Point(x=x1, y=y1, z=z0), Point(x=x0, y=y1, z=z0),
            Point(x=x0, y=y0, z=z1), Point(x=x1, y=y0, z=z1),
            Point(x=x1, y=y1, z=z1), Point(x=x0, y=y1, z=z1),
        ]
        edges = [
            (0, 1), (1, 2), (2, 3), (3, 0),
            (4, 5), (5, 6), (6, 7), (7, 4),
            (0, 4), (1, 5), (2, 6), (3, 7),
        ]
        pts: list[Point] = []
        for a, b in edges:
            pts.append(c[a])
            pts.append(c[b])
        return pts

    @staticmethod
    def _is_liquid_container(load_name: str) -> bool:
        ln = load_name.lower()
        return any(k in ln for k in ("deep", "reservoir", "195ml", "tuberack", "50ml", "wellplate"))

    @staticmethod
    def _short_item_label(item) -> str:
        ln = item.load_name.lower()
        if "heatershaker" in ln:
            latch = "OPEN" if item.latch_open else "LOCK"
            return f"HS {item.target_temp_c:.0f}C | {item.shake_rpm}rpm [{latch}]"
        if "magnetic" in ln:
            return "MagBlock"
        if "50ml" in ln:
            return "50mL EtOH"
        if "195ml" in ln:
            return "Waste"
        if "12_reservoir" in ln:
            return "Reagents"
        if "deep" in ln:
            return "96 DeepWell"
        if "24_tuberack" in ln:
            return "1.7mL Tubes"
        if "1000ul" in ln and "tiprack" in ln:
            return "1000uL Tips"
        if "200ul" in ln and "tiprack" in ln:
            return "200uL Tips"
        if item.kind == "trash":
            return "Trash"
        return ""

    def _publish_deck_markers(
        self,
        frame: SimFrame,
        stamp,
        active_wells: int = 0,
        foamy_wells: int = 0,
        total_ul: float = 0.0,
    ) -> None:
        ma = MarkerArray()
        mid = 0

        # Floating 3D Stage & Telemetry HUD above the back of the deck
        pct = int(round(100.0 * (self.frame_idx + 1) / max(1, len(self.frames))))
        stage_line = frame.stage_comment or "Running protocol..."
        hud_text = (
            f"{stage_line}\n"
            f"Progress: {pct}% (Cmd {frame.command_index}/{len(self.parsed.actions)} | {frame.command_type} | {frame.active_mount})\n"
            f"Liquid: {active_wells} wells ({total_ul / 1000.0:.1f} mL) | Foam: {foamy_wells} | "
            f"Collisions: {len(self.accumulated_collisions)} | Bubbles: {self.accumulated_bubble_risks}"
        )
        hud = Marker()
        hud.header.frame_id = "deck_base"
        hud.header.stamp = stamp
        hud.ns = "hud_banner"
        hud.id = mid
        mid += 1
        hud.type = Marker.TEXT_VIEW_FACING
        hud.action = Marker.ADD
        hud.pose.position.x = 0.31
        hud.pose.position.y = 0.44
        hud.pose.position.z = 0.45
        hud.pose.orientation.w = 1.0
        hud.scale.z = 0.022
        hud.color = ColorRGBA(r=1.0, g=0.96, b=0.72, a=1.0)
        hud.text = hud_text
        ma.markers.append(hud)

        # Slot outline labels (A1..D4)
        for slot_name, (sx, sy, sz) in SLOT_ORIGINS_MM.items():
            m = Marker()
            m.header.frame_id = "deck_base"
            m.header.stamp = stamp
            m.ns = "deck_slots"
            m.id = mid
            mid += 1
            m.type = Marker.CUBE
            m.action = Marker.ADD
            m.pose.position.x = mm_to_m(sx + SLAS_X_MM * 0.5)
            m.pose.position.y = mm_to_m(sy + SLAS_Y_MM * 0.5)
            m.pose.position.z = mm_to_m(sz + 0.5)
            m.pose.orientation.w = 1.0
            m.scale.x = mm_to_m(SLAS_X_MM)
            m.scale.y = mm_to_m(SLAS_Y_MM)
            m.scale.z = 0.001
            m.color = ColorRGBA(r=0.35, g=0.38, b=0.42, a=0.35)
            ma.markers.append(m)

            lbl = Marker()
            lbl.header.frame_id = "deck_base"
            lbl.header.stamp = stamp
            lbl.ns = "slot_labels"
            lbl.id = mid
            mid += 1
            lbl.type = Marker.TEXT_VIEW_FACING
            lbl.action = Marker.ADD
            lbl.pose.position.x = mm_to_m(sx + 12.0)
            lbl.pose.position.y = mm_to_m(sy + 10.0)
            lbl.pose.position.z = 0.004
            lbl.pose.orientation.w = 1.0
            lbl.scale.z = 0.016
            lbl.color = ColorRGBA(r=0.95, g=0.95, b=0.98, a=0.9)
            lbl.text = slot_name
            ma.markers.append(lbl)

        # Deck items (modules, adapters, labware, trash)
        for iid, item in frame.items_snapshot.items():
            if iid == frame.carried_labware_id and frame.carried_origin_mm:
                ox, oy, oz = frame.carried_origin_mm
                dx, dy, dz = item.dimensions_mm
                cx, cy, cz = ox + dx * 0.5, oy + dy * 0.5, oz + dz * 0.5
            else:
                box = get_item_aabb_mm(item, frame.items_snapshot)
                if not box:
                    continue
                cx, cy, cz = box.center
                dx, dy, dz = box.size

            r, g, b, a = item.color_rgba()

            if self._is_liquid_container(item.load_name):
                # Render thin solid floor + crisp 3D wireframe cage so internal liquid columns are 100% visible!
                base = Marker()
                base.header.frame_id = "deck_base"
                base.header.stamp = stamp
                base.ns = "deck_items"
                base.id = mid
                mid += 1
                base.type = Marker.CUBE
                base.action = Marker.ADD
                base.pose.position.x = mm_to_m(cx)
                base.pose.position.y = mm_to_m(cy)
                base.pose.position.z = mm_to_m(cz - dz * 0.5 + 1.5)
                base.pose.orientation.w = 1.0
                base.scale.x = mm_to_m(dx)
                base.scale.y = mm_to_m(dy)
                base.scale.z = 0.003
                base.color = ColorRGBA(r=r, g=g, b=b, a=0.75)
                ma.markers.append(base)

                wire = Marker()
                wire.header.frame_id = "deck_base"
                wire.header.stamp = stamp
                wire.ns = "deck_items"
                wire.id = mid
                mid += 1
                wire.type = Marker.LINE_LIST
                wire.action = Marker.ADD
                wire.pose.orientation.w = 1.0
                wire.scale.x = 0.0022
                wire.color = ColorRGBA(r=r, g=g, b=b, a=0.85)
                wire.points = self._make_wireframe_box_points(cx, cy, cz, dx, dy, dz)
                ma.markers.append(wire)
            else:
                m = Marker()
                m.header.frame_id = "deck_base"
                m.header.stamp = stamp
                m.ns = "deck_items"
                m.id = mid
                mid += 1
                m.type = Marker.CUBE
                m.action = Marker.ADD
                m.pose.position.x = mm_to_m(cx)
                m.pose.position.y = mm_to_m(cy)
                m.pose.position.z = mm_to_m(cz)
                m.pose.orientation.w = 1.0
                m.scale.x = mm_to_m(dx)
                m.scale.y = mm_to_m(dy)
                m.scale.z = mm_to_m(dz)
                m.color = ColorRGBA(r=r, g=g, b=b, a=a)
                ma.markers.append(m)

            tag = self._short_item_label(item)
            if tag:
                tlbl = Marker()
                tlbl.header.frame_id = "deck_base"
                tlbl.header.stamp = stamp
                tlbl.ns = "item_labels"
                tlbl.id = mid
                mid += 1
                tlbl.type = Marker.TEXT_VIEW_FACING
                tlbl.action = Marker.ADD
                tlbl.pose.position.x = mm_to_m(cx)
                tlbl.pose.position.y = mm_to_m(cy - dy * 0.45)
                tlbl.pose.position.z = mm_to_m(cz + dz * 0.5 + 8.0)
                tlbl.pose.orientation.w = 1.0
                tlbl.scale.z = 0.013
                tlbl.color = ColorRGBA(r=0.92, g=0.96, b=1.0, a=0.92)
                tlbl.text = tag
                ma.markers.append(tlbl)

        # Attached pipette tips (Left 1ch & Right 8ch active rows)
        if frame.left_has_tip and frame.left_tip_length_mm > 0:
            nx = frame.gantry_x_mm + MOUNT_OFFSET_X_MM["left"]
            ny = frame.gantry_y_mm
            nz = frame.left_z_mm
            m = Marker()
            m.header.frame_id = "deck_base"
            m.header.stamp = stamp
            m.ns = "active_tips"
            m.id = mid
            mid += 1
            m.type = Marker.CYLINDER
            m.action = Marker.ADD
            m.pose.position.x = mm_to_m(nx)
            m.pose.position.y = mm_to_m(ny)
            m.pose.position.z = mm_to_m(nz - frame.left_tip_length_mm * 0.5)
            m.pose.orientation.w = 1.0
            m.scale.x = 0.006
            m.scale.y = 0.006
            m.scale.z = mm_to_m(frame.left_tip_length_mm)
            m.color = ColorRGBA(r=0.98, g=0.88, b=0.25, a=0.95)
            ma.markers.append(m)

        if frame.right_has_tip and frame.right_tip_length_mm > 0:
            nx = frame.gantry_x_mm + MOUNT_OFFSET_X_MM["right"]
            r0, r1 = frame.right_active_rows
            nz = frame.right_z_mm
            for row_idx in range(r0, r1 + 1):
                ny = frame.gantry_y_mm - row_idx * EIGHT_CH_PITCH_MM
                m = Marker()
                m.header.frame_id = "deck_base"
                m.header.stamp = stamp
                m.ns = "active_tips"
                m.id = mid
                mid += 1
                m.type = Marker.CYLINDER
                m.action = Marker.ADD
                m.pose.position.x = mm_to_m(nx)
                m.pose.position.y = mm_to_m(ny)
                m.pose.position.z = mm_to_m(nz - frame.right_tip_length_mm * 0.5)
                m.pose.orientation.w = 1.0
                m.scale.x = 0.006
                m.scale.y = 0.006
                m.scale.z = mm_to_m(frame.right_tip_length_mm)
                m.color = ColorRGBA(r=0.22, g=0.72, b=1.0, a=0.95)
                ma.markers.append(m)

        self.deck_pub.publish(ma)

    def _publish_trail_marker(self, frame: SimFrame, stamp) -> None:
        if frame.active_mount == "left":
            pt = (
                frame.gantry_x_mm + MOUNT_OFFSET_X_MM["left"],
                frame.gantry_y_mm,
                frame.left_z_mm - frame.left_tip_length_mm,
            )
        elif frame.active_mount == "right":
            pt = (
                frame.gantry_x_mm + MOUNT_OFFSET_X_MM["right"],
                frame.gantry_y_mm,
                frame.right_z_mm - frame.right_tip_length_mm,
            )
        elif frame.active_mount == "gripper":
            pt = (
                frame.gantry_x_mm + MOUNT_OFFSET_X_MM["gripper"],
                frame.gantry_y_mm,
                frame.gripper_z_mm,
            )
        else:
            return

        self.trail.append(pt)
        ma = MarkerArray()
        line = Marker()
        line.header.frame_id = "deck_base"
        line.header.stamp = stamp
        line.ns = "motion_trail"
        line.id = 0
        line.type = Marker.LINE_STRIP
        line.action = Marker.ADD
        line.pose.orientation.w = 1.0
        line.scale.x = 0.003
        line.color = ColorRGBA(r=0.10, g=0.92, b=0.55, a=0.85)
        for x, y, z in self.trail:
            line.points.append(Point(x=mm_to_m(x), y=mm_to_m(y), z=mm_to_m(z)))
        ma.markers.append(line)
        self.traj_pub.publish(ma)

    def _publish_liquid_markers(self, frame: SimFrame, stamp) -> tuple[int, float, int]:
        ma = MarkerArray()

        # Clear stale liquid & foam markers when wells empty or settle
        clear = Marker()
        clear.header.frame_id = "deck_base"
        clear.header.stamp = stamp
        clear.ns = "well_liquids"
        clear.id = 0
        clear.action = Marker.DELETEALL
        ma.markers.append(clear)

        mid = 1
        active_wells = 0
        foamy_wells = 0
        total_ul = 0.0

        for iid, item in frame.items_snapshot.items():
            if not item.well_volumes_ul and not item.well_foam_level:
                continue

            if iid == frame.carried_labware_id and frame.carried_origin_mm:
                ox, oy, oz = frame.carried_origin_mm
            elif item.slot.lower() in ("offdeck", "off_deck", ""):
                continue
            else:
                ox, oy, oz = get_item_origin_mm(item, frame.items_snapshot)

            all_wells = set(item.well_volumes_ul.keys()) | set(item.well_foam_level.keys())
            for well_name in all_wells:
                vol_ul = item.well_volumes_ul.get(well_name, 0.0)
                foam = item.well_foam_level.get(well_name, 0.0)
                if vol_ul <= 0.1 and foam <= 0.05:
                    continue

                shape, sx_mm, sy_mm, depth_mm, max_vol_ul, _ = get_well_liquid_spec(item, well_name)
                well_info = item.wells.get(well_name)
                if well_info:
                    wx = float(well_info.get("x", item.dimensions_mm[0] * 0.5))
                    wy = float(well_info.get("y", item.dimensions_mm[1] * 0.5))
                    wz_bottom = float(well_info.get("z", 2.0))
                else:
                    wx, wy, wz_bottom = estimate_well_coords_mm(item.load_name, well_name, item.dimensions_mm)

                liq_h_mm = 0.0
                if vol_ul > 0.1:
                    is_overflow = vol_ul > max_vol_ul * 1.02
                    fill_ratio = min(1.08, max(0.03, vol_ul / max_vol_ul))
                    liq_h_mm = max(1.0, fill_ratio * depth_mm)

                    if is_overflow:
                        r, g, b, a = DEFAULT_LIQUID_COLORS["overflow"]
                    else:
                        r, g, b, a = item.well_colors_rgba.get(well_name, item.default_liquid_color_rgba())

                    m = Marker()
                    m.header.frame_id = "deck_base"
                    m.header.stamp = stamp
                    m.ns = "well_liquids"
                    m.id = mid
                    mid += 1
                    m.type = Marker.CYLINDER if shape == "cylinder" else Marker.CUBE
                    m.action = Marker.ADD
                    m.pose.position.x = mm_to_m(ox + wx)
                    m.pose.position.y = mm_to_m(oy + wy)
                    m.pose.position.z = mm_to_m(oz + wz_bottom + liq_h_mm * 0.5)
                    m.pose.orientation.w = 1.0
                    m.scale.x = mm_to_m(sx_mm * 0.92)
                    m.scale.y = mm_to_m(sy_mm * 0.92)
                    m.scale.z = mm_to_m(liq_h_mm)
                    m.color = ColorRGBA(r=r, g=g, b=b, a=a)
                    ma.markers.append(m)

                    active_wells += 1
                    total_ul += vol_ul

                # Render frothy white foam cap sitting on top of the liquid meniscus
                if foam > 0.05:
                    foam_h_mm = 1.8 + foam * min(9.0, depth_mm * 0.28)
                    fr, fg, fb, fa = DEFAULT_LIQUID_COLORS["foam"]
                    fm = Marker()
                    fm.header.frame_id = "deck_base"
                    fm.header.stamp = stamp
                    fm.ns = "well_liquids"
                    fm.id = mid
                    mid += 1
                    fm.type = Marker.CYLINDER if shape == "cylinder" else Marker.CUBE
                    fm.action = Marker.ADD
                    fm.pose.position.x = mm_to_m(ox + wx)
                    fm.pose.position.y = mm_to_m(oy + wy)
                    fm.pose.position.z = mm_to_m(oz + wz_bottom + liq_h_mm + foam_h_mm * 0.5)
                    fm.pose.orientation.w = 1.0
                    fm.scale.x = mm_to_m(sx_mm * 0.94)
                    fm.scale.y = mm_to_m(sy_mm * 0.94)
                    fm.scale.z = mm_to_m(foam_h_mm)
                    fm.color = ColorRGBA(r=fr, g=fg, b=fb, a=min(0.92, fa * (0.55 + 0.45 * foam)))
                    ma.markers.append(fm)
                    foamy_wells += 1

        self.liquid_pub.publish(ma)
        return (active_wells, total_ul, foamy_wells)

    def _publish_collision_markers(self, stamp) -> None:
        ma = MarkerArray()
        for idx, col in enumerate(self.accumulated_collisions):
            if not col.overlap_box_mm:
                continue
            cx, cy, cz = col.overlap_box_mm.center
            dx, dy, dz = col.overlap_box_mm.size
            m = Marker()
            m.header.frame_id = "deck_base"
            m.header.stamp = stamp
            m.ns = "collisions"
            m.id = idx
            m.type = Marker.CUBE
            m.action = Marker.ADD
            m.pose.position.x = mm_to_m(cx)
            m.pose.position.y = mm_to_m(cy)
            m.pose.position.z = mm_to_m(cz)
            m.pose.orientation.w = 1.0
            m.scale.x = max(0.015, mm_to_m(dx))
            m.scale.y = max(0.015, mm_to_m(dy))
            m.scale.z = max(0.015, mm_to_m(dz))
            m.color = ColorRGBA(r=1.0, g=0.12, b=0.12, a=0.90)
            ma.markers.append(m)
        self.col_pub.publish(ma)


def main() -> None:
    rclpy.init()
    node = FlexTrajectoryPlayerNode()
    try:
        rclpy.spin(node)
    except KeyboardInterrupt:
        pass
    finally:
        node.destroy_node()
        rclpy.shutdown()


if __name__ == "__main__":
    main()
