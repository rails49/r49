import { describe, it } from 'node:test';
import { expect } from '../../../scripts/test/expect.ts';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { R49Archive, R49Error, memoryFiles, type ArchiveFiles } from '../src/index.ts';
import { folderFiles } from '../src/folder.ts';

// One seam: an archive read from and written through its files. The files in
// most tests are a map in memory, wrapped to record each call and to reject a
// call when told to.

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const OTHER = new Uint8Array([0xff, 0xd8, 0x00, 0xff, 0xd9]);
const NEW = new Uint8Array([0xff, 0xd8, 0x01, 0xff, 0xd9]);

function manifest(...filenames: string[]): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify({
      version: 4,
      id: 'archive-id',
      layout: { scale: 'HO' },
      camera: { resolution: { width: 1920, height: 1080 } },
      images: filenames.map(filename => ({ filename })),
    }),
  );
}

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

const filenames = (bytes: Uint8Array | undefined) =>
  JSON.parse(new TextDecoder().decode(bytes)).images.map((i: { filename: string }) => i.filename);

describe('an archive held in memory', () => {
  it('is read, changed and written back through the same files', async () => {
    const map = new Map([
      ['manifest.json', manifest('a.jpg', 'b.jpg')],
      ['a.jpg', JPEG],
      ['b.jpg', JPEG],
    ]);
    const archive = await R49Archive.load(memoryFiles(map));
    archive.getManifest().images[0].labeled_complete = true;
    await archive.addImage('shots/c.jpg', OTHER);
    archive.removeImage('b.jpg');

    await archive.save();

    expect([...map.keys()].sort()).toEqual(['a.jpg', 'manifest.json', 'shots/c.jpg']);
    expect(map.get('shots/c.jpg')).toEqual(OTHER);
    const reread = await R49Archive.load(memoryFiles(map));
    expect(reread.getManifest().images.map(i => [i.filename, i.labeled_complete])).toEqual([
      ['a.jpg', true],
      ['shots/c.jpg', false],
    ]);
    expect(reread.imageMismatches()).toEqual([]);
  });

  it('is written whole by a new archive given a manifest', async () => {
    const map = new Map<string, Uint8Array>();
    const archive = new R49Archive(memoryFiles(map));
    archive.setManifest(JSON.parse(new TextDecoder().decode(manifest())));
    await archive.addImage('a.jpg', JPEG);
    await archive.save();
    expect([...map.keys()]).toEqual(['a.jpg', 'manifest.json']);
    expect(filenames(map.get('manifest.json'))).toEqual(['a.jpg']);
  });
});

describe('reading', () => {
  it('refuses files with no manifest', async () => {
    const err = await thrown(() => R49Archive.load(memoryFiles(new Map([['a.jpg', JPEG]]))));
    expect((err as R49Error).rule).toBe('archive/no-manifest');
  });

  it('refuses a manifest that breaks a format rule', async () => {
    const files = memoryFiles(new Map([['manifest.json', new TextEncoder().encode('{')]]));
    expect(((await thrown(() => R49Archive.load(files))) as R49Error).rule).toBe('manifest/not-json');
  });

  it('passes on what the files throw, which is no R49Error', async () => {
    const failing: ArchiveFiles = { ...memoryFiles(), read: async () => { throw new Error('disk'); } };
    expect((await thrown(() => R49Archive.load(failing))) instanceof R49Error).toBe(false);
  });

  it('reads nothing for a name that leaves the archive or has no file at its path', async () => {
    const files = recording({ 'manifest.json': manifest(), x: JPEG });
    const archive = await R49Archive.load(files.files);
    files.reads.length = 0;
    for (const name of ['../x', '/x', '', './manifest.json', 'shots/']) {
      expect(await archive.getImage(name)).toBe(null);
    }
    expect(files.reads).toEqual([]);
  });

  it('ignores a dot path: lists none, reads none, and keeps a manifest naming one', async () => {
    const files = recording({
      'manifest.json': manifest('.a.jpg'),
      '.a.jpg': JPEG,
      '.git/config': JPEG,
      'shots/.DS_Store': JPEG,
    });
    const archive = await R49Archive.load(files.files);
    files.reads.length = 0;
    for (const name of ['.git/config', 'shots/.DS_Store', '.a.jpg']) {
      expect(await archive.getImage(name)).toBe(null);
    }
    expect(files.reads).toEqual([]);
    expect(archive.listEntries()).toEqual(['manifest.json']);
    expect(archive.getManifest().images[0].filename).toBe('.a.jpg');
    expect(archive.imageMismatches()).toEqual([{ rule: 'images/missing', filename: '.a.jpg' }]);
  });

  it('returns an added image without reading, and does not read a removed one', async () => {
    const files = recording({ 'manifest.json': manifest('a.jpg'), 'a.jpg': JPEG });
    const archive = await R49Archive.load(files.files);
    files.reads.length = 0;
    await archive.addImage('b.jpg', OTHER);
    expect(await archive.getImage('b.jpg')).toEqual(OTHER);
    archive.removeImage('a.jpg');
    expect(await archive.getImage('a.jpg')).toBe(null);
    expect(files.reads).toEqual([]);
    expect(archive.listEntries()).toEqual(['b.jpg', 'manifest.json']);
  });

  it('holds a name removed and added again as the new bytes', async () => {
    const archive = await R49Archive.load(memoryFiles(new Map([['manifest.json', manifest('a.jpg')], ['a.jpg', JPEG]])));
    archive.removeImage('a.jpg');
    await archive.addImage('a.jpg', OTHER);
    expect(await archive.getImage('a.jpg')).toEqual(OTHER);
  });
});

