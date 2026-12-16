"""Every case in ``conformance/cases/``, run through this package.

Cases assert an outcome (accept or reject, the rule id, DPT, residual, image
mismatches, the exclusion zones read, and for an archive the images, sensors and
blocks read and the blocks' lengths) and never a message: the id is the
contract, the wording is not.
A case whose input is ``track.json`` asserts points on the curve between nodes
and the nearest point on a track instead, and one whose input is ``zones.json``
which points are in an exclusion zone.
Every archive case is read from its folder, ``archive.r49``, but for one that
holds a file there to be refused.
``conformance/README.md`` defines a case; this is the Python way of running one.
"""

from __future__ import annotations

import json
import math
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest

import r49

CASES = Path(__file__).resolve().parents[3] / "conformance" / "cases"


@dataclass(frozen=True)
class Outcome:
    """What this package made of a case's input."""

    result: str
    rule: str | None = None
    dpt: float | None = None
    residual: float | None = None
    image_mismatches: tuple[r49.ImageMismatch, ...] = ()
    exclusion_zones: tuple[dict[str, Any], ...] = ()
    """The exclusion zones read, as the manifest holds them."""
    read: dict[str, list[dict[str, Any]]] | None = None
    """The images and sensors read, as their files hold them; None for a bare
    manifest, which holds neither."""
    blocks: tuple[dict[str, Any], ...] = ()
    """The blocks read, as the sensors file holds them."""
    block_lengths: dict[str, int | str] | None = None
    """Each block's length in whole mm, or the reason there is none, by name."""


def judge(case: Path) -> Outcome:
    """Run a case's input through the package. A refusal is an R49Error;
    anything else raised is a bug, not a verdict, and propagates."""
    archive = case / "archive.r49"
    manifest = case / "manifest.json"
    inputs = [path for path in (archive, manifest) if path.exists()]
    assert len(inputs) == 1, f"{case.name} holds {len(inputs)} of archive.r49 and manifest.json"
    if archive.exists():
        return judge_archive(archive)
    try:
        # Python parses a bare manifest on its own, so it is exempt from
        # archive/no-manifest and the image rules without a placeholder archive.
        parsed = r49.parse_manifest(manifest.read_bytes())
    except r49.R49Error as err:
        return Outcome("reject", rule=err.rule)
    result = r49.calibration_fit(parsed)
    return Outcome(
        "accept",
        dpt=result.dpt,
        residual=result.residual,
        exclusion_zones=zones_as_files(parsed),
    )


def judge_archive(source: str | os.PathLike[str]) -> Outcome:
    """Load an archive and report what the package made of it."""
    try:
        loaded = r49.load(source)
    except r49.R49Error as err:
        return Outcome("reject", rule=err.rule)
    result = r49.calibration_fit(loaded.manifest)
    sensors = {sensor.id: sensor for sensor in loaded.sensors}
    return Outcome(
        "accept",
        dpt=result.dpt,
        residual=result.residual,
        image_mismatches=tuple(loaded.image_mismatches()),
        exclusion_zones=zones_as_files(loaded.manifest),
        read={
            "images": [as_file(image) for image in loaded.images],
            "sensors": [as_file(sensor) for sensor in loaded.sensors],
        },
        blocks=tuple(as_file(block) for block in loaded.blocks),
        block_lengths={
            block.name: r49.block_length(
                loaded.manifest, sensors[f"{block.name}.A"], sensors[f"{block.name}.B"]
            )
            for block in loaded.blocks
        },
    )


def zones_as_files(manifest: r49.Manifest) -> tuple[dict[str, Any], ...]:
    return tuple(as_file(zone) for zone in manifest.layout.exclusion_zones)


def as_file(model: r49.Image | r49.Sensor | r49.Block | r49.ExclusionZone) -> dict[str, Any]:
    """A model as its file holds it, an absent optional key left out."""
    return model.model_dump(mode="json", by_alias=True, exclude_none=True)


