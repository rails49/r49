#!/usr/bin/env python3
"""Convert a version 4 archive folder into a version 5 archive folder.

    scripts/convert-v4.py FROM.r49 TO.r49
    scripts/convert-v4.py --corpus archives/held-out.txt FROM.r49 TO.r49

The first image becomes the reference image, at the root of TO under its own
file name. Every other image goes under ``images/`` at its version 4 path. Each
image's ``labeled_complete``, ``labels`` and ``checked`` go to its label file,
``<image>.json`` beside it; an image with none of them gets no label file. The
sensors go to ``sensors.json``, if there are any. The image files are copied
byte for byte. A file the version 4 manifest names no image of is left behind.

With ``--corpus``, for an archive in the corpus, the sensors are dropped, and
each line ``<archive id>/<filename>`` of the held-out list given is rewritten
to the image's version 5 path, in place.

TO must not exist. The script needs only Python 3.10 or later, with no package.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sys
from pathlib import Path
from typing import Any

LABEL_KEYS = ("labeled_complete", "labels", "checked")


def write_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def convert(source: Path, target: Path, corpus: bool) -> dict[str, str]:
    """Write the version 5 archive at ``target``. Returns each image's version 5
    path by its version 4 filename."""
    manifest: dict[str, Any] = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("version") != 4:
        raise SystemExit(f"{source}: manifest version is {manifest.get('version')!r}, not 4")
    images: list[dict[str, Any]] = manifest.pop("images", [])
    if not images:
        raise SystemExit(f"{source}: no image to be the reference image")
    layout: dict[str, Any] = manifest["layout"]
    sensors = layout.pop("sensors", [])

    paths: dict[str, str] = {}
    for i, image in enumerate(images):
        filename: str = image["filename"]
        paths[filename] = filename.rsplit("/", 1)[-1] if i == 0 else f"images/{filename}"

    target.mkdir(parents=True)
    for image in images:
        path = target / paths[image["filename"]]
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / image["filename"], path)
        label = {key: image[key] for key in LABEL_KEYS if key in image}
        if label:
            write_json(path.with_name(path.name + ".json"), label)
    if sensors and not corpus:
        write_json(target / "sensors.json", {"sensors": sensors})
    manifest["version"] = 5
    manifest["reference"] = paths[images[0]["filename"]]
    write_json(target / "manifest.json", manifest)
    return paths


def rewrite_held_out(held_out: Path, archive_id: str, paths: dict[str, str]) -> None:
    prefix = f"{archive_id}/"
    lines = held_out.read_text(encoding="utf-8").splitlines()
    rewritten = [
        (
            prefix + paths.get(line[len(prefix) :], line[len(prefix) :])
            if line.startswith(prefix)
            else line
        )
        for line in lines
    ]
    held_out.write_text("".join(f"{line}\n" for line in rewritten), encoding="utf-8")


def main(argv: list[str]) -> None:
    parser = argparse.ArgumentParser(
        description="Convert a version 4 archive folder into a version 5 archive folder."
    )
    parser.add_argument("source", type=Path, help="the version 4 archive folder")
    parser.add_argument("target", type=Path, help="the version 5 archive folder to write")
    parser.add_argument(
        "--corpus",
        type=Path,
        metavar="HELD_OUT",
        help="drop the sensors, and rewrite this held-out list's lines for the archive",
    )
    args = parser.parse_args(argv)
    paths = convert(args.source, args.target, corpus=args.corpus is not None)
    if args.corpus is not None:
        archive_id = json.loads((args.target / "manifest.json").read_text(encoding="utf-8"))["id"]
        rewrite_held_out(args.corpus, archive_id, paths)


if __name__ == "__main__":
    main(sys.argv[1:])