describe('adding an image', () => {
  const empty = () => R49Archive.load(memoryFiles(new Map([['manifest.json', manifest()]])));

  it('refuses a name the format refuses', async () => {
    const archive = await empty();
    for (const name of ['./a.jpg', 'a/./b.jpg', 'a//b.jpg', 'a/']) {
      expect(((await thrown(() => archive.addImage(name, JPEG))) as R49Error).rule).toBe('manifest/filename');
    }
    expect(archive.getManifest().images).toEqual([]);
  });

  it('refuses a dot path, which an archive ignores', async () => {
    const archive = await empty();
    for (const name of ['.a.jpg', 'shots/.a.jpg']) {
      expect(((await thrown(() => archive.addImage(name, JPEG))) as R49Error).rule).toBe('images/missing');
    }
    expect(archive.getManifest().images).toEqual([]);
  });

  it('takes an ArrayBuffer or a Blob as well as bytes', async () => {
    const archive = await empty();
    await archive.addImage('a.jpg', JPEG.slice().buffer);
    await archive.addImage('b.jpg', new Blob([JPEG]));
    expect(await archive.getImage('a.jpg')).toEqual(JPEG);
    expect(await archive.getImage('b.jpg')).toEqual(JPEG);
  });
});

describe('save', () => {
  const start = async (...names: string[]) => {
    const files = recording({ 'manifest.json': manifest(...names), ...Object.fromEntries(names.map(name => [name, JPEG])) });
    return { files, archive: await R49Archive.load(files.files) };
  };

  it('throws with no manifest', async () => {
    await thrown(() => new R49Archive(memoryFiles()).save());
  });

  it('writes images, then the manifest, then removals', async () => {
    const { files, archive } = await start('a.jpg', 'b.jpg');
    await archive.addImage('c.jpg', OTHER);
    await archive.addImage('d.jpg', NEW);
    archive.removeImage('a.jpg');
    archive.removeImage('b.jpg');

    await archive.save();

    expect(files.calls).toEqual(['write c.jpg', 'write d.jpg', 'write manifest.json', 'remove a.jpg', 'remove b.jpg']);
    expect(files.map.get('c.jpg')).toEqual(OTHER);
    expect(filenames(files.map.get('manifest.json'))).toEqual(['c.jpg', 'd.jpg']);
  });

  it('removes an orphan removed here', async () => {
    const files = recording({ 'manifest.json': manifest(), 'stray.jpg': JPEG });
    const archive = await R49Archive.load(files.files);
    archive.removeImage('stray.jpg');
    await archive.save();
    expect(files.calls).toEqual(['write manifest.json', 'remove stray.jpg']);
  });

  it('writes only the manifest on a second call with no edits', async () => {
    const { files, archive } = await start('a.jpg');
    await archive.addImage('b.jpg', OTHER);
    archive.removeImage('a.jpg');
    await archive.save();
    files.calls.length = 0;

    await archive.save();

    expect(files.calls).toEqual(['write manifest.json']);
  });

  it('writes a name removed and added again with the new bytes, and does not remove it', async () => {
    const { files, archive } = await start('a.jpg');
    archive.removeImage('a.jpg');
    await archive.addImage('a.jpg', OTHER);

    await archive.save();

    expect(files.calls).toEqual(['write a.jpg', 'write manifest.json']);
    expect(files.map.get('a.jpg')).toEqual(OTHER);
  });

  it('writes no manifest after a rejected write, and the next call writes the image and the manifest', async () => {
    const files = recording({ 'manifest.json': manifest() }, ['write a.jpg']);
    const archive = await R49Archive.load(files.files);
    await archive.addImage('a.jpg', OTHER);

    await thrown(() => archive.save());

    expect(files.calls).toEqual([]);
    expect(await archive.getImage('a.jpg')).toEqual(OTHER);
    await archive.save();
    expect(files.calls).toEqual(['write a.jpg', 'write manifest.json']);
  });

  it('does not write again what a call wrote before a write was rejected', async () => {
    const files = recording({ 'manifest.json': manifest() }, ['write b.jpg']);
    const archive = await R49Archive.load(files.files);
    await archive.addImage('a.jpg', OTHER);
    await archive.addImage('b.jpg', NEW);
    await thrown(() => archive.save());
    files.calls.length = 0;
    await archive.save();
    expect(files.calls).toEqual(['write b.jpg', 'write manifest.json']);
  });

  it('retries a rejected remove on the next call', async () => {
    const files = recording({ 'manifest.json': manifest('a.jpg'), 'a.jpg': JPEG }, ['remove a.jpg']);
    const archive = await R49Archive.load(files.files);
    archive.removeImage('a.jpg');
    await thrown(() => archive.save());
    files.calls.length = 0;
    await archive.save();
    expect(files.calls).toEqual(['write manifest.json', 'remove a.jpg']);
  });

  it('removes on a later call an image an earlier call wrote', async () => {
    const { files, archive } = await start();
    await archive.addImage('a.jpg', OTHER);
    await archive.save();
    files.calls.length = 0;
    archive.removeImage('a.jpg');
    await archive.save();
    expect(files.calls).toEqual(['write manifest.json', 'remove a.jpg']);
  });

  it('leaves an image added during a call out of that manifest, and writes it next', async () => {
    const { files, archive } = await start();
    await archive.addImage('a.jpg', OTHER);
    files.during = () => archive.addImage('late.jpg', NEW);

    await archive.save();

    expect(files.calls).toEqual(['write a.jpg', 'write manifest.json']);
    expect(filenames(files.map.get('manifest.json'))).toEqual(['a.jpg']);
    files.calls.length = 0;
    await archive.save();
    expect(files.calls).toEqual(['write late.jpg', 'write manifest.json']);
    expect(files.map.get('late.jpg')).toEqual(NEW);
  });

  it('keeps for the next call new bytes added under a name while it was being written', async () => {
    const { files, archive } = await start();
    await archive.addImage('a.jpg', OTHER);
    files.during = () => archive.addImage('a.jpg', NEW);

    await archive.save();

    expect(files.map.get('a.jpg')).toEqual(OTHER);
    await archive.save();
    expect(files.map.get('a.jpg')).toEqual(NEW);
  });

  it('removes on the next call an image removed during a call that wrote it', async () => {
    const { files, archive } = await start();
    await archive.addImage('a.jpg', OTHER);
    files.during = () => archive.removeImage('a.jpg');

    await archive.save();

    expect(files.calls).toEqual(['write a.jpg', 'write manifest.json']);
    files.calls.length = 0;
    await archive.save();
    expect(files.calls).toEqual(['write manifest.json', 'remove a.jpg']);
  });

  it('holds no written image, and getImage reads it', async () => {
    const { files, archive } = await start();
    await archive.addImage('a.jpg', OTHER);
    await archive.save();
    files.reads.length = 0;
    expect(await archive.getImage('a.jpg')).toEqual(OTHER);
    expect(files.reads).toEqual(['a.jpg']);
  });

  it('never removes a dot path the manifest named, which the archive ignores', async () => {
    const files = recording({ 'manifest.json': manifest('.git/config'), '.git/config': JPEG });
    const archive = await R49Archive.load(files.files);
    archive.removeImage('.git/config');
    await archive.save();
    expect(files.calls).toEqual(['write manifest.json']);
  });

  it('never removes the manifest, even when an image entry names it', async () => {
    const files = recording({ 'manifest.json': manifest('manifest.json') });
    const archive = await R49Archive.load(files.files);
    archive.removeImage('manifest.json');
    await archive.save();
    expect(files.calls).toEqual(['write manifest.json']);
  });
});

describe('a folder on disk', () => {
  const folder = async () => await mkdtemp(join(tmpdir(), 'r49-folder-'));

  it('is read, changed and written back, with nothing left beside the files', async () => {
    const root = await folder();
    try {
      await mkdir(join(root, 'shots'));
      await writeFile(join(root, 'manifest.json'), manifest('shots/a.jpg'));
      await writeFile(join(root, 'shots', 'a.jpg'), JPEG);
      const archive = await R49Archive.load(folderFiles(root));
      expect(await archive.getImage('shots/a.jpg')).toEqual(JPEG);
      await archive.addImage('more/b.jpg', OTHER);
      archive.removeImage('shots/a.jpg');

      await archive.save();

      expect(new Uint8Array(await readFile(join(root, 'more', 'b.jpg')))).toEqual(OTHER);
      expect((await readdir(root, { recursive: true })).sort()).toEqual(['manifest.json', 'more', 'more/b.jpg', 'shots']);
      const reread = await R49Archive.load(folderFiles(root));
      expect(reread.getManifest().images.map(i => i.filename)).toEqual(['more/b.jpg']);
      expect(reread.imageMismatches()).toEqual([]);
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
