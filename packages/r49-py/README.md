# rails49-r49

Reads `.r49` railroad layout archives, format version 5, in Python: a folder
holding `manifest.json` with the layout, the reference image, `sensors.json` if
there are sensors, and the other photographs under `images/`, each with its
label file, read one file at a time. The format is defined in
[FORMAT.md](https://github.com/rails49/r49/blob/main/FORMAT.md); this package is a
reader of it, and agrees with the TypeScript package
[`@rails49/r49`](https://github.com/rails49/r49/tree/main/packages/r49) on every
[conformance case](https://github.com/rails49/r49/tree/main/conformance).

Read-only: it loads, validates and fits archives, and never writes one.

## Interface

See
[`src/r49/__init__.py`](https://github.com/rails49/r49/blob/main/packages/r49-py/src/r49/__init__.py),
the package's public surface.
Anything not exported there is internal and may change without notice.

The scale table, the vocabulary and the checked point reasons are read from the TypeScript package's
[`data.json`](https://github.com/rails49/r49/blob/main/packages/r49/src/data.json),
linked into the package as `src/r49/data.json`; no value of them is declared
in code. The sdist holds a copy of the file in place of the link.

## Example

```python
import r49

archive = r49.load("layout.r49")          # a folder's path
manifest = archive.manifest
print(manifest.layout.name, manifest.layout.scale)

result = r49.calibration_fit(manifest)
print(result.dpt, result.residual)        # None where the fit cannot answer
for left_out in result.left_out:
    print(left_out.index, left_out.reason)

for image in archive.images:              # in order of path, the reference image among them
    print(image.filename, image.labeled_complete, len(image.labels))
jpeg = archive.image(manifest.reference)
print(archive.sensors)                    # [] with no sensors.json
sensors = {sensor.id: sensor for sensor in archive.sensors}
for block in archive.blocks:              # [] with none
    a, b = sensors[f"{block.name}.A"], sensors[f"{block.name}.B"]
    # Whole mm at the reference height, or "not-calibrated" or "not-on-one-track"
    print(block.name, r49.block_length(manifest, a, b))
for mismatch in archive.image_mismatches():   # empty when every file belongs
    print(mismatch.rule, mismatch.filename)

zones = manifest.layout.exclusion_zones   # [] with none
r49.in_exclusion_zone(zones, r49.Point(x=640, y=500))   # False with none

r49.is_known_class("stock.loco.steam")    # True
r49.CHECKED_REASONS                       # ("shadow or light", ..., "other")
```

A refusal is an `r49.R49Error` whose `rule` is the format rule id broken, such
as `manifest/unknown-key`. The id is the contract; the message is not. An
archive with no reference image, or with a file that is no part of it, still
loads; `image_mismatches()` lists each under `images/missing` or
`images/orphan`. `r49.parse_manifest` reads a bare `manifest.json`, which is
exempt from `archive/no-manifest` and the image rules; `r49.parse_label_file`
and `r49.parse_sensors_file` read the other two kinds of file.

`load` reads the manifest, the sensors file and every label file, and no image, and the archive keeps no file open, so
there is nothing to close. `image` returns bytes, or `None` when the file is
absent, its name would leave the archive, or it has a path segment that starts
with a dot, which a folder ignores. A path that is a file, not a folder, is
refused as `archive/no-manifest`. A path that does not exist raises
`FileNotFoundError`, which is no verdict on an archive.

A car label's `class` is `class_` in Python; the key in the label file stays `class`.

## Placements

Images whose cars stand in the same places share a placement. They differ only
in light, and across archives also in pose. A split of the corpus into training
and held-out images keeps each placement on one side, so that no held-out image
has a twin in training.

```python
fitted = [
    (a.manifest.id, a.manifest, a.images, r49.calibration_fit(a.manifest).dpt)
    for a in archives                      # each DPT not None
]
groups = r49.placements(fitted)            # {(archive, filename): placement id}
```

`placements` gives every labeled-complete image a placement id, an `int`; other
images are left out. Its docstring states when two images share a placement.

## Build and test

Managed with [uv](https://docs.astral.sh/uv/):

```sh
uv sync --locked
uv run pytest            # the conformance cases and the reader's own tests
uv run ruff check .
uv run black --check .
uv run pyright
uv build                 # the sdist, then the wheel from it
```

Installed with `pip install rails49-r49`.

## Licence

[MIT](https://github.com/rails49/r49/blob/main/LICENSE-MIT).
