# `r49-submit`

Submits a box's labeled-complete images and the review fixes made on the box
to r49: from labeled complete on the box to one copy in the corpus. Written in Python on
[`rails49-r49`](../../packages/r49-py/), unpublished, MIT.

## Use

In a clone of r49 on `main`, signed in with `gh`, build the validator once,
then run the command with the box's address:

```bash
pnpm install --frozen-lockfile
pnpm --filter "@rails49/r49-validate..." build
uv run --project tools/r49-submit r49-submit http://box/live
```

With write access to `rails49/r49`, which it reads from `permissions.push` of
`gh api repos/rails49/r49`, the command pushes its branch there. Without it,
the command submits through your fork, and the clone's `origin` must still be
`rails49/r49`, over https or ssh. It refuses any other `origin`, such as your
fork, before it fetches. To fix such a clone:

```bash
git remote set-url origin https://github.com/rails49/r49.git
```

It refuses a clone that is not on `main`, has changes, or whose `main` holds
commits `origin/main` does not. It fetches `origin` and brings `main` to
`origin/main`.

It reads the box's archive through the occupancy service's list route,
`GET <address>/archive/`, and each file at `GET <address>/archive/<path>`.

1. It deletes from the box each image under `images/` that `origin/main`
   holds with the same bytes at the same path, in the archive with the box's
   id, with its label file. It deletes with `DELETE <address>/archive/<path>`,
   the label file first, with `If-Match` set to the `ETag` of the box's
   `manifest.json`. It never deletes the reference image, and never an image
   `main` does not hold with the same bytes.
2. When a pull request of the command for the box's archive, from a branch
   `r49-submit/<id>-...`, is still open, it prints its address and ends. The
   next run after the merge cleans the box. Without write access it adds how
   to send a change, below.
3. It takes the labeled-complete images, with their label files, and the
   reference image. It never takes the sensors file.
4. It finds the archive with the same id under `archives/<handle>/`. With
   none, it makes a new folder named by the railroad's name and the date, with
   `b`, `c` after the date when the name is taken, and copies the box's
   manifest into it. It prints why: what changed since the handle's last
   archive of that railroad, or that there is none.
5. It copies each image the archive does not hold, with its label file. It
   leaves an image the archive holds alone, with its labels, and stops when a
   filename matches with other bytes. The reference image goes without its
   label file when another archive holds the same bytes, or when it is not
   labeled complete.
6. It adds held-out lines to `archives/held-out.txt`, for new images only. The
   corpus's placements, and which of them are held out, come from the corpus's
   images alone; a new image changes neither. A new image that shares a
   placement with a corpus image, in any archive, goes to that placement's
   side. When it shares one with two corpus placements, it is held out if
   either is. The other new images form new placements among themselves. In
   order of their first image's path, they carry on the count of the
   placements in all corpus archives whose reference image has the same bytes
   as the box's, and every fifth is held out with all its images. With no such
   archive the count starts at 1.
7. It takes the review fixes from the box's copy of the corpus, read at
   `GET <address>/corpus/changes`: the commit the copy is at, the files
   changed since and the files deleted since, each a path under `archives/`.
   A box that keeps no copy answers 404, and there are no fixes. A changed
   file whose bytes `main` holds, or a deleted file `main` does not hold, is
   left out: it was sent before. A deleted image's label file is deleted with
   it, whether the box lists it or not. When `main` changed one of the other
   files since the copy's commit, it stops and names the file. It copies each
   changed file from `GET <address>/corpus/<path>` into `archives/`, deletes
   each deleted file, and removes the held-out line of each deleted image. It
   lists every deletion and asks first; an answer other than `yes` stops it
   with the clone as it was. It prints each archive whose manifest changed.
   With no image to send with labels and no fixes, it says there is nothing on
   the box to submit and goes on with steps 9 and 12.
8. It runs the validator over the archives and the held-out list as CI does,
   against the clone's `HEAD`.
9. When the corpus, with the images and fixes of this run, holds an archive
   with the box's id whose exclusion zones differ from those of the box's
   archive, it prints a line that names the corpus archive and says its
   exclusion zones differ from the box's and were not sent. It leaves the
   corpus's zones as they are: they can be the newer ones, corrected in
   review. The exit code does not change.
10. It commits the archives and the held-out list in one commit on a branch
    from `main`, and pushes it to a branch `r49-submit/<id>-<commit>`. Whether
    the push succeeds or fails, the clone is back on `main` at `origin/main`
    with no commit of its own. It opens the pull request to `main` with `gh`,
    with what it added in its description followed by the pull request
    template, and turns on merge on green with rebase.

    Without write access, it pushes the branch to your fork instead. It
    makes the fork if there is none, and adds it to the clone as the git remote
    `fork` with `gh repo fork --remote --remote-name fork`, unless a remote
    already points to it. The remote stays in the clone. GitHub makes a fork in the background,
    so a push that fails is tried again for up to a minute. The command opens
    the pull request to `rails49/r49` from the fork's branch, without merge on
    green. It prints the pull request's address and that it waits for the
    maintainer, and ends without steps 11 and 12. Confirm the template's three
    statements on the pull request's page. The next run after the merge cleans
    the box. The branch stays in the fork.
11. It waits for the merge. When every check has passed and the pull request
    waits for a review, it merges it with `gh pr merge <url> --rebase
    --admin`, which merges for a person the rule on `main` lets bypass. When
    `gh` refuses, the command ends with a line saying the pull request waits
    for the maintainer; the next run cleans the box. A failed check stops it.
    After the merge it deletes the branch, brings `main` to `origin/main` and
    does step 1 again.
12. It has the box bring its copy of the corpus to `main` with
    `POST <address>/corpus/main`. A box that keeps no copy answers 404, and
    the command goes on. A 409 says the copy holds changes not yet sent; the
    command prints it, and the copy stays where it is.

To send a change the maintainer asked for without write access, correct the
labels or images on the box, close the pull request, and run the command again.
It opens a new pull request. The command does not update an open one.

It copies files as they are and writes no JSON. It prints what it deleted from
the box, what it added, what it left alone, each held-out line it added, each
review fix, exclusion zones that differ, and the pull request.

Exit codes: 0 done, 1 refused with the clone unchanged, 2 the tool failed. A
refusal is a clone not on `main`, with changes or ahead of `origin/main`, a
clone whose `origin` is not `rails49/r49` when you have no write access, a
filename that matches with other bytes, a fix to a file `main` changed since
the copy's commit, an answer other than `yes`, or a blocking rule, named by its
id.
