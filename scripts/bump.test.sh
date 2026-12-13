#!/usr/bin/env bash
# The tests of scripts/bump.sh, run by the gate. Each runs the command in a
# checkout of a stand-in one repository whose origin is a local bare
# repository. A stand-in `gh` on PATH records each call, and a stand-in
# scripts/r49_pin.py moves the pin in r49.toml only, as the real one does
# before it locks the lockfiles again.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
failed=0

fail() {
  echo "FAIL $test: $*" >&2
  failed=1
}

# A fresh origin, a checkout of it at `main` pinning 0.6.0, and a gh stand-in.
# With $1 set, gh reports that URL as the open bump pull request.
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
  chmod +x "$work/bin/gh"
  : > "$work/gh.log"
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
rm -rf "$work"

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
