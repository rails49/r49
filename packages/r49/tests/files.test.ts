import { describe, it } from 'node:test';
import { expect } from '../../../scripts/test/expect.ts';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { R49Archive, R49Error, memoryFiles, type ArchiveFiles, type Image } from '../src/index.ts';
import { folderFiles } from '../src/folder.ts';

// One seam: an archive read from and written through its files. The files in
// most tests are a map in memory, wrapped to record each call and to reject a
// call when told to.

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const OTHER = new Uint8Array([0xff, 0xd8, 0x00, 0xff, 0xd9]);
const NEW = new Uint8Array([0xff, 0xd8, 0x01, 0xff, 0xd9]);

const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

function manifest(reference = 'ref.jpg'): Uint8Array {
  return json({
    version: 5,
    id: 'archive-id',
    layout: { scale: 'HO' },
    camera: { resolution: { width: 1920, height: 1080 } },
    reference,
  });
}

const car = { id: 'c1', class: 'stock', p0: { x: 1, y: 2 }, p1: { x: 3, y: 4 }, provenance: 'human' };

/**
 * A map's files that record each read, write and remove, and reject a call
 * named in `rejecting`.
 */
function recording(held: Record<string, Uint8Array> = {}, rejecting: string[] = []) {
  const reject = new Set(rejecting);
  const map = new Map(Object.entries(held));
  const inner = memoryFiles(map);
  const state = {
    map,
    calls: [] as string[],
    reads: [] as string[],
    /** Runs once, inside the next write or remove, as an edit made during a call. */
    during: undefined as (() => Promise<void> | void) | undefined,
    files: undefined as unknown as ArchiveFiles,
  };
  const record = async (call: string) => {
    const during = state.during;
    state.during = undefined;
    await during?.();
    if (reject.delete(call)) throw new Error(`rejected ${call}`);
    state.calls.push(call);
  };
  state.files = {
    list: () => inner.list(),
    read: async name => {
      state.reads.push(name);
      return await inner.read(name);
    },
    write: async (name, bytes) => {
      await record(`write ${name}`);
      await inner.write(name, bytes);
    },
    remove: async name => {
      await record(`remove ${name}`);
      await inner.remove(name);
    },
  };
  return state;
}

/** What is thrown, or a failure if nothing is. */
async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (err) {
    return err;
  }
  throw new Error('expected a throw');
}

const parsed = (bytes: Uint8Array | undefined) => JSON.parse(new TextDecoder().decode(bytes));

describe('an archive held in memory', () => {
  it('is read, changed and written back through the same files', async () => {
    const map = new Map([
      ['manifest.json', manifest()],
      ['ref.jpg', JPEG],
      ['images/a.jpg', JPEG],
      ['images/a.jpg.json', json({ labels: [car] })],
      ['sensors.json', json({ sensors: [{ id: 's1', x: 1, y: 2 }] })],
    ]);
    const archive = await R49Archive.load(memoryFiles(map));
    expect(archive.getImages().map(i => [i.filename, i.labels.length])).toEqual([
      ['images/a.jpg', 1],
      ['ref.jpg', 0],
    ]);
    expect(archive.getSensors()).toEqual([{ id: 's1', x: 1, y: 2 }]);
    archive.getImages()[1].labeled_complete = true;
    await archive.addImage('images/shots/c.jpg', OTHER);
    archive.removeImage('images/a.jpg');

    await archive.save();

    expect([...map.keys()].sort()).toEqual([
      'images/shots/c.jpg',
      'manifest.json',
      'ref.jpg',
      'ref.jpg.json',
      'sensors.json',
    ]);
    expect(parsed(map.get('ref.jpg.json'))).toEqual({ labeled_complete: true });
    const reread = await R49Archive.load(memoryFiles(map));
    expect(reread.getImages().map(i => [i.filename, i.labeled_complete])).toEqual([
      ['images/shots/c.jpg', false],
      ['ref.jpg', true],
    ]);
    expect(reread.imageMismatches()).toEqual([]);
  });

  it('is written whole by a new archive given a manifest and sensors', async () => {
    const map = new Map<string, Uint8Array>();
    const archive = new R49Archive(memoryFiles(map));
    archive.setManifest(parsed(manifest()));
    archive.setSensors([{ id: 's1', x: 1, y: 2 }]);
    await archive.addImage('ref.jpg', JPEG);
    await archive.save();
    expect([...map.keys()]).toEqual(['ref.jpg', 'sensors.json', 'manifest.json']);
    expect(parsed(map.get('manifest.json')).reference).toBe('ref.jpg');
    expect(parsed(map.get('sensors.json'))).toEqual({ sensors: [{ id: 's1', x: 1, y: 2 }] });
  });
});

