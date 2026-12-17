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

from r49_submit.submit import Environment, GhGitHub, pull_request_state, remote_of, run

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


class Copy:
    """The box's copy of the corpus: the commit it is at, the files changed
    since, by path under ``archives/``, and the files deleted since."""

    def __init__(
        self, commit: str, changed: dict[str, bytes] | None = None, deleted: list[str] | None = None
    ) -> None:
        self.commit = commit
        self.changed = changed or {}
        self.deleted = deleted or []


class Box:
    """A box's archive: a folder served at ``<address>/archive/``, which
    deletes as the service does, and counts the requests to bring its copy of
    the corpus to ``main``. With ``copy`` it serves its copy of the corpus at
    ``<address>/corpus/``; with none it answers 404 there, as a box with no
    copy does. ``refuse`` is the body of a 409 to the request to follow
    ``main``."""

    def __init__(self, root: Path) -> None:
        self.root = root
        self.followed = 0
        self.copy: Copy | None = None
        self.refuse: str | None = None
        folder = root
        served = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                if "Origin" in self.headers:
                    self.send_error(400)
                    return
                if self.path != "/live/corpus/main":
                    self.send_error(404)
                    return
                served.followed += 1
                body = (served.refuse or "").encode()
                self.send_response(200 if served.refuse is None else 409)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def corpus(self, path: str) -> None:
                copy = served.copy
                if "Origin" in self.headers:
                    self.send_error(400)
                    return
                if copy is None:
                    self.send_error(404)
                    return
                if path == "changes":
                    body = json.dumps(
                        {
                            "commit": copy.commit,
                            "changed": list(copy.changed),
                            "deleted": copy.deleted,
                        }
                    ).encode()
                elif path in copy.changed:
                    body = copy.changed[path]
                else:
                    self.send_error(404)
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_DELETE(self) -> None:
                path = folder / unquote(self.path.removeprefix("/live/archive/"))
                etag = f'"{hashlib.sha256((folder / "manifest.json").read_bytes()).hexdigest()}"'
                if "Origin" in self.headers:
                    self.send_error(400)
                elif "If-Match" not in self.headers:
                    self.send_error(428)
                elif self.headers["If-Match"] != etag:
                    self.send_error(412)
                elif not path.is_file():
                    self.send_error(404)
                else:
                    path.unlink()
                    self.send_response(204)
                    self.end_headers()

            def do_GET(self) -> None:
                if self.path.startswith("/live/corpus/"):
                    self.corpus(unquote(self.path.removeprefix("/live/corpus/")))
                    return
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
                if path == "manifest.json":
                    self.send_header("ETag", f'"{hashlib.sha256(body).hexdigest()}"')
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


def git(cwd: Path, *args: str) -> str:
    return subprocess.run(
        ["git", *args], cwd=cwd, check=True, capture_output=True, text=True
    ).stdout


class GitHub:
    """A stand-in for GitHub over the local bare remote. With ``merges`` it
    merges each pull request by moving the remote's main to its branch.
    Without ``merges`` the pull request waits for a review, and ``bypass``
    says whether the person may merge it past the review. A pull request is
    open until it is merged."""

    def __init__(self, remote: Path) -> None:
        self.remote = remote
        self.merges = True
        self.bypass = False
        self.opened: list[str] = []
        self.merged: set[str] = set()
        self.tried_past_review: list[str] = []

    def url(self, branch: str) -> str:
        return f"https://github.example.org/r49/pull/{self.opened.index(branch) + 1}"

    def can_push(self) -> bool:
        return True

    def fork(self) -> str:
        raise AssertionError("a person with write access needs no fork")

    def sleep(self, seconds: float) -> None:
        raise AssertionError("only a push to a fork is tried again")

    def open_pull_request(self, branch: str, title: str, body: str) -> str:
        self.opened.append(branch)
        return self.url(branch)

    def open_pull_request_from_fork(self, owner: str, branch: str, title: str, body: str) -> str:
        raise AssertionError("a person with write access opens it from r49's branch")

    def open_pull_requests(self, prefix: str) -> list[str]:
        return [self.url(b) for b in self.opened if b.startswith(prefix) and b not in self.merged]

    def merge(self) -> None:
        git(self.remote, "update-ref", "refs/heads/main", f"refs/heads/{self.opened[-1]}")
        self.merged.add(self.opened[-1])

    def wait_for_merge(self, url: str) -> bool:
        if self.merges:
            self.merge()
        return self.merges

    def merge_past_review(self, url: str) -> bool:
        self.tried_past_review.append(url)
        if self.bypass:
            self.merge()
        return self.bypass


@pytest.fixture
def remote(tmp_path: Path) -> Path:
    """r49 on GitHub: a local bare repository."""
    root = tmp_path / "remote.git"
    root.mkdir()
    git(root, "init", "-q", "--bare", "-b", "main")
    return root


@pytest.fixture
def github(remote: Path) -> GitHub:
    return GitHub(remote)


@pytest.fixture
def clone(tmp_path: Path, remote: Path) -> Path:
    """A clone of r49 with an empty corpus, whose origin is ``remote``."""
    root = tmp_path / "clone"
    write(root, {"archives/held-out.txt": b""})
    git(root, "init", "-q", "-b", "main")
    git(root, "config", "user.name", "t")
    git(root, "config", "user.email", "t@example.org")
    git(root, "remote", "add", "origin", str(remote))
    return root


def commit(root: Path) -> None:
    """Commits the clone as it is, if it changed, and pushes it to r49's main."""
    if git(root, "status", "--porcelain"):
        git(root, "add", "-A")
        git(root, "commit", "-qm", "corpus")
        git(root, "push", "-q", "origin", "main")


class Result:
    def __init__(self, code: int, out: str, err: str, asked: list[str]) -> None:
        self.code, self.out, self.err, self.asked = code, out, err, asked


def submit(clone: Path, box: Box, github: GitHub, answer: str = "yes") -> Result:
    """Commits the clone as it is, then runs the command in it as ``alice``,
    who gives ``answer`` to each question."""
    commit(clone)
    out: list[str] = []
    err: list[str] = []
    asked: list[str] = []

    def ask(question: str) -> str:
        asked.append(question)
        return answer

    code = run(
        [box.address],
        Environment(
            cwd=clone,
            handle=lambda: "alice",
            today=lambda: TODAY,
            validator=["node", str(VALIDATOR)],
            github=github,
            ask=ask,
            sleep=github.sleep,
            out=out.append,
            err=err.append,
        ),
    )
    return Result(code, "".join(out), "".join(err), asked)


