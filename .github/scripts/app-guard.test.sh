#!/usr/bin/env bash
# Runs app-guard.sh against a curl that only knows one release; needs bash and jq only.
set -euo pipefail

guard="$(cd "$(dirname "$0")" && pwd)/app-guard.sh"
released=https://github.com/owner/repo/releases/download/gui-v0.2.0-beta.1/rucher-desktop_0.2.0-beta.1_amd64.deb
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
failures=0

# An exported function stands in for the command, so nothing is downloaded.
curl() {
  [ "${!#}" = "$released" ] || return 22
}
export -f curl
export released

app() {
  printf '{"name":"@rucher/gui","version":"%s"}\n' "$1" > "$root/package.json"
}

expect() {
  local outcome="$1" label="$2" json="$3"
  if GITHUB_REPOSITORY=owner/repo bash "$guard" "$root" <<< "$json" > /dev/null 2>&1; then
    got=pass
  else
    got=fail
  fi
  if [ "$got" = "$outcome" ]; then
    echo "ok   $label"
  else
    echo "FAIL $label (expected $outcome, got $got)"
    failures=$((failures + 1))
  fi
}

app 0.2.0-beta.1
expect pass 'released app' '{"appVersion":"0.2.0-beta.1"}'
expect fail 'another version than the app' '{"appVersion":"0.1.0"}'
expect fail 'no app version' '{"version":"0.8.0-beta.1"}'
expect fail 'no output' ''

app 0.2.0-beta.2
expect fail 'app without a .deb' '{"appVersion":"0.2.0-beta.2"}'

if [ "$failures" -gt 0 ]; then
  echo "$failures app-guard test(s) failed"
  exit 1
fi
echo "app-guard: all tests passed"
