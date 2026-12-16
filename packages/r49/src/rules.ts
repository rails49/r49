/**
 * The format rules an archive can be refused on, by stable id.
 *
 * The id is the contract; the message is not. Two implementations of the
 * format — this one and the Python reader — and the conformance cases both run
 * must agree on *why* an archive was refused without agreeing on wording, so
 * every refusal names one of these and tests assert the id alone (rails49/occupancy#182).
 *
 * A **format** rule is one every archive follows, whoever reads it.
 * `R49Archive.load` and `setManifest` throw an {@link R49Error} naming one of
 * them, except the two `images/` rules, which `R49Archive.imageMismatches`
 * reports instead of throwing: refusing to open a file because it carries a
 * stray image would lock its author out of the program that can fix it.
 *
 * Ids are append-only. Renaming one breaks every conformance case that names it.
 */
export const FORMAT_RULES = [
  /** The archive holds no `manifest.json` at its root, or is a file and not a folder. */
  'archive/no-manifest',
  /** `manifest.json` is not valid JSON. */
  'manifest/not-json',
  /** The manifest's `version` is not the one this package reads. */
  'manifest/version',
  /** A key the format does not define, at any depth — refused, never stripped. */
  'manifest/unknown-key',
  /** Two labels in one image, or two sensors in one layout, share an id. */
  'manifest/duplicate-id',
  /** A label's `provenance` is absent or unknown, or `proposed_by` contradicts it. */
  'manifest/provenance',
  /** An image's `filename` starts with `/` or has a segment that is empty, `.` or `..`. */
  'manifest/filename',
  /** An exclusion zone has fewer than three points. */
  'manifest/exclusion-zone',
  /** A block's sensor `<name>.A` or `<name>.B` is not in the sensors file, or two blocks share a name. */
  'manifest/block',
  /** Any other shape the format does not allow: a missing scale, a wrong type, an empty id. */
  'manifest/schema',
  /** The manifest names an image the archive does not contain. */
  'images/missing',
  /** The archive contains a file no manifest entry names. */
  'images/orphan',
] as const;

/**
 * The corpus rules: what an archive must meet to be accepted into the corpus,
 * beyond the format. Nothing in this package enforces them — the corpus
 * validator does — but their ids live beside the format's so the set a
 * submission can be refused on is defined in one place.
 */
export const CORPUS_RULES = [
  /** The path is not `archives/<handle>/<slug>.r49`, or is a file inside a folder of that name. */
  'path/shape',
  /** The filename is not a lowercase, hyphen-separated slug. */
  'path/slug',
  /** The submission sits under a contributor directory other than its author's. */
  'path/owner',
  /** Two archives in the corpus share an `id`. */
  'archive/id-collision',
  /** An archive in the corpus has a sensors file. */
  'archive/sensors',
  /** Two images in the corpus have the same bytes, and are not the reference images of two archives. */
  'images/duplicate',
  /** Two archives whose reference images have the same bytes both have its label file. */
  'images/shared-reference',
  /** An update's reference image has other bytes than the corpus holds for its id. */
  'images/reference',
  /** A checked point lies outside its image. */
  'images/checked',
  /** A checked point's reason is not on the list in `data.json`. */
  'images/checked-reason',
  /** A label is `proposed` in an image not labeled complete — model output nobody confirmed. */
  'labels/provenance',
  /** A label's class is not in the vocabulary. */
  'labels/class',
  /** An entry of the held-out list names no image of an archive in the corpus. */
  'held-out/image',
  /** An entry of the held-out list is removed while its image stays. */
  'held-out/removed',
] as const;

/** Every rule id, format and corpus — the closed set a refusal may name. */
export const RULES: readonly Rule[] = [...FORMAT_RULES, ...CORPUS_RULES];

/** A rule every archive follows. */
export type FormatRule = (typeof FORMAT_RULES)[number];

/** A rule an archive must meet to enter the corpus. */
export type CorpusRule = (typeof CORPUS_RULES)[number];

/** Any rule a refusal may name. */
export type Rule = FormatRule | CorpusRule;

/**
 * The error every refusal of an archive throws: an ordinary `Error` whose
 * message is for a person, plus the {@link FormatRule} it broke, for a program.
 *
 * `name` is left as `Error`, so `String(err)` reads `Error: ` and the message.
 */
export class R49Error extends Error {
  /** The rule this archive broke. Stable; safe to match on. */
  readonly rule: FormatRule;

  /**
   * @param cause The error the refusal was detected through, when there is
   *        one — zod's, for a schema failure — so its text survives wrapping.
   */
  constructor(rule: FormatRule, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.rule = rule;
  }
}

/** One way the manifest and the files disagree about which images an archive holds. */
export interface ImageMismatch {
  readonly rule: 'images/missing' | 'images/orphan';
  /** The manifest filename, or the file, the disagreement is about. */
  readonly filename: string;
}
