/**
 * The package the conformance runner judges: this source, or the installed
 * package whose `dist/index.js` `R49_MODULE` names
 * (`scripts/check-packages.sh`). `dist/folder.js` beside it is
 * `@rails49/r49/folder`.
 */
const index = process.env.R49_MODULE;
const r49: typeof import('../src/index.ts') = await import(index ?? '../src/index.ts');
const folder: typeof import('../src/folder.ts') = await import(
  index ? index.replace(/index\.js$/, 'folder.js') : '../src/folder.ts'
);

export const {
  FORMAT_RULES,
  R49Archive,
  R49Error,
  blockLength,
  getDPT,
  getDPTResidual,
  headingAt,
  inExclusionZone,
  memoryFiles,
  nearestOnTrack,
  pointAt,
  segment,
  wrapAngle,
} = r49;

export const { folderFiles } = folder;
