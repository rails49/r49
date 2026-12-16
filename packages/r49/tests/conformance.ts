import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import type {
  ArchiveFiles,
  Block,
  BlockLengthReason,
  ExclusionZone,
  Image,
  ImageMismatch,
  Point,
  Sensor,
  Track,
} from '../src/index.ts';
import {
  R49Archive,
  R49Error,
  blockLength,
  folderFiles,
  getDPT,
  getDPTResidual,
  headingAt,
  inExclusionZone,
  memoryFiles,
  nearestOnTrack,
  pointAt,
  segment,
  wrapAngle,
} from './r49.ts';

/**
 * The TypeScript conformance runner: reads a case from `conformance/cases/`,
 * puts its input through this package, and says where the outcome and the
 * case's `expected.json` disagree. `conformance/README.md` defines a case; this
 * is one implementation of running one.
 */

/** A case's `expected.json`. */
export type Expected = ArchiveExpected | TrackExpected | ZoneExpected;

/** The `expected.json` of a case whose input is an archive or a manifest. */
export type ArchiveExpected = { description?: string } & (
  | {
      result: 'accept';
      dpt?: number | null;
      residual?: number | null;
      tolerance?: number;
      image_mismatches?: ImageMismatch[];
      images?: ReadImage[];
      sensors?: Sensor[];
      blocks?: Block[];
      block_lengths?: Record<string, BlockLength>;
      exclusion_zones?: ExclusionZone[];
    }
  | { result: 'reject'; rule: string }
);

/** A block's length in whole mm, or the reason there is none. */
export type BlockLength = number | BlockLengthReason;

/** One image as read: its path and its label file's content, `checked` empty when absent. */
export type ReadImage = Required<Image>;

/** The `expected.json` of a case whose input is `track.json`. */
export interface TrackExpected {
  description?: string;
  points: { track: number; segment: number; t: number; x: number; y: number; heading: number }[];
  nearest: { at: Point; track: number; x: number; y: number; heading: number; distance: number }[];
  tolerance: number;
}

/** The `expected.json` of a case whose input is `zones.json`. */
export interface ZoneExpected {
  description?: string;
  points: { at: Point; in: boolean }[];
}

/** What this package made of a case's input. */
export type Outcome =
  | {
      result: 'accept';
      dpt: number | null;
      residual: number | null;
      imageMismatches: ImageMismatch[];
      exclusionZones: ExclusionZone[];
      /**
       * What was read, and each block's length by name; null for a bare
       * manifest, which holds no images, sensors or blocks.
       */
      read: { images: ReadImage[]; sensors: Sensor[]; blocks: Block[]; blockLengths: Record<string, BlockLength> } | null;
    }
  | { result: 'reject'; rule: string };

/** One case, read from its directory. */
export type Case =
  | { name: string; input: { kind: 'archive'; path: string }; expected: ArchiveExpected }
  | { name: string; input: { kind: 'manifest'; bytes: Uint8Array }; expected: ArchiveExpected }
  | { name: string; input: { kind: 'track'; tracks: Track[] }; expected: TrackExpected }
  | { name: string; input: { kind: 'zones'; zones: ExclusionZone[] }; expected: ZoneExpected };

type InputKind = Case['input']['kind'];

/** Every case under `root`, in name order. */
export function readCases(root: string): Case[] {
  return readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()
    .map(name => readCase(root, name));
}

/** @throws If the directory does not hold exactly one input and an `expected.json`. */
export function readCase(root: string, name: string): Case {
  const dir = join(root, name);
  const inputs = (['archive', 'manifest', 'track', 'zones'] as const).filter(kind => existsSync(join(dir, INPUT_FILE[kind])));
  if (inputs.length !== 1) {
    throw new Error(`case ${name}: holds ${inputs.length} of archive.r49, manifest.json, track.json and zones.json, not exactly one`);
  }
  const kind = inputs[0];
  const path = join(dir, INPUT_FILE[kind]);
  const expected = JSON.parse(readFileSync(join(dir, 'expected.json'), 'utf8'));
  if (kind === 'archive') return { name, input: { kind, path }, expected: expected as ArchiveExpected };
  const bytes = new Uint8Array(readFileSync(path));
  if (kind === 'track') {
    const { tracks } = JSON.parse(new TextDecoder().decode(bytes)) as { tracks: Track[] };
    return { name, input: { kind, tracks }, expected: expected as TrackExpected };
  }
  if (kind === 'zones') {
    const zones = (JSON.parse(new TextDecoder().decode(bytes)) as { exclusion_zones: ExclusionZone[] }).exclusion_zones;
    return { name, input: { kind, zones }, expected: expected as ZoneExpected };
  }
  return { name, input: { kind, bytes }, expected: expected as ArchiveExpected };
}

