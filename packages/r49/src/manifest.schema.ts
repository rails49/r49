import { z } from 'zod';
import { R49Error, type FormatRule } from './rules.ts';
import { STANDARD_GAUGE, SCALE_TO_RATIO, SCALES, type Scale } from './data.ts';
import { norm } from './curve.ts';

/**
 * Every valid scale name, in the order `data.json` defines them.
 *
 * Read from the package's data file; no scale table is declared in code.
 */
export const VALID_SCALES: readonly Scale[] = SCALES;

/** A scale name — a key of `data.json`'s `scale_to_ratio`. */
export type ValidScales = Scale;

/** Model-domain track gauge in mm (prototype gauge / scale ratio). Internal — the prototype domain is not part of the package's public contract. */
function getGaugeMM(scale: Scale): number {
  return STANDARD_GAUGE / SCALE_TO_RATIO[scale];
}

/**
 * Resolution in Dots Per Track (DPT): a least-squares scale fit over the
 * calibration pairs, normalized to layout zero by the camera height and
 * reported at the reference plane, converted to track widths.
 *
 * ```
 * pairs = { (i,j) : z_i == z_j,  i < j }
 * d_px' = d_px · (h − z)/h                      // camera height known
 * s     = Σ(d_px' · d_mm) / Σ(d_mm²)   over pairs
 * DPT   = s · gauge_mm(scale) · h/(h − z_ref)
 * ```
 *
 * **Why a height at all.** Layouts are not planar and cameras are not at
 * infinity, so under a pinhole camera at height `h` every length at height `z`
 * images `z/(h−z)` too large — 9.3% at track height under a 1 m camera. That
 * bias lands in DPT and so in car width, the drift tolerance, the `min_dpt`
 * gate and the resample factor. `h` removes it in closed form; focal length
 * cannot, because it cancels from the ratio. See FORMAT.md § The calibration fit.
 *
 * **A pair still needs one height.** Both points of a pair must share `z`, and
 * that is not a simplification: two points at different heights sit at
 * different depths *and* different azimuths, so their pixel separation is not
 * any scale times any distance — recovering it would need the position model
 * deliberately not built (rails49/occupancy#135). What the camera height changes is that pairs
 * at *different* heights now combine correctly into one fit, each normalized to
 * layout zero, where before they either blended silently (a latent ~9% error)
 * or one plane's worth was all you could use.
 *
 * **Absent `h` the fit restricts to the reference plane** — "without a camera
 * height I can only speak about the plane you named" — and points off it stay
 * stored but inert. That is the historical behaviour for the single-plane
 * archives that are the only ones in existence, so it changes no number any of
 * them reports. `z` equality is exact: the values are typed by hand.
 *
 * The `d_mm²` weighting favours long baselines automatically, which is the
 * right bias — click error is a fixed number of pixels, so short baselines are
 * proportionally noisier. It matters twice here, because a wrong `h` is only
 * visible through pairs at two heights, and short baselines drown that signal.
 *
 * @returns DPT, or `null` when no usable pair with a nonzero separation exists
 *          — one rule covering the empty, single-point, off-reference-plane and
 *          coincident-point cases — or when the geometry is incoherent
 *          (`h` at or below the reference plane). `null` means "I cannot
 *          answer", not "zero".
 */
export function getDPT(manifest: ManifestData): number | null {
  return calibrationFit(manifest).dpt;
}

/**
 * The calibration fit as one result: what it reports, which pairs it used, and
 * which points it left out and why. Every calibration point is in a pair or in
 * `leftOut`, never both.
 */
export interface CalibrationFit {
  /** As {@link getDPT}: `null` when calibration does not resolve. */
  readonly dpt: number | null;
  /** As {@link getDPTResidual}: RMS in image pixels, `null` below two pairs. */
  readonly residual: number | null;
  /** The equal-height pairs the fit used. */
  readonly pairs: readonly CalibrationPair[];
  /** The points in no pair, each with the reason. */
  readonly leftOut: readonly LeftOutPoint[];
  /**
   * Whether the camera is above every calibration point, or `null` without a
   * camera height. The format accepts a camera below a point and the fit leaves
   * that point out; refusing to author such a layout is a writer's decision.
   */
  readonly cameraHeightFits: boolean | null;
}

