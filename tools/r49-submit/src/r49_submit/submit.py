"""``r49-submit <address>``: submit a box's labeled-complete images and the
review fixes made on the box to r49 in one pull request, and clean the box
after the merge. ``tools/r49-submit/README.md`` describes each step and the
box's routes it uses."""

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
from typing import Any, Literal, Protocol, cast
from urllib.parse import quote

import r49

USAGE = """\
r49-submit <address>

Run in a clone of r49 on main, signed in with gh. <address> is the box's, as
http://<box>/live. Submits the box's labeled-complete images and the review
fixes made on the box in one pull request, from your fork when you have no
write access to r49, and after the merge deletes from the box what was merged.
tools/r49-submit/README.md has the steps.

Exit codes: 0 done, 1 refused with the clone unchanged, 2 the tool failed.
"""

HELD_OUT = "archives/held-out.txt"
TEMPLATE = ".github/PULL_REQUEST_TEMPLATE.md"
R49 = "rails49/r49"


class GitHub(Protocol):
    """The pull request's side of GitHub."""

    def can_push(self) -> bool:
        """Whether the person has write access to r49."""
        ...

    def fork(self) -> str:
        """Makes the person's fork of r49 if there is none, and adds a git
        remote to the clone unless one points to the fork. Returns the
        remote's name."""
        ...

    def open_pull_request(self, branch: str, title: str, body: str) -> str:
        """Opens a pull request from ``branch`` to ``main`` with merge on green
        turned on, and returns its URL."""
        ...

    def open_pull_request_from_fork(self, owner: str, branch: str, title: str, body: str) -> str:
        """Opens a pull request from ``branch`` of ``owner``'s fork to r49's
        ``main``, and returns its URL."""
        ...

    def open_pull_requests(self, prefix: str) -> list[str]:
        """The URLs of the open pull requests whose branch starts with ``prefix``."""
        ...

    def wait_for_merge(self, url: str) -> bool:
        """Waits until the pull request is merged, and returns True; or until
        it waits for a review, and returns False."""
        ...

    def merge_past_review(self, url: str) -> bool:
        """Merges a pull request that waits for a review, as a person the rule
        lets bypass, and returns True; or returns False when GitHub refuses."""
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
    sleep: Callable[[float], object]
    """Waits for a number of seconds."""
    out: Callable[[str], object]
    err: Callable[[str], object]


class _Refused(Exception):
    pass


@dataclass(frozen=True)
class _Changes:
    """The files of the box's copy of the corpus that differ from the commit it
    is at, by path under ``archives/``."""

    commit: str
    changed: list[str]
    deleted: list[str]


class _Box:
    """The box's archive under ``<address>/archive/`` and its copy of the
    corpus under ``<address>/corpus/``."""

    def __init__(self, address: str) -> None:
        self._address = address.rstrip("/")
        self._base = self._address + "/archive/"

    def files(self) -> dict[str, str]:
        """Every file of the archive, by path, with the sha256 of its bytes."""
        files = cast(dict[str, Any], json.loads(self._get("")))["files"]
        return {f["path"]: f["sha256"] for f in cast(list[dict[str, Any]], files)}

    def read(self, path: str) -> bytes:
        return self._get(quote(path))

    def changes(self) -> _Changes | None:
        """The changes of the box's copy of the corpus, or None when the box
        keeps no copy."""
        try:
            changes = cast(
                dict[str, Any], json.loads(self._fetch(self._address + "/corpus/changes"))
            )
        except urllib.error.HTTPError as error:
            if error.code != 404:
                raise
            return None
        return _Changes(
            cast(str, changes["commit"]),
            cast(list[str], changes["changed"]),
            cast(list[str], changes["deleted"]),
        )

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
class _Images:
    """The box's images to copy into an archive of the clone."""

    folder: Path
    """The archive's folder in the clone."""
    reason: str | None
    """Why the archive takes a new folder, or None when the corpus holds it."""
    manifest: bytes
    """The box's manifest, which a new folder takes."""
    added: list[str]
    """The images the archive does not hold."""
    left_alone: list[str]
    """The images the archive holds with the same bytes."""
    labeled: list[str]
    """The added images that come with their label files."""
    held_out: list[str]
    """The held-out lines of the added images."""

    def write(self, box: _Box) -> None:
        """Writes each image before its label file, and a new folder's manifest last."""
        for path in self.added:
            _write(self.folder / path, box.read(path))
            if path in self.labeled:
                _write(self.folder / f"{path}.json", box.read(f"{path}.json"))
        if self.reason is not None:
            _write(self.folder / "manifest.json", self.manifest)

    def report(self, cwd: Path) -> str:
        heading = self.folder.relative_to(cwd).as_posix()
        return "".join(
            [
                f"{heading} (new): {self.reason}\n" if self.reason else f"{heading}\n",
                _listing("added", self.added),
                _listing("left alone", self.left_alone),
                _listing("held out", self.held_out),
            ]
        )


