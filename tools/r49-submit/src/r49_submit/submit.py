"""``r49-submit <address>``: submit a box's labeled-complete images and review
fixes to r49.

It deletes from the box the images r49 ``main`` holds, brings the box's
labeled-complete images into the clone with held-out lines, takes the review
fixes made in the box's copy of the corpus, checks them as CI does, opens the
pull request, waits for the merge, deletes from the box what was merged and
has the box bring its copy of the corpus to ``main``.

It reads the box's archive through the occupancy service's list route,
``GET <address>/archive/``, and each file at ``GET <address>/archive/<path>``.
It deletes with ``DELETE <address>/archive/<path>``. It reads the fixes at
``GET <address>/corpus/changes`` and each changed file at
``GET <address>/corpus/<path>``, and has the box follow ``main`` with
``POST <address>/corpus/main``. It copies files as they are and writes no
JSON."""

from __future__ import annotations

import hashlib
import json
import os
import re
import subprocess
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, Protocol, cast
from urllib.parse import quote

import r49

USAGE = """\
r49-submit <address>

Run in a clone of r49 on main, signed in with gh. <address> is the box's, as
http://<box>/live. Deletes from the box the images r49 main holds. Copies the
box's labeled-complete images, with their label files, and its reference image
into the archive with the same id under archives/<handle>/, or into a new
folder there named by the railroad's name and the date. Adds held-out lines.
Takes the review fixes made in the box's copy of the corpus, and asks before it
deletes a file. Runs the validator as CI does, and opens the pull request with
merge on green turned on. After the merge it deletes from the box what was
merged and has the box bring its copy of the corpus to main.

Exit codes: 0 done, 1 refused with the clone unchanged, 2 the tool failed.
"""

HELD_OUT = "archives/held-out.txt"
TEMPLATE = ".github/PULL_REQUEST_TEMPLATE.md"


class GitHub(Protocol):
    """The pull request's side of GitHub."""

    def open_pull_request(self, branch: str, title: str, body: str) -> str:
        """Opens a pull request from ``branch`` to ``main`` with merge on green
        turned on, and returns its URL."""
        ...

    def wait_for_merge(self, url: str) -> bool:
        """Waits until the pull request is merged, and returns True; or until
        it waits for a review, and returns False."""
        ...


@dataclass(frozen=True)
class Environment:
    """What the command reads from and writes to, so a test can stand in for each."""

    cwd: Path
    """The clone of r49."""
    handle: Callable[[], str]
    """The GitHub user the archive belongs to."""
    today: Callable[[], date]
    validator: list[str]
    """The command that runs r49-validate in the clone."""
    github: GitHub
    ask: Callable[[str], str]
    """Asks the person a question and returns the answer."""
    out: Callable[[str], object]
    err: Callable[[str], object]


class _Refused(Exception):
    pass


class _Box:
    """The box's archive, read through the service's list route."""

    def __init__(self, address: str) -> None:
        self._address = address.rstrip("/")
        self._base = self._address + "/archive/"

    def files(self) -> dict[str, str]:
        """Every file of the archive, by path, with the sha256 of its bytes."""
        listed = cast(dict[str, Any], json.loads(self._get("")))
        return {f["path"]: f["sha256"] for f in cast(list[dict[str, Any]], listed["files"])}

    def read(self, path: str) -> bytes:
        return self._get(quote(path))

    def changes(self) -> dict[str, Any] | None:
        """The files of the box's copy of the corpus that differ from the
        commit it is at, or None when the box keeps no copy."""
        try:
            return cast(dict[str, Any], json.loads(self._fetch(self._address + "/corpus/changes")))
        except urllib.error.HTTPError as error:
            if error.code != 404:
                raise
            return None

    def read_corpus(self, path: str) -> bytes:
        """A file of the box's copy of the corpus, by its path under ``archives/``."""
        return self._fetch(self._address + "/corpus/" + quote(path))

    def etag(self) -> str:
        """The manifest's ``ETag``, which every write sends in ``If-Match``."""
        with urllib.request.urlopen(self._base + "manifest.json") as response:
            return cast(str, response.headers["ETag"])

    def delete(self, path: str, etag: str) -> None:
        request = urllib.request.Request(
            self._base + quote(path), method="DELETE", headers={"If-Match": etag}
        )
        urllib.request.urlopen(request).close()

    def follow_main(self) -> str | None:
        """Has the box bring its copy of the corpus to ``main``. Returns what
        stopped it, or None. A box that keeps no copy answers 404."""
        request = urllib.request.Request(self._address + "/corpus/main", data=b"", method="POST")
        try:
            urllib.request.urlopen(request).close()
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return None
            if error.code != 409:
                raise
            return error.read().decode(errors="replace")
        return None

    def _get(self, path: str) -> bytes:
        return self._fetch(self._base + path)

    def _fetch(self, url: str) -> bytes:
        with urllib.request.urlopen(url) as response:
            return cast(bytes, response.read())


