import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from '../../../scripts/test/expect.ts';

// One seam: `r49-validate list`, run as the workflow runs it, in a checkout.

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