/** Why a calibration point is in no pair of the fit. */
export type LeftOutReason =
  /** No camera height, and the point is off the reference plane. */
  | 'off-reference-plane'
  /** The point is at or above the camera. */
  | 'above-camera'
  /** No other usable point shares its height. */
  | 'no-partner';

/** A calibration point the fit did not use. */
export interface LeftOutPoint {
  readonly point: ReferencePoint;
  readonly reason: LeftOutReason;
}

/** Fit the manifest's calibration. See {@link getDPT} for the arithmetic. */
export function calibrationFit(manifest: ManifestData): CalibrationFit {
  const { calibration } = manifest.layout;
  const h = calibration.camera_height_mm;
  const zRef = calibration.reference_height_mm ?? 0;
  const pairs = calibrationPairs(calibration);
  const leftOut = leftOutPoints(calibration);
  const scale = fitScale(pairs);

  let dpt: number | null = null;
  if (scale !== null && (h === undefined || h > zRef)) {
    // Absent `h` the fit already sits on the reference plane; with it, the fit
    // is at layout zero and this lifts it to where the track is.
    const atReference = h === undefined ? scale : scale * (h / (h - zRef));
    dpt = atReference * getGaugeMM(manifest.layout.scale);
  }

  return {
    dpt,
    residual: residualOf(pairs, scale),
    pairs,
    leftOut,
    cameraHeightFits: h === undefined ? null : !leftOut.some(l => l.reason === 'above-camera'),
  };
}

/** One equal-height pair of calibration points, and the two separations the fit sees. */
export interface CalibrationPair {
  readonly a: ReferencePoint;
  readonly b: ReferencePoint;
  /** Separation in image pixels, normalized to layout zero when the camera height is known. */
  readonly dPx: number;
  /** Separation on the layout, in mm. */
  readonly dMm: number;
}

/**
 * Every usable pair of calibration points, reduced to two separations.
 *
 * The one place the pair rule is applied. {@link getDPT} and
 * {@link getDPTResidual} must select and normalize the same pairs or the
 * residual would describe a fit nobody computed — which is also what makes the
 * residual validate the camera height for free: a wrong `h` normalizes pairs at
 * different heights inconsistently, and that disagreement is exactly what the
 * residual measures. It is blind when every point shares one height, because a
 * uniform scale bias is indistinguishable from a different camera distance.
 */
function calibrationPairs(calibration: ManifestData['layout']['calibration']): CalibrationPair[] {
  const h = calibration.camera_height_mm;
  const zRef = calibration.reference_height_mm ?? 0;
  const pairs: CalibrationPair[] = [];

  for (let i = 0; i < calibration.points.length; i++) {
    for (let j = i + 1; j < calibration.points.length; j++) {
      const a = calibration.points[i];
      const b = calibration.points[j];
      const z = a.world.z;
      if (b.world.z !== z) continue;
      if (unusable(z, h, zRef) !== null) continue;

      const dPx = norm(a.px.x - b.px.x, a.px.y - b.px.y);
      pairs.push({
        a,
        b,
        dPx: h === undefined ? dPx : dPx * ((h - z) / h),
        dMm: norm(a.world.x - b.world.x, a.world.y - b.world.y),
      });
    }
  }
  return pairs;
}

/**
 * Why a point at height `z` can join no pair whatever the other points are, or
 * `null` when it can. Shared by {@link calibrationPairs} and
 * {@link leftOutPoints}, so a point is in a pair exactly when it is not left out.
 */
function unusable(z: number, h: number | undefined, zRef: number): LeftOutReason | null {
  // Without a camera height, only the named plane can be spoken about.
  if (h === undefined) return z === zRef ? null : 'off-reference-plane';
  // A point at or above the camera is not a pose the pinhole model has.
  return z >= h ? 'above-camera' : null;
}

