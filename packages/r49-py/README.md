# rails49-r49

Reads `.r49` railroad layout archives in Python: a zip or a folder holding a
`manifest.json` plus the layout photographs it describes, one file at a time. The format is defined in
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

The scale table and the vocabulary are read from the TypeScript package's
[`data.json`](https://github.com/rails49/r49/blob/main/packages/r49/src/data.json),
linked into the package as `src/r49/data.json`; no value of them is declared
in code. The sdist holds a copy of the file in place of the link.

## Example

```python
import r49

archive = r49.load("layout.r49")          # a zip's path or bytes, a folder's path, or a base URL
manifest = archive.manifest
print(manifest.layout.name, manifest.layout.scale)

result = r49.calibration_fit(manifest)
print(result.dpt, result.residual)        # None where the fit cannot answer
for left_out in result.left_out:
    print(left_out.index, left_out.reason)

jpeg = archive.image(manifest.images[0].filename)
for mismatch in archive.image_mismatches():   # empty when the images match
    print(mismatch.rule, mismatch.filename)

r49.is_known_class("stock.loco.steam")    # True
```

A refusal is an `r49.R49Error` whose `rule` is the format rule id broken, such
as `manifest/unknown-key`. The id is the contract; the message is not. An
archive whose images and manifest disagree still loads; `image_mismatches()`
lists each disagreement under `images/missing` or `images/orphan`.
`r49.parse_manifest` reads a bare `manifest.json`, which is exempt from the zip
and image rules.

`load` reads the manifest and no image, and the archive keeps no file open, so
there is nothing to close. `image` returns bytes, or `None` when the file is
absent, its name would leave the archive, or a folder or base URL ignores it. A
damaged image in a zip raises `archive/not-zip` when it is read.

A base URL is read as `<base>/manifest.json` and `<base>/<filename>`, with each
path segment percent-encoded. It ignores a path with a segment that starts with a
dot, as a folder does: `image` returns `None` and makes no request. A 404 means
the file is absent. Any other failure raises something other than an `R49Error`,
because it is no verdict on the archive. A URL cannot be listed, so `entries()` is
`manifest.json` and the names in the manifest, and `image_mismatches()` is empty.

A car label's `class` is `class_` in Python; the manifest key stays `class`.

## Placements

Images whose cars stand in the same places share a placement. They differ only
in light, and across archives also in pose. A split of the corpus into training
and held-out images keeps each placement on one side, so that no held-out image
has a twin in training.

```python
fitted = [(m.id, m, r49.calibration_fit(m).dpt) for m in manifests]   # each DPT not None
groups = r49.placements(fitted)            # {(archive, filename): placement id}
```

`placements` gives every labeled-complete image a placement id, an `int`; other
images are left out. Two images share a placement when every car in each has a
car in the other whose span midpoint lies within `PLACEMENT_G` (3) times the
DPT. An image that shares a placement with one image of a placement belongs to
it. Images of two archives are compared through the homography fitted to the
reference points with the same layout position in both; two archives with fewer
than four such points share no placement.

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
