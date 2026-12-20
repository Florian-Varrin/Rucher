#!/usr/bin/env bash
# Writes protocol=, carnet=, cli= and gui=true|false to $GITHUB_OUTPUT from `changeset status`, and fails
# when code bundled into the cli changed since its last release without a changeset naming it.
set -euo pipefail

output="${GITHUB_OUTPUT:-/dev/stdout}"
branch="${RELEASE_BRANCH:-master}"

in_pre_mode() {
  [ -f .changeset/pre.json ] && [ "$(jq -r .mode .changeset/pre.json)" = "pre" ]
}

if [ -n "${CHANGESET_STATUS:-}" ]; then
  cp "$CHANGESET_STATUS" changeset-status.json
else
  pnpm changeset status --output=changeset-status.json || true
fi

if [ ! -s changeset-status.json ] && ! { [ "$branch" = "master" ] && in_pre_mode; }; then
  echo "::error::No changeset status output — nothing to release on $branch."
  exit 1
fi

# Leaving pre mode on master releases every package still on a beta version, even when its
# changesets were already used by the betas and changeset status no longer lists them.
released() {
  if [ -s changeset-status.json ] &&
    jq -e --arg name "$1" 'any(.releases[]; .name == $name)' changeset-status.json >/dev/null; then
    echo true
  elif [ "$branch" = "master" ] && in_pre_mode && jq -r .version "$2" | grep -q -- '-'; then
    echo true
  else
    echo false
  fi
}

# The GUI releases only when a pending changeset names it. A dependent bump lists the GUI with an
# empty changesets array: that is not a GUI release.
gui_released() {
  if [ -s changeset-status.json ] &&
    jq -e 'any(.releases[]; .name == "@rucher/gui" and ((.changesets // []) | length > 0))' \
      changeset-status.json >/dev/null; then
    echo true
  elif [ "$branch" = "master" ] && in_pre_mode &&
    jq -r .version packages/gui/package.json | grep -q -- '-'; then
    echo true
  else
    echo false
  fi
}

protocol=$(released @rucher/protocol packages/protocol/package.json)
carnet=$(released @rucher/carnet packages/carnet/package.json)
cli=$(released @rucher/cli packages/cli/package.json)
gui=$(gui_released)

# The other private packages and the plugin ship inside the CLI; only the GUI has a release line.
if [ "${DETECT_CHANGES_SKIP_BUNDLED:-}" != 1 ]; then
  CLI_BUMPED=$cli bash "$(dirname "$0")/release-guard.sh" bundled
fi
rm -f changeset-status.json

if [ "$protocol" != "true" ] && [ "$carnet" != "true" ] && [ "$cli" != "true" ] && [ "$gui" != "true" ]; then
  echo "::error::No pending changesets — nothing to release on $branch."
  exit 1
fi

echo "protocol=$protocol" >> "$output"
echo "carnet=$carnet" >> "$output"
echo "cli=$cli" >> "$output"
echo "gui=$gui" >> "$output"
