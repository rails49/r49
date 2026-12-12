"""``r49-submit`` through its entry point. The box is a folder served over
HTTP with the occupancy service's list route, the clone is a temporary git
checkout, and the environment gives the handle, the date and the validator
in place of ``gh``, the clock and the clone's own build."""

from __future__ import annotations

import hashlib
import json
import subprocess
import threading
from collections.abc import Iterator
from datetime import date
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import unquote

import pytest

from r49_submit.submit import Environment, run

VALIDATOR = Path(__file__).resolve().parents[2] / "r49-validate" / "dist" / "cli.js"
ID = "aBcDeFgHiJk"
TODAY = date(2026, 12, 12)


def jpeg(n: int) -> bytes:
    return b"\xff\xd8" + n.to_bytes(2, "big") + b"\xff\xd9"


def car(x: float) -> dict[str, Any]:
    """A car whose span's midpoint is at ``(x, 100)``."""
    return {
        "id": f"c{x:g}",
        "class": "stock",
        "p0": {"x": x - 10, "y": 100},
        "p1": {"x": x + 10, "y": 100},
        "provenance": "human",
    }


def labels(complete: bool = True, *cars: float) -> bytes:
    return json.dumps({"labeled_complete": complete, "labels": [car(x) for x in cars]}).encode()


def manifest(
    id: str = ID, name: str = "Bear Creek & Western", reference: str = "ref.jpg", **layout: Any
) -> bytes:
    return json.dumps(
        {
            "version": 5,
            "id": id,
            "layout": {"name": name, "scale": "HO", **layout},
            "camera": {"resolution": {"width": 1920, "height": 1080}},
            "reference": reference,
        }
    ).encode()


def write(root: Path, files: dict[str, bytes]) -> None:
    for name, data in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)


def files_under(root: Path) -> dict[str, bytes]:
    return {
        p.relative_to(root).as_posix(): p.read_bytes()
        for p in sorted(root.rglob("*"))
        if p.is_file() and ".git" not in p.relative_to(root).parts
    }


class Box:
    """A box's archive: a folder served at ``<address>/archive/``."""

    def __init__(self, root: Path) -> None:
        self.root = root
        folder = root

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                if not self.path.startswith("/live/archive/"):
                    self.send_error(404)
                    return
                path = unquote(self.path.removeprefix("/live/archive/"))
                if path == "":
                    listed = [
                        {
                            "path": name,
                            "size": len(data),
                            "sha256": hashlib.sha256(data).hexdigest(),
                        }
                        for name, data in files_under(folder).items()
                    ]
                    body = json.dumps({"files": listed}).encode()
                elif (folder / path).is_file():
                    body = (folder / path).read_bytes()
                else:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, format: str, *args: Any) -> None:
                pass

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.address = f"http://127.0.0.1:{self.server.server_address[1]}/live"


@pytest.fixture
def box(tmp_path: Path) -> Iterator[Box]:
    served = Box(tmp_path / "box")
    yield served
    served.server.shutdown()
    served.server.server_close()