@dataclass(frozen=True)
class _Fixes:
    """The review fixes of the box's copy of the corpus that r49 main does not
    hold, by path under ``archives/``."""

    commit: str
    changed: dict[str, bytes]
    deleted: list[str]

    def __bool__(self) -> bool:
        return bool(self.changed or self.deleted)


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _is_image(path: str, manifest: r49.Manifest) -> bool:
    return path == manifest.reference or (path.startswith("images/") and not path.endswith(".json"))


def _slug(name: str) -> str:
    """A slug of a railroad's name: "Bear Creek & Western" is "bear-creek-western"."""
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")


def _new_folder(directory: Path, name: str, today: date) -> Path:
    """The first of ``<slug>-<date>.r49``, then ``b``, ``c`` after the date,
    that is not taken."""
    base = "-".join(part for part in (_slug(name), today.isoformat()) if part)
    for suffix in ["", *"bcdefghijklmnopqrstuvwxyz"]:
        folder = directory / f"{base}{suffix}.r49"
        if not folder.exists():
            return folder
    raise RuntimeError(f"every name from {base}.r49 to {base}z.r49 is taken")


def _manifest_of(folder: Path) -> r49.Manifest:
    return r49.parse_manifest((folder / "manifest.json").read_bytes())


def _listing(heading: str, items: list[str]) -> str:
    return "".join([f"{heading} ({len(items)})\n", *(f"  {item}\n" for item in items)])


def _joined(items: list[str]) -> str:
    return items[0] if len(items) == 1 else ", ".join(items[:-1]) + " and " + items[-1]


def run(argv: list[str], env: Environment) -> int:
    """Runs ``r49-submit`` with ``argv`` and returns its exit code."""
    if len(argv) != 1 or argv[0] in ("-h", "--help"):
        env.err(USAGE)
        return 0 if argv in (["-h"], ["--help"]) else 2
    if not (env.cwd / "archives").is_dir():
        env.err(f"{env.cwd} holds no archives/: run r49-submit in a clone of r49.\n")
        return 2
    try:
        return _submit(argv[0], env)
    except _Refused as refused:
        env.err(f"{refused}\nThe clone is unchanged.\n")
        return 1