describe('reading', () => {
  it('refuses files with no manifest', async () => {
    const err = await thrown(() => R49Archive.load(memoryFiles(new Map([['ref.jpg', JPEG]]))));
    expect((err as R49Error).rule).toBe('archive/no-manifest');
  });

  it('refuses a manifest, a label file or a sensors file that breaks a format rule', async () => {
    const broken = [
      { 'manifest.json': new TextEncoder().encode('{') },
      { 'manifest.json': manifest(), 'ref.jpg': JPEG, 'ref.jpg.json': new TextEncoder().encode('{') },
      { 'manifest.json': manifest(), 'sensors.json': new TextEncoder().encode('{') },
    ];
    for (const held of broken) {
      const files = memoryFiles(new Map(Object.entries(held)));
      expect(((await thrown(() => R49Archive.load(files))) as R49Error).rule).toBe('manifest/not-json');
    }
  });

  it('refuses a version 4 manifest', async () => {
    const v4 = json({ version: 4, id: 'x', layout: { scale: 'HO' }, camera: { resolution: { width: 1, height: 1 } }, images: [] });
    const err = await thrown(() => R49Archive.load(memoryFiles(new Map([['manifest.json', v4]]))));
    expect((err as R49Error).rule).toBe('manifest/version');
  });

  it('reads no label file beside no image', async () => {
    const files = recording({ 'manifest.json': manifest(), 'ref.jpg': JPEG, 'images/gone.jpg.json': json({}) });
    const archive = await R49Archive.load(files.files);
    expect(files.reads).toEqual(['manifest.json']);
    expect(archive.imageMismatches()).toEqual([{ rule: 'images/orphan', filename: 'images/gone.jpg.json' }]);
  });

  it('passes on what the files throw, which is no R49Error', async () => {
    const failing: ArchiveFiles = { ...memoryFiles(), read: async () => { throw new Error('disk'); } };
    expect((await thrown(() => R49Archive.load(failing))) instanceof R49Error).toBe(false);
  });

  it('reads nothing for a name that leaves the archive or has no file at its path', async () => {
    const files = recording({ 'manifest.json': manifest(), x: JPEG });
    const archive = await R49Archive.load(files.files);
    files.reads.length = 0;
    for (const name of ['../x', '/x', '', './manifest.json', 'images/']) {
      expect(await archive.getImage(name)).toBe(null);
    }
    expect(files.reads).toEqual([]);
  });

  it('ignores a dot path: lists none, reads none, and keeps a manifest naming one', async () => {
    const files = recording({
      'manifest.json': manifest('.a.jpg'),
      '.a.jpg': JPEG,
      '.git/config': JPEG,
      'images/.DS_Store': JPEG,
    });
    const archive = await R49Archive.load(files.files);
    files.reads.length = 0;
    for (const name of ['.git/config', 'images/.DS_Store', '.a.jpg']) {
      expect(await archive.getImage(name)).toBe(null);
    }
    expect(files.reads).toEqual([]);
    expect(archive.listEntries()).toEqual(['manifest.json']);
    expect(archive.getImages()).toEqual([]);
    expect(archive.imageMismatches()).toEqual([{ rule: 'images/missing', filename: '.a.jpg' }]);
  });

  it('returns an added image without reading, and does not read a removed one', async () => {
    const files = recording({ 'manifest.json': manifest(), 'ref.jpg': JPEG });
    const archive = await R49Archive.load(files.files);
    files.reads.length = 0;
    await archive.addImage('images/b.jpg', OTHER);
    expect(await archive.getImage('images/b.jpg')).toEqual(OTHER);
    archive.removeImage('ref.jpg');
    expect(await archive.getImage('ref.jpg')).toBe(null);
    expect(files.reads).toEqual([]);
    expect(archive.listEntries()).toEqual(['images/b.jpg', 'manifest.json']);
  });

  it('holds a name removed and added again as the new bytes', async () => {
    const archive = await R49Archive.load(memoryFiles(new Map([['manifest.json', manifest()], ['ref.jpg', JPEG]])));
    archive.removeImage('ref.jpg');
    await archive.addImage('ref.jpg', OTHER);
    expect(await archive.getImage('ref.jpg')).toEqual(OTHER);
  });
});