def disagreements(expected: dict[str, Any], outcome: Outcome) -> list[str]:
    """Where ``outcome`` disagrees with ``expected``, one line each."""
    if expected["result"] != outcome.result:
        got = f"reject ({outcome.rule})" if outcome.result == "reject" else "accept"
        return [f"expected {expected['result']}, got {got}"]
    if outcome.result == "reject":
        rule = expected["rule"]
        return [] if rule == outcome.rule else [f"expected rule {rule}, got {outcome.rule}"]

    found: list[str] = []
    for key, got in (("dpt", outcome.dpt), ("residual", outcome.residual)):
        if key not in expected:
            continue
        want = expected[key]
        if want is None or got is None:
            if want != got:
                found.append(f"expected {key} {want}, got {got}")
        elif "tolerance" not in expected:
            found.append(f"{key} is a number, so expected.json needs a tolerance")
        elif not math.fabs(got - want) <= expected["tolerance"]:
            found.append(f"expected {key} {want} ± {expected['tolerance']}, got {got}")

    # Order does not matter. A missing key means no mismatches.
    want = sorted((m["rule"], m["filename"]) for m in expected.get("image_mismatches", []))
    got = sorted((m.rule, m.filename) for m in outcome.image_mismatches)
    if want != got:
        found.append(f"expected image mismatches {want}, got {got}")

    # A missing key means no exclusion zones.
    zones = list(outcome.exclusion_zones)
    if expected.get("exclusion_zones", []) != zones:
        found.append(f"expected exclusion zones {expected.get('exclusion_zones')}, got {zones}")

    # An accepted archive's expected.json must hold what was read.
    if outcome.read is not None:
        for key, read in outcome.read.items():
            if key not in expected:
                found.append(f"an accepted archive's expected.json needs {key}")
            elif expected[key] != read:
                found.append(f"expected {key} {expected[key]}, got {read}")
        # A missing key means no blocks.
        blocks = list(outcome.blocks)
        if expected.get("blocks", []) != blocks:
            found.append(f"expected blocks {expected.get('blocks')}, got {blocks}")
        lengths = outcome.block_lengths or {}
        for name, length in expected.get("block_lengths", {}).items():
            if lengths.get(name) != length:
                found.append(f"expected block {name} {length}, got {lengths.get(name)}")
    return found


def track_disagreements(expected: dict[str, Any], tracks: list[r49.Track]) -> list[str]:
    """Where this package's curve through ``tracks`` disagrees with a track
    case's ``expected``, one line each. Each coordinate and distance must be
    within ``tolerance``; each heading must be in (−π, π] and within
    ``tolerance`` of the expected direction, modulo 2π."""
    tolerance = expected["tolerance"]
    found: list[str] = []

    def near(what: str, got: float, want: float) -> None:
        if not math.fabs(got - want) <= tolerance:
            found.append(f"{what}: expected {want} ± {tolerance}, got {got}")

    def heading(what: str, got: float, want: float) -> None:
        if not -math.pi < got <= math.pi:
            found.append(f"{what}: heading {got} is outside (−π, π]")
        elif not math.fabs(r49.wrap_angle(got - want)) <= tolerance:
            found.append(f"{what}: expected heading {want} ± {tolerance}, got {got}")

    for p in expected["points"]:
        what = f"track {p['track']} segment {p['segment']} t {p['t']}"
        track: int = p["track"]
        i: int = p["segment"]
        nodes = tracks[track].nodes
        s = r49.segment(nodes[i], nodes[i + 1])
        at = r49.point_at(s, p["t"])
        near(f"{what} x", at.x, p["x"])
        near(f"{what} y", at.y, p["y"])
        heading(what, r49.heading_at(s, p["t"]), p["heading"])
    for n in expected["nearest"]:
        what = f"nearest ({n['at']['x']}, {n['at']['y']})"
        got = r49.nearest_on_track(tracks, r49.Point.model_validate(n["at"]))
        if got is None:
            found.append(f"{what}: expected a point, got None")
            continue
        if got.track != n["track"]:
            found.append(f"{what}: expected track {n['track']}, got {got.track}")
        near(f"{what} x", got.point.x, n["x"])
        near(f"{what} y", got.point.y, n["y"])
        near(f"{what} distance", got.distance, n["distance"])
        heading(what, got.heading, n["heading"])
    return found


