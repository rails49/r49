# Contributing

Everything here comes down to one thing CI cannot check: **do the boxes actually
land on the cars?** The mechanical checks are just there to keep obvious
breakage out of the way of that question.

## Capturing

**Frame a short stretch of track.** A car needs enough pixels across it to be
located reliably, and that is a fact about your camera and your scale, not about
your layout. The widest strip of track that may span one frame:

<!-- BEGIN GENERATED — do not edit by hand.
     Produced at the root of this repository by:
       pnpm --silent --filter @rails49/r49-validate guidance
     CI diffs this block against that command's output, because the recommended
     DPT it is derived from, in packages/r49/src/data.json, may move. -->

Reference frame: **1920 px** wide. Minimum DPT: **20**.

| Scale | Ratio | Track gauge | Widest track that may span the frame |
| :--- | ---: | ---: | ---: |
| G | 1:25 | 57.40 mm | 5510 mm (5.51 m) |
| O | 1:48 | 29.90 mm | 2870 mm (2.87 m) |
| S | 1:64 | 22.42 mm | 2153 mm (2.15 m) |
| HO | 1:87 | 16.49 mm | 1583 mm (1.58 m) |
| T | 1:120 | 11.96 mm | 1148 mm (1.15 m) |
| N | 1:160 | 8.97 mm | 861 mm (0.86 m) |
| Z | 1:220 | 6.52 mm | 626 mm (0.63 m) |

Shoot a **narrower** strip than the figure for your scale and you are above the minimum;
shoot a wider one and cars are too few pixels across to localise reliably. The numbers
scale linearly with image width — at 3840 px they double.

<!-- END GENERATED -->

So for HO: about 1.6 m of track in frame, and a 4K phone roughly doubles that.
The editor warns you when you are under the minimum, so you do not have to work
this out in advance — but it is much easier to frame correctly than to recapture.

**Calibrate with two points at the same height, as far apart as you can reach.**
Both halves matter. Only points at equal height enter the fit, because under a
camera lens two points at different heights are at different depths and their
separation on screen mixes size with distance. And the fit trusts long baselines
more, because your click is off by a fixed number of pixels either way — so a
short baseline is proportionally noisier.

**One archive is one camera position.** The calibration and the camera are
stored per *archive*, not per image, so moving the camera between shots
invalidates both at once. Vary the lighting and the rolling stock
*within* an archive; a new camera position is a new archive. This is the easiest
way to ruin an otherwise excellent submission.

