import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { MergeRefused, R49Archive, mergeSubmission, type MergeReport } from '@rails49/r49';
import { folderWriter, serveFolder } from './folder.ts';

export const USAGE = `
r49-pull [--slug <slug>] <box-archive-url>

Run in a checkout of the corpus. Reads the box's archive at <box-archive-url>,
keeps the images marked labeled complete, and merges them into the archive with
the same id under archives/<handle>/, where <handle> is the GitHub user gh is
signed in as. With no such archive, creates archives/<handle>/<slug>.r49/; the
slug defaults to a slug of the railroad's name. Prints what it added and changed.
It does not commit, push or open a pull request.

Exit codes: 0 done, 1 the merge refused an image and nothing was written,
2 the tool failed.
`.trim();

/** What the command reads from and writes to, so a test can stand in for each. */
export interface Environment {
  /** The checkout of the corpus. */
  cwd: string;
  /** The GitHub user the archive belongs to. */
  handle(): Promise<string>;
  out(text: string): void;
  err(text: string): void;
}

/** Runs `r49-pull` with `argv` and returns its exit code. */
export async function run(argv: readonly string[], io: Environment): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: { slug: { type: 'string' }, help: { type: 'boolean' } },
    allowPositionals: true,
  });
  if (values.help || positionals.length !== 1) {
    io.err(USAGE + '\n');
    return values.help ? 0 : 2;
  }
  if (!(await exists(join(io.cwd, 'archives')))) {
    io.err(`${io.cwd} holds no archives/: run r49-pull in a checkout of the corpus.\n`);
    return 2;
  }

  const submission = await R49Archive.load(positionals[0]);
  const boxManifest = submission.getManifest();
  submission.setManifest({ ...boxManifest, images: boxManifest.images.filter(image => image.labeled_complete) });

  const handle = await io.handle();
  let folder = await archiveWithId(io.cwd, handle, boxManifest.id);
  let emptyManifest: Uint8Array | undefined;
  if (folder === null) {
    const slug = values.slug ?? slugOf(boxManifest.layout.name ?? '');
    if (!SLUG.test(slug)) {
      io.err(`"${slug}" is not a slug: give one of lowercase letters, digits and hyphens with --slug.\n`);
      return 2;
    }
    folder = join('archives', handle, `${slug}.r49`);
    if (await exists(join(io.cwd, folder))) {
      io.err(`${folder} holds another archive: give another slug with --slug.\n`);
      return 2;
    }
    // A new archive is merged into one with no images.
    emptyManifest = new TextEncoder().encode(JSON.stringify({ ...boxManifest, images: [] }));
  }
  const root = join(io.cwd, folder);
  const served = await serveFolder(root, emptyManifest);
  try {
    const corpus = await R49Archive.load(served.url);
    const { archive, report } = await mergeSubmission(corpus, submission);
    await archive.writeChanges(folderWriter(root));
    io.out(reportText(emptyManifest ? `${folder} (new)` : folder, report));
    return 0;
  } catch (err) {
    if (!(err instanceof MergeRefused)) throw err;
    for (const { reason } of err.refusals) io.err(`refused: ${reason}\n`);
    io.err(`Nothing was written to ${folder}.\n`);
    return 1;
  } finally {
    await served.close();
  }
}

/** The folder archive under `archives/<handle>/` with this id, as a path from the checkout, or null. */
async function archiveWithId(cwd: string, handle: string, id: string): Promise<string | null> {
  const directory = join('archives', handle);
  const entries = await readdir(join(cwd, directory), { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.endsWith('.r49')) continue;
    const folder = join(directory, entry.name);
    const manifest = await readFile(join(cwd, folder, 'manifest.json'), 'utf8').catch(() => null);
    if (manifest !== null && JSON.parse(manifest).id === id) return folder;
  }
  return null;
}

const exists = (path: string) => stat(path).then(() => true, () => false);

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A slug of a railroad's name: "Bear Creek & Western" is "bear-creek-western". */
function slugOf(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** The report, one filename to a line. */
function reportText(heading: string, report: MergeReport): string {
  const list = (title: string, filenames: string[]) => [`${title} (${filenames.length})`, ...filenames.map(f => `  ${f}`)];
  return [
    heading,
    ...list('added', report.added),
    ...list('labels changed', report.labelsChanged),
    ...list('unchanged', report.unchanged),
    `layout changed: ${report.layoutChanged ? 'yes' : 'no'}`,
    '',
  ].join('\n');
}