/** Every calibration point in no pair, with the reason, in authored order. */
function leftOutPoints(calibration: ManifestData['layout']['calibration']): LeftOutPoint[] {
  const h = calibration.camera_height_mm;
  const zRef = calibration.reference_height_mm ?? 0;
  const { points } = calibration;

  return points.flatMap((point, i) => {
    const z = point.world.z;
    const reason =
      unusable(z, h, zRef) ??
      (points.some((other, j) => j !== i && other.world.z === z) ? null : 'no-partner');
    return reason === null ? [] : [{ point, reason }];
  });
}

/**
 * The least-squares scale in **pixels per millimetre**, before the gauge turns
 * it into DPT: `Σ(d_px · d_mm) / Σ(d_mm²)`.
 *
 * `null` when the denominator is zero — no pair, or every pair zero millimetres
 * apart. Zero-separation pairs contribute nothing to either sum, so coincident
 * points land here rather than dividing by zero.
 */
function fitScale(pairs: readonly CalibrationPair[]): number | null {
  let numerator = 0;
  let denominator = 0;
  for (const { dPx, dMm } of pairs) {
    numerator += dPx * dMm;
    denominator += dMm * dMm;
  }
  if (denominator === 0) return null;
  return numerator / denominator;
}

/**
 * How badly the calibration points disagree with the scale fitted through them:
 * the RMS of `d_px − s · d_mm` over the same pairs {@link getDPT} uses and with
 * the same height normalization applied, in **image pixels**.
 *
 * A mis-typed world coordinate is otherwise absorbed silently into `s`, which
 * shifts DPT and therefore every derived car width without anything looking
 * wrong. The residual is what makes it visible.
 *
 * It carries a second job once a camera height is authored: a wrong `h`
 * normalizes pairs at different heights inconsistently, so the same number
 * rises. Note the fit *refits* rather than holding a scale fixed, so the RMS
 * lands at roughly half the raw disagreement between planes — a 50% error in
 * `h` over 500 mm baselines at DPT 20 shows ~8 px, against a ~1.4 px click
 * floor. It stays **one number** — which fault it is, is the reader's — and it
 * is blind when every point shares a height, because a uniform scale bias is
 * indistinguishable from a different camera distance. A cross-check, never a gate.
 *
 * Pixels rather than a percentage because a click error is a fixed number of
 * pixels; the number is directly comparable to how precisely a user can hit a
 * feature. It is a pixel-domain quantity and so does not depend on `layout.scale`.
 *
 * @returns The RMS residual, or `null` when fewer than two pairs contribute —
 *          one pair reproduces itself exactly, so its residual is zero by
 *          construction and would claim an agreement nothing checked. This is
 *          "more than two coplanar points", stated in terms of the fit.
 */
export function getDPTResidual(manifest: ManifestData): number | null {
  return calibrationFit(manifest).residual;
}

/** The RMS of `d_px − s · d_mm` over `pairs`; see {@link getDPTResidual}. */
function residualOf(pairs: readonly CalibrationPair[], scale: number | null): number | null {
  if (pairs.length < 2 || scale === null) return null;

  let sumSq = 0;
  for (const { dPx, dMm } of pairs) {
    sumSq += (dPx - scale * dMm) ** 2;
  }
  return Math.sqrt(sumSq / pairs.length);
}

/**
 * The manifest version this package reads and writes. Loading anything else
 * fails on the version number alone, and no code here converts an older one.
 */
export const MANIFEST_VERSION = 5;

const ScaleSchema = z.enum(SCALES);

// Every object below is `.strict()`: an unknown key is a parse error, not
// something to strip. zod's default is to drop unrecognized keys silently,
// which means a manifest written by a newer build round-trips through an older
// one *shorter* than it arrived — the same failure class as a defaulted
// `scale` or a defaulted `provenance`, and invisible until something
// downstream misses a field nobody knows was deleted. Strictness is per
// object, so it has to be spelled on each one; a new object schema without it
// reopens the hole quietly.
// Every number is finite (rails49/occupancy#190). The format says a number is a finite JSON
// number, but zod's `z.number()` accepts `Infinity`, and `JSON.parse("1e400")`
// produces it — so a manifest would load, poison the fit with NaN, and save
// back as `null`, which no reader accepts. Every numeric field goes through
// this, so a new one cannot forget it.
const finite = () => z.number().finite();