def _submit(address: str, env: Environment) -> int:
    box = _Box(address)
    _to_main(env)
    _clean(box, env)
    listed = box.files()
    manifest_bytes = box.read("manifest.json")
    manifest = r49.parse_manifest(manifest_bytes)
    reference = manifest.reference
    labels: dict[str, r49.LabelFile] = {
        path: r49.parse_label_file(box.read(f"{path}.json"), f"{path}.json")
        for path in listed
        if _is_image(path, manifest) and f"{path}.json" in listed
    }

    def complete(path: str) -> bool:
        return path in labels and labels[path].labeled_complete

    handle = env.handle()
    mine = env.cwd / "archives" / handle
    archives = sorted(mine.glob("*.r49")) if mine.is_dir() else []
    folder = next((f for f in archives if _manifest_of(f).id == manifest.id), None)
    corpus = None if folder is None else r49.load(folder)
    reason = None
    if folder is None:
        folder = _new_folder(mine, manifest.layout.name or "", env.today())
        reason = _why_new(manifest, listed[reference], archives, env.cwd, handle)

    # What to copy, decided before anything is written.
    added: list[str] = []
    left_alone: list[str] = []
    for path in [reference, *(p for p in listed if p != reference and complete(p))]:
        target = folder / path
        if not target.exists():
            added.append(path)
        elif _sha256(target) == listed[path]:
            left_alone.append(path)
        else:
            raise _Refused(f"refused: {path} is in {folder.relative_to(env.cwd)} with other bytes.")

    # The reference image goes without its label file when another archive
    # holds its bytes.
    shared = reference in added and _held_elsewhere(listed[reference], folder, env.cwd)

    def sends_labels(path: str) -> bool:
        return complete(path) and not (path == reference and shared)

    sent = [path for path in added if sends_labels(path)]
    fixes = _fixes(box, env)
    if not sent and not fixes:
        env.out("Nothing on the box to submit.\n")
        _follow(box, env)
        return 0

    held_out = env.cwd / HELD_OUT
    held_out_text = held_out.read_text() if held_out.exists() else ""
    lines = (
        _held_out_lines(
            corpus,
            [_image(p, labels[p]) for p in sent],
            manifest,
            set(held_out_text.splitlines()),
        )
        if sent
        else []
    )
    removed = _held_out_of(fixes.deleted, env.cwd)
    kept = [line for line in held_out_text.splitlines() if line not in removed]
    gone = [line for line in held_out_text.splitlines() if line in removed]
    if fixes.deleted:
        env.out(_listing("to delete from the corpus", [f"archives/{p}" for p in fixes.deleted]))
        if env.ask("Delete these files from the corpus? (yes/no) ").strip().lower() != "yes":
            raise _Refused("stopped: the answer was not yes.")

    # The writes, each image before its label file and the manifest last. A
    # stop takes back every change to archives/; the clone had none before.
    new = corpus is None
    fixed = sorted({"/".join(p.split("/")[:2]) for p in [*fixes.changed, *fixes.deleted]})
    archives = [folder.relative_to(env.cwd).as_posix()] if sent else []
    code = 2
    try:
        if sent:
            for path in added:
                _write(folder / path, box.read(path))
                if sends_labels(path):
                    _write(folder / f"{path}.json", box.read(f"{path}.json"))
            if new:
                _write(folder / "manifest.json", manifest_bytes)
        for path, data in fixes.changed.items():
            _write(env.cwd / "archives" / path, data)
        for path in fixes.deleted:
            (env.cwd / "archives" / path).unlink()
        if lines or gone:
            held_out.write_text("".join(f"{line}\n" for line in [*kept, *lines]))
        archives += [f"archives/{a}" for a in fixed if (env.cwd / "archives" / a).is_dir()]
        code = _validate(list(dict.fromkeys(archives)), handle, env)
    finally:
        if code != 0:
            _git(env, "checkout", "-q", "--", "archives")
            _git(env, "clean", "-fdq", "--", "archives")
    if code != 0:
        env.err("The clone is unchanged.\n")
        return code

    heading = folder.relative_to(env.cwd).as_posix()
    parts: list[str] = []
    if sent:
        parts += [
            f"{heading} (new): {reason}\n" if new else f"{heading}\n",
            _listing("added", added),
            _listing("left alone", left_alone),
            _listing("held out", lines),
        ]
    if fixes:
        layouts = [p.removesuffix("/manifest.json") for p in fixes.changed if _is_manifest(p)]
        parts += [
            f"review fixes from the box's copy of the corpus at {fixes.commit[:12]}\n",
            _listing("changed", [f"archives/{p}" for p in fixes.changed]),
            _listing("deleted", [f"archives/{p}" for p in fixes.deleted]),
            _listing("held out removed", gone),
            *(f"archives/{a}: the layout changed\n" for a in layouts),
        ]
    report = "".join(parts)
    env.out(report)

    # One commit on a branch from main. The clone's main goes back to
    # r49's main once the branch is pushed.
    what = [_count(len(sent), "image")] if sent else []
    what += [_count(len(fixes.changed) + len(fixes.deleted), "review fix")] if fixes else []
    title = f"{heading if sent else 'archives'}: {' and '.join(what)} from a box"
    _git(env, "add", "-A", "archives")
    _git(env, "commit", "-q", "-m", title)
    branch = f"r49-submit/{manifest.id}-{_git(env, 'rev-parse', '--short=12', 'HEAD').strip()}"
    _git(env, "push", "-q", "origin", f"HEAD:refs/heads/{branch}")
    _git(env, "reset", "-q", "--hard", "origin/main")
    template = env.cwd / TEMPLATE
    body = f"```\n{report}```\n" + (f"\n{template.read_text()}" if template.exists() else "")
    url = env.github.open_pull_request(branch, title, body)
    env.out(f"Opened {url}\n")

    if not env.github.wait_for_merge(url):
        env.out(f"{url} waits for the maintainer. The next run cleans the box.\n")
        return 0
    env.out(f"{url} is merged.\n")
    _git(env, "push", "-q", "origin", "--delete", branch, check=False)
    _to_main(env)
    _clean(box, env)
    _follow(box, env)
    return 0


