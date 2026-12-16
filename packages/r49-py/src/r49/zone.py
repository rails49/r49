"""Whether a point is in an exclusion zone, as FORMAT.md § Exclusion zone
defines it."""

from __future__ import annotations

from collections.abc import Sequence
from itertools import pairwise

from .manifest import ExclusionZone, Point


def in_exclusion_zone(zones: Sequence[ExclusionZone], at: Point) -> bool:
    """Whether ``at`` is in one of ``zones``: a point on an edge or a vertex is
    in, and so is a point the polygon winds around any number of times but zero."""
    return any(_in(zone.points, at) for zone in zones)


def _in(points: list[Point], at: Point) -> bool:
    winding = 0
    for a, b in pairwise([*points, points[0]]):
        # The sign says which side of the line through a and b `at` is on; 0 is on it.
        side = (b.x - a.x) * (at.y - a.y) - (at.x - a.x) * (b.y - a.y)
        if (
            side == 0
            and min(a.x, b.x) <= at.x <= max(a.x, b.x)
            and min(a.y, b.y) <= at.y <= max(a.y, b.y)
        ):
            return True
        if a.y <= at.y < b.y and side > 0:
            winding += 1
        elif b.y <= at.y < a.y and side < 0:
            winding -= 1
    return winding != 0
