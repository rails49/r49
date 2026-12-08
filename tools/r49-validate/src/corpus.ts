import type { Finding, Scope } from './report.ts';

/**
 * The corpus's own rules about *where* a file sits — as opposed to what is
 * inside it. Settled in rails49/occupancy#56; FORMAT.md § Corpus rules states them.
 *
 * These live in the validator rather than in the workflow so that a path
 * violation lands in the same report as everything else: the summary table is a
 * rendering of that report, and a class of failure emitted somewhere else would
 * be a class of failure the table silently omits. They are also covered by
 * `pnpm test`, which a workflow's YAML never is.
 *
 * Nothing here knows about GitHub. The PR author's handle arrives as a
 * parameter — GitHub-specific *data*, not GitHub-specific *logic*.
 */

/**
 * Lowercase, hyphen-separated, no spaces.
 *
 * Whitespace is what this actually exists to stop: `git diff --name-only` piped
 * into a shell loop splits on the spaces in `cars 0-10.r49`. It is trivially
 * fixable by the contributor, which is what makes it fair to block on.
 */
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*\.r49$/;

/** A repo-relative path, split and normalised. `\` is tolerated for Windows contributors. */
function segments(path: string): string[] {
  return path.replace(/\\/g, '/').split('/').filter(s => s !== '' && s !== '.');
}

/** The directories that hold the corpus. */
export const CORPUS_DIRECTORIES = ['archives'] as const;

/**
 * Whether a path is in the corpus, under `archives/`, and so
 * something the validator checks. Anywhere else is not a submission:
 * `conformance/` holds archives that break format rules on purpose.
 */
export function inCorpus(path: string): boolean {
  const top = segments(path)[0];
  return (CORPUS_DIRECTORIES as readonly string[]).includes(top);
}

/**
 * Whether a path is a file inside a folder named `*.r49`. Such a file is part of
 * that folder's archive, not an archive of its own.
 */
export function insideFolderArchive(path: string): boolean {
  return segments(path).slice(0, -1).some(s => s.endsWith('.r49'));
}

/**
 * The archive a path belongs to: the outermost folder named `*.r49` that holds
 * it, or the path itself.
 */
export function archiveOf(path: string): string {
  const parts = segments(path);
  const folder = parts.slice(0, -1).findIndex(s => s.endsWith('.r49'));
  return folder === -1 ? path : parts.slice(0, folder + 1).join('/');
}

/**
 * The archives among `paths` the validator judges, sorted and each named once:
 * the corpus's folder archives, a folder named for any file inside it, and any
 * zip under `archives/`, so that it can be refused.
 */
export function corpusArchives(paths: readonly string[]): string[] {
  const archives = paths
    .filter(p => inCorpus(p) && (p.endsWith('.r49') || insideFolderArchive(p)))
    .map(archiveOf);
  return [...new Set(archives)].sort();
}

/** Which bar this path is held to. */
export function scopeOf(path: string): Scope {
  const parts = segments(path);
  if (parts[0] === 'archives' && parts.length === 3 && !insideFolderArchive(path)) return 'archives';
  return 'unknown';
}

/**
 * The contributor directory a submission sits in, or `null` when the path is
 * not a well-formed `archives/<handle>/<slug>.r49`.
 */
export function handleOf(path: string): string | null {
  const parts = segments(path);
  return scopeOf(path) === 'archives' ? parts[1] : null;
}

/**
 * The path rules: `path/shape` for a file inside a folder archive or a path
 * outside `archives/<handle>/<slug>.r49`, `path/slug` and `path/owner`.
 *
 * @param path Repo-relative path of the submitted file.
 * @param author The PR author's handle, or `null` when unknown (a local run).
 *               Unknown skips only the ownership rule; shape and slug still apply.
 */
export function checkPath(path: string, author: string | null): Finding[] {
  const findings: Finding[] = [];
  const parts = segments(path);
  const scope = scopeOf(path);

  if (insideFolderArchive(path)) {
    findings.push({
      code: 'path/shape',
      message:
        `${path} is part of the archive ${archiveOf(path)}, not an archive of its own. ` +
        `Validate the archive.`,
    });
    return findings;
  }

  if (scope === 'unknown') {
    findings.push({
      code: 'path/shape',
      message:
        `${path} is not a place the corpus defines. A submission goes in ` +
        `archives/<your-github-handle>/<slug>.r49.`,
    });
    return findings;
  }

  const filename = parts[parts.length - 1];
  if (!SLUG.test(filename)) {
    findings.push({
      code: 'path/slug',
      message:
        `${filename} is not a slug. Rename it to lowercase letters, digits and hyphens — ` +
        `"cars 0-10.r49" becomes "cars-0-10.r49". Spaces in particular break shell tooling ` +
        `that walks the changed files.`,
    });
  }

  if (scope === 'archives' && author !== null && parts[1] !== author) {
    findings.push({
      code: 'path/owner',
      message:
        `${path} is under archives/${parts[1]}/, but this pull request is from @${author}. ` +
        `Submit your archives under archives/${author}/ — the directory is the attribution ` +
        `record CC BY 4.0 asks for.`,
    });
  }

  return findings;
}

/** Refuses a zip at `archives/<handle>/<slug>.r49` under `path/shape`. */
export function refuseZipInCorpus(path: string): Finding[] {
  if (scopeOf(path) !== 'archives') return [];
  return [
    {
      code: 'path/shape',
      message:
        `${path} is a zip. The corpus stores an archive as a folder. Delete the zip and ` +
        `unpack it to a folder of that name, with manifest.json and the images at its root.`,
    },
  ];
}
