import { R49Error, type ImageMismatch } from './rules.ts';
import {
  parseManifest,
  parseLabelFile,
  parseSensorsFile,
  assertManifestVersion,
  staysInArchive,
  type ManifestData,
  type Image,
  type Sensor,
  type Block,
} from './manifest.schema.ts';

const MANIFEST_FILE = 'manifest.json';
const SENSORS_FILE = 'sensors.json';
const IMAGES_FOLDER = 'images/';

/**
 * The files of one archive, wherever they are kept: a folder on disk
 * (`folderFiles` from `@rails49/r49/folder`), a map in memory
 * ({@link memoryFiles}), a service. Names are paths from the archive's root,
 * with `/` between segments.
 *
 * Anything thrown by one of these methods is no verdict on the archive, and
 * {@link R49Archive} passes it on.
 */
export interface ArchiveFiles {
  /** Every file the archive holds, in any order. Directories are left out. */
  list(): Promise<string[]>;
  /** The bytes of the file at `name`, or null when there is none. */
  read(name: string): Promise<Uint8Array | null>;
  /**
   * Writes the file at `name` whole, making any folder it needs. A reader sees
   * the old bytes or the new, never a part: a folder writes by rename.
   */
  write(name: string, bytes: Uint8Array): Promise<void>;
  /** Removes the file at `name`. Removing a file that is not there does nothing. */
  remove(name: string): Promise<void>;
}

/**
 * An archive's files held in a map, by name. The map is the store: what
 * {@link R49Archive.save} writes lands in it.
 */
export function memoryFiles(files: Map<string, Uint8Array> = new Map()): ArchiveFiles {
  return {
    list: async () => [...files.keys()],
    read: async name => files.get(name) ?? null,
    write: async (name, bytes) => {
      files.set(name, bytes);
    },
    remove: async name => {
      files.delete(name);
    },
  };
}

/** Whether a segment of `name` starts with a dot, which an archive ignores. */
function isDotPath(name: string): boolean {
  return name.split('/').some(segment => segment.startsWith('.'));
}

/** The path of an image's label file. */
function labelFileOf(image: string): string {
  return `${image}.json`;
}

async function toBytes(data: Uint8Array | ArrayBuffer | Blob): Promise<Uint8Array> {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(await data.arrayBuffer());
}

