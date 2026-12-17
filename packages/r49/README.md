# @rails49/r49

Reads and writes `.r49` railroad layout archives, format version 5 — a folder
holding `manifest.json` with the layout, the reference image, `sensors.json`
if there are sensors, and the other photographs under `images/`, each with its
label file. An archive is read one
file at a time, from anything that lists its files and reads and writes one of
them. The format is defined
in [FORMAT.md](https://github.com/rails49/r49/blob/main/FORMAT.md); this package is
one implementation of it, and the
[conformance cases](https://github.com/rails49/r49/tree/main/conformance) are how
it, or any other, shows it agrees.

The manifest, the sensors file and every label file are validated on load, so a
successfully loaded archive is a well-formed one. A refusal is an `R49Error`
whose `rule` names the format rule broken. An archive with no reference image,
or with a file that is no part of it, still loads;
`imageMismatches()` reports each disagreement under `images/missing` or
`images/orphan`. Works unchanged in Node and the browser, but for
`@rails49/r49/folder`, which reads a folder on disk and needs Node.

## Interface

See [`src/index.ts`](https://github.com/rails49/r49/blob/main/packages/r49/src/index.ts)
— that file is the package's public surface.
Anything not exported there is internal and may change without notice. Per-
symbol documentation lives on the declarations in `src/archive.ts` and
`src/manifest.schema.ts`, where your editor will show it on hover.

The scale table, the vocabulary and the reasons a checked point may give are in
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
import { R49Archive, blockLength, getDPT, inExclusionZone, spansOutsideZones } from '@rails49/r49';
import { folderFiles } from '@rails49/r49/folder';
import fs from 'node:fs';

// Load and inspect
const archive = await R49Archive.load(folderFiles('layout.r49'));
const manifest = archive.getManifest();
console.log(`Layout: ${manifest.layout.name}, scale ${manifest.layout.scale}`);

// Resolution in dots-per-track, or null if the layout is uncalibrated
const dpt = getDPT(manifest);

// Every image in order of path, each with its labels
for (const image of archive.getImages()) console.log(image.filename, image.labels.length);

// Whether a point is in one of the layout's exclusion zones
inExclusionZone(manifest.layout.exclusion_zones ?? [], { x: 640, y: 500 });

// The parts of a car's span outside them: none, the span itself, or the rest of it
for (const { p0, p1 } of archive.getImages()[0].labels) {
  spansOutsideZones(manifest.layout.exclusion_zones ?? [], p0, p1);
}

// Each block's length in whole mm at the reference height, or the reason there
// is none: 'not-calibrated' or 'not-on-one-track'
const sensors = archive.getSensors();
const at = (id: string) => sensors.find(sensor => sensor.id === id)!;
for (const { name } of archive.getBlocks()) {
  console.log(name, blockLength(manifest, at(`${name}.A`), at(`${name}.B`)));
}

// Modify, then write back
archive.getImages()[0].labeled_complete = true;
archive.getSensors().push({ id: 's1', x: 640, y: 500 });
await archive.addImage('images/new-shot.jpg', fs.readFileSync('new-shot.jpg'));
await archive.save();
```

The manifest from `getManifest()`, the sensors from `getSensors()`, the blocks
from `getBlocks()` and the images from `getImages()` are live — mutating them
changes what `save()` writes. `setManifest()` and `setSensors()` re-validate,
so use them when replacing either wholesale. `setSensors(sensors, blocks)`
replaces the sensors and the blocks together, and `setSensors(sensors)` keeps
the blocks; either refuses a block whose sensors `<name>.A` and `<name>.B` are
not both among the sensors. An edit to a live object is checked by `save()`:
each JSON file it is about to write must pass the rules `load` applies.
Otherwise it throws the `R49Error` that `load` would, such as `manifest/block`
for a block whose sensor was removed from `getSensors()`. It has then written
and removed nothing, and the changes stay in memory: correct the edit and call
`save()` again. `save()` does not check that the images exist;
`imageMismatches()` reports that. An image is the reference image the
manifest names, or a file under `images/`; `addImage` throws an `Error` for
any other name.

Only version 5 is supported. Earlier archives are not readable.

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
throws an `Error`. Anything `list`, `read`, `write` or `remove` throws is
passed on, and is no verdict on the archive.

`save()` writes only the files whose content changed: the added images, then
each changed label file, then `sensors.json`, then the manifest, then the
removals. A changed label writes that image's label file and nothing else, and
a moved sensor writes `sensors.json` and nothing else. It holds no image it has
written. FORMAT.md has a writer write the manifest last, by rename: `save()`
keeps the order, and each `write` must replace its file whole, as `folderFiles`
does. The next call after a rejected `write` or `remove` writes what is still
unwritten.

`save()` leaves out of the manifest an empty `calibration.points`, and
`calibration` when it has neither points nor a height. It leaves out of a label
file an empty `labels`, and `labeled_complete` when it is `false`; a label file
with nothing left in it stays, as `{}`. `getManifest()` and `getImages()` return
all four, whether the file holds them or not.

## Licence

[MIT](https://github.com/rails49/r49/blob/main/LICENSE-MIT). It moved here from
[rails49/occupancy](https://github.com/rails49/occupancy), where it was
`@occupancy/r49`.