const PointSchema = z
  .object({
    x: finite(),
    y: finite(),
  })
  .strict();

// A checked point: where a person said the labels are right. `reason` is any
// string; the list in `data.json` is a corpus rule.
const CheckedPointSchema = z
  .object({
    x: finite(),
    y: finite(),
    reason: z.string().optional(),
  })
  .strict();

const WorldPointSchema = z
  .object({
    x: finite(),
    y: finite(),
    z: finite(),
  })
  .strict();

const ReferencePointSchema = z
  .object({
    /** Where the feature is in the image. */
    px: PointSchema,
    /** Where it is on the layout, in mm from an arbitrary but fixed origin. */
    world: WorldPointSchema,
  })
  .strict();

// Calibration is always present with `points` defaulting to []. "Uncalibrated"
// is a real state, and an empty list expresses it without
// every caller null-checking the parent.
//
// The two heights below are `.optional()` and deliberately **not** `.default()`
// (rails49/occupancy#139). A default is populated by the parser, so the first save of any
// archive — including one merely opened to look at — would write the key into
// someone else's file. That is damage done at save time and invisible
// afterwards, which is the failure the strictness note above exists to prevent.
// They add no version: an old archive loads unchanged, and a new archive is
// refused rather than misread, which is the loud failure `.strict()` produces.
const CalibrationSchema = z
  .object({
    points: z.array(ReferencePointSchema).default([]),
    /**
     * Camera height above layout zero, in mm. Optional — see {@link getDPT}. `.positive()` because a camera at or below
     * the origin is not a representable pose and every reader of it divides by
     * `h − z`. Whether it also clears every calibration point is reported by
     * {@link calibrationFit} as `cameraHeightFits`; refusing to author a layout
     * where it does not is a writer's decision, not the schema's.
     */
    camera_height_mm: finite().positive().optional(),
    /**
     * Railhead height above layout zero, in mm — the plane DPT is reported at.
     * Absent reads as 0, which is the historical meaning of DPT.
     */
    reference_height_mm: finite().optional(),
  })
  .strict()
  .default({});

const SensorSchema = z
  .object({
    id: z.string().min(1),
    x: finite(),
    y: finite(),
    /** Free text, not unique, and never auto-generated — absent when unset. */
    name: z.string().optional(),
  })
  .strict();

const TrackNodeSchema = z
  .object({
    x: finite(),
    y: finite(),
    /** Radians, atan2(dy, dx) in image pixels, pointing the way the nodes run. */
    heading: finite(),
  })
  .strict();

function noCoincidentNeighbours(nodes: readonly TrackNode[]): boolean {
  return nodes.every((n, i) => i === 0 || n.x !== nodes[i - 1].x || n.y !== nodes[i - 1].y);
}

const ClickSchema = z
  .object({
    x: finite(),
    y: finite(),
    /** The gap from this click to the next one is straight. Undefined reads as false. */
    straight: z.boolean().optional(),
  })
  .strict();

function noStraightLastClick(clicks: readonly Click[]): boolean {
  return clicks.length === 0 || !clicks[clicks.length - 1].straight;
}

const TrackSchema = z
  .object({
    nodes: z
      .array(TrackNodeSchema)
      .min(2)
      .refine(noCoincidentNeighbours, {
        message: 'two consecutive track nodes coincide: every segment needs a length',
      }),
    /**
     * The editor's input, in track order; other readers ignore it. Undefined
     * when the archive has none, which FORMAT.md reads as [].
     */
    clicks: z
      .array(ClickSchema)
      .refine(noStraightLastClick, {
        message: 'the last click is marked straight: no gap starts there',
      })
      .optional(),
  })
  .strict();

const ExclusionZoneSchema = z
  .object({
    /** The polygon's points in the reference image, in order; the last joins the first. */
    points: z.array(PointSchema).refine(points => points.length >= 3, {
      message: 'an exclusion zone needs at least three points',
      params: { rule: 'manifest/exclusion-zone' satisfies FormatRule },
    }),
  })
  .strict();

