"""A block's length where it sits on a half, against @rails49/r49's answers.

FORMAT.md lets two implementations differ on a length within 10⁻⁹ mm of a
half. This package and @rails49/r49 agree even there: the numbers below are
the TypeScript package's, for a calibration off the axes, where the last bit
of DPT decides which way each half rounds."""

from __future__ import annotations

import json

import r49

MANIFEST = r49.parse_manifest(
    json.dumps(
        {
            "version": 5,
            "id": "aBcDeFgHiJk",
            "layout": {
                "scale": "HO",
                "calibration": {
                    "points": [
                        {"px": {"x": 100, "y": 50}, "world": {"x": 0, "y": 0, "z": 0}},
                        {"px": {"x": 1234.4, "y": 767.6}, "world": {"x": 328, "y": 380, "z": 0}},
                    ]
                },
                "tracks": [
                    {
                        "nodes": [
                            {"x": 100, "y": 500, "heading": 0},
                            {"x": 1900, "y": 500, "heading": 0},
                        ]
                    }
                ],
            },
            "camera": {"resolution": {"width": 1920, "height": 1080}},
            "reference": "a.jpg",
        }
    ).encode()
)


def test_dpt_is_the_typescript_packages_to_the_last_bit() -> None:
    assert r49.calibration_fit(MANIFEST).dpt == 44.106341739114036


def test_lengths_on_a_half_round_as_in_the_typescript_package() -> None:
    dpt = 44.106341739114036
    lengths = [
        r49.block_length(
            MANIFEST,
            r49.Point(x=200, y=500),
            r49.Point(x=200 + (k + 0.5) * dpt / (1435 / 87), y=500),
        )
        for k in range(20, 31)
    ]
    assert lengths == [20, 21, 22, 23, 25, 25, 26, 27, 28, 29, 31]
