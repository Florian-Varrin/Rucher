#!/usr/bin/env bash
# Runs beta-tag.sh against an npm that only records what it is asked; needs bash and jq only.
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/beta-tag.sh"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
export calls="$root/calls" tags="$root/tags"
failures=0

# An exported function stands in for the command, so the registry is never called.
npm() {
  case "$1" in
    view) cat "$tags" ;;
    dist-tag) echo "$*" >> "$calls" ;;
    *) return 1 ;;
  esac
}
export -f npm

expect() {
  local outcome="$1" label="$2" version="$3" got=stays
  echo "$4" > "$tags"
  : > "$calls"
  if ! bash "$script" @rucher/cli "$version" > /dev/null 2>&1; then
    got=fails
  elif [ "$(cat "$calls")" = "dist-tag add @rucher/cli@$version beta" ]; then
    got=moves
  elif [ -s "$calls" ]; then
    got="calls $(cat "$calls")"
  fi
  if [ "$got" = "$outcome" ]; then
    echo "ok   $label"
  else
    echo "FAIL $label (expected $outcome, got $got)"
    failures=$((failures + 1))
  fi
}

expect moves 'the stable of the betas' 0.8.0 '{"latest":"0.8.0","beta":"0.8.0-beta.2"}'
expect moves 'a stable above an older beta' 0.10.0 '{"beta":"0.9.0-beta.12"}'
expect moves 'a stable above an older stable' 0.8.1 '{"beta":"0.8.0"}'
expect moves 'no beta tag yet' 0.8.0 '{"latest":"0.8.0"}'
expect stays 'a beta of the next version' 0.8.1 '{"beta":"0.9.0-beta.1"}'
expect stays 'a beta of the next patch' 0.8.1 '{"beta":"0.8.2-beta.1"}'
expect stays 'a newer version in two digits' 0.9.0 '{"beta":"0.10.0-beta.1"}'
expect stays 'already there' 0.8.0 '{"beta":"0.8.0"}'
expect fails 'a beta version' 0.8.0-beta.3 '{"beta":"0.8.0-beta.2"}'
expect fails 'an answer that cannot be read' 0.8.0 'not json'

[ "$failures" -eq 0 ] || exit 1
