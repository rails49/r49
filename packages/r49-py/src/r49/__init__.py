"""Read ``.r49`` layout archives.

This module is the package's interface; anything not exported here is internal.
FORMAT.md defines the format, and the conformance cases are how this reader
shows it agrees with the TypeScript package, @rails49/r49.

Read-only: nothing here writes an archive.
"""

from .archive import R49Archive, load
from .block import BlockLengthReason, block_length
from .calibration_fit import (
    CalibrationFit,
    CalibrationPair,
    LeftOutPoint,
    LeftOutReason,
    calibration_fit,
)
from .curve import (
    NearestPoint,
    Segment,
    distance_along,
    heading_at,
    nearest_on_track,
    point_at,
    segment,
    wrap_angle,
)
from .data import CHECKED_REASONS
from .errors import FORMAT_RULES, FormatRule, ImageMismatch, R49Error
from .manifest import (
    MANIFEST_VERSION,
    VALID_SCALES,
    Block,
    Calibration,
    Camera,
    CarLabel,
    CheckedPoint,
    Click,
    ExclusionZone,
    Image,
    LabelFile,
    Layout,
    Manifest,
    Point,
    Provenance,
    ReferencePoint,
    Resolution,
    Scale,
    Sensor,
    SensorsFile,
    Track,
    TrackNode,
    WorldPoint,
    parse_label_file,
    parse_manifest,
    parse_sensors_file,
)
from .placement import placements
from .vocabulary import (
    VocabularyNode,
    is_known_class,
    is_segment_prefix,
    vocabulary_subtypes,
)
from .zone import in_exclusion_zone

__all__ = [
    "CHECKED_REASONS",
    "FORMAT_RULES",
    "MANIFEST_VERSION",
    "VALID_SCALES",
    "Block",
    "BlockLengthReason",
    "Calibration",
    "CalibrationFit",
    "CalibrationPair",
    "Camera",
    "CarLabel",
    "CheckedPoint",
    "Click",
    "ExclusionZone",
    "FormatRule",
    "Image",
    "ImageMismatch",
    "LabelFile",
    "Layout",
    "LeftOutPoint",
    "LeftOutReason",
    "Manifest",
    "NearestPoint",
    "Point",
    "Provenance",
    "R49Archive",
    "R49Error",
    "ReferencePoint",
    "Resolution",
    "Scale",
    "Segment",
    "Sensor",
    "SensorsFile",
    "Track",
    "TrackNode",
    "VocabularyNode",
    "WorldPoint",
    "block_length",
    "calibration_fit",
    "distance_along",
    "heading_at",
    "in_exclusion_zone",
    "is_known_class",
    "is_segment_prefix",
    "load",
    "nearest_on_track",
    "parse_label_file",
    "parse_manifest",
    "parse_sensors_file",
    "placements",
    "point_at",
    "segment",
    "vocabulary_subtypes",
    "wrap_angle",
]