def test_brings_the_labeled_complete_images_and_not_the_others(
    clone: Path, box: Box, github: GitHub
) -> None:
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

    sent = files_under(box.root)

    result = submit(clone, box, github)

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
        assert data == sent[name]


A = {"images/a.jpg": jpeg(1), "images/a.jpg.json": labels(True, 100)}
"""One labeled-complete image, for a box that has something to submit."""


def box_archive(box: Box, **files: bytes) -> None:
    """A box archive of ``ID`` with the reference image ``ref.jpg``, plus ``files``."""
    write(box.root, {"manifest.json": manifest(), "ref.jpg": jpeg(0), **files})


def test_a_new_folder_holds_the_manifest_and_the_reference_image(
    clone: Path, box: Box, github: GitHub
) -> None:
    box_archive(box, **A)

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    folder = clone / "archives/alice/bear-creek-western-2026-12-12.r49"
    assert files_under(folder) == {"manifest.json": manifest(), "ref.jpg": jpeg(0), **A}
    assert result.out.startswith(
        "archives/alice/bear-creek-western-2026-12-12.r49 (new): "
        "no archive of Bear Creek & Western under archives/alice/\n"
    )


def test_a_taken_name_ends_in_b_and_the_output_says_what_changed(
    clone: Path, box: Box, github: GitHub
) -> None:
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
    box_archive(box, **A)

    result = submit(clone, box, github)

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


def test_an_image_main_holds_is_deleted_from_the_box_and_keeps_its_labels(
    clone: Path, box: Box, github: GitHub
) -> None:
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

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert (clone / CORPUS / "images/a.jpg.json").read_bytes() == labels(True, 100)
    assert (clone / CORPUS / "images/b.jpg.json").read_bytes() == labels(True, 300)
    assert result.out.startswith(
        "deleted from the box (1)\n  images/a.jpg\n"
        f"{CORPUS}\n"
        "added (1)\n  images/b.jpg\n"
        "left alone (1)\n  ref.jpg\n"
        "held out (0)\n"
    )


def test_a_filename_with_other_bytes_stops_with_the_clone_unchanged(
    clone: Path, box: Box, github: GitHub
) -> None:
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

    result = submit(clone, box, github)

    assert result.code == 1
    assert "images/a.jpg" in result.err
    assert files_under(clone) == before


def test_a_reference_image_another_archive_holds_comes_without_its_label_file(
    clone: Path, box: Box, github: GitHub
) -> None:
    write(
        clone,
        {
            "archives/bob/other.r49/manifest.json": manifest(id="zYxWvUtSrQp", name="Other"),
            "archives/bob/other.r49/ref.jpg": jpeg(0),
            "archives/bob/other.r49/ref.jpg.json": labels(True, 100),
        },
    )
    box_archive(box, **{"ref.jpg.json": labels(True, 100)}, **A)

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    folder = clone / "archives/alice/bear-creek-western-2026-12-12.r49"
    assert sorted(files_under(folder)) == [*sorted(A), "manifest.json", "ref.jpg"]


def test_a_reference_image_no_other_archive_holds_comes_with_its_label_file(
    clone: Path, box: Box, github: GitHub
) -> None:
    box_archive(box, **{"ref.jpg.json": labels(True, 100)})

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    folder = clone / "archives/alice/bear-creek-western-2026-12-12.r49"
    assert sorted(files_under(folder)) == ["manifest.json", "ref.jpg", "ref.jpg.json"]


def test_every_fifth_placement_is_held_out_with_all_its_images(
    clone: Path, box: Box, github: GitHub
) -> None:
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

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert (clone / "archives/held-out.txt").read_text() == (
        f"{ID}/images/p5.jpg\n"
        f"{ID}/images/n3a.jpg\n"
        f"{ID}/images/n3b.jpg\n"
        f"{ID}/images/q5.jpg\n"
    )
    assert (
        f"held out (3)\n  {ID}/images/n3a.jpg\n  {ID}/images/n3b.jpg\n  {ID}/images/q5.jpg\n"
        in result.out
    )


def test_the_sensors_file_is_not_copied(clone: Path, box: Box, github: GitHub) -> None:
    box_archive(box, **{"sensors.json": b'{"sensors": [{"id": "s1", "x": 1, "y": 2}]}'})

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    folder = clone / "archives/alice/bear-creek-western-2026-12-12.r49"
    assert not (folder / "sensors.json").exists()


def test_a_blocking_rule_stops_with_its_id_and_the_clone_unchanged(
    clone: Path, box: Box, github: GitHub
) -> None:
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

    result = submit(clone, box, github)

    assert result.code == 1
    assert "labels/class" in result.err
    assert files_under(clone) == before
    assert not (clone / "archives/alice").exists()


NEW = "archives/alice/bear-creek-western-2026-12-12.r49"
E = {"c": 500, "d": 700, "e": 900}
"""Three more images, each a placement of its own, by the x of its car."""


def new_images_on_the_box(box: Box) -> None:
    """Two new labeled-complete images, one still being labeled, and a sensors file."""
    box_archive(
        box,
        **{
            "sensors.json": b'{"sensors": [{"id": "s1", "x": 1, "y": 2}]}',
            "images/a.jpg": jpeg(1),
            "images/a.jpg.json": labels(True, 100),
            "images/b.jpg": jpeg(2),
            "images/b.jpg.json": labels(True, 300),
            "images/wip.jpg": jpeg(4),
            "images/wip.jpg.json": labels(False, 500),
        },
    )


