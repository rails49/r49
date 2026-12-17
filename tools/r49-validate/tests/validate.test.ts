import { describe, it } from 'node:test';
import { expect } from '../../../scripts/test/expect.ts';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { R49Archive, memoryFiles, type Image, type ManifestData } from '@rails49/r49';
import { folderFiles } from '@rails49/r49/folder';
import { RECOMMENDED_DPT } from '../src/guidance.ts';
import { readContents, validate, type ArchiveInput, type Contents } from '../src/validate.ts';

// Every archive here is built by R49Archive and saved through the real writer
// into a map, so the files under test are the files this project writes. Nothing
// reads a fixture off disk: a check is only meaningful if the archive that
// triggers it can be constructed exactly, and a shared fixture tree drifts from
// the assertions that depend on it.

const A_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

let photos = 0;
/** JPEG bytes no other call returns, so no two built images match unless a test says so. */
const aPhoto = () =>
  new Uint8Array([0xff, 0xd8, ...new TextEncoder().encode(String(photos++)), 0xff, 0xd9]);

/** Two calibration points far enough apart to reach the recommended DPT at HO. */
const CALIBRATED = [
  { px: { x: 0, y: 0 }, world: { x: 0, y: 0, z: 0 } },
  { px: { x: 1000, y: 0 }, world: { x: 800, y: 0, z: 0 } },
];

interface Build {
  id?: string;
  calibration?: typeof CALIBRATED | [];
  /** The layout's tracks; left out of the manifest when not given. */
  tracks?: unknown[];
  /** The layout's exclusion zones; left out of the manifest when not given. */
  zones?: unknown[];
  labels?: Record<string, unknown>[];
  /** The first image's checked points; left out of the manifest when not given. */
  checked?: { x: number; y: number; reason?: string }[];
  complete?: boolean;
  images?: number;
  /** The bytes of each image, in order; their count overrides `images`. */
  photos?: Uint8Array[];
  /**
   * The name of each image, in order, in place of `img_<i>.jpg`. The first is
   * the reference image, at the root; the others are under `images/`.
   */
  filenames?: string[];
  extraEntry?: string;
  missingImage?: boolean;
  /** Writes a `sensors.json` with one sensor. */
  sensors?: boolean;
  /** Leaves the reference image with no label file. */
  unlabeledReference?: boolean;
}

/** A built archive's files, by path from its root. */
async function folderMap(opts: Build = {}): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  const archive = new R49Archive(memoryFiles(files));
  const count = opts.photos?.length ?? opts.images ?? 1;
  const photos = opts.photos ?? Array.from({ length: count }, aPhoto);
  const name = (i: number) => opts.filenames?.[i] ?? `img_${i}.jpg`;
  const filename = (i: number) => (i === 0 ? name(0) : `images/${name(i)}`);

  // Typed `unknown` on the way in: several tests build labels the schema
  // rejects, which is the point, and a cast from a well-typed literal would
  // not compile.
  const manifest: unknown = {
    version: 5,
    id: opts.id ?? 'aBcDeFgHiJk',
    layout: {
      scale: 'HO',
      calibration: { points: opts.calibration ?? CALIBRATED },
      ...(opts.tracks && { tracks: opts.tracks }),
      ...(opts.zones && { exclusion_zones: opts.zones }),
    },
    camera: { resolution: { width: 1920, height: 1080 } },
    reference: name(0),
  };
  archive.setManifest(manifest as ManifestData);

  for (let i = 0; i < count; i++) await archive.addImage(filename(i), photos[i]);
  archive.getImages().forEach(image => {
    image.labeled_complete = opts.complete ?? true;
    if (image.filename === name(0)) {
      image.labels = (opts.labels ?? []) as Image['labels'];
      if (opts.checked) image.checked = opts.checked;
    }
  });
  await archive.save();
  if (opts.missingImage) {
    files.delete(name(0));
    files.delete(`${name(0)}.json`);
  }
  if (opts.sensors) files.set('sensors.json', json({ sensors: [{ id: 's1', x: 10, y: 20 }] }));
  if (opts.unlabeledReference) files.delete(`${name(0)}.json`);
  // Written beside the archive, so that it is no part of it.
  if (opts.extraEntry) files.set(opts.extraEntry, A_JPEG);
  return files;
}