describe('adding an image', () => {
  const empty = () => R49Archive.load(memoryFiles(new Map([['manifest.json', manifest()]])));

  it('refuses a name the format refuses', async () => {
    const archive = await empty();
    for (const name of ['./a.jpg', 'images/./b.jpg', 'images//b.jpg', 'images/']) {
      expect(((await thrown(() => archive.addImage(name, JPEG))) as R49Error).rule).toBe('manifest/filename');
    }
    expect(archive.getImages()).toEqual([]);
  });

  it('refuses a dot path, which an archive ignores, with no rule id', async () => {
    const archive = await empty();
    for (const name of ['.a.jpg', 'images/.a.jpg']) {
      const err = await thrown(() => archive.addImage(name, JPEG));
      expect(err instanceof Error && !(err instanceof R49Error)).toBe(true);
    }
    expect(archive.getImages()).toEqual([]);
  });

  it('takes an ArrayBuffer or a Blob as well as bytes', async () => {
    const archive = await empty();
    await archive.addImage('images/a.jpg', JPEG.slice().buffer);
    await archive.addImage('images/b.jpg', new Blob([JPEG]));
    expect(await archive.getImage('images/a.jpg')).toEqual(JPEG);
    expect(await archive.getImage('images/b.jpg')).toEqual(JPEG);
  });
});