def zone_disagreements(expected: dict[str, Any], zones: list[r49.ExclusionZone]) -> list[str]:
    """Where this package's answer for the points of a zone case disagrees with
    ``expected``, one line each."""
    found: list[str] = []
    for p in expected["points"]:
        got = r49.in_exclusion_zone(zones, r49.Point.model_validate(p["at"]))
        if got != p["in"]:
            found.append(f"({p['at']['x']}, {p['at']['y']}): expected in {p['in']}, got {got}")
    return found


def expected_of(case: Path) -> dict[str, Any]:
    return json.loads((case / "expected.json").read_text(encoding="utf-8"))


def tracks_of(case: Path) -> list[r49.Track]:
    data = json.loads((case / "track.json").read_text(encoding="utf-8"))
    return [r49.Track.model_validate(track) for track in data["tracks"]]


def zones_of_case(case: Path) -> list[r49.ExclusionZone]:
    data = json.loads((case / "zones.json").read_text(encoding="utf-8"))
    return [r49.ExclusionZone.model_validate(zone) for zone in data["exclusion_zones"]]


ALL = sorted(path for path in CASES.iterdir() if path.is_dir())
TRACK = [c for c in ALL if (c / "track.json").exists()]
ZONES = [c for c in ALL if (c / "zones.json").exists()]
VERDICT = [c for c in ALL if c not in TRACK and c not in ZONES]
FILE = [c for c in VERDICT if (c / "archive.r49").is_file()]


def test_every_case_holds_one_input() -> None:
    inputs = ("archive.r49", "manifest.json", "track.json", "zones.json")
    assert [c.name for c in ALL if sum((c / name).exists() for name in inputs) != 1] == []


@pytest.mark.parametrize("case", VERDICT, ids=[path.name for path in VERDICT])
def test_case(case: Path) -> None:
    assert disagreements(expected_of(case), judge(case)) == []


@pytest.mark.parametrize("case", TRACK, ids=[path.name for path in TRACK])
def test_track_case(case: Path) -> None:
    assert track_disagreements(expected_of(case), tracks_of(case)) == []


@pytest.mark.parametrize("case", ZONES, ids=[path.name for path in ZONES])
def test_zone_case(case: Path) -> None:
    assert zone_disagreements(expected_of(case), zones_of_case(case)) == []


REJECTED = {expected_of(c)["rule"] for c in VERDICT if expected_of(c)["result"] == "reject"}
REPORTED = {m["rule"] for c in VERDICT for m in expected_of(c).get("image_mismatches", [])}
IMAGE_RULES = [rule for rule in r49.FORMAT_RULES if rule.startswith("images/")]


def test_an_archive_that_is_a_file_is_refused_and_every_other_is_a_folder() -> None:
    assert FILE != []
    assert [c.name for c in FILE if expected_of(c).get("rule") != "archive/no-manifest"] == []


def test_every_format_rule_id_but_the_image_rules_is_rejected_at_least_once() -> None:
    missing = [r for r in r49.FORMAT_RULES if r not in IMAGE_RULES and r not in REJECTED]
    assert missing == []


def test_each_image_rule_is_reported_at_least_once_and_never_rejected() -> None:
    assert [rule for rule in IMAGE_RULES if rule not in REPORTED] == []
    assert [rule for rule in IMAGE_RULES if rule in REJECTED] == []


def test_cases_name_only_format_rule_ids() -> None:
    assert (REJECTED | REPORTED) - set(r49.FORMAT_RULES) == set()
