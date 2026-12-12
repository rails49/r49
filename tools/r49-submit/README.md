# `r49-submit`

Submits a box's labeled-complete images to r49: from labeled complete on the
box to one copy in the corpus. Written in Python on
[`rails49-r49`](../../packages/r49-py/), unpublished, MIT.

## Use

In a clone of r49 on `main`, signed in with `gh`, build the validator once,
then run the command with the box's address:

```bash
pnpm install --frozen-lockfile
pnpm --filter "@rails49/r49-validate..." build
uv run --project tools/r49-submit r49-submit http://box/live
```

It refuses a clone that is not on `main` or has changes. It fetches `origin`
and brings `main` to `origin/main`.

It reads the box's archive through the occupancy service's list route,
`GET <address>/archive/`, and each file at `GET <address>/archive/<path>`.

1. It deletes from the box each image under `images/` that `origin/main`
   holds with the same bytes at the same path, in the archive with the box's
   id, with its label file. It deletes with `DELETE <address>/archive/<path>`,
   the label file first, with `If-Match` set to the `ETag` of the box's
   `manifest.json`. It never deletes the reference image, and never an image
   `main` does not hold with the same bytes.
2. It takes the labeled-complete images, with their label files, and the
   reference image. It never takes the sensors file.
3. It finds the archive with the same id under `archives/<handle>/`. With
   none, it makes a new folder named by the railroad's name and the date, with
   `b`, `c` after the date when the name is taken, and copies the box's
   manifest into it. It prints why: what changed since the handle's last
   archive of that railroad, or that there is none.
4. It copies each image the archive does not hold, with its label file. It
   leaves an image the archive holds alone, with its labels, and stops when a
   filename matches with other bytes. The reference image goes without its
   label file when another archive holds the same bytes, or when it is not
   labeled complete. With no image to send with labels, it says there is
   nothing on the box to submit and goes to step 9.
5. It adds held-out lines to `archives/held-out.txt`. The archive's placements
   in the corpus are counted. New placements, in order of their first image's
   path, carry on that count, and every fifth is held out with all its images.
   A new image of a placement in the corpus goes to that placement's side.
6. It runs the validator over the archive and the held-out list as CI does,
   against the clone's `HEAD`.
7. It commits the archive and the held-out list in one commit, pushes it to a
   branch `r49-submit/<id>-<commit>` and puts `main` back at `origin/main`. It
   opens the pull request to `main` with `gh`, with what it added in its
   description followed by the pull request template, and turns on merge on
   green with rebase.
8. It waits for the merge. A pull request that waits for a review ends the
   command with a line saying so; the next run cleans the box. After the merge
   it deletes the branch, brings `main` to `origin/main` and does step 1
   again.
9. It has the box bring its copy of the corpus to `main` with
   `POST <address>/corpus/main`. A box that keeps no copy answers 404, and the
   command goes on. A 409 is printed, and the copy stays where it is.

It copies files as they are and writes no JSON. It prints what it deleted from
the box, what it added, what it left alone, each held-out line it added, and
the pull request.

Exit codes: 0 done, 1 refused with the clone unchanged, 2 the tool failed. A
refusal is a clone not on `main` or with changes, a filename that matches with
other bytes, or a blocking rule, named by its id.
