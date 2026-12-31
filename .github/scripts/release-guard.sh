#!/usr/bin/env bash
# Usage: release-guard.sh synced | version | changesets | bundled
#   synced      HEAD contains the last stable release commit of each package.
#   version     each bumped package's version is above its last stable, and a beta is not a
#               pre-release of a released version (expects RELEASE_CHANNEL, PROTOCOL_BUMPED, CARNET_BUMPED,
#               CLI_BUMPED, GUI_BUMPED).
#   changesets  no pending changeset was already consumed by a stable release.
#   bundled     what ships inside the cli changed since its last release only with a changeset naming
#               it (expects CLI_BUMPED).
set -euo pipefail

PACKAGES="protocol carnet cli gui"
BUNDLED_PATHS=(packages/system packages/config packages/core packages/render packages/harness-claude-code
  packages/harness-grok-build packages/mcp packages/server plugins)

last_stable() {
  git for-each-ref --format='%(refname:short)' "refs/tags/$1-v*" |
    sed "s/^$1-v//" | grep -v -- '-' | sort -V | tail -1 || true
}

above() {
  [ "$1" != "$2" ] && [ "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -1)" = "$1" ]
}

package_json() {
  echo "packages/$1/package.json"
}

check_synced() {
  local pkg version commit failed=0
  for pkg in $PACKAGES; do
    version=$(last_stable "$pkg")
    [ -n "$version" ] || continue
    commit=$(git rev-parse "$pkg-v$version^{commit}")
    if ! git merge-base --is-ancestor "$commit" HEAD; then
      echo "::error::$pkg $version was released on master (${commit:0:7}) but this branch does not contain it. On staging, merge develop; on any other branch, merge master back first: git fetch origin && git merge origin/master, then push."
      failed=1
    fi
  done
  return "$failed"
}

bumped() {
  case "$1" in
    protocol) [ "${PROTOCOL_BUMPED:-false}" = "true" ] ;;
    carnet) [ "${CARNET_BUMPED:-false}" = "true" ] ;;
    cli) [ "${CLI_BUMPED:-false}" = "true" ] ;;
    gui) [ "${GUI_BUMPED:-false}" = "true" ] ;;
  esac
}

check_version() {
  local channel="${RELEASE_CHANNEL:-stable}" pkg version base stable failed=0
  for pkg in $PACKAGES; do
    bumped "$pkg" || continue
    version=$(jq -r .version "$(package_json "$pkg")")
    base="${version%%-*}"
    if git rev-parse -q --verify "refs/tags/$pkg-v$version" >/dev/null; then
      echo "::error::$pkg $version is already released (tag $pkg-v$version)."
      failed=1
      continue
    fi
    if [ "$channel" = "beta" ] && git rev-parse -q --verify "refs/tags/$pkg-v$base" >/dev/null; then
      echo "::error::$pkg $version is a pre-release of $base, already released. Merge develop, which holds the release, into staging so the beta line starts above $base."
      failed=1
      continue
    fi
    stable=$(last_stable "$pkg")
    if [ -n "$stable" ] && ! above "$base" "$stable"; then
      echo "::error::$pkg $version is not above the last stable $stable."
      failed=1
    fi
  done
  return "$failed"
}

check_changesets() {
  local released pending name commit failed=0 refs=(HEAD)
  # master holds the stable bumps even when this branch lacks them.
  if git rev-parse -q --verify "${MASTER_REF:-origin/master}" >/dev/null; then
    refs+=("${MASTER_REF:-origin/master}")
  fi
  # Only stable bumps release a changeset; a beta bump moves it into .changeset/pre/.
  released=$(git log "${refs[@]}" --diff-filter=D --name-only --format= \
    --grep='^CI : version bump \[skip ci\]$' -- '.changeset/*.md' | sort -u)
  for pending in .changeset/*.md; do
    [ -e "$pending" ] || continue
    name=$(basename "$pending")
    [ "$name" = "README.md" ] && continue
    if grep -qxF ".changeset/$name" <<<"$released"; then
      commit=$(git log "${refs[@]}" -1 --diff-filter=D --format=%h \
        --grep='^CI : version bump \[skip ci\]$' -- ".changeset/$name")
      echo "::error::.changeset/$name was already released by a stable (removed in $commit). Delete it, or merge master back if it came back through an old branch."
      failed=1
    fi
  done
  return "$failed"
}

check_bundled() {
  local last changed
  last=$(git describe --tags --abbrev=0 --match 'cli-v*' HEAD 2>/dev/null || true)
  [ -n "$last" ] && [ "${CLI_BUMPED:-false}" != "true" ] || return 0
  # Package READMEs stay in the repo; everything under plugins/ is copied into the cli package.
  changed=$(git diff --name-only "$last" HEAD -- "${BUNDLED_PATHS[@]}" | grep -v '^packages/[^/]*/README\.md$' || true)
  [ -n "$changed" ] || return 0
  echo "::error::These files ship inside @rucher/cli and changed since $last; add a changeset naming @rucher/cli:"
  echo "$changed"
  return 1
}

case "${1:-}" in
  synced) check_synced ;;
  version) check_version ;;
  changesets) check_changesets ;;
  bundled) check_bundled ;;
  *)
    echo "usage: $0 synced | version | changesets | bundled" >&2
    exit 2
    ;;
esac
