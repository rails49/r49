import { describe, it } from 'node:test';
import { expect } from '../../../scripts/test/expect.ts';
import { fileURLToPath } from 'node:url';
import { memoryFiles, type ArchiveFiles } from '@rails49/r49';
import { folderFiles } from '@rails49/r49/folder';
import { readerDisagreements, readOutcome, type ReadImage, type ReaderOutcome } from '../src/readers.ts';

// A conformance case, so the test does not depend on what the corpus holds.
const CASE = 'conformance/cases/format-v5/archive.r49';
const caseFiles = () => folderFiles(fileURLToPath(new URL(`../../../${CASE}`, import.meta.url)));

/** The case's files, with a stray image beside them. */
function withStray(files: ArchiveFiles): ArchiveFiles {
  const stray = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  return {
    ...files,
    list: async () => [...(await files.list()), 'stray.jpg'],
    read: async name => (name === 'stray.jpg' ? stray : await files.read(name)),
  };
}

const label = { id: 'a', class: 'stock', p0: { x: 1, y: 2 }, p1: { x: 3, y: 4 }, provenance: 'human' } as const;

const image = (over: Partial<ReadImage> = {}): ReadImage => ({
  filename: 'a.jpg',
  labeled_complete: false,
  labels: [label],
  checked: [],
  ...over,
});

const accept = (over: Partial<ReaderOutcome> = {}): ReaderOutcome => ({
  path: CASE,
  result: 'accept',
  rule: null,
  dpt: 18,
  residual: 0.5,
  imageMismatches: [],
  images: [image()],
  sensors: [],
  exclusionZones: [],
  ...over,
});

describe('what the TypeScript package makes of an archive', () => {
  it('accepts an archive with its DPT and residual', async () => {
    const outcome = await readOutcome({ path: CASE, files: caseFiles() });
    expect(outcome.result).toBe('accept');
    expect(outcome.rule).toBeNull();
    expect(outcome.dpt).toBeCloseTo(16.5885, 3);
    expect(outcome.residual).toBeCloseTo(5.3452, 3);
  });

  it('holds the images it read, each with its labels, and the sensors', async () => {
    const outcome = await readOutcome({ path: CASE, files: caseFiles() });
    expect(outcome.images.map(i => [i.filename, i.labeled_complete, i.labels.length, i.checked])).toEqual([
      ['frame.jpg', true, 2, []],
    ]);
    expect(outcome.images[0].labels[1]).toEqual({
      id: 'label-corrected-1',
      class: 'stock.loco.steam',
      p0: { x: 500, y: 615 },
      p1: { x: 760, y: 630 },
      provenance: 'corrected',
      proposed_by: 'fixture-model-v1',
    });
    expect(outcome.sensors).toEqual([{ id: 'sensor-fixture-1', x: 640, y: 500, name: 'siding 3' }]);
  });

  it('rejects with the format rule broken, and no fit', async () => {
    const files = memoryFiles(new Map([['manifest.json', new TextEncoder().encode('{')]]));
    const outcome = await readOutcome({ path: 'archives/alice/bad.r49', files });
    expect(outcome).toEqual({
      path: 'archives/alice/bad.r49',
      result: 'reject',
      rule: 'manifest/not-json',
      dpt: null,
      residual: null,
      imageMismatches: [],
      images: [],
      sensors: [],
      exclusionZones: [],
    });
  });

  it('holds the exclusion zones it read', async () => {
    const path = 'conformance/cases/accept-written-by-typescript-exclusion-zones/archive.r49';
    const files = folderFiles(fileURLToPath(new URL(`../../../${path}`, import.meta.url)));
    const outcome = await readOutcome({ path, files });
    expect(outcome.exclusionZones.map(zone => zone.points.length)).toEqual([4, 3]);
    expect(outcome.exclusionZones[1].points[1]).toEqual({ x: 2000, y: 450 });
  });

  it('accepts an archive with a stray image and reports it', async () => {
    const outcome = await readOutcome({ path: CASE, files: withStray(caseFiles()) });
    expect(outcome.result).toBe('accept');
    expect(outcome.imageMismatches).toEqual([{ rule: 'images/orphan', filename: 'stray.jpg' }]);
  });
});

