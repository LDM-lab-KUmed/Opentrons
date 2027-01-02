"""Parse Opentrons Flex Python protocols into a 3D motion & deck-state timeline.

Uses the official Opentrons Protocol Engine analyzer (`opentrons.cli analyze --json-output`)
when installed, or loads a pre-generated analysis JSON file directly.
"""

from __future__ import annotations

import json
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .deck_geometry import (
    KNOWN_DIMENSIONS_MM,
    DeckItem,
    infer_tip_type,
    parse_hex_color_rgba,
)


@dataclass
class SimAction:
    """Normalized protocol action consumed by the ROS 2 trajectory player and collision checker."""

    index: int
    command_type: str
    params: dict[str, Any] = field(default_factory=dict)
    result: dict[str, Any] = field(default_factory=dict)
    comment: str = ""


@dataclass
class ParsedProtocol:
    """Complete initial deck layout + ordered command timeline for simulation."""

    protocol_name: str
    pipettes: dict[str, dict[str, Any]]  # pipette_id -> {mount, model, channels}
    initial_items: dict[str, DeckItem]
    actions: list[SimAction]
    raw_errors: list[dict[str, Any]] = field(default_factory=list)


def _resolve_opentrons_python() -> str:
    import os
    env_py = os.getenv("OPENTRONS_PYTHON", "").strip()
    if env_py and Path(env_py).exists():
        return env_py
    venv_py = Path("/opt/opentrons-venv/bin/python3")
    if venv_py.exists():
        return str(venv_py)
    return sys.executable


