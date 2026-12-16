import { describe, it } from 'node:test';
import { expect } from '../../../scripts/test/expect.ts';
import {
  CHECKED_REASONS,
  R49Archive,
  R49Error,
  getDPT,
  getDPTResidual,
  memoryFiles,
} from '../src/index.ts';
import type { Image, ManifestData, Sensor } from '../src/index.ts';

// One seam: the archive. Every test here drives the package's public interface
// — build or load an archive, mutate the manifest, save, load the files again,
// assert on what comes back. Nothing reaches for a zod schema object, asserts
// on a parse error's internal shape, or imports a sibling module to check an
// intermediate: the schemas are deliberately withheld from index.ts so that
// validation stays replaceable, and a test that pinned them down would undo
// that.
//
// What any reader must decide the same way — accept or refuse, with which rule
// id, and the DPT and residual — is in conformance/cases/ and runs in
// conformance.test.ts. What stays here is this package's own: writing and
// keeping an archive id, and what a loaded archive holds.

/** A minimal valid v5 manifest, spread-and-overridden per test. */
function manifest(overrides: Record<string, unknown> = {}): ManifestData {
  return {
    version: 5,
    id: 'aBcDeFgHiJk',
    layout: { name: 'Test Layout', scale: 'HO', calibration: { points: [] } },
    camera: { resolution: { width: 1920, height: 1080 } },
    reference: 'a.jpg',
    ...overrides,
  } as ManifestData;
}

/** An image's labels, as a test gives them. */
type Labels = Omit<Image, 'filename'> | Record<string, unknown>;

/**
 * Round-trip through the real writer: set the manifest and the sensors, add
 * each image with its labels, save into a map, load it back.
 */
async function roundTrip(
  data: ManifestData,
  images: Record<string, Labels> = {},
  sensors: Sensor[] = [],
): Promise<R49Archive> {
  const files = new Map<string, Uint8Array>();
  const archive = new R49Archive(memoryFiles(files));
  archive.setManifest(data);
  archive.setSensors(sensors);
  for (const filename of Object.keys(images)) {
    await archive.addImage(filename, new Uint8Array([0xff, 0xd8]));
  }
  for (const image of archive.getImages()) Object.assign(image, images[image.filename]);
  await archive.save();
  return await R49Archive.load(memoryFiles(files));
}

/** Assert that setting this manifest is rejected, and return the error. */
function rejection(data: unknown): R49Error {
  const archive = new R49Archive(memoryFiles());
  try {
    archive.setManifest(data as ManifestData);
  } catch (err) {
    if (err instanceof R49Error) return err;
    throw err;
  }
  throw new Error('expected the manifest to be rejected, but it was accepted');
}

const car = (over: Record<string, unknown> = {}) => ({
  id: 'car-1',
  class: 'stock',
  p0: { x: 10, y: 20 },
  p1: { x: 110, y: 25 },
  provenance: 'human',
  ...over,
});

/** Calibration point at pixel (px) and world (world), z defaulting to 0. */
const cal = (px: [number, number], world: [number, number, number?]) => ({
  px: { x: px[0], y: px[1] },
  world: { x: world[0], y: world[1], z: world[2] ?? 0 },
});