@dataclass(frozen=True)
class _Fixes:
    """The review fixes of the box's copy of the corpus that r49 main does not
    hold, by path under ``archives/``."""

    commit: str
    """The commit the box's copy is at."""
    changed: dict[str, bytes]
    deleted: list[str]
    held_out: list[str]
    """The held-out lines of the deleted images."""

    def write(self, cwd: Path) -> None:
        for path, data in self.changed.items():
            _write(cwd / "archives" / path, data)
        for path in self.deleted:
            (cwd / "archives" / path).unlink()

    def archives(self) -> list[str]:
        """The archives the fixes change, each as ``<handle>/<folder>.r49``."""
        return sorted({_split(p)[0] for p in [*self.changed, *self.deleted]})

    def report(self) -> str:
        layouts = [_split(p)[0] for p in self.changed if _split(p)[1] == "manifest.json"]
        return "".join(
            [
                f"review fixes from the box's copy of the corpus at {self.commit[:12]}\n",
                _listing("changed", [f"archives/{p}" for p in self.changed]),
                _listing("deleted", [f"archives/{p}" for p in self.deleted]),
                _listing("held out removed", self.held_out),
                *(f"archives/{a}: the layout changed\n" for a in layouts),
            ]
        )


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _is_image(path: str) -> bool:
    """Whether a file of an archive is an image: the manifest, the sensors file
    and the label files are the files that end in ``.json``."""
    return not path.endswith(".json")


def _split(path: str) -> tuple[str, str]:
    """A path under ``archives/``, ``<handle>/<folder>.r49/<file>``, as the
    archive, ``<handle>/<folder>.r49``, and the file's path in it."""
    parts = path.split("/", 2)
    return "/".join(parts[:2]), parts[2] if len(parts) == 3 else ""


def _slug(name: str) -> str:
    """A slug of a railroad's name: "Bear Creek & Western" is "bear-creek-western"."""
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")


