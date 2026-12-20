#!/usr/bin/env bash
# Writes protocol=, carnet=, cli= and gui=true|false to $GITHUB_OUTPUT from `changeset status`, and fails
# when code bundled into the cli changed since its last release without a changeset naming it.
set -euo pipefail

output="${GITHUB_OUTPUT:-/dev/stdout}"
branch="${RELEASE_BRANCH:-master}"

in_pre_mode() {
  [ -f .changeset/pre.json ] && [ "$(jq -r .mode .changeset/pre.json)" = "pre" ]
}

pnpm changeset status --output=changeset-status.json || true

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

protocol=$(released @rucher/protocol packages/protocol/package.json)
carnet=$(released @rucher/carnet packages/carnet/package.json)
cli=$(released @rucher/cli packages/cli/package.json)
# The GUI releases only when a pending changeset names it: changesets also bumps it as a dependent.
gui=false
if grep -lqs "^['\"]@rucher/gui['\"]:" .changeset/*.md ||
  { [ "$branch" = "master" ] && in_pre_mode && jq -r .version packages/gui/package.json | grep -q -- '-'; }; then
  gui=true
fi

# The other private packages and the plugin ship inside the CLI; only the GUI has a release line.
CLI_BUMPED=$cli bash "$(dirname "$0")/release-guard.sh" bundled
rm -f changeset-status.json

if [ "$protocol" != "true" ] && [ "$carnet" != "true" ] && [ "$cli" != "true" ] && [ "$gui" != "true" ]; then
  echo "::error::No pending changesets — nothing to release on $branch."
  exit 1
fi

echo "protocol=$protocol" >> "$output"
echo "carnet=$carnet" >> "$output"
echo "cli=$cli" >> "$output"
echo "gui=$gui" >> "$output"
