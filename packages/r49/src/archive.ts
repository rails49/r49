import { R49Error, type ImageMismatch } from './rules.ts';
import {
  parseManifest,
  assertManifestVersion,
  staysInArchive,
  type ManifestData,
  type Image,
} from './manifest.schema.ts';

const MANIFEST_FILE = 'manifest.json';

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

async function toBytes(data: Uint8Array | ArrayBuffer | Blob): Promise<Uint8Array> {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(await data.arrayBuffer());
}

/**
 * An `.r49` archive: a folder of files, read and written through an
 * {@link ArchiveFiles}. Edits are held in memory until {@link save}.
 */
export class R49Archive {
  private readonly files: ArchiveFiles;
  private manifest: ManifestData | null = null;
  /** The files the store holds, as of the last read or save, dot paths left out. */
  private stored = new Set<string>();
  /** The images the manifest named and the store held, as of the last read or save. */
  private synced = new Set<string>();
  /** Images added and not yet written. */
  private added = new Map<string, Uint8Array>();
  /** Names removed here, which {@link getImage} does not read. */
  private removed = new Set<string>();

  /**
   * An archive with no manifest yet, to be given one by {@link setManifest} and
   * written by {@link save}. To read an archive the files hold, use {@link load}.
   */
  constructor(files: ArchiveFiles) {
    this.files = files;
  }

  /**
   * Reads an archive: its `manifest.json`, validated against the v4 schema, and
   * the list of its files. No image is read.
   *
   * @throws An {@link R49Error} naming the rule broken: `archive/no-manifest`,
   *         `manifest/not-json`, or any rule `setManifest` names. Anything else
   *         thrown comes from `files`, and is no verdict on the archive.
   */
  static async load(files: ArchiveFiles): Promise<R49Archive> {
    const archive = new R49Archive(files);
    await archive.readAndValidateManifest();
    return archive;
  }

  /**
   * Re-reads `manifest.json` and the list of files, replacing the in-memory
   * manifest. The version is checked first and on its own, so a v3 archive
   * fails with a message naming the version rather than with a list of shape
   * mismatches.
   *
   * @throws As {@link load}.
   */
  async readAndValidateManifest(): Promise<ManifestData> {
    const bytes = await this.files.read(MANIFEST_FILE);
    if (bytes === null) {
      throw new R49Error('archive/no-manifest', 'manifest.json not found in archive');
    }
    // Decoded strictly (rails49/occupancy#191). `ignoreBOM` keeps a leading
    // byte-order mark in the text, where JSON.parse refuses it.
    let json: unknown;
    try {
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      json = JSON.parse(content);
    } catch (err) {
      throw new R49Error('manifest/not-json', String(err), { cause: err });
    }
    assertManifestVersion(json);
    this.manifest = parseManifest(json);
    this.stored = new Set((await this.files.list()).filter(name => !isDotPath(name)));
    this.synced = new Set([...this.namedImages()].filter(name => this.stored.has(name)));
    return this.manifest;
  }

  /** The manifest as written. */
  private manifestJson(): string {
    if (!this.manifest) throw new Error('No manifest data to save');
    return JSON.stringify(this.manifest, null, 2);
  }

