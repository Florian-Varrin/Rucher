#!/usr/bin/env bash
# Runs pack-guard.sh against throwaway tarballs, and checks what the release jobs publish; needs bash, tar and jq only.
set -euo pipefail

guard="$(cd "$(dirname "$0")" && pwd)/pack-guard.sh"
workflows="$(dirname "$guard")/../workflows"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
failures=0

complete=(dist/cli.mjs published.json plugin/.claude-plugin/plugin.json plugin/hooks/hooks.json
  plugin/skills/rucher/SKILL.md plugin/agents/implement.md)

# A tarball laid out as `pnpm pack` writes it, holding package.json and the listed files.
# The first argument is the CLI version, the second the plugin's.
pack() {
  local version="$1" plugin="$2" path
  shift 2
  rm -rf "$root/package" "$root/cli.tgz"
  mkdir "$root/package"
  printf '{"name": "@rucher/cli", "version": "%s"}\n' "$version" > "$root/package/package.json"
  for path in "$@"; do
    mkdir -p "$(dirname "$root/package/$path")"
    echo '{}' > "$root/package/$path"
    [ "$path" != plugin/.claude-plugin/plugin.json ] ||
      printf '{"name": "rucher", "version": "%s"}\n' "$plugin" > "$root/package/$path"
  done
  tar -czf "$root/cli.tgz" -C "$root" package
}

check() {
  local outcome="$1" label="$2"
  if bash "$guard" "$root/cli.tgz" > /dev/null 2>&1; then got=pass; else got=fail; fi
  if [ "$got" = "$outcome" ]; then
    echo "ok   $label"
  else
    echo "FAIL $label (expected $outcome, got $got)"
    failures=$((failures + 1))
  fi
}

expect() {
  local outcome="$1" label="$2"
  shift 2
  pack 0.6.0-beta.1 0.6.0-beta.1 "$@"
  check "$outcome" "$label"
}

without() {
  local path
  for path in "${complete[@]}"; do
    [ "$path" = "$1" ] || echo "$path"
  done
}

expect pass 'complete plugin' "${complete[@]}"
expect fail 'no plugin at all' dist/cli.mjs published.json
expect fail 'not marked as published' $(without published.json)
expect fail 'no plugin.json' $(without plugin/.claude-plugin/plugin.json)
expect fail 'no hooks' $(without plugin/hooks/hooks.json)
expect fail 'no rucher skill' $(without plugin/skills/rucher/SKILL.md)
expect fail 'no agent' $(without plugin/agents/implement.md)

pack 0.6.0-beta.1 0.5.0 "${complete[@]}"
check fail 'plugin of another version'

rm "$root/cli.tgz"
check fail 'no tarball'

# The release jobs must publish the very file they checked, packed once.
for workflow in staging production; do
  job=$(awk '/^  [a-z-]+:$/ { inside = $1 == "publish-cli:" } inside' "$workflows/$workflow.yml")
  packed=$(grep -o 'pnpm pack .*' <<< "$job" || true)
  checked=$(grep -o 'pack-guard\.sh .*' <<< "$job" || true)
  published=$(grep -o 'pnpm publish [^ ]*' <<< "$job" || true)
  if [ "$packed" = 'pnpm pack --out "$RUNNER_TEMP/rucher-cli.tgz"' ] &&
    [ "$checked" = 'pack-guard.sh "$RUNNER_TEMP/rucher-cli.tgz"' ] &&
    [ "$published" = 'pnpm publish "$RUNNER_TEMP/rucher-cli.tgz"' ]; then
    echo "ok   $workflow publishes the tarball it checked"
  else
    echo "FAIL $workflow publishes the tarball it checked"
    failures=$((failures + 1))
  fi
done

if [ "$failures" -gt 0 ]; then
  echo "$failures pack-guard test(s) failed"
  exit 1
fi
echo "pack-guard: all tests passed"
