import { describe, it } from 'node:test';
import { expect } from '../../../scripts/test/expect.ts';
import { fileURLToPath } from 'node:url';
import { statSync } from 'node:fs';
import { FORMAT_RULES, R49Archive, getDPT, getDPTResidual, memoryFiles } from './r49.ts';
import type { ManifestData } from '../src/index.ts';
import type { ArchiveExpected, TrackExpected, ZoneExpected } from './conformance.ts';
import { disagreements, judge, judgeArchive, readCases, trackDisagreements, zoneDisagreements } from './conformance.ts';

/**
 * Every case in `conformance/cases/`, run through this package. Cases assert
 * an outcome — accept or reject, the rule id, DPT, residual, image mismatches,
 * the exclusion zones read, and for an archive the images, sensors and
 * blocks read and the blocks' lengths — and never a message: the id is the
 * contract, the wording is not.
 * An archive case is read from its folder on disk through `folderFiles`.
 */

const CASES = fileURLToPath(new URL('../../../conformance/cases/', import.meta.url));
const cases = readCases(CASES);

describe('conformance cases', () => {
  for (const c of cases) {
    const { input } = c;
    it(c.name, async () => {
      if (input.kind === 'track') {
        expect(trackDisagreements(c.expected as TrackExpected, input.tracks)).toEqual([]);
      } else if (input.kind === 'zones') {
        expect(zoneDisagreements(c.expected as ZoneExpected, input.zones)).toEqual([]);
      } else {
        expect(disagreements(c.expected as ArchiveExpected, await judge(input))).toEqual([]);
      }
    });
  }

  it('hold an archive.r49 that is a file, not a folder, and refuse it', () => {
    const files = cases.filter(c => c.input.kind === 'archive' && statSync(c.input.path).isFile());
    expect(files.length > 0).toBe(true);
    expect(files.map(c => c.expected).filter(e => !('rule' in e) || e.rule !== 'archive/no-manifest')).toEqual([]);
  });

  const verdicts = cases.flatMap(c =>
    c.input.kind === 'track' || c.input.kind === 'zones' ? [] : [c.expected as ArchiveExpected],
  );
  const rejected = new Set(verdicts.flatMap(e => (e.result === 'reject' ? [e.rule] : [])));
  const reported = new Set<string>(
    verdicts.flatMap(e => (e.result === 'accept' ? (e.image_mismatches ?? []) : [])).map(m => m.rule),
  );
  const imageRules: string[] = FORMAT_RULES.filter(rule => rule.startsWith('images/'));

  it('reject every format rule id at least once, except the two image rules', () => {
    expect(FORMAT_RULES.filter(rule => !imageRules.includes(rule) && !rejected.has(rule))).toEqual([]);
  });

  it('report each image rule at least once, and never reject on one', () => {
    expect(imageRules.filter(rule => !reported.has(rule))).toEqual([]);
    expect([...rejected].filter(rule => imageRules.includes(rule))).toEqual([]);
  });

  it('name only format rule ids', () => {
    const known = new Set<string>(FORMAT_RULES);
    expect([...rejected, ...reported].filter(rule => !known.has(rule))).toEqual([]);
  });
});

/**
 * The writer's side of the contract: whatever `save()` writes is an archive
 * every reader accepts, with the DPT, residual, images, sensors, blocks and
 * exclusion zones it was written with.
 */