// `provenance` is a discriminated union with no default. `proposed_by` is
// required on `proposed`/`corrected` and forbidden on `human`, enforced by the
// schema rather than by a downstream runtime check: a default of `human` would
// launder model output as human authorship, which is the exact feedback loop
// provenance exists to make measurable.
const carLabelBase = {
  id: z.string().min(1),
  /**
   * A plain string here, deliberately unvalidated against the vocabulary.
   * Being in the vocabulary is a corpus rule, not a format rule; a format that
   * refused to open files because someone pruned the vocabulary would punish
   * vocabulary edits.
   */
  class: z.string(),
  p0: PointSchema,
  p1: PointSchema,
};

const CarLabelSchema = z.discriminatedUnion('provenance', [
  z
    .object({
      ...carLabelBase,
      provenance: z.literal('human'),
      // Present-and-set fails; absent passes.
      proposed_by: z.never().optional(),
    })
    .strict(),
  z
    .object({
      ...carLabelBase,
      provenance: z.literal('proposed'),
      proposed_by: z.string().min(1),
    })
    .strict(),
  z
    .object({
      ...carLabelBase,
      provenance: z.literal('corrected'),
      proposed_by: z.string().min(1),
    })
    .strict(),
]);

/**
 * Ids are unique **within** a collection. Sensor ids and label ids are separate
 * namespaces and are never compared — an id shared between the two is fine.
 */
function uniqueIds<T extends { id: string }>(kind: string) {
  return {
    check: (items: readonly T[]) => new Set(items.map(i => i.id)).size === items.length,
    options: {
      message: `duplicate ${kind} id: ids must be unique within their collection`,
      params: { rule: 'manifest/duplicate-id' satisfies FormatRule },
    },
  };
}

const sensorIds = uniqueIds<z.infer<typeof SensorSchema>>('sensor');
const labelIds = uniqueIds<z.infer<typeof CarLabelSchema>>('label');

/**
 * Whether a `filename` stays inside the archive: no segment is empty, `.` or `..`,
 * which also refuses a leading `/`. Two dots elsewhere, as in `frame..jpg`, climb
 * nowhere.
 */
export function staysInArchive(filename: string): boolean {
  return !filename.split('/').some(segment => segment === '' || segment === '.' || segment === '..');
}

/**
 * Whether `name` is one the manifest's `reference` may hold: a file at the
 * archive's root, so one segment that is not empty, `.` or `..`, and not a
 * name ending in `.json`, which is a label file's.
 */
export function isReferenceName(name: string): boolean {
  return staysInArchive(name) && !name.includes('/') && !name.endsWith('.json');
}

// An image's label file, `<image filename>.json` beside the image.
const LabelFileSchema = z
  .object({
    /**
     * A human asserts that no car in this image is unlabeled. Defaults to
     * `false` unconditionally — that is a claim no default and no conversion can
     * make on a human's behalf. An image marked complete with zero labels is
     * legitimate: it is an all-background sample.
     */
    labeled_complete: z.boolean().default(false),
    labels: z.array(CarLabelSchema).refine(labelIds.check, labelIds.options).default([]),
    /**
     * Checked points: where a person asserted, after a model disagreed, that
     * the labels are right. Undefined when the file has none.
     */
    checked: z.array(CheckedPointSchema).optional(),
  })
  .strict();

// A block: its sensors are the two whose ids are `<name>.A` and `<name>.B`.
const BlockSchema = z
  .object({
    name: z.string().min(1),
  })
  .strict();

/** Whether every block's two sensors are in `sensors`, and no two blocks share a name. */
function blocksHold({ sensors, blocks = [] }: { sensors: readonly Sensor[]; blocks?: readonly Block[] }): boolean {
  const ids = new Set(sensors.map(sensor => sensor.id));
  const names = blocks.map(block => block.name);
  return new Set(names).size === names.length && names.every(name => ids.has(`${name}.A`) && ids.has(`${name}.B`));
}