def _new_folder(directory: Path, name: str, today: date) -> Path:
    """The first of ``<slug>-<date>.r49``, then ``b``, ``c`` after the date,
    that is not taken."""
    base = "-".join(part for part in (_slug(name), today.isoformat()) if part)
    folders = (directory / f"{base}{suffix}.r49" for suffix in ["", *"bcdefghijklmnopqrstuvwxyz"])
    return next(folder for folder in folders if not folder.exists())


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
    can_push = env.github.can_push()
    if not can_push:
        _require_r49_origin(env)
    _to_main(env)
    _clean(box, env)
    manifest_bytes = box.read("manifest.json")
    manifest = r49.parse_manifest(manifest_bytes)
    id = manifest.id
    waiting = env.github.open_pull_requests(f"r49-submit/{id}-")
    if waiting:
        env.out(f"{waiting[0]} is still open. The next run after its merge cleans the box.\n")
        if not can_push:
            env.out(
                "To send changed labels or images, close the pull request and run r49-submit "
                "again: it opens a new one.\n"
            )
        return 0

    handle = env.handle()
    held_out = _held_out(env.cwd)
    images = _plan_images(box, manifest_bytes, handle, held_out, env)
    fixes = _plan_fixes(box, held_out, env)
    if images is None and fixes is None:
        env.out("Nothing on the box to submit.\n")
        _report_zones(manifest, env)
        _follow(box, env)
        return 0
    if fixes is not None and fixes.deleted:
        env.out(_listing("to delete from the corpus", [f"archives/{p}" for p in fixes.deleted]))
        if env.ask("Delete these files from the corpus? (yes/no) ").strip().lower() != "yes":
            raise _Refused("stopped: the answer was not yes.")

    code = _write_and_validate(images, fixes, box, handle, held_out, env)
    if code != 0:
        env.err("The clone is unchanged.\n")
        return code
    report = (images.report(env.cwd) if images else "") + (fixes.report() if fixes else "")
    env.out(report)
    _report_zones(manifest, env)

    what = [_count(len(images.labeled), "image")] if images else []
    what += [_count(len(fixes.changed) + len(fixes.deleted), "review fix")] if fixes else []
    heading = images.folder.relative_to(env.cwd).as_posix() if images else "archives"
    title = f"{heading}: {' and '.join(what)} from a box"
    branch = _push(title, id, can_push, env)
    template = env.cwd / TEMPLATE
    body = f"```\n{report}```\n" + (f"\n{template.read_text()}" if template.exists() else "")
    if not can_push:
        url = env.github.open_pull_request_from_fork(handle, branch, title, body)
        env.out(
            f"Opened {url}\n{url} waits for the maintainer. Confirm the template's three "
            "statements on its page. The next run after the merge cleans the box.\n"
        )
        return 0
    url = env.github.open_pull_request(branch, title, body)
    env.out(f"Opened {url}\n")

    if not env.github.wait_for_merge(url) and not env.github.merge_past_review(url):
        env.out(f"{url} waits for the maintainer. The next run cleans the box.\n")
        return 0
    env.out(f"{url} is merged.\n")
    _git(env, "push", "-q", "origin", "--delete", branch, check=False)
    _to_main(env)
    _clean(box, env)
    _follow(box, env)
    return 0


def _report_zones(manifest: r49.Manifest, env: Environment) -> None:
    """Names the archive in the clone with the id of the box's ``manifest`` when
    its exclusion zones differ from the box's."""
    for path in (env.cwd / "archives").glob("*/*.r49/manifest.json"):
        held = _manifest_of(path.parent)
        if (
            held.id == manifest.id
            and held.layout.exclusion_zones != manifest.layout.exclusion_zones
        ):
            env.out(
                f"{path.parent.relative_to(env.cwd).as_posix()}: its exclusion zones differ "
                "from the box's and were not sent.\n"
            )


def _plan_images(
    box: _Box, manifest_bytes: bytes, handle: str, held_out: list[str], env: Environment
) -> _Images | None:
    """What to copy of the box's images, or None when no image comes with its
    label file. Stops when a filename is in the archive with other bytes."""
    files = box.files()
    manifest = r49.parse_manifest(manifest_bytes)
    reference = manifest.reference
    labels: dict[str, r49.LabelFile] = {
        path: r49.parse_label_file(box.read(f"{path}.json"), f"{path}.json")
        for path in files
        if _is_image(path) and f"{path}.json" in files
    }

    def complete(path: str) -> bool:
        return path in labels and labels[path].labeled_complete

    mine = env.cwd / "archives" / handle
    folders = sorted(mine.glob("*.r49")) if mine.is_dir() else []
    folder = next((f for f in folders if _manifest_of(f).id == manifest.id), None)
    layout = manifest if folder is None else _manifest_of(folder)
    reason = None
    if folder is None:
        folder = _new_folder(mine, manifest.layout.name or "", env.today())
        reason = _why_new(manifest, files[reference], folders, env.cwd, handle)

    added: list[str] = []
    left_alone: list[str] = []
    for path in [reference, *(p for p in files if p != reference and complete(p))]:
        target = folder / path
        if not target.exists():
            added.append(path)
        elif _sha256(target) == files[path]:
            left_alone.append(path)
        else:
            raise _Refused(f"refused: {path} is in {folder.relative_to(env.cwd)} with other bytes.")

    # The reference image goes without its label file when another archive
    # holds its bytes.
    shared = reference in added and _held_elsewhere(files[reference], folder, env.cwd)
    labeled = [p for p in added if complete(p) and not (p == reference and shared)]
    if not labeled:
        return None
    new = [_image(p, labels[p]) for p in labeled]
    lines = _held_out_lines(new, folder, layout, files[reference], held_out, env.cwd)
    return _Images(folder, reason, manifest_bytes, added, left_alone, labeled, lines)


