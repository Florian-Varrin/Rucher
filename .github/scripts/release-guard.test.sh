#!/usr/bin/env bash
# Runs release-guard.sh against throwaway repositories; needs bash, git and jq only.
set -euo pipefail

guard="$(cd "$(dirname "$0")" && pwd)/release-guard.sh"
export MASTER_REF=main
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
failures=0

repo() {
  local dir="$root/$1"
  mkdir -p "$dir/packages/protocol" "$dir/packages/carnet" "$dir/packages/cli" "$dir/packages/gui" "$dir/.changeset"
  cd "$dir"
  git init -q -b main
  git config user.name test
  git config user.email test@example.invalid
  set_version protocol 0.1.0
  set_version carnet 0.1.0
  set_version cli 0.1.0
  set_version gui 0.1.0
  echo '# Changesets' > .changeset/README.md
  git add -A
  git commit -q -m init
}

set_version() {
  printf '{"name": "@rucher/%s", "version": "%s"}\n' "$1" "$2" > "packages/$1/package.json"
}

expect() {
  local outcome="$1" label="$2"
  shift 2
  if "$@" >/dev/null 2>&1; then got=pass; else got=fail; fi
  if [ "$got" = "$outcome" ]; then
    echo "ok   $label"
  else
    echo "FAIL $label (expected $outcome, got $got)"
    failures=$((failures + 1))
  fi
}

# Without any stable tag, every check passes.
repo fresh
expect pass 'synced with no stable tag' bash "$guard" synced
expect pass 'changesets with no stable tag' bash "$guard" changesets

# A stable release on main, and a branch forked before it.
repo synced
git checkout -q -b staging
git checkout -q main
echo '---' > .changeset/shipped.md
git add -A && git commit -q -m 'add shipped'
git checkout -q staging
git merge -q main
git checkout -q main
set_version carnet 0.2.0
set_version cli 0.2.0
git rm -q .changeset/shipped.md
git add -A && git commit -q -m 'CI : version bump [skip ci]'
git tag carnet-v0.2.0 && git tag cli-v0.2.0
expect pass 'synced on the release branch' bash "$guard" synced
git checkout -q staging
expect fail 'synced on a branch missing the release' bash "$guard" synced
expect fail 'changesets: a shipped changeset still pending' bash "$guard" changesets
git merge -q main
expect pass 'synced after merging the release back' bash "$guard" synced
expect pass 'changesets after merging the release back' bash "$guard" changesets

# A beta bump moves a changeset into pre/: that does not release it.
repo beta-move
mkdir -p .changeset/pre
echo '---' > .changeset/pending.md
git add -A && git commit -q -m 'add pending'
git mv .changeset/pending.md .changeset/pre/pending.md
git commit -q -m 'CI : beta version bump [skip ci]'
git mv .changeset/pre/pending.md .changeset/pending.md
git commit -q -m 'back to the root'
expect pass 'changesets ignore a beta move into pre/' bash "$guard" changesets

# Versions against the last stable.
repo versions
set_version carnet 0.2.0 && git add -A && git commit -q -m release && git tag carnet-v0.2.0
set_version carnet 0.2.0-beta.7
expect fail 'beta of a released version' env RELEASE_CHANNEL=beta CARNET_BUMPED=true bash "$guard" version
set_version carnet 0.3.0-beta.0
expect pass 'beta above the last stable' env RELEASE_CHANNEL=beta CARNET_BUMPED=true bash "$guard" version
set_version carnet 0.2.0
expect fail 'stable equal to the last stable' env RELEASE_CHANNEL=stable CARNET_BUMPED=true bash "$guard" version
set_version carnet 0.1.9
expect fail 'stable below the last stable' env RELEASE_CHANNEL=stable CARNET_BUMPED=true bash "$guard" version
set_version carnet 0.10.0
expect pass 'stable above, compared as versions' env RELEASE_CHANNEL=stable CARNET_BUMPED=true bash "$guard" version
set_version carnet 0.2.0-beta.7
expect pass 'an unbumped package is not checked' env RELEASE_CHANNEL=beta CARNET_BUMPED=false bash "$guard" version
set_version protocol 0.2.0 && git add -A && git commit -q -m release && git tag protocol-v0.2.0
set_version protocol 0.2.0-beta.1
expect fail 'protocol: beta of a released version' env RELEASE_CHANNEL=beta PROTOCOL_BUMPED=true bash "$guard" version
set_version protocol 0.3.0-beta.0
expect pass 'protocol: beta above the last stable' env RELEASE_CHANNEL=beta PROTOCOL_BUMPED=true bash "$guard" version
git tag gui-v0.1.0
expect fail 'gui: already released' env RELEASE_CHANNEL=stable GUI_BUMPED=true bash "$guard" version

# A protocol release missing from a branch.
repo protocol-synced
git checkout -q -b staging
git checkout -q main
git commit -q --allow-empty -m 'protocol release'
git tag protocol-v0.1.0
git checkout -q staging
expect fail 'synced on a branch missing a protocol release' bash "$guard" synced

# Code bundled into the cli needs a cli changeset, a plugin skill included.
repo bundled
mkdir -p packages/core plugins/claude-code/skills/rucher
echo a > packages/core/a.ts && echo a > packages/core/README.md
echo a > plugins/claude-code/skills/rucher/SKILL.md
git add -A && git commit -q -m release && git tag cli-v0.1.0
expect pass 'bundled: nothing changed' bash "$guard" bundled
echo b > packages/core/README.md && git commit -qam readme
expect pass 'bundled: a package README only' bash "$guard" bundled
echo b > plugins/claude-code/skills/rucher/SKILL.md && git commit -qam skill
expect fail 'bundled: a plugin skill without a cli changeset' bash "$guard" bundled
expect pass 'bundled: a plugin skill with a cli changeset' env CLI_BUMPED=true bash "$guard" bundled
git tag cli-v0.1.1
echo b > packages/core/a.ts && git commit -qam code
expect fail 'bundled: core code since the last cli tag' bash "$guard" bundled
git tag cli-v0.1.2
mkdir -p packages/server && echo a > packages/server/a.ts && git add -A && git commit -qm server
expect fail 'bundled: server code since the last cli tag' bash "$guard" bundled

if [ "$failures" -gt 0 ]; then
  echo "$failures release-guard test(s) failed"
  exit 1
fi
echo "release-guard: all tests passed"