// The sensors file, `sensors.json` at the archive's root.
const SensorsFileSchema = z
  .object({
    /** Per **layout**, not per image: placing one answers for every frame. */
    sensors: z.array(SensorSchema).refine(sensorIds.check, sensorIds.options),
    /** Undefined when the file has none, which FORMAT.md reads as []. */
    blocks: z.array(BlockSchema).optional(),
  })
  .strict()
  .refine(blocksHold, {
    message: "a block's sensor <name>.A or <name>.B is not in the sensors file, or two blocks share a name",
    params: { rule: 'manifest/block' satisfies FormatRule },
  });

const LayoutSchema = z
  .object({
    name: z.string().optional(),
    description: z.string().optional(),
    contact: z.string().optional(),
    /**
     * Required, with **no default**. v3 defaulted this to `'N'`, which is not
     * safe here: `DPT = s · gauge_mm(scale)`, so a silently-assumed scale
     * reports a DPT wrong by the ratio between the two scales — up to 8.8×
     * between Z and G. FORMAT.md § Strictness allows only the defaults it
     * marks *reads as*, and this is not one of them.
     */
    scale: ScaleSchema,
    calibration: CalibrationSchema,
    /** Undefined when the archive has none, which FORMAT.md reads as []. */
    tracks: z.array(TrackSchema).optional(),
    /** Undefined when the archive has none, which FORMAT.md reads as []. */
    exclusion_zones: z.array(ExclusionZoneSchema).optional(),
  })
  .strict();

const CameraSchema = z
  .object({
    /** Retained because L0 detections are reported in this frame. */
    resolution: z
      .object({
        width: finite().int(),
        height: finite().int(),
      })
      .strict(),
    model: z.string().optional(),
  })
  .strict();

export const ManifestDataSchema = z
  .object({
    version: z.literal(MANIFEST_VERSION),
    /**
     * Names one reference image, calibration, set of tracks, scale and
     * resolution. Required: a manifest without one is refused as
     * `manifest/schema`.
     *
     * It is identity, not an address: the path a folder sits at, and its name,
     * may both change without making it a different archive.
     */
    id: z.string().min(1),
    layout: LayoutSchema,
    camera: CameraSchema,
    /** The reference image's filename, at the archive's root. */
    reference: z.string().refine(isReferenceName, {
      message: 'reference is not one filename at the archive\'s root, or ends in .json',
      params: { rule: 'manifest/filename' satisfies FormatRule },
    }),
  })
  .strict();

/**
 * Validate a manifest, rewording the one parse failure a user can act on.
 *
 * `.strict()` refuses an unknown key rather than stripping it, which is what
 * stops a newer build's file round-tripping through an older one shorter than
 * it arrived. That refusal is correct and stays — but zod states it as
 * `Unrecognized key(s) in object: 'camera_height_mm'`, which is legible to
 * someone holding the schema and useless to a model railroader looking at a
 * file that will not open.
 *
 * It is worth rewording because the additive fields decided on
 * [rails49/occupancy#139](https://github.com/rails49/occupancy/issues/139) add **no version** — so
 * this, and not a version mismatch, is how a stale reader meets a newer
 * archive, and a newer version of this package is what lets it load. Every
 * future additive field inherits the wording.
 *
 * It names no program, because this package does not know who called it. A
 * caller with something more specific to say words its own message from the
 * rule id (rails49/r49#17).
 *
 * The hedge is not padding: an unknown key is equally a typo in a hand-built
 * manifest, and nothing can tell the two apart.
 *
 * @throws An {@link R49Error} naming `manifest/unknown-key`, with the reworded
 *         message, for an unknown key; otherwise one naming the rule the first
 *         issue broke, with zod's message.
 */
export function parseManifest(data: unknown): ManifestData {
  return parseAs(ManifestDataSchema, data, 'manifest.json');
}

/**
 * Validate an image's label file, as {@link parseManifest} does a manifest.
 *
 * @param name The label file's path, for the message.
 * @throws As {@link parseManifest}, but never for `manifest/version`.
 */
export function parseLabelFile(data: unknown, name: string): LabelFile {
  return parseAs(LabelFileSchema, data, name);
}

/**
 * Validate `sensors.json`, as {@link parseManifest} does a manifest.
 *
 * @throws As {@link parseManifest}, but never for `manifest/version`.
 */