def _git(env: Environment, *args: str, check: bool = True) -> str:
    """Runs git in the clone and returns what it printed."""
    done = subprocess.run(["git", *args], cwd=env.cwd, capture_output=True, text=True)
    if check and done.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)}: {done.stderr.strip()}")
    return done.stdout


def _to_main(env: Environment) -> None:
    """Brings the clone, on main with nothing changed, to r49's main."""
    if _git(env, "rev-parse", "--abbrev-ref", "HEAD").strip() != "main":
        raise _Refused("refused: the clone is not on main.")
    if _git(env, "status", "--porcelain"):
        raise _Refused("refused: the clone has changes; commit or remove them.")
    _git(env, "fetch", "-q", "origin", "main")
    try:
        _git(env, "merge", "-q", "--ff-only", "origin/main")
    except RuntimeError:
        raise _Refused("refused: the clone's main has commits r49's main does not hold.") from None


def _main_images(env: Environment, id: str) -> dict[str, str]:
    """The images under ``images/`` of r49 main's archive with ``id``, by
    path, with the sha256 of their bytes."""
    names = _git(env, "ls-tree", "-r", "--name-only", "origin/main", "--", "archives").splitlines()
    for name in names:
        parts = name.split("/")
        if len(parts) != 4 or not parts[2].endswith(".r49") or parts[3] != "manifest.json":
            continue
        if r49.parse_manifest(_show(env, name)).id != id:
            continue
        folder = name.removesuffix("manifest.json")
        return {
            n.removeprefix(folder): hashlib.sha256(_show(env, n)).hexdigest()
            for n in names
            if n.startswith(f"{folder}images/") and not n.endswith(".json")
        }
    return {}


def _show(env: Environment, path: str) -> bytes:
    return subprocess.run(
        ["git", "show", f"origin/main:{path}"], cwd=env.cwd, check=True, capture_output=True
    ).stdout


def _clean(box: _Box, env: Environment) -> None:
    """Deletes from the box each image under ``images/`` that r49 main holds
    with the same bytes, with its label file."""
    listed = box.files()
    manifest = r49.parse_manifest(box.read("manifest.json"))
    held = _main_images(env, manifest.id)
    gone = [p for p in listed if not p.endswith(".json") and p in held and held[p] == listed[p]]
    if not gone:
        return
    etag = box.etag()
    for path in gone:
        if f"{path}.json" in listed:
            box.delete(f"{path}.json", etag)
        box.delete(path, etag)
    env.out(_listing("deleted from the box", gone))


def _follow(box: _Box, env: Environment) -> None:
    stopped = box.follow_main()
    if stopped is not None:
        env.out(
            "The box's copy of the corpus holds changes not yet sent, and stays where it is: "
            f"{stopped}\n"
        )


def _image(path: str, label: r49.LabelFile) -> r49.Image:
    return r49.Image(
        filename=path,
        labeled_complete=label.labeled_complete,
        labels=label.labels,
        checked=label.checked,
    )


def _write(path: Path, data: bytes) -> None:
    """Writes a file whole, by rename."""
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(f".{path.name}.part")
    part.write_bytes(data)
    os.replace(part, path)