def git(cwd: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


@pytest.fixture
def clone(tmp_path: Path) -> Path:
    """A clone of r49 with an empty corpus, committed."""
    root = tmp_path / "clone"
    write(root, {"archives/held-out.txt": b""})
    return root


def commit(root: Path) -> None:
    git(root, "init", "-q", "-b", "main")
    git(root, "add", "-A")
    git(root, "-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "corpus")


class Result:
    def __init__(self, code: int, out: str, err: str) -> None:
        self.code, self.out, self.err = code, out, err


def submit(clone: Path, box: Box) -> Result:
    """Commits the clone as it is, then runs the command in it as ``alice``."""
    commit(clone)
    out: list[str] = []
    err: list[str] = []
    code = run(
        [box.address],
        Environment(
            cwd=clone,
            handle=lambda: "alice",
            today=lambda: TODAY,
            validator=["node", str(VALIDATOR)],
            out=out.append,
            err=err.append,
        ),
    )
    return Result(code, "".join(out), "".join(err))


def test_brings_the_labeled_complete_images_and_not_the_others(clone: Path, box: Box) -> None:
    write(
        box.root,
        {
            "manifest.json": manifest(),
            "ref.jpg": jpeg(0),
            "images/a.jpg": jpeg(1),
            "images/a.jpg.json": labels(True, 100),
            "images/b.jpg": jpeg(2),
            "images/b.jpg.json": labels(True, 300),
            "images/c.jpg": jpeg(3),
            "images/c.jpg.json": labels(True),
            "images/wip.jpg": jpeg(4),
            "images/wip.jpg.json": labels(False, 500),
        },
    )

    result = submit(clone, box)

    assert result.code == 0, result.err
    folder = clone / "archives/alice/bear-creek-western-2026-12-12.r49"
    held = files_under(folder)
    assert sorted(held) == [
        "images/a.jpg",
        "images/a.jpg.json",
        "images/b.jpg",
        "images/b.jpg.json",
        "images/c.jpg",
        "images/c.jpg.json",
        "manifest.json",
        "ref.jpg",
    ]
    for name, data in held.items():
        assert data == (box.root / name).read_bytes()


def box_archive(box: Box, **files: bytes) -> None:
    """A box archive of ``ID`` with the reference image ``ref.jpg``, plus ``files``."""
    write(box.root, {"manifest.json": manifest(), "ref.jpg": jpeg(0), **files})


def test_a_new_folder_holds_the_manifest_and_the_reference_image(clone: Path, box: Box) -> None:
    box_archive(box)

    result = submit(clone, box)

    assert result.code == 0, result.err
    folder = clone / "archives/alice/bear-creek-western-2026-12-12.r49"
    assert files_under(folder) == {"manifest.json": manifest(), "ref.jpg": jpeg(0)}
    assert result.out.startswith(
        "archives/alice/bear-creek-western-2026-12-12.r49 (new): "
        "no archive of Bear Creek & Western under archives/alice/\n"
    )


def test_a_taken_name_ends_in_b_and_the_output_says_what_changed(clone: Path, box: Box) -> None:
    write(
        clone,
        {
            "archives/alice/bear-creek-western-2026-12-12.r49/manifest.json": manifest(
                id="zYxWvUtSrQp",
                tracks=[
                    {"nodes": [{"x": 0, "y": 0, "heading": 0}, {"x": 9, "y": 0, "heading": 0}]}
                ],
            ),
            "archives/alice/bear-creek-western-2026-12-12.r49/ref.jpg": jpeg(9),
        },
    )
    box_archive(box)

    result = submit(clone, box)

    assert result.code == 0, result.err
    assert (clone / "archives/alice/bear-creek-western-2026-12-12b.r49/ref.jpg").exists()
    assert result.out.startswith(
        "archives/alice/bear-creek-western-2026-12-12b.r49 (new): the tracks and the reference "
        "image changed since archives/alice/bear-creek-western-2026-12-12.r49\n"
    )


CORPUS = "archives/alice/yard.r49"


def corpus_archive(clone: Path, **files: bytes) -> None:
    """The corpus archive of ``ID`` at ``CORPUS``, with ``ref.jpg``, plus ``files``."""
    write(
        clone,
        {
            f"{CORPUS}/{name}": data
            for name, data in {"manifest.json": manifest(), "ref.jpg": jpeg(0), **files}.items()
        },
    )


def test_an_image_the_corpus_holds_is_left_alone_with_its_labels(clone: Path, box: Box) -> None:
    corpus_archive(clone, **{"images/a.jpg": jpeg(1), "images/a.jpg.json": labels(True, 100)})
    box_archive(
        box,
        **{
            "images/a.jpg": jpeg(1),
            "images/a.jpg.json": labels(True, 900),
            "images/b.jpg": jpeg(2),
            "images/b.jpg.json": labels(True, 300),
        },
    )

    result = submit(clone, box)

    assert result.code == 0, result.err
    assert (clone / CORPUS / "images/a.jpg.json").read_bytes() == labels(True, 100)
    assert (clone / CORPUS / "images/b.jpg.json").read_bytes() == labels(True, 300)
    assert result.out == (
        f"{CORPUS}\n"
        "added (1)\n  images/b.jpg\n"
        "left alone (2)\n  ref.jpg\n  images/a.jpg\n"
        "held out (0)\n"
    )


def test_a_filename_with_other_bytes_stops_with_the_clone_unchanged(clone: Path, box: Box) -> None:
    corpus_archive(clone, **{"images/a.jpg": jpeg(1), "images/a.jpg.json": labels(True, 100)})
    box_archive(
        box,
        **{
            "images/b.jpg": jpeg(2),
            "images/b.jpg.json": labels(True, 300),
            "images/a.jpg": jpeg(7),
            "images/a.jpg.json": labels(True, 100),
        },
    )
    before = files_under(clone)

    result = submit(clone, box)

    assert result.code == 1
    assert "images/a.jpg" in result.err
    assert files_under(clone) == before


def test_a_reference_image_another_archive_holds_comes_without_its_label_file(
    clone: Path, box: Box
) -> None:
    write(
        clone,
        {
            "archives/bob/other.r49/manifest.json": manifest(id="zYxWvUtSrQp", name="Other"),
            "archives/bob/other.r49/ref.jpg": jpeg(0),
            "archives/bob/other.r49/ref.jpg.json": labels(True, 100),
        },
    )
    box_archive(box, **{"ref.jpg.json": labels(True, 100)})

    result = submit(clone, box)

    assert result.code == 0, result.err
    folder = clone / "archives/alice/bear-creek-western-2026-12-12.r49"
    assert sorted(files_under(folder)) == ["manifest.json", "ref.jpg"]


def test_a_reference_image_no_other_archive_holds_comes_with_its_label_file(
    clone: Path, box: Box
) -> None:
    box_archive(box, **{"ref.jpg.json": labels(True, 100)})

    result = submit(clone, box)

    assert result.code == 0, result.err
    folder = clone / "archives/alice/bear-creek-western-2026-12-12.r49"
    assert sorted(files_under(folder)) == ["manifest.json", "ref.jpg", "ref.jpg.json"]


def test_every_fifth_placement_is_held_out_with_all_its_images(clone: Path, box: Box) -> None:
    # Seven placements in the corpus, one image each, the fifth held out. A
    # placement is where the cars stand: here, one car at x = 100 k.
    old = {f"images/p{k}.jpg": jpeg(k) for k in range(1, 8)}
    old_labels = {f"images/p{k}.jpg.json": labels(True, 100 * k) for k in range(1, 8)}
    corpus_archive(clone, **old, **old_labels)
    (clone / "archives/held-out.txt").write_text(f"{ID}/images/p5.jpg\n")
    # Four new placements; the third has two images. And a new image of the
    # held-out placement.
    box_archive(
        box,
        **old,
        **old_labels,
        **{
            "images/n1.jpg": jpeg(11),
            "images/n1.jpg.json": labels(True, 1100),
            "images/n2.jpg": jpeg(12),
            "images/n2.jpg.json": labels(True, 1200),
            "images/n3a.jpg": jpeg(13),
            "images/n3a.jpg.json": labels(True, 1300),
            "images/n3b.jpg": jpeg(23),
            "images/n3b.jpg.json": labels(True, 1300),
            "images/n4.jpg": jpeg(14),
            "images/n4.jpg.json": labels(True, 1400),
            "images/q5.jpg": jpeg(15),
            "images/q5.jpg.json": labels(True, 500),
        },
    )

    result = submit(clone, box)

    assert result.code == 0, result.err
    assert (clone / "archives/held-out.txt").read_text() == (
        f"{ID}/images/p5.jpg\n"
        f"{ID}/images/n3a.jpg\n"
        f"{ID}/images/n3b.jpg\n"
        f"{ID}/images/q5.jpg\n"
    )
    assert result.out.endswith(
        f"held out (3)\n  {ID}/images/n3a.jpg\n  {ID}/images/n3b.jpg\n  {ID}/images/q5.jpg\n"
    )


def test_the_sensors_file_is_not_copied(clone: Path, box: Box) -> None:
    box_archive(box, **{"sensors.json": b'{"sensors": [{"id": "s1", "x": 1, "y": 2}]}'})

    result = submit(clone, box)

    assert result.code == 0, result.err
    folder = clone / "archives/alice/bear-creek-western-2026-12-12.r49"
    assert not (folder / "sensors.json").exists()


def test_a_blocking_rule_stops_with_its_id_and_the_clone_unchanged(clone: Path, box: Box) -> None:
    unknown = dict(car(100), **{"class": "stock.spaceship"})
    box_archive(
        box,
        **{
            "images/a.jpg": jpeg(1),
            "images/a.jpg.json": json.dumps(
                {"labeled_complete": True, "labels": [unknown]}
            ).encode(),
        },
    )
    before = files_under(clone)

    result = submit(clone, box)

    assert result.code == 1
    assert "labels/class" in result.err
    assert files_under(clone) == before
    assert not (clone / "archives/alice").exists()
