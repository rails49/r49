# An archive is a zip or a folder, and the corpus stores folders

*Superseded by [#104](https://github.com/rails49/r49/issues/104): an archive is a folder, and the zip form is deleted.*

Resolves [#86](https://github.com/rails49/r49/issues/86), under the spec [#79](https://github.com/rails49/r49/issues/79). Supersedes [ADR-0020](0020-an-archive-is-a-zip-or-a-folder.md).

An archive is a zip or a folder named `*.r49`, with the same contents and rules. A server adds an image to a folder without rewriting the rest, and any static server serves the files one at a time, so the per-file HTTP form needs no API of its own. `version` stays 4, under [ADR-0008](0008-v4-only-and-optional-fields-add-no-version.md): a reader that knows only zips refuses a folder and misreads nothing.

ADR-0020 kept the corpus zip only. The corpus now stores folders only, and refuses a zip under `archives/`. Each update to a zip added a new copy of the whole file to git's history. The repository had grown to about 550 MB, almost all of it repeated copies of three ceiling archives close to GitHub's 100 MB file limit. In a folder, an update adds its new image files and changes the manifest, and `git push` uploads only the files GitHub does not hold yet. A box keeps its archive as a folder, so a submission from a box read it file by file and wrote only what changed. With one form in the corpus, the validator and the workflows read one layout.

The switch ran in [#84](https://github.com/rails49/r49/issues/84), which unpacked every corpus archive to a folder. [CONTRIBUTING.md](../../CONTRIBUTING.md#submitting) has the layout, and [FORMAT.md § Corpus rules](../../FORMAT.md#corpus-rules) the rule.
