#!/usr/bin/env bash
# Checks that detect-changes.sh reads the GUI from changeset status, not from the files on disk.
set -euo pipefail

detect="$(cd "$(dirname "$0")" && pwd)/detect-changes.sh"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
failures=0

status() {
  cat > "$root/status.json"
}

run() {
  local label="$1" expect_gui="$2"
  rm -f "$root/out"
  local out
  out=$(
    cd "$root/repo"
    CHANGESET_STATUS="$root/status.json" DETECT_CHANGES_SKIP_BUNDLED=1 RELEASE_BRANCH="${RELEASE_BRANCH:-staging}" \
      GITHUB_OUTPUT="$root/out" bash "$detect"
    cat "$root/out"
  )
  local got
  got=$(printf '%s\n' "$out" | awk -F= '/^gui=/{print $2}' | tail -1)
  if [ "$got" = "$expect_gui" ]; then
    echo "ok   $label"
  else
    echo "FAIL $label (expected gui=$expect_gui, got gui=$got)"
    echo "$out"
    failures=$((failures + 1))
  fi
}

mkdir -p "$root/repo/packages/protocol" "$root/repo/packages/carnet" "$root/repo/packages/cli" \
  "$root/repo/packages/gui" "$root/repo/.changeset"
printf '{"name":"@rucher/protocol","version":"0.1.0"}\n' > "$root/repo/packages/protocol/package.json"
printf '{"name":"@rucher/carnet","version":"0.1.0"}\n' > "$root/repo/packages/carnet/package.json"
printf '{"name":"@rucher/cli","version":"0.1.0"}\n' > "$root/repo/packages/cli/package.json"
printf '{"name":"@rucher/gui","version":"0.1.0-beta.0"}\n' > "$root/repo/packages/gui/package.json"
echo '{"mode":"pre"}' > "$root/repo/.changeset/pre.json"
# A changeset file naming the GUI that changeset status does not list must not bump the GUI.
printf '%s\n' '---' "'@rucher/gui': minor" '---' 'layout' > "$root/repo/.changeset/release-gui-deb.md"

status <<'EOF'
{"releases":[{"name":"@rucher/cli","changesets":["cli-fix"]}]}
EOF
run 'a later beta with no GUI changeset' false

status <<'EOF'
{"releases":[{"name":"@rucher/gui","changesets":[]},{"name":"@rucher/protocol","changesets":["proto"]}]}
EOF
run 'a dependent GUI bump is not a GUI release' false

status <<'EOF'
{"releases":[{"name":"@rucher/gui","changesets":["release-gui-layout"]}]}
EOF
run 'a pending GUI changeset releases the GUI' true

printf '{"name":"@rucher/gui","version":"0.1.0-beta.3"}\n' > "$root/repo/packages/gui/package.json"
status <<'EOF'
{"releases":[]}
EOF
# Empty status on master leaving pre mode still releases a beta GUI.
rm -f "$root/out"
if (
  cd "$root/repo"
  CHANGESET_STATUS="$root/status.json" DETECT_CHANGES_SKIP_BUNDLED=1 RELEASE_BRANCH=master \
    GITHUB_OUTPUT="$root/out" bash "$detect"
  grep -q '^gui=true$' "$root/out"
); then
  echo "ok   master leaving pre mode releases a beta GUI"
else
  echo "FAIL master leaving pre mode releases a beta GUI"
  cat "$root/out" || true
  failures=$((failures + 1))
fi

if [ "$failures" -gt 0 ]; then
  echo "$failures detect-changes test(s) failed"
  exit 1
fi
echo "detect-changes: all tests passed"