def _plan_fixes(box: _Box, held_out: list[str], env: Environment) -> _Fixes | None:
    """The review fixes of the box's copy of the corpus that r49 main does not
    hold, or None when there are none. A deleted image's label file goes with
    it. Stops when main changed one of their files since the copy's commit."""
    changes = box.changes()
    if changes is None:
        return None
    archives = env.cwd / "archives"
    changed: dict[str, bytes] = {}
    for path in changes.changed:
        data = box.read_corpus(path)
        if not ((archives / path).is_file() and (archives / path).read_bytes() == data):
            changed[path] = data
    named = [*changes.deleted, *(f"{p}.json" for p in changes.deleted if _is_image(p))]
    deleted = sorted({p for p in named if (archives / p).exists()})
    if not changed and not deleted:
        return None
    paths = [f"archives/{p}" for p in [*changed, *deleted]]
    moved = _git(env, "diff", "--name-only", changes.commit, "HEAD", "--", *paths).splitlines()
    if moved:
        raise _Refused(
            f"refused: r49 main changed {_joined(moved)} since {changes.commit[:12]}, "
            "the commit of the box's copy of the corpus."
        )
    removed = _held_out_of(deleted, env.cwd)
    return _Fixes(changes.commit, changed, deleted, [line for line in held_out if line in removed])


def _held_out(cwd: Path) -> list[str]:
    """The lines of the clone's held-out list."""
    path = cwd / HELD_OUT
    return path.read_text().splitlines() if path.exists() else []


def _write_and_validate(
    images: _Images | None,
    fixes: _Fixes | None,
    box: _Box,
    handle: str,
    held_out: list[str],
    env: Environment,
) -> int:
    """Writes the images and the fixes into the clone, and the held-out list,
    then runs the validator. A stop takes back every change to ``archives/``.
    Returns the validator's exit code."""
    code = 2
    try:
        folders: list[str] = []
        added = images.held_out if images else []
        removed = fixes.held_out if fixes else []
        if images:
            images.write(box)
            folders.append(images.folder.relative_to(env.cwd).as_posix())
        if fixes:
            fixes.write(env.cwd)
            folders += [
                f"archives/{a}" for a in fixes.archives() if (env.cwd / "archives" / a).is_dir()
            ]
        if added or removed:
            lines = [*(line for line in held_out if line not in removed), *added]
            (env.cwd / HELD_OUT).write_text("".join(f"{line}\n" for line in lines))
        code = _validate(list(dict.fromkeys(folders)), handle, env)
    finally:
        if code != 0:
            _git(env, "checkout", "-q", "--", "archives")
            _git(env, "clean", "-fdq", "--", "archives")
    return code


def _push(title: str, id: str, can_push: bool, env: Environment) -> str:
    """Commits ``archives/`` on a branch from main and pushes it as
    ``r49-submit/<id>-<commit>``, which it returns, to r49 or, for a person
    who cannot push there, to their fork. The clone is back on main,
    at r49's main, whether the push succeeds or not."""
    local = f"r49-submit/{id}"
    _git(env, "checkout", "-q", "-B", local)
    try:
        _git(env, "add", "-A", "archives")
        _git(env, "commit", "-q", "-m", title)
        branch = f"{local}-{_git(env, 'rev-parse', '--short=12', 'HEAD').strip()}"
        refspec = f"HEAD:refs/heads/{branch}"
        if can_push:
            _git(env, "push", "-q", "origin", refspec)
        else:
            _push_to_fork(env.github.fork(), refspec, env)
    finally:
        _git(env, "checkout", "-q", "-f", "main")
        _git(env, "branch", "-q", "-D", local)
    return branch


def _push_to_fork(remote: str, refspec: str, env: Environment) -> None:
    """Pushes to the fork, and tries a push that fails again for up to a minute."""
    for _ in range(12):
        try:
            _git(env, "push", "-q", remote, refspec)
            return
        except RuntimeError:
            env.sleep(5)
    _git(env, "push", "-q", remote, refspec)


