#!/usr/bin/env bash
# Moves the r49 pin of the one repository, rails49/rails49, to <version> in its
# checkout <dir>, with the one repository's own `scripts/r49_pin.py move`.
# Then pushes the branch r49/bump and opens the pull request from it, set to
# merge once the required check is green. An open bump pull request is
# updated in place. A checkout that already pins <version> gets no pull
# request. git and gh act as whoever runs this.
# Usage: scripts/bump.sh <dir> <version>
set -euo pipefail
dir=$1
version=$2
repo=rails49/rails49
branch=r49/bump

cd "$dir"
uv run scripts/r49_pin.py move "$version"
if git diff --quiet; then
  echo "$repo already pins $version"
  exit 0
fi
git switch -q -C "$branch"
git commit -qam "r49 pin moves to $version"
git push -qf origin "$branch"

title="r49 pin moves to $version"
body="Moves @rails49/r49 and rails49-r49 to [$version](https://github.com/rails49/r49/releases/tag/v$version). Merges itself when the gate is green."
url=$(gh pr list -R "$repo" --head "$branch" --json url --jq '.[0].url // ""')
if [ -n "$url" ]; then
  gh pr edit "$url" --title "$title" --body "$body"
else
  url=$(gh pr create -R "$repo" --base main --head "$branch" --title "$title" --body "$body")
fi
gh pr merge "$url" --auto --rebase
echo "$url"