describe('save', () => {
  /** An archive of the reference image and `names` under images/, each with a label file. */
  const start = async (...names: string[]) => {
    const held: Record<string, Uint8Array> = {
      'manifest.json': manifest(),
      'ref.jpg': JPEG,
      'sensors.json': json({ sensors: [{ id: 's1', x: 1, y: 2 }, { id: 's2', x: 3, y: 4 }] }),
    };
    for (const name of names) {
      held[name] = JPEG;
      held[`${name}.json`] = json({ labeled_complete: true, labels: [car] });
    }
    const files = recording(held);
    return { files, archive: await R49Archive.load(files.files) };
  };

  it('throws with no manifest', async () => {
    await thrown(() => new R49Archive(memoryFiles()).save());
  });

  it('writes nothing when nothing changed', async () => {
    const { files, archive } = await start('images/a.jpg', 'images/b.jpg');
    await archive.save();
    expect(files.calls).toEqual([]);
  });

  it('after one label changes, writes that image\'s label file and no other file', async () => {
    const { files, archive } = await start('images/a.jpg', 'images/b.jpg');
    archive.getImages()[1].labels[0].p1 = { x: 30, y: 40 };

    await archive.save();

    expect(files.calls).toEqual(['write images/b.jpg.json']);
    expect(parsed(files.map.get('images/b.jpg.json')).labels[0].p1).toEqual({ x: 30, y: 40 });
  });

  it('after a sensor moves, writes sensors.json and no other file', async () => {
    const { files, archive } = await start('images/a.jpg');
    archive.getSensors()[1].x = 30;

    await archive.save();

    expect(files.calls).toEqual(['write sensors.json']);
    expect(parsed(files.map.get('sensors.json')).sensors[1]).toEqual({ id: 's2', x: 30, y: 4 });
  });

  it('after the layout changes, writes manifest.json and no other file', async () => {
    const { files, archive } = await start('images/a.jpg');
    archive.getManifest().layout.name = 'west';
    await archive.save();
    expect(files.calls).toEqual(['write manifest.json']);
  });

  /** The calibration in the manifest written after an edit to the layout name. */
  const calibrationWritten = async (calibration: unknown, edit: (archive: R49Archive) => void = () => {}) => {
    const held = parsed(manifest());
    held.layout.calibration = calibration;
    const files = recording({ 'manifest.json': json(held) });
    const archive = await R49Archive.load(files.files);
    edit(archive);
    archive.getManifest().layout.name = 'west';
    await archive.save();
    expect(files.calls).toEqual(['write manifest.json']);
    return { layout: parsed(files.map.get('manifest.json')).layout, archive };
  };

  it('writes no calibration when it holds no points and no height, and still returns the default', async () => {
    for (const calibration of [undefined, {}, { points: [] }]) {
      const { layout, archive } = await calibrationWritten(calibration);
      expect(layout).toEqual({ scale: 'HO', name: 'west' });
      expect(archive.getManifest().layout.calibration).toEqual({ points: [] });
    }
  });

  it('writes no calibration once its only height is set to undefined', async () => {
    const { layout } = await calibrationWritten({ camera_height_mm: 1000 }, archive => {
      archive.getManifest().layout.calibration.camera_height_mm = undefined;
    });
    expect(layout).toEqual({ scale: 'HO', name: 'west' });
  });

  it('writes a calibration with a height and no points as the height only', async () => {
    for (const height of [{ camera_height_mm: 1000 }, { reference_height_mm: 0 }]) {
      const { layout, archive } = await calibrationWritten(height);
      expect(layout.calibration).toEqual(height);
      expect(archive.getManifest().layout.calibration).toEqual({ points: [], ...height });
    }
  });

  it('writes a calibration with points whole', async () => {
    const calibration = {
      points: [{ px: { x: 1, y: 2 }, world: { x: 3, y: 4, z: 5 } }],
      camera_height_mm: 1000,
    };
    expect((await calibrationWritten(calibration)).layout.calibration).toEqual(calibration);
  });

  /** The label file written for ref.jpg, which held `label`, after an edit to the image. */
  const labelFileWritten = async (label: unknown, edit: (image: Image) => void) => {
    const files = recording({ 'manifest.json': manifest(), 'ref.jpg': JPEG, 'ref.jpg.json': json(label) });
    const archive = await R49Archive.load(files.files);
    edit(archive.getImages()[0]);
    await archive.save();
    expect(files.calls).toEqual(['write ref.jpg.json']);
    return { file: parsed(files.map.get('ref.jpg.json')), files, archive };
  };

  it('writes a checked point added to an empty label file as `checked` only, and still returns the defaults', async () => {
    for (const label of [{}, { labeled_complete: false, labels: [] }]) {
      const { file, archive } = await labelFileWritten(label, image => {
        image.checked = [{ x: 1, y: 1 }];
      });
      expect(file).toEqual({ checked: [{ x: 1, y: 1 }] });
      expect(archive.getImages()).toEqual([
        { filename: 'ref.jpg', labeled_complete: false, labels: [], checked: [{ x: 1, y: 1 }] },
      ]);
    }
  });

  it('writes an image labeled complete with no labels as `labeled_complete` only', async () => {
    const { file } = await labelFileWritten({}, image => {
      image.labeled_complete = true;
    });
    expect(file).toEqual({ labeled_complete: true });
  });

  it('writes {} once the labels of a label file are all removed, which reads as no labels', async () => {
    const { file, files } = await labelFileWritten({ labels: [car] }, image => {
      image.labels.pop();
    });
    expect(file).toEqual({});
    const reread = await R49Archive.load(files.files);
    expect(reread.getImages()).toEqual([{ filename: 'ref.jpg', labeled_complete: false, labels: [] }]);
  });

  it('writes a default key deleted from a live object as absent', async () => {
    for (const edit of [
      (layout: Record<string, unknown>) => delete layout.calibration,
      (layout: Record<string, unknown>) => delete (layout.calibration as Record<string, unknown>).points,
    ]) {
      const { layout } = await calibrationWritten(undefined, archive => {
        edit(archive.getManifest().layout as Record<string, unknown>);
      });
      expect(layout).toEqual({ scale: 'HO', name: 'west' });
    }
    const { file } = await labelFileWritten({ labels: [car] }, image => {
      delete (image as Record<string, unknown>).labels;
    });
    expect(file).toEqual({});
  });

  it('gives an image with no label file none when its labels are deleted', async () => {
    const files = recording({ 'manifest.json': manifest(), 'ref.jpg': JPEG });
    const archive = await R49Archive.load(files.files);
    delete (archive.getImages()[0] as Record<string, unknown>).labels;
    await archive.save();
    expect(files.calls).toEqual([]);
  });

  it('writes nothing when nothing changed, whether the defaults are absent or explicit', async () => {
    const explicit = parsed(manifest());
    explicit.layout.calibration = { points: [] };
    const archives = [
      { 'manifest.json': manifest(), 'ref.jpg': JPEG, 'ref.jpg.json': json({}) },
      { 'manifest.json': json(explicit), 'ref.jpg': JPEG, 'ref.jpg.json': json({ labeled_complete: false, labels: [] }) },
    ];
    for (const held of archives) {
      const files = recording(held);
      await (await R49Archive.load(files.files)).save();
      expect(files.calls).toEqual([]);
    }
  });

  it('removes sensors.json when no sensor is left', async () => {
    const { files, archive } = await start();
    archive.setSensors([]);
    await archive.save();
    expect(files.calls).toEqual(['remove sensors.json']);
  });

  it('gives an added image a label file only once it has a label', async () => {
    const { files, archive } = await start();
    await archive.addImage('images/a.jpg', OTHER);
    await archive.save();
    expect(files.calls).toEqual(['write images/a.jpg']);
    files.calls.length = 0;

    archive.getImages()[0].checked = [{ x: 1, y: 1 }];
    await archive.save();
    expect(files.calls).toEqual(['write images/a.jpg.json']);
  });

  it('writes images, then label files, then sensors.json, then the manifest, then removals', async () => {
    const { files, archive } = await start('images/a.jpg', 'images/b.jpg');
    await archive.addImage('images/c.jpg', OTHER);
    await archive.addImage('images/d.jpg', NEW);
    archive.getImages().find(i => i.filename === 'images/c.jpg')!.labeled_complete = true;
    archive.getSensors().pop();
    archive.getManifest().layout.name = 'west';
    archive.removeImage('images/a.jpg');
    archive.removeImage('images/b.jpg');

    await archive.save();

    expect(files.calls).toEqual([
      'write images/c.jpg',
      'write images/d.jpg',
      'write images/c.jpg.json',
      'write sensors.json',
      'write manifest.json',
      'remove images/a.jpg',
      'remove images/a.jpg.json',
      'remove images/b.jpg',
      'remove images/b.jpg.json',
    ]);
    expect(files.map.get('images/c.jpg')).toEqual(OTHER);
  });

  it('removes an orphan removed here', async () => {
    const files = recording({ 'manifest.json': manifest(), 'stray.jpg': JPEG });
    const archive = await R49Archive.load(files.files);
    archive.removeImage('stray.jpg');
    await archive.save();
    expect(files.calls).toEqual(['remove stray.jpg']);
  });

  it('writes nothing on a second call with no edits', async () => {
    const { files, archive } = await start('images/a.jpg');
    await archive.addImage('images/b.jpg', OTHER);
    archive.removeImage('images/a.jpg');
    await archive.save();
    files.calls.length = 0;

    await archive.save();

    expect(files.calls).toEqual([]);
  });

  it('writes a name removed and added again with the new bytes, and does not remove it', async () => {
    const { files, archive } = await start('images/a.jpg');
    archive.removeImage('images/a.jpg');
    await archive.addImage('images/a.jpg', OTHER);

    await archive.save();

    expect(files.calls).toEqual(['write images/a.jpg', 'write images/a.jpg.json']);
    expect(files.map.get('images/a.jpg')).toEqual(OTHER);
    expect(parsed(files.map.get('images/a.jpg.json'))).toEqual({});
  });

  it('writes no label file after a rejected image write, and the next call writes both', async () => {
    const files = recording({ 'manifest.json': manifest() }, ['write images/a.jpg']);
    const archive = await R49Archive.load(files.files);
    await archive.addImage('images/a.jpg', OTHER);
    archive.getImages()[0].labeled_complete = true;

    await thrown(() => archive.save());

    expect(files.calls).toEqual([]);
    expect(await archive.getImage('images/a.jpg')).toEqual(OTHER);
    await archive.save();
    expect(files.calls).toEqual(['write images/a.jpg', 'write images/a.jpg.json']);
  });

  it('does not write again what a call wrote before a write was rejected', async () => {
    const files = recording({ 'manifest.json': manifest() }, ['write images/b.jpg']);
    const archive = await R49Archive.load(files.files);
    await archive.addImage('images/a.jpg', OTHER);
    await archive.addImage('images/b.jpg', NEW);
    await thrown(() => archive.save());
    files.calls.length = 0;
    await archive.save();
    expect(files.calls).toEqual(['write images/b.jpg']);
  });

  it('retries a rejected label file write on the next call', async () => {
    const { files, archive } = await start('images/a.jpg');
    const rejecting = recording(Object.fromEntries(files.map), ['write images/a.jpg.json']);
    const again = await R49Archive.load(rejecting.files);
    again.getImages()[0].labeled_complete = false;
    await thrown(() => again.save());
    await again.save();
    expect(rejecting.calls).toEqual(['write images/a.jpg.json']);
    expect(archive).not.toBeNull();
  });

  it('retries a rejected remove on the next call', async () => {
    const files = recording({ 'manifest.json': manifest(), 'images/a.jpg': JPEG }, ['remove images/a.jpg']);
    const archive = await R49Archive.load(files.files);
    archive.removeImage('images/a.jpg');
    await thrown(() => archive.save());
    files.calls.length = 0;
    await archive.save();
    expect(files.calls).toEqual(['remove images/a.jpg']);
  });

  it('removes on a later call an image an earlier call wrote', async () => {
    const { files, archive } = await start();
    await archive.addImage('images/a.jpg', OTHER);
    await archive.save();
    files.calls.length = 0;
    archive.removeImage('images/a.jpg');
    await archive.save();
    expect(files.calls).toEqual(['remove images/a.jpg']);
  });

  it('leaves an image added during a call for the next call', async () => {
    const { files, archive } = await start();
    await archive.addImage('images/a.jpg', OTHER);
    files.during = () => archive.addImage('images/late.jpg', NEW);

    await archive.save();

    expect(files.calls).toEqual(['write images/a.jpg']);
    files.calls.length = 0;
    await archive.save();
    expect(files.calls).toEqual(['write images/late.jpg']);
    expect(files.map.get('images/late.jpg')).toEqual(NEW);
  });

  it('keeps for the next call new bytes added under a name while it was being written', async () => {
    const { files, archive } = await start();
    await archive.addImage('images/a.jpg', OTHER);
    files.during = () => archive.addImage('images/a.jpg', NEW);

    await archive.save();

    expect(files.map.get('images/a.jpg')).toEqual(OTHER);
    await archive.save();
    expect(files.map.get('images/a.jpg')).toEqual(NEW);
  });

  it('removes on the next call an image removed during a call that wrote it', async () => {
    const { files, archive } = await start();
    await archive.addImage('images/a.jpg', OTHER);
    files.during = () => archive.removeImage('images/a.jpg');

    await archive.save();

    expect(files.calls).toEqual(['write images/a.jpg']);
    files.calls.length = 0;
    await archive.save();
    expect(files.calls).toEqual(['remove images/a.jpg']);
  });

  it('holds no written image, and getImage reads it', async () => {
    const { files, archive } = await start();
    await archive.addImage('images/a.jpg', OTHER);
    await archive.save();
    files.reads.length = 0;
    expect(await archive.getImage('images/a.jpg')).toEqual(OTHER);
    expect(files.reads).toEqual(['images/a.jpg']);
  });

  it('never removes a dot path, which the archive ignores', async () => {
    const files = recording({ 'manifest.json': manifest(), '.git/config': JPEG });
    const archive = await R49Archive.load(files.files);
    archive.removeImage('.git/config');
    await archive.save();
    expect(files.calls).toEqual([]);
  });

  it('never removes the manifest', async () => {
    const files = recording({ 'manifest.json': manifest() });
    const archive = await R49Archive.load(files.files);
    archive.removeImage('manifest.json');
    await archive.save();
    expect(files.calls).toEqual([]);
  });
});

