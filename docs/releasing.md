# Releasing the packages

A tag `vX.Y.Z` on `main` publishes `@rails49/r49` to npm and `rails49-r49` to
PyPI with version `X.Y.Z`, makes a GitHub Release with generated notes, and
opens the pull request that moves the one repository's pin. Package versions
follow semver and are separate from the format version.

1. In a pull request, set the same version in `packages/r49/package.json` and
   `packages/r49-py/pyproject.toml`. The gate fails if they differ.
2. Merge it.
3. Tag the merge commit on `main` and push the tag:

   ```sh
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

The last job, `bump`, runs [`scripts/bump.sh`](../scripts/bump.sh) on a clone
of the one repository, `rails49/rails49`, which
[`docs/PINS.md`](https://github.com/rails49/rails49/blob/main/docs/PINS.md)
lists. It waits until npm and PyPI both list `X.Y.Z`, for up to 15 minutes.
npm can take several minutes after the `npm` job ends.
Then it moves both packages to `X.Y.Z` with that repository's
`scripts/r49_pin.py move`, pushes the branch
`r49/bump`, and opens the pull request from it, or updates the one already
open. The pull request merges itself when its `gate` check is green. A version
the one repository already pins opens none. The next installation release
carries the new pin to the box.

The job acts as the `rails49-bump` App. The repository variable
`BUMP_APP_CLIENT_ID` holds the App's client ID and the secret `BUMP_APP_KEY`
its private key. The App needs write access to the contents and pull requests
of `rails49/rails49`.
If the job fails, for example because a registry does not list the new version
within the 15 minutes, re-run it.

The [release workflow](../.github/workflows/release.yml) publishes nothing for a
tag that is not `vX.Y.Z`, not on `main`, or not the packages' version. It
publishes the files it ran the conformance cases against.

If one registry's publish fails, re-run that job. Neither registry accepts a
version twice, so a version that was published stays published.
