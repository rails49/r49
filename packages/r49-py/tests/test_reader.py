"""The reader beyond what a conformance case asserts: loading a folder, the bytes
it hands back, the image mismatches in order, the whole fit result and the
vocabulary questions."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

import r49

JPEG = b"\xff\xd8\xff\xd9"


def manifest(calibration: dict[str, Any] | None = None, **extra: Any) -> r49.Manifest:
    layout: dict[str, Any] = {"scale": "HO"}
    if calibration is not None:
        layout["calibration"] = calibration
    data = {
        "version": 5,
        "id": "a",
        "layout": layout,
        "camera": {"resolution": {"width": 4, "height": 3}},
        "reference": "a.jpg",
    }
    return r49.parse_manifest(json.dumps(data | extra).encode())


def point(x: float, y: float, z: float) -> dict[str, Any]:
    """A reference point whose image position is its layout position."""
    return {"px": {"x": x, "y": y}, "world": {"x": x, "y": y, "z": z}}


def layout_manifest(reference: str = "a.jpg") -> bytes:
    return json.dumps(
        {
            "version": 5,
            "id": "a",
            "layout": {"scale": "N"},
            "camera": {"resolution": {"width": 4, "height": 3}},
            "reference": reference,
        }
    ).encode()


def folder(root: Path, files: dict[str, bytes]) -> Path:
    for name, data in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    return root


def archive_at(tmp_path: Path) -> Path:
    return folder(
        tmp_path / "layout.r49",
        {"manifest.json": layout_manifest(), "a.jpg": JPEG, "images/shots/b.jpg": JPEG},
    )


class TestLoad:
    def test_hands_back_image_bytes_by_filename(self, tmp_path: Path) -> None:
        archive = r49.load(archive_at(tmp_path))
        assert [image.filename for image in archive.images] == ["a.jpg", "images/shots/b.jpg"]
        assert archive.image(archive.images[1].filename) == JPEG
        assert archive.image("absent.jpg") is None

    def test_lists_every_file_including_the_manifest(self, tmp_path: Path) -> None:
        assert r49.load(archive_at(tmp_path)).entries() == [
            "a.jpg",
            "images/shots/b.jpg",
            "manifest.json",
        ]

    def test_reads_an_image_with_no_label_file_and_an_empty_one_alike(self, tmp_path: Path) -> None:
        files = {
            "manifest.json": layout_manifest(),
            "a.jpg": JPEG,
            "a.jpg.json": b"{}",
            "images/b.jpg": JPEG,
        }
        archive = r49.load(folder(tmp_path / "layout.r49", files))
        for image in archive.images:
            assert (image.labeled_complete, image.labels, image.checked) == (False, [], [])
        assert archive.sensors == []
        layout = r49.load(archive_at(tmp_path)).manifest.layout
        assert layout.tracks == []
        assert "tracks" not in layout.model_fields_set

    def test_reads_track_nodes_in_order(self) -> None:
        track = {"nodes": [{"x": 2, "y": 3, "heading": 0.5}, {"x": 0, "y": 1, "heading": -3}]}
        data = {
            "version": 5,
            "id": "a",
            "layout": {"scale": "HO", "tracks": [track]},
            "camera": {"resolution": {"width": 4, "height": 3}},
            "reference": "a.jpg",
        }
        layout = r49.parse_manifest(json.dumps(data).encode()).layout
        nodes = [
            r49.TrackNode(x=2, y=3, heading=0.5),
            r49.TrackNode(x=0, y=1, heading=-3),
        ]
        assert layout.tracks == [r49.Track(nodes=nodes)]
        assert layout.tracks[0].clicks == []

    def test_reads_track_clicks_in_order_with_their_straight_marks(self) -> None:
        nodes = [{"x": 0, "y": 0, "heading": 0}, {"x": 9, "y": 0, "heading": 0}]
        clicks = [{"x": 0, "y": 0, "straight": True}, {"x": 9, "y": 0.5}, {"x": 4, "y": -0.5}]
        data = {
            "version": 5,
            "id": "a",
            "layout": {"scale": "HO", "tracks": [{"nodes": nodes, "clicks": clicks}]},
            "camera": {"resolution": {"width": 4, "height": 3}},
            "reference": "a.jpg",
        }
        layout = r49.parse_manifest(json.dumps(data).encode()).layout
        assert layout.tracks[0].clicks == [
            r49.Click(x=0, y=0, straight=True),
            r49.Click(x=9, y=0.5),
            r49.Click(x=4, y=-0.5),
        ]

    def test_reads_checked_points_in_order(self) -> None:
        checked = [{"x": 2, "y": 1.5}, {"x": 0, "y": 0}]
        label = r49.parse_label_file(json.dumps({"checked": checked}).encode(), "a.jpg.json")
        assert label.checked == [r49.CheckedPoint(x=2, y=1.5), r49.CheckedPoint(x=0, y=0)]

    def test_reads_the_sensors_file(self, tmp_path: Path) -> None:
        sensors = {
            "sensors": [
                {"id": "s1", "x": 1, "y": 2, "name": "siding"},
                {"id": "s2", "x": 3, "y": 4},
            ]
        }
        files = {
            "manifest.json": layout_manifest(),
            "a.jpg": JPEG,
            "sensors.json": json.dumps(sensors).encode(),
        }
        archive = r49.load(folder(tmp_path / "layout.r49", files))
        assert archive.sensors == [
            r49.Sensor(id="s1", x=1, y=2, name="siding"),
            r49.Sensor(id="s2", x=3, y=4),
        ]
        assert archive.image_mismatches() == []

    @pytest.mark.parametrize(
        ("name", "data"),
        [
            ("a.jpg.json", b'{"labels": [], "captured_at": "now"}'),
            ("sensors.json", b'{"sensors": [], "zone": "west"}'),
        ],
    )
    def test_names_the_file_with_an_unknown_key(
        self, tmp_path: Path, name: str, data: bytes
    ) -> None:
        files = {"manifest.json": layout_manifest(), "a.jpg": JPEG, name: data}
        with pytest.raises(r49.R49Error) as refused:
            r49.load(folder(tmp_path / "layout.r49", files))
        assert refused.value.rule == "manifest/unknown-key"
        assert name in str(refused.value)

    def test_refuses_a_version_4_manifest(self) -> None:
        data: dict[str, Any] = {
            "version": 4,
            "id": "a",
            "layout": {"scale": "HO"},
            "camera": {"resolution": {"width": 4, "height": 3}},
            "images": [],
        }
        with pytest.raises(r49.R49Error) as refused:
            r49.parse_manifest(json.dumps(data).encode())
        assert refused.value.rule == "manifest/version"

    def test_names_the_rule_when_refusing(self, tmp_path: Path) -> None:
        root = folder(tmp_path / "layout.r49", {"manifest.json": b"{}", "stray.txt": b""})
        with pytest.raises(r49.R49Error) as refused:
            r49.load(root)
        assert refused.value.rule == "manifest/version"

    def test_reports_a_missing_reference_image_then_orphans(self, tmp_path: Path) -> None:
        files = {
            "manifest.json": layout_manifest("b.jpg"),
            "c.jpg": JPEG,
            "images/d.jpg": JPEG,
            "images/d.jpg.json": b"{}",
            "images/e.jpg.json": b"{}",
            "shots/f.jpg": JPEG,
        }
        archive = r49.load(folder(tmp_path / "layout.r49", files))
        assert archive.image_mismatches() == [
            r49.ImageMismatch("images/missing", "b.jpg"),
            r49.ImageMismatch("images/orphan", "c.jpg"),
            r49.ImageMismatch("images/orphan", "images/e.jpg.json"),
            r49.ImageMismatch("images/orphan", "shots/f.jpg"),
        ]
        assert r49.load(archive_at(tmp_path / "other")).image_mismatches() == []

    def test_reads_class_under_its_manifest_key(self) -> None:
        label = {
            "id": "a",
            "class": "stock.loco",
            "p0": {"x": 0, "y": 0},
            "p1": {"x": 1, "y": 1},
            "provenance": "corrected",
            "proposed_by": "v1",
        }
        data = json.dumps({"labels": [label]}).encode()
        read = r49.parse_label_file(data, "a.jpg.json").labels[0]
        assert (read.class_, read.provenance, read.proposed_by) == ("stock.loco", "corrected", "v1")


class TestFolder:
    FILES = {
        "manifest.json": layout_manifest(),
        "a.jpg": JPEG,
        "images/shots/a.jpg": JPEG,
        "images/shots/.DS_Store": b"x",
        ".DS_Store": b"x",
        ".hidden/notes.txt": b"x",
    }

    def test_reads_a_directory_given_as_a_path_or_a_string(self, tmp_path: Path) -> None:
        root = folder(tmp_path / "layout.r49", self.FILES)
        for source in (root, str(root)):
            archive = r49.load(source)
            assert archive.image("images/shots/a.jpg") == JPEG
            assert archive.image("absent.jpg") is None

    def test_lists_files_and_ignores_every_dot_path(self, tmp_path: Path) -> None:
        archive = r49.load(folder(tmp_path / "layout.r49", self.FILES))
        assert archive.entries() == ["a.jpg", "images/shots/a.jpg", "manifest.json"]
        assert archive.image_mismatches() == []

    def test_reads_no_file_under_a_dot_path(self, tmp_path: Path) -> None:
        archive = r49.load(folder(tmp_path / "layout.r49", self.FILES))
        assert archive.image(".DS_Store") is None
        assert archive.image("images/shots/.DS_Store") is None
        assert archive.image(".hidden/notes.txt") is None
        assert archive.image("./images/shots/a.jpg") is None

    def test_a_name_that_leaves_the_archive_is_absent(self, tmp_path: Path) -> None:
        (tmp_path / "x").write_bytes(JPEG)
        archive = r49.load(folder(tmp_path / "layout.r49", self.FILES))
        assert archive.image("../x") is None
        assert archive.image(str(tmp_path / "x")) is None

    def test_a_directory_or_a_path_through_a_file_is_absent(self, tmp_path: Path) -> None:
        archive = r49.load(folder(tmp_path / "layout.r49", self.FILES))
        assert archive.image("images/shots") is None
        assert archive.image("images/shots/") is None
        assert archive.image("") is None
        assert archive.image("images/shots/a.jpg/x") is None
        assert archive.image("images/shots//a.jpg") is None

    def test_a_manifest_naming_a_dot_path_reports_it_missing(self, tmp_path: Path) -> None:
        files = {"manifest.json": layout_manifest(".a.jpg"), ".a.jpg": JPEG}
        archive = r49.load(folder(tmp_path / "layout.r49", files))
        assert archive.image_mismatches() == [r49.ImageMismatch("images/missing", ".a.jpg")]

    def test_reads_a_link_to_a_file_as_that_file_and_leaves_out_other_links(
        self, tmp_path: Path
    ) -> None:
        folder(tmp_path / "elsewhere", {"ref.jpg": JPEG, "b.jpg": b"b", "shots/c.jpg": JPEG})
        root = folder(tmp_path / "layout.r49", {"manifest.json": layout_manifest("ref.jpg")})
        (root / "images").mkdir()
        (root / "ref.jpg").symlink_to(Path("..", "elsewhere", "ref.jpg"))
        (root / "images" / "b.jpg").symlink_to(Path("..", "..", "elsewhere", "b.jpg"))
        (root / "images" / "shots").symlink_to(Path("..", "..", "elsewhere", "shots"))
        (root / "images" / "broken.jpg").symlink_to(Path("..", "..", "elsewhere", "absent.jpg"))

        archive = r49.load(root)

        assert archive.entries() == ["images/b.jpg", "manifest.json", "ref.jpg"]
        assert [image.filename for image in archive.images] == ["images/b.jpg", "ref.jpg"]
        assert archive.image("images/b.jpg") == b"b"
        assert archive.image_mismatches() == []

    def test_refuses_a_folder_with_no_manifest(self, tmp_path: Path) -> None:
        with pytest.raises(r49.R49Error) as refused:
            r49.load(folder(tmp_path / "layout.r49", {"a.jpg": JPEG}))
        assert refused.value.rule == "archive/no-manifest"

    def test_refuses_a_file_as_having_no_manifest(self, tmp_path: Path) -> None:
        path = tmp_path / "layout.r49"
        path.write_bytes(layout_manifest())
        with pytest.raises(r49.R49Error) as refused:
            r49.load(path)
        assert refused.value.rule == "archive/no-manifest"

    def test_a_path_that_does_not_exist_is_no_verdict_on_an_archive(self, tmp_path: Path) -> None:
        with pytest.raises(FileNotFoundError):
            r49.load(tmp_path / "absent.r49")


class TestFit:
    def test_uses_the_typescript_packages_names(self) -> None:
        assert {"calibration_fit", "LeftOutPoint", "CalibrationPair"} <= set(r49.__all__)
        assert not hasattr(r49, "fit")
        assert not hasattr(r49, "LeftOut")

    def test_reports_pairs_by_point_index(self) -> None:
        result = r49.calibration_fit(
            manifest(
                {
                    "points": [point(0, 0, 0), point(0, 0, 9), point(10, 0, 0), point(0, 10, 9)],
                    "camera_height_mm": 100,
                }
            )
        )
        assert result.pairs == ((0, 2), (1, 3))
        assert result.left_out == ()

    def test_leaves_out_points_off_the_reference_plane_without_a_camera_height(self) -> None:
        result = r49.calibration_fit(
            manifest({"points": [point(0, 0, 0), point(10, 0, 0), point(0, 10, 5)]})
        )
        assert result.left_out == (r49.LeftOutPoint(2, "off-reference-plane"),)
        assert result.camera_height_fits is None

    def test_leaves_out_points_at_or_above_the_camera(self) -> None:
        points = [point(0, 0, 0), point(10, 0, 0), point(0, 10, 100), point(5, 5, 120)]
        result = r49.calibration_fit(manifest({"points": points, "camera_height_mm": 100}))
        assert result.left_out == (
            r49.LeftOutPoint(2, "above-camera"),
            r49.LeftOutPoint(3, "above-camera"),
        )
        assert result.camera_height_fits is False

    def test_leaves_out_a_point_with_no_partner_at_its_height(self) -> None:
        points = [point(0, 0, 0), point(10, 0, 0), point(0, 10, 7)]
        result = r49.calibration_fit(manifest({"points": points, "camera_height_mm": 100}))
        assert result.left_out == (r49.LeftOutPoint(2, "no-partner"),)
        assert result.pairs == ((0, 1),)

    def test_reports_the_first_reason_that_applies(self) -> None:
        # Alone at its height and off the reference plane: off the plane wins.
        result = r49.calibration_fit(
            manifest({"points": [point(0, 0, 3)], "reference_height_mm": 0})
        )
        assert result.left_out == (r49.LeftOutPoint(0, "off-reference-plane"),)

    def test_camera_height_fits_when_above_every_point(self) -> None:
        points = [point(0, 0, 0), point(10, 0, 0)]
        fits = r49.calibration_fit(manifest({"points": points, "camera_height_mm": 1}))
        assert fits.camera_height_fits is True
        empty = r49.calibration_fit(manifest({"points": [], "camera_height_mm": 5}))
        assert empty.camera_height_fits is True
        below = r49.calibration_fit(
            manifest({"points": [point(0, 0, 230)], "camera_height_mm": 115})
        )
        assert below.camera_height_fits is False

    def test_has_no_dpt_with_the_camera_at_or_below_the_reference_plane(self) -> None:
        points = [point(0, 0, 0), point(10, 0, 0)]
        result = r49.calibration_fit(
            manifest({"points": points, "camera_height_mm": 1, "reference_height_mm": 1})
        )
        assert (result.camera_height_fits, result.dpt) == (True, None)


class TestVocabulary:
    def test_knows_classes_in_the_data_file_segment_by_segment(self) -> None:
        assert r49.is_known_class("stock.loco.steam")
        assert not r49.is_known_class("stockyard")
        assert not r49.is_known_class("loco.steam")
        assert not r49.is_known_class("")

    def test_lists_subtypes_in_authored_order_and_skips_properties(self) -> None:
        node: dict[str, Any] = {"loco": {}, "width_mm": 3, "freight": {}}
        assert [name for name, _ in r49.vocabulary_subtypes(node)] == ["loco", "freight"]

    def test_segment_prefix_never_matches_inside_a_segment(self) -> None:
        assert r49.is_segment_prefix("stock", "stock")
        assert r49.is_segment_prefix("stock", "stock.loco")
        assert not r49.is_segment_prefix("stock", "stockyard")


class TestCheckedReasons:
    def test_are_the_six_in_the_data_file_in_order(self) -> None:
        assert r49.CHECKED_REASONS == (
            "shadow or light",
            "hand or object",
            "car on the next track",
            "car end",
            "scenery",
            "other",
        )

    def test_a_checked_point_keeps_its_reason_and_has_none_when_absent(
        self, tmp_path: Path
    ) -> None:
        label = {"checked": [{"x": 1, "y": 2, "reason": "scenery"}, {"x": 3, "y": 4}]}
        root = folder(
            tmp_path / "a.r49",
            {
                "manifest.json": layout_manifest(),
                "a.jpg": JPEG,
                "a.jpg.json": json.dumps(label).encode(),
            },
        )
        [image] = r49.load(root).images
        assert [p.reason for p in image.checked] == ["scenery", None]
