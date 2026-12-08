import { afterEach, describe, it } from 'node:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from '../../../scripts/test/expect.ts';
import { serve, type Served } from '../../../packages/r49/tests/http-server.ts';
import { run } from '../src/run.ts';

// One seam: the command, end to end. A local HTTP server serves the box's
// folder archive, and a temporary directory is the checkout of the corpus. The
// handle `gh` would give is passed in, so no sign-in is needed. The merge rules
// are mergeSubmission's and are tested there.

const ID = 'aBcDeFgHiJk';
const bytes = (...b: number[]) => new Uint8Array([0xff, 0xd8, ...b, 0xff, 0xd9]);

const image = (filename: string, labeled_complete = true, labels: unknown[] = []) => ({
  filename,
  labeled_complete,
  labels,
});

function manifest(images: ReturnType<typeof image>[], layout: Record<string, unknown> = {}) {
  return {
    version: 4,
    id: ID,
    layout: { name: 'Bear Creek & Western', scale: 'HO', ...layout },
    camera: { resolution: { width: 1920, height: 1080 } },
    images,
  };
}

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

let box: Served | undefined;
let checkout: string | undefined;
afterEach(async () => {
  await box?.close();
  box = undefined;
  if (checkout) await rm(checkout, { recursive: true, force: true });
  checkout = undefined;
});

/** Serves a box archive holding this manifest and these images, and returns its base URL. */
async function boxArchive(data: unknown, images: Record<string, Uint8Array>): Promise<string> {
  box = await serve({ 'archive/manifest.json': encode(data), ...prefixed(images) });
  return `${box.url}/archive/`;
}

const prefixed = (images: Record<string, Uint8Array>) =>
  Object.fromEntries(Object.entries(images).map(([name, b]) => [`archive/${name}`, b]));

/** An empty checkout of the corpus. */
async function corpus(): Promise<string> {
  checkout = await mkdtemp(join(tmpdir(), 'r49-pull-'));
  await mkdir(join(checkout, 'archives'));
  return checkout;
}

/** Runs the command in `cwd` as `alice`, and returns its exit code and what it printed. */
async function pull(cwd: string, ...argv: string[]) {
  let stdout = '';
  let stderr = '';
  const code = await run(argv, {
    cwd,
    handle: async () => 'alice',
    out: text => (stdout += text),
    err: text => (stderr += text),
  });
  return { code, stdout, stderr };
}

const readJson = async (path: string) => JSON.parse(await readFile(path, 'utf8'));