const INPUT_FILE: Record<InputKind, string> = {
  archive: 'archive.r49',
  manifest: 'manifest.json',
  track: 'track.json',
  zones: 'zones.json',
};

/**
 * Run an archive or manifest case's input through the package. An archive is
 * read from its folder on disk.
 */
export async function judge(input: { kind: 'archive'; path: string } | { kind: 'manifest'; bytes: Uint8Array }): Promise<Outcome> {
  if (input.kind === 'archive') return await judgeArchive(folderFiles(input.path));
  const outcome = await judgeArchive(wrapManifest(input.bytes));
  return outcome.result === 'accept' ? { ...outcome, read: null } : outcome;
}

/**
 * Load an archive from its files and report the outcome. A refusal is an
 * R49Error; anything else thrown is a bug in the package, not a verdict, and
 * propagates.
 */
export async function judgeArchive(files: ArchiveFiles): Promise<Outcome> {
  let archive: InstanceType<typeof R49Archive>;
  try {
    archive = await R49Archive.load(files);
  } catch (err) {
    if (err instanceof R49Error) return { result: 'reject', rule: err.rule };
    throw err;
  }
  const manifest = archive.getManifest();
  const sensors = archive.getSensors();
  const at = (id: string) => sensors.find(sensor => sensor.id === id)!;
  return {
    result: 'accept',
    dpt: getDPT(manifest),
    residual: getDPTResidual(manifest),
    imageMismatches: archive.imageMismatches(),
    exclusionZones: manifest.layout.exclusion_zones ?? [],
    read: {
      images: archive.getImages().map(image => ({ ...image, checked: image.checked ?? [] })),
      sensors,
      blocks: archive.getBlocks(),
      blockLengths: Object.fromEntries(
        archive.getBlocks().map(({ name }) => [name, blockLength(manifest, at(`${name}.A`), at(`${name}.B`))]),
      ),
    },
  };
}

/**
 * This package parses manifests only inside an archive, so a bare manifest is
 * held in memory as `manifest.json` beside a placeholder for the reference
 * image it names — which keeps `images/missing`, a rule a bare manifest is
 * exempt from, out of the verdict. The name is read leniently: if the bytes
 * are not JSON there is no placeholder, and the package refuses the manifest
 * before it looks at images.
 */
