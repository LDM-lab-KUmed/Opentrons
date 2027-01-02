"""Unit tests for Opentrons Flex 3D kinematic simulation & collision detection."""

from __future__ import annotations

import copy
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from flex_sim.collision_checker import FlexKinematicSimulator
from flex_sim.protocol_parser import build_demo_maglisto_analysis, parse_analysis_json


class TestFlexCollisionChecker(unittest.TestCase):
    def test_urdf_is_valid_xml_with_expected_joints(self) -> None:
        urdf_path = Path(__file__).resolve().parents[1] / "urdf" / "flex.urdf"
        root = ET.parse(urdf_path).getroot()
        self.assertEqual(root.tag, "robot")
        joints = {j.attrib["name"] for j in root.findall("joint")}
        for expected in (
            "gantry_y_joint",
            "gantry_x_joint",
            "left_pipette_z_joint",
            "right_pipette_z_joint",
            "gripper_z_joint",
            "gripper_jaw_left_joint",
            "gripper_jaw_right_joint",
        ):
            self.assertIn(expected, joints)

    def test_clean_maglisto_demo_has_zero_collisions(self) -> None:
        parsed = parse_analysis_json(build_demo_maglisto_analysis(), protocol_name="demo_clean")
        sim = FlexKinematicSimulator(parsed)
        report = sim.run_headless_check()
        self.assertEqual(report["status"], "PASS", f"Unexpected collisions: {report['collisions']}")
        self.assertGreater(report["simulated_frames"], 20)

    def test_partial_column_overhang_detects_b3_obstacle(self) -> None:
        """Placing a tall rack in B3 (north of C3) MUST trigger MANIFOLD_OVERHANG_COLLISION."""
        analysis = copy.deepcopy(build_demo_maglisto_analysis())
        # Inject an illegal tall 50 mL conical rack into B3 (supposed to be EMPTY for PARTIAL_COLUMN overhang!)
        analysis["commands"].insert(
            5,
            {
                "commandType": "loadLabware",
                "params": {
                    "loadName": "opentrons_6_tuberack_falcon_50ml_conical",
                    "location": {"slotName": "B3"},
                },
                "result": {"labwareId": "illegal_b3_rack"},
            },
        )
        parsed = parse_analysis_json(analysis, protocol_name="demo_b3_overhang")
        sim = FlexKinematicSimulator(parsed)
        report = sim.run_headless_check()
        self.assertEqual(report["status"], "COLLISION_DETECTED")
        ctypes = {c["collision_type"] for c in report["collisions"]}
        self.assertIn("MANIFOLD_OVERHANG_COLLISION", ctypes)
        slots = {c["obstacle_slot"] for c in report["collisions"]}
        self.assertIn("B3", slots)

    def test_closed_heater_shaker_latch_triggers_latch_collision(self) -> None:
        """Attempting moveLabware out of D1 Heater-Shaker without opening latch MUST trigger LATCH_COLLISION."""
        analysis = copy.deepcopy(build_demo_maglisto_analysis())
        # Remove the second openLabwareLatch before moving C2 plate from D1 -> C1
        open_indices = [
            i for i, c in enumerate(analysis["commands"])
            if c.get("commandType") == "heaterShaker/openLabwareLatch"
        ]
        self.assertGreaterEqual(len(open_indices), 2)
        analysis["commands"].pop(open_indices[-1])

        parsed = parse_analysis_json(analysis, protocol_name="demo_closed_latch")
        sim = FlexKinematicSimulator(parsed)
        report = sim.run_headless_check()
        self.assertEqual(report["status"], "COLLISION_DETECTED")
        ctypes = {c["collision_type"] for c in report["collisions"]}
        self.assertIn("LATCH_COLLISION", ctypes)

    def test_per_well_liquid_tracking_and_multichannel(self) -> None:
        """Verify loadLiquid, 1ch transfer, and 8ch PARTIAL_COLUMN trough-to-plate volume updates."""
        parsed = parse_analysis_json(build_demo_maglisto_analysis(), protocol_name="demo_liquid")
        sim = FlexKinematicSimulator(parsed)
        frames = list(sim.run_frames())
        self.assertGreater(len(frames), 10)
        final_items = frames[-1].items_snapshot

        # A1:D6 started at 1400 uL, 200 uL aspirated by Left 1ch -> 1200 uL
        self.assertAlmostEqual(final_items["a1_tubes"].well_volumes_ul["D6"], 1200.0, places=1)
        # C3:A4 started at 12000 uL, 4-tip PARTIAL_COLUMN aspirated 200 uL * 4 = 800 uL -> 11200 uL
        self.assertAlmostEqual(final_items["c3_reagents"].well_volumes_ul["A4"], 11200.0, places=1)
        # B2 waste received 200 uL * 4 tips = 800 uL
        self.assertAlmostEqual(final_items["b2_waste"].well_volumes_ul["A1"], 800.0, places=1)
        # A3 EtOH kept its initial 45000 uL
        self.assertAlmostEqual(final_items["a3_etoh"].well_volumes_ul["A1"], 45000.0, places=1)

    def test_well_overflow_detection(self) -> None:
        """Dispensing beyond a 2 mL deep-well capacity MUST trigger WELL_OVERFLOW."""
        analysis = copy.deepcopy(build_demo_maglisto_analysis())
        analysis["commands"].append(
            {
                "commandType": "dispense",
                "params": {
                    "pipetteId": "p1",
                    "labwareId": "c2_plate",
                    "wellName": "H12",
                    "volume": 2500.0,
                    "wellLocation": {"origin": "bottom", "offset": {"z": 1.0}},
                },
            }
        )
        parsed = parse_analysis_json(analysis, protocol_name="demo_overflow")
        sim = FlexKinematicSimulator(parsed)
        report = sim.run_headless_check()
        ctypes = {c["collision_type"] for c in report["collisions"]}
        self.assertIn("WELL_OVERFLOW", ctypes)

    def test_air_aspiration_triggers_bubble_risk(self) -> None:
        """Aspirating from above the liquid meniscus MUST trigger AIR_ASPIRATION and raise foam level."""
        analysis = copy.deepcopy(build_demo_maglisto_analysis())
        analysis["commands"].append(
            {
                "commandType": "aspirate",
                "params": {
                    "pipetteId": "p1",
                    "labwareId": "a1_tubes",
                    "wellName": "D6",
                    "volume": 200.0,
                    "wellLocation": {"origin": "top", "offset": {"z": -1.0}},
                },
            }
        )
        parsed = parse_analysis_json(analysis, protocol_name="demo_air_asp")
        sim = FlexKinematicSimulator(parsed)
        report = sim.run_headless_check()
        rtypes = {b["risk_type"] for b in report["bubble_risks"]}
        self.assertIn("AIR_ASPIRATION", rtypes)
        self.assertGreater(sim.items["a1_tubes"].well_foam_level.get("D6", 0.0), 0.3)

    def test_underwater_blowout_and_pushout_trigger_bubble_risk(self) -> None:
        """Submerged blowout and underwater pushOut > 0 MUST trigger UNDERWATER_BLOWOUT and UNDERWATER_PUSHOUT."""
        analysis = copy.deepcopy(build_demo_maglisto_analysis())
        analysis["commands"].extend([
            {
                "commandType": "dispense",
                "params": {
                    "pipetteId": "p1",
                    "labwareId": "a1_tubes",
                    "wellName": "D6",
                    "volume": 100.0,
                    "pushOut": 15.0,
                    "wellLocation": {"origin": "bottom", "offset": {"z": 1.0}},
                },
            },
            {
                "commandType": "blowout",
                "params": {
                    "pipetteId": "p1",
                    "labwareId": "a1_tubes",
                    "wellName": "D6",
                    "wellLocation": {"origin": "bottom", "offset": {"z": 1.0}},
                },
            },
        ])
        parsed = parse_analysis_json(analysis, protocol_name="demo_underwater")
        sim = FlexKinematicSimulator(parsed)
        report = sim.run_headless_check()
        rtypes = {b["risk_type"] for b in report["bubble_risks"]}
        self.assertIn("UNDERWATER_PUSHOUT", rtypes)
        self.assertIn("UNDERWATER_BLOWOUT", rtypes)

    def test_etoh_high_flow_cavitation_triggers_bubble_risk(self) -> None:
        """Aspirating 80% EtOH in A3 50 mL conical at 300 uL/s MUST trigger HIGH_FLOW_CAVITATION."""
        analysis = copy.deepcopy(build_demo_maglisto_analysis())
        analysis["commands"].append(
            {
                "commandType": "aspirate",
                "params": {
                    "pipetteId": "p1",
                    "labwareId": "a3_etoh",
                    "wellName": "A1",
                    "volume": 500.0,
                    "flowRate": 300.0,
                    "wellLocation": {"origin": "bottom", "offset": {"z": 30.0}},
                },
            }
        )
        parsed = parse_analysis_json(analysis, protocol_name="demo_etoh_cav")
        sim = FlexKinematicSimulator(parsed)
        report = sim.run_headless_check()
        rtypes = {b["risk_type"] for b in report["bubble_risks"]}
        self.assertIn("HIGH_FLOW_CAVITATION", rtypes)

    def test_high_drop_splash_triggers_bubble_risk(self) -> None:
        """Fast dispense from high above existing liquid surface MUST trigger HIGH_DROP_SPLASH."""
        analysis = copy.deepcopy(build_demo_maglisto_analysis())
        analysis["commands"].extend([
            {
                "commandType": "dispense",
                "params": {
                    "pipetteId": "p1",
                    "labwareId": "c2_plate",
                    "wellName": "H11",
                    "volume": 200.0,
                    "flowRate": 100.0,
                    "wellLocation": {"origin": "bottom", "offset": {"z": 1.0}},
                },
            },
            {
                "commandType": "dispense",
                "params": {
                    "pipetteId": "p1",
                    "labwareId": "c2_plate",
                    "wellName": "H11",
                    "volume": 200.0,
                    "flowRate": 350.0,
                    "wellLocation": {"origin": "top", "offset": {"z": -2.0}},
                },
            },
        ])
        parsed = parse_analysis_json(analysis, protocol_name="demo_splash")
        sim = FlexKinematicSimulator(parsed)
        report = sim.run_headless_check()
        rtypes = {b["risk_type"] for b in report["bubble_risks"]}
        self.assertIn("HIGH_DROP_SPLASH", rtypes)

    def test_playback_controller_step_and_state_json(self) -> None:
        """Verify ROS 2 step-by-step playback controller (pause, step_cmd, seek, well gauges)."""
        from flex_sim.web_server import SimPlaybackController

        parsed = parse_analysis_json(build_demo_maglisto_analysis(), protocol_name="demo_ctrl")
        sim = FlexKinematicSimulator(parsed)
        frames = list(sim.run_frames())
        ctrl = SimPlaybackController(parsed, frames, sim.collisions, sim.bubble_risks, start_paused=True)

        self.assertTrue(ctrl.paused)
        c0 = ctrl.get_state_json()["command_index"]
        ctrl.apply_control({"action": "step_cmd", "delta": 1})
        c1 = ctrl.get_state_json()["command_index"]
        self.assertGreater(c1, c0)

        ctrl.apply_control({"action": "step_cmd", "delta": -1})
        self.assertEqual(ctrl.get_state_json()["command_index"], c0)

        self.assertGreater(len(ctrl.meta_payload["stages"]), 0)
        self.assertGreater(len(ctrl.meta_payload["commands"]), 5)
        st = ctrl.get_state_json()
        self.assertIn("gantry", st)
        self.assertIn("items", st)


if __name__ == "__main__":
    unittest.main()
