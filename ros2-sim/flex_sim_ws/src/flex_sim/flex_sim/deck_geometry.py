"""Opentrons Flex deck geometry, labware dimensions, and coordinate transforms (units: mm -> m).

All internal geometry calculations use millimeters (matching Opentrons Flex specifications)
and convert to meters when publishing ROS 2 TF / JointStates / Visualization Markers.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

# Official Opentrons Flex deck slot origins (front-left corner of slot, mm)
# Rows D..A along +Y (107 mm pitch), Columns 1..4 along +X (164 mm pitch)
SLOT_ORIGINS_MM: dict[str, tuple[float, float, float]] = {
    "D1": (0.0, 0.0, 0.0),
    "D2": (164.0, 0.0, 0.0),
    "D3": (328.0, 0.0, 0.0),
    "D4": (492.0, 0.0, 0.0),
    "C1": (0.0, 107.0, 0.0),
    "C2": (164.0, 107.0, 0.0),
    "C3": (328.0, 107.0, 0.0),
    "C4": (492.0, 107.0, 0.0),
    "B1": (0.0, 214.0, 0.0),
    "B2": (164.0, 214.0, 0.0),
    "B3": (328.0, 214.0, 0.0),
    "B4": (492.0, 214.0, 0.0),
    "A1": (0.0, 321.0, 0.0),
    "A2": (164.0, 321.0, 0.0),
    "A3": (328.0, 321.0, 0.0),
    "A4": (492.0, 321.0, 0.0),
}

# Standard ANSI/SLAS footprint (mm)
SLAS_X_MM = 127.76
SLAS_Y_MM = 85.48

# Gantry mount offsets relative to gantry_carriage_link (must match flex.urdf!)
MOUNT_OFFSET_X_MM: dict[str, float] = {
    "left": -27.0,
    "right": 27.0,
    "gripper": 78.0,
}

# 8-channel pipette nozzle spacing (9 mm pitch, A1 at y=0, H1 at y=-63 mm)
EIGHT_CH_PITCH_MM = 9.0
NOZZLE_ROW_INDEX: dict[str, int] = {
    "A": 0, "B": 1, "C": 2, "D": 3, "E": 4, "F": 5, "G": 6, "H": 7,
}

# Flex tip lengths protruding below pipette nozzle (mm)
TIP_LENGTH_MM: dict[str, float] = {
    "200ul": 57.9,
    "1000ul": 95.6,
    "50ul": 57.9,
}

# Fallback physical dimensions (x, y, z) in mm for standard Opentrons Flex labware & modules
# When Opentrons analysis JSON provides exact `dimensions`, those take precedence.
KNOWN_DIMENSIONS_MM: dict[str, tuple[float, float, float]] = {
    "nest_96_wellplate_2ml_deep": (127.76, 85.48, 41.3),
    "opentrons_tough_12_reservoir_22ml": (127.76, 85.48, 44.0),
    "nest_1_reservoir_195ml": (127.76, 85.48, 31.4),
    "opentrons_24_tuberack_nest_1.5ml_snapcap": (127.76, 85.48, 50.0),
    "opentrons_6_tuberack_falcon_50ml_conical": (127.76, 85.48, 121.0),
    "opentrons_flex_96_filtertiprack_1000ul": (127.76, 85.48, 102.0),
    "opentrons_flex_96_filtertiprack_200ul": (127.76, 85.48, 65.5),
    "opentrons_flex_96_tiprack_1000ul": (127.76, 85.48, 102.0),
    "opentrons_flex_96_tiprack_200ul": (127.76, 85.48, 65.5),
    "opentrons_96_deep_well_adapter": (127.76, 85.48, 14.0),
    "heaterShakerModuleV1": (150.0, 106.0, 68.0),
    "magneticBlockV1": (132.0, 90.0, 29.0),
    "trashBin": (127.76, 85.48, 82.0),
}

# Module Z-stacking height (height where a mounted adapter/labware sits on top of module, mm)
MODULE_LABWARE_Z_OFFSET_MM: dict[str, float] = {
    "heaterShakerModuleV1": 68.0,
    "magneticBlockV1": 29.0,
}

# Visual RGBA colors per category for Foxglove / RViz2 MarkerArray
# Liquid-holding labware use lower alpha (0.30-0.38) so per-well 3D liquid columns are clearly visible inside!
LABWARE_COLORS: dict[str, tuple[float, float, float, float]] = {
    "tiprack_1000": (0.16, 0.52, 0.92, 0.85),
    "tiprack_200": (0.95, 0.76, 0.16, 0.85),
    "deep_well": (0.85, 0.90, 0.98, 0.30),
    "reservoir": (0.20, 0.74, 0.68, 0.32),
    "waste": (0.45, 0.48, 0.52, 0.32),
    "tuberack_15": (0.58, 0.42, 0.86, 0.36),
    "tuberack_50": (0.18, 0.72, 0.42, 0.34),
    "adapter": (0.35, 0.38, 0.44, 0.95),
    "heater_shaker": (0.25, 0.28, 0.33, 0.95),
    "magnetic_block": (0.55, 0.22, 0.28, 0.95),
    "trash": (0.20, 0.20, 0.22, 0.85),
    "default": (0.65, 0.68, 0.74, 0.40),
}

# Default liquid colors (RGBA) when protocol does not specify loadLiquid displayColor
DEFAULT_LIQUID_COLORS: dict[str, tuple[float, float, float, float]] = {
    "deep_well": (0.12, 0.62, 1.00, 0.88),     # Bright sky blue (active samples)
    "reservoir": (0.12, 0.84, 0.62, 0.85),     # Emerald teal (reagents P2/PC/PB/WE/DW)
    "waste": (0.72, 0.48, 0.22, 0.82),         # Amber brown (liquid waste)
    "tuberack_50": (0.25, 0.88, 0.98, 0.82),   # Cyan (80% EtOH)
    "tuberack_15": (0.62, 0.38, 0.98, 0.88),   # Violet (1.7 mL pellets / PM1 / eluate)
    "overflow": (1.00, 0.08, 0.35, 0.95),      # Alert magenta-red when well overflows!
    "foam": (0.96, 0.98, 1.00, 0.80),          # Frothy white foam cap on top of meniscus
    "default": (0.20, 0.68, 0.95, 0.85),
}


@dataclass
class AABB:
    """Axis-aligned 3D bounding box in deck_base millimeter coordinates."""

    x_min: float
    y_min: float
    z_min: float
    x_max: float
    y_max: float
    z_max: float

    @property
    def size(self) -> tuple[float, float, float]:
        return (
            max(0.0, self.x_max - self.x_min),
            max(0.0, self.y_max - self.y_min),
            max(0.0, self.z_max - self.z_min),
        )

    @property
    def center(self) -> tuple[float, float, float]:
        return (
            0.5 * (self.x_min + self.x_max),
            0.5 * (self.y_min + self.y_max),
            0.5 * (self.z_min + self.z_max),
        )

    def intersects(self, other: AABB, margin_mm: float = 0.0) -> bool:
        return (
            self.x_min < other.x_max + margin_mm
            and self.x_max + margin_mm > other.x_min
            and self.y_min < other.y_max + margin_mm
            and self.y_max + margin_mm > other.y_min
            and self.z_min < other.z_max + margin_mm
            and self.z_max + margin_mm > other.z_min
        )

    def intersection_box(self, other: AABB) -> AABB | None:
        x0 = max(self.x_min, other.x_min)
        y0 = max(self.y_min, other.y_min)
        z0 = max(self.z_min, other.z_min)
        x1 = min(self.x_max, other.x_max)
        y1 = min(self.y_max, other.y_max)
        z1 = min(self.z_max, other.z_max)
        if x1 > x0 and y1 > y0 and z1 > z0:
            return AABB(x0, y0, z0, x1, y1, z1)
        return None


@dataclass
class DeckItem:
    """Represents a module, adapter, trash bin, or movable labware on the Flex deck."""

    item_id: str
    load_name: str
    kind: str  # "module" | "adapter" | "labware" | "trash"
    slot: str  # e.g. "C2", "D1", "offDeck"
    parent_id: str | None = None
    dimensions_mm: tuple[float, float, float] = (SLAS_X_MM, SLAS_Y_MM, 40.0)
    z_offset_mm: float = 0.0
    wells: dict[str, dict[str, Any]] = field(default_factory=dict)
    extra_lid_clearance_mm: float = 0.0
    # Dynamic module state (e.g. Heater-Shaker)
    latch_open: bool = True
    target_temp_c: float = 25.0
    shake_rpm: int = 0
    # Tracked liquid volume (uL), display color, and foam/bubble index (0.0..1.0) per well
    well_volumes_ul: dict[str, float] = field(default_factory=dict)
    well_colors_rgba: dict[str, tuple[float, float, float, float]] = field(default_factory=dict)
    well_foam_level: dict[str, float] = field(default_factory=dict)

    def color_rgba(self) -> tuple[float, float, float, float]:
        ln = self.load_name.lower()
        if self.kind == "trash":
            return LABWARE_COLORS["trash"]
        if "heatershaker" in ln:
            if self.target_temp_c >= 45.0:
                return (0.95, 0.36, 0.14, 0.95)  # Glowing orange when heated
            return LABWARE_COLORS["heater_shaker"]
        if "magnetic" in ln:
            return LABWARE_COLORS["magnetic_block"]
        if self.kind == "adapter" or "adapter" in ln:
            return LABWARE_COLORS["adapter"]
        if "1000ul" in ln and "tiprack" in ln:
            return LABWARE_COLORS["tiprack_1000"]
        if "200ul" in ln and "tiprack" in ln:
            return LABWARE_COLORS["tiprack_200"]
        if "deep" in ln:
            return LABWARE_COLORS["deep_well"]
        if "195ml" in ln:
            return LABWARE_COLORS["waste"]
        if "reservoir" in ln:
            return LABWARE_COLORS["reservoir"]
        if "50ml" in ln:
            return LABWARE_COLORS["tuberack_50"]
        if "tuberack" in ln:
            return LABWARE_COLORS["tuberack_15"]
        return LABWARE_COLORS["default"]

    def default_liquid_color_rgba(self) -> tuple[float, float, float, float]:
        ln = self.load_name.lower()
        if "deep" in ln:
            return DEFAULT_LIQUID_COLORS["deep_well"]
        if "195ml" in ln:
            return DEFAULT_LIQUID_COLORS["waste"]
        if "reservoir" in ln:
            return DEFAULT_LIQUID_COLORS["reservoir"]
        if "50ml" in ln:
            return DEFAULT_LIQUID_COLORS["tuberack_50"]
        if "tuberack" in ln:
            return DEFAULT_LIQUID_COLORS["tuberack_15"]
        return DEFAULT_LIQUID_COLORS["default"]


def parse_hex_color_rgba(hex_str: str | None, alpha: float = 0.86) -> tuple[float, float, float, float] | None:
    """Convert '#RRGGBB' or '#RRGGBBAA' string from Opentrons define_liquid into RGBA tuple."""
    if not hex_str or not isinstance(hex_str, str):
        return None
    s = hex_str.strip().lstrip("#")
    if len(s) not in (6, 8):
        return None
    try:
        r = int(s[0:2], 16) / 255.0
        g = int(s[2:4], 16) / 255.0
        b = int(s[4:6], 16) / 255.0
        a = int(s[6:8], 16) / 255.0 if len(s) == 8 else alpha
        return (r, g, b, max(0.35, min(1.0, a)))
    except ValueError:
        return None


def get_well_liquid_spec(item: DeckItem, well_name: str) -> tuple[str, float, float, float, float, float]:
    """Return (shape, sx_mm, sy_mm, depth_mm, max_vol_ul, default_seed_ul) for a well.

    shape is 'cylinder' or 'box'. Uses exact Opentrons well metadata when available.
    """
    ln = item.load_name.lower()
    well_info = item.wells.get(well_name) or {}

    if "1_reservoir" in ln or "195ml" in ln:
        shape = "box"
        sx = float(well_info.get("xDimension", 116.0))
        sy = float(well_info.get("yDimension", 74.0))
        depth = float(well_info.get("depth", 27.0))
        max_vol = float(well_info.get("totalLiquidVolume", 195000.0))
        seed_vol = 0.0  # Waste starts empty
    elif "12_reservoir" in ln:
        shape = "box"
        sx = float(well_info.get("xDimension", 7.8))
        sy = float(well_info.get("yDimension", 70.0))
        depth = float(well_info.get("depth", 39.0))
        max_vol = float(well_info.get("totalLiquidVolume", 22000.0))
        seed_vol = 15000.0
    elif "50ml" in ln or "6_tuberack" in ln:
        shape = "cylinder"
        diam = float(well_info.get("diameter", 27.0))
        sx = sy = diam
        depth = float(well_info.get("depth", 105.0))
        max_vol = float(well_info.get("totalLiquidVolume", 50000.0))
        seed_vol = 45000.0
    elif "24_tuberack" in ln or "1.5ml" in ln:
        shape = "cylinder"
        diam = float(well_info.get("diameter", 9.5))
        sx = sy = diam
        depth = float(well_info.get("depth", 38.0))
        max_vol = float(well_info.get("totalLiquidVolume", 1700.0))
        seed_vol = 1200.0
    elif "deep" in ln:
        shape = "box"
        sx = float(well_info.get("xDimension", 7.6))
        sy = float(well_info.get("yDimension", 7.6))
        depth = float(well_info.get("depth", 39.0))
        max_vol = float(well_info.get("totalLiquidVolume", 2000.0))
        seed_vol = 0.0
    else:
        shape = "cylinder" if well_info.get("shape", "circular") == "circular" else "box"
        diam = float(well_info.get("diameter", 6.5))
        sx = float(well_info.get("xDimension", diam))
        sy = float(well_info.get("yDimension", diam))
        depth = float(well_info.get("depth", max(10.0, item.dimensions_mm[2] - 4.0)))
        max_vol = float(well_info.get("totalLiquidVolume", 300.0))
        seed_vol = 200.0

    return (shape, sx, sy, depth, max(1.0, max_vol), seed_vol)


def expand_target_wells(
    item: DeckItem,
    primary_well: str,
    channels: int,
    active_row_start: int,
    active_row_end: int,
    primary_row: int,
) -> list[tuple[str, int]]:
    """Map a single- or multi-channel pipette well command to [(well_name, tip_multiplier), ...].

    - For 1ch pipette: [(primary_well, 1)]
    - For 8ch pipette on a 1-well or 12-well reservoir trough: [(primary_well, num_active_tips)]
    - For 8ch pipette on a 96-well plate: expands vertically across all active nozzle rows in the same column!
    """
    if channels == 1:
        return [(primary_well, 1)]

    num_tips = max(1, active_row_end - active_row_start + 1)
    ln = item.load_name.lower()
    if "reservoir" in ln or "195ml" in ln:
        return [(primary_well, num_tips)]

    if not primary_well or len(primary_well) < 2:
        return [(primary_well, num_tips)]

    row_char = primary_well[0].upper()
    col_str = primary_well[1:]
    base_row = NOZZLE_ROW_INDEX.get(row_char, 0)
    rows_alpha = "ABCDEFGH"

    # In Opentrons, `primary_row` nozzle aligns with `primary_well` (base_row).
    # Each active nozzle r in [active_row_start..active_row_end] hits well row `base_row + (r - primary_row)`.
    targets: list[tuple[str, int]] = []
    for r in range(active_row_start, active_row_end + 1):
        w_row = base_row + (r - primary_row)
        if 0 <= w_row <= 7:
            targets.append((f"{rows_alpha[w_row]}{col_str}", 1))
    return targets or [(primary_well, 1)]


def infer_tip_type(load_name: str) -> str:
    ln = load_name.lower()
    if "200ul" in ln:
        return "200ul"
    if "50ul" in ln:
        return "50ul"
    return "1000ul"


def estimate_well_coords_mm(load_name: str, well_name: str, dims: tuple[float, float, float]) -> tuple[float, float, float]:
    """Fallback well center (x, y, z_bottom) in labware-local mm when analysis JSON lacks well map."""
    dx, dy, dz = dims
    if not well_name or len(well_name) < 2:
        return (dx * 0.5, dy * 0.5, 2.0)

    row_char = well_name[0].upper()
    try:
        col_num = int(well_name[1:])
    except ValueError:
        return (dx * 0.5, dy * 0.5, 2.0)

    ln = load_name.lower()
    # 1-well reservoir
    if "1_reservoir" in ln:
        return (dx * 0.5, dy * 0.5, 2.0)
    # 12-well reservoir (columns 1..12 along X, pitch 9 mm)
    if "12_reservoir" in ln:
        x = 14.38 + (col_num - 1) * 9.0
        return (min(max(x, 8.0), dx - 8.0), dy * 0.5, 2.0)
    # 6-well 50 mL conical rack (2 rows A-B, 3 cols 1-3)
    if "6_tuberack" in ln:
        row_idx = 0 if row_char == "A" else 1
        x = 28.0 + (col_num - 1) * 35.0
        y = dy - (24.0 + row_idx * 37.0)
        return (x, y, 10.0)
    # 24-well 1.5/1.7 mL tube rack (4 rows A-D, 6 cols 1-6)
    if "24_tuberack" in ln:
        row_idx = max(0, min(3, ord(row_char) - ord("A")))
        x = 18.25 + (col_num - 1) * 19.3
        y = dy - (14.5 + row_idx * 19.3)
        return (x, y, 8.0)

    # Standard 96-well plate / tiprack (8 rows A-H, 12 cols 1-12, 9 mm pitch)
    row_idx = max(0, min(7, ord(row_char) - ord("A")))
    x = 14.38 + (col_num - 1) * 9.0
    y = dy - (11.24 + row_idx * 9.0)
    return (x, y, 2.0)


def slot_origin_mm(slot_name: str) -> tuple[float, float, float]:
    return SLOT_ORIGINS_MM.get(slot_name.upper(), (0.0, 0.0, 0.0))


def get_item_origin_mm(item: DeckItem, items: dict[str, DeckItem]) -> tuple[float, float, float]:
    """Compute world origin (front-left-bottom corner, mm) of a deck item, resolving module/adapter stacks."""
    if item.parent_id and item.parent_id in items:
        parent = items[item.parent_id]
        px, py, pz = get_item_origin_mm(parent, items)
        if parent.kind == "module":
            dz = MODULE_LABWARE_Z_OFFSET_MM.get(parent.load_name, parent.dimensions_mm[2])
        else:
            dz = parent.dimensions_mm[2]
        return (px, py, pz + dz + item.z_offset_mm)

    sx, sy, sz = slot_origin_mm(item.slot)
    return (sx, sy, sz + item.z_offset_mm)


def get_item_aabb_mm(item: DeckItem, items: dict[str, DeckItem]) -> AABB | None:
    """Compute world AABB (mm) of an item if it is currently on the deck."""
    if item.slot.lower() in ("offdeck", "off_deck", "gripper", ""):
        return None
    ox, oy, oz = get_item_origin_mm(item, items)
    dx, dy, dz = item.dimensions_mm
    return AABB(
        x_min=ox,
        y_min=oy,
        z_min=oz,
        x_max=ox + dx,
        y_max=oy + dy,
        z_max=oz + dz + item.extra_lid_clearance_mm,
    )


def get_well_world_mm(
    item: DeckItem,
    items: dict[str, DeckItem],
    well_name: str,
    origin_kind: str = "bottom",
    offset: dict[str, float] | None = None,
) -> tuple[float, float, float]:
    """Resolve a labware well + WellLocation (top/bottom/center + offset) to deck_base mm."""
    ox, oy, oz = get_item_origin_mm(item, items)
    offset = offset or {}
    off_x = float(offset.get("x", 0.0))
    off_y = float(offset.get("y", 0.0))
    off_z = float(offset.get("z", 0.0))

    well_info = item.wells.get(well_name)
    if well_info:
        wx = float(well_info.get("x", item.dimensions_mm[0] * 0.5))
        wy = float(well_info.get("y", item.dimensions_mm[1] * 0.5))
        wz_bottom = float(well_info.get("z", 2.0))
        depth = float(well_info.get("depth", max(10.0, item.dimensions_mm[2] - wz_bottom)))
    else:
        wx, wy, wz_bottom = estimate_well_coords_mm(item.load_name, well_name, item.dimensions_mm)
        depth = max(10.0, item.dimensions_mm[2] - wz_bottom)

    if origin_kind == "top":
        wz = wz_bottom + depth
    elif origin_kind == "center":
        wz = wz_bottom + depth * 0.5
    else:
        wz = wz_bottom

    return (ox + wx + off_x, oy + wy + off_y, oz + wz + off_z)


def get_safe_flow_rates_ul_s(item: DeckItem) -> tuple[float, float, bool]:
    """Return (max_safe_aspirate_ul_s, max_safe_dispense_ul_s, is_waste) for bubble-risk analysis."""
    ln = item.load_name.lower()
    if "195ml" in ln or "1_reservoir" in ln:
        return (700.0, 800.0, True)
    if "50ml" in ln or "6_tuberack" in ln:
        # 80% EtOH in 50 mL conicals has low surface tension & cavitates easily
        return (160.0, 320.0, False)
    if "12_reservoir" in ln:
        return (220.0, 380.0, False)
    if "24_tuberack" in ln or "1.5ml" in ln:
        # 1.7 mL tubes allow vigorous jet-mixing (up to ~500/650 uL/s)
        return (520.0, 680.0, False)
    return (380.0, 520.0, False)


def get_well_liquid_surface_z_mm(
    item: DeckItem,
    items: dict[str, DeckItem],
    well_name: str,
    vol_ul: float | None = None,
) -> float:
    """Compute world Z (mm) of the liquid meniscus surface in a well."""
    _, _, wz_bottom = get_well_world_mm(item, items, well_name, origin_kind="bottom")
    _, _, _, depth_mm, max_vol_ul, _ = get_well_liquid_spec(item, well_name)
    v = item.well_volumes_ul.get(well_name, 0.0) if vol_ul is None else vol_ul
    if v <= 0.0:
        return wz_bottom
    fill_ratio = min(1.0, max(0.0, v / max_vol_ul))
    return wz_bottom + fill_ratio * depth_mm


def mm_to_m(v: float) -> float:
    return v * 0.001
