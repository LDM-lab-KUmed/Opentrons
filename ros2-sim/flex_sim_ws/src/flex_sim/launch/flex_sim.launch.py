"""Launch robot_state_publisher + flex_trajectory_player + foxglove_bridge (ws://0.0.0.0:8765)."""

from pathlib import Path

from ament_index_python.packages import get_package_share_directory
from launch import LaunchDescription
from launch.actions import DeclareLaunchArgument
from launch.substitutions import LaunchConfiguration
from launch_ros.actions import Node


def generate_launch_description() -> LaunchDescription:
    pkg_share = Path(get_package_share_directory("flex_sim"))
    urdf_text = (pkg_share / "urdf" / "flex.urdf").read_text(encoding="utf-8")

    return LaunchDescription([
        DeclareLaunchArgument("protocol_path", default_value=""),
        DeclareLaunchArgument("labware_dir", default_value=""),
        DeclareLaunchArgument("sample_count", default_value="4"),
        DeclareLaunchArgument("playback_hz", default_value="15.0"),
        DeclareLaunchArgument("foxglove_port", default_value="8765"),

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
                "protocol_path": LaunchConfiguration("protocol_path"),
                "labware_dir": LaunchConfiguration("labware_dir"),
                "sample_count": LaunchConfiguration("sample_count"),
                "playback_hz": LaunchConfiguration("playback_hz"),
            }],
        ),
        Node(
            package="foxglove_bridge",
            executable="foxglove_bridge",
            name="foxglove_bridge",
            output="screen",
            parameters=[{
                "port": LaunchConfiguration("foxglove_port"),
                "address": "0.0.0.0",
                "send_buffer_limit": 10000000,
            }],
        ),
    ])
