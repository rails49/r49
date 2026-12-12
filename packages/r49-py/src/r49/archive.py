"""Loading a ``.r49`` archive: a folder holding ``manifest.json`` and the images it
names, read one file at a time."""

from __future__ import annotations

import os
from pathlib import Path

from .errors import ImageMismatch, R49Error
from .manifest import Manifest, parse_manifest, stays_in_archive

MANIFEST_FILE = "manifest.json"


def _is_dot_path(name: str) -> bool:
    """Whether a segment of ``name`` starts with a dot, which a folder ignores."""
    return any(segment.startswith(".") for segment in name.split("/"))


class _Folder:
    """A folder, which ignores any path with a segment that starts with a dot."""

    def __init__(self, root: Path) -> None:
        self._root = root

    def read(self, name: str) -> bytes | None:
        if _is_dot_path(name):
            return None
        try:
            return (self._root / name).read_bytes()
        except (FileNotFoundError, IsADirectoryError, NotADirectoryError, ValueError):
            return None

    def names(self) -> list[str]:
        found: list[str] = []
        for directory, subdirectories, files in os.walk(self._root):
            subdirectories[:] = [d for d in subdirectories if not d.startswith(".")]
            found += [
                Path(directory, file).relative_to(self._root).as_posix()
                for file in files
                if not file.startswith(".")
            ]
        return sorted(found)


class R49Archive:
    """A loaded archive, read-only. Get one from :func:`load`. It keeps no file
    open between reads, so there is nothing to close."""

    def __init__(self, manifest: Manifest, files: _Folder) -> None:
        self._manifest = manifest
        self._files = files

    @property
    def manifest(self) -> Manifest:
        """The validated manifest."""
        return self._manifest

    def entries(self) -> list[str]:
        """Every file in the archive, ``manifest.json`` included, sorted, leaving
        out dot paths."""
        return self._files.names()

    def image(self, filename: str) -> bytes | None:
        """The bytes of the file at ``filename``, or None when the archive has
        none, the name would leave it, or it is a dot path, which a folder ignores.

        :raises OSError: if a path cannot be read; that is no verdict on an archive.
        """
        return self._files.read(filename) if stays_in_archive(filename) else None

    def image_mismatches(self) -> list[ImageMismatch]:
        """Every way the manifest and the archive disagree about which images it
        holds: ``images/missing`` for each image entry whose file the archive
        lacks, in manifest order, then ``images/orphan`` for each file other
        than ``manifest.json`` that no image names, in the order of
        :meth:`entries`. Empty for an archive that follows both rules.

        Reported, not raised: :func:`load` accepts an archive with either."""
        present = self._files.names()
        named = [image.filename for image in self._manifest.images]
        held, referenced = set(present), set(named)
        missing = [ImageMismatch("images/missing", name) for name in named if name not in held]
        orphan = [
            ImageMismatch("images/orphan", path)
            for path in present
            if path != MANIFEST_FILE and path not in referenced
        ]
        return missing + orphan


def load(source: str | os.PathLike[str]) -> R49Archive:
    """Load an archive from a folder's path, applying every format rule but the
    two image rules, which :meth:`R49Archive.image_mismatches` reports. Reads the
    manifest and no image. A path that is a file, not a folder, has no
    ``manifest.json`` at its root.

    :raises R49Error: naming the format rule the archive breaks.
    :raises OSError: if a path cannot be read, or does not exist; that is no
        verdict on an archive.
    """
    root = Path(source)
    root.stat()
    files = _Folder(root)
    manifest = files.read(MANIFEST_FILE)
    if manifest is None:
        raise R49Error("archive/no-manifest", "manifest.json not found in archive")
    return R49Archive(parse_manifest(manifest), files)
