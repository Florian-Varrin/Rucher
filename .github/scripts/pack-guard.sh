#!/usr/bin/env bash
# Usage: pack-guard.sh <cli tarball>
# Fails when the CLI tarball would ship without its plugin or its published.json, or with a plugin of another version:
# pnpm packs a missing `files` entry silently.
set -euo pipefail

tarball="$1"
listing=$(tar -tzf "$tarball" | sed 's|^package/||')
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

# The version a packed JSON file declares, or none.
packed_version() {
  tar -xzOf "$tarball" "package/$1" 2> /dev/null | jq -r '.version // "none"' || echo none
}

package_version=$(packed_version package.json)
plugin_version=$(packed_version plugin/.claude-plugin/plugin.json)
if [ "$plugin_version" != "$package_version" ]; then
  echo "::error::packed plugin version $plugin_version differs from the CLI version $package_version"
  failed=1
fi

exit "$failed"
