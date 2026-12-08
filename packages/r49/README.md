# @rails49/r49

Reads and writes `.r49` railroad layout archives — a zip or a folder holding a
`manifest.json` plus the layout photographs it describes. A zip is held whole in
memory; a folder is read one file at a time, through its base URL. The format is defined
in [FORMAT.md](https://github.com/rails49/r49/blob/main/FORMAT.md); this package is
one implementation of it, and the
[conformance cases](https://github.com/rails49/r49/tree/main/conformance) are how
it, or any other, shows it agrees.

Manifests are validated against v4 on load, so a successfully loaded archive is
a well-formed one. A refusal is an `R49Error` whose `rule` names the format rule
broken. An archive whose images and manifest disagree still loads;
`imageMismatches()` reports each disagreement under `images/missing` or
`images/orphan`. Works unchanged in Node and the browser.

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
import fs from 'node:fs';

// Load and inspect
const archive = await R49Archive.load(fs.readFileSync('layout.r49'));
const manifest = archive.getManifest();
console.log(`Layout: ${manifest.layout.name}, scale ${manifest.layout.scale}`);

// Resolution in dots-per-track, or null if the layout is uncalibrated
const dpt = getDPT(manifest);

// Modify, then write back
manifest.layout.description = 'Updated layout description';
archive.setManifest(manifest);
await archive.addImage('new-shot.jpg', fs.readFileSync('new-shot.jpg'));

fs.writeFileSync('layout.r49', await archive.export());
```

The manifest returned by `getManifest()` is live — mutating it changes what
`export()` writes. `setManifest()` re-validates, so use it when replacing the
manifest wholesale.

Only v4 is supported. Earlier archives are not readable.

### A base URL

```typescript
const archive = await R49Archive.load('https://example.org/archives/layout.r49/');
const jpeg = await archive.getImage(archive.getManifest().images[0].filename);

await archive.addImage('new-shot.jpg', bytes);
await archive.writeChanges({
  put: async (name, bytes) => { /* PUT to <base>/<name>, atomically */ },
  remove: async name => { /* DELETE <base>/<name> */ },
});
```

A base URL is read as `<base>/manifest.json` and `<base>/<filename>`, with each
path segment percent-encoded. It ignores a path with a segment that starts with a
dot, as a folder does: `getImage` returns null and makes no request, and
`addImage` throws `images/missing`. A 404 means the file is absent. Any other HTTP
or network failure throws something other than an `R49Error`, because it is no
verdict on the archive. A URL cannot be listed, so `listEntries()` is
`manifest.json` and the names in the manifest, and `imageMismatches()` is empty.
`export()` fetches each image it does not hold, and throws if one is missing.

`writeChanges` writes the added images, then the manifest, then the removals, and
holds no image it has written. FORMAT.md has a folder's writer write the manifest
last, by rename: `writeChanges` keeps the order, and the caller's `put` must make
each write atomic. The next call after a rejected `put` or `remove` writes what is
still unwritten. It throws on a zip, which `export()` writes.

### Merging a submission into the corpus

```typescript
import { R49Archive, mergeSubmission, MergeRefused } from '@rails49/r49';

const corpus = await R49Archive.load('https://example.org/archives/alice/layout.r49/');
const submission = await R49Archive.load('http://box/archive/');
try {
  const { archive, report } = await mergeSubmission(corpus, submission);
  // report: { added, labelsChanged, unchanged, layoutChanged }
  await archive.writeChanges(writer);
} catch (err) {
  if (err instanceof MergeRefused) console.error(err.refusals); // [{ filename, reason }]
  else throw err;
}
```

`mergeSubmission` merges a submission into the corpus archive with the same id.
It adds each image whose filename the corpus archive does not hold. An image
with the same filename and bytes takes the submission's labels and
`labeled_complete`. An image with the same filename and other bytes is refused.
An image the submission leaves out stays, with its labels. The id, camera and
layout come from the submission, and `layoutChanged` says whether its
calibration, sensors, tracks or scale differ.

The merge changes the corpus archive in place and returns it. On a refusal it
throws `MergeRefused`, which lists each refused image and the reason, and leaves
the corpus archive as it was. It merges every image the submission names: a
caller that sends only images labeled complete filters the others out first.

The merge's two comparisons are exported, for a reader that reports an update
as the merge does:

```typescript
import { labelsChanged, layoutChanged } from '@rails49/r49';

labelsChanged(before, after); // two Image entries for one photograph
layoutChanged(before.layout, after.layout); // two manifests' layouts
```

`labelsChanged` is true when the labels or `labeled_complete` differ.
`layoutChanged` is true when the calibration, sensors, tracks or scale differ;
a layout with no tracks and one with an empty list of tracks are the same. Both
ignore key order.

## Licence

[MIT](https://github.com/rails49/r49/blob/main/LICENSE-MIT). It moved here from
[rails49/occupancy](https://github.com/rails49/occupancy), where it was
`@occupancy/r49`.
