# The `.r49` format

This document defines the `.r49` layout archive, so that you can read one in any
language without reading any program that writes them. The vocabulary it uses is
in [GLOSSARY.md](GLOSSARY.md).

It holds two kinds of rule, kept apart on purpose:

* **[Format rules](#format-rules)** say what an archive is. They hold for every
  archive, inside the corpus and outside it. A folder that breaks one is
  not a valid archive. A reader refuses it, except under the two image rules, which a
  reader reports.
* **[Corpus rules](#corpus-rules)** say what this repository accepts. They sit
  here because a reader needs some of them to interpret a field (the vocabulary
  above all), but an archive that breaks one is still a valid archive.

A third kind, [reader requirements](#reader-requirements), this document does
not set at all.

This document is licensed [CC BY 4.0](LICENSE), like the archives it describes.

## The archive

An archive is a folder named `*.r49`. It holds three kinds of JSON file, each
UTF-8 JSON with no byte-order mark, and the images. At its root it holds:

* `manifest.json`: the manifest, described below. It holds the layout.
* The reference image, at the root under the filename the manifest's
  `reference` names, and its label file if it has one.
* `sensors.json`: the [sensors file](#the-sensors-file), if the archive has
  sensors. It also holds the blocks.

Every other image is under `images/`, at any depth, with its label file if it
has one. Nothing else. A reader reads a symbolic link to a file as that file,
and does not follow a symbolic link to a folder or count a broken link as a
file.

The **images** are the reference image and every file under `images/` whose
name does not end in `.json`, in order of path. The manifest lists none of
them: adding an image adds files and rewrites none.

An image's **label file** is `<image filename>.json` beside the image, as
`images/IMG_2866.jpg.json` beside `images/IMG_2866.jpg`. It holds the image's
labels, described [below](#label-file). An image with no label file has no
labels and is not labeled complete. A label file beside no image is reported,
as a stray image is.

An archive ignores any path with a segment that starts with a dot, so
`.DS_Store`, `images/.DS_Store` and `.git/config` report no `images/orphan`. A
manifest whose `reference` is such a name reports `images/missing`.

A writer writes a file whole, by rename, so that a reader never finds a part of
one. It writes an image before its label file, and `manifest.json` last, and
writes only the files whose content changed: a changed label writes that
image's label file, and a moved sensor writes `sensors.json`.

One archive is one layout seen from one camera position. Calibration, tracks,
exclusion zones, sensors and blocks belong to the layout, not to an image, so
every image in an archive shares them.

## The manifest

```jsonc
{
  "version": 5,
  "id": "0PKAbvK57FA",
  "layout": {
    "name": "…", "description": "…", "contact": "…",      // all optional
    "scale": "HO",
    "calibration": {                                      // optional, reads as { "points": [] }
      "points": [                                         // optional, reads as []
        { "px": { "x": 0, "y": 0 }, "world": { "x": 0, "y": 0, "z": 0 } }
      ],
      "camera_height_mm": 1150,                           // optional
      "reference_height_mm": 85                           // optional, reads as 0
    },
    "tracks": [                                           // optional, reads as []
      {
        "nodes": [ { "x": 0, "y": 0, "heading": 0 }, { "x": 100, "y": 0, "heading": 0 } ],
        "clicks": [ { "x": 0, "y": 0, "straight": true }, { "x": 100, "y": 0 } ]  // optional, reads as []; straight optional
      }
    ],
    "exclusion_zones": [                                  // optional, reads as []
      { "points": [ { "x": 0, "y": 0 }, { "x": 100, "y": 0 }, { "x": 50, "y": 80 } ] }
    ]
  },
  "camera": { "resolution": { "width": 1920, "height": 1080 }, "model": "…" },  // model optional
  "reference": "frame-01.jpg"
}
```

A *number* is any finite JSON number. An *integer* is a number with no fractional part.
A *string* may be empty unless the table says otherwise. Image positions are in
pixels of the frame `camera.resolution` names, with `x` to the right and `y`
down. Layout positions are in millimetres.

### Root

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `version` | the integer `5` | The format version. See [Versions](#versions). |
| `id` | non-empty string | The archive's identity. It names one reference image, calibration, set of tracks, scale and resolution. It is identity, not an address: renaming or moving the archive, or changing its exclusion zones, does not make it a different archive. |
| `layout` | object | The layout the camera sees. |
| `camera` | object | The camera the images were taken with. |
| `reference` | string | The reference image's filename: one segment, at the archive's root. It is not empty, `.` or `..`, and does not end in `.json`. |

The **reference image** is the image the layout is drawn on: the calibration
points, the tracks and the exclusion zones are positions in it. It is an image
of the archive like any other, and may have a label file.

The format asks only that an `id` be a non-empty string. How a writer mints one
is the writer's choice. A change to the reference image, the calibration, the
tracks, the scale or the resolution makes a different archive, which a writer
gives a new `id`. A change to the exclusion zones does not: the archive keeps
its `id`.

### `layout`

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `name`, `description`, `contact` | string, optional | Free text. |
| `scale` | a scale name from [Scales and gauge](#scales-and-gauge) | The modelling scale. Required, with no default: DPT depends on it. |
| `calibration` | object | The reference points that fix DPT. |
| `tracks` | array of track | The layout's tracks, each a line along its middle, drawn once and shared by every image. |
| `exclusion_zones` | array of exclusion zone, optional | The parts of the picture not used for training. Absent reads as `[]`. |

### `layout.calibration`

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `points` | array of reference point | The reference points. Empty means uncalibrated, which is a valid state. |
| `camera_height_mm` | number > 0, optional | The camera height: its distance above layout zero, in mm. |
| `reference_height_mm` | number, optional | The reference height: the railhead's height above layout zero, in mm. DPT is reported on this plane. Absent reads as 0. |

A **reference point** is a feature given twice:

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `px` | `{ x, y }`, numbers | Where the feature is in the image, in pixels. |
| `world` | `{ x, y, z }`, numbers | Where it is on the layout, in mm, from an origin and orientation the author chose. The origin is the same for every point in the layout; `z` is the height above layout zero. |

A reference point has no `id` and no name. Nothing refers to a single point.

### Track

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `nodes` | array of node, at least two | The line's nodes, in order. Two consecutive nodes are never at the same position, so every segment has a length. Nodes may lie outside the frame, as a span's ends may. |
| `clicks` | array of click, optional | The points a person marked on the middle of the track in an editor, in track order. Absent reads as `[]`. |

The nodes are the line's geometry, and every reader uses them. The clicks are
the editor's input, kept so that a later session can edit the line; every other
reader ignores them. The format does not promise that the nodes are a function
of the clicks: an editor may fit nodes to clicks in any way, change how it fits
them, or store a line with no clicks at all.

A track has no `id` and no name. Nothing refers to a single track.
Tracks do not branch: a turnout or a crossing is not traced.

### Click

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `x`, `y` | numbers | Where the person clicked, in image pixels. |
| `straight` | boolean, optional | The gap from this click to the next one, in stored order, is straight. Absent reads as `false`: the gap is free. The last click of a track starts no gap and may not be `true`. |

A gap is the line between two neighbouring clicks. Like the clicks, the
`straight` flags are the editor's input, and every other reader ignores them.

### Node

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `x`, `y` | numbers | The node's image position. |
| `heading` | number | The direction the track runs at the node, in radians: `atan2(dy, dx)` in image pixels, pointing from this node towards the next. Any finite number; headings that differ by a multiple of 2π are the same direction. |

Between two consecutive nodes A and B the track is the cubic Bézier curve
from A to B with control points

```text
A + h · (cos θA, sin θA)
B − h · (cos θB, sin θB)
```

where θA and θB are the two headings, `d` is the distance from A to B, `φ` is
θB − θA brought into (−π, π], and

```text
h = d / (3 · cos²(φ / 4))
```

Two segments that meet at a node share its heading, so a track has no
kink. Both headings along the chord give a straight segment. Headings symmetric
about the chord give a curve within 0.03 % of the radius of the circular arc
through A and B, for turns up to 90°.

`@rails49/r49` computes this curve as `segment`, `pointAt` and `headingAt`,
the nearest point on a set of tracks, with its [place](#a-place-on-a-track), as
`nearestOnTrack`, and an angle brought into (−π, π] as `wrapAngle`;
`rails49-r49` names them `segment`, `point_at`, `heading_at`,
`nearest_on_track` and `wrap_angle`.

### Exclusion zone

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `points` | array of `{ x, y }`, numbers, at least three | The polygon's points in the reference image, in order. The last joins the first, so the polygon is closed. Points may lie outside the frame. |

An **exclusion zone** is a part of the picture that is not used for training,
because the track there is hidden, obstructed or badly lit. A layout has any
number of them. A track may run through one.

A point is in a zone when it lies on one of the polygon's edges, a point of the
polygon included, or when the polygon winds around it a number of times other
than zero. The winding number counts how often the edges, followed from the
first point through each in turn and back, go around the point: once for each
turn one way, minus once for each turn the other way. A polygon that crosses
itself covers each part it winds around a number of times other than zero. A
part it goes around twice the same way, such as the middle of a five-pointed
star drawn in one line, is in. A part it goes around once each way is out. A
point is in an exclusion zone when it is in any of the layout's zones.

Two implementations that work in double precision give the same answer except
where rounding decides it, and there they can differ: a point within about
10⁻⁹ px of an edge that is neither horizontal nor vertical.

`@rails49/r49` answers this as `inExclusionZone`; `rails49-r49` names it
`in_exclusion_zone`.

An exclusion zone has no `id` and no name. Nothing refers to a single zone.

### `camera`

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `resolution` | `{ width, height }`, integers | The frame every image position is in. |
| `model` | string, optional | Free text. |

## Label file

```jsonc
{
  "labeled_complete": false,                              // optional, reads as false
  "labels": [                                             // optional, reads as []
    { "id": "…", "class": "stock",
      "p0": { "x": 0, "y": 0 }, "p1": { "x": 0, "y": 0 },
      "provenance": "human" },
    { "id": "…", "class": "stock.loco.steam",
      "p0": { "x": 0, "y": 0 }, "p1": { "x": 0, "y": 0 },
      "provenance": "corrected", "proposed_by": "v1.0.0" }
  ],
  "checked": [ { "x": 0, "y": 0, "reason": "car end" } ]  // optional, reads as []
}
```

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `labeled_complete` | boolean | Labeled complete: a person's assertion that no car in this image is unlabeled. An image marked complete with no labels is a valid all-background sample. Absent reads as `false`; nothing but a person sets it. |
| `labels` | array of car label | The cars in this image. |
| `checked` | array of checked point, optional | Checked points: each a point in image pixels where a person asserted, after a model disagreed, that the labels are right. Absent reads as `[]`. |

A checked point:

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `x`, `y` | number | The point in image pixels. |
| `reason` | string, optional | Why the model was wrong there. Any string is valid in the format; the [reasons](#checked-point-reasons) are a corpus rule. Absent means the person gave none. |

### Car label

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `id` | non-empty string | Unique among this image's labels. Label ids and sensor ids are separate namespaces and are never compared. |
| `class` | string | The car's class: a dotted name such as `stock.loco.steam`. Any string is valid in the format; the [vocabulary](#the-vocabulary) is a corpus rule. |
| `p0`, `p1` | `{ x, y }`, numbers | The span: the two ends of the car's visible part along its centerline, in image pixels. The car's width is not stored. |
| `provenance` | `"human"`, `"proposed"` or `"corrected"` | How the label came to exist: drawn by a person, a model's proposal accepted as is, or a model's proposal a person then edited. |
| `proposed_by` | non-empty string | The proposing model's version, in any form. Required when `provenance` is `proposed` or `corrected`; forbidden when it is `human`. |

A span covers what the camera sees of the car, whatever hides the rest: a
tunnel portal, a bridge, a building, a tree, another car, the edge of the
frame. A span over the hidden part would ask a model to predict pixels it
cannot see. A car seen in two pieces, for example under a road bridge, is two
labels, one per visible piece. A car the camera cannot see at all has no label.
A car partly behind its neighbour ends where it comes into view, which is also
where the neighbour ends, so the two spans share that point exactly and the
cars form one train.

`provenance` has no default. A missing one would otherwise pass model output off
as a person's work. No record of the original proposal is kept on a `corrected`
label.

A train is not stored. Cars whose ends coincide exactly form one, and the
coupling between them is the shared end point. Where something other than the
two cars, such as a bridge, hides the point where they meet, their ends do not
coincide and they form separate trains.

## The sensors file

```jsonc
{
  "sensors": [                                            // name optional
    { "id": "West.A", "x": 400, "y": 505 },
    { "id": "West.B", "x": 1601.2, "y": 492, "name": "…" }
  ],
  "blocks": [ { "name": "West" } ]                        // optional, reads as []
}
```

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `sensors` | array of sensor | Points on the layout where occupancy must be reported. They describe where an answer is wanted, not what is in any image, and are never training data. An archive with no `sensors.json` has no sensors. |
| `blocks` | array of block, optional | The layout's blocks. Absent reads as `[]`. An archive with no `sensors.json` has no blocks. |

A **sensor**:

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `id` | non-empty string | Unique among the layout's sensors. |
| `x`, `y` | numbers | The sensor's position in the reference image. |
| `name` | string, optional | Free text, not unique. |

A **block** is a stretch of track between two sensors:

| Field | Type | Meaning |
| :--- | :--- | :--- |
| `name` | non-empty string | Unique among the layout's blocks. The block's sensors are the two whose ids are `<name>.A` and `<name>.B`, and both are in `sensors`. |

A block's length is computed, never stored: see
[A block's length](#a-blocks-length).

## Strictness

* **Unknown keys are refused**, in every object of all three kinds of file, not
  ignored. A reader that
  dropped them would save a newer archive shorter than it arrived, deleting
  what a newer writer wrote.
* The only defaults are the ones marked *reads as* above. They are what a reader
  sees when the key is absent. A writer does not add an absent optional key to
  a file it saves.

## Versions

The **format version** is the manifest's `version`. It is **5**, and this
document defines version 5 only. A manifest with any other `version` is refused
before anything else in it is read, and before any other file is read. A reader
refuses version 4, and converts no older version.

The version changes only when an old file would be misread, or a new file would
lose data, under the old rules. An added optional field does neither, so it adds
no version ([ADR 0008](docs/adr/0008-v4-only-and-optional-fields-add-no-version.md)):
an old archive still loads, and a newer archive that uses the field is refused
by an older reader with `manifest/unknown-key`, not misread. A reader that
refuses an archive that way should say that the archive may come from a newer
version and that upgrading may let it load.

Packages that implement the format carry their own version, separate from the
format version. A package release can change without the format changing.

## Format rules

A reader that refuses an archive names the rule it broke by its **rule id**. The
id is the contract; the wording of the message is not. When an archive breaks
more than one rule, which one is reported is not specified.

The rules whose ids start with `manifest/` hold for all three kinds of JSON
file: the manifest, a label file and the sensors file.

| Rule id | The archive is refused because |
| :--- | :--- |
| `archive/no-manifest` | the archive has no `manifest.json` at its root, or is a file and not a folder. |
| `manifest/not-json` | a JSON file is not UTF-8 JSON: it does not parse, holds a byte that is not UTF-8, or starts with a byte-order mark. |
| `manifest/version` | the manifest's `version` is not 5, including a manifest that is not a JSON object. |
| `manifest/unknown-key` | an object holds a key this document does not define. |
| `manifest/duplicate-id` | two sensors, or two labels in one image, share an `id`. |
| `manifest/provenance` | a label's `provenance` is missing or not one of the three, or `proposed_by` is present on `human`, or missing or empty on `proposed` or `corrected`. |
| `manifest/filename` | the manifest's `reference` is not one segment, or is empty, `.` or `..`, or ends in `.json`, in an archive or a bare manifest. |
| `manifest/exclusion-zone` | an exclusion zone has fewer than three points. |
| `manifest/block` | a block's sensor `<name>.A` or `<name>.B` is not in the sensors file, or two blocks share a name. |
| `manifest/schema` | any other field is missing, has the wrong type or is out of range: no `scale`, an unknown scale name, no `id` or an empty one, no `reference`, a `camera_height_mm` of 0 or below, a non-integer resolution, a track of one node or with two consecutive nodes at one position, a node with no `heading`, a track whose last click is `straight`, a sensors file with no `sensors`, a block with no `name` or an empty one, a number too large to be finite such as `1e999`. |

Two rules are about the files, and a reader reports them instead of refusing
the archive. It loads the archive and lists each disagreement, by its file name,
under its rule id:

| Rule id | Reported when |
| :--- | :--- |
| `images/missing` | the archive does not hold the reference image the manifest names. |
| `images/orphan` | the archive holds a file that is none of `manifest.json`, `sensors.json`, the reference image, a file under `images/` whose name does not end in `.json`, and the label file of an image the archive holds. |

A reader that parses a manifest on its own, without an archive, applies every rule
except `archive/no-manifest`, `images/missing` and `images/orphan`.

## Scales and gauge

The prototype's standard gauge is **1435 mm**. A model's track gauge in mm is
the standard gauge divided by its scale's ratio.

| Scale | Ratio | Track gauge |
| :--- | ---: | ---: |
| `G` | 1:25 | 57.40 mm |
| `O` | 1:48 | 29.90 mm |
| `S` | 1:64 | 22.42 mm |
| `HO` | 1:87 | 16.49 mm |
| `T` | 1:120 | 11.96 mm |
| `N` | 1:160 | 8.97 mm |
| `Z` | 1:220 | 6.52 mm |

These seven names are every valid `layout.scale`. Compute the gauge from the
ratio; the third column is rounded.

## The calibration fit

**DPT** (dots per track) is image pixels per track gauge, measured on the
reference plane. It is not stored. Every reader computes it from the reference
points with the one fit below, so that every reader filters on the same number.

Let `h` be `camera_height_mm`, possibly absent; `z_ref` be `reference_height_mm`,
0 when absent; and `gauge` be the model's track gauge in mm.

### Which points enter the fit

A point is **left out**, for the first of these reasons that applies:

1. **Off the reference plane.** `h` is absent and the point's `z` is not `z_ref`.
   Without a camera height the fit can speak only about the plane the reference
   height names. The point stays in the archive; it just does not count.
2. **At or above the camera.** `h` is present and the point's `z` is `h` or more.
3. **No partner.** No other point that passed 1 and 2 has the same `z`.

Heights compare exactly; they are typed by hand.

The **pairs** are every unordered pair of points that were not left out and share
the same `z`. Two points at different heights never form a pair: they are at
different depths, so their pixel separation is not a scale times a distance.

### DPT

For each pair `i, j`:

```
d_px  = distance between px_i and px_j                (image pixels)
d_mm  = distance between world_i and world_j in x, y  (mm; z is equal)
d_px' = d_px · (h − z) / h      when h is present, otherwise d_px
```

Under a camera at height `h`, a length at height `z` looks `z / (h − z)` too
large. `d_px'` removes that, scaling every pair to layout zero, which is what
lets pairs at different heights enter one fit. Then:

```
s   = Σ(d_px' · d_mm) / Σ(d_mm²)       over all pairs
DPT = s · gauge · h / (h − z_ref)      when h is present
DPT = s · gauge                        when h is absent
```

The `d_mm²` weighting trusts long baselines more, because a click is off by a
fixed number of pixels and so a short baseline is proportionally noisier.

DPT **does not resolve**, and is reported as null, when `Σ(d_mm²)` is 0 (no
pairs, or only coincident points), or when `h` is present and is at or below
`z_ref`. Null means the fit cannot answer, not zero.

### Residual

```
residual = sqrt( Σ(d_px' − s · d_mm)² / n )    over the n pairs, in image pixels
```

The residual is null when there are fewer than two pairs, since one pair fits
itself exactly, or when `Σ(d_mm²)` is 0. It is a cross-check, never a rule. A
large residual means a mistyped reference point, or, when points sit at more
than one height, a wrong camera height. When every point shares one height it
cannot see a wrong camera height at all.

### The fit result

A fit reports, together:

* **DPT**, or null.
* **The residual**, or null.
* **The pairs used**, each by its two points.
* **The points left out**, each with which of the three reasons applied.
* **Whether the camera height fits**: null when `h` is absent; otherwise true
  when `h` is above every reference point's `z`, false if not. False is not a
  format error, but it means the camera height or a height was mistyped, and
  the DPT should not be trusted.

## A block's length

A block's length is the distance along its track from one of its sensors to
the other, in whole mm at the reference height. Tilt and lens distortion are
ignored, as they are for DPT. `@rails49/r49` computes it as `blockLength`, and
`rails49-r49` as `block_length`. Each gives the length, or the reason there is
none.

The **reach** is 1.5 track widths: `1.5 · DPT` image pixels.

### A place on a track

A **place** on a track of `n` nodes is a number from 0 at its first node to
`n − 1` at its last. Its whole part `i` names the segment from node `i` to node
`i + 1`, and its fraction is `t` on that segment. The place of a point on a
set of tracks is the place of the nearest point on them, which
`nearestOnTrack` finds and gives as `along`:

1. Each segment, track by track and segment by segment in stored order, is
   sampled at `t = k / m` for `k = 0 … m`, where `m` is `max(4, ⌈d / 2⌉)` and
   `d` is the distance between the segment's nodes. The sample nearest the
   point is kept; on a tie, the first, so the first track and the first
   segment.
2. On that segment, `t` is refined by bisection, 60 times, between the
   samples on either side of the kept one, brought into [0, 1]: where
   `(P(t) − point) · P′(t)` is negative the lower end moves to the middle,
   and otherwise the upper end does. The place is at the middle of the last
   interval.

A sensor **lies on a track** when the point found is within the reach of it,
the reach itself included. It lies on that point's track, at its place.

### The distance along a track

The distance along a track between places `a` and `b`, in image pixels, with
`lo` the smaller of the two and `hi` the larger, is the arc length of the
curve between them, summed segment by segment by Simpson's rule in 32 steps:

```text
for each segment i, from the first:
  t0 = lo − i, brought into [0, 1]
  t1 = hi − i, brought into [0, 1]
  if t1 > t0:
    h    = (t1 − t0) / 32
    part = (Σ w_k · |P′(t0 + k · h)| over k = 0 … 32) · h / 3
direct = the parts added in order of i
```

The weight `w_k` is 1 at `k = 0` and `k = 32`, 4 at an odd `k` and 2 at any
other. `P′` is the derivative of the segment's curve
([Node](#node)), from `A` to `B` with control points `C0` and `C1`, and `|P′|`
is its length, `√(x² + y²)`:

```text
P′(t) = 3 · ((1 − t)² · (C0 − A) + 2 · (1 − t) · t · (C1 − C0) + t² · (B − C1))
```

A **closed track** is one whose first and last nodes lie within the reach of
each other. On a closed track the distance is the shorter way round. The way
across the ends is

```text
round = distance from hi to n − 1  +  gap  +  distance from 0 to lo
```

where `gap` is the straight distance from the last node to the first and each
distance is `direct` between its two places. The distance is `round` when
`round` is less than `direct`, and `direct` otherwise. On a track that is not
closed it is `direct`.

`@rails49/r49` computes the distance along a track as `distanceAlong`, and
`rails49-r49` as `distance_along`. Each takes DPT, which tells a closed track.

### The length

For a block whose sensors are `A` and `B`:

1. When DPT does not resolve, the block has no length, and the reason is
   `not-calibrated`.
2. When `A` or `B` lies on no track, or the two lie on different tracks, the
   block has no length, and the reason is `not-on-one-track`.
3. Otherwise `px` is the distance along their track between their places, and
   the length is `(px / DPT) · gauge`, with `gauge` the model's track gauge in
   mm, rounded to the nearest whole mm; a half rounds up.

Two implementations that follow these steps in double precision give the same
answer except where rounding decides it, and there they can differ: a sensor
equally near two tracks, or two parts of one track, or at the reach, to within
about 10⁻¹² px; and a length within about 10⁻⁹ mm of a half. The curve's
control points come from cosines and sines, whose last bit differs between
languages for some headings.

## Corpus rules

These apply to archives submitted to this repository, and are checked when one
is. They are not format rules: an archive that breaks one is still valid, and an
outside reader may load it.

### Blocking

A submission under `archives/<handle>/` is refused, with the id shown, unless:

| Rule id | Rule |
| :--- | :--- |
| *a format rule id* | The archive is valid under every [format rule](#format-rules). |
| `archive/id-collision` | No other archive in the corpus has the same `id`. |
| `archive/sensors` | The archive has no `sensors.json`. |
| `images/duplicate` | No image has the same bytes as another image in this archive or in any other archive in the corpus. A reference image is exempt where the other image is the reference image of another archive. |
| `images/shared-reference` | Of the archives whose reference images have the same bytes, at most one has the reference image's label file. |
| `images/reference` | An [update](#warnings)'s reference image has the bytes of the reference image the corpus holds for its `id`. |
| `images/checked` | Every checked point lies inside its image: `0 ≤ x ≤ width` and `0 ≤ y ≤ height` of `camera.resolution`. |
| `images/checked-reason` | Every checked point's `reason`, where it has one, is one of the [reasons](#checked-point-reasons). |
| `labels/provenance` | No label is `proposed` in an image not labeled complete. Marking an image complete confirms every label in it, proposals included. |
| `labels/class` | Every label's `class` is in the [vocabulary](#the-vocabulary). |
| `path/shape` | The archive is a folder at `archives/<handle>/<slug>.r49`. A file inside it is part of that archive. |
| `path/slug` | The folder name is lowercase letters, digits and single hyphens, then `.r49`. |
| `path/owner` | `<handle>` is the GitHub handle of whoever submits it. |

The corpus has one **held-out list**, `archives/held-out.txt`: the images no
model of the project trains on. It is UTF-8 text with one entry per line, each
`<archive id>/<path>`, the image's path from the archive's root, and ends with
a newline. It has no comments and no
blank lines. It is refused unless:

| Rule id | Rule |
| :--- | :--- |
| `held-out/image` | Every entry names an image of an archive in the corpus. The image need not be labeled complete. |
| `held-out/removed` | An entry goes only when its image goes, in the same change. |

### Warnings

A warning is reported and never refuses a submission.

| Rule id | Warns when |
| :--- | :--- |
| `calibration/dpt` | DPT is below the [recommended DPT](#the-recommended-dpt). |
| `calibration/unresolved` | DPT does not resolve. |
| `calibration/off-reference-plane` | Points are left out as off the reference plane, because there is no camera height. |
| `images/incomplete` | Some images are not labeled complete. |

An **update** is a submission with the `id` of an archive already in the
corpus; its path may differ. It can remove an image. A layout change under the
same `id` is accepted, and the report says the layout changed. These warnings
compare it with that archive:

| Rule id | Warns when |
| :--- | :--- |
| `archive/id-changed` | The archive replaces one at the same path that has a different `id`. |
| `images/removed` | An image the archive held is gone. |
| `images/renamed` | An image the archive held is stored under a new path. |
| `images/replaced` | An image's path holds different bytes. |

### The recommended DPT

The **recommended DPT** is the DPT the corpus asks contributors to reach. It is
**20**. It is this repository's number, used only for the `calibration/dpt`
warning and the capture table in [CONTRIBUTING.md](CONTRIBUTING.md). It is not a
minimum: an archive below it is accepted.

### The vocabulary

The vocabulary is the tree of classes an author may assign:

```
stock
├── loco
│   ├── steam
│   ├── diesel
│   └── electric
├── passenger
└── freight
```

* A class names one node by its path from the root, its segments joined by `.`:
  `stock`, `stock.loco`, `stock.loco.steam`. A class is in the vocabulary when
  that node exists. `stock` is the root of every class, so `loco.steam` is not
  in it.
* Classes match **segment by segment**: `stock` is a prefix of `stock` and of
  `stock.loco`, never of `stockyard`. A reader mapping classes onto its own
  labels should use the same rule, so that a subtype it does not know rolls up
  to the nearest one it does.
* In the authored tree, a nested object is a subtype and any other value is a
  property of the class it sits under. No class carries a property today.

Plain `stock` is always a correct class. A subtype is a refinement an author was
confident of, and a wrong subtype is worse than none. The vocabulary grows; a
class added later does not change any archive already in the corpus.

### Checked point reasons

A checked point's `reason` is one of these strings:

* `shadow or light`
* `hand or object`
* `car on the next track`
* `car end`
* `scenery`
* `other`

They are `checked_reasons` in [`packages/r49/src/data.json`](packages/r49/src/data.json),
beside the vocabulary, and both packages give the list. A checked point with no
reason is valid in the corpus.

## Reader requirements

Some conditions belong to one reader, not to the format or the corpus. This
document does not set them. Set your own:

* **Minimum DPT.** The DPT below which images are too coarse for your model.
  The recommended DPT is a capture target, not anyone's minimum. Filter on the
  fit's DPT and residual as your model needs.
* **Car width.** An archive stores each car's span, not its width. How wide a
  box to draw around a span is a modelling choice.
* **`labeled_complete` filtering.** Whether to train on images that are not
  labeled complete is your choice. In an image labeled complete, everything
  unlabeled is background, verified by a person. In any other image it is not,
  and training on it as background teaches a model that a missed car is not a
  car.
