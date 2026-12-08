import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import type { ArchiveWriter } from '@rails49/r49';

/** A folder archive on disk, served over a local base URL. */
export interface ServedFolder {
  url: string;
  close(): Promise<void>;
}

/**
 * Serves the files under `root` at `http://127.0.0.1:<port>/`, which is how
 * `@rails49/r49` reads a folder. A path with a `..` segment, or no file, is a
 * 404. `manifest`, when given, is served as `manifest.json` in place of the
 * file, so a folder not yet written reads as an archive.
 */
export async function serveFolder(root: string, manifest?: Uint8Array): Promise<ServedFolder> {
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname).replace(/^\//, '');
    const body =
      path === 'manifest.json' && manifest
        ? Promise.resolve(manifest)
        : path.split('/').includes('..')
          ? Promise.reject(new Error('outside the folder'))
          : readFile(join(root, path));
    body.then(
      bytes => res.writeHead(200).end(bytes),
      () => res.writeHead(404).end(),
    );
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise((resolve, reject) => {
        server.closeAllConnections();
        server.close(err => (err ? reject(err) : resolve()));
      }),
  };
}

/**
 * Writes an archive's changes into the folder `root`, creating it as needed.
 * A file whose bytes are already on disk is left alone, and so is a
 * `manifest.json` whose parsed content is. Each write goes to a
 * dot file beside its target and is renamed over it, as FORMAT.md asks of a
 * folder's writer.
 */
export function folderWriter(root: string): ArchiveWriter {
  return {
    async put(name, bytes) {
      const path = join(root, name);
      const held = await readFile(path).catch(() => null);
      if (held && Buffer.from(bytes).equals(held)) return;
      if (held && name === 'manifest.json' && isDeepStrictEqual(parsed(bytes), parsed(held))) return;
      await mkdir(dirname(path), { recursive: true });
      const temporary = join(dirname(path), `.${process.pid}.r49-pull`);
      await writeFile(temporary, bytes);
      await rename(temporary, path);
    },
    async remove(name) {
      await rm(join(root, name), { force: true });
    },
  };
}

const parsed = (bytes: Uint8Array): unknown => JSON.parse(Buffer.from(bytes).toString('utf8'));
