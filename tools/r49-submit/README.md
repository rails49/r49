# `r49-submit`

Brings a box's labeled-complete images into a clone of r49. Written in Python
on [`rails49-r49`](../../packages/r49-py/), unpublished, MIT.

## Use

In a clone of r49, signed in with `gh`, build the validator once, then run the
command with the box's address:

```bash
pnpm install --frozen-lockfile
pnpm --filter "@rails49/r49-validate..." build
uv run --project tools/r49-submit r49-submit http://box/live
```

It reads the box's archive through the occupancy service's list route,
`GET <address>/archive/`, and each file at `GET <address>/archive/<path>`.

- It takes the labeled-complete images, with their label files, and the
  reference image. It never takes the sensors file.
- It finds the archive with the same id under `archives/<handle>/`. With none,
  it makes a new folder named by the railroad's name and the date, with `b`,
  `c` after the date when the name is taken, and copies the box's manifest
  into it. It prints why: what changed since the handle's last archive of that
  railroad, or that there is none.
- It copies each image the archive does not hold, with its label file. It
  leaves an image the archive holds alone, with its labels, and stops when a
  filename matches with other bytes.
- The reference image goes without its label file when another archive holds
  the same bytes, or when it is not labeled complete.
- It adds held-out lines to `archives/held-out.txt`. The archive's placements
  in the corpus are counted. New placements, in order of their first image's
  path, carry on that count, and every fifth is held out with all its images.
  A new image of a placement in the corpus goes to that placement's side.
- It runs the validator over the archive and the held-out list as CI does,
  against the clone's `HEAD`.

It copies files as they are and writes no JSON. It prints what it added, what
it left alone and each held-out line it added.

Exit codes: 0 done, 1 refused with the clone unchanged, 2 the tool failed. A
refusal is a filename that matches with other bytes, or a blocking rule, named
by its id.