def _git(env: Environment, *args: str, check: bool = True) -> str:
    """Runs git in the clone and returns what it printed."""
    done = subprocess.run(["git", *args], cwd=env.cwd, capture_output=True, text=True)
    if check and done.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)}: {done.stderr.strip()}")
    return done.stdout


def _points_to(url: str, repository: str) -> bool:
    """Whether a git address is GitHub's ``repository``, ``<owner>/<name>``,
    over https or ssh."""
    address = re.compile(
        r"(https://([^@/]+@)?github\.com/|git@github\.com:|ssh://git@(ssh\.)?github\.com(:\d+)?/)"
        + re.escape(repository)
        + r"(\.git)?/?",
        re.IGNORECASE,
    )
    return address.fullmatch(url) is not None


def remote_of(remotes: str, repository: str) -> str | None:
    """The first remote in the output of ``git remote -v`` that fetches from
    GitHub's ``repository``, ``<owner>/<name>``, or None."""
    for line in remotes.splitlines():
        name, address = line.split("\t")
        url, _, direction = address.partition(" (")
        if direction.startswith("fetch)") and _points_to(url, repository):
            return name
    return None


def _require_r49_origin(env: Environment) -> None:
    """Stops unless the clone's ``origin`` is r49."""
    url = _git(env, "config", "--get", "remote.origin.url", check=False).strip()
    if not _points_to(url, R49):
        raise _Refused(
            f"refused: the clone's origin is not {R49}. Set it, then run r49-submit again:\n"
            f"  git remote set-url origin https://github.com/{R49}.git"
        )


def _to_main(env: Environment) -> None:
    """Brings the clone, on main with nothing changed, to r49's main."""
    if _git(env, "rev-parse", "--abbrev-ref", "HEAD").strip() != "main":
        raise _Refused("refused: the clone is not on main.")
    if _git(env, "status", "--porcelain"):
        raise _Refused("refused: the clone has changes; commit or remove them.")
    _git(env, "fetch", "-q", "origin", "main")
    ahead = _git(env, "rev-list", "--count", "origin/main..HEAD").strip() != "0"
    if ahead:
        raise _Refused("refused: the clone's main has commits r49's main does not hold.")
    _git(env, "merge", "-q", "--ff-only", "origin/main")


def _main_images(env: Environment, id: str) -> dict[str, str]:
    """The images under ``images/`` of r49 main's archive with ``id``, by
    path, with the sha256 of their bytes."""
    names = _git(env, "ls-tree", "-r", "--name-only", "origin/main", "--", "archives").splitlines()
    for name in names:
        archive, file = _split(name.removeprefix("archives/"))
        if file != "manifest.json" or not archive.endswith(".r49"):
            continue
        if r49.parse_manifest(_show(env, name)).id != id:
            continue
        images = f"archives/{archive}/images/"
        return {
            n.removeprefix(f"archives/{archive}/"): hashlib.sha256(_show(env, n)).hexdigest()
            for n in names
            if n.startswith(images) and _is_image(n)
        }
    return {}


def _show(env: Environment, path: str) -> bytes:
    return subprocess.run(
        ["git", "show", f"origin/main:{path}"], cwd=env.cwd, check=True, capture_output=True
    ).stdout


def _clean(box: _Box, env: Environment) -> None:
    """Deletes from the box each image under ``images/`` that r49 main holds
    with the same bytes, with its label file."""
    files = box.files()
    manifest = r49.parse_manifest(box.read("manifest.json"))
    held = _main_images(env, manifest.id)
    merged = [p for p in files if _is_image(p) and p in held and held[p] == files[p]]
    if not merged:
        return
    etag = box.etag()
    for path in merged:
        if f"{path}.json" in files:
            box.delete(f"{path}.json", etag)
        box.delete(path, etag)
    env.out(_listing("deleted from the box", merged))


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


def _held_out_of(deleted: list[str], cwd: Path) -> set[str]:
    """The held-out lines of the deleted images, from each archive's manifest
    in the clone."""
    lines: set[str] = set()
    for path in deleted:
        archive, file = _split(path)
        if _is_image(path) and file:
            lines.add(f"{_manifest_of(cwd / 'archives' / archive).id}/{file}")
    return lines


