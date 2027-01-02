"""Launch robot_state_publisher + flex_trajectory_player + foxglove_bridge (ws://0.0.0.0:8765)."""

import os
from pathlib import Path

from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node
from launch_ros.parameter_descriptions import ParameterValue


def generate_launch_description() -> LaunchDescription:
    pkg_share = Path(get_package_share_directory("flex_sim"))
    urdf_text = (pkg_share / "urdf" / "flex.urdf").read_text(encoding="utf-8")

    return LaunchDescription([
        DeclareLaunchArgument("protocol_path", default_value=os.getenv("SIM_PROTOCOL_PATH", "")),
        DeclareLaunchArgument("labware_dir", default_value=os.getenv("SIM_LABWARE_DIR", "")),
        DeclareLaunchArgument("sample_count", default_value=os.getenv("SIM_SAMPLE_COUNT", "4")),
        DeclareLaunchArgument("playback_hz", default_value=os.getenv("SIM_PLAYBACK_HZ", "15.0")),
        DeclareLaunchArgument("foxglove_port", default_value=os.getenv("FOXGLOVE_PORT", "8765")),

        Node(
            package="robot_state_publisher",
            executable="robot_state_publisher",
            name="robot_state_publisher",
            output="screen",
            parameters=[{"robot_description": urdf_text}],
        ),
        Node(
            package="flex_sim",
            executable="trajectory_player",
            name="flex_trajectory_player",
            output="screen",
            parameters=[{
                "protocol_path": ParameterValue(LaunchConfiguration("protocol_path"), value_type=str),
                "labware_dir": ParameterValue(LaunchConfiguration("labware_dir"), value_type=str),
                "sample_count": ParameterValue(LaunchConfiguration("sample_count"), value_type=int),
                "playback_hz": ParameterValue(LaunchConfiguration("playback_hz"), value_type=float),
            }],
        ),
        Node(
            package="foxglove_bridge",
            executable="foxglove_bridge",
            name="foxglove_bridge",
            output="screen",
            parameters=[{
                "port": ParameterValue(LaunchConfiguration("foxglove_port"), value_type=int),
                "address": "0.0.0.0",
                "send_buffer_limit": 10000000,
            }],
        ),
    ])
