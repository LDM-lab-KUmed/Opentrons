# Lightweight Headless ROS 2 Jazzy + Foxglove Bridge + Opentrons Analyzer
# Designed for Windows 10/11 (Docker Desktop WSL2) & macOS laptops (no X11/GPU required in container)
FROM ros:jazzy-ros-base

ENV DEBIAN_FRONTEND=noninteractive
ENV ROS_DISTRO=jazzy

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3-pip \
    python3-colcon-common-extensions \
    ros-jazzy-robot-state-publisher \
    ros-jazzy-foxglove-bridge \
    ros-jazzy-visualization-msgs \
    && rm -rf /var/lib/apt/lists/*

# Install Opentrons Python API/CLI for real protocol 3D command analysis
# --break-system-packages is required on Ubuntu 24.04 (PEP 668)
RUN pip3 install --no-cache-dir --break-system-packages opentrons

WORKDIR /sim_ws
COPY flex_sim_ws/src /sim_ws/src

RUN /bin/bash -c "source /opt/ros/jazzy/setup.bash && colcon build --symlink-install"

COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

EXPOSE 8765

ENTRYPOINT ["/entrypoint.sh"]
CMD ["ros2", "launch", "flex_sim", "flex_sim.launch.py"]
