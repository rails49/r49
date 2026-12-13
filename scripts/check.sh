#!/usr/bin/env bash
# The gate, which CI runs as it is: @rails49/r49's tests and conformance
# runner; rails49-r49's ruff, black, pyright, tests and conformance runner;
# the same ruff, black and pyright over the validator's read.py and
# scripts/convert-v4.py; r49-validate's tests; r49-submit's ruff, black,
# pyright and tests; the check that every Markdown link goes somewhere; the
# two packages' one version, and their conformance cases run as installed;
# the comparison of the two packages over the corpus; the release's bump
# command against a checkout; and r49-validate itself
# over CONTRIBUTING.md's capture table, every corpus archive and the held-out
# list.
# `r49-validate list` names the corpus.
set -euo pipefail
cd "$(dirname "$0")/.."

if command -v pnpm >/dev/null; then pnpm=(pnpm); else pnpm=(corepack pnpm); fi
export COREPACK_ENABLE_DOWNLOAD_PROMPT=0

# @rails49/doc-links reads rails49 links through GitHub's REST API.
if [ -z "${GITHUB_TOKEN:-}" ]; then
  GITHUB_TOKEN=$(gh auth token)
  export GITHUB_TOKEN
fi

# TypeScript: build, types, and every package's tests. @rails49/r49's walk the
# conformance cases.
# A modules directory made on another platform is purged and relinked
# without asking.
"${pnpm[@]}" install --frozen-lockfile --config.confirmModulesPurge=false
"${pnpm[@]}" -r build
"${pnpm[@]}" -r typecheck
"${pnpm[@]}" -r test

# Python: rails49-r49's lint, types and tests, which walk the conformance
# cases; and the same lint and types over the validator's read.py and the
# version 4 conversion script.
scripts=(../../tools/r49-validate/read.py ../../scripts/convert-v4.py)
(
  cd packages/r49-py
  uv sync --locked
  uv run --locked ruff check --config pyproject.toml . "${scripts[@]}"
  uv run --locked black --config pyproject.toml --check . "${scripts[@]}"
  uv run --locked pyright . "${scripts[@]}"
  uv run --locked pytest -q
)

# r49-submit's lint, types and tests. Its tests run the validator built above.
(
  cd tools/r49-submit
  uv sync --locked
  uv run --locked ruff check --config pyproject.toml .
  uv run --locked black --config pyproject.toml --check .
  uv run --locked pyright .
  uv run --locked pytest -q
)

validate=(node tools/r49-validate/dist/cli.js)

corpus=()
while IFS= read -r -d '' path; do corpus+=("$path"); done \
  < <("${validate[@]}" list)

# The two packages carry one version, and pass the conformance cases as they
# install.
./scripts/version.sh >/dev/null
packages=$(mktemp -d "${TMPDIR:-/tmp}/r49-out.XXXXXX")
python=$(mktemp "${TMPDIR:-/tmp}/r49-python.XXXXXX")
trap 'rm -rf "$packages" "$python"' EXIT
./scripts/check-packages.sh "$packages"

# The two packages must read every corpus archive alike. An empty corpus is
# skipped: bash 3.2 under set -u calls an empty "${corpus[@]}" unbound.
if [ ${#corpus[@]} -gt 0 ]; then
  uv run --project packages/r49-py --locked python tools/r49-validate/read.py \
    "${corpus[@]}" > "$python"
  "${validate[@]}" readers --python "$python" "${corpus[@]}"
fi

# The release's last step, the bump pull request in the one repository.
./scripts/bump.test.sh

# The validator: the capture table, then the corpus, then the held-out list.
"${validate[@]}" guidance --check CONTRIBUTING.md
if [ ${#corpus[@]} -gt 0 ]; then
  "${validate[@]}" -- "${corpus[@]}" >/dev/null
fi
"${validate[@]}" held-out