describe('save refuses what load would refuse', () => {
  /** An archive with sensors on block S1, a label file and an image to remove. */
  const start = async () => {
    const files = recording({
      'manifest.json': manifest(),
      'ref.jpg': JPEG,
      'images/a.jpg': JPEG,
      'images/a.jpg.json': json({ labels: [car] }),
      'images/old.jpg': JPEG,
      'sensors.json': json({
        sensors: [{ id: 'S1.A', x: 1, y: 2 }, { id: 'S1.B', x: 3, y: 4 }],
        blocks: [{ name: 'S1' }],
      }),
    });
    return { files, archive: await R49Archive.load(files.files) };
  };

  const sensorA = { id: 'S1.A', x: 1, y: 2 };
  const imageA = (archive: R49Archive) => archive.getImages().find(i => i.filename === 'images/a.jpg')!;

  const refusals: { edit: string; rule: string; make: (a: R49Archive) => void; undo: (a: R49Archive) => void }[] = [
    {
      edit: 'a block whose sensor is removed',
      rule: 'manifest/block',
      make: a => a.getSensors().shift(),
      undo: a => a.getSensors().unshift(sensorA),
    },
    {
      edit: 'a second sensor with the same id',
      rule: 'manifest/duplicate-id',
      make: a => a.getSensors().push(sensorA),
      undo: a => a.getSensors().pop(),
    },
    {
      edit: 'a block with no sensors left',
      rule: 'manifest/block',
      make: a => a.getSensors().splice(0),
      undo: a => a.getSensors().push(sensorA, { id: 'S1.B', x: 3, y: 4 }),
    },
    {
      edit: 'a sensor at NaN',
      rule: 'manifest/schema',
      make: a => { a.getSensors()[0].x = NaN; },
      undo: a => { a.getSensors()[0].x = 1; },
    },
    {
      edit: 'a malformed label',
      rule: 'manifest/provenance',
      make: a => imageA(a).labels.push({ ...car, id: 'c2', provenance: 'guessed' } as never),
      undo: a => imageA(a).labels.pop(),
    },
    {
      edit: 'labels set to null',
      rule: 'manifest/schema',
      make: a => { imageA(a).labels = null as never; },
      undo: a => { imageA(a).labels = []; },
    },
    {
      edit: 'an unknown scale',
      rule: 'manifest/schema',
      make: a => { a.getManifest().layout.scale = 'XX' as never; },
      undo: a => { a.getManifest().layout.scale = 'HO'; },
    },
    {
      edit: 'a deleted layout',
      rule: 'manifest/schema',
      make: a => { delete (a.getManifest() as Record<string, unknown>).layout; },
      undo: a => { a.getManifest().layout = { scale: 'HO', calibration: { points: [] } }; },
    },
    {
      edit: 'a reference that is not at the root',
      rule: 'manifest/filename',
      make: a => { a.getManifest().reference = 'images/a.jpg'; },
      undo: a => { a.getManifest().reference = 'ref.jpg'; },
    },
    {
      edit: 'another version',
      rule: 'manifest/version',
      make: a => { a.getManifest().version = 4 as never; },
      undo: a => { a.getManifest().version = 5; },
    },
  ];

  for (const { edit, rule, make, undo } of refusals) {
    it(`refuses ${edit} as ${rule} before any write, and writes every change once it is corrected`, async () => {
      const { files, archive } = await start();
      await archive.addImage('images/new.jpg', NEW);
      archive.getImages().find(i => i.filename === 'ref.jpg')!.labeled_complete = true;
      archive.removeImage('images/old.jpg');
      make(archive);

      const err = await thrown(() => archive.save());

      expect(err instanceof R49Error).toBe(true);
      expect((err as R49Error).rule).toBe(rule);
      expect(files.calls).toEqual([]);

      undo(archive);
      await archive.save();

      expect(files.map.get('images/new.jpg')).toEqual(NEW);
      expect(parsed(files.map.get('ref.jpg.json'))).toEqual({ labeled_complete: true });
      expect(files.map.has('images/old.jpg')).toBe(false);
      const reread = await R49Archive.load(files.files);
      expect(reread.getBlocks()).toEqual([{ name: 'S1' }]);
    });
  }

  it('removes sensors.json once no sensor and no block is left', async () => {
    const { files, archive } = await start();
    archive.getSensors().splice(0);
    archive.getBlocks().splice(0);
    await archive.save();
    expect(files.calls).toEqual(['remove sensors.json']);
  });
});

