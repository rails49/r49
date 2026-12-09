import type { R49Archive } from './archive.ts';
import type { Image, Layout } from './manifest.schema.ts';

/** What {@link mergeSubmission} did to the corpus archive, by image filename. */
export interface MergeReport {
  added: string[];
  labelsChanged: string[];
  unchanged: string[];
  layoutChanged: boolean;
}

/** One image a merge refused, and why. */
export interface MergeRefusal {
  filename: string;
  reason: string;
}

/** What {@link mergeSubmission} throws when it refuses a submission. */
export class MergeRefused extends Error {
  readonly refusals: MergeRefusal[];

  constructor(refusals: MergeRefusal[]) {
    super(`The merge refused the submission: ${refusals.map(r => r.reason).join('; ')}`);
    this.refusals = refusals;
  }
}

/**
 * Merges a submission into the corpus archive with the same id, which is an
 * update in GLOSSARY.md's sense. The merge changes `corpus` in place and returns
 * it as the merged archive.
 *
 * - An image with a filename the corpus does not hold is added, with its bytes.
 * - An image with the same filename and bytes takes the submission's whole
 *   manifest entry, checked points included. It is reported under
 *   `labelsChanged` when its labels or `labeled_complete` differ, and under
 *   `unchanged` when they do not.
 * - An image with the same filename and other bytes is refused.
 * - An image the submission leaves out stays, with its labels.
 * - The id, camera and layout come from the submission. `layoutChanged` says
 *   whether its calibration, sensors, tracks or scale differ from the corpus's.
 *
 * Every image the submission names is merged, whether or not it is labeled
 * complete: a caller that sends only those filters them out first. The merge
 * reads the bytes of the images it adds and of those whose filename both
 * archives hold, and no others. It does not look at other archives.
 *
 * @throws A {@link MergeRefused} listing every refused image, and `corpus` is
 *         left as it was. Anything else thrown is a failure to read an image,
 *         or a submission whose manifest names an image it does not hold.
 */
export async function mergeSubmission(
  corpus: R49Archive,
  submission: R49Archive,
): Promise<{ archive: R49Archive; report: MergeReport }> {
  const report: MergeReport = { added: [], labelsChanged: [], unchanged: [], layoutChanged: false };
  const images = new Map(corpus.getManifest().images.map(image => [image.filename, image]));
  const added = new Map<string, Uint8Array>();
  const refusals: MergeRefusal[] = [];
  for (const image of submission.getManifest().images) {
    const corpusImage = images.get(image.filename);
    if (corpusImage && !sameBytes(await corpus.getImage(image.filename), await bytesOf(submission, image.filename))) {
      refusals.push({
        filename: image.filename,
        reason: `${image.filename} holds other bytes than the image of that name in the corpus`,
      });
    } else if (!corpusImage) {
      added.set(image.filename, await bytesOf(submission, image.filename));
      report.added.push(image.filename);
    } else if (labelsChanged(corpusImage, image)) {
      report.labelsChanged.push(image.filename);
    } else {
      report.unchanged.push(image.filename);
    }
    images.set(image.filename, image);
  }
  if (refusals.length > 0) throw new MergeRefused(refusals);
  report.layoutChanged = layoutChanged(corpus.getManifest().layout, submission.getManifest().layout);
  corpus.setManifest({ ...submission.getManifest(), images: [...images.values()] });
  for (const [filename, bytes] of added) await corpus.addImage(filename, bytes);
  return { archive: corpus, report };
}

/** The bytes of an image the archive's manifest names. */
async function bytesOf(archive: R49Archive, filename: string): Promise<Uint8Array> {
  const bytes = await archive.getImage(filename);
  if (bytes === null) throw new Error(`The submission names ${filename}, which it does not hold`);
  return bytes;
}

function sameBytes(a: Uint8Array | null, b: Uint8Array): boolean {
  return a !== null && a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * Whether two manifest entries for one image differ in their labels or
 * `labeled_complete`, whatever their key order.
 */
export function labelsChanged(before: Image, after: Image): boolean {
  return !equalIgnoringKeyOrder(labelsOf(before), labelsOf(after));
}

/**
 * Whether two layouts differ in their calibration, sensors, tracks or scale,
 * whatever their key order. No tracks and an empty list of tracks are the same.
 */
export function layoutChanged(before: Layout, after: Layout): boolean {
  return !equalIgnoringKeyOrder(layoutOf(before), layoutOf(after));
}

/** The parts of a layout a reviewer checks: calibration, sensors, tracks and scale. */
function layoutOf({ calibration, sensors, tracks, scale }: Layout): unknown {
  return { calibration, sensors, tracks: tracks ?? [], scale };
}

/** An image's labels and `labeled_complete`: what its manifest entry says beyond its name. */
function labelsOf({ labeled_complete, labels }: Image): unknown {
  return { labeled_complete, labels };
}

/** Whether two parsed manifest values are equal, whatever their key order. */
function equalIgnoringKeyOrder(a: unknown, b: unknown): boolean {
  return canonical(a) === canonical(b);
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)))
      : v,
  );
}