def test_a_run_ends_with_a_pull_request_from_a_pushed_branch_of_one_commit(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    new_images_on_the_box(box)
    # Five placements: the fifth, e.jpg, is held out.
    write(box.root, {f"images/{n}.jpg.json": labels(True, x) for n, x in E.items()})
    write(box.root, {f"images/{n}.jpg": jpeg(x) for n, x in E.items()})
    github.merges = False
    before = files_under(box.root)

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    [branch] = github.opened
    assert git(remote, "rev-list", "--count", f"main..{branch}").strip() == "1"
    assert git(remote, "diff", "--name-only", f"main..{branch}").splitlines() == [
        f"{NEW}/images/a.jpg",
        f"{NEW}/images/a.jpg.json",
        f"{NEW}/images/b.jpg",
        f"{NEW}/images/b.jpg.json",
        f"{NEW}/images/c.jpg",
        f"{NEW}/images/c.jpg.json",
        f"{NEW}/images/d.jpg",
        f"{NEW}/images/d.jpg.json",
        f"{NEW}/images/e.jpg",
        f"{NEW}/images/e.jpg.json",
        f"{NEW}/manifest.json",
        f"{NEW}/ref.jpg",
        "archives/held-out.txt",
    ]
    assert git(remote, "show", f"{branch}:archives/held-out.txt") == f"{ID}/images/e.jpg\n"
    assert result.out.endswith(
        "https://github.example.org/r49/pull/1 waits for the maintainer. "
        "The next run cleans the box.\n"
    )
    assert github.tried_past_review == ["https://github.example.org/r49/pull/1"]
    assert files_under(box.root) == before
    assert box.followed == 0
    # The clone is on main at r49's main, and holds none of it.
    assert git(clone, "rev-parse", "HEAD") == git(remote, "rev-parse", "main")
    assert not (clone / NEW).exists()


def test_after_the_merge_the_box_deletes_what_was_merged_and_follows_main(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    new_images_on_the_box(box)

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert sorted(files_under(box.root)) == [
        "images/wip.jpg",
        "images/wip.jpg.json",
        "manifest.json",
        "ref.jpg",
        "sensors.json",
    ]
    assert result.out.endswith(
        "https://github.example.org/r49/pull/1 is merged.\n"
        "deleted from the box (2)\n  images/a.jpg\n  images/b.jpg\n"
    )
    assert box.followed == 1
    assert git(clone, "rev-parse", "HEAD") == git(remote, "rev-parse", "main")
    assert (clone / NEW / "images/a.jpg").read_bytes() == jpeg(1)
    assert github.tried_past_review == []


def test_a_pull_request_that_waits_for_a_review_merges_for_a_person_who_can_bypass(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    new_images_on_the_box(box)
    github.merges = False
    github.bypass = True

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert github.tried_past_review == ["https://github.example.org/r49/pull/1"]
    assert result.out.endswith(
        "https://github.example.org/r49/pull/1 is merged.\n"
        "deleted from the box (2)\n  images/a.jpg\n  images/b.jpg\n"
    )
    assert box.followed == 1
    assert git(clone, "rev-parse", "HEAD") == git(remote, "rev-parse", "main")


def test_a_second_run_after_the_merge_cleans_the_box_and_opens_no_pull_request(
    clone: Path, box: Box, github: GitHub
) -> None:
    new_images_on_the_box(box)
    github.merges = False
    submit(clone, box, github)
    github.merge()

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert len(github.opened) == 1
    assert result.out == (
        "deleted from the box (2)\n  images/a.jpg\n  images/b.jpg\n"
        "Nothing on the box to submit.\n"
    )
    assert sorted(files_under(box.root)) == [
        "images/wip.jpg",
        "images/wip.jpg.json",
        "manifest.json",
        "ref.jpg",
        "sensors.json",
    ]
    assert box.followed == 1


def test_an_image_whose_bytes_differ_from_mains_is_not_deleted(
    clone: Path, box: Box, github: GitHub
) -> None:
    corpus_archive(
        clone,
        **{
            "images/a.jpg": jpeg(1),
            "images/a.jpg.json": labels(True, 100),
            "images/b.jpg": jpeg(2),
            "images/b.jpg.json": labels(True, 300),
        },
    )
    box_archive(
        box,
        **{
            "images/a.jpg": jpeg(7),
            "images/a.jpg.json": labels(True, 100),
            "images/b.jpg": jpeg(2),
            "images/b.jpg.json": labels(True, 300),
        },
    )

    result = submit(clone, box, github)

    assert result.code == 1
    assert sorted(files_under(box.root)) == [
        "images/a.jpg",
        "images/a.jpg.json",
        "manifest.json",
        "ref.jpg",
    ]
    assert github.opened == []


def main_commit(remote: Path) -> str:
    return git(remote, "rev-parse", "main").strip()


def test_a_label_file_changed_in_the_boxs_copy_is_the_one_file_of_the_commit(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    corpus_archive(clone, **A)
    commit(clone)
    box_archive(box)
    box.copy = Copy(main_commit(remote), {"alice/yard.r49/images/a.jpg.json": labels(True, 120)})

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert len(github.opened) == 1
    assert git(remote, "diff", "--name-only", "main~1..main").splitlines() == [
        f"{CORPUS}/images/a.jpg.json"
    ]
    assert (clone / CORPUS / "images/a.jpg.json").read_bytes() == labels(True, 120)
    assert result.asked == []


B = {"images/b.jpg": jpeg(2), "images/b.jpg.json": labels(True, 300)}


def corpus_with_a_held_out_image(clone: Path, remote: Path) -> str:
    """The corpus archive with a.jpg and b.jpg, b.jpg held out; returns main's commit."""
    corpus_archive(clone, **A, **B)
    (clone / "archives/held-out.txt").write_text(f"{ID}/images/b.jpg\n")
    commit(clone)
    return main_commit(remote)


def test_an_image_deleted_on_the_box_is_listed_and_on_yes_goes_with_its_held_out_line(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    at = corpus_with_a_held_out_image(clone, remote)
    box_archive(box)
    box.copy = Copy(at, deleted=["alice/yard.r49/images/b.jpg", "alice/yard.r49/images/b.jpg.json"])

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert result.asked == ["Delete these files from the corpus? (yes/no) "]
    assert (
        "to delete from the corpus (2)\n"
        f"  {CORPUS}/images/b.jpg\n"
        f"  {CORPUS}/images/b.jpg.json\n"
    ) in result.out
    assert git(remote, "diff", "--name-status", "main~1..main").splitlines() == [
        f"D\t{CORPUS}/images/b.jpg",
        f"D\t{CORPUS}/images/b.jpg.json",
        "M\tarchives/held-out.txt",
    ]
    assert (clone / "archives/held-out.txt").read_text() == ""


def test_an_answer_other_than_yes_ends_with_no_branch_and_the_clone_as_it_was(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    at = corpus_with_a_held_out_image(clone, remote)
    box_archive(box, **{"images/c.jpg": jpeg(3), "images/c.jpg.json": labels(True, 500)})
    box.copy = Copy(at, deleted=["alice/yard.r49/images/b.jpg", "alice/yard.r49/images/b.jpg.json"])
    before = files_under(clone)

    result = submit(clone, box, github, answer="no")

    assert result.code == 1
    assert result.err.endswith("The clone is unchanged.\n")
    assert files_under(clone) == before
    assert github.opened == []
    assert git(remote, "branch", "--format=%(refname:short)").splitlines() == ["main"]
    assert box.followed == 0


def test_a_corrected_track_under_the_same_id_is_sent_and_named(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    corpus_archive(clone, **A)
    commit(clone)
    box_archive(box)
    track = {"nodes": [{"x": 0, "y": 0, "heading": 0}, {"x": 9, "y": 0, "heading": 0}]}
    corrected = manifest(tracks=[track])
    box.copy = Copy(main_commit(remote), {"alice/yard.r49/manifest.json": corrected})

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert f"{CORPUS}: the layout changed\n" in result.out
    assert (clone / CORPUS / "manifest.json").read_bytes() == corrected


def zone(right: int) -> dict[str, Any]:
    return {"points": [{"x": 0, "y": 0}, {"x": right, "y": 0}, {"x": 0, "y": 90}]}


ZONES_DIFFER = f"{CORPUS}: its exclusion zones differ from the box's and were not sent.\n"


def test_zones_that_differ_under_the_same_id_are_named_and_the_corpus_keeps_its_own(
    clone: Path, box: Box, github: GitHub
) -> None:
    in_corpus = manifest(exclusion_zones=[zone(50)])
    corpus_archive(clone, **{"manifest.json": in_corpus})
    box_archive(box, **{"manifest.json": manifest(exclusion_zones=[zone(60)])}, **A)

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert len(github.opened) == 1
    assert result.out.count(ZONES_DIFFER) == 1
    assert (clone / CORPUS / "manifest.json").read_bytes() == in_corpus


def test_zones_that_differ_are_named_when_there_is_nothing_else_to_submit(
    clone: Path, box: Box, github: GitHub
) -> None:
    in_corpus = manifest(exclusion_zones=[zone(50)])
    corpus_archive(clone, **{"manifest.json": in_corpus})
    box_archive(box)

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert result.out == f"Nothing on the box to submit.\n{ZONES_DIFFER}"
    assert github.opened == []
    assert (clone / CORPUS / "manifest.json").read_bytes() == in_corpus


@pytest.mark.parametrize(
    ("in_corpus", "on_box"),
    [
        ({"exclusion_zones": [zone(50)]}, {"exclusion_zones": [zone(50)]}),
        ({}, {"exclusion_zones": []}),
    ],
)
def test_zones_that_are_equal_are_not_named(
    clone: Path, box: Box, github: GitHub, in_corpus: dict[str, Any], on_box: dict[str, Any]
) -> None:
    corpus_archive(clone, **{"manifest.json": manifest(**in_corpus)})
    box_archive(box, **{"manifest.json": manifest(**on_box)}, **A)

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert "exclusion zones" not in result.out


def test_a_new_folder_takes_the_boxs_zones_and_names_no_difference(
    clone: Path, box: Box, github: GitHub
) -> None:
    other = manifest(id="zYxWvUtSrQp", exclusion_zones=[zone(50)])
    corpus_archive(clone, **{"manifest.json": other})
    on_box = manifest(exclusion_zones=[zone(60)])
    box_archive(box, **{"manifest.json": on_box}, **A)

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert (clone / NEW / "manifest.json").read_bytes() == on_box
    assert "exclusion zones" not in result.out


def test_zones_a_review_fix_of_the_run_makes_equal_are_not_named(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    corpus_archive(clone, **{"manifest.json": manifest(exclusion_zones=[zone(50)])})
    commit(clone)
    corrected = manifest(exclusion_zones=[zone(60)])
    box_archive(box, **{"manifest.json": corrected})
    box.copy = Copy(main_commit(remote), {"alice/yard.r49/manifest.json": corrected})
    github.merges = False

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert len(github.opened) == 1
    assert "exclusion zones" not in result.out


def test_a_file_main_also_changed_stops_before_any_branch(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    corpus_archive(clone, **A)
    commit(clone)
    at = main_commit(remote)
    (clone / CORPUS / "images/a.jpg.json").write_bytes(labels(True, 110))
    commit(clone)
    box_archive(box)
    box.copy = Copy(at, {"alice/yard.r49/images/a.jpg.json": labels(True, 120)})
    before = files_under(clone)

    result = submit(clone, box, github)

    assert result.code == 1
    assert f"{CORPUS}/images/a.jpg.json" in result.err
    assert files_under(clone) == before
    assert github.opened == []
    assert git(remote, "branch", "--format=%(refname:short)").splitlines() == ["main"]


def test_new_images_and_fixes_go_in_one_pull_request(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    corpus_archive(clone, **A)
    commit(clone)
    box_archive(box, **A, **B)
    box.copy = Copy(main_commit(remote), {"alice/yard.r49/images/a.jpg.json": labels(True, 120)})
    github.merges = False

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    [branch] = github.opened
    assert git(remote, "diff", "--name-only", f"main..{branch}").splitlines() == [
        f"{CORPUS}/images/a.jpg.json",
        f"{CORPUS}/images/b.jpg",
        f"{CORPUS}/images/b.jpg.json",
    ]
    assert git(remote, "rev-list", "--count", f"main..{branch}").strip() == "1"
    assert git(remote, "log", "-1", "--format=%s", branch).strip() == (
        f"{CORPUS}: 1 image and 1 review fix from a box"
    )


def test_after_the_merge_the_box_follows_main_and_a_409_is_reported(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    corpus_archive(clone, **A)
    commit(clone)
    box_archive(box)
    box.copy = Copy(main_commit(remote), {"alice/yard.r49/images/a.jpg.json": labels(True, 120)})
    box.refuse = "alice/yard.r49/images/a.jpg.json"

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert box.followed == 1
    assert result.out.endswith(
        "The box's copy of the corpus holds changes not yet sent, and stays where it is: "
        "alice/yard.r49/images/a.jpg.json\n"
    )


def test_fixes_main_holds_since_are_not_sent_again(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    at = corpus_with_a_held_out_image(clone, remote)
    box_archive(box)
    # The pull request of an earlier run merged after that run ended: main
    # holds the fixes, and the box's copy is still at the commit before.
    (clone / CORPUS / "images/a.jpg.json").write_bytes(labels(True, 120))
    (clone / CORPUS / "images/b.jpg").unlink()
    (clone / CORPUS / "images/b.jpg.json").unlink()
    (clone / "archives/held-out.txt").write_text("")
    commit(clone)
    box.copy = Copy(
        at,
        {"alice/yard.r49/images/a.jpg.json": labels(True, 120)},
        ["alice/yard.r49/images/b.jpg", "alice/yard.r49/images/b.jpg.json"],
    )

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert result.out == "Nothing on the box to submit.\n"
    assert result.asked == []
    assert github.opened == []
    assert box.followed == 1


def test_a_box_with_no_copy_of_the_corpus_submits_its_images(
    clone: Path, box: Box, github: GitHub
) -> None:
    box_archive(box, **A)

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert box.copy is None
    assert (clone / NEW / "images/a.jpg").read_bytes() == jpeg(1)
    assert "review fixes" not in result.out


def test_a_clone_whose_main_is_ahead_of_r49s_main_is_refused(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    new_images_on_the_box(box)
    commit(clone)
    write(clone, {"notes.txt": b"my own work\n"})
    git(clone, "add", "-A")
    git(clone, "commit", "-qm", "my own work")
    ahead = git(clone, "rev-parse", "HEAD")

    result = submit(clone, box, github)

    assert result.code == 1
    assert "commits r49's main does not hold" in result.err
    assert github.opened == []
    assert git(clone, "rev-parse", "HEAD") == ahead
    assert git(remote, "branch", "--format=%(refname:short)").splitlines() == ["main"]


def test_a_failed_push_leaves_main_at_r49s_main_and_the_next_run_opens_the_pull_request(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    new_images_on_the_box(box)
    hook = remote / "hooks" / "pre-receive"
    commit(clone)
    hook.write_text("#!/bin/sh\nexit 1\n")
    hook.chmod(0o755)

    with pytest.raises(RuntimeError, match="git push"):
        submit(clone, box, github)

    assert git(clone, "rev-parse", "HEAD") == git(remote, "rev-parse", "main")
    assert git(clone, "rev-parse", "--abbrev-ref", "HEAD").strip() == "main"
    assert git(clone, "status", "--porcelain") == ""
    assert git(clone, "branch", "--format=%(refname:short)").splitlines() == ["main"]
    assert github.opened == []

    hook.unlink()
    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert len(github.opened) == 1


def test_a_run_while_the_pull_request_is_open_cleans_the_box_and_opens_no_other(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    corpus_archive(clone, **A)
    box_archive(box, **A, **B)
    github.merges = False
    submit(clone, box, github)
    write(box.root, A)  # an image main holds, for this run to clean

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert len(github.opened) == 1
    assert result.out == (
        "deleted from the box (1)\n  images/a.jpg\n"
        "https://github.example.org/r49/pull/1 is still open. "
        "The next run after its merge cleans the box.\n"
    )
    assert sorted(files_under(box.root)) == [*sorted(B), "manifest.json", "ref.jpg"]
    assert box.followed == 0
    assert git(clone, "rev-parse", "HEAD") == git(remote, "rev-parse", "main")


CALIBRATION = {
    "points": [
        {"px": {"x": x, "y": y}, "world": {"x": x, "y": y, "z": 0}}
        for x, y in [(0, 0), (1900, 0), (1900, 1000), (0, 1000)]
    ]
}
"""One pixel per millimetre at HO: a DPT of 16.5, so two placements are one
when their cars are within about 49 px."""


def test_a_new_image_between_two_corpus_placements_changes_neither_count_nor_side(
    clone: Path, box: Box, github: GitHub
) -> None:
    # Five placements in the corpus; the fifth, at x = 760, is held out. The
    # fourth, at x = 700, is not, and is 60 px from it: two placements.
    xs = [100, 300, 500, 700, 760]
    corpus_archive(
        clone,
        **{"manifest.json": manifest(calibration=CALIBRATION)},
        **{f"images/p{k}.jpg": jpeg(k) for k in range(1, 6)},
        **{f"images/p{k}.jpg.json": labels(True, x) for k, x in enumerate(xs, start=1)},
    )
    (clone / "archives/held-out.txt").write_text(f"{ID}/images/p5.jpg\n")
    # m.jpg stands 30 px from each. n1 to n5 are new placements 6 to 10.
    new = {"m": 730, "n1": 1000, "n2": 1200, "n3": 1400, "n4": 1600, "n5": 1800}
    write(
        box.root,
        {
            "manifest.json": manifest(calibration=CALIBRATION),
            "ref.jpg": jpeg(0),
            **{f"images/{n}.jpg": jpeg(100 + i) for i, n in enumerate(new)},
            **{f"images/{n}.jpg.json": labels(True, x) for n, x in new.items()},
        },
    )

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert (clone / "archives/held-out.txt").read_text() == (
        f"{ID}/images/p5.jpg\n{ID}/images/m.jpg\n{ID}/images/n5.jpg\n"
    )


def other_archive(
    clone: Path, folder: str, id: str, reference: bytes, cars: dict[str, float], **layout: Any
) -> None:
    """A corpus archive at ``archives/<folder>`` with one image ``images/<name>.jpg``
    for each of ``cars``, with a car at its x."""
    files = {"manifest.json": manifest(id=id, **layout), "ref.jpg": reference}
    for name, x in cars.items():
        files[f"images/{name}.jpg"] = f"{id}/{name}".encode()
        files[f"images/{name}.jpg.json"] = labels(True, x)
    write(clone / "archives" / folder, files)


def new_box_archive(box: Box, cars: dict[str, float], **files: bytes) -> None:
    """A box archive the corpus does not hold, with ``ref.jpg``, the images of
    ``cars`` and ``files``."""
    images = {f"images/{n}.jpg": f"new/{n}".encode() for n in cars}
    label_files = {f"images/{n}.jpg.json": labels(True, x) for n, x in cars.items()}
    on_box = manifest(calibration=CALIBRATION)
    box_archive(box, **{"manifest.json": on_box}, **images, **label_files, **files)


def test_a_new_archive_carries_on_the_count_of_those_with_its_reference_image(
    clone: Path, box: Box, github: GitHub
) -> None:
    # Two archives with the box's reference image hold three placements, as
    # x = 300 is in both. The one with another reference image does not count.
    other_archive(clone, "alice/one.r49", "one", jpeg(0), {"a": 100, "b": 300})
    other_archive(clone, "bob/two.r49", "two", jpeg(0), {"a": 300, "b": 500})
    other_archive(clone, "bob/elsewhere.r49", "elsewhere", jpeg(9), {"a": 100, "b": 300})
    new_box_archive(box, {"n1": 700, "n2": 900, "n3": 1100})

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert (clone / "archives/held-out.txt").read_text() == f"{ID}/images/n2.jpg\n"


def seen_from_elsewhere(scale: float, shift: float) -> dict[str, Any]:
    """``CALIBRATION`` from another camera position: a point at x is at
    ``scale * x + shift``, and y = 100, where the cars stand, stays."""
    return {
        "points": [
            {
                "px": {"x": scale * x + shift, "y": scale * (y - 100) + 100},
                "world": {"x": x, "y": y, "z": 0},
            }
            for x, y in [(0, 0), (1900, 0), (1900, 1000), (0, 1000)]
        ]
    }


def test_a_new_image_with_a_held_out_twin_under_another_reference_image_is_held_out(
    clone: Path, box: Box, github: GitHub
) -> None:
    seen = seen_from_elsewhere(1, 200)
    other_archive(
        clone, "bob/elsewhere.r49", "elsewhere", jpeg(9), {"a": 700, "b": 300}, calibration=seen
    )
    (clone / "archives/held-out.txt").write_text("elsewhere/images/a.jpg\n")
    new_box_archive(box, {"n1": 500, "n2": 1100})

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert (clone / "archives/held-out.txt").read_text() == (
        f"elsewhere/images/a.jpg\n{ID}/images/n1.jpg\n"
    )


def test_a_new_image_with_a_twin_not_on_the_list_is_not_held_out(
    clone: Path, box: Box, github: GitHub
) -> None:
    # n1 would be the fifth placement, but for its twin in elsewhere.
    other_archive(clone, "alice/one.r49", "one", jpeg(0), {"a": 100, "b": 300, "c": 500, "d": 700})
    seen = seen_from_elsewhere(1, 200)
    other_archive(clone, "bob/elsewhere.r49", "elsewhere", jpeg(9), {"a": 1100}, calibration=seen)
    new_box_archive(box, {"n1": 900})

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert (clone / "archives/held-out.txt").read_text() == ""


def test_twins_are_found_with_the_tolerance_of_the_first_archive_by_path(
    clone: Path, box: Box, github: GitHub
) -> None:
    # The twins are 70 px apart on the box and 35 px in elsewhere. The tolerance
    # is the new archive's, 49 px, in elsewhere's pixels.
    seen = seen_from_elsewhere(0.5, 0)
    other_archive(clone, "bob/elsewhere.r49", "elsewhere", jpeg(9), {"a": 250}, calibration=seen)
    (clone / "archives/held-out.txt").write_text("elsewhere/images/a.jpg\n")
    new_box_archive(box, {"n1": 570})

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert (clone / "archives/held-out.txt").read_text() == (
        f"elsewhere/images/a.jpg\n{ID}/images/n1.jpg\n"
    )


def test_twins_under_one_reference_image_are_found_without_shared_calibration_points(
    clone: Path, box: Box, github: GitHub
) -> None:
    other_archive(clone, "alice/one.r49", "one", jpeg(0), {"a": 500})
    (clone / "archives/held-out.txt").write_text("one/images/a.jpg\n")
    new_box_archive(box, {"n1": 500})

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert (clone / "archives/held-out.txt").read_text() == (
        f"one/images/a.jpg\n{ID}/images/n1.jpg\n"
    )


def test_a_reference_image_the_corpus_holds_gets_no_second_line(
    clone: Path, box: Box, github: GitHub
) -> None:
    other_archive(clone, "alice/one.r49", "one", jpeg(0), {"a": 100})
    (clone / "archives/alice/one.r49/ref.jpg.json").write_bytes(labels(True, 500))
    (clone / "archives/held-out.txt").write_text("one/ref.jpg\n")
    new_box_archive(box, {"n1": 700}, **{"ref.jpg.json": labels(True, 500)})

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert (clone / "archives/held-out.txt").read_text() == "one/ref.jpg\n"


def test_a_deleted_image_goes_with_its_label_file_when_the_box_lists_only_the_image(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    at = corpus_with_a_held_out_image(clone, remote)
    box_archive(box)
    box.copy = Copy(at, deleted=["alice/yard.r49/images/b.jpg"])

    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert git(remote, "diff", "--name-status", "main~1..main").splitlines() == [
        f"D\t{CORPUS}/images/b.jpg",
        f"D\t{CORPUS}/images/b.jpg.json",
        "M\tarchives/held-out.txt",
    ]


R49 = "https://github.com/rails49/r49.git"


class Outsider(GitHub):
    """GitHub for a person without write access to r49. Their fork is the bare
    repository ``forked``, which the clone reaches through the remote
    ``name``. GitHub makes a fork in the background: one the person does not
    have yet is there after ``seconds`` of waiting."""

    def __init__(self, remote: Path, clone: Path, forked: Path) -> None:
        super().__init__(remote)
        self.clone = clone
        self.forked = forked
        self.name = "fork"
        self.seconds = 10.0
        self.slept = 0.0
        self.closed: set[str] = set()

    def make_fork(self) -> None:
        git(self.remote, "clone", "-q", "--bare", str(self.remote), str(self.forked))

    def branches(self) -> list[str]:
        """The branches of the fork, without ``main``."""
        names = git(self.forked, "branch", "--format=%(refname:short)").splitlines()
        return [n for n in names if n != "main"]

    def can_push(self) -> bool:
        return False

    def fork(self) -> str:
        if self.name not in git(self.clone, "remote").splitlines():
            git(self.clone, "remote", "add", self.name, str(self.forked))
        return self.name

    def sleep(self, seconds: float) -> None:
        self.slept += seconds
        if self.slept >= self.seconds and not self.forked.exists():
            self.make_fork()

    def open_pull_request(self, branch: str, title: str, body: str) -> str:
        raise AssertionError("merge on green needs write access")

    def open_pull_request_from_fork(self, owner: str, branch: str, title: str, body: str) -> str:
        assert owner == "alice"
        self.opened.append(branch)
        return self.url(branch)

    def open_pull_requests(self, prefix: str) -> list[str]:
        closed = {self.url(b) for b in self.closed}
        return [u for u in super().open_pull_requests(prefix) if u not in closed]

    def merge(self) -> None:
        branch = self.opened[-1]
        git(self.remote, "fetch", "-q", str(self.forked), f"{branch}:main")
        self.merged.add(branch)

    def wait_for_merge(self, url: str) -> bool:
        raise AssertionError("the command does not wait for the checks")

    def merge_past_review(self, url: str) -> bool:
        raise AssertionError("merging needs write access")


@pytest.fixture
def outsider(tmp_path: Path, remote: Path, clone: Path) -> Outsider:
    """A person without write access and with no fork, whose clone's origin is r49."""
    git(clone, "config", f"url.{remote}.insteadOf", R49)
    git(clone, "remote", "set-url", "origin", R49)
    return Outsider(remote, clone, tmp_path / "fork.git")


WAITS = (
    "Opened https://github.example.org/r49/pull/1\n"
    "https://github.example.org/r49/pull/1 waits for the maintainer. Confirm the template's "
    "three statements on its page. The next run after the merge cleans the box.\n"
)


def test_without_write_access_a_first_run_makes_a_fork_and_opens_the_pull_request_from_it(
    clone: Path, box: Box, outsider: Outsider, remote: Path
) -> None:
    new_images_on_the_box(box)
    before = files_under(box.root)

    result = submit(clone, box, outsider)

    assert result.code == 0, result.err
    assert outsider.slept == outsider.seconds
    assert outsider.branches() == outsider.opened
    [branch] = outsider.opened
    assert git(outsider.forked, "rev-list", "--count", f"main..{branch}").strip() == "1"
    assert git(remote, "branch", "--format=%(refname:short)").splitlines() == ["main"]
    assert result.out.endswith(WAITS)
    assert files_under(box.root) == before
    assert box.followed == 0
    assert git(clone, "remote").splitlines() == ["fork", "origin"]
    assert git(clone, "rev-parse", "HEAD") == git(remote, "rev-parse", "main")
    assert git(clone, "rev-parse", "--abbrev-ref", "HEAD").strip() == "main"


def test_without_write_access_a_run_pushes_to_the_fork_there_is_through_its_remote(
    clone: Path, box: Box, outsider: Outsider
) -> None:
    new_images_on_the_box(box)
    commit(clone)
    outsider.make_fork()
    outsider.name = "mine"
    git(clone, "remote", "add", "mine", str(outsider.forked))

    result = submit(clone, box, outsider)

    assert result.code == 0, result.err
    assert outsider.slept == 0
    assert outsider.branches() == outsider.opened
    assert result.out.endswith(WAITS)
    assert git(clone, "remote").splitlines() == ["mine", "origin"]


def test_a_push_to_a_fork_that_keeps_failing_stops_after_a_minute(
    clone: Path, box: Box, outsider: Outsider, remote: Path
) -> None:
    new_images_on_the_box(box)
    outsider.seconds = 61

    with pytest.raises(RuntimeError, match="git push"):
        submit(clone, box, outsider)

    assert outsider.slept == 60
    assert outsider.opened == []
    assert git(clone, "rev-parse", "HEAD") == git(remote, "rev-parse", "main")
    assert git(clone, "status", "--porcelain") == ""
    assert git(clone, "branch", "--format=%(refname:short)").splitlines() == ["main"]


def test_without_write_access_a_run_while_the_pull_request_is_open_says_how_to_send_changes(
    clone: Path, box: Box, outsider: Outsider
) -> None:
    new_images_on_the_box(box)
    submit(clone, box, outsider)

    result = submit(clone, box, outsider)

    assert result.code == 0, result.err
    assert len(outsider.opened) == 1
    assert result.out == (
        "https://github.example.org/r49/pull/1 is still open. "
        "The next run after its merge cleans the box.\n"
        "To send changed labels or images, close the pull request and run r49-submit again: "
        "it opens a new one.\n"
    )


def test_without_write_access_a_run_after_a_close_opens_a_new_pull_request(
    clone: Path, box: Box, outsider: Outsider
) -> None:
    new_images_on_the_box(box)
    submit(clone, box, outsider)
    outsider.closed.add(outsider.opened[0])
    write(box.root, {"images/a.jpg.json": labels(True, 120)})

    result = submit(clone, box, outsider)

    assert result.code == 0, result.err
    assert "Opened https://github.example.org/r49/pull/2\n" in result.out
    sent = git(outsider.forked, "show", f"{outsider.opened[1]}:{NEW}/images/a.jpg.json")
    assert sent.encode() == labels(True, 120)


def test_without_write_access_a_run_after_the_merge_cleans_the_box_and_keeps_the_branch(
    clone: Path, box: Box, outsider: Outsider
) -> None:
    new_images_on_the_box(box)
    submit(clone, box, outsider)
    outsider.merge()

    result = submit(clone, box, outsider)

    assert result.code == 0, result.err
    assert result.out == (
        "deleted from the box (2)\n  images/a.jpg\n  images/b.jpg\n"
        "Nothing on the box to submit.\n"
    )
    assert box.followed == 1
    assert len(outsider.opened) == 1
    assert outsider.branches() == outsider.opened


def test_without_write_access_a_clone_of_the_fork_is_refused_before_it_fetches(
    clone: Path, box: Box, outsider: Outsider
) -> None:
    new_images_on_the_box(box)
    commit(clone)
    # A fetch from this address fails, which would not be a refusal.
    git(clone, "remote", "set-url", "origin", "https://github.invalid/alice/r49.git")

    result = submit(clone, box, outsider)

    assert result.code == 1
    assert f"git remote set-url origin {R49}" in result.err
    assert outsider.opened == []
    assert git(clone, "remote").splitlines() == ["origin"]


def test_with_write_access_the_branch_goes_to_origin_and_is_deleted_after_the_merge(
    clone: Path, box: Box, github: GitHub, remote: Path
) -> None:
    new_images_on_the_box(box)
    github.merges = False

    submit(clone, box, github)

    branches = git(remote, "branch", "--format=%(refname:short)").splitlines()
    assert branches == ["main", *github.opened]
    assert git(clone, "remote").splitlines() == ["origin"]

    github.opened.clear()
    git(remote, "branch", "-q", "-D", branches[1])
    github.merges = True
    result = submit(clone, box, github)

    assert result.code == 0, result.err
    assert len(github.opened) == 1
    assert git(remote, "branch", "--format=%(refname:short)").splitlines() == ["main"]


@pytest.mark.parametrize(
    "url",
    [
        "https://github.com/rails49/r49",
        "https://github.com/rails49/r49.git",
        "https://alice@github.com/Rails49/r49.git",
        "git@github.com:rails49/r49.git",
        "ssh://git@github.com/rails49/r49.git",
        "ssh://git@ssh.github.com:443/rails49/r49.git",
    ],
)
def test_the_remote_of_a_repository_over_https_or_ssh(url: str) -> None:
    remotes = (
        "other\thttps://github.com/rails49/r49-old.git (fetch)\n"
        "other\thttps://github.com/rails49/r49-old.git (push)\n"
        f"mine\t{url} (fetch) [blob:none]\n"
        f"mine\t{url} (push)\n"
    )
    assert remote_of(remotes, "rails49/r49") == "mine"
    assert remote_of(remotes, "alice/r49") is None


@pytest.mark.parametrize(
    "url",
    [
        "https://github.com.example.org/rails49/r49.git",
        "https://example.org/github.com/rails49/r49.git",
        "https://github.com/alice/r49.git",
        "/srv/rails49/r49.git",
    ],
)
def test_another_address_is_not_the_repositorys_remote(url: str) -> None:
    assert remote_of(f"origin\t{url} (fetch)\n", "rails49/r49") is None


@pytest.fixture
def gh_calls(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """Puts a ``gh`` on the path that writes each call's arguments to the file
    returned, one call per line, and answers for ``alice``, whose fork is
    ``alice/trains``."""
    calls = tmp_path / "gh-calls"
    calls.touch()
    write(
        tmp_path,
        {
            "bin/gh": f"""#!/bin/sh
echo "$*" >> '{calls}'
case "$*" in
  *permissions.push) echo false ;;
  *forks*) echo alice/trains ;;
  "pr create"*) echo https://github.com/rails49/r49/pull/1 ;;
esac
""".encode()
        },
    )
    (tmp_path / "bin/gh").chmod(0o755)
    monkeypatch.setenv("PATH", str(tmp_path / "bin"), prepend=":")
    return calls


def test_merge_on_green_is_turned_on_from_r49s_branch_and_not_from_a_fork(
    clone: Path, gh_calls: Path
) -> None:
    gh = GhGitHub(clone)

    assert gh.open_pull_request("b", "T", "B") == "https://github.com/rails49/r49/pull/1"
    assert gh_calls.read_text().splitlines() == [
        "pr create --head b --base main --title T --body B",
        "pr merge https://github.com/rails49/r49/pull/1 --auto --rebase",
    ]

    gh_calls.write_text("")
    url = gh.open_pull_request_from_fork("alice", "b", "T", "B")
    assert url == "https://github.com/rails49/r49/pull/1"
    assert gh_calls.read_text().splitlines() == [
        "pr create --repo rails49/r49 --base main --head alice:b --title T --body B"
    ]


def test_the_forks_remote_is_added_unless_one_points_to_the_fork(
    clone: Path, gh_calls: Path
) -> None:
    gh = GhGitHub(clone)
    assert not gh.can_push()

    assert gh.fork() == "fork"
    added = "repo fork --remote --remote-name fork"
    assert gh_calls.read_text().splitlines()[-1] == added

    gh_calls.write_text("")
    git(clone, "remote", "add", "upstream", "git@github.com:alice/trains.git")
    assert gh.fork() == "upstream"
    assert added not in gh_calls.read_text()


def check(**fields: Any) -> dict[str, Any]:
    return {"__typename": "CheckRun", "status": "COMPLETED", "conclusion": "SUCCESS", **fields}


def view(state: str = "OPEN", review: str = "", *checks: dict[str, Any]) -> dict[str, Any]:
    return {"state": state, "reviewDecision": review, "statusCheckRollup": list(checks)}


@pytest.mark.parametrize(
    ("answer", "state"),
    [
        (view("MERGED"), "merged"),
        (view("CLOSED"), "closed"),
        (view("OPEN", ""), "pending"),
        (view("OPEN", "REVIEW_REQUIRED", check(status="IN_PROGRESS", conclusion=None)), "pending"),
        (
            view("OPEN", "REVIEW_REQUIRED", {"__typename": "StatusContext", "state": "PENDING"}),
            "pending",
        ),
        (view("OPEN", "REVIEW_REQUIRED", check(), check(conclusion="FAILURE")), "failed"),
        (view("OPEN", "", {"__typename": "StatusContext", "state": "ERROR"}), "failed"),
        (view("OPEN", "REVIEW_REQUIRED", check()), "maintainer"),
        (view("OPEN", "APPROVED", check()), "pending"),
        (view("OPEN", "", check()), "pending"),
    ],
)
def test_the_state_of_a_pull_request_from_what_gh_returns(
    answer: dict[str, Any], state: str
) -> None:
    assert pull_request_state(answer) == state
