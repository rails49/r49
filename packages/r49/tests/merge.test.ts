import { describe, it } from 'node:test';
import { expect } from '../../../scripts/test/expect.ts';
import { MergeRefused, R49Archive, mergeSubmission } from '../src/index.ts';
import type { Image, ManifestData } from '../src/index.ts';

// One seam: mergeSubmission. Two archives built in memory go in; the merged
// archive and the report come out, and the merged archive is read back
// through its public interface.

/** A manifest with one id, spread-and-overridden per archive. */
function manifest(overrides: Record<string, unknown> = {}): ManifestData {
  return {
    version: 4,
    id: 'aBcDeFgHiJk',
    layout: { name: 'Test Layout', scale: 'HO', calibration: { points: [] }, sensors: [] },
    camera: { resolution: { width: 1920, height: 1080 } },
    images: [],
    ...overrides,
  } as ManifestData;
}

/** An archive holding this manifest and, for each image, the bytes `bytes` names. */
async function archive(data: ManifestData, bytes: Record<string, number[]>): Promise<R49Archive> {
  const a = new R49Archive();
  a.setManifest(data);
  for (const { filename } of data.images) {
    await a.addImage(filename, new Uint8Array(bytes[filename]));
  }
  return a;
}

const car = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  class: 'stock',
  p0: { x: 10, y: 20 },
  p1: { x: 110, y: 25 },
  provenance: 'human',
  ...over,
});

const image = (filename: string, labels: unknown[] = [], labeled_complete = true) =>
  ({ filename, labeled_complete, labels }) as Image;

