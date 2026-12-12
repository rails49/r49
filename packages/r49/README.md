# @rails49/r49

Reads and writes `.r49` railroad layout archives — a folder holding a
`manifest.json` plus the layout photographs it describes. An archive is read one
file at a time, from anything that lists its files and reads and writes one of
them. The format is defined
in [FORMAT.md](https://github.com/rails49/r49/blob/main/FORMAT.md); this package is
one implementation of it, and the
[conformance cases](https://github.com/rails49/r49/tree/main/conformance) are how
it, or any other, shows it agrees.

Manifests are validated against v4 on load, so a successfully loaded archive is
a well-formed one. A refusal is an `R49Error` whose `rule` names the format rule
broken. An archive whose images and manifest disagree still loads;
`imageMismatches()` reports each disagreement under `images/missing` or
`images/orphan`. Works unchanged in Node and the browser, but for
`@rails49/r49/folder`, which reads a folder on disk and needs Node.

## Interface

See [`src/index.ts`](https://github.com/rails49/r49/blob/main/packages/r49/src/index.ts)
— that file is the package's public surface.
Anything not exported there is internal and may change without notice. Per-
symbol documentation lives on the declarations in `src/archive.ts` and
`src/manifest.schema.ts`, where your editor will show it on hover.

The scale table and the vocabulary are in
[`src/data.json`](https://github.com/rails49/r49/blob/main/packages/r49/src/data.json),
so a reader in another language can load the same numbers. It also holds the
corpus's recommended DPT, which the validator in `tools/r49-validate/` reads.
The file is exported as `@rails49/r49/data.json` and is public interface: a
change to its shape follows semver, as a change to `src/index.ts` does.

## Build and test

```sh
pnpm install --frozen-lockfile
pnpm --filter @rails49/r49 build   # dist/, JS with .d.ts
pnpm --filter @rails49/r49 test    # the TypeScript tests and the conformance cases
```

Installed with `npm install @rails49/r49`.

## Example

```typescript
import { R49Archive, getDPT } from '@rails49/r49';
import { folderFiles } from '@rails49/r49/folder';
import fs from 'node:fs';

// Load and inspect
const archive = await R49Archive.load(folderFiles('layout.r49'));
const manifest = archive.getManifest();
console.log(`Layout: ${manifest.layout.name}, scale ${manifest.layout.scale}`);

// Resolution in dots-per-track, or null if the layout is uncalibrated
const dpt = getDPT(manifest);

// Modify, then write back
manifest.layout.description = 'Updated layout description';
archive.setManifest(manifest);
await archive.addImage('new-shot.jpg', fs.readFileSync('new-shot.jpg'));
await archive.save();
```

The manifest returned by `getManifest()` is live — mutating it changes what
`save()` writes. `setManifest()` re-validates, so use it when replacing the
manifest wholesale.

Only v4 is supported. Earlier archives are not readable.

### Where the files are

`R49Archive.load` takes an `ArchiveFiles`: four methods, `list`, `read`,
`write` and `remove`, over paths from the archive's root. `folderFiles(path)`
from `@rails49/r49/folder` is a folder on disk. `memoryFiles(map)` is a map in
memory, and what `save()` writes lands in the map. A program that keeps an
archive elsewhere, behind a service say, writes its own.

```typescript
const files = new Map([['manifest.json', bytes]]);
const archive = await R49Archive.load(memoryFiles(files));
```

An archive ignores a path with a segment that starts with a dot: `listEntries()`
leaves it out, `getImage` returns null without reading it, and `addImage`
throws `images/missing`. Anything `list`, `read`, `write` or `remove` throws is
passed on, and is no verdict on the archive.

`save()` writes the added images, then the manifest, then the removals, and
holds no image it has written. FORMAT.md has a writer write the manifest last,
by rename: `save()` keeps the order, and each `write` must replace its file
whole, as `folderFiles` does. The next call after a rejected `write` or
`remove` writes what is still unwritten.

## Licence

[MIT](https://github.com/rails49/r49/blob/main/LICENSE-MIT). It moved here from
[rails49/occupancy](https://github.com/rails49/occupancy), where it was
`@occupancy/r49`.