def _why_new(
    manifest: r49.Manifest, reference_sha256: str, folders: list[Path], cwd: Path, handle: str
) -> str:
    """Why the box's archive takes a new folder: what changed since the
    handle's last archive of the railroad, or that there is none."""
    same = [f for f in folders if _manifest_of(f).layout.name == manifest.layout.name]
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
            ("the reference image", _sha256(last / before.reference) != reference_sha256),
        ]
        if differs
    ]
    what = _joined(changed) if changed else "the id"
    return f"{what} changed since {last.relative_to(cwd).as_posix()}"


def _held_elsewhere(sha256: str, folder: Path, cwd: Path) -> bool:
    """Whether an image of another corpus archive has these bytes."""
    for path in (cwd / "archives").glob("*/*.r49/**/*"):
        if folder in path.parents or not path.is_file() or not _is_image(path.name):
            continue
        if _sha256(path) == sha256:
            return True
    return False


def _held_out_lines(
    new: list[r49.Image],
    folder: Path,
    manifest: r49.Manifest,
    reference_sha256: str,
    held_out: list[str],
    cwd: Path,
) -> list[str]:
    """The held-out lines for the new images of the archive at ``folder``. The
    corpus's placements, and which of them are held out, come from its images
    alone. The new images form placements among themselves. One whose images
    share a placement with corpus images goes to the side of those images'
    placements: held out when one of them is. The others, in order of their
    first image's filename, carry on the count of the corpus's placements under
    the same reference image, and every fifth is held out."""
    corpus: list[tuple[str, r49.Manifest, list[r49.Image], float]] = []
    ids: dict[str, str] = {}
    counted: set[str] = set()
    for path in sorted((cwd / "archives").glob("*/*.r49")):
        archive = r49.load(path)
        name = str(path)
        ids[name] = archive.manifest.id
        layout = archive.manifest
        if _sha256(path / layout.reference) == reference_sha256:
            counted.add(name)
            # One pixel frame: placements() compares images under the same
            # manifest object without their calibration.
            layout = manifest
        complete = [i for i in archive.images if i.labeled_complete]
        corpus.append((name, layout, complete, _dpt(archive.manifest)))

    old = r49.placements(corpus)
    held = {p for (name, file), p in old.items() if f"{ids[name]}/{file}" in held_out}
    count = len({p for (name, _), p in old.items() if name in counted})

    def twins(image: r49.Image) -> set[int]:
        """The corpus placements with an image that shares one with ``image``."""
        mine = (str(folder), manifest, [image], _dpt(manifest))
        found: set[int] = set()
        for name, layout, images, dpt in corpus:
            for other in images:
                # In order of path, as the trainers compare: the tolerance is
                # the first archive's.
                pair = sorted([(name, layout, [other], dpt), mine], key=lambda a: a[0])
                if len(set(r49.placements(pair).values())) == 1:
                    found.add(old[name, other.filename])
        return found

    placement = r49.placements([(str(folder), manifest, new, _dpt(manifest))])
    of = {image.filename: placement[str(folder), image.filename] for image in new}
    joined: dict[int, set[int]] = {}
    first: dict[int, str] = {}
    for image in new:
        p = of[image.filename]
        joined.setdefault(p, set()).update(twins(image))
        first[p] = min(first.get(p, image.filename), image.filename)
    held_new = {p for p, corpus_placements in joined.items() if corpus_placements & held}
    unjoined = sorted((p for p in joined if not joined[p]), key=first.__getitem__)
    for n, p in enumerate(unjoined, start=count + 1):
        if n % 5 == 0:
            held_new.add(p)
    return [f"{manifest.id}/{i.filename}" for i in new if of[i.filename] in held_new]


def _dpt(manifest: r49.Manifest) -> float:
    return r49.calibration_fit(manifest).dpt or 0.0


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


PullRequestState = Literal["merged", "closed", "failed", "maintainer", "pending"]


