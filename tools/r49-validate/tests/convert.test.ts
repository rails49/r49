import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { R49Archive } from '@rails49/r49';
import { folderFiles } from '@rails49/r49/folder';
import { expect } from '../../../scripts/test/expect.ts';

// One seam: scripts/convert-v4.py, run as a person runs it, and its output
// read by the TypeScript package. packages/r49-py/tests/test_convert.py reads
// the same output with the Python package.

const script = fileURLToPath(new URL('../../../scripts/convert-v4.py', import.meta.url));

const label = { id: 'c1', class: 'stock', p0: { x: 1, y: 2 }, p1: { x: 30, y: 2 }, provenance: 'human' };
const sensor = { id: 's1', x: 5, y: 6, name: 'siding 3' };

describe('scripts/convert-v4.py', () => {
  it('writes a version 5 archive with the same labels, checked points and sensors', async () => {
    const root = await mkdtemp(join(tmpdir(), 'r49-convert-'));
    try {
      const v4 = join(root, 'v4.r49');
      await mkdir(join(v4, 'shots'), { recursive: true });
      await writeFile(
        join(v4, 'manifest.json'),
        JSON.stringify({
          version: 4,
          id: 'west',
          layout: { scale: 'HO', sensors: [sensor] },
          camera: { resolution: { width: 40, height: 30 } },
          images: [
            { filename: 'a.jpg', labeled_complete: true, labels: [label] },
            { filename: 'b.jpg', checked: [{ x: 3, y: 4 }] },
            { filename: 'shots/c.jpg' },
          ],
        }),
      );
      for (const name of ['a.jpg', 'b.jpg', 'shots/c.jpg']) await writeFile(join(v4, name), new Uint8Array([0xff, 0xd8]));

      execFileSync('python3', [script, v4, join(root, 'v5.r49')]);

      const archive = await R49Archive.load(folderFiles(join(root, 'v5.r49')));
      expect(archive.getManifest().reference).toBe('a.jpg');
      expect(archive.imageMismatches()).toEqual([]);
      expect(archive.getImages()).toEqual([
        { filename: 'a.jpg', labeled_complete: true, labels: [label] },
        { filename: 'images/b.jpg', labeled_complete: false, labels: [], checked: [{ x: 3, y: 4 }] },
        { filename: 'images/shots/c.jpg', labeled_complete: false, labels: [] },
      ]);
      expect(archive.getSensors()).toEqual([sensor]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