def run_opentrons_analyze(
    protocol_path: str | Path,
    labware_dir: str | Path | None = None,
    rtp_values: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Invoke `python3 -m opentrons.cli analyze` to produce official Protocol Engine JSON."""
    protocol_path = Path(protocol_path).resolve()
    if not protocol_path.exists():
        raise FileNotFoundError(f"Protocol file not found: {protocol_path}")

    with tempfile.TemporaryDirectory(prefix="flex_sim_analyze_") as tmpdir:
        out_json = Path(tmpdir) / "analysis.json"
        cmd = [
            _resolve_opentrons_python(),
            "-m",
            "opentrons.cli",
            "analyze",
            "--json-output",
            str(out_json),
        ]
        if rtp_values:
            cmd.extend(["--rtp-values", json.dumps(rtp_values)])
        cmd.append(str(protocol_path))

        if labware_dir:
            lw_path = Path(labware_dir)
            if lw_path.is_dir():
                for lw_file in sorted(lw_path.glob("*.json")):
                    cmd.append(str(lw_file))

        proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if not out_json.exists():
            raise RuntimeError(
                f"opentrons analyze failed (rc={proc.returncode}):\n"
                f"STDOUT: {proc.stdout}\nSTDERR: {proc.stderr}"
            )
        return json.loads(out_json.read_text(encoding="utf-8"))


def _extract_slot_and_parent(
    location: Any,
    items: dict[str, DeckItem],
) -> tuple[str, str | None]:
    if not isinstance(location, dict):
        return (str(location or "offDeck"), None)
    if "slotName" in location:
        return (str(location["slotName"]), None)
    if "addressableAreaName" in location:
        return (str(location["addressableAreaName"]), None)
    if "moduleId" in location:
        mod_id = str(location["moduleId"])
        parent_slot = items[mod_id].slot if mod_id in items else "D1"
        return (parent_slot, mod_id)
    if "labwareId" in location:
        lw_id = str(location["labwareId"])
        parent_slot = items[lw_id].slot if lw_id in items else "D1"
        return (parent_slot, lw_id)
    return ("offDeck", None)


def parse_analysis_json(
    analysis: dict[str, Any],
    protocol_name: str = "protocol",
    tube_lid_margin_mm: float = 0.0,
) -> ParsedProtocol:
    """Convert Opentrons Protocol Engine analysis JSON into a ParsedProtocol."""
    pipettes: dict[str, dict[str, Any]] = {}
    items: dict[str, DeckItem] = {}
    actions: list[SimAction] = []

    commands = analysis.get("commands", [])
    errors = analysis.get("errors", [])

    # Map liquidId -> RGBA color from top-level `liquids` array (define_liquid)
    liquid_colors: dict[str, tuple[float, float, float, float]] = {}
    for liq in analysis.get("liquids", []) or []:
        lid = str(liq.get("id", ""))
        rgba = parse_hex_color_rgba(liq.get("displayColor"))
        if lid and rgba:
            liquid_colors[lid] = rgba

    # Always include Flex Trash Bin on D3 if referenced or standard
    for idx, cmd in enumerate(commands):
        ctype = str(cmd.get("commandType", ""))
        params = cmd.get("params") or {}
        result = cmd.get("result") or {}

        if ctype == "loadPipette":
            pip_id = str(result.get("pipetteId") or params.get("pipetteId") or f"pip_{idx}")
            pip_name = str(params.get("pipetteName", "p1000_single_flex"))
            mount = str(params.get("mount", "left"))
            channels = 8 if ("multi" in pip_name or "8channel" in pip_name) else 1
            pipettes[pip_id] = {
                "pipette_id": pip_id,
                "mount": mount,
                "model": pip_name,
                "channels": channels,
            }

        elif ctype == "loadModule":
            mod_id = str(result.get("moduleId") or params.get("moduleId") or f"mod_{idx}")
            model = str(params.get("model", "heaterShakerModuleV1"))
            slot, _ = _extract_slot_and_parent(params.get("location"), items)
            dims = KNOWN_DIMENSIONS_MM.get(model, (132.0, 90.0, 30.0))
            items[mod_id] = DeckItem(
                item_id=mod_id,
                load_name=model,
                kind="module",
                slot=slot,
                dimensions_mm=dims,
                latch_open=True,
            )

        elif ctype == "loadLabware":
            lw_id = str(result.get("labwareId") or params.get("labwareId") or f"lw_{idx}")
            load_name = str(params.get("loadName", "unknown_labware"))
            slot, parent_id = _extract_slot_and_parent(params.get("location"), items)
            defn = result.get("definition") or {}
            dims_obj = defn.get("dimensions") or {}
            if dims_obj:
                dims = (
                    float(dims_obj.get("xDimension", 127.76)),
                    float(dims_obj.get("yDimension", 85.48)),
                    float(dims_obj.get("zDimension", 40.0)),
                )
            else:
                dims = KNOWN_DIMENSIONS_MM.get(load_name, (127.76, 85.48, 40.0))

            wells = defn.get("wells") or {}
            is_adapter = "adapter" in load_name.lower()
            lid_margin = tube_lid_margin_mm if "1.5ml_snapcap" in load_name.lower() else 0.0
            items[lw_id] = DeckItem(
                item_id=lw_id,
                load_name=load_name,
                kind="adapter" if is_adapter else "labware",
                slot=slot,
                parent_id=parent_id,
                dimensions_mm=dims,
                wells=wells,
                extra_lid_clearance_mm=lid_margin,
            )

        elif ctype == "loadLiquid":
            lw_id = str(params.get("labwareId", ""))
            liq_id = str(params.get("liquidId", ""))
            vol_by_well = params.get("volumeByWell") or {}
            if lw_id in items and isinstance(vol_by_well, dict):
                item = items[lw_id]
                rgba = liquid_colors.get(liq_id) or item.default_liquid_color_rgba()
                for wname, vol in vol_by_well.items():
                    v = max(0.0, float(vol))
                    if v > 0.0:
                        item.well_volumes_ul[str(wname)] = v
                        item.well_colors_rgba[str(wname)] = rgba

        elif ctype in ("loadTrashBin", "moveToAddressableAreaForDropTip"):
            # Ensure trash bin on D3 is represented as a physical deck obstacle
            trash_slot = str(params.get("location", {}).get("slotName", "D3"))
            trash_id = f"trash_{trash_slot}"
            if trash_id not in items:
                items[trash_id] = DeckItem(
                    item_id=trash_id,
                    load_name="trashBin",
                    kind="trash",
                    slot=trash_slot,
                    dimensions_mm=KNOWN_DIMENSIONS_MM["trashBin"],
                )

        comment_text = str(params.get("message", "")) if ctype == "comment" else ""
        actions.append(
            SimAction(
                index=idx,
                command_type=ctype,
                params=params,
                result=result,
                comment=comment_text,
            )
        )

    return ParsedProtocol(
        protocol_name=protocol_name,
        pipettes=pipettes,
        initial_items=items,
        actions=actions,
        raw_errors=errors,
    )


def load_protocol_for_sim(
    protocol_or_json_path: str | Path,
    labware_dir: str | Path | None = None,
    rtp_values: dict[str, Any] | None = None,
    tube_lid_margin_mm: float = 0.0,
) -> ParsedProtocol:
    """Load either a `.py` Opentrons protocol (via analyzer) or a cached `.json` analysis file."""
    path = Path(protocol_or_json_path)
    if path.suffix.lower() == ".json":
        analysis = json.loads(path.read_text(encoding="utf-8"))
        return parse_analysis_json(
            analysis,
            protocol_name=path.stem,
            tube_lid_margin_mm=tube_lid_margin_mm,
        )

    analysis = run_opentrons_analyze(
        protocol_path=path,
        labware_dir=labware_dir,
        rtp_values=rtp_values,
    )
    return parse_analysis_json(
        analysis,
        protocol_name=path.name,
        tube_lid_margin_mm=tube_lid_margin_mm,
    )


def build_demo_maglisto_analysis() -> dict[str, Any]:
    """Built-in lightweight MagListo v27 deck + motion sequence for offline testing without opentrons."""
    return {
        "errors": [],
        "liquids": [
            {"id": "liq_pm1", "displayName": "PM1 Buffer", "displayColor": "#7C3AED"},
            {"id": "liq_p2", "displayName": "P2 Lysis Buffer", "displayColor": "#10B981"},
            {"id": "liq_etoh", "displayName": "80% Ethanol", "displayColor": "#06B6D4"},
        ],
        "commands": [
            {"commandType": "loadPipette", "params": {"pipetteName": "p1000_single_flex", "mount": "left"}, "result": {"pipetteId": "p1"}},
            {"commandType": "loadPipette", "params": {"pipetteName": "p1000_multi_flex", "mount": "right"}, "result": {"pipetteId": "p8"}},
            {"commandType": "loadModule", "params": {"model": "magneticBlockV1", "location": {"slotName": "C1"}}, "result": {"moduleId": "mod_mag"}},
            {"commandType": "loadModule", "params": {"model": "heaterShakerModuleV1", "location": {"slotName": "D1"}}, "result": {"moduleId": "mod_hs"}},
            {"commandType": "loadTrashBin", "params": {"location": {"slotName": "D3"}}, "result": {}},
            {"commandType": "loadLabware", "params": {"loadName": "opentrons_96_deep_well_adapter", "location": {"moduleId": "mod_hs"}}, "result": {"labwareId": "hs_adapter"}},
            {"commandType": "loadLabware", "params": {"loadName": "opentrons_24_tuberack_nest_1.5ml_snapcap", "location": {"slotName": "A1"}}, "result": {"labwareId": "a1_tubes"}},
            {"commandType": "loadLabware", "params": {"loadName": "opentrons_flex_96_filtertiprack_200ul", "location": {"slotName": "A2"}}, "result": {"labwareId": "a2_tips200"}},
            {"commandType": "loadLabware", "params": {"loadName": "opentrons_6_tuberack_falcon_50ml_conical", "location": {"slotName": "A3"}}, "result": {"labwareId": "a3_etoh"}},
            {"commandType": "loadLabware", "params": {"loadName": "nest_1_reservoir_195ml", "location": {"slotName": "B2"}}, "result": {"labwareId": "b2_waste"}},
            {"commandType": "loadLabware", "params": {"loadName": "opentrons_flex_96_filtertiprack_1000ul", "location": {"slotName": "B4"}}, "result": {"labwareId": "b4_tips1000"}},
            {"commandType": "loadLabware", "params": {"loadName": "nest_96_wellplate_2ml_deep", "location": {"slotName": "C2"}}, "result": {"labwareId": "c2_plate"}},
            {"commandType": "loadLabware", "params": {"loadName": "opentrons_tough_12_reservoir_22ml", "location": {"slotName": "C3"}}, "result": {"labwareId": "c3_reagents"}},
            {"commandType": "loadLabware", "params": {"loadName": "opentrons_flex_96_filtertiprack_200ul", "location": {"slotName": "C4"}}, "result": {"labwareId": "c4_tips200"}},
            {"commandType": "loadLabware", "params": {"loadName": "opentrons_flex_96_filtertiprack_1000ul", "location": {"slotName": "D2"}}, "result": {"labwareId": "d2_tips1000"}},
            {"commandType": "loadLiquid", "params": {"labwareId": "a1_tubes", "liquidId": "liq_pm1", "volumeByWell": {"D6": 1400.0}}},
            {"commandType": "loadLiquid", "params": {"labwareId": "c3_reagents", "liquidId": "liq_p2", "volumeByWell": {"A4": 12000.0, "A5": 12000.0}}},
            {"commandType": "loadLiquid", "params": {"labwareId": "a3_etoh", "liquidId": "liq_etoh", "volumeByWell": {"A1": 45000.0}}},
            {"commandType": "comment", "params": {"message": "[DEMO STAGE 1] Left 1ch PM1 resuspension (A1 -> C2)"}},
            {"commandType": "pickUpTip", "params": {"pipetteId": "p1", "labwareId": "d2_tips1000", "wellName": "A1"}},
            {"commandType": "aspirate", "params": {"pipetteId": "p1", "labwareId": "a1_tubes", "wellName": "D6", "volume": 200, "wellLocation": {"origin": "bottom", "offset": {"z": 1.0}}}},
            {"commandType": "dispense", "params": {"pipetteId": "p1", "labwareId": "a1_tubes", "wellName": "A1", "volume": 200, "wellLocation": {"origin": "bottom", "offset": {"z": 1.0}}}},
            {"commandType": "aspirate", "params": {"pipetteId": "p1", "labwareId": "a1_tubes", "wellName": "A1", "volume": 200, "wellLocation": {"origin": "bottom", "offset": {"z": 0.5}}}},
            {"commandType": "dispense", "params": {"pipetteId": "p1", "labwareId": "c2_plate", "wellName": "A1", "volume": 200, "wellLocation": {"origin": "bottom", "offset": {"z": 1.0}}}},
            {"commandType": "moveToAddressableAreaForDropTip", "params": {"pipetteId": "p1", "addressableAreaName": "movableTrashD3"}},
            {"commandType": "dropTipInPlace", "params": {"pipetteId": "p1"}},
            {"commandType": "comment", "params": {"message": "[DEMO STAGE 2] Gripper move C2 -> D1 Heater-Shaker"}},
            {"commandType": "heaterShaker/openLabwareLatch", "params": {"moduleId": "mod_hs"}},
            {"commandType": "moveLabware", "params": {"labwareId": "c2_plate", "newLocation": {"labwareId": "hs_adapter"}, "strategy": "usingGripper"}},
            {"commandType": "heaterShaker/closeLabwareLatch", "params": {"moduleId": "mod_hs"}},
            {"commandType": "comment", "params": {"message": "[DEMO STAGE 3] Right 8ch PARTIAL_COLUMN (4 tips) P2 dispense on D1"}},
            {"commandType": "configureNozzleLayout", "params": {"pipetteId": "p8", "configurationParams": {"style": "COLUMN", "primaryNozzle": "H1", "frontRightNozzle": "E1"}}},
            {"commandType": "pickUpTip", "params": {"pipetteId": "p8", "labwareId": "d2_tips1000", "wellName": "D2"}},
            {"commandType": "aspirate", "params": {"pipetteId": "p8", "labwareId": "c3_reagents", "wellName": "A4", "volume": 200, "wellLocation": {"origin": "bottom", "offset": {"z": 0.6}}}},
            {"commandType": "dispense", "params": {"pipetteId": "p8", "labwareId": "c2_plate", "wellName": "A1", "volume": 200, "wellLocation": {"origin": "top", "offset": {"z": -2.0}}}},
            {"commandType": "heaterShaker/setAndWaitForShakeSpeed", "params": {"moduleId": "mod_hs", "rpm": 1000}},
            {"commandType": "heaterShaker/deactivateShaker", "params": {"moduleId": "mod_hs"}},
            {"commandType": "comment", "params": {"message": "[DEMO STAGE 4] Gripper move D1 -> C1 Magnetic Block"}},
            {"commandType": "heaterShaker/openLabwareLatch", "params": {"moduleId": "mod_hs"}},
            {"commandType": "moveLabware", "params": {"labwareId": "c2_plate", "newLocation": {"moduleId": "mod_mag"}, "strategy": "usingGripper"}},
            {"commandType": "aspirate", "params": {"pipetteId": "p8", "labwareId": "c2_plate", "wellName": "A1", "volume": 200, "wellLocation": {"origin": "bottom", "offset": {"z": 2.0}}}},
            {"commandType": "dispense", "params": {"pipetteId": "p8", "labwareId": "b2_waste", "wellName": "A1", "volume": 200, "wellLocation": {"origin": "top", "offset": {"z": -5.0}}}},
            {"commandType": "moveToAddressableAreaForDropTip", "params": {"pipetteId": "p8", "addressableAreaName": "movableTrashD3"}},
            {"commandType": "dropTipInPlace", "params": {"pipetteId": "p8"}},
        ],
    }
