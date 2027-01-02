# Lightweight Headless ROS 2 Jazzy + Foxglove Bridge + Opentrons Analyzer
# Designed for Windows 10/11 (Docker Desktop WSL2) & macOS laptops (no X11/GPU required in container)
FROM ros:jazzy-ros-base

ENV DEBIAN_FRONTEND=noninteractive
ENV ROS_DISTRO=jazzy

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3-pip \
    python3-venv \
    python3-colcon-common-extensions \
    ros-jazzy-robot-state-publisher \
    ros-jazzy-foxglove-bridge \
    ros-jazzy-visualization-msgs \
    && rm -rf /var/lib/apt/lists/*

# Install Opentrons Python API/CLI in an isolated venv so it never conflicts with
# Ubuntu 24.04 / ROS Jazzy apt-managed Python packages (packaging, numpy, click, etc.)
ENV OPENTRONS_PYTHON=/opt/opentrons-venv/bin/python3
RUN python3 -m venv /opt/opentrons-venv \
    && /opt/opentrons-venv/bin/pip install --no-cache-dir --upgrade pip \
    && /opt/opentrons-venv/bin/pip install --no-cache-dir opentrons

WORKDIR /sim_ws
COPY flex_sim_ws/src /sim_ws/src

RUN /bin/bash -c "source /opt/ros/jazzy/setup.bash && colcon build --symlink-install"

COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 8765 8766

ENTRYPOINT ["/entrypoint.sh"]
CMD ["ros2", "launch", "flex_sim", "flex_sim.launch.py"]