def _count(n: int, word: str) -> str:
    return f"{n} {word}" if n == 1 else f"{n} {word}{'es' if word.endswith('x') else 's'}"


def _is_manifest(path: str) -> bool:
    """Whether a path under ``archives/`` is an archive's manifest."""
    return len(path.split("/")) == 3 and path.endswith("/manifest.json")


def _fixes(box: _Box, env: Environment) -> _Fixes:
    """The review fixes of the box's copy of the corpus that r49 main does not
    hold. Stops when main changed one of their files since the copy's commit."""
    listed = box.changes()
    if listed is None:
        return _Fixes("", {}, [])
    commit = cast(str, listed["commit"])
    archives = env.cwd / "archives"
    changed: dict[str, bytes] = {}
    for path in cast(list[str], listed["changed"]):
        data = box.read_corpus(path)
        if not ((archives / path).is_file() and (archives / path).read_bytes() == data):
            changed[path] = data
    deleted = [p for p in cast(list[str], listed["deleted"]) if (archives / p).exists()]
    paths = [f"archives/{p}" for p in [*changed, *deleted]]
    if paths:
        moved = _git(env, "diff", "--name-only", commit, "HEAD", "--", *paths).splitlines()
        if moved:
            raise _Refused(
                f"refused: r49 main changed {_joined(moved)} since {commit[:12]}, "
                "the commit of the box's copy of the corpus."
            )
    return _Fixes(commit, changed, deleted)


def _held_out_of(deleted: list[str], cwd: Path) -> set[str]:
    """The held-out lines of the deleted images, from each archive's manifest
    in the clone."""
    lines: set[str] = set()
    for path in deleted:
        handle, slug, *rest = path.split("/")
        if path.endswith(".json") or not rest:
            continue
        lines.add(f"{_manifest_of(cwd / 'archives' / handle / slug).id}/{'/'.join(rest)}")
    return lines


def _why_new(
    manifest: r49.Manifest, reference: str, archives: list[Path], cwd: Path, handle: str
) -> str:
    """Why the box's archive takes a new folder: what changed since the
    handle's last archive of the railroad, or that there is none."""
    same = [f for f in archives if _manifest_of(f).layout.name == manifest.layout.name]
    if not same:
        return f"no archive of {manifest.layout.name or 'this railroad'} under archives/{handle}/"
    last = same[-1]
    before = _manifest_of(last)
    changed = [
        what
        for what, differs in [
            ("the tracks", before.layout.tracks != manifest.layout.tracks),
            ("the calibration", before.layout.calibration != manifest.layout.calibration),
            ("the scale", before.layout.scale != manifest.layout.scale),
            ("the resolution", before.camera.resolution != manifest.camera.resolution),
            ("the reference image", _sha256(last / before.reference) != reference),
        ]
        if differs
    ]
    what = _joined(changed) if changed else "the id"
    return f"{what} changed since {last.relative_to(cwd).as_posix()}"


def _held_elsewhere(sha256: str, folder: Path, cwd: Path) -> bool:
    """Whether an image of another corpus archive has these bytes."""
    for path in (cwd / "archives").glob("*/*.r49/**/*"):
        if folder in path.parents or not path.is_file() or path.suffix == ".json":
            continue
        if _sha256(path) == sha256:
            return True
    return False


def _held_out_lines(
    corpus: r49.R49Archive | None,
    new: list[r49.Image],
    manifest: r49.Manifest,
    held: set[str],
) -> list[str]:
    """The held-out lines for the new images. The archive's placements in the
    corpus are counted; new placements, in order of their first image's
    filename, carry on that count, and every fifth is held out. A new image of
    a placement in the corpus goes to that placement's side."""
    existing = [] if corpus is None else [i for i in corpus.images if i.labeled_complete]
    layout = manifest if corpus is None else corpus.manifest
    dpt = r49.calibration_fit(layout).dpt or 0.0
    ids = r49.placements([("", layout, [*existing, *new], dpt)])
    line = {i.filename: f"{layout.id}/{i.filename}" for i in [*existing, *new]}

    old = {ids[("", i.filename)] for i in existing}
    held_placements = {ids[("", i.filename)] for i in existing if line[i.filename] in held}
    first: dict[int, str] = {}
    for image in new:
        placement = ids[("", image.filename)]
        if placement not in old:
            first[placement] = min(first.get(placement, image.filename), image.filename)
    for n, placement in enumerate(sorted(first, key=first.__getitem__), start=len(old) + 1):
        if n % 5 == 0:
            held_placements.add(placement)
    return [line[i.filename] for i in new if ids[("", i.filename)] in held_placements]


