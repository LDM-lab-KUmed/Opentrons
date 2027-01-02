"""Lightweight HTTP API + static Web UI server for step-by-step Opentrons Flex ROS 2 simulation.

Runs in a background daemon thread inside the ROS 2 `flex_trajectory_player` node on port 8766,
providing thread-safe playback & step control that stays 100% synchronized with ROS 2 / Foxglove.
"""

from __future__ import annotations

import json
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from .collision_checker import BubbleRiskEvent, CollisionEvent, SimFrame
from .deck_geometry import (
    DEFAULT_LIQUID_COLORS,
    get_item_aabb_mm,
    get_well_liquid_spec,
)
from .protocol_parser import ParsedProtocol


def _rgba_to_hex(rgba: tuple[float, float, float, float]) -> str:
    r = max(0, min(255, int(round(rgba[0] * 255))))
    g = max(0, min(255, int(round(rgba[1] * 255))))
    b = max(0, min(255, int(round(rgba[2] * 255))))
    return f"#{r:02x}{g:02x}{b:02x}"


def _summarize_action(action, items_map: dict[str, Any]) -> str:
    ct = action.command_type
    p = action.params or {}
    if ct == "comment":
        return str(p.get("message", ""))[:110]
    lw_id = str(p.get("labwareId", ""))
    lw = items_map.get(lw_id)
    slot = lw.slot if lw else ""
    well = str(p.get("wellName", ""))
    if ct in ("aspirate", "dispense"):
        vol = p.get("volume", 0)
        rate = p.get("flowRate")
        rate_s = f" @ {rate:.0f} uL/s" if isinstance(rate, (int, float)) and rate > 0 else ""
        return f"{ct} {vol:.0f} uL ({slot}:{well}){rate_s}"
    if ct == "pickUpTip":
        return f"pickUpTip ({slot}:{well})"
    if ct in ("dropTipInPlace", "dropTip", "moveToAddressableAreaForDropTip"):
        return f"{ct} (D3 Trash)"
    if ct == "moveLabware":
        new_loc = p.get("newLocation") or {}
        dst = new_loc.get("slotName") or new_loc.get("moduleId") or new_loc.get("labwareId") or "?"
        return f"moveLabware {lw.load_name if lw else lw_id} -> {dst}"
    if ct.startswith("heaterShaker/"):
        short = ct.split("/", 1)[1]
        if "rpm" in p:
            return f"HeaterShaker {short} ({p['rpm']} rpm)"
        if "celsius" in p:
            return f"HeaterShaker {short} ({p['celsius']} C)"
        return f"HeaterShaker {short}"
    if ct == "configureNozzleLayout":
        cfg = p.get("configurationParams") or {}
        return f"NozzleLayout {cfg.get('style', '')} ({cfg.get('primaryNozzle', '')})"
    return ct


