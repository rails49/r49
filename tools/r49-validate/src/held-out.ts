import type { Finding } from './report.ts';
import type { Contents } from './validate.ts';

/**
 * The held-out list: the images no model of the project trains on. FORMAT.md
 * § Corpus rules states its rule, `held-out/image`.
 */

/** Where the held-out list sits, beside the archive folders. */
export const HELD_OUT_LIST = 'archives/held-out.txt';

/**
 * `held-out/image` — every entry of the list names an image of an archive in
 * the corpus. An entry is one line, `<archive id>/<path>`, the image's path
 * from the archive's root.
 *
 * @param list The list's text.
 * @param corpus Every archive in the corpus.
 */
export function checkHeldOut(
  list: string,
  corpus: readonly Pick<Contents, 'id' | 'images'>[]
): Finding[] {
  const lines = list.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();

  const findings: Finding[] = [];
  lines.forEach((entry, i) => {
    const slash = entry.indexOf('/');
    const id = slash === -1 ? entry : entry.slice(0, slash);
    const filename = slash === -1 ? '' : entry.slice(slash + 1);
    const archives = corpus.filter(c => c.id === id);
    let why: string | null = null;
    if (archives.length === 0) why = `no archive in the corpus has the id "${id}"`;
    else if (!archives.some(c => c.images.has(filename))) {
      why = `archive ${id} holds no image "${filename}"`;
    }
    if (why !== null) {
      findings.push({
        code: 'held-out/image',
        message:
          `${HELD_OUT_LIST} line ${i + 1}, "${entry}": ${why}. An entry is ` +
          `<archive id>/<path> and names an image in the corpus.`,
      });
    }
  });
  return findings;
}