describe('archives the writer produces pass as cases', () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const cal = (px: [number, number], world: [number, number, number]) => ({
    px: { x: px[0], y: px[1] },
    world: { x: world[0], y: world[1], z: world[2] },
  });

  const written: Array<[string, (archive: InstanceType<typeof R49Archive>) => Promise<void>]> = [
    ['an archive of only a reference image', async archive => {
      archive.setManifest({
        version: 5,
        id: 'aBcDeFgHiJk',
        layout: { scale: 'HO' },
        camera: { resolution: { width: 1920, height: 1080 } },
        reference: 'a.jpg',
      } as ManifestData);
      await archive.addImage('a.jpg', jpeg);
    }],
    ['a labeled, calibrated archive with a camera height and sensors', async archive => {
      archive.setManifest({
        version: 5,
        id: 'aBcDeFgHiJk',
        layout: {
          name: 'Yard',
          scale: 'N',
          calibration: {
            points: [cal([0, 0], [0, 0, 0]), cal([600, 0], [500, 0, 0]), cal([0, 400], [0, 0, 85]), cal([640, 400], [500, 0, 85])],
            camera_height_mm: 1150,
            reference_height_mm: 85,
          },
        },
        camera: { resolution: { width: 1920, height: 1080 }, model: 'Pi HQ' },
        reference: 'a.jpg',
      } as ManifestData);
      archive.setSensors([{ id: 's1', x: 5, y: 6, name: 'siding 3' }]);
      await archive.addImage('a.jpg', jpeg);
      await archive.addImage('images/shots/b.jpg', jpeg);
      const [a, b] = archive.getImages();
      a.labels.push(
        { id: 'a', class: 'stock', p0: { x: 1, y: 2 }, p1: { x: 3, y: 4 }, provenance: 'human' },
        { id: 'b', class: 'stock.loco', p0: { x: 1, y: 2 }, p1: { x: 3, y: 4 }, provenance: 'corrected', proposed_by: 'v1' },
      );
      b.labeled_complete = true;
    }],
    ['an archive with exclusion zones', async archive => {
      archive.setManifest({
        version: 5,
        id: 'aBcDeFgHiJk',
        layout: {
          scale: 'HO',
          exclusion_zones: [
            { points: [{ x: 10, y: 20 }, { x: 300.5, y: 20 }, { x: 150, y: 260 }] },
            { points: [{ x: 1800, y: 900 }, { x: 2000, y: 900 }, { x: 2000, y: 1100 }, { x: 1800, y: 1100 }] },
          ],
        },
        camera: { resolution: { width: 1920, height: 1080 } },
        reference: 'a.jpg',
      } as ManifestData);
      await archive.addImage('a.jpg', jpeg);
    }],
    ['a calibrated archive with a track and a block on it', async archive => {
      archive.setManifest({
        version: 5,
        id: 'aBcDeFgHiJk',
        layout: {
          scale: 'HO',
          calibration: { points: [cal([100, 1000], [0, 0, 0]), cal([1100, 1000], [500, 0, 0])] },
          tracks: [{ nodes: [{ x: 200, y: 500, heading: 0 }, { x: 1800, y: 500, heading: 0 }] }],
        },
        camera: { resolution: { width: 1920, height: 1080 } },
        reference: 'a.jpg',
      } as ManifestData);
      archive.setSensors(
        [{ id: 'West.A', x: 400, y: 505 }, { id: 'West.B', x: 1601.2, y: 492, name: 'west end' }, { id: 's1', x: 5, y: 6 }],
        [{ name: 'West' }],
      );
      await archive.addImage('a.jpg', jpeg);
    }],
  ];

  for (const [what, build] of written) {
    it(what, async () => {
      const files = new Map<string, Uint8Array>();
      const archive = new R49Archive(memoryFiles(files));
      await build(archive);
      await archive.save();
      const manifest = archive.getManifest();
      const images = archive.getImages().map(image => ({ ...image, checked: image.checked ?? [] }));
      const expected = {
        result: 'accept',
        dpt: getDPT(manifest),
        residual: getDPTResidual(manifest),
        tolerance: 0,
        images,
        sensors: archive.getSensors(),
        blocks: archive.getBlocks(),
        exclusion_zones: manifest.layout.exclusion_zones,
      } as const;
      expect(disagreements(expected, await judgeArchive(memoryFiles(files)))).toEqual([]);
    });
  }
});
