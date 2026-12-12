"""``scripts/convert-v4.py``, run as a person runs it, and its output read by
this package. ``tools/r49-validate/tests/convert.test.ts`` reads the same
output with the TypeScript package."""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import r49

SCRIPT = Path(__file__).resolve().parents[3] / "scripts" / "convert-v4.py"
JPEG_A = b"\xff\xd8a\xff\xd9"
JPEG_B = b"\xff\xd8b\xff\xd9"
JPEG_C = b"\xff\xd8c\xff\xd9"

LABEL: dict[str, Any] = {
    "id": "c1",
    "class": "stock",
    "p0": {"x": 1, "y": 2},
    "p1": {"x": 30, "y": 2},
    "provenance": "human",
}
SENSOR: dict[str, Any] = {"id": "s1", "x": 5, "y": 6, "name": "siding 3"}


def v4_archive(root: Path) -> Path:
    """A version 4 archive with sensors, three images and a stray file."""
    manifest = {
        "version": 4,
        "id": "west",
        "layout": {"scale": "HO", "sensors": [SENSOR]},
        "camera": {"resolution": {"width": 40, "height": 30}},
        "images": [
            {"filename": "a.jpg", "labeled_complete": True, "labels": [LABEL]},
            {"filename": "b.jpg", "checked": [{"x": 3, "y": 4}]},
            {"filename": "shots/c.jpg"},
        ],
    }
    (root / "shots").mkdir(parents=True)
    (root / "manifest.json").write_text(json.dumps(manifest))
    (root / "a.jpg").write_bytes(JPEG_A)
    (root / "b.jpg").write_bytes(JPEG_B)
    (root / "shots" / "c.jpg").write_bytes(JPEG_C)
    (root / "stray.txt").write_text("x")
    return root


def convert(*args: Path | str) -> None:
    subprocess.run([sys.executable, str(SCRIPT), *map(str, args)], check=True)


def test_converts_a_version_4_archive_keeping_labels_checked_points_and_sensors(
    tmp_path: Path,
) -> None:
    source = v4_archive(tmp_path / "v4.r49")
    convert(source, tmp_path / "v5.r49")

    archive = r49.load(tmp_path / "v5.r49")
    assert archive.manifest.version == 5
    assert archive.manifest.reference == "a.jpg"
    assert archive.image_mismatches() == []
    assert archive.entries() == [
        "a.jpg",
        "a.jpg.json",
        "images/b.jpg",
        "images/b.jpg.json",
        "images/shots/c.jpg",
        "manifest.json",
        "sensors.json",
    ]
    a, b, c = archive.images
    assert (a.filename, a.labeled_complete, [x.id for x in a.labels]) == ("a.jpg", True, ["c1"])
    assert (b.filename, b.checked) == ("images/b.jpg", [r49.CheckedPoint(x=3, y=4)])
    assert (c.filename, c.labeled_complete, c.labels) == ("images/shots/c.jpg", False, [])
    assert archive.sensors == [r49.Sensor(id="s1", x=5, y=6, name="siding 3")]
    assert archive.image("images/shots/c.jpg") == JPEG_C


def test_for_the_corpus_drops_the_sensors_and_rewrites_the_held_out_lines(
    tmp_path: Path,
) -> None:
    source = v4_archive(tmp_path / "v4.r49")
    held_out = tmp_path / "held-out.txt"
    held_out.write_text("west/a.jpg\nwest/shots/c.jpg\neast/b.jpg\n")

    convert("--corpus", held_out, source, tmp_path / "v5.r49")

    archive = r49.load(tmp_path / "v5.r49")
    assert archive.sensors == []
    assert "sensors.json" not in archive.entries()
    assert held_out.read_text() == "west/a.jpg\nwest/images/shots/c.jpg\neast/b.jpg\n"
