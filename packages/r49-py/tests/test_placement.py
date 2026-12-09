from __future__ import annotations

import json
from collections.abc import Sequence

import r49

DPT = 10.0
CORNERS = [(0, 0), (1000, 0), (1000, 500), (0, 500)]


def manifest(
    images: Sequence[tuple[str, Sequence[tuple[float, float]]]],
    shift: tuple[float, float] = (0.0, 0.0),
    complete: bool = True,
) -> r49.Manifest:
    """An archive whose images hold one car per given midpoint, seen by a camera
    moved so that everything appears shifted by ``shift``."""
    dx, dy = shift

    def point(x: float, y: float) -> dict[str, float]:
        return {"x": x + dx, "y": y + dy}

    return r49.parse_manifest(
        json.dumps(
            {
                "version": r49.MANIFEST_VERSION,
                "id": "a",
                "layout": {
                    "scale": "N",
                    "calibration": {
                        "points": [
                            {"px": point(x, y), "world": {"x": x, "y": y, "z": 0}}
                            for x, y in CORNERS
                        ]
                    },
                },
                "camera": {"resolution": {"width": 1000, "height": 500}},
                "images": [
                    {
                        "filename": name,
                        "labeled_complete": complete,
                        "labels": [
                            {
                                "id": str(i),
                                "class": "stock",
                                "p0": point(x - 50, y),
                                "p1": point(x + 50, y),
                                "provenance": "human",
                            }
                            for i, (x, y) in enumerate(cars)
                        ],
                    }
                    for name, cars in images
                ],
            }
        ).encode()
    )


def test_images_whose_cars_stand_in_the_same_places_share_a_placement() -> None:
    a = manifest(
        [
            ("1.jpg", [(100, 100), (300, 200)]),
            ("2.jpg", [(105, 98), (300, 204)]),  # the same, labeled again
            ("3.jpg", [(100, 100), (600, 200)]),  # one car moved
        ]
    )

    groups = r49.placements([("a", a, DPT)])

    assert groups[("a", "1.jpg")] == groups[("a", "2.jpg")]
    assert groups[("a", "3.jpg")] != groups[("a", "1.jpg")]


def test_a_placement_spans_archives_whose_camera_moved() -> None:
    cars = [(100, 100), (300, 200)]
    a = manifest([("1.jpg", cars)])
    b = manifest([("2.jpg", cars), ("3.jpg", [(100, 100)])], shift=(80, -60))

    groups = r49.placements([("a", a, DPT), ("b", b, DPT)])

    assert groups[("a", "1.jpg")] == groups[("b", "2.jpg")]
    assert groups[("b", "3.jpg")] != groups[("a", "1.jpg")]


def test_only_labeled_complete_images_are_placed() -> None:
    m = manifest([("1.jpg", [(100, 100)])], complete=False)

    assert r49.placements([("a", m, DPT)]) == {}