describe('mergeSubmission', () => {
  it('reports an image with the same filename, bytes and labels as unchanged', async () => {
    const corpus = await archive(manifest({ images: [image('a.jpg', [car('c1')])] }), { 'a.jpg': [1, 2] });
    const submission = await archive(manifest({ images: [image('a.jpg', [car('c1')])] }), { 'a.jpg': [1, 2] });

    const { archive: merged, report } = await mergeSubmission(corpus, submission);

    expect(report).toEqual({ added: [], labelsChanged: [], unchanged: ['a.jpg'], layoutChanged: false });
    expect(merged.getManifest().images).toEqual([image('a.jpg', [car('c1')])]);
  });

  it('takes the submission labels and labeled-complete mark for an image whose labels differ', async () => {
    const corpus = await archive(
      manifest({ images: [image('a.jpg', [car('c1')], false), image('b.jpg', [car('c2')])] }),
      { 'a.jpg': [1], 'b.jpg': [2] },
    );
    const submission = await archive(
      manifest({ images: [image('a.jpg', [car('c1')], true), image('b.jpg', [car('c3', { class: 'stock.loco' })])] }),
      { 'a.jpg': [1], 'b.jpg': [2] },
    );

    const { archive: merged, report } = await mergeSubmission(corpus, submission);

    expect(report).toEqual({ added: [], labelsChanged: ['a.jpg', 'b.jpg'], unchanged: [], layoutChanged: false });
    expect(merged.getManifest().images).toEqual([
      image('a.jpg', [car('c1')], true),
      image('b.jpg', [car('c3', { class: 'stock.loco' })]),
    ]);
  });

  it('adds an image whose filename the corpus archive does not hold, with its bytes', async () => {
    const corpus = await archive(manifest({ images: [image('a.jpg')] }), { 'a.jpg': [1] });
    const submission = await archive(
      manifest({ images: [image('a.jpg'), image('new.jpg', [car('c9')])] }),
      { 'a.jpg': [1], 'new.jpg': [7, 8, 9] },
    );

    const { archive: merged, report } = await mergeSubmission(corpus, submission);

    expect(report).toEqual({ added: ['new.jpg'], labelsChanged: [], unchanged: ['a.jpg'], layoutChanged: false });
    const reloaded = await R49Archive.load(await merged.export());
    expect(reloaded.getManifest().images).toEqual([image('a.jpg'), image('new.jpg', [car('c9')])]);
    expect(await reloaded.getImage('new.jpg')).toEqual(new Uint8Array([7, 8, 9]));
    expect(reloaded.imageMismatches()).toEqual([]);
  });

  it('keeps an image the submission leaves out, with its labels', async () => {
    const corpus = await archive(
      manifest({ images: [image('old.jpg', [car('c1')]), image('a.jpg')] }),
      { 'old.jpg': [5], 'a.jpg': [1] },
    );
    const submission = await archive(manifest({ images: [image('a.jpg')] }), { 'a.jpg': [1] });

    const { archive: merged, report } = await mergeSubmission(corpus, submission);

    expect(report).toEqual({ added: [], labelsChanged: [], unchanged: ['a.jpg'], layoutChanged: false });
    const reloaded = await R49Archive.load(await merged.export());
    expect(reloaded.getManifest().images).toEqual([image('old.jpg', [car('c1')]), image('a.jpg')]);
    expect(await reloaded.getImage('old.jpg')).toEqual(new Uint8Array([5]));
  });

  it('refuses an image whose filename the corpus holds with other bytes, and leaves the corpus as it was', async () => {
    const held = manifest({ images: [image('a.jpg'), image('b.jpg'), image('c.jpg')] });
    const corpus = await archive(held, { 'a.jpg': [1], 'b.jpg': [2], 'c.jpg': [3] });
    const submission = await archive(
      manifest({ images: [image('a.jpg', [car('c1')]), image('b.jpg'), image('c.jpg'), image('new.jpg')] }),
      { 'a.jpg': [1], 'b.jpg': [2, 0], 'c.jpg': [9], 'new.jpg': [4] },
    );

    let refused: unknown;
    try {
      await mergeSubmission(corpus, submission);
    } catch (err) {
      refused = err;
    }

    expect(refused instanceof MergeRefused).toBe(true);
    expect((refused as MergeRefused).refusals.map(r => r.filename)).toEqual(['b.jpg', 'c.jpg']);
    expect((refused as MergeRefused).message).toContain('b.jpg');
    expect(corpus.getManifest()).toEqual(held);
    expect(await corpus.getImage('new.jpg')).toBe(null);
  });

  it('replaces a layout that differs with the submission layout, and reports it', async () => {
    const corpus = await archive(manifest({ images: [image('a.jpg')] }), { 'a.jpg': [1] });
    const layout = {
      name: 'Test Layout',
      scale: 'HO',
      calibration: { points: [], camera_height_mm: 1500 },
      sensors: [{ id: 's1', x: 5, y: 6 }],
    };
    const submission = await archive(manifest({ layout, images: [image('a.jpg')] }), { 'a.jpg': [1] });

    const { archive: merged, report } = await mergeSubmission(corpus, submission);

    expect(report).toEqual({ added: [], labelsChanged: [], unchanged: ['a.jpg'], layoutChanged: true });
    expect(merged.getManifest().layout).toEqual(layout);
  });

  it('takes the archive id, camera and layout name from the submission without reporting a layout change', async () => {
    const corpus = await archive(
      manifest({ layout: { name: 'Old name', scale: 'HO', calibration: { points: [] }, sensors: [], tracks: [] } }),
      {},
    );
    const camera = { resolution: { width: 4000, height: 3000 }, model: 'Pi HQ' };
    const layout = { name: 'New name', description: 'Ceiling camera', scale: 'HO', calibration: { points: [] }, sensors: [] };
    const submission = await archive(manifest({ id: 'zYxWvUtSrQp', camera, layout }), {});

    const { archive: merged, report } = await mergeSubmission(corpus, submission);

    expect(report.layoutChanged).toBe(false);
    expect(merged.getManifest()).toEqual(manifest({ id: 'zYxWvUtSrQp', camera, layout }));
  });
});
