#!/usr/bin/env bash
# Expects PROTOCOL_BUMPED, CARNET_BUMPED, CLI_BUMPED and GUI_BUMPED (true|false), and RELEASE_CHANNEL stable
# (default) or beta; writes protocol_version, carnet_version, cli_version and gui_version to $GITHUB_OUTPUT.
set -euo pipefail

output="${GITHUB_OUTPUT:-/dev/stdout}"
channel="${RELEASE_CHANNEL:-stable}"

in_pre_mode() {
  [ -f .changeset/pre.json ] && [ "$(jq -r .mode .changeset/pre.json)" = "pre" ]
}

# A beta line lives in Changesets pre mode on staging; merging it into master must end it there.
case "$channel" in
  beta) in_pre_mode || pnpm changeset pre enter beta ;;
  stable) if in_pre_mode; then pnpm changeset pre exit; fi ;;
  *)
    echo "::error::unknown RELEASE_CHANNEL $channel"
    exit 1
    ;;
esac

pnpm changeset version

# Only the GUI has a release line: undo the bumps changesets gives the other private packages,
# and the GUI's own when no changeset named it.
for dir in packages/*/; do
  dir=${dir%/}
  [ "$(jq -r '.private // false' "$dir/package.json")" = "true" ] || continue
  if [ "$dir" = packages/gui ] && [ "${GUI_BUMPED:-false}" = "true" ]; then continue; fi
  git checkout -q -- "$dir"
  git clean -fdq -- "$dir"
done

protocol_version=$(jq -r .version packages/protocol/package.json)
carnet_version=$(jq -r .version packages/carnet/package.json)
cli_version=$(jq -r .version packages/cli/package.json)
gui_version=$(jq -r .version packages/gui/package.json)

# The plugin has no code of its own: it ships inside the CLI package.
set_json() {
  jq --arg version "$cli_version" "$2" "$1" > "$1.next"
  mv "$1.next" "$1"
}
set_json plugins/claude-code/.claude-plugin/plugin.json '.version = $version'

# The app that goes with this CLI, readable from the registry before installing it.
jq --arg app "$gui_version" '.appVersion = $app' packages/cli/package.json > cli.next
mv cli.next packages/cli/package.json

# Tauri takes the bundle version from its config, not from package.json.
jq --arg version "$gui_version" '.version = $version' packages/gui/src-tauri/tauri.conf.json > tauri.conf.next
mv tauri.conf.next packages/gui/src-tauri/tauri.conf.json

# changeset and jq rewrite files in their own style; the bump commit must pass `vp check`.
pnpm exec vp fmt

check_channel() {
  case "$channel:$1" in
    stable:*-*)
      echo "::error::prerelease version $1 — refusing to publish to stable"
      exit 1
      ;;
    beta:*-beta.*) ;;
    beta:*)
      echo "::error::version $1 is not a beta — refusing to publish to the beta channel"
      exit 1
      ;;
  esac
}
# Stable checks every package; a beta only what it bumps, since the others keep their stable version.
if [ "$channel" = "stable" ] || [ "${PROTOCOL_BUMPED:-false}" = "true" ]; then check_channel "$protocol_version"; fi
if [ "$channel" = "stable" ] || [ "${CARNET_BUMPED:-false}" = "true" ]; then check_channel "$carnet_version"; fi
if [ "$channel" = "stable" ] || [ "${CLI_BUMPED:-false}" = "true" ]; then check_channel "$cli_version"; fi
if [ "$channel" = "stable" ] || [ "${GUI_BUMPED:-false}" = "true" ]; then check_channel "$gui_version"; fi

RELEASE_CHANNEL="$channel" bash "$(dirname "$0")/release-guard.sh" version

git add -A
git diff --cached --binary > version-bump.patch
git reset -q
if [ ! -s version-bump.patch ]; then
  echo "::error::changeset version produced no diff"
  exit 1
fi

echo "protocol_version=$protocol_version" >> "$output"
echo "carnet_version=$carnet_version" >> "$output"
echo "cli_version=$cli_version" >> "$output"
echo "gui_version=$gui_version" >> "$output"