class SimPlaybackController:
    """Thread-safe playback state shared between ROS 2 timer loop and HTTP control server."""

    def __init__(
        self,
        parsed: ParsedProtocol,
        frames: list[SimFrame],
        collisions: list[CollisionEvent],
        bubble_risks: list[BubbleRiskEvent],
        base_hz: float = 15.0,
        start_paused: bool = False,
    ) -> None:
        self.lock = threading.RLock()
        self.parsed = parsed
        self.frames = frames
        self.collisions = collisions
        self.bubble_risks = bubble_risks
        self.base_hz = max(1.0, base_hz)

        self.frame_idx = 0
        self.paused = start_paused
        self.speed = 1.0
        self._step_accum = 0.0

        # Pre-index command_index -> first frame index, stages, and error maps
        self.cmd_to_first_frame: dict[int, int] = {}
        for f_idx, fr in enumerate(frames):
            if fr.command_index not in self.cmd_to_first_frame:
                self.cmd_to_first_frame[fr.command_index] = f_idx

        self.ordered_cmd_indices = sorted(self.cmd_to_first_frame.keys())
        self.col_by_cmd: set[int] = {c.command_index for c in collisions}
        self.bub_by_cmd: set[int] = {b.command_index for b in bubble_risks}

        self.meta_payload = self._build_meta()

    def _build_meta(self) -> dict[str, Any]:
        stages: list[dict[str, Any]] = []
        seen_stages: set[str] = set()
        for f_idx, fr in enumerate(self.frames):
            if fr.stage_comment and fr.stage_comment not in seen_stages and fr.stage_comment != "Initialized":
                seen_stages.add(fr.stage_comment)
                stages.append({
                    "label": fr.stage_comment,
                    "frame_idx": f_idx,
                    "command_index": fr.command_index,
                })

        commands: list[dict[str, Any]] = []
        for cmd_idx in self.ordered_cmd_indices:
            if 0 <= cmd_idx < len(self.parsed.actions):
                act = self.parsed.actions[cmd_idx]
                commands.append({
                    "command_index": cmd_idx,
                    "command_type": act.command_type,
                    "summary": _summarize_action(act, self.parsed.initial_items),
                    "first_frame": self.cmd_to_first_frame[cmd_idx],
                    "has_collision": cmd_idx in self.col_by_cmd,
                    "has_bubble": cmd_idx in self.bub_by_cmd,
                })

        return {
            "protocol_name": self.parsed.protocol_name,
            "total_frames": len(self.frames),
            "total_commands": len(self.parsed.actions),
            "stages": stages,
            "commands": commands,
            "collisions": [
                {
                    "command_index": c.command_index,
                    "frame_idx": self.cmd_to_first_frame.get(c.command_index, 0),
                    "collision_type": c.collision_type,
                    "severity": c.severity,
                    "slot": c.obstacle_slot,
                    "detail": c.detail,
                }
                for c in self.collisions
            ],
            "bubble_risks": [
                {
                    "command_index": b.command_index,
                    "frame_idx": self.cmd_to_first_frame.get(b.command_index, 0),
                    "risk_type": b.risk_type,
                    "slot": b.slot,
                    "well_name": b.well_name,
                    "foam_level": b.foam_level,
                    "detail": b.detail,
                }
                for b in self.bubble_risks
            ],
        }

    def advance_tick(self, loop: bool = True) -> SimFrame:
        """Called by ROS 2 timer tick; advances frame_idx according to speed unless paused."""
        with self.lock:
            fr = self.frames[self.frame_idx]
            if not self.paused:
                self._step_accum += self.speed
                steps = int(self._step_accum)
                if steps >= 1:
                    self._step_accum -= steps
                    nxt = self.frame_idx + steps
                    if nxt >= len(self.frames):
                        self.frame_idx = 0 if loop else len(self.frames) - 1
                        if not loop:
                            self.paused = True
                    else:
                        self.frame_idx = nxt
            return fr

    def apply_control(self, body: dict[str, Any]) -> dict[str, Any]:
        action = str(body.get("action", "")).lower()
        with self.lock:
            if action == "play":
                self.paused = False
            elif action == "pause":
                self.paused = True
            elif action == "toggle":
                self.paused = not self.paused
            elif action == "set_speed":
                sp = float(body.get("speed", 1.0))
                self.speed = max(0.1, min(8.0, sp))
            elif action == "seek_frame":
                f = int(body.get("frame", 0))
                self.frame_idx = max(0, min(len(self.frames) - 1, f))
                self._step_accum = 0.0
            elif action == "seek_command":
                cidx = int(body.get("command_index", 0))
                if cidx in self.cmd_to_first_frame:
                    self.frame_idx = self.cmd_to_first_frame[cidx]
                    self._step_accum = 0.0
            elif action == "step_frame":
                delta = int(body.get("delta", 1))
                self.paused = True
                self.frame_idx = max(0, min(len(self.frames) - 1, self.frame_idx + delta))
                self._step_accum = 0.0
            elif action == "step_cmd":
                delta = int(body.get("delta", 1))
                self.paused = True
                cur_cmd = self.frames[self.frame_idx].command_index
                if self.ordered_cmd_indices:
                    pos = 0
                    for i, ci in enumerate(self.ordered_cmd_indices):
                        if ci <= cur_cmd:
                            pos = i
                    target_pos = max(0, min(len(self.ordered_cmd_indices) - 1, pos + delta))
                    self.frame_idx = self.cmd_to_first_frame[self.ordered_cmd_indices[target_pos]]
                    self._step_accum = 0.0
            return {
                "ok": True,
                "paused": self.paused,
                "speed": self.speed,
                "frame_idx": self.frame_idx,
                "command_index": self.frames[self.frame_idx].command_index,
            }

    def get_state_json(self) -> dict[str, Any]:
        with self.lock:
            idx = self.frame_idx
            fr = self.frames[idx]
            paused = self.paused
            speed = self.speed

        items_out: list[dict[str, Any]] = []
        active_wells = 0
        foamy_wells = 0
        total_ul = 0.0

        for iid, item in fr.items_snapshot.items():
            if iid == fr.carried_labware_id and fr.carried_origin_mm:
                ox, oy, oz = fr.carried_origin_mm
                dx, dy, dz = item.dimensions_mm
            else:
                box = get_item_aabb_mm(item, fr.items_snapshot)
                if not box:
                    continue
                ox, oy, oz = box.x_min, box.y_min, box.z_min
                dx, dy, dz = box.size

            wells_out: dict[str, dict[str, Any]] = {}
            all_w = set(item.well_volumes_ul.keys()) | set(item.well_foam_level.keys())
            for wname in all_w:
                vol = item.well_volumes_ul.get(wname, 0.0)
                foam = item.well_foam_level.get(wname, 0.0)
                if vol <= 0.1 and foam <= 0.03:
                    continue
                shape, sx, sy, depth, max_vol, _ = get_well_liquid_spec(item, wname)
                is_overflow = vol > max_vol * 1.02
                rgba = DEFAULT_LIQUID_COLORS["overflow"] if is_overflow else item.well_colors_rgba.get(wname, item.default_liquid_color_rgba())
                wells_out[wname] = {
                    "vol_ul": round(vol, 1),
                    "max_vol_ul": round(max_vol, 1),
                    "pct": round(min(115.0, 100.0 * vol / max_vol), 1),
                    "color": _rgba_to_hex(rgba),
                    "foam": round(foam, 2),
                    "overflow": is_overflow,
                    "shape": shape,
                }
                if vol > 0.1:
                    active_wells += 1
                    total_ul += vol
                if foam > 0.05:
                    foamy_wells += 1

            items_out.append({
                "id": iid,
                "load_name": item.load_name,
                "kind": item.kind,
                "slot": item.slot,
                "carried": iid == fr.carried_labware_id,
                "origin_mm": [round(ox, 1), round(oy, 1), round(oz, 1)],
                "size_mm": [round(dx, 1), round(dy, 1), round(dz, 1)],
                "color": _rgba_to_hex(item.color_rgba()),
                "latch_open": item.latch_open,
                "target_temp_c": item.target_temp_c,
                "shake_rpm": item.shake_rpm,
                "wells": wells_out,
            })

        return {
            "frame_idx": idx,
            "total_frames": len(self.frames),
            "paused": paused,
            "speed": speed,
            "command_index": fr.command_index,
            "command_type": fr.command_type,
            "stage": fr.stage_comment,
            "active_mount": fr.active_mount,
            "gantry": {
                "x_mm": round(fr.gantry_x_mm, 1),
                "y_mm": round(fr.gantry_y_mm, 1),
                "left_z_mm": round(fr.left_z_mm, 1),
                "right_z_mm": round(fr.right_z_mm, 1),
                "gripper_z_mm": round(fr.gripper_z_mm, 1),
                "gripper_open": fr.gripper_jaw_open,
                "left_has_tip": fr.left_has_tip,
                "left_tip_len_mm": fr.left_tip_length_mm,
                "left_tip_ul": round(fr.left_tip_liquid_ul, 1),
                "left_tip_color": _rgba_to_hex(fr.left_tip_liquid_color) if fr.left_tip_liquid_color else "#38bdf8",
                "right_has_tip": fr.right_has_tip,
                "right_tip_len_mm": fr.right_tip_length_mm,
                "right_active_rows": list(fr.right_active_rows),
                "right_tip_ul": round(fr.right_tip_liquid_ul, 1),
                "right_tip_color": _rgba_to_hex(fr.right_tip_liquid_color) if fr.right_tip_liquid_color else "#38bdf8",
            },
            "stats": {
                "active_wells": active_wells,
                "foamy_wells": foamy_wells,
                "total_liquid_ml": round(total_ul / 1000.0, 2),
                "total_collisions": len(self.collisions),
                "total_bubbles": len(self.bubble_risks),
            },
            "items": items_out,
        }


