#!/usr/bin/env bash
# Usage: beta-tag.sh <package> <stable version>
# Points the package's beta dist-tag at that stable version, unless the tag is on a newer one: a CLI
# on the beta channel only reads that tag.
set -euo pipefail

package="$1"
version="$2"
if ! [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "::error::$version is not a stable version"
  exit 1
fi

beta=$(npm view "$package" dist-tags --json | jq -r '.beta // empty')
# `sort -V` ranks 1.0.0-beta.1 above 1.0.0, but 1.0.0~beta.1 below it.
newest=$(printf '%s\n' "${beta/-/\~}" "$version" | sort -V | tail -1)
if [ "$beta" = "$version" ] || [ "$newest" != "$version" ]; then
  echo "the beta tag of $package stays on $beta"
  exit 0
fi
npm dist-tag add "$package@$version" beta
echo "the beta tag of $package moved from ${beta:-nothing} to $version"
