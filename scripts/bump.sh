#!/usr/bin/env bash
# Moves the r49 pin of the one repository, rails49/rails49, to <version> in its
# checkout <dir>, with the one repository's own `scripts/r49_pin.py move`.
# Waits first until npm and PyPI list <version>, and fails after 15 minutes.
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

# Whether the package metadata at <url>, of type <accept>, passes the jq
# <filter>. A failed request does not.
lists() {
  local url=$1 accept=$2 filter=$3
  curl -fsS --max-time 10 -H "Accept: $accept" "$url" |
    jq -e --arg version "$version" "$filter" > /dev/null
}

waited=0
while true; do
  missing=
  lists https://registry.npmjs.org/@rails49%2fr49 \
    application/vnd.npm.install-v1+json \
    '.versions | has($version)' || missing=npm
  lists https://pypi.org/simple/rails49-r49/ \
    application/vnd.pypi.simple.v1+json \
    '.versions | any(. == $version)' || missing="${missing:+$missing and }PyPI"
  [ -n "$missing" ] || break
  if [ "$waited" -ge 900 ]; then
    echo "$version is not listed by $missing after 15 minutes" >&2
    exit 1
  fi
  echo "$version is not yet listed by $missing"
  sleep 15
  waited=$((waited + 15))
done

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