describe('a folder on disk', () => {
  const folder = async () => await mkdtemp(join(tmpdir(), 'r49-folder-'));

  it('is read, changed and written back, with nothing left beside the files', async () => {
    const root = await folder();
    try {
      await mkdir(join(root, 'images', 'shots'), { recursive: true });
      await writeFile(join(root, 'manifest.json'), manifest());
      await writeFile(join(root, 'ref.jpg'), JPEG);
      await writeFile(join(root, 'images', 'shots', 'a.jpg'), JPEG);
      await writeFile(join(root, 'images', 'shots', 'a.jpg.json'), json({ labels: [car] }));
      const archive = await R49Archive.load(folderFiles(root));
      expect(await archive.getImage('images/shots/a.jpg')).toEqual(JPEG);
      await archive.addImage('images/more/b.jpg', OTHER);
      archive.getImages().find(i => i.filename === 'images/more/b.jpg')!.labeled_complete = true;
      archive.removeImage('images/shots/a.jpg');

      await archive.save();

      expect(new Uint8Array(await readFile(join(root, 'images', 'more', 'b.jpg')))).toEqual(OTHER);
      expect((await readdir(root, { recursive: true })).sort()).toEqual([
        'images',
        'images/more',
        'images/more/b.jpg',
        'images/more/b.jpg.json',
        'images/shots',
        'manifest.json',
        'ref.jpg',
      ]);
      const reread = await R49Archive.load(folderFiles(root));
      expect(reread.getImages().map(i => [i.filename, i.labeled_complete])).toEqual([
        ['images/more/b.jpg', true],
        ['ref.jpg', false],
      ]);
      expect(reread.imageMismatches()).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reads a link to a file as that file, and leaves out a link to a folder and a broken link', async () => {
    const root = await folder();
    try {
      const archive = join(root, 'layout.r49');
      await mkdir(join(root, 'elsewhere', 'shots'), { recursive: true });
      await mkdir(join(archive, 'images'), { recursive: true });
      await writeFile(join(root, 'elsewhere', 'ref.jpg'), JPEG);
      await writeFile(join(root, 'elsewhere', 'b.jpg'), OTHER);
      await writeFile(join(root, 'elsewhere', 'shots', 'c.jpg'), JPEG);
      await writeFile(join(archive, 'manifest.json'), manifest());
      await symlink(join('..', 'elsewhere', 'ref.jpg'), join(archive, 'ref.jpg'));
      await symlink(join('..', '..', 'elsewhere', 'b.jpg'), join(archive, 'images', 'b.jpg'));
      await symlink(join('..', '..', 'elsewhere', 'shots'), join(archive, 'images', 'shots'));
      await symlink(join('..', '..', 'elsewhere', 'absent.jpg'), join(archive, 'images', 'broken.jpg'));

      const read = await R49Archive.load(folderFiles(archive));

      expect(read.listEntries()).toEqual(['images/b.jpg', 'manifest.json', 'ref.jpg']);
      expect(read.getImages().map(i => i.filename)).toEqual(['images/b.jpg', 'ref.jpg']);
      expect(await read.getImage('images/b.jpg')).toEqual(OTHER);
      expect(read.imageMismatches()).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses a path that is a file, not a folder, as having no manifest', async () => {
    const root = await folder();
    try {
      await writeFile(join(root, 'layout.r49'), manifest());
      const err = await thrown(() => R49Archive.load(folderFiles(join(root, 'layout.r49'))));
      expect((err as R49Error).rule).toBe('archive/no-manifest');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