/** An archive at `path` whose files are held in `files`. */
const at = (path: string, files: Map<string, Uint8Array>): ArchiveInput => ({ path, files: memoryFiles(files) });

/** A built archive at `path`. */
async function folder(path: string, opts: Build = {}): Promise<ArchiveInput> {
  return at(path, await folderMap(opts));
}

/** A manifest's JSON as bytes. */
const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

/**
 * An archive that is valid v5 but for its missing `id`, written by hand:
 * `R49Archive` refuses to hold a manifest without one.
 */
function idlessArchive(): Map<string, Uint8Array> {
  return new Map([
    [
      'manifest.json',
      json({
        version: 5,
        layout: { scale: 'HO', calibration: { points: CALIBRATED } },
        camera: { resolution: { width: 1920, height: 1080 } },
        reference: 'img_0.jpg',
      }),
    ],
    ['img_0.jpg', A_JPEG],
    ['img_0.jpg.json', json({ labeled_complete: true })],
  ]);
}

/** A built archive as the corpus beside, or before, a submission holds it. */
async function contents(path: string, opts: Build = {}): Promise<Contents> {
  return (await readContents(await folder(path, opts)))!;
}

const car = (over: Record<string, unknown> = {}) => ({
  id: 'car-1',
  class: 'stock',
  p0: { x: 10, y: 20 },
  p1: { x: 110, y: 25 },
  provenance: 'human',
  ...over,
});

/** The one report produced for a single submitted archive. */
async function reportFor(input: ArchiveInput, author: string | null = 'alice') {
  const report = await validate([input], { author });
  return report.archives[0];
}

const codes = (findings: readonly { code: string }[]) => findings.map(f => f.code);

