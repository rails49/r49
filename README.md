# r49 — the layout archive corpus

Photographs of model railroad layouts, with the rolling stock in them labeled by
the people who took them. This is the training data behind
[rails49](https://github.com/rails49/occupancy), which detects track occupancy from
a camera instead of from block detectors.

**The archives are [CC BY 4.0](LICENSE).** Use them, train on them,
redistribute them — credit the photographer. The code is [MIT](LICENSE-MIT);
see [Licences](#licences) for which paths are which.

> ⚠️ The classifier this data feeds does sometimes miss rolling stock and does
> sometimes report phantom trains. Nothing built from this corpus should be
> presented as a safety interlock.

## What a `.r49` is

One folder named `*.r49`, in format version 5. `manifest.json` holds the
layout: its scale, a calibration that ties pixels of the reference image to
real millimetres, its tracks and its exclusion zones. The reference image sits
beside it and the other JPEGs under `images/`. Each image has a label file
beside it, holding its cars, each a two-point span along the centerline of its
visible part, carrying a record of who authored it. `sensors.json` holds
sensor points and the blocks between them, and the corpus holds none.

**[FORMAT.md](FORMAT.md) defines the format in full**: every manifest field, the
calibration fit, the rule ids, and which rules are the format's and which are
this corpus's. It is all you need to write your own reader. The terms it uses
are in [GLOSSARY.md](GLOSSARY.md), and the decisions behind it in
[docs/adr/](docs/adr/).

You make one with the editor of [rails49/occupancy](https://github.com/rails49/occupancy),
which a box's occupancy service serves.

[`conformance/`](conformance/) holds cases any reader can run to show it agrees
with FORMAT.md: inputs, and whether each is accepted or refused under which rule
id, with its DPT and residual. [`packages/r49/`](packages/r49/) is the
TypeScript reader and writer, `@rails49/r49`, which passes them, and
[`packages/r49-py/`](packages/r49-py/) the read-only Python reader,
`rails49-r49`, which passes them too. It also gives each labeled-complete
image its [placement](packages/r49-py/README.md#placements), for splitting the
corpus.
[`tools/r49-validate/`](tools/r49-validate/) is the corpus validator CI runs
on every submission, built on `@rails49/r49`. `./scripts/check.sh` runs
everything CI does: both packages' tests and conformance runners, a check that
the two read every archive in the corpus alike, the validator, and a check that
every Markdown link goes somewhere.

## The layout

Each archive is a folder, `archives/<handle>/<slug>.r49/`.
[CONTRIBUTING.md](CONTRIBUTING.md#submitting) has the rest of the layout.

The **id inside**
an archive is its identity; the path is only where it happens to live. Renaming
or moving a folder does not make it a different archive. No two
archives in the corpus share an id, and no photograph is in the corpus twice.
The same layout photographed by two people is two archives, with two ids, in two
directories.

## Submitting

Run `r49-submit` with your box's address; it opens the pull request. Read
**[CONTRIBUTING.md](CONTRIBUTING.md)** first — it is short, and the parts that
matter most are not the obvious ones.

CI checks what is mechanical, with [FORMAT.md § Corpus rules](FORMAT.md#corpus-rules)
as the list: that the archive parses, that its images resolve, that no label is
unreviewed model output, that every class is in the vocabulary, that no image is
already in the corpus. For an update to an archive already here, it lists what
changed.
It **cannot** check whether your boxes actually land on cars, which is the thing
that decides whether a submission is worth having. That part is a person reading
a sample.

## Notes for anyone consuming this

There is no generated index — the tree is the index. A committed manifest of
what is here would be derived data living in git, drifting from the archives it
describes.

Archives are stored in plain git, not LFS. Git stores each file once, by the
hash of its content, so an update that adds images stores and uploads only its
new image files and their label files. The images already here are not stored
again.

## Licences

Two licences, by path:

| Path | Licence |
| :--- | :--- |
| `archives/` — the archives | [CC BY 4.0](LICENSE) |
| `FORMAT.md`, and `conformance/` — the cases that test it | [CC BY 4.0](LICENSE) |
| `GLOSSARY.md`, `README.md`, `CONTRIBUTING.md`, `docs/` — the prose around the format | [CC BY 4.0](LICENSE) |
| `tools/`, including the corpus validator in `tools/r49-validate/` | [MIT](LICENSE-MIT) |
| `packages/`, including `@rails49/r49`, `rails49-r49` and their conformance runners | [MIT](LICENSE-MIT) |
| `scripts/`, `.github/`, and the workspace files at the root: `package.json`, `pnpm-workspace.yaml`, `pnpm-lock.yaml`, `.nvmrc` | [MIT](LICENSE-MIT) |

Any code added outside these paths is MIT and is added to this table with it.
Code and prose moved here from [rails49/occupancy](https://github.com/rails49/occupancy)
take the licence of their path here; see
[ADR 0019](docs/adr/0019-what-moves-here-from-occupancy-takes-the-licence-of-its-path.md).