describe('r49-pull', () => {
  it('creates the archive under the slug given on a first submission', async () => {
    const url = await boxArchive(manifest([image('a.jpg')]), { 'a.jpg': bytes(1) });
    const root = await corpus();

    const { code } = await pull(root, '--slug', 'yard', url);

    expect(code).toBe(0);
    const folder = join(root, 'archives/alice/yard.r49');
    expect((await readdir(folder)).sort()).toEqual(['a.jpg', 'manifest.json']);
    expect(new Uint8Array(await readFile(join(folder, 'a.jpg')))).toEqual(bytes(1));
    expect((await readJson(join(folder, 'manifest.json'))).id).toBe(ID);
  });

  it("creates the archive under a slug of the railroad's name when none is given", async () => {
    const url = await boxArchive(manifest([image('a.jpg')]), { 'a.jpg': bytes(1) });
    const root = await corpus();

    const { code } = await pull(root, url);

    expect(code).toBe(0);
    expect(await readdir(join(root, 'archives/alice'))).toEqual(['bear-creek-western.r49']);
  });

  it('finds a later submission\'s archive by its id, whatever its slug', async () => {
    const root = await corpus();
    await folderArchive(root, 'archives/alice/first-try.r49', manifest([image('a.jpg')]), { 'a.jpg': bytes(1) });
    await folderArchive(root, 'archives/alice/other.r49', { ...manifest([]), id: 'zYxWvUtSrQp' }, {});
    const url = await boxArchive(manifest([image('a.jpg'), image('b.jpg')]), { 'a.jpg': bytes(1), 'b.jpg': bytes(2) });

    const { code } = await pull(root, '--slug', 'yard', url);

    expect(code).toBe(0);
    expect((await readdir(join(root, 'archives/alice'))).sort()).toEqual(['first-try.r49', 'other.r49']);
    const folder = join(root, 'archives/alice/first-try.r49');
    expect(new Uint8Array(await readFile(join(folder, 'b.jpg')))).toEqual(bytes(2));
    const filenames = (await readJson(join(folder, 'manifest.json'))).images.map((i: { filename: string }) => i.filename);
    expect(filenames).toEqual(['a.jpg', 'b.jpg']);
  });

  it('leaves out the images not labeled complete, and does not fetch them', async () => {
    const labeled = image('cars.jpg', true, [car()]);
    const url = await boxArchive(manifest([labeled, image('empty.jpg'), image('wip.jpg', false, [car()])]), {
      'cars.jpg': bytes(1),
      'empty.jpg': bytes(2),
      'wip.jpg': bytes(3),
    });
    const root = await corpus();

    expect((await pull(root, url)).code).toBe(0);

    const folder = join(root, 'archives/alice/bear-creek-western.r49');
    expect((await readdir(folder)).sort()).toEqual(['cars.jpg', 'empty.jpg', 'manifest.json']);
    expect((await readJson(join(folder, 'manifest.json'))).images).toMatchObject([labeled, image('empty.jpg')]);
    expect(box!.requests).not.toContain('archive/wip.jpg');
  });

  it('prints what the merge added and changed', async () => {
    const root = await corpus();
    const held = { 'same.jpg': bytes(1), 'relabeled.jpg': bytes(2), 'kept.jpg': bytes(3) };
    await folderArchive(root, 'archives/alice/yard.r49', manifest(Object.keys(held).map(f => image(f))), held);
    const url = await boxArchive(
      manifest([image('same.jpg'), image('relabeled.jpg', true, [car()]), image('new.jpg')], { scale: 'N' }),
      { 'same.jpg': bytes(1), 'relabeled.jpg': bytes(2), 'new.jpg': bytes(4) },
    );

    const { code, stdout } = await pull(root, url);

    expect(code).toBe(0);
    expect(stdout).toBe(
      [
        'archives/alice/yard.r49',
        'added (1)',
        '  new.jpg',
        'labels changed (1)',
        '  relabeled.jpg',
        'unchanged (1)',
        '  same.jpg',
        'layout changed: yes',
        '',
      ].join('\n'),
    );
  });

  it('leaves a manifest alone that holds the same content in other formatting', async () => {
    const root = await corpus();
    const data = manifest([image('a.jpg', true, [car()])], { calibration: { points: [] }, sensors: [] });
    await folderArchive(root, 'archives/alice/yard.r49', data, { 'a.jpg': bytes(1) });
    const path = join(root, 'archives/alice/yard.r49/manifest.json');
    const before = await readFile(path);
    const url = await boxArchive(data, { 'a.jpg': bytes(1) });

    expect((await pull(root, url)).code).toBe(0);

    expect(await readFile(path)).toEqual(before);
  });

  it('exits 1 and writes nothing when the merge refuses an image', async () => {
    const root = await corpus();
    await folderArchive(root, 'archives/alice/yard.r49', manifest([image('a.jpg')]), { 'a.jpg': bytes(1) });
    const before = await readFile(join(root, 'archives/alice/yard.r49/manifest.json'));
    const url = await boxArchive(manifest([image('a.jpg'), image('b.jpg')], { scale: 'N' }), {
      'a.jpg': bytes(9),
      'b.jpg': bytes(2),
    });

    const { code, stdout, stderr } = await pull(root, url);

    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).toContain('a.jpg holds other bytes');
    const folder = join(root, 'archives/alice/yard.r49');
    expect((await readdir(folder)).sort()).toEqual(['a.jpg', 'manifest.json']);
    expect(await readFile(join(folder, 'manifest.json'))).toEqual(before);
    expect(new Uint8Array(await readFile(join(folder, 'a.jpg')))).toEqual(bytes(1));
  });

  it('exits 2 and writes nothing outside a checkout of the corpus', async () => {
    const url = await boxArchive(manifest([image('a.jpg')]), { 'a.jpg': bytes(1) });
    const root = await corpus();
    await rm(join(root, 'archives'), { recursive: true });

    expect((await pull(root, url)).code).toBe(2);
    expect(await readdir(root)).toEqual([]);
  });

  it('says when it created the archive', async () => {
    const url = await boxArchive(manifest([image('a.jpg')]), { 'a.jpg': bytes(1) });

    const { stdout } = await pull(await corpus(), url);

    expect(stdout).toBe(
      ['archives/alice/bear-creek-western.r49 (new)', 'added (1)', '  a.jpg', 'labels changed (0)', 'unchanged (0)', 'layout changed: no', ''].join('\n'),
    );
  });
});

const car = () => ({ id: 'c1', class: 'stock', p0: { x: 10, y: 20 }, p1: { x: 110, y: 25 }, provenance: 'human' });

/** Writes a folder archive into the checkout. */
async function folderArchive(root: string, path: string, data: unknown, images: Record<string, Uint8Array>) {
  await mkdir(join(root, path), { recursive: true });
  await writeFile(join(root, path, 'manifest.json'), JSON.stringify(data));
  for (const [name, b] of Object.entries(images)) await writeFile(join(root, path, name), b);
}
