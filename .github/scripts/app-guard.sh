#!/usr/bin/env bash
# Usage: rucher version --json | app-guard.sh <gui package dir>
# Fails when the CLI names another app version than that package's, or one with no .deb to download
# (expects GITHUB_REPOSITORY).
set -euo pipefail

app=$(jq -r '.appVersion // empty')
if [ -z "$app" ]; then
  echo "::error::the CLI names no app version"
  exit 1
fi
wanted=$(jq -r .version "$1/package.json")
if [ "$app" != "$wanted" ]; then
  echo "::error::the CLI names app $app, but the app is at $wanted"
  exit 1
fi

url="https://github.com/${GITHUB_REPOSITORY:?}/releases/download/gui-v$app/rucher-desktop_${app}_amd64.deb"
# Without credentials, as users download it; a fresh release can take a moment to answer.
if ! curl -fsSIL --retry 5 --retry-all-errors -o /dev/null "$url"; then
  echo "::error::the CLI names app $app, which cannot be downloaded from $url"
  exit 1
fi
echo "app $app can be downloaded from $url"