def _validate(folders: list[str], handle: str, env: Environment) -> int:
    """Runs the validator over the archives and the held-out list as CI does,
    against the clone's HEAD. Returns 0, 1 on a blocking rule, or 2."""
    archive = subprocess.run(
        [*env.validator, "--author", handle, "--base", "HEAD", "--", *folders],
        cwd=env.cwd,
        capture_output=True,
        text=True,
    )
    if archive.returncode == 1:
        report = cast(dict[str, Any], json.loads(archive.stdout))
        for checked in cast(list[dict[str, Any]], report["archives"]):
            for error in cast(list[dict[str, str]], checked["errors"]):
                env.err(f"blocked: {error['code']}: {error['message']}\n")
        return 1
    if archive.returncode != 0:
        env.err(archive.stderr)
        return 2
    held_out = subprocess.run(
        [*env.validator, "held-out", "--base", "HEAD"], cwd=env.cwd, capture_output=True, text=True
    )
    if held_out.returncode != 0:
        env.err(held_out.stderr)
        return held_out.returncode
    return 0


def _handle() -> str:
    """The GitHub user ``gh`` is signed in as."""
    login = subprocess.run(
        ["gh", "api", "user", "--jq", ".login"], check=True, capture_output=True, text=True
    )
    return login.stdout.strip()


class _GhGitHub:
    """GitHub through ``gh``, in the clone."""

    def __init__(self, cwd: Path) -> None:
        self._cwd = cwd

    def _gh(self, *args: str) -> str:
        done = subprocess.run(["gh", *args], cwd=self._cwd, capture_output=True, text=True)
        if done.returncode != 0:
            raise RuntimeError(f"gh {args[0]} {args[1]}: {done.stderr.strip()}")
        return done.stdout

    def open_pull_request(self, branch: str, title: str, body: str) -> str:
        url = self._gh(
            "pr", "create", "--head", branch, "--base", "main", "--title", title, "--body", body
        ).strip()
        self._gh("pr", "merge", url, "--auto", "--rebase")
        return url

    def wait_for_merge(self, url: str) -> bool:
        while True:
            view = cast(
                dict[str, Any],
                json.loads(
                    self._gh("pr", "view", url, "--json", "state,reviewDecision,statusCheckRollup")
                ),
            )
            if view["state"] == "MERGED":
                return True
            if view["state"] == "CLOSED":
                raise RuntimeError(f"{url} was closed")
            checks = cast(list[dict[str, Any]], view["statusCheckRollup"] or [])
            pending = any(
                c.get("status") not in (None, "COMPLETED")
                or c.get("state") in ("PENDING", "EXPECTED")
                for c in checks
            )
            failed = any(
                c.get("conclusion") in ("FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED")
                or c.get("state") in ("FAILURE", "ERROR")
                for c in checks
            )
            if checks and not pending:
                if failed:
                    raise RuntimeError(f"a check failed on {url}")
                if view["reviewDecision"] == "REVIEW_REQUIRED":
                    return False
            time.sleep(15)


def main() -> None:
    cwd = Path.cwd()
    env = Environment(
        cwd=cwd,
        handle=_handle,
        today=date.today,
        validator=["node", str(cwd / "tools/r49-validate/dist/cli.js")],
        github=_GhGitHub(cwd),
        ask=input,
        out=sys.stdout.write,
        err=sys.stderr.write,
    )
    try:
        code = run(sys.argv[1:], env)
    except Exception as error:
        sys.stderr.write(f"r49-submit failed: {error}\n")
        code = 2
    sys.exit(code)
