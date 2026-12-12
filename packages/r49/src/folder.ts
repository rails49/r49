import { randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, sep } from 'node:path';
import type { ArchiveFiles } from './archive.ts';

/** The error codes of a read that finds no file at a path. */
const ABSENT = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);

/**
 * The files of an archive in a folder on disk, for Node. A write goes to a
 * temporary file whose name starts with a dot, which an archive ignores, and
 * is renamed into place.
 *
 * A path that is a file and not a folder holds no `manifest.json`, so
 * `R49Archive.load` refuses it as `archive/no-manifest`.
 */
export function folderFiles(root: string): ArchiveFiles {
  const at = (name: string) => join(root, ...name.split('/'));
  return {
    async list() {
      const entries = await readdir(root, { recursive: true, withFileTypes: true });
      return entries
        .filter(entry => entry.isFile())
        .map(entry => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'));
    },
    async read(name) {
      try {
        return new Uint8Array(await readFile(at(name)));
      } catch (err) {
        if (ABSENT.has((err as NodeJS.ErrnoException).code ?? '')) return null;
        throw err;
      }
    },
    async write(name, bytes) {
      const path = at(name);
      await mkdir(dirname(path), { recursive: true });
      const temporary = join(dirname(path), `.${basename(path)}.${randomBytes(6).toString('hex')}`);
      await writeFile(temporary, bytes);
      await rename(temporary, path);
    },
    async remove(name) {
      await rm(at(name), { force: true });
    },
  };
}