**Car-free images matter only for track that has a car on it in every complete
image.** Any image you mark complete is already a *verified* statement about
what background looks like: everything unlabeled in it is background a person
has checked ([FORMAT § Reader requirements](FORMAT.md#reader-requirements)).
Where some track has a car on it in every complete image, clear the track, shoot
an image, mark it complete, and label nothing.

**Image count is a target, not a floor.** A couple of dozen frames across varied
conditions is a good archive. There is no minimum, and a six-image archive of an
unusual layout is worth having.

## Labeling

**Use the most specific class you are confident of — and plain `stock` is a
correct answer, not a lazy one.** Subtypes (`stock.loco.steam`,
`stock.freight`, …) are recorded now and trained on by nothing yet, but they
cannot be backfilled without reopening every image. A *wrong* subtype is worse
than none: a passenger car tagged as freight is noise a future model will learn.
If you cannot tell from the photograph, say `stock` and move on.

If your rolling stock genuinely is not representable in the vocabulary, **open
an issue** rather than approximating. The vocabulary is meant to grow.

**Chain a consist; do not place independent boxes.** Couplings are not labeled
and not detected — they are derived from the endpoints of neighbouring cars
coinciding exactly. The editor's chaining gives you that exactness for free;
two boxes placed separately only come close. End a car partly behind its
neighbour where it comes into view, and start the neighbour from that point;
see [FORMAT § Car label](FORMAT.md#car-label).

**`labeled_complete` is the one claim only you can make.** Nothing can verify
that *every* car in an image has been labeled, so nothing pretends to. Tick it
when it is true. An image marked complete with zero cars is valid.

**Assisted labeling is welcome, but check every proposal.** A proposal you
leave as it is stays `proposed`; one you edit becomes `corrected`. Marking an
image labeled complete says you checked every label in it. A `proposed` label in
an image not marked complete **fails CI**, because model output re-entering
training as ground truth is the one loop this corpus exists to prevent.

## Submitting

Submit from your box. In a clone of r49 on `main`, signed in with `gh`, run
`r49-submit` with the box's address:

```bash
pnpm install --frozen-lockfile
pnpm --filter "@rails49/r49-validate..." build
uv run --project tools/r49-submit r49-submit http://box/live
```

It submits the images you marked labeled complete, with their label files and
the reference image, and the review fixes you made on the box, in one pull
request. An image you are still labeling stays on the box.

Without write access to `rails49/r49`, you submit through your fork. The
command makes the fork if you have none, adds it to the clone as the git remote
`fork`, pushes there and opens the pull request from it. Clone `rails49/r49`,
not the fork: the command needs the clone's `origin` to be `rails49/r49`. In a
clone of the fork, run
`git remote set-url origin https://github.com/rails49/r49.git` first. The pull
request merges only after the maintainer approves it. The command says that it
waits for the maintainer and ends; run it again after the merge and it deletes
from the box what was merged.

With write access, the command turns on merge on green and waits for the
checks. Once every check has passed, a pull request that waits for a review is
merged by the command when you are the maintainer. After the merge it deletes
from the box what was merged. When the pull request waits for the maintainer,
the command says so and ends; run it again after the merge and it cleans the
box.

[`tools/r49-submit`](tools/r49-submit/README.md) describes each step.

A box whose occupancy service keeps a copy of the corpus lets you fix labels,
correct a track or a reference point under the same id, and delete an image,
in that copy. The command lists every deletion and asks before it goes on.

You still do two things by hand: answer that question, and confirm the pull
request template's three statements on the pull request's page.

The corpus stores each archive as a folder:

```
archives/<your-github-handle>/<slug>.r49/
  manifest.json
  <reference image>
  <reference image>.json
  images/
    <image file>
    <image file>.json
```

Each image's labels are in its label file beside it. An archive in the corpus
has no `sensors.json`. The slug is lowercase, digits and hyphens; `r49-submit`
names a new archive's folder by the railroad's name and the date.

To change an archive that is already merged, edit it, save it, and replace its
folder's contents with the new save. Keep its id and its image paths: other
projects refer to an image by archive id and path, and CI warns when an update
removes or renames one.

### The held-out list

[`archives/held-out.txt`](archives/held-out.txt) names the images no model of
the project trains on, one `<archive id>/<path>` per line, the image's path
from the archive's root. CI refuses an
entry that names no image in the corpus, and the removal of an entry whose
image stays.

- `r49-submit` holds out every fifth placement, with every image of it. A
  placement is where the cars stand; images with the same placement differ only
  in light. The count runs over all archives with the same reference image.
- A new image that shares a placement with an image in the corpus, in any
  archive, goes to that image's side of the list.
- Remove an entry only with its image, in the same pull request.
- Never add an image that is already in the corpus.

### What an update does

An update is a submission with the id of an archive already in the corpus. Its
folder is the whole archive: it adds images, changes the labels of images
already there, and removes each image it leaves out. To start over after the
camera moved, start a new archive, with a new id.

To remove an image from the corpus, delete its file and its label file, and its
line in the held-out list if it has one, in the same pull request.

### What review consists of

The maintainer reads CI's table — resolution, calibration residual and
completeness for every archive in your PR — and then opens **three images** in
the editor, including one you marked complete, chosen using that table. They
look at whether the boxes land on cars.

For an update, CI also names the images it adds, the images whose labels it
changes, and whether the layout (calibration, tracks, scale) changed.
The maintainer samples the three images from those added or relabeled, and
opens the layout whenever it changed.

**That is a sample, not an audit.** Most of your images will not be opened by
anyone before they are merged. Saying so plainly is deliberate: responsibility
for the images nobody looked at stays with you, and a review whose scope is
hidden would imply a guarantee nobody is making.

### If something is wrong

You will get **changes requested with a specific comment naming a specific
image**, not a closed PR. Almost everything is fixable — a low-resolution
archive can be recaptured, a sloppy box fixed in the editor — and closing would
signal a finality the situation rarely has.

To send the change from a fork, correct the labels or images on your box, close
the pull request yourself, and run `r49-submit` again. It opens a new pull
request; it does not update an open one.

Two things do get a PR closed: a **licence or consent problem** (photographs you
did not take, or identifiable people in frame), which is not fixable by
adjusting the file; and **abandonment**, after a stated wait.

## Licence

By opening a pull request you license the images and labels in it under
[CC BY 4.0](LICENSE). You keep the copyright; anyone may use the material with
credit. Note that this covers the *data*. The code in this repository is MIT,
and the [rails49/occupancy](https://github.com/rails49/occupancy) code and the
model weights it trains from this corpus are AGPL-3.0, for reasons that have
nothing to do with your photographs. The [README](README.md#licences) lists
which paths are which.

## Releasing the packages

Maintainers release `@rails49/r49` and `rails49-r49` as in
[docs/releasing.md](docs/releasing.md).
