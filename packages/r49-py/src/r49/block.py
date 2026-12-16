"""A block's length, as FORMAT.md § A block's length defines it."""

from __future__ import annotations

import math
from typing import Literal

from .calibration_fit import calibration_fit
from .curve import REACH_TRACK_WIDTHS, distance_along, nearest_on_track
from .data import SCALE_TO_RATIO, STANDARD_GAUGE
from .manifest import Manifest, Point, Sensor

BlockLengthReason = Literal["not-calibrated", "not-on-one-track"]
"""Why a block has no length: DPT does not resolve, or a sensor lies on no
track or the two lie on different tracks."""


def block_length(
    manifest: Manifest, a: Point | Sensor, b: Point | Sensor
) -> int | BlockLengthReason:
    """The length of the block whose sensors are at ``a`` and ``b``, in whole mm
    at the reference height, or the reason there is none: the distance along
    their track between them, over DPT, times the scale's gauge, rounded, a half
    up. A sensor lies on the track whose nearest point is within the reach, 1.5
    track widths."""
    dpt = calibration_fit(manifest).dpt
    if dpt is None:
        return "not-calibrated"
    tracks = manifest.layout.tracks
    reach = REACH_TRACK_WIDTHS * dpt
    on_a = nearest_on_track(tracks, Point(x=a.x, y=a.y))
    on_b = nearest_on_track(tracks, Point(x=b.x, y=b.y))
    if (
        on_a is None
        or on_b is None
        or on_a.distance > reach
        or on_b.distance > reach
        or on_a.track != on_b.track
    ):
        return "not-on-one-track"
    px = distance_along(tracks[on_a.track], on_a.along, on_b.along, dpt)
    mm = (px / dpt) * (STANDARD_GAUGE / SCALE_TO_RATIO[manifest.layout.scale])
    # A half rounds up, as JavaScript's Math.round does; round() would round it to even.
    whole = math.floor(mm)
    return whole + 1 if mm - whole >= 0.5 else whole
