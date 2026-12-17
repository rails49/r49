#!/usr/bin/env bash
# The tests of scripts/bump.sh, run by the gate. Each runs the command in a
# checkout of a stand-in one repository whose origin is a local bare
# repository. A stand-in `gh` on PATH records each call, and a stand-in
# scripts/r49_pin.py moves the pin in r49.toml only, as the real one does
# before it locks the lockfiles again. A stand-in `curl` answers for npm and
# PyPI, and a stand-in `sleep` records each call and returns at once.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
failed=0

fail() {
  echo "FAIL $test: $*" >&2
  failed=1
}

# A fresh origin, a checkout of it at `main` pinning 0.6.0, and the stand-ins.
# With $1 set, gh reports that URL as the open bump pull request. Each registry
# lists 0.7.0 once the script has slept as often as $work/npm or $work/pypi
# says. Until then its first request fails and later ones list similar versions.
setup() {
  work=$(mktemp -d "${TMPDIR:-/tmp}/bump-test.XXXXXX")
  git init -q --bare -b main "$work/origin.git"
  checkout=$work/checkout
  mkdir -p "$checkout/scripts" "$work/bin"
  cat > "$checkout/r49.toml" <<'EOF'
"@rails49/r49" = "0.6.0"
"rails49-r49" = "0.6.0"
EOF
  cat > "$checkout/scripts/r49_pin.py" <<'EOF'
import pathlib, re, sys
assert sys.argv[1] == "move"
pins = pathlib.Path("r49.toml")
pins.write_text(re.sub(r'= "[^"]*"', f'= "{sys.argv[2]}"', pins.read_text()))
# Running the real tool leaves an untracked bytecode folder behind.
pathlib.Path("scripts/__pycache__").mkdir(exist_ok=True)
pathlib.Path("scripts/__pycache__/checkout.pyc").write_text("")
EOF
  git -C "$checkout" init -q -b main
  git -C "$checkout" config user.name t
  git -C "$checkout" config user.email t@example.org
  git -C "$checkout" add -A
  git -C "$checkout" commit -qm start
  git -C "$checkout" remote add origin "$work/origin.git"
  git -C "$checkout" push -q origin main

  cat > "$work/bin/gh" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" >> "$work/gh.log"
case "\$1 \$2" in
  "pr list") echo "${1:-}" ;;
  "pr create") echo https://github.example.org/rails49/rails49/pull/7 ;;
esac
EOF
  cat > "$work/bin/curl" <<EOF
#!/usr/bin/env bash
slept=\$(wc -l < "$work/sleep.log")
# Prints the answer \$2 once the registry \$1 lists 0.7.0, and \$3 before.
answer() {
  if [ "\$slept" -ge "\$(cat "$work/\$1")" ]; then echo "\$2"; return; fi
  [ "\$slept" -gt 0 ] || exit 22
  echo "\$3"
}
case "\$*" in
  *"Accept: application/vnd.npm.install-v1+json"*https://registry.npmjs.org/@rails49%2fr49*)
    answer npm '{"versions": {"0.6.0": {}, "0.7.0": {}}}' \
      '{"versions": {"0.6.0": {}, "0.7.01": {}, "10.7.0": {}}}' ;;
  *"Accept: application/vnd.pypi.simple.v1+json"*https://pypi.org/simple/rails49-r49/*)
    answer pypi '{"versions": ["0.6.0", "0.7.0"]}' \
      '{"versions": ["0.6.0", "0.7.01", "10.7.0"]}' ;;
  *) echo "unexpected request: \$*" >&2; exit 1 ;;
esac
EOF
  # Fails after 100 calls, so that a script that never gives up ends.
  cat > "$work/bin/sleep" <<EOF
#!/usr/bin/env bash
echo "\$*" >> "$work/sleep.log"
[ "\$(wc -l < "$work/sleep.log")" -le 100 ]
EOF
  chmod +x "$work/bin/gh" "$work/bin/curl" "$work/bin/sleep"
  : > "$work/gh.log"
  : > "$work/sleep.log"
  echo 0 > "$work/npm"
  echo 0 > "$work/pypi"
}

