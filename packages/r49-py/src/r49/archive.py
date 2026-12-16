"""Loading a ``.r49`` archive: a folder holding ``manifest.json``, the reference
image, ``sensors.json`` if the archive has sensors, and the other images under
``images/``, each image with its label file if it has one."""

from __future__ import annotations

import os
from pathlib import Path

from .errors import ImageMismatch, R49Error
from .manifest import (
    Block,
    Image,
    Manifest,
    Sensor,
    SensorsFile,
    parse_label_file,
    parse_manifest,
    parse_sensors_file,
    stays_in_archive,
)

MANIFEST_FILE = "manifest.json"
SENSORS_FILE = "sensors.json"
IMAGES_FOLDER = "images/"


def _is_image(name: str, manifest: Manifest) -> bool:
    """Whether ``name`` is an image: the reference image, or a file under
    ``images/`` whose name does not end in ``.json``."""
    return name == manifest.reference or (
        name.startswith(IMAGES_FOLDER) and not name.endswith(".json")
    )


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
        """Every file, a link to a file among them. A link to a folder is not
        followed, and a broken link is no file."""
        found: list[str] = []
        for directory, subdirectories, files in os.walk(self._root):
            subdirectories[:] = [d for d in subdirectories if not d.startswith(".")]
            found += [
                Path(directory, file).relative_to(self._root).as_posix()
                for file in files
                if not file.startswith(".") and Path(directory, file).is_file()
            ]
        return sorted(found)


class R49Archive:
    """A loaded archive, read-only. Get one from :func:`load`. It keeps no file
    open between reads, so there is nothing to close."""

    def __init__(
        self,
        manifest: Manifest,
        sensors: SensorsFile,
        images: list[Image],
        files: _Folder,
    ) -> None:
        self._manifest = manifest
        self._sensors = sensors.sensors
        self._blocks = sensors.blocks
        self._images = images
        self._files = files

    @property
    def manifest(self) -> Manifest:
        """The validated manifest."""
        return self._manifest

    @property
    def sensors(self) -> list[Sensor]:
        """The layout's sensors, from ``sensors.json``; empty when there is none."""
        return self._sensors

    @property
    def blocks(self) -> list[Block]:
        """The layout's blocks, from ``sensors.json``; empty when there are none."""
        return self._blocks

    @property
    def images(self) -> list[Image]:
        """Every image, in order of path, each with its labels. An image with no
        label file reads as no labels and not labeled complete."""
        return self._images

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
        """Every way the manifest and the files disagree about which images the
        archive holds: ``images/missing`` for a reference image with no file,
        then ``images/orphan`` for each file that is none of ``manifest.json``,
        ``sensors.json``, an image and the label file of an image held, in the
        order of :meth:`entries`. Empty for an archive that follows both rules.

        Reported, not raised: :func:`load` accepts an archive with either."""
        present = self._files.names()
        held = set(present)
        reference = self._manifest.reference
        missing = [] if reference in held else [ImageMismatch("images/missing", reference)]

        def belongs(name: str) -> bool:
            if name in (MANIFEST_FILE, SENSORS_FILE) or _is_image(name, self._manifest):
                return True
            image = name.removesuffix(".json")
            return image != name and _is_image(image, self._manifest) and image in held

        orphan = [ImageMismatch("images/orphan", path) for path in present if not belongs(path)]
        return missing + orphan


def load(source: str | os.PathLike[str]) -> R49Archive:
    """Load an archive from a folder's path, applying every format rule but the
    two image rules, which :meth:`R49Archive.image_mismatches` reports. Reads the
    manifest, ``sensors.json`` and every image's label file, and no image. A
    path that is a file, not a folder, has no ``manifest.json`` at its root.

    :raises R49Error: naming the format rule the archive breaks.
    :raises OSError: if a path cannot be read, or does not exist; that is no
        verdict on an archive.
    """
    root = Path(source)
    root.stat()
    files = _Folder(root)
    data = files.read(MANIFEST_FILE)
    if data is None:
        raise R49Error("archive/no-manifest", "manifest.json not found in archive")
    manifest = parse_manifest(data)
    names = files.names()
    sensors_data = files.read(SENSORS_FILE)
    sensors = SensorsFile(sensors=[]) if sensors_data is None else parse_sensors_file(sensors_data)
    images: list[Image] = []
    for name in names:
        if not _is_image(name, manifest):
            continue
        label_data = files.read(f"{name}.json")
        label = parse_label_file(b"{}" if label_data is None else label_data, f"{name}.json")
        images.append(
            Image(
                filename=name,
                labeled_complete=label.labeled_complete,
                labels=label.labels,
                checked=label.checked,
            )
        )
    return R49Archive(manifest, sensors, images, files)