describe('validate', () => {
  describe('the blocking bar under archives/', () => {
    it('passes a well-formed submission with no findings at all', async () => {
      const result = await reportFor(await folder('archives/alice/west-yard.r49', {
        labels: [car()],
      }));

      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(result.scope).toBe('archives');
    });

    it('reports a .r49 that is a file, not a folder, under archive/no-manifest', async () => {
      const root = await mkdtemp(join(tmpdir(), 'r49-validate-'));
      try {
        const file = join(root, 'west-yard.r49');
        await writeFile(file, new Uint8Array([0x50, 0x4b, 0x03, 0x04]));
        const result = await reportFor({ path: 'archives/alice/west-yard.r49', files: folderFiles(file) });

        expect(codes(result.errors)).toEqual(['archive/no-manifest']);
        // The facts are unknown, not zero — a row still exists for the file.
        expect(result.images).toBeNull();
        expect(result.id).toBeNull();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });

    it('reports a manifest that is not v5 under manifest/version', async () => {
      const result = await reportFor(at('archives/alice/west-yard.r49', new Map([['manifest.json', json({ version: 3 })]])));
      expect(codes(result.errors)).toEqual(['manifest/version']);
    });

    it('blocks a manifest naming a reference image the archive does not carry', async () => {
      const result = await reportFor(
        await folder('archives/alice/west-yard.r49', { missingImage: true })
      );
      expect(codes(result.errors)).toEqual(['images/missing']);
    });

    it('blocks a file that is no part of the archive', async () => {
      const result = await reportFor(
        await folder('archives/alice/west-yard.r49', { extraEntry: 'stray.jpg' })
      );
      expect(codes(result.errors)).toEqual(['images/orphan']);
    });

    it('still reports everything else about an archive with a stray image', async () => {
      const result = await reportFor(
        await folder('archives/alice/west-yard.r49', {
          labels: [car({ class: 'stockyard' })],
          extraEntry: 'stray.jpg',
        })
      );
      expect(codes(result.errors)).toEqual(['images/orphan', 'labels/class']);
      expect(result.images).toBe(1);
      expect(result.labels).toBe(1);
      expect(result.dpt).not.toBeNull();
    });

    it('blocks a proposal in an image not labeled complete, and accepts one in a complete image', async () => {
      const unchecked = await reportFor(
        await folder('archives/alice/west-yard.r49', {
          labels: [car({ provenance: 'proposed', proposed_by: 'v1.0.0' })],
          complete: false,
        })
      );
      expect(codes(unchecked.errors)).toContain('labels/provenance');
      const message = unchecked.errors.find(f => f.code === 'labels/provenance')!.message;
      expect(message).toContain('labeled complete');
      expect(message).not.toMatch(/editor|\bapp\b/i);

      const checked = await reportFor(
        await folder('archives/alice/west-yard.r49', {
          labels: [car({ provenance: 'proposed', proposed_by: 'v1.0.0' })],
          complete: true,
        })
      );
      expect(checked.errors).toEqual([]);
    });

    it('accepts a corrected label in an image not labeled complete', async () => {
      const corrected = await reportFor(
        await folder('archives/alice/west-yard.r49', {
          labels: [car({ provenance: 'corrected', proposed_by: 'v1.0.0' })],
          complete: false,
        })
      );
      // Assisted labeling must survive the corpus, or rails49/occupancy#13's
      // payoff dies here.
      expect(corrected.errors).toEqual([]);
    });

    it('blocks a checked point outside its image, and accepts one on its edge', async () => {
      const outside = await reportFor(
        await folder('archives/alice/west-yard.r49', {
          checked: [{ x: 10, y: 20 }, { x: 1920.5, y: 20 }, { x: 10, y: -1 }],
        })
      );
      expect(codes(outside.errors)).toEqual(['images/checked', 'images/checked']);
      expect(outside.errors[0].message).toContain('img_0.jpg');
      expect(outside.errors[0].message).toContain('(1920.5, 20)');
      expect(outside.errors[1].message).toContain('(10, -1)');

      const edge = await reportFor(
        await folder('archives/alice/west-yard.r49', {
          checked: [{ x: 0, y: 0 }, { x: 1920, y: 1080 }],
        })
      );
      expect(edge.errors).toEqual([]);
    });

    it('blocks a checked point whose reason is not on the list, and passes one on it or with none', async () => {
      const off = await reportFor(
        await folder('archives/alice/west-yard.r49', {
          checked: [{ x: 10, y: 20, reason: 'glare' }],
        })
      );
      expect(codes(off.errors)).toEqual(['images/checked-reason']);
      expect(off.errors[0].message).toContain('img_0.jpg');
      expect(off.errors[0].message).toContain('"glare"');

      const listed = await reportFor(
        await folder('archives/alice/west-yard.r49', {
          checked: [{ x: 10, y: 20, reason: 'car on the next track' }, { x: 30, y: 40 }],
        })
      );
      expect(listed.errors).toEqual([]);
    });

    it('blocks a class outside the vocabulary, segment by segment', async () => {
      const unknown = await reportFor(
        await folder('archives/alice/west-yard.r49', { labels: [car({ class: 'stockyard' })] })
      );
      expect(codes(unknown.errors)).toContain('labels/class');

      const nested = await reportFor(
        await folder('archives/alice/west-yard.r49', {
          labels: [car({ class: 'stock.loco.steam' })],
        })
      );
      expect(nested.errors).toEqual([]);
    });

    it('blocks a sensors file', async () => {
      const result = await reportFor(await folder('archives/alice/west-yard.r49', { sensors: true }));
      expect(codes(result.errors)).toEqual(['archive/sensors']);
    });

    it('blocks an archive with no id as manifest/schema', async () => {
      const result = await reportFor(at('archives/alice/west-yard.r49', idlessArchive()));

      expect(codes(result.errors)).toEqual(['manifest/schema']);
      expect(result.id).toBeNull();
    });

    it('blocks two archives in one directory sharing an id', async () => {
      const report = await validate(
        [
          await folder('archives/alice/west-yard.r49', { id: 'sameIdHere' }),
          await folder('archives/alice/east-yard.r49', { id: 'sameIdHere' }),
        ],
        { author: 'alice' }
      );

      expect(codes(report.archives[0].errors)).toEqual([]);
      expect(codes(report.archives[1].errors)).toContain('archive/id-collision');
      expect(report.ok).toBe(false);
    });

    it('blocks the same id in two different directories', async () => {
      const report = await validate(
        [
          await folder('archives/alice/west-yard.r49', { id: 'sameIdHere' }),
          await folder('archives/bob/west-yard.r49', { id: 'sameIdHere' }),
        ],
        { author: null }
      );

      expect(codes(report.archives[1].errors)).toEqual(['archive/id-collision']);
      expect(report.archives[1].errors[0].message).toContain('archives/alice/west-yard.r49');
    });

    it('blocks an id another archive in the corpus already has', async () => {
      const report = await validate(
        [await folder('archives/alice/west-yard.r49', { id: 'sameIdHere' })],
        { author: 'alice', corpus: [await contents('archives/bob/east-yard.r49', { id: 'sameIdHere' })] }
      );

      expect(codes(report.archives[0].errors)).toEqual(['archive/id-collision']);
    });
  });

  describe('images/duplicate', () => {
    it('blocks an image another archive in the corpus has', async () => {
      const photo = aPhoto();
      const report = await validate(
        [await folder('archives/alice/west-yard.r49', { photos: [aPhoto(), photo] })],
        {
          author: 'alice',
          corpus: [await contents('archives/bob/east-yard.r49', { id: 'bobsArchive', photos: [aPhoto(), photo] })],
        }
      );

      const errors = report.archives[0].errors;
      expect(codes(errors)).toEqual(['images/duplicate']);
      expect(errors[0].message).toContain('images/img_1.jpg');
      expect(errors[0].message).toContain('archives/bob/east-yard.r49: images/img_1.jpg');
    });

    it('lets two archives share a reference image when only one has its label file', async () => {
      const reference = aPhoto();
      const report = await validate(
        [
          await folder('archives/alice/west-yard-b.r49', {
            id: 'secondPoseX',
            photos: [reference, aPhoto()],
            unlabeledReference: true,
          }),
        ],
        {
          author: 'alice',
          corpus: [await contents('archives/alice/west-yard.r49', { id: 'firstPoseXX', photos: [reference] })],
        }
      );

      expect(report.archives[0].errors).toEqual([]);
    });

    it('blocks a shared reference image when both archives have its label file', async () => {
      const reference = aPhoto();
      const report = await validate(
        [await folder('archives/alice/west-yard-b.r49', { id: 'secondPoseX', photos: [reference] })],
        {
          author: 'alice',
          corpus: [await contents('archives/alice/west-yard.r49', { id: 'firstPoseXX', photos: [reference] })],
        }
      );

      const errors = report.archives[0].errors;
      expect(codes(errors)).toEqual(['images/shared-reference']);
      expect(errors[0].message).toContain('archives/alice/west-yard.r49');
    });

    it('blocks an image under images/ with the bytes of another archive\'s reference image', async () => {
      const reference = aPhoto();
      const report = await validate(
        [await folder('archives/alice/west-yard-b.r49', { id: 'secondPoseX', photos: [aPhoto(), reference] })],
        {
          author: 'alice',
          corpus: [await contents('archives/alice/west-yard.r49', { id: 'firstPoseXX', photos: [reference] })],
        }
      );

      expect(codes(report.archives[0].errors)).toEqual(['images/duplicate']);
    });

    it('blocks one photograph stored twice in one archive', async () => {
      const photo = aPhoto();
      const result = await reportFor(
        await folder('archives/alice/west-yard.r49', { photos: [photo, photo] })
      );

      expect(codes(result.errors)).toEqual(['images/duplicate', 'images/duplicate']);
    });

    it('blocks two submissions sharing an image', async () => {
      const photo = aPhoto();
      const report = await validate(
        [
          await folder('archives/alice/west-yard.r49', { id: 'firstArchive', photos: [aPhoto(), photo] }),
          await folder('archives/alice/east-yard.r49', { id: 'otherArchive', photos: [aPhoto(), photo] }),
        ],
        { author: 'alice' }
      );

      expect(codes(report.archives[0].errors)).toEqual(['images/duplicate']);
      expect(codes(report.archives[1].errors)).toEqual(['images/duplicate']);
    });
  });

  describe('updates', () => {
    it('reports no change without the corpus before the submission', async () => {
      const result = await reportFor(await folder('archives/alice/west-yard.r49'));
      expect(result.change).toBeNull();
    });

    it('calls a submission whose id is not in the base new', async () => {
      const report = await validate([await folder('archives/alice/west-yard.r49')], {
        author: 'alice',
        base: [await contents('archives/bob/east-yard.r49', { id: 'bobsArchive' })],
      });

      expect(report.archives[0].change).toEqual({ kind: 'new' });
      expect(report.archives[0].warnings).toEqual([]);
    });

    it('recognises a moved archive as an update, and does not compare it with itself', async () => {
      const shots = [aPhoto(), aPhoto()];
      const report = await validate(
        [await folder('archives/alice/new-name.r49', { photos: shots })],
        // Moving the archive removes the old path, so the corpus beside the submission
        // is empty and only the base holds the earlier version.
        { author: 'alice', base: [await contents('archives/alice/old-name.r49', { photos: shots })] }
      );

      const result = report.archives[0];
      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(result.change).toEqual({
        kind: 'update',
        from: 'archives/alice/old-name.r49',
        added: [],
        removed: 0,
        renamed: 0,
        replaced: 0,
        relabeled: [],
        completed: 0,
        uncompleted: 0,
        layout: false,
      });
    });

    it('names what an update added and relabeled, and warns where a reference by filename breaks', async () => {
      const [a, b, c, d] = [aPhoto(), aPhoto(), aPhoto(), aPhoto()];
      const earlier = await contents('archives/alice/west-yard.r49', {
        photos: [a, b, c, d],
        filenames: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'],
        complete: false,
      });
      const report = await validate(
        [
          await folder('archives/alice/west-yard.r49', {
            // a kept and relabeled, b renamed to e, c a new photograph, d gone, f new.
            // a and e are newly complete, which relabels e too.
            photos: [a, b, aPhoto(), aPhoto()],
            filenames: ['a.jpg', 'e.jpg', 'c.jpg', 'f.jpg'],
            labels: [car()],
            calibration: [
              { px: { x: 0, y: 0 }, world: { x: 0, y: 0, z: 0 } },
              { px: { x: 1200, y: 0 }, world: { x: 800, y: 0, z: 0 } },
            ],
          }),
        ],
        { author: 'alice', base: [earlier] }
      );

      const result = report.archives[0];
      expect(result.change).toEqual({
        kind: 'update',
        from: 'archives/alice/west-yard.r49',
        added: ['images/f.jpg'],
        removed: 1,
        renamed: 1,
        replaced: 1,
        relabeled: ['a.jpg', 'images/e.jpg'],
        completed: 2,
        uncompleted: 0,
        layout: true,
      });
      expect(codes(result.warnings)).toEqual(['images/removed', 'images/renamed', 'images/replaced']);
      expect(result.warnings[0].message).toContain('d.jpg');
      expect(result.warnings[1].message).toContain('images/b.jpg → images/e.jpg');
      expect(result.warnings[2].message).toContain('c.jpg');
      expect(result.errors).toEqual([]);
    });

    it('blocks an update whose reference image has other bytes than the corpus holds for its id', async () => {
      const [before, after, shot] = [aPhoto(), aPhoto(), aPhoto()];
      const report = await validate(
        [await folder('archives/alice/west-yard.r49', { photos: [after, shot], filenames: ['new.jpg', 'b.jpg'] })],
        {
          author: 'alice',
          base: [
            await contents('archives/alice/west-yard.r49', { photos: [before, shot], filenames: ['old.jpg', 'b.jpg'] }),
          ],
        }
      );

      const errors = report.archives[0].errors;
      expect(codes(errors)).toEqual(['images/reference']);
      expect(errors[0].message).toContain('new.jpg');
      expect(errors[0].message).toContain('old.jpg');
      expect(report.ok).toBe(false);
    });

    it('passes an added track under the same id, and calls it a layout change', async () => {
      const shot = aPhoto();
      const report = await validate(
        [
          await folder('archives/alice/west-yard.r49', {
            photos: [shot],
            tracks: [{ nodes: [{ x: 0, y: 0, heading: 0 }, { x: 100, y: 0, heading: 0 }] }],
          }),
        ],
        { author: 'alice', base: [await contents('archives/alice/west-yard.r49', { photos: [shot] })] }
      );

      const change = report.archives[0].change;
      expect(change?.kind === 'update' && change.layout).toBe(true);
      expect(report.archives[0].errors).toEqual([]);
      expect(report.ok).toBe(true);
    });

    it('counts a new labeled-complete mark as a relabel, and an empty track list as no layout change', async () => {
      const shot = aPhoto();
      const report = await validate(
        [await folder('archives/alice/west-yard.r49', { photos: [shot], complete: true, tracks: [] })],
        {
          author: 'alice',
          base: [await contents('archives/alice/west-yard.r49', { photos: [shot], complete: false })],
        }
      );

      const change = report.archives[0].change;
      expect(change?.kind === 'update' && change.relabeled).toEqual(['img_0.jpg']);
      expect(change?.kind === 'update' && change.layout).toBe(false);
    });

    const zone = (right: number) => ({ points: [{ x: 0, y: 0 }, { x: right, y: 0 }, { x: 0, y: 90 }] });
    for (const { name, before, after, layout } of [
      { name: 'an added exclusion zone', before: undefined, after: [zone(50)], layout: true },
      { name: 'a changed exclusion zone', before: [zone(50)], after: [zone(60)], layout: true },
      { name: 'a removed exclusion zone', before: [zone(50), zone(60)], after: [zone(50)], layout: true },
      { name: 'an empty list of exclusion zones in place of none', before: undefined, after: [], layout: false },
      { name: 'no exclusion zones in place of an empty list', before: [], after: undefined, layout: false },
    ]) {
      it(`passes ${name} under the same id, and calls it ${layout ? 'a' : 'no'} layout change`, async () => {
        const shot = aPhoto();
        const report = await validate(
          [await folder('archives/alice/west-yard.r49', { photos: [shot], zones: after })],
          {
            author: 'alice',
            base: [await contents('archives/alice/west-yard.r49', { photos: [shot], zones: before })],
          }
        );

        const { change, errors, warnings } = report.archives[0];
        expect(change?.kind === 'update' && change.layout).toBe(layout);
        expect(errors).toEqual([]);
        expect(warnings).toEqual([]);
      });
    }

    it('warns when a path now holds a different archive', async () => {
      const report = await validate(
        [await folder('archives/alice/west-yard.r49', { id: 'secondOneXX' })],
        { author: 'alice', base: [await contents('archives/alice/west-yard.r49', { id: 'firstOneXXX' })] }
      );

      const result = report.archives[0];
      expect(result.change).toEqual({ kind: 'new' });
      expect(codes(result.warnings)).toEqual(['archive/id-changed']);
      expect(result.warnings[0].message).toContain('firstOneXXX');
      expect(result.warnings[0].message).toContain('secondOneXX');
    });
  });

  describe('warnings, which never block', () => {
    it('warns below the recommended DPT and accepts the archive', async () => {
      const report = await validate(
        [
          await folder('archives/alice/west-yard.r49', {
            // 10 px over 800 mm at HO is far below the recommended DPT.
            calibration: [
              { px: { x: 0, y: 0 }, world: { x: 0, y: 0, z: 0 } },
              { px: { x: 10, y: 0 }, world: { x: 800, y: 0, z: 0 } },
            ],
            labels: [car()],
          }),
        ],
        { author: 'alice' }
      );

      expect(codes(report.archives[0].warnings)).toEqual(['calibration/dpt']);
      expect(report.archives[0].warnings[0].message).toContain(`recommended ${RECOMMENDED_DPT}`);
      expect(report.archives[0].errors).toEqual([]);
      expect(report.archives[0].dpt).toBeLessThan(RECOMMENDED_DPT);
      expect(report.ok).toBe(true);
    });

    it('warns when calibration does not resolve at all', async () => {
      const result = await reportFor(
        await folder('archives/alice/west-yard.r49', { calibration: [], labels: [car()] })
      );

      expect(codes(result.warnings)).toContain('calibration/unresolved');
      const message = result.warnings.find(f => f.code === 'calibration/unresolved')!.message;
      expect(message).toContain('Add two reference points');
      expect(message).not.toMatch(/editor|\bapp\b/i);
      expect(result.dpt).toBeNull();
      expect(result.errors).toEqual([]);
    });

    it('warns about incomplete images', async () => {
      const result = await reportFor(
        await folder('archives/alice/west-yard.r49', { complete: false, images: 3 })
      );

      expect(codes(result.warnings)).toContain('images/incomplete');
      expect(result.incomplete).toBe(3);
    });

    it('says nothing about a complete image with zero labels', async () => {
      // An all-background sample is valid, and an earlier candidate check
      // would have warned on it.
      const result = await reportFor(
        await folder('archives/alice/west-yard.r49', { labels: [], complete: true })
      );

      expect(result.warnings).toEqual([]);
      expect(result.labels).toBe(0);
    });
  });

  describe('fixtures/', () => {
    it('is held to the full bar, and has no place in the corpus', async () => {
      const result = await reportFor(
        await folder('fixtures/cars-0-10.r49', {
          labels: [car({ provenance: 'proposed', proposed_by: 'v1.0.0' })],
          complete: false,
        })
      );
      expect(result.scope).toBe('unknown');
      expect(codes(result.errors)).toEqual(['path/shape', 'labels/provenance']);
    });
  });

  describe('a folder archive', () => {
    it('passes a well-formed folder with no findings at all', async () => {
      const result = await reportFor(
        await folder('archives/alice/west-yard.r49', { labels: [car()] })
      );

      expect(result.errors).toEqual([]);
      expect(result.warnings).toEqual([]);
      expect(result.scope).toBe('archives');
      expect(result.images).toBe(1);
      expect(result.labels).toBe(1);
    });

    it('ignores a path with a segment that starts with a dot, and blocks any other stray file', async () => {
      const files = await folderMap();
      files.set('.DS_Store', A_JPEG);
      files.set('.git/HEAD', A_JPEG);
      files.set('shots/.DS_Store', A_JPEG);
      expect((await reportFor(at('archives/alice/west-yard.r49', files))).errors).toEqual([]);

      files.set('stray.jpg', A_JPEG);
      expect(codes((await reportFor(at('archives/alice/west-yard.r49', files))).errors)).toEqual(['images/orphan']);
    });

    it('reports a folder with no manifest under archive/no-manifest', async () => {
      const result = await reportFor(at('archives/alice/west-yard.r49', new Map([['img_0.jpg', A_JPEG]])));
      expect(codes(result.errors)).toEqual(['archive/no-manifest']);
    });

    it('blocks an image another folder archive has, beside it or in the corpus', async () => {
      const photo = aPhoto();
      const report = await validate(
        [
          await folder('archives/alice/west-yard.r49', { id: 'firstArchive', photos: [aPhoto(), photo] }),
          await folder('archives/alice/east-yard.r49', { id: 'otherArchive', photos: [aPhoto(), photo] }),
        ],
        { author: 'alice' }
      );
      expect(codes(report.archives[0].errors)).toEqual(['images/duplicate']);
      expect(codes(report.archives[1].errors)).toEqual(['images/duplicate']);

      const shared = aPhoto();
      const beside = await validate(
        [await folder('archives/alice/west-yard.r49', { photos: [aPhoto(), shared] })],
        {
          author: 'alice',
          corpus: [
            (await readContents(
              await folder('archives/bob/east-yard.r49', { id: 'bobsArchive', photos: [aPhoto(), shared] })
            ))!,
          ],
        }
      );
      expect(codes(beside.archives[0].errors)).toEqual(['images/duplicate']);
      expect(beside.archives[0].errors[0].message).toContain('archives/bob/east-yard.r49: images/img_1.jpg');
    });

    it('blocks an id a folder archive in the corpus already has', async () => {
      const report = await validate(
        [await folder('archives/alice/west-yard.r49', { id: 'sameIdHere' })],
        {
          author: 'alice',
          corpus: [(await readContents(await folder('archives/bob/east.r49', { id: 'sameIdHere' })))!],
        }
      );
      expect(codes(report.archives[0].errors)).toEqual(['archive/id-collision']);
      expect(report.archives[0].errors[0].message).toContain('archives/bob/east.r49');
    });

    it('warns on an update stored as a folder, over a base stored as a folder', async () => {
      const [a, b, c, d] = [aPhoto(), aPhoto(), aPhoto(), aPhoto()];
      const earlier = (await readContents(
        await folder('archives/alice/west-yard.r49', {
          photos: [a, b, c, d],
          filenames: ['a.jpg', 'b.jpg', 'c.jpg', 'd.jpg'],
        })
      ))!;
      const report = await validate(
        [
          await folder('archives/alice/west-yard.r49', {
            // a kept, b renamed to e, c a new photograph, d gone.
            photos: [a, b, aPhoto()],
            filenames: ['a.jpg', 'e.jpg', 'c.jpg'],
          }),
        ],
        { author: 'alice', base: [earlier] }
      );

      const result = report.archives[0];
      expect(result.change).toMatchObject({
        kind: 'update',
        from: 'archives/alice/west-yard.r49',
        removed: 1,
        renamed: 1,
        replaced: 1,
      });
      expect(codes(result.warnings)).toEqual(['images/removed', 'images/renamed', 'images/replaced']);
      expect(result.warnings[0].message).toContain('d.jpg');
      expect(result.warnings[1].message).toContain('images/b.jpg → images/e.jpg');
      expect(result.warnings[2].message).toContain('c.jpg');
    });

    it('has each of its files refused under path/shape alone: a file is no archive', async () => {
      const archive = await folderMap();
      for (const path of [
        'archives/alice/west-yard.r49/manifest.json',
        'archives/alice/west-yard.r49/img_0.jpg',
        'archives/alice/west-yard.r49/.gitkeep',
        // Even a folder there that is a whole valid archive.
        'archives/alice/west-yard.r49/inner.r49',
      ]) {
        const result = await reportFor(at(path, archive));
        expect(result.scope).toBe('unknown');
        expect(codes(result.errors)).toEqual(['path/shape']);
      }
    });
  });

  describe('facts, which the summary table renders', () => {
    it('counts images, labels and completeness, and reports the residual', async () => {
      const result = await reportFor(
        await folder('archives/alice/west-yard.r49', {
          images: 2,
          complete: false,
          labels: [car(), car({ id: 'car-2' })],
        })
      );

      expect(result.images).toBe(2);
      expect(result.labels).toBe(2);
      expect(result.complete).toBe(0);
      expect(result.incomplete).toBe(2);
      expect(result.id).toBe('aBcDeFgHiJk');
      // Two points make exactly one pair, which reproduces itself: no residual.
      expect(result.dptResidual).toBeNull();
    });
  });
});