def start_web_ui_server(
    controller: SimPlaybackController,
    html_path: Path,
    host: str = "0.0.0.0",
    port: int = 8766,
) -> ThreadingHTTPServer:
    """Start the embedded HTTP Web UI + control API server in a background daemon thread."""

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return  # Keep ROS 2 console output clean

        def _send_json(self, payload: Any, status: int = 200) -> None:
            raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:
            path = self.path.split("?", 1)[0]
            if path in ("/", "/index.html"):
                if not html_path.exists():
                    self._send_json({"error": f"UI not found: {html_path}"}, 404)
                    return
                raw = html_path.read_bytes()
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return
            if path == "/api/meta":
                self._send_json(controller.meta_payload)
                return
            if path == "/api/state":
                self._send_json(controller.get_state_json())
                return
            self._send_json({"error": "not found"}, 404)

        def do_POST(self) -> None:
            path = self.path.split("?", 1)[0]
            if path == "/api/control":
                length = int(self.headers.get("Content-Length", "0"))
                raw = self.rfile.read(length) if length > 0 else b"{}"
                try:
                    body = json.loads(raw.decode("utf-8"))
                except Exception:
                    self._send_json({"error": "invalid json"}, 400)
                    return
                res = controller.apply_control(body)
                self._send_json(res)
                return
            self._send_json({"error": "not found"}, 404)

    server = ThreadingHTTPServer((host, port), Handler)
    thread = threading.Thread(target=server.serve_forever, name="flex_web_ui", daemon=True)
    thread.start()
    return server
