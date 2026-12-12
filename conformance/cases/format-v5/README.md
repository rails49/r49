# `format-v5` — written once, never regenerated

**If a change makes this archive fail to load, that change breaks v5 and needs a
version bump — not a new fixture.**

That is the whole contract, and it only holds while the bytes stay frozen.
Regenerating on every format change would make the fixture always match current
code, which is exactly the blindness it exists to cure: for a test that writes
with the same code it reads with, `write(x); read() === x` passes even when
writer and parser drift **together**. A file written once, long ago, is the
only thing that catches "a v5 archive no longer loads".

## What is in it

`scripts/convert-v4.py` wrote it once from the frozen v4 archive, which is now
the case `reject-version-4-archive`. rails49/occupancy wrote that archive in
August 2026 with its own writer, so this is a genuine sample of what a writer
emits rather than a hand-typed specimen:

* one 1×1 JPEG, `frame.jpg`, the reference image, with its label file
  `frame.jpg.json`
* four calibration points — three at `z: 0` and one above, which never enters the
  fit. The third is deliberately 10 px off a perfect fit, so `getDPTResidual`
  reports a real number instead of the structural zero a single pair gives.
* two car labels, covering both non-trivial arms of the `provenance`
  discriminated union: `human` (where `proposed_by` is forbidden) and
  `corrected` (where it is required). That union is the most fragile part of the
  schema.
* one sensor, with a name, in `sensors.json`
* an archive-level `id`, minted when the v4 archive was written

Its DPT, residual, image, labels and sensor are in
[`expected.json`](expected.json), which every implementation checks. What only
the TypeScript package can check about it — its image bytes, its id surviving a
save — is in `packages/r49/tests/format-fixture.test.ts`.