export function parseSensorsFile(data: unknown): SensorsFile {
  return parseAs(SensorsFileSchema, data, 'sensors.json');
}

function parseAs<T extends z.ZodTypeAny>(schema: T, data: unknown, name: string): z.infer<T> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;

  const unknown = unknownKeyPaths(result.error);
  if (unknown.length === 0) {
    throw new R49Error(ruleOf(result.error), result.error.message, { cause: result.error });
  }
  const names = unknown.map(k => `\`${k}\``).join(', ');
  throw new R49Error(
    'manifest/unknown-key',
    `This archive uses ${unknown.length === 1 ? 'a field' : 'fields'} this version of ` +
      `@rails49/r49 does not know (${names}). It may have been written for a newer version ` +
      `of the .r49 format, which a newer version of @rails49/r49 can read. If ${name} ` +
      `was edited by hand, check the key ${unknown.length === 1 ? 'name' : 'names'}.`,
  );
}

/** Dotted paths of every key `.strict()` rejected, or `[]` for any other failure. */
function unknownKeyPaths(err: z.ZodError): string[] {
  return err.issues.flatMap(issue =>
    issue.code === 'unrecognized_keys'
      ? issue.keys.map(key => [...issue.path, key].join('.'))
      : [],
  );
}

/**
 * The rule a schema failure broke, read off its first issue.
 *
 * Provenance is recognised by path rather than by issue code: zod reports a
 * missing or unknown discriminator, a forbidden `proposed_by` and a missing one
 * as three different codes, and all three are the one rule. The duplicate-id
 * refinement names its rule in its params, since a custom issue carries nothing
 * else to tell it from any future refinement, and so does the filename one.
 */
function ruleOf(err: z.ZodError): FormatRule {
  const issue = err.issues[0];
  if (issue.code === 'custom' && issue.params?.rule !== undefined) {
    return issue.params.rule as FormatRule;
  }
  const field = issue.path[issue.path.length - 1];
  if (issue.path.includes('labels') && (field === 'provenance' || field === 'proposed_by')) {
    return 'manifest/provenance';
  }
  return 'manifest/schema';
}

/**
 * Rejects a manifest of any other version with a message that names the
 * version, before the schema gets a chance to report it as one issue among many.
 *
 * @throws An {@link R49Error} naming `manifest/version` if `data` is not an
 *         object, or its `version` is not 5.
 */
export function assertManifestVersion(data: unknown): void {
  const version = (data as { version?: unknown } | null)?.version;
  if (version === MANIFEST_VERSION) return;

  throw new R49Error(
    'manifest/version',
    `Unsupported manifest version ${JSON.stringify(version)}: this build reads version ` +
      `${MANIFEST_VERSION} only, and converts no older version.`
  );
}

export type Point = z.infer<typeof PointSchema>;
export type CheckedPoint = z.infer<typeof CheckedPointSchema>;
export type WorldPoint = z.infer<typeof WorldPointSchema>;
export type ReferencePoint = z.infer<typeof ReferencePointSchema>;
export type Calibration = z.infer<typeof CalibrationSchema>;
export type Sensor = z.infer<typeof SensorSchema>;
export type Block = z.infer<typeof BlockSchema>;
export type TrackNode = z.infer<typeof TrackNodeSchema>;
export type Click = z.infer<typeof ClickSchema>;
export type Track = z.infer<typeof TrackSchema>;
export type ExclusionZone = z.infer<typeof ExclusionZoneSchema>;
export type CarLabel = z.infer<typeof CarLabelSchema>;
export type Provenance = CarLabel['provenance'];
export type LabelFile = z.infer<typeof LabelFileSchema>;
/** One image of an archive: its path from the archive's root, and its label file's content. */
export type Image = LabelFile & { readonly filename: string };
export type SensorsFile = z.infer<typeof SensorsFileSchema>;
export type Layout = z.infer<typeof LayoutSchema>;
export type Camera = z.infer<typeof CameraSchema>;
export type ManifestData = z.infer<typeof ManifestDataSchema>;