def pull_request_state(view: dict[str, Any]) -> PullRequestState:
    """What ``gh pr view --json state,reviewDecision,statusCheckRollup`` says
    of a pull request with merge on green turned on: ``merged``; ``closed``;
    ``failed``, every check is done and one failed; ``maintainer``, every check
    passed and it waits for a review; or ``pending``, a check is still running
    or none has started, or it is about to merge."""
    if view["state"] == "MERGED":
        return "merged"
    if view["state"] == "CLOSED":
        return "closed"
    checks = cast(list[dict[str, Any]], view["statusCheckRollup"] or [])
    running = any(
        c.get("status") not in (None, "COMPLETED") or c.get("state") in ("PENDING", "EXPECTED")
        for c in checks
    )
    if not checks or running:
        return "pending"
    failed = any(
        c.get("conclusion") in ("FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED")
        or c.get("state") in ("FAILURE", "ERROR")
        for c in checks
    )
    if failed:
        return "failed"
    return "maintainer" if view["reviewDecision"] == "REVIEW_REQUIRED" else "pending"


class GhGitHub:
    """GitHub through ``gh``, in the clone."""

    def __init__(self, cwd: Path) -> None:
        self._cwd = cwd

    def _gh(self, *args: str) -> str:
        done = subprocess.run(["gh", *args], cwd=self._cwd, capture_output=True, text=True)
        if done.returncode != 0:
            raise RuntimeError(f"gh {args[0]} {args[1]}: {done.stderr.strip()}")
        return done.stdout

    def can_push(self) -> bool:
        return self._gh("api", f"repos/{R49}", "--jq", ".permissions.push").strip() == "true"

    def fork(self) -> str:
        # Makes the fork, or returns the one there is.
        fork = self._gh("api", "-X", "POST", f"repos/{R49}/forks", "--jq", ".full_name").strip()
        remotes = subprocess.run(
            ["git", "remote", "-v"], cwd=self._cwd, check=True, capture_output=True, text=True
        )
        remote = remote_of(remotes.stdout, fork)
        if remote is None:
            self._gh("repo", "fork", "--remote", "--remote-name", "fork")
            return "fork"
        return remote

    def open_pull_request_from_fork(self, owner: str, branch: str, title: str, body: str) -> str:
        head = f"{owner}:{branch}"
        to = ["--repo", R49, "--base", "main"]
        return self._gh(
            "pr", "create", *to, "--head", head, "--title", title, "--body", body
        ).strip()

    def open_pull_request(self, branch: str, title: str, body: str) -> str:
        url = self._gh(
            "pr", "create", "--head", branch, "--base", "main", "--title", title, "--body", body
        ).strip()
        self._gh("pr", "merge", url, "--auto", "--rebase")
        return url

    def open_pull_requests(self, prefix: str) -> list[str]:
        mine = ["--state", "open", "--author", "@me", "--limit", "100"]
        listed = self._gh("pr", "list", "--repo", R49, *mine, "--json", "url,headRefName")
        pulls = cast(list[dict[str, str]], json.loads(listed))
        return [p["url"] for p in pulls if p["headRefName"].startswith(prefix)]

    def wait_for_merge(self, url: str) -> bool:
        while True:
            view = self._gh("pr", "view", url, "--json", "state,reviewDecision,statusCheckRollup")
            state = pull_request_state(cast(dict[str, Any], json.loads(view)))
            if state == "merged":
                return True
            if state == "maintainer":
                return False
            if state == "closed":
                raise RuntimeError(f"{url} was closed")
            if state == "failed":
                raise RuntimeError(f"a check failed on {url}")
            time.sleep(15)

    def merge_past_review(self, url: str) -> bool:
        merge = ["gh", "pr", "merge", url, "--rebase", "--admin"]
        return subprocess.run(merge, cwd=self._cwd, capture_output=True).returncode == 0


def main() -> None:
    cwd = Path.cwd()
    env = Environment(
        cwd=cwd,
        handle=_handle,
        today=date.today,
        validator=["node", str(cwd / "tools/r49-validate/dist/cli.js")],
        github=GhGitHub(cwd),
        ask=input,
        sleep=time.sleep,
        out=sys.stdout.write,
        err=sys.stderr.write,
    )
    try:
        code = run(sys.argv[1:], env)
    except Exception as error:
        sys.stderr.write(f"r49-submit failed: {error}\n")
        code = 2
    sys.exit(code)
