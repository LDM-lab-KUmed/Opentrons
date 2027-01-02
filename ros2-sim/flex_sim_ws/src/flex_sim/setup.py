from glob import glob
import os
from setuptools import find_packages, setup

package_name = "flex_sim"

setup(
    name=package_name,
    version="0.1.0",
    packages=find_packages(exclude=["test"]),
    data_files=[
        ("share/ament_index/resource_index/packages", ["resource/" + package_name]),
        ("share/" + package_name, ["package.xml"]),
        (os.path.join("share", package_name, "urdf"), glob("urdf/*.urdf")),
        (os.path.join("share", package_name, "launch"), glob("launch/*.launch.py")),
        (os.path.join("share", package_name, "web"), glob("web/*.html")),
    ],
    install_requires=["setuptools"],
    zip_safe=True,
    maintainer="LDM Lab",
    maintainer_email="ldm-lab@korea.ac.kr",
    description="Opentrons Flex ROS 2 kinematic simulator and 3D collision checker",
    license="MIT",
    entry_points={
        "console_scripts": [
            "trajectory_player = flex_sim.trajectory_player:main",
            "flex-sim-check = flex_sim.collision_checker:main_cli",
        ],
    },
)