describe('R49Archive', () => {
  describe('round trip', () => {
    it('preserves cars in all three provenance variants', async () => {
      const loaded = await roundTrip(manifest(), {
        'a.jpg': {
          labeled_complete: true,
          labels: [
            car({ id: 'a', provenance: 'human' }),
            car({ id: 'b', provenance: 'proposed', proposed_by: 'v1.0.0' }),
            car({ id: 'c', class: 'stock.loco.steam', provenance: 'corrected', proposed_by: 'v2' }),
          ],
        },
      });

      const labels = loaded.getImages()[0].labels;
      expect(labels).toHaveLength(3);
      expect(labels[0]).toEqual(car({ id: 'a', provenance: 'human' }));
      expect(labels[1]).toEqual(car({ id: 'b', provenance: 'proposed', proposed_by: 'v1.0.0' }));
      expect(labels[2]).toEqual(
        car({ id: 'c', class: 'stock.loco.steam', provenance: 'corrected', proposed_by: 'v2' })
      );
    });

    it('preserves sensors with and without names', async () => {
      const loaded = await roundTrip(manifest(), {}, [
        { id: 's1', x: 5, y: 6, name: 'yard ladder east' },
        { id: 's2', x: 7, y: 8 },
      ]);

      const sensors = loaded.getSensors();
      expect(sensors[0]).toEqual({ id: 's1', x: 5, y: 6, name: 'yard ladder east' });
      // A nameless sensor stays nameless — nothing invents a "Sensor 2".
      expect(sensors[1]).toEqual({ id: 's2', x: 7, y: 8 });
      expect('name' in sensors[1]).toBe(false);
    });

    it('preserves multi-point calibration and mixed labeled_complete', async () => {
      const loaded = await roundTrip(
        manifest({
          layout: {
            scale: 'HO',
            calibration: { points: [cal([0, 0], [0, 0]), cal([100, 0], [10, 0]), cal([50, 50], [5, 5, 12])] },
          },
        }),
        { 'a.jpg': { labeled_complete: true }, 'images/b.jpg': { labeled_complete: false } },
      );

      const m = loaded.getManifest();
      expect(m.layout.calibration.points).toHaveLength(3);
      expect(m.layout.calibration.points[2]).toEqual(cal([50, 50], [5, 5, 12]));
      expect(loaded.getImages().map(i => i.labeled_complete)).toEqual([true, false]);
    });

    it('carries DPT and its residual across a save and reopen unchanged', async () => {
      // A calibration as a user would author it: three coplanar points,
      // one of them slightly off, so both derived numbers are non-trivial.
      const points = [cal([0, 0], [0, 0]), cal([100, 0], [10, 0]), cal([210, 0], [20, 0])];
      const authored = manifest({
        layout: { scale: 'HO', calibration: { points } },
      });

      const loaded = await roundTrip(authored);

      expect(loaded.getManifest().layout.calibration.points).toEqual(points);
      expect(getDPT(loaded.getManifest())).toBe(getDPT(authored));
      expect(getDPTResidual(loaded.getManifest())).toBe(getDPTResidual(authored));
      expect(getDPTResidual(loaded.getManifest())).toBeGreaterThan(0);
    });

    it('preserves tracks, their clicks and straight marks, and writes none where there were none', async () => {
      const tracks = [
        {
          nodes: [
            { x: 0, y: 540, heading: -0.0416 },
            { x: 960.5, y: 500, heading: 0 },
            { x: 1920, y: 540, heading: 0.0416 },
          ],
          clicks: [{ x: 0, y: 540, straight: true }, { x: 1920, y: 540 }, { x: 960.5, y: 501 }],
        },
        { nodes: [{ x: -40, y: 900, heading: 0.0976 }, { x: 2000, y: 1100, heading: 0.0976 }] },
      ];
      const traced = await roundTrip(manifest({
        layout: { scale: 'HO', calibration: { points: [] }, tracks },
      }));
      expect(traced.getManifest().layout.tracks).toEqual(tracks);
      expect('clicks' in traced.getManifest().layout.tracks![1]).toBe(false);

      const untraced = await roundTrip(manifest());
      expect('tracks' in untraced.getManifest().layout).toBe(false);
    });

    it('preserves checked points, and writes none where there were none', async () => {
      const checked = [{ x: 200, y: 205 }, { x: 1500.5, y: 900.25 }];
      const loaded = await roundTrip(manifest(), {
        'a.jpg': { labeled_complete: true, labels: [car()], checked },
        'images/b.jpg': { labeled_complete: true },
      });
      const [a, b] = loaded.getImages();
      expect(a.checked).toEqual(checked);
      expect('checked' in b).toBe(false);
    });

    it('writes a checked point\'s reason and reads it back, and writes none where there was none', async () => {
      const checked = [{ x: 200, y: 205, reason: 'car end' }, { x: 400, y: 300 }];
      const loaded = await roundTrip(manifest(), { 'a.jpg': { checked } });
      const [a] = loaded.getImages();
      expect(a.checked).toEqual(checked);
      expect('reason' in a.checked![1]).toBe(false);
    });

    it('preserves layout metadata and camera resolution', async () => {
      const loaded = await roundTrip(manifest({
        layout: {
          name: 'Basement', description: 'HO switching layout', contact: 'a@b.c',
          scale: 'HO', calibration: { points: [] },
        },
        camera: { resolution: { width: 4032, height: 3024 }, model: 'iPhone 13' },
      }));

      const m = loaded.getManifest();
      expect(m.layout).toMatchObject({
        name: 'Basement', description: 'HO switching layout', contact: 'a@b.c', scale: 'HO',
      });
      expect(m.camera).toEqual({ resolution: { width: 4032, height: 3024 }, model: 'iPhone 13' });
    });
  });

  describe('the reasons a checked point may carry', () => {
    it('are the six in the data file, in order', () => {
      expect(CHECKED_REASONS).toEqual([
        'shadow or light',
        'hand or object',
        'car on the next track',
        'car end',
        'scenery',
        'other',
      ]);
    });
  });

  describe('defaults, as read back', () => {
    it('defaults an absent calibration to empty points', async () => {
      const loaded = await roundTrip(manifest({ layout: { scale: 'N' } }));
      expect(loaded.getManifest().layout.calibration).toEqual({ points: [] });
      expect(loaded.getSensors()).toEqual([]);
    });

    it('reads an image with no label file as no labels and not labeled complete', async () => {
      const loaded = await roundTrip(manifest(), { 'a.jpg': {} });
      expect(loaded.listEntries()).toEqual(['a.jpg', 'manifest.json']);
      expect(loaded.getImages()).toEqual([{ filename: 'a.jpg', labeled_complete: false, labels: [] }]);
    });

  });

  describe('image management', () => {
    it('adds an image with no labels and labeled_complete false, and removes it', async () => {
      const archive = new R49Archive(memoryFiles());
      archive.setManifest(manifest());

      const imgData = new Uint8Array([1, 2, 3]);
      await archive.addImage('images/test.jpg', imgData);

      expect(archive.getImages()).toEqual([{ filename: 'images/test.jpg', labeled_complete: false, labels: [] }]);
      expect(await archive.getImage('images/test.jpg')).toEqual(imgData);

      archive.removeImage('images/test.jpg');
      expect(archive.getImages()).toHaveLength(0);
      expect(await archive.getImage('images/test.jpg')).toBeNull();
    });

    it('lists the images in order of path, the reference image among them', async () => {
      const archive = new R49Archive(memoryFiles());
      archive.setManifest(manifest({ reference: 'ref.jpg' }));
      for (const name of ['images/b.jpg', 'ref.jpg', 'images/a/c.jpg']) await archive.addImage(name, new Uint8Array([1]));
      expect(archive.getImages().map(i => i.filename)).toEqual(['images/a/c.jpg', 'images/b.jpg', 'ref.jpg']);
    });

    it('refuses an image that is neither the reference image nor under images/, with no rule id', async () => {
      const archive = new R49Archive(memoryFiles());
      archive.setManifest(manifest());
      for (const filename of ['b.jpg', 'shots/b.jpg', 'images/b.jpg.json']) {
        const err = await archive.addImage(filename, new Uint8Array([1])).catch((e: unknown) => e);
        expect(err instanceof Error && !(err instanceof R49Error)).toBe(true);
      }
      expect(archive.getImages()).toEqual([]);
    });
  });

  describe('imageMismatches', () => {
    it('names a missing reference image, and every file that is no part of the archive', async () => {
      const bytes = new Uint8Array([1]);
      const archive = await R49Archive.load(memoryFiles(new Map([
        ['manifest.json', new TextEncoder().encode(JSON.stringify(manifest()))],
        ['b.jpg', bytes],
        ['images/c.jpg', bytes],
        ['images/c.jpg.json', new TextEncoder().encode('{}')],
        ['images/d.jpg.json', new TextEncoder().encode('{}')],
        ['shots/e.jpg', bytes],
      ])));

      expect(archive.imageMismatches()).toEqual([
        { rule: 'images/missing', filename: 'a.jpg' },
        { rule: 'images/orphan', filename: 'b.jpg' },
        { rule: 'images/orphan', filename: 'images/d.jpg.json' },
        { rule: 'images/orphan', filename: 'shots/e.jpg' },
      ]);
    });

    it('is empty for an archive built through the writer', async () => {
      const archive = new R49Archive(memoryFiles());
      archive.setManifest(manifest());
      await archive.addImage('a.jpg', new Uint8Array([1]));
      expect(archive.imageMismatches()).toEqual([]);
    });
  });

  describe('the writer', () => {
    it('refuses a non-finite number handed to setManifest', () => {
      const m = manifest({ layout: { scale: 'HO', calibration: { points: [cal([0, 0], [Infinity, 0])] } } });
      expect(rejection(m).rule).toBe('manifest/schema');
    });

    it('refuses to add an image at a filename the format refuses, and changes nothing', async () => {
      const archive = new R49Archive(memoryFiles());
      archive.setManifest(manifest());
      for (const filename of ['/a.jpg', '../a.jpg', 'images/../a.jpg', '', './a.jpg', 'images/./b.jpg', 'images//b.jpg', 'images/']) {
        await expect(archive.addImage(filename, new Uint8Array([1]))).rejects.toMatchObject({
          rule: 'manifest/filename',
        });
      }
      expect(archive.getImages()).toEqual([]);
      expect(archive.listEntries()).toEqual([]);
    });

    it('refuses a reference that is not one filename at the root', () => {
      for (const reference of ['images/a.jpg', 'a.jpg.json', '', '..']) {
        expect(rejection(manifest({ reference })).rule).toBe('manifest/filename');
      }
    });

    it('refuses sensors that share an id', () => {
      let rule: string | null = null;
      try {
        new R49Archive(memoryFiles()).setSensors([{ id: 's', x: 1, y: 2 }, { id: 's', x: 3, y: 4 }]);
      } catch (err) {
        if (err instanceof R49Error) rule = err.rule;
      }
      expect(rule).toBe('manifest/duplicate-id');
    });

    it('writes blocks beside their sensors and reads them back', async () => {
      const files = new Map<string, Uint8Array>();
      const archive = new R49Archive(memoryFiles(files));
      archive.setManifest(manifest());
      archive.setSensors([{ id: 'West.A', x: 1, y: 2 }, { id: 'West.B', x: 3, y: 4 }], [{ name: 'West' }]);
      await archive.save();
      expect((await R49Archive.load(memoryFiles(files))).getBlocks()).toEqual([{ name: 'West' }]);
    });

    it('keeps the blocks when only the sensors are set', () => {
      const archive = new R49Archive(memoryFiles());
      archive.setSensors([{ id: 'West.A', x: 1, y: 2 }, { id: 'West.B', x: 3, y: 4 }], [{ name: 'West' }]);
      archive.setSensors([{ id: 'West.A', x: 5, y: 6 }, { id: 'West.B', x: 3, y: 4 }]);
      expect(archive.getBlocks()).toEqual([{ name: 'West' }]);
    });

    it('refuses sensors that leave a block without its sensor, and changes nothing', () => {
      const archive = new R49Archive(memoryFiles());
      const sensors = [{ id: 'West.A', x: 1, y: 2 }, { id: 'West.B', x: 3, y: 4 }];
      archive.setSensors(sensors, [{ name: 'West' }]);
      let rule: string | null = null;
      try {
        archive.setSensors([sensors[0]]);
      } catch (err) {
        if (err instanceof R49Error) rule = err.rule;
      }
      expect(rule).toBe('manifest/block');
      expect(archive.getSensors()).toEqual(sensors);
    });

    it('writes no blocks key when there are no blocks', async () => {
      const files = new Map<string, Uint8Array>();
      const archive = new R49Archive(memoryFiles(files));
      archive.setManifest(manifest());
      archive.setSensors([{ id: 's1', x: 1, y: 2 }]);
      await archive.save();
      expect(JSON.parse(new TextDecoder().decode(files.get('sensors.json')))).toEqual({
        sensors: [{ id: 's1', x: 1, y: 2 }],
      });
    });
  });

  // The archive-level id is identity, and never changed by anything this
  // package does.
  describe('archive id', () => {
    it('never overwrites an existing id, however many times it is written', async () => {
      const files = new Map<string, Uint8Array>();
      const archive = new R49Archive(memoryFiles(files));
      archive.setManifest(manifest());

      await archive.save();
      await archive.save();
      await archive.save();
      const loaded = await R49Archive.load(memoryFiles(files));

      expect(loaded.getManifest().id).toBe('aBcDeFgHiJk');
    });
  });

  // Strictness is per object in zod, so it has to be asserted per object:
  // a schema that gained a nested object without `.strict()` would pass every
  // test above while silently deleting whatever a newer build wrote into it.
  // That each object refuses an unknown key is the conformance cases'
  // (`reject-unknown-key-*`); they assert the rule id and cannot see a message.
  describe('an unknown-key refusal names the key, in every object', () => {
    // Asserted on the *offending key*, not on the wording. The message is
    // reworded for the person who meets it (rails49/occupancy#139) and may be
    // reworded again; what must never change is that the refusal names what
    // was wrong.
    const cases: Array<[string, Record<string, unknown>, string]> = [
      ['the manifest root', manifest({ vendor_extra: 1 }), 'vendor_extra'],
      ['layout', manifest({ layout: { scale: 'HO', calibration: { points: [] }, hue: 1 } }), 'layout.hue'],
      ['calibration', manifest({ layout: { scale: 'HO', calibration: { points: [], fitted: true } } }), 'layout.calibration.fitted'],
      ['the manifest, for images', manifest({ images: [] }), 'images'],
      [
        'a calibration point',
        manifest({
          layout: {
            scale: 'HO',
            calibration: { points: [{ ...cal([0, 0], [0, 0]), label: 'origin' }] },
          },
        }),
        'layout.calibration.points.0.label',
      ],
      [
        'a point',
        manifest({
          layout: {
            scale: 'HO',
            calibration: { points: [{ px: { x: 0, y: 0, z: 0 }, world: { x: 0, y: 0, z: 0 } }] },
          },
        }),
        'layout.calibration.points.0.px.z',
      ],
      [
        'a world point',
        manifest({
          layout: {
            scale: 'HO',
            calibration: { points: [{ px: { x: 0, y: 0 }, world: { x: 0, y: 0, z: 0, w: 0 } }] },
          },
        }),
        'layout.calibration.points.0.world.w',
      ],
      [
        'a track',
        manifest({
          layout: {
            scale: 'HO',
            tracks: [{ nodes: [{ x: 0, y: 0, heading: 0 }, { x: 1, y: 1, heading: 0 }], name: 'main' }],
          },
        }),
        'layout.tracks.0.name',
      ],
      [
        'a track node',
        manifest({
          layout: {
            scale: 'HO',
            tracks: [{ nodes: [{ x: 0, y: 0, heading: 0 }, { x: 1, y: 1, heading: 0, z: 0 }] }],
          },
        }),
        'layout.tracks.0.nodes.1.z',
      ],
      ['camera', manifest({ camera: { resolution: { width: 1920, height: 1080 }, fps: 30 } }), 'camera.fps'],
      ['camera resolution', manifest({ camera: { resolution: { width: 1920, height: 1080, depth: 8 } } }), 'camera.resolution.depth'],
    ];

    for (const [where, data, key] of cases) {
      it(`in ${where}`, () => {
        expect(rejection(data).message).toContain(key);
      });
    }

    const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    const loadRefusal = async (name: string, value: unknown): Promise<R49Error> => {
      const files = new Map([['manifest.json', encode(manifest())], ['a.jpg', new Uint8Array([1])], [name, encode(value)]]);
      try {
        await R49Archive.load(memoryFiles(files));
      } catch (err) {
        if (err instanceof R49Error) return err;
        throw err;
      }
      throw new Error('expected the archive to be refused, but it was accepted');
    };

    it('in a label file, naming the file', async () => {
      const err = await loadRefusal('a.jpg.json', { labels: [], captured_at: 'now' });
      expect(err.rule).toBe('manifest/unknown-key');
      expect(err.message).toContain('captured_at');
      expect(err.message).toContain('a.jpg.json');
    });

    it('in a car label', async () => {
      expect((await loadRefusal('a.jpg.json', { labels: [car({ colour: 'red' })] })).message).toContain('labels.0.colour');
    });

    it('in the sensors file, and in a sensor', async () => {
      expect((await loadRefusal('sensors.json', { sensors: [], zone: 'west' })).message).toContain('zone');
      expect((await loadRefusal('sensors.json', { sensors: [{ id: 's1', x: 1, y: 2, colour: 'red' }] })).message).toContain(
        'sensors.0.colour',
      );
    });

    it('keeps accepting every optional key the format does define', async () => {
      const loaded = await roundTrip(
        manifest({
          id: 'aBcDeFgHiJk',
          layout: {
            name: 'Yard',
            description: 'west end',
            contact: 'me@example.com',
            scale: 'HO',
            calibration: { points: [] },
          },
          camera: { resolution: { width: 1920, height: 1080 }, model: 'Pi HQ' },
        }),
        {},
        [{ id: 's1', x: 1, y: 2, name: 'siding 3' }],
      );

      const m = loaded.getManifest();
      expect(m.id).toBe('aBcDeFgHiJk');
      expect(m.layout.description).toBe('west end');
      expect(loaded.getSensors()[0].name).toBe('siding 3');
      expect(m.camera.model).toBe('Pi HQ');
    });
  });
});