describe('comparing the two readers', () => {
  it('finds nothing when they agree within the tolerance', () => {
    expect(readerDisagreements([accept()], [accept({ dpt: 18 + 1e-12 })])).toEqual([]);
  });

  it('names an archive one accepts and the other rejects', () => {
    const python = accept({ result: 'reject', rule: 'manifest/schema', dpt: null, residual: null });
    expect(readerDisagreements([accept()], [python])).toEqual([
      `${CASE}: TypeScript accepts, Python rejects (manifest/schema)`,
    ]);
  });

  it('names a different rule on reject', () => {
    const reject = (rule: string) =>
      accept({ result: 'reject', rule, dpt: null, residual: null });
    expect(readerDisagreements([reject('manifest/not-json')], [reject('archive/no-manifest')])).toEqual([
      `${CASE}: TypeScript rejects under manifest/not-json, Python under archive/no-manifest`,
    ]);
  });

  it('names a DPT or residual outside the tolerance, or null on one side only', () => {
    expect(readerDisagreements([accept()], [accept({ dpt: 18.001 })])).toEqual([
      `${CASE}: DPT is 18 in TypeScript, 18.001 in Python`,
    ]);
    expect(readerDisagreements([accept()], [accept({ residual: null })])).toEqual([
      `${CASE}: residual is 0.5 in TypeScript, null in Python`,
    ]);
  });

  it('names image mismatches that differ, in any order', () => {
    const missing = { rule: 'images/missing', filename: 'a.jpg' } as const;
    const orphan = { rule: 'images/orphan', filename: 'b.jpg' } as const;
    const typescript = accept({ imageMismatches: [missing, orphan] });
    const python = accept({ imageMismatches: [orphan, missing] });
    expect(readerDisagreements([typescript], [python])).toEqual([]);
    expect(readerDisagreements([accept({ imageMismatches: [orphan] })], [accept()])).toEqual([
      `${CASE}: image mismatches are ["images/orphan b.jpg"] in TypeScript, [] in Python`,
    ]);
  });

  it('names images read in a different order or under different paths', () => {
    const two = [image(), image({ filename: 'images/b.jpg' })];
    expect(readerDisagreements([accept({ images: two })], [accept({ images: [...two].reverse() })])).toEqual([
      `${CASE}: images are ["a.jpg","images/b.jpg"] in TypeScript, ["images/b.jpg","a.jpg"] in Python`,
    ]);
  });

  it('names an image whose labels, checked points or labeled complete differ, keys in any order', () => {
    const reordered = { provenance: 'human', p1: { y: 4, x: 3 }, p0: { x: 1, y: 2 }, class: 'stock', id: 'a' } as const;
    expect(readerDisagreements([accept()], [accept({ images: [image({ labels: [reordered] })] })])).toEqual([]);
    const checked = image({ checked: [{ x: 5, y: 6, reason: 'occluded' }] });
    expect(readerDisagreements([accept()], [accept({ images: [checked] })])).toEqual([
      `${CASE}: a.jpg reads as {"checked":[],"filename":"a.jpg","labeled_complete":false,"labels":[{"class":"stock","id":"a","p0":{"x":1,"y":2},"p1":{"x":3,"y":4},"provenance":"human"}]} in TypeScript, ` +
        `{"checked":[{"reason":"occluded","x":5,"y":6}],"filename":"a.jpg","labeled_complete":false,"labels":[{"class":"stock","id":"a","p0":{"x":1,"y":2},"p1":{"x":3,"y":4},"provenance":"human"}]} in Python`,
    ]);
    expect(readerDisagreements([accept()], [accept({ images: [image({ labeled_complete: true })] })])).toHaveLength(1);
  });

  it('names sensors that differ', () => {
    const sensor = { id: 's1', x: 1, y: 2 };
    expect(readerDisagreements([accept({ sensors: [sensor] })], [accept()])).toEqual([
      `${CASE}: sensors are [{"id":"s1","x":1,"y":2}] in TypeScript, [] in Python`,
    ]);
  });

  it('names exclusion zones that differ', () => {
    const zone = { points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }] };
    expect(readerDisagreements([accept({ exclusionZones: [zone] })], [accept()])).toEqual([
      `${CASE}: exclusion zones are [{"points":[{"x":0,"y":0},{"x":10,"y":0},{"x":0,"y":10}]}] in TypeScript, [] in Python`,
    ]);
  });

  it('names an archive only one reader reported', () => {
    expect(readerDisagreements([accept()], [])).toEqual([
      `${CASE}: read by TypeScript, missing from Python's report`,
    ]);
    expect(readerDisagreements([], [accept()])).toEqual([
      `${CASE}: in Python's report, not read by TypeScript`,
    ]);
  });
});