bump() {
  PATH="$work/bin:$PATH" "$here/bump.sh" "$checkout" "$1" > "$work/out" 2>&1
}

test="a new version opens one pull request set to merge on a green gate"
setup
bump 0.7.0 || fail "exit $?: $(cat "$work/out")"
if ! git -C "$work/origin.git" show r49/bump:r49.toml | grep -q '"rails49-r49" = "0.7.0"'; then
  fail "the pushed branch does not pin 0.7.0"
fi
count=$(git -C "$work/origin.git" rev-list --count main..r49/bump)
[ "$count" = 1 ] || fail "the branch holds $count commits, not 1"
if git -C "$work/origin.git" ls-tree -r --name-only r49/bump | grep -q __pycache__; then
  fail "the commit holds the untracked bytecode"
fi
created=$(grep -c '^pr create' "$work/gh.log" || true)
[ "$created" = 1 ] || fail "$created pull requests created"
grep -q '^pr create .*--head r49/bump' "$work/gh.log" || fail "no pull request from r49/bump"
grep -q '^pr merge https://github.example.org/rails49/rails49/pull/7 --auto --rebase$' "$work/gh.log" ||
  fail "auto-merge not set: $(cat "$work/gh.log")"
[ -s "$work/sleep.log" ] && fail "it slept with both registries listing the version"
rm -rf "$work"

test="the pull request waits until both registries list the version"
for polls in "3 0" "0 3" "2 3"; do
  setup
  echo "${polls% *}" > "$work/npm"
  echo "${polls#* }" > "$work/pypi"
  bump 0.7.0 || fail "npm, PyPI after $polls: exit $?: $(cat "$work/out")"
  slept=$(tr '\n' ' ' < "$work/sleep.log")
  [ "$slept" = "15 15 15 " ] || fail "npm, PyPI after $polls: slept '$slept'"
  grep -q '^pr create .*--head r49/bump' "$work/gh.log" ||
    fail "npm, PyPI after $polls: no pull request from r49/bump"
  rm -rf "$work"
done

test="a version a registry never lists fails after 15 minutes and opens nothing"
while read -r npm pypi names; do
  setup
  echo "$npm" > "$work/npm"
  echo "$pypi" > "$work/pypi"
  bump 0.7.0 && fail "$names: exit 0"
  tail -n 1 "$work/out" | grep -q "0\.7\.0 .*by $names after 15 minutes$" ||
    fail "$names: the error is: $(tail -n 1 "$work/out")"
  slept=$(awk '{ s += $1 } END { print s }' "$work/sleep.log")
  [ "$slept" = 900 ] || fail "$names: slept $slept seconds, not 900"
  [ -s "$work/gh.log" ] && fail "$names: gh was called: $(cat "$work/gh.log")"
  git -C "$work/origin.git" rev-parse -q --verify r49/bump > /dev/null &&
    fail "$names: a branch was pushed"
  rm -rf "$work"
done <<'EOF'
999 0 npm
0 999 PyPI
999 999 npm and PyPI
EOF

test="a version the one repository already pins opens no pull request"
setup
bump 0.6.0 || fail "exit $?: $(cat "$work/out")"
[ -s "$work/gh.log" ] && fail "gh was called: $(cat "$work/gh.log")"
git -C "$work/origin.git" rev-parse -q --verify r49/bump > /dev/null && fail "a branch was pushed"
rm -rf "$work"

test="an open bump pull request is updated, and no other is opened"
setup https://github.example.org/rails49/rails49/pull/3
bump 0.7.0 || fail "exit $?: $(cat "$work/out")"
grep -q '^pr create' "$work/gh.log" && fail "a second pull request was opened"
grep -q '^pr edit https://github.example.org/rails49/rails49/pull/3 --title r49 pin moves to 0.7.0' "$work/gh.log" ||
  fail "the open pull request was not retitled: $(cat "$work/gh.log")"
grep -q '^pr merge https://github.example.org/rails49/rails49/pull/3 --auto --rebase$' "$work/gh.log" ||
  fail "auto-merge not set on the open pull request"
rm -rf "$work"

exit $failed