function wrapManifest(bytes: Uint8Array): ArchiveFiles {
  const files = new Map([['manifest.json', bytes]]);
  const reference = namedReference(bytes);
  if (reference !== null && reference !== 'manifest.json') {
    files.set(reference, new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
  }
  return memoryFiles(files);
}

function namedReference(bytes: Uint8Array): string | null {
  try {
    const reference = JSON.parse(new TextDecoder().decode(bytes))?.reference;
    return typeof reference === 'string' && reference !== '' ? reference : null;
  } catch {
    return null;
  }
}

/**
 * Where `outcome` disagrees with `expected`, one line each; empty when it
 * agrees. A `dpt` or `residual` absent from `expected` is not checked; `null`
 * must be `null`; a number must be within `tolerance` of the outcome. The image
 * mismatches must be `image_mismatches`, in any order; absent, there are none.
 * The exclusion zones must be `exclusion_zones`; absent, there are none.
 * For an archive, what was read must be `images` and `sensors`, which an
 * accepted archive's `expected.json` must hold, and `blocks`, none when
 * absent; each block in `block_lengths` must have that length or reason.
 */
export function disagreements(expected: ArchiveExpected, outcome: Outcome): string[] {
  if (expected.result !== outcome.result) {
    const got = outcome.result === 'reject' ? `reject (${outcome.rule})` : 'accept';
    return [`expected ${expected.result}, got ${got}`];
  }
  if (expected.result === 'reject' && outcome.result === 'reject') {
    return expected.rule === outcome.rule ? [] : [`expected rule ${expected.rule}, got ${outcome.rule}`];
  }
  if (expected.result !== 'accept' || outcome.result !== 'accept') return [];

  const found: string[] = [];
  for (const key of ['dpt', 'residual'] as const) {
    const want = expected[key];
    const got = outcome[key];
    if (want === undefined) continue;
    if (want === null || got === null) {
      if (want !== got) found.push(`expected ${key} ${want}, got ${got}`);
      continue;
    }
    if (expected.tolerance === undefined) {
      found.push(`${key} is a number, so expected.json needs a tolerance`);
    } else if (!(Math.abs(got - want) <= expected.tolerance)) {
      found.push(`expected ${key} ${want} ± ${expected.tolerance}, got ${got}`);
    }
  }
  const want = sortedMismatches(expected.image_mismatches ?? []);
  const got = sortedMismatches(outcome.imageMismatches);
  if (want !== got) found.push(`expected image mismatches ${want}, got ${got}`);
  const [wantZones, gotZones] = [canonical(expected.exclusion_zones ?? []), canonical(outcome.exclusionZones)];
  if (wantZones !== gotZones) found.push(`expected exclusion zones ${wantZones}, got ${gotZones}`);
  if (outcome.read !== null) {
    for (const key of ['images', 'sensors'] as const) {
      if (expected[key] === undefined) {
        found.push(`an accepted archive's expected.json needs ${key}`);
        continue;
      }
      const [wantRead, gotRead] = [canonical(expected[key]), canonical(outcome.read[key])];
      if (wantRead !== gotRead) found.push(`expected ${key} ${wantRead}, got ${gotRead}`);
    }
    const [wantBlocks, gotBlocks] = [canonical(expected.blocks ?? []), canonical(outcome.read.blocks)];
    if (wantBlocks !== gotBlocks) found.push(`expected blocks ${wantBlocks}, got ${gotBlocks}`);
    for (const [name, want] of Object.entries(expected.block_lengths ?? {})) {
      const got = outcome.read.blockLengths[name];
      if (got !== want) found.push(`expected block ${name} ${want}, got ${got}`);
    }
  }
  return found;
}

/** JSON with each object's keys sorted, equal for equal values. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

function sortedMismatches(mismatches: readonly ImageMismatch[]): string {
  return JSON.stringify(mismatches.map(m => `${m.rule} ${m.filename}`).sort());
}

/**
 * Where this package's curve through `tracks` disagrees with a track case's
 * `expected`, one line each; empty when it agrees. Each coordinate and
 * distance must be within `tolerance`; each heading must be in (−π, π] and
 * within `tolerance` of the expected direction, modulo 2π.
 */
export function trackDisagreements(expected: TrackExpected, tracks: readonly Track[]): string[] {
  const found: string[] = [];
  const near = (what: string, got: number, want: number) => {
    if (!(Math.abs(got - want) <= expected.tolerance)) found.push(`${what}: expected ${want} ± ${expected.tolerance}, got ${got}`);
  };
  const heading = (what: string, got: number, want: number) => {
    if (!(got > -Math.PI && got <= Math.PI)) found.push(`${what}: heading ${got} is outside (−π, π]`);
    else if (!(Math.abs(wrapAngle(got - want)) <= expected.tolerance)) {
      found.push(`${what}: expected heading ${want} ± ${expected.tolerance}, got ${got}`);
    }
  };
  for (const p of expected.points) {
    const what = `track ${p.track} segment ${p.segment} t ${p.t}`;
    const nodes = tracks[p.track].nodes;
    const s = segment(nodes[p.segment], nodes[p.segment + 1]);
    const at = pointAt(s, p.t);
    near(`${what} x`, at.x, p.x);
    near(`${what} y`, at.y, p.y);
    heading(what, headingAt(s, p.t), p.heading);
  }
  for (const n of expected.nearest) {
    const what = `nearest (${n.at.x}, ${n.at.y})`;
    const got = nearestOnTrack(tracks, n.at);
    if (got === null) {
      found.push(`${what}: expected a point, got null`);
      continue;
    }
    if (got.track !== n.track) found.push(`${what}: expected track ${n.track}, got ${got.track}`);
    near(`${what} x`, got.point.x, n.x);
    near(`${what} y`, got.point.y, n.y);
    near(`${what} distance`, got.distance, n.distance);
    heading(what, got.heading, n.heading);
  }
  return found;
}

/**
 * Where this package's answer for the points of a zone case disagrees with
 * `expected`, one line each; empty when it agrees.
 */
export function zoneDisagreements(expected: ZoneExpected, zones: readonly ExclusionZone[]): string[] {
  return expected.points.flatMap(({ at, in: want }) => {
    const got = inExclusionZone(zones, at);
    return got === want ? [] : [`(${at.x}, ${at.y}): expected in ${want}, got ${got}`];
  });
}
