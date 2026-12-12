import type { Finding } from './report.ts';
import type { Contents } from './validate.ts';

/**
 * The held-out list: the images no model of the project trains on. FORMAT.md
 * § Corpus rules states its rules, `held-out/image` and `held-out/removed`.
 */

/** Where the held-out list sits, beside the archive folders. */
export const HELD_OUT_LIST = 'archives/held-out.txt';

/** The list's entries, one per line. */
function entriesOf(list: string): string[] {
  const lines = list.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** The archive id and the path an entry names. */
function parse(entry: string): { id: string; filename: string } {
  const slash = entry.indexOf('/');
  return slash === -1
    ? { id: entry, filename: '' }
    : { id: entry.slice(0, slash), filename: entry.slice(slash + 1) };
}

/**
 * `held-out/image` — every entry of the list names an image of an archive in
 * the corpus. An entry is one line, `<archive id>/<path>`, the image's path
 * from the archive's root.
 *
 * `held-out/removed` — with the list before the change, an entry goes only
 * when its image goes.
 *
 * @param list The list's text.
 * @param corpus Every archive in the corpus.
 * @param before The list's text before the change, such as at a pull request's
 *               base. `null` (the default) skips `held-out/removed`.
 */
export function checkHeldOut(
  list: string,
  corpus: readonly Pick<Contents, 'id' | 'images'>[],
  before: string | null = null
): Finding[] {
  const holds = ({ id, filename }: { id: string; filename: string }) =>
    corpus.some(c => c.id === id && c.images.has(filename));

  const findings: Finding[] = [];
  const entries = entriesOf(list);
  entries.forEach((entry, i) => {
    const { id, filename } = parse(entry);
    let why: string | null = null;
    if (!corpus.some(c => c.id === id)) why = `no archive in the corpus has the id "${id}"`;
    else if (!holds({ id, filename })) why = `archive ${id} holds no image "${filename}"`;
    if (why !== null) {
      findings.push({
        code: 'held-out/image',
        message:
          `${HELD_OUT_LIST} line ${i + 1}, "${entry}": ${why}. An entry is ` +
          `<archive id>/<path> and names an image in the corpus.`,
      });
    }
  });

  if (before !== null) {
    const kept = new Set(entries);
    for (const entry of entriesOf(before)) {
      if (kept.has(entry) || !holds(parse(entry))) continue;
      findings.push({
        code: 'held-out/removed',
        message:
          `${HELD_OUT_LIST} no longer holds "${entry}", but the corpus still holds the image. ` +
          `An entry goes only when its image goes: put the line back.`,
      });
    }
  }
  return findings;
}
