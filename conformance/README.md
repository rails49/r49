# Conformance cases

Inputs with the outcome [FORMAT.md](../FORMAT.md) gives them. An implementation
of the format in any language runs every case here and agrees with each one.
The TypeScript runner is [`packages/r49/tests/conformance.ts`](../packages/r49/tests/conformance.ts),
run by `pnpm test`; the Python one is
[`packages/r49-py/tests/test_conformance.py`](../packages/r49-py/tests/test_conformance.py),
run by `uv run pytest` there.

## A case

Each directory under `cases/` is one case. It holds exactly one input:

* `archive.r49`: an archive, to be read from its folder. One case,
  `reject-archive-a-file`, holds a file there instead, which every reader
  refuses as `archive/no-manifest`.
* `manifest.json`: a bare manifest, to be parsed on its own. FORMAT.md exempts
  a bare manifest from `archive/no-manifest`, `images/missing` and
  `images/orphan`. A runner whose implementation reads manifests only inside an
  archive may hold the bytes as `manifest.json` beside a placeholder for the
  reference image the manifest names, which is what the TypeScript runner does.
* `track.json`: tracks, `{ "tracks": [...] }`, each a track as
  [FORMAT.md § Track](../FORMAT.md#track) gives it. The case is about the curve
  between nodes, [FORMAT.md § Node](../FORMAT.md#node), not about accepting or
  refusing: see [A track case](#a-track-case).
* `zones.json`: exclusion zones, `{ "exclusion_zones": [...] }`, each a zone
  as [FORMAT.md § Exclusion zone](../FORMAT.md#exclusion-zone) gives it. The
  case is about which points are in a zone: see [A zone case](#a-zone-case).

and `expected.json`, which for an archive or a manifest is:

```jsonc
{
  "description": "…",            // what the case is about; not checked
  "result": "accept",            // or "reject"
  "rule": "manifest/schema",     // reject only: the format rule id
  "dpt": 164.9425287356322,      // accept only: DPT, or null where it does not resolve
  "residual": null,              // accept only: the residual, or null
  "tolerance": 1e-9,             // absolute; applies to dpt and residual when either is a number
  "image_mismatches": [          // accept only: what the archive reports; absent means none
    { "rule": "images/orphan", "filename": "notes.txt" }
  ],
  "images": [                    // an accepted archive only: every image read, in order of path
    {
      "filename": "a.jpg",
      "labeled_complete": false,
      "labels": [],              // each label as its label file holds it
      "checked": []              // each checked point, with its reason if it has one
    }
  ],
  "sensors": [],                 // an accepted archive only: the sensors read
  "blocks": [],                  // an accepted archive only: the blocks read; absent means none
  "block_lengths": {             // an accepted archive only: each block's length; absent means not checked
    "West": 601,                 // whole mm
    "East": "not-on-one-track"   // or the reason there is none
  },
  "exclusion_zones": []          // accept only: the exclusion zones read; absent means none
}
```

A case **agrees** when:

* the outcome is `result`;
* on reject, the rule id reported is `rule`;
* on accept, each of `dpt` and `residual` that is present is `null` when the
  implementation's is null, and otherwise within `tolerance` of it. Absent
  means not checked;
* on accept, the image mismatches the implementation reports are
  `image_mismatches`, in any order, or none when it is absent;
* on accept, the exclusion zones the implementation reads are
  `exclusion_zones`, in that order, or none when it is absent;
* for an accepted archive, the images the implementation reads are `images`,
  in that order, and its sensors are `sensors`. An image with no label file
  reads as not labeled complete, with no labels and no checked points. A key
  absent from a label, a checked point or a sensor is absent from what was
  read. Both are required. Its blocks are `blocks`, in that order, or none
  when it is absent;
* for an accepted archive, each block in `block_lengths` has that length in
  whole mm, or no length and that reason, as
  [FORMAT.md § A block's length](../FORMAT.md#a-blocks-length) gives them.

Cases assert rule ids, never message text: the id is the contract, the wording
is not. Every format rule id has at least one case: a rejecting case, or for
`images/missing` and `images/orphan`, which are reported and never refused, an
accepting case that reports it. Each rejecting case breaks exactly one rule,
since FORMAT.md does not say which rule is reported when several are broken.

### A track case

Its `expected.json`:

```jsonc
{
  "description": "…",            // what the case is about; not checked
  "points": [                    // points on the curve
    { "track": 0, "segment": 0, "t": 0.5, "x": 150, "y": 200, "heading": 0.9272952180016122 }
  ],
  "nearest": [                   // the point on the tracks nearest `at`
    { "at": { "x": 333, "y": 140 }, "track": 0, "x": 333, "y": 100, "heading": 0, "distance": 40 }
  ],
  "tolerance": 1e-9              // absolute; applies to every number checked
}
```

`segment` is the index of the segment's first node in the track's `nodes`. A
track case **agrees** when:

* for each of `points`, the point on that segment at `t` is within `tolerance`
  of `x` and `y`, and the heading there is in (−π, π] and within `tolerance`
  of `heading`, modulo 2π;
* for each of `nearest`, the nearest point is on track `track`, its position
  and its distance from `at` are within `tolerance` of `x`, `y` and
  `distance`, and its heading is as for `points`.

Every expected value in a track case comes from a closed form, worked in the
case's `description`, never from an implementation's output.

### A zone case

Its `expected.json`:

```jsonc
{
  "description": "…",            // what the case is about; not checked
  "points": [                    // whether each point is in one of the zones
    { "at": { "x": 50, "y": 50 }, "in": true }
  ]
}
```

A zone case **agrees** when, for each of `points`, the implementation says
`at` is in one of the zones exactly when `in` is true. Each answer is worked
in the case's `description` from
[FORMAT.md § Exclusion zone](../FORMAT.md#exclusion-zone), never taken from an
implementation's output. The zones' points are whole numbers, and each point
asked about is either on an edge exactly or well away from it, so rounding
decides no answer.

## The cases

The names say what each is about: `accept-*`; `reject-*`, named after the rule
broken; `images-*` for an archive that loads and reports an image mismatch;
`fit-*` for the calibration fit; `height-*` for the fit with a camera
height; the track cases, `curve-*` for points on the curve between nodes
and `nearest-*` for the nearest point on a track; the zone cases,
`zone-*`, for the points in an exclusion zone; and `block-*`, archives whose
blocks have a length or the reason there is none. Each length in a `block-*`
case was computed from FORMAT.md at 40 digits, by root finding and adaptive
quadrature in place of the sampling and Simpson's rule, and lies at least
0.09 mm from a half.
`accept-written-by-typescript`,
`accept-written-by-typescript-exclusion-zones` and
`accept-written-by-typescript-blocks` are archives `@rails49/r49`'s writer
wrote, with that package's DPT and residual.
`format-v5` is a frozen archive; it is never regenerated, and its
[README](cases/format-v5/README.md) says why. `reject-version-4-archive` is a
version 4 archive rails49/occupancy wrote, which every reader refuses as
`manifest/version`. Every other archive case is a folder in version 5; the
`reject-filename-*` cases break the rule on the manifest's `reference`.
`accept-symbolic-links` holds links that git keeps as links, to files and a
folder in `linked/` beside the archive.

The DPT and residual in the `fit-*` and `height-*` cases were computed from
FORMAT.md § The calibration fit by an implementation separate from this
repository's package, and agree with it.

## Adding a case

Add a directory with an input and `expected.json`, and say in `description`
what the case shows. A new format rule needs a rejecting case before it is
done. Never change an existing case's input or expectation to make an
implementation pass: a case that changes changes the format.

## Licence

The cases are [CC BY 4.0](../LICENSE), like the format they test.