  /** The images the manifest names, leaving out `manifest.json` if it names that. */
  private namedImages(): Set<string> {
    const names = new Set(this.getManifest().images.map(image => image.filename));
    names.delete(MANIFEST_FILE);
    return names;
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
   * Replaces the manifest, validating it against the v4 schema first.
   *
   * @throws An {@link R49Error} naming the rule broken: `manifest/version`,
   *         `manifest/unknown-key`, `manifest/duplicate-id`,
   *         `manifest/provenance`, `manifest/filename`, or `manifest/schema`
   *         for anything else.
   */
  setManifest(data: ManifestData): void {
    assertManifestVersion(data);
    this.manifest = parseManifest(data);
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
   * Every file the archive holds as edited here, `manifest.json` included once
   * it is stored, sorted. Dot paths are left out: an archive ignores them.
   */
  listEntries(): string[] {
    const names = new Set([...this.stored].filter(name => !this.removed.has(name)));
    for (const name of this.added.keys()) names.add(name);
    return [...names].sort();
  }

  /**
   * Every way the manifest and the files disagree about which images this
   * archive holds, both directions: `images/missing` for a manifest entry with
   * no file, then `images/orphan` for a file no entry names.
   *
   * Reported, not thrown. Both are format rules, but `load` refusing an archive
   * that carries a stray image would lock its author out of the program that
   * can remove it — so a reader that holds archives to the rule, such as the
   * corpus validator, asks, and one that only needs the images it names need not.
   *
   * Empty when no manifest is loaded.
   */
  imageMismatches(): ImageMismatch[] {
    if (!this.manifest) return [];
    const declared = this.manifest.images.map(img => img.filename);
    const present = new Set(this.listEntries());
    const referenced = new Set(declared);
    const mismatches: ImageMismatch[] = [];

    for (const filename of declared) {
      if (!present.has(filename)) mismatches.push({ rule: 'images/missing', filename });
    }
    for (const entry of present) {
      if (entry === MANIFEST_FILE || referenced.has(entry)) continue;
      mismatches.push({ rule: 'images/orphan', filename: entry });
    }
    return mismatches;
  }

  /**
   * Adds an image and, if a manifest is loaded, appends a matching entry with
   * no labels and `labeled_complete: false` — nothing may assert completeness
   * on a human's behalf. Adding an existing filename replaces the bytes and
   * leaves the manifest entry (and its labels) intact. Held in memory until
   * {@link save}.
   *
   * @throws An {@link R49Error} naming `manifest/filename` for a filename that
   *         does not stay inside the archive, which no reader would load back, or
   *         `images/missing` for a dot path, which an archive ignores.
   */
  async addImage(filename: string, data: Uint8Array | ArrayBuffer | Blob): Promise<void> {
    if (!staysInArchive(filename)) {
      throw new R49Error('manifest/filename', `${filename} does not stay inside the archive`);
    }
    if (isDotPath(filename)) {
      throw new R49Error('images/missing', `An archive ignores ${filename}, which has a segment that starts with a dot`);
    }
    this.added.set(filename, await toBytes(data));
    this.removed.delete(filename);
    if (this.manifest) {
      const exists = this.manifest.images.some((img: Image) => img.filename === filename);
      if (!exists) {
        this.manifest.images.push({ filename, labeled_complete: false, labels: [] });
      }
    }
  }

  /**
   * Removes an image and its manifest entry, including any labels. Does nothing
   * if the filename is not present.
   */
  removeImage(filename: string): void {
    this.added.delete(filename);
    this.removed.add(filename);
    if (this.manifest) {
      this.manifest.images = this.manifest.images.filter((img: Image) => img.filename !== filename);
    }
  }

  /**
   * Moves an image to a different position in the manifest's image list.
   * Out-of-range indices are ignored rather than throwing.
   */
  reorderImages(fromIndex: number, toIndex: number): void {
    if (!this.manifest) return;
    const images = this.manifest.images;
    if (fromIndex < 0 || fromIndex >= images.length || toIndex < 0 || toIndex >= images.length) return;
    const [movedImage] = images.splice(fromIndex, 1);
    images.splice(toIndex, 0, movedImage);
  }

  /**
   * Writes the archive's changes through its files, in the order FORMAT.md
   * asks of a writer: each added image the manifest names, then
   * `manifest.json`, then a removal of each file {@link removeImage} removed
   * and of each image the manifest named at the last read or save and names no
   * longer, one at a time. `manifest.json` is never removed.
   *
   * It takes the manifest as it stands when called, and the images added so
   * far; an edit made during the call stays unwritten for the next call. An
   * image written is no longer held in memory, and {@link getImage} reads it.
   * A rejected write or removal rejects the call, and the next call writes what
   * is still unwritten. Make one call at a time.
   *
   * @throws If no manifest has been read or set, or what `files` throws.
   */
  async save(): Promise<void> {
    const manifest = new TextEncoder().encode(this.manifestJson());
    const named = this.namedImages();
    const added = [...named].flatMap(name => {
      const bytes = this.added.get(name);
      return bytes ? [{ name, bytes }] : [];
    });
    const removals = [...this.stored].filter(
      name => name !== MANIFEST_FILE && !named.has(name) && (this.synced.has(name) || this.removed.has(name)),
    );

    for (const { name, bytes } of added) {
      await this.files.write(name, bytes);
      this.stored.add(name);
      this.synced.add(name);
      // Added again during the write: those bytes are the next call's to write.
      if (this.added.get(name) === bytes) this.added.delete(name);
    }
    await this.files.write(MANIFEST_FILE, manifest);
    this.stored.add(MANIFEST_FILE);
    for (const name of removals) {
      await this.files.remove(name);
      this.stored.delete(name);
      this.synced.delete(name);
      this.removed.delete(name);
    }
  }
}
