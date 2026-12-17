// Public interface of @rails49/r49.
//
// This file is the package's interface — the only surface callers may rely
// on. Anything not exported here is internal and may change without notice.
// Per-symbol documentation lives on the declarations in ./archive.ts and
// ./manifest.schema.ts, because TypeScript discards doc comments written on
// re-export statements.

//── Archive I/O ──────────────────────────────────────────────────────────────
// Read and write .r49 layout archives (manifest.json, sensors.json, the
// images and their label files) through anything that lists an archive's
// files and reads and writes one of them. memoryFiles holds them in a map;
// `@rails49/r49/folder` exports folderFiles, a folder on disk, for Node.
// Every JSON file is validated against the v5 schema on load; invalid input
// throws an R49Error naming the rule it broke.
// There is no path for an older version: loading one fails on the version number.
export { R49Archive, memoryFiles, type ArchiveFiles } from './archive.ts';

//── Rules ────────────────────────────────────────────────────────────────────
// Every refusal names the rule it broke, by a stable id from one closed set, so
// two implementations and the conformance cases agree on *why* an archive was
// refused without agreeing on wording. Format rules are what load() and
// setManifest() throw an R49Error for (and what imageMismatches() reports);
// corpus rules are the corpus validator's, named here so the set is defined
// once. Match on `rule`, never on `message`.
export {
  R49Error,
  RULES,
  FORMAT_RULES,
  CORPUS_RULES,
  type Rule,
  type FormatRule,
  type CorpusRule,
  type ImageMismatch,
} from './rules.ts';

//── Archive types (v5) ────────────────────────────────────────────────────────
// The shape of a parsed manifest, as returned by R49Archive.getManifest(), of
// an image with its label file's content, as getImages() returns them, and of a
// sensor and a block, as getSensors() and getBlocks() return them.
//
// Four geometries, differing in scope and in whether a model ever sees them:
// a CarLabel is the two ends of a car's visible part along its centerline,
// per image, trained on, and carries provenance; a Sensor is a single query
// point, per layout, never trained on, and carries none; a Track is the line
// along the middle of one of the layout's tracks, per layout, and carries none;
// an ExclusionZone is a closed polygon, per layout, where the picture is not
// trained on, and carries none.
export type {
  ManifestData,
  Layout,
  Camera,
  Image,
  LabelFile,
  CarLabel,
  Provenance,
  Sensor,
  Block,
  Track,
  TrackNode,
  ExclusionZone,
  Click,
  Calibration,
  ReferencePoint,
  Point,
  CheckedPoint,
  WorldPoint,
} from './manifest.schema.ts';

export { MANIFEST_VERSION } from './manifest.schema.ts';

//── Scale geometry ───────────────────────────────────────────────────────────
// Callers work with scale names, pixel-domain measurements and the authored
// calibration points — the prototype domain (real-world 1435mm gauge) and the
// model domain (physical gauge in mm) are internal implementation details of
// how getDPT() is computed.
// calibrationFit is the whole fit as one result: DPT, residual, the pairs used
// and the points left out with the reason. getDPT and getDPTResidual read from
// it. Every reader that needs more than a number reads the result rather than
// reapplying the pair rule, so the rule lives in one place.
export {
  calibrationFit,
  getDPT,
  getDPTResidual,
  VALID_SCALES,
  type CalibrationFit,
  type CalibrationPair,
  type LeftOutPoint,
  type LeftOutReason,
  type ValidScales,
} from './manifest.schema.ts';

//── Track curve ──────────────────────────────────────────────────────────────
// The line between a track's nodes, as FORMAT.md § Node defines it, the
// point on a set of tracks nearest a given one with its place, and the
// distance along a track between two places.
export {
  segment,
  pointAt,
  headingAt,
  nearestOnTrack,
  distanceAlong,
  wrapAngle,
  type Segment,
  type NearestPoint,
} from './curve.ts';

//── Exclusion zones ──────────────────────────────────────────────────────────
// Whether a point is in one of a layout's exclusion zones, as FORMAT.md
// § Exclusion zone defines it, and the parts of a span that are in none.
export { inExclusionZone, spansOutsideZones } from './zone.ts';

//── Blocks ───────────────────────────────────────────────────────────────────
// A block's length in whole mm at the reference height, or the reason there
// is none, as FORMAT.md § A block's length defines it.
export { blockLength, type BlockLengthReason } from './block.ts';

//── Identity ─────────────────────────────────────────────────────────────────
// Time-ordered, collision-resistant 11-character identifiers. Archive, label
// and sensor ids are all minted with it, so it lives with the format whose
// `id` fields it fills.
export { make_id } from './uid.ts';

//── Checked point reasons ────────────────────────────────────────────────────
// The list a checked point's `reason` should come from, read from `data.json`.
// An editor offers it, and the corpus validator blocks a reason not on it.
export { CHECKED_REASONS } from './data.ts';

//── Class vocabulary ─────────────────────────────────────────────────────────
// How the vocabulary in `data.json` is read. Here rather than in a caller
// because callers must agree: an editor may warn on a class outside the
// vocabulary, and the corpus validator blocks on it. Not parse-time
// validation — `class` stays a plain string at the format layer.
// `isSegmentPrefix` is the rule itself, exported so a reader mapping classes
// onto a list of its own matches the same way.
export {
  isKnownClass,
  isSegmentPrefix,
  vocabularySubtypes,
  type VocabularyNode,
} from './vocabulary.ts';

// Withheld: the zod schemas (ManifestDataSchema, PointSchema, LayoutSchema,
// …). Exporting them would make zod part of this package's contract, so it
// could not be replaced without a breaking change. Validation is an
// implementation detail — callers get validated data or an exception.
//
// Withheld: STANDARD_GAUGE, SCALE_TO_RATIO, VOCABULARY and getGaugeMM. They
// are read from this package's `data.json` (./data.ts), which is their one
// authored home. Nothing outside this package needs a physical gauge in mm —
// only the pixel-domain getDPT() and the scale names in VALID_SCALES — and
// exposing the prototype domain would invite gauge arithmetic to be
// reimplemented downstream. A caller that needs the values reads the data
// file itself, exported as `@rails49/r49/data.json`, as the corpus validator
// does.
//
// Withheld: `toBase62`. It is a numeric encoding helper, not an identity
// concept — exporting it invites callers to mint ids that bypass the
// timestamp/node/sequence structure `make_id` guarantees. Tests import it
// directly from './uid.ts'.
//
// Withheld: assertManifestVersion. It is the version guard R49Archive applies
// before parsing, not a public predicate — callers that want to know whether
// bytes are loadable should try to load them.
