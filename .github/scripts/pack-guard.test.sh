#!/usr/bin/env bash
# Runs pack-guard.sh against throwaway package listings; needs bash and jq only.
set -euo pipefail

guard="$(cd "$(dirname "$0")" && pwd)/pack-guard.sh"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
failures=0

complete=(dist/cli.mjs package.json published.json plugin/.claude-plugin/plugin.json plugin/hooks/hooks.json
  plugin/skills/rucher/SKILL.md plugin/agents/implement.md)

package() {
  rm -rf "$root/cli"
  mkdir -p "$root/cli/plugin/.claude-plugin"
  printf '{"name": "@rucher/cli", "version": "%s"}\n' "$1" > "$root/cli/package.json"
  if [ -n "$2" ]; then
    printf '{"name": "rucher", "version": "%s"}\n' "$2" > "$root/cli/plugin/.claude-plugin/plugin.json"
  fi
}

# The listing as `pnpm pack --dry-run --json` prints it.
listing() {
  printf '%s\n' "$@" | jq -R '{path: .}' | jq -s '{name: "@rucher/cli", files: .}'
}

expect() {
  local outcome="$1" label="$2"
  shift 2
  if listing "$@" | bash "$guard" "$root/cli" > /dev/null 2>&1; then got=pass; else got=fail; fi
  if [ "$got" = "$outcome" ]; then
    echo "ok   $label"
  else
    echo "FAIL $label (expected $outcome, got $got)"
    failures=$((failures + 1))
  fi
}

without() {
  local path
  for path in "${complete[@]}"; do
    [ "$path" = "$1" ] || echo "$path"
  done
}

package 0.6.0-beta.1 0.6.0-beta.1
expect pass 'complete plugin' "${complete[@]}"
expect fail 'no plugin at all' dist/cli.mjs package.json published.json
expect fail 'not marked as published' $(without published.json)
expect fail 'no plugin.json' $(without plugin/.claude-plugin/plugin.json)
expect fail 'no hooks' $(without plugin/hooks/hooks.json)
expect fail 'no rucher skill' $(without plugin/skills/rucher/SKILL.md)
expect fail 'no agent' $(without plugin/agents/implement.md)

package 0.6.0-beta.1 0.5.0
expect fail 'plugin of another version' "${complete[@]}"

package 0.6.0-beta.1 ''
expect fail 'plugin.json listed but absent on disk' "${complete[@]}"

if [ "$failures" -gt 0 ]; then
  echo "$failures pack-guard test(s) failed"
  exit 1
fi
echo "pack-guard: all tests passed"