/** JSON as this package writes it. */
function text(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** `manifest.json` as written: no empty `points`, and no `calibration` with nothing in it. */
function manifestText(manifest: ManifestData): string {
  const written = JSON.parse(text(manifest));
  const { layout } = written;
  if (text(layout?.calibration?.points) === '[]') delete layout.calibration.points;
  if (text(layout?.calibration) === '{}') delete layout.calibration;
  return text(written);
}

/** An image's label file as written: no empty `labels`, and no `labeled_complete` that is false. */
function labelText({ filename: _, ...label }: Image): string {
  const written = JSON.parse(text(label));
  if (text(written.labels) === '[]') delete written.labels;
  if (written.labeled_complete === false) delete written.labeled_complete;
  return text(written);
}

/** Whether a label file's text says no more than having no label file. */
function noLabels(content: string): boolean {
  return content === '{}' || content === text({ checked: [] });
}

/**
 * Parses a JSON file of the archive, decoded strictly (rails49/occupancy#191).
 * `ignoreBOM` keeps a leading byte-order mark in the text, where JSON.parse
 * refuses it.
 */
function parseJson(bytes: Uint8Array, name: string): unknown {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch (err) {
    throw new R49Error('manifest/not-json', `${name}: ${String(err)}`, { cause: err });
  }
}

/**
 * An `.r49` archive: a folder of files, read and written through an
 * {@link ArchiveFiles}. Edits are held in memory until {@link save}.
 */
export class R49Archive {
  private readonly files: ArchiveFiles;
  private manifest: ManifestData | null = null;
  private sensors: Sensor[] = [];
  private blocks: Block[] = [];
  /** Every image held, stored or added, by filename. */
  private images = new Map<string, Image>();
  /** The files the store holds, as of the last read or save, dot paths left out. */
  private stored = new Set<string>();
  /** The text of each JSON file the store holds, as of the last read or save. */
  private written = new Map<string, string>();
  /** Images added and not yet written. */
  private added = new Map<string, Uint8Array>();
  /** Images removed here and not yet removed from the store. */
  private removed = new Set<string>();

  /**
   * An archive with no manifest yet, to be given one by {@link setManifest} and
   * written by {@link save}. To read an archive the files hold, use {@link load}.
   */
  constructor(files: ArchiveFiles) {
    this.files = files;
  }

  /**
   * Reads an archive: `manifest.json`, `sensors.json` if there is one, the
   * label file of each image, and the list of its files. No image is read.
   * The version is checked first and on its own, so an archive of another
   * version fails with a message naming the version rather than with a list of
   * shape mismatches.
   *
   * @throws An {@link R49Error} naming the rule broken: `archive/no-manifest`,
   *         `manifest/not-json`, or any rule `setManifest` names, for any of
   *         the three kinds of JSON file. Anything else thrown comes from
   *         `files`, and is no verdict on the archive.
   */
  static async load(files: ArchiveFiles): Promise<R49Archive> {
    const archive = new R49Archive(files);
    const bytes = await files.read(MANIFEST_FILE);
    if (bytes === null) {
      throw new R49Error('archive/no-manifest', 'manifest.json not found in archive');
    }
    archive.setManifest(parseJson(bytes, MANIFEST_FILE) as ManifestData);
    archive.written.set(MANIFEST_FILE, manifestText(archive.getManifest()));
    archive.stored = new Set((await files.list()).filter(name => !isDotPath(name)));

    if (archive.stored.has(SENSORS_FILE)) {
      const file = parseSensorsFile(await archive.readJson(SENSORS_FILE));
      archive.sensors = file.sensors;
      archive.blocks = file.blocks ?? [];
      archive.written.set(SENSORS_FILE, archive.sensorsText());
    }
    for (const name of [...archive.stored].sort()) {
      if (!archive.isImage(name)) continue;
      const labelFile = labelFileOf(name);
      const held = archive.stored.has(labelFile);
      const label = parseLabelFile(held ? await archive.readJson(labelFile) : {}, labelFile);
      const image = { filename: name, ...label };
      archive.images.set(name, image);
      if (held) archive.written.set(labelFile, labelText(image));
    }
    return archive;
  }

  private async readJson(name: string): Promise<unknown> {
    const bytes = await this.files.read(name);
    if (bytes === null) throw new Error(`${name} was listed and could not be read`);
    return parseJson(bytes, name);
  }

  /**
   * Whether `name` is an image of this archive: the reference image, or a file
   * under `images/` whose name does not end in `.json`.
   */
  private isImage(name: string): boolean {
    if (name === this.getManifest().reference) return true;
    return name.startsWith(IMAGES_FOLDER) && !name.endsWith('.json');
  }

  /**
   * Returns the validated manifest. The object is live — mutating it changes
   * what {@link save} writes.
   *
   * @throws If no manifest has been read or set.
   */
  getManifest(): ManifestData {
    if (!this.manifest) throw new Error('Manifest not loaded or invalid');
    return this.manifest;
  }

  /**
   * Replaces the manifest, validating it against the v5 schema first.
   *
   * @throws An {@link R49Error} naming the rule broken: `manifest/version`,
   *         `manifest/unknown-key`, `manifest/filename` for a `reference` that
   *         is not one filename at the root, or `manifest/schema` for anything
   *         else.
   */
  setManifest(data: ManifestData): void {
    assertManifestVersion(data);
    this.manifest = parseManifest(data);
  }

  /**
   * The layout's sensors, from `sensors.json`; empty when there is none. The
   * array is live — mutating it changes what {@link save} writes.
   */
  getSensors(): Sensor[] {
    return this.sensors;
  }

  /**
   * The layout's blocks, from `sensors.json`; empty when there are none. The
   * array is live — mutating it changes what {@link save} writes.
   */
  getBlocks(): Block[] {
    return this.blocks;
  }

  /**
   * Replaces the sensors, and the blocks when given, validating them together
   * first: each block's sensors `<name>.A` and `<name>.B` must be in `sensors`.
   *
   * @throws An {@link R49Error} naming `manifest/unknown-key`,
   *         `manifest/duplicate-id`, `manifest/block` or `manifest/schema`.
   */
  setSensors(sensors: Sensor[], blocks: Block[] = this.blocks): void {
    const file = parseSensorsFile({ sensors, blocks });
    this.sensors = file.sensors;
    this.blocks = file.blocks ?? [];
  }

  /**
   * Every image the archive holds as edited here, in order of path, each with
   * its labels. An image with no label file reads as no labels and not labeled
   * complete. The objects are live — mutating one changes what {@link save}
   * writes to its label file.
   */
  getImages(): Image[] {
    return [...this.images.values()].sort((a, b) => (a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0));
  }

  /**
   * Reads a file of the archive by its path. Returns an image added and not
   * yet written without reading, and reads nothing for a name removed here, a
   * dot path, or a name that leaves the archive.
   *
   * @returns The bytes, or null when there is no such file or the name is one
   *          `manifest/filename` refuses or the archive ignores.
   * @throws What `files` throws, which is no verdict on the archive.
   */
  async getImage(filename: string): Promise<Uint8Array | null> {
    if (!staysInArchive(filename) || isDotPath(filename)) return null;
    const added = this.added.get(filename);
    if (added) return added;
    if (this.removed.has(filename)) return null;
    return await this.files.read(filename);
  }

  /**
   * Every file the archive holds, sorted: the files as of the last read or
   * save, less the images removed since and their label files, and the images
   * added since. Dot paths are left out: an archive ignores them.
   */
  listEntries(): string[] {
    const gone = new Set([...this.removed].flatMap(name => [name, labelFileOf(name)]));
    const names = new Set([...this.stored].filter(name => !gone.has(name)));
    for (const name of this.added.keys()) names.add(name);
    return [...names].sort();
  }

  /**
   * Every way the manifest and the files disagree about which images this
   * archive holds: `images/missing` for a reference image with no file, then
   * `images/orphan` for each file that is none of `manifest.json`,
   * `sensors.json`, an image and the label file of an image held.
   *
   * Reported, not thrown. Both are format rules, but `load` refusing an archive
   * that carries a stray file would lock its author out of the program that
   * can remove it — so a reader that holds archives to the rule, such as the
   * corpus validator, asks, and one that only needs the images need not.
   *
   * Empty when no manifest is loaded.
   */
  imageMismatches(): ImageMismatch[] {
    if (!this.manifest) return [];
    const present = new Set(this.listEntries());
    const { reference } = this.manifest;
    const mismatches: ImageMismatch[] = [];

    if (!present.has(reference)) mismatches.push({ rule: 'images/missing', filename: reference });
    for (const name of present) {
      if (name === MANIFEST_FILE || name === SENSORS_FILE || this.isImage(name)) continue;
      const image = name.endsWith('.json') ? name.slice(0, -'.json'.length) : null;
      if (image !== null && this.isImage(image) && present.has(image)) continue;
      mismatches.push({ rule: 'images/orphan', filename: name });
    }
    return mismatches;
  }

  /**
   * Adds an image with no labels and `labeled_complete: false` — nothing may
   * assert completeness on a human's behalf. Adding an existing filename
   * replaces the bytes and keeps its labels. Held in memory until
   * {@link save}.
   *
   * @throws If no manifest has been read or set; an {@link R49Error} naming
   *         `manifest/filename` for a filename that does not stay inside the
   *         archive; an Error with no rule id for a dot path, which an archive
   *         ignores, or for a name that is neither the reference image nor
   *         under `images/`, or that ends in `.json`.
   */
  async addImage(filename: string, data: Uint8Array | ArrayBuffer | Blob): Promise<void> {
    if (!staysInArchive(filename)) {
      throw new R49Error('manifest/filename', `${filename} does not stay inside the archive`);
    }
    if (isDotPath(filename)) {
      throw new Error(`An archive ignores ${filename}, which has a segment that starts with a dot`);
    }
    if (!this.isImage(filename)) {
      throw new Error(
        `${filename} is not an image's place: an image is the reference image, or under images/ with a name not ending in .json`,
      );
    }
    this.added.set(filename, await toBytes(data));
    this.removed.delete(filename);
    if (!this.images.has(filename)) {
      this.images.set(filename, { filename, labeled_complete: false, labels: [] });
    }
  }

  /**
   * Removes a file and, for an image, its label file and labels. Does nothing
   * if the filename is not present.
   */
  removeImage(filename: string): void {
    this.added.delete(filename);
    this.removed.add(filename);
    this.images.delete(filename);
  }

  /**
   * Writes the archive's changes through its files, and only the files whose
   * content changed: each added image, then each label file whose labels
   * changed, then `sensors.json`, then `manifest.json`, then a removal of each
   * file {@link removeImage} removed and its label file, one at a time. An
   * image with no label file gets one only once it has a label, a checked
   * point or is labeled complete. A label file holds `labels` only when there
   * are labels and `labeled_complete` only when true, and stays, as `{}`, when
   * nothing is left in it. `sensors.json` is removed when there are no
   * sensors and no blocks, and holds `blocks` only when there are blocks. The
   * manifest holds `calibration.points` only when there are points, and
   * `calibration` only when it has points or a height.
   *
   * Each JSON file to be written is first checked with the rules {@link load}
   * applies. If one breaks a rule, nothing is written or removed, and every
   * change stays in memory for a call after the edit is corrected.
   *
   * It takes the archive as it stands when called; an edit made during the
   * call stays unwritten for the next call. An image written is no longer held
   * in memory, and {@link getImage} reads it. A rejected write or removal
   * rejects the call, and the next call writes what is still unwritten. Make
   * one call at a time.
   *
   * @throws An {@link R49Error} naming the rule a file to be written breaks,
   *         as {@link load} would; an Error if no manifest has been read or
   *         set; or what `files` throws.
   */
  async save(): Promise<void> {
    const manifest = manifestText(this.getManifest());
    const added = [...this.added].filter(([name]) => this.images.has(name));
    const labels = this.getImages().flatMap(image => {
      const name = labelFileOf(image.filename);
      const content = labelText(image);
      const changed = this.written.has(name) ? this.written.get(name) !== content : !noLabels(content);
      return changed ? [{ name, content }] : [];
    });
    const sensors = this.sensors.length > 0 || this.blocks.length > 0 ? this.sensorsText() : null;
    const removed = [...this.removed];

    const manifestChanged = this.written.get(MANIFEST_FILE) !== manifest;
    const sensorsChanged = sensors !== null && this.written.get(SENSORS_FILE) !== sensors;
    if (manifestChanged) {
      const data = JSON.parse(manifest);
      assertManifestVersion(data);
      parseManifest(data);
    }
    if (sensorsChanged) parseSensorsFile(JSON.parse(sensors));
    for (const { name, content } of labels) parseLabelFile(JSON.parse(content), name);

    for (const [name, bytes] of added) {
      await this.files.write(name, bytes);
      this.stored.add(name);
      // Added again during the write: those bytes are the next call's to write.
      if (this.added.get(name) === bytes) this.added.delete(name);
    }
    for (const { name, content } of labels) await this.writeJson(name, content);
    if (sensors === null) {
      if (this.stored.has(SENSORS_FILE)) await this.removeFile(SENSORS_FILE);
    } else if (sensorsChanged) {
      await this.writeJson(SENSORS_FILE, sensors);
    }
    if (manifestChanged) await this.writeJson(MANIFEST_FILE, manifest);
    for (const name of removed) {
      for (const file of [name, labelFileOf(name)]) {
        if (this.stored.has(file) && file !== MANIFEST_FILE) await this.removeFile(file);
      }
      this.removed.delete(name);
    }
  }

  /** `sensors.json` as written. */
  private sensorsText(): string {
    return text(this.blocks.length > 0 ? { sensors: this.sensors, blocks: this.blocks } : { sensors: this.sensors });
  }

  private async writeJson(name: string, content: string): Promise<void> {
    await this.files.write(name, new TextEncoder().encode(content));
    this.stored.add(name);
    this.written.set(name, content);
  }

  private async removeFile(name: string): Promise<void> {
    await this.files.remove(name);
    this.stored.delete(name);
    this.written.delete(name);
  }
}
