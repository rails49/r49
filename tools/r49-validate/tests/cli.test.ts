import { describe, it } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { R49Archive, type ManifestData } from '@rails49/r49';
import { folderFiles } from '@rails49/r49/folder';
import { expect } from '../../../scripts/test/expect.ts';

// One seam: the command, run as the workflow runs it, in a checkout.

const cli = fileURLToPath(new URL('../src/cli.ts', import.meta.url));
const register = fileURLToPath(new URL('../../../scripts/test/register.mjs', import.meta.url));

/**
 * The archives `list` prints for `paths`, run in `cwd`. The loader hook finds
 * typescript from the directory node starts in, so the command starts here and
 * moves to `cwd` before it loads the CLI.
 */
function list(cwd: string, paths: string[]): string[] {
  const script =
    `process.chdir(${JSON.stringify(cwd)});` +
    `process.argv = ${JSON.stringify([process.execPath, cli, 'list', ...paths])};` +
    `await import(${JSON.stringify(cli)});`;
  const out = execFileSync(process.execPath, ['--import', register, '--input-type=module', '-e', script]);
  return out.toString('utf8').split('\0').filter(p => p !== '');
}

/** Runs the command with `args` in `cwd`, as `list` does, and returns its exit status and stderr. */
function run(cwd: string, args: string[]): { status: number | null; stderr: string } {
  const script =
    `process.chdir(${JSON.stringify(cwd)});` +
    `process.argv = ${JSON.stringify([process.execPath, cli, ...args])};` +
    `await import(${JSON.stringify(cli)});`;
  const result = spawnSync(process.execPath, ['--import', register, '--input-type=module', '-e', script]);
  return { status: result.status, stderr: result.stderr.toString('utf8') };
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', ...args], { cwd });

/**
 * A checkout with one commit: archives/alice/west.r49, whose images are a.jpg
 * and images/b.jpg, both labeled complete, and a held-out list naming
 * images/b.jpg.
 */
async function checkout(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'r49-validate-'));
  const archive = new R49Archive(folderFiles(join(root, 'archives/alice/west.r49')));
  archive.setManifest({
    version: 5,
    id: 'westArchive',
    layout: { scale: 'HO', calibration: { points: [] } },
    camera: { resolution: { width: 1920, height: 1080 } },
    reference: 'a.jpg',
  } as ManifestData);
  await archive.addImage('a.jpg', new Uint8Array([0xff, 0xd8, 0x61, 0xff, 0xd9]));
  await archive.addImage('images/b.jpg', new Uint8Array([0xff, 0xd8, 0x62, 0xff, 0xd9]));
  for (const image of archive.getImages()) image.labeled_complete = true;
  await archive.save();
  await writeFile(join(root, 'archives/held-out.txt'), 'westArchive/images/b.jpg\n');
  git(root, 'init', '-q');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'corpus');
  return root;
}

describe('r49-validate held-out --base', () => {
  it('passes an update that removes an image and its line, and the report names the removal', async () => {
    const root = await checkout();
    try {
      await rm(join(root, 'archives/alice/west.r49/images'), { recursive: true });
      await writeFile(join(root, 'archives/held-out.txt'), '');

      expect(run(root, ['held-out', '--base', 'HEAD']).status).toBe(0);
      const validated = run(root, ['--base', 'HEAD', 'archives/alice/west.r49']);
      expect(validated.status).toBe(0);
      expect(validated.stderr).toContain('This update removes images/b.jpg');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('blocks an update that removes an image and keeps its line', async () => {
    const root = await checkout();
    try {
      await rm(join(root, 'archives/alice/west.r49/images'), { recursive: true });
      expect(run(root, ['held-out', '--base', 'HEAD']).status).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('blocks a change that removes a line and keeps its image', async () => {
    const root = await checkout();
    try {
      await writeFile(join(root, 'archives/held-out.txt'), '');
      const result = run(root, ['held-out', '--base', 'HEAD']);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('westArchive/images/b.jpg');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('r49-validate list', () => {
  it('names a folder archive for a file deleted from it, and leaves out an archive that is gone', async () => {
    const checkout = await mkdtemp(join(tmpdir(), 'r49-validate-'));
    try {
      await mkdir(join(checkout, 'archives/alice/west.r49'), { recursive: true });
      await writeFile(join(checkout, 'archives/alice/west.r49/manifest.json'), '{}');

      const paths = list(checkout, [
        'archives/alice/west.r49/gone.jpg',
        'archives/alice/deleted.r49',
        'archives/bob/deleted.r49/manifest.json',
      ]);

      expect(paths).toEqual(['archives/alice/west.r49']);
    } finally {
      await rm(checkout, { recursive: true, force: true });
    }
  });
});
