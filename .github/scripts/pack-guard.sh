#!/usr/bin/env bash
# Usage: pnpm pack --dry-run --json | pack-guard.sh <cli package dir>
# Fails when the CLI tarball would ship without its plugin or its published.json, or with a plugin of another version:
# pnpm packs a missing `files` entry silently.
set -euo pipefail

dir="$1"
listing=$(jq -r '.files[].path')
failed=0

for path in published.json plugin/.claude-plugin/plugin.json plugin/hooks/hooks.json plugin/skills/rucher/SKILL.md; do
  if ! grep -qxF "$path" <<< "$listing"; then
    echo "::error::$path missing from the packed CLI"
    failed=1
  fi
done
if ! grep -qx 'plugin/agents/[^/]*\.md' <<< "$listing"; then
  echo "::error::no plugin agent in the packed CLI"
  failed=1
fi

package_version=$(jq -r .version "$dir/package.json")
plugin_version=$(jq -r .version "$dir/plugin/.claude-plugin/plugin.json" 2> /dev/null || echo none)
if [ "$plugin_version" != "$package_version" ]; then
  echo "::error::packed plugin version $plugin_version differs from the CLI version $package_version"
  failed=1
fi

exit "$failed"
