#!/usr/bin/env bash
# Runs back-merge.sh against a throwaway remote; needs bash and git only.
set -euo pipefail

script="$(cd "$(dirname "$0")" && pwd)/back-merge.sh"
export MASTER_REF=main
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
failures=0

check() {
  local label="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    echo "ok   $label"
  else
    echo "FAIL $label"
    failures=$((failures + 1))
  fi
}

commit() {
  echo "$2" > "$1"
  git add -A
  git commit -q -m "$3"
}

git init -q --bare -b main "$root/remote.git"
git clone -q "$root/remote.git" "$root/seed" 2>/dev/null
cd "$root/seed"
git config user.name test
git config user.email test@example.invalid
commit version '0.1.0' init
git push -q origin main
git checkout -q -b develop
commit feature 'work' 'develop work'
git push -q origin develop
git checkout -q -b conflicting main
commit version '0.2.0-beta.0' 'beta bump'
git push -q origin conflicting
git checkout -q main
commit version '0.2.0' 'CI : version bump [skip ci]'
git push -q origin main

git clone -q "$root/remote.git" "$root/ci"
cd "$root/ci"
git config user.name ci
git config user.email ci@example.invalid
status=0
output=$(bash "$script" develop conflicting missing) || status=$?

check 'never fails the run' test "$status" = 0
git fetch -q origin
check 'develop contains main on the remote' git merge-base --is-ancestor origin/main origin/develop
check 'develop keeps its work' git cat-file -e origin/develop:feature
check 'a conflicting branch is left untouched' test "$(git rev-parse origin/conflicting)" = "$(git -C "$root/seed" rev-parse conflicting)"
check 'a conflict gives a notice' grep -q '::notice::Merging main into conflicting conflicts' <<<"$output"
check 'a missing branch gives a notice' grep -q '::notice::No missing branch' <<<"$output"
check 'no merge left in progress' bash -c "! test -f .git/MERGE_HEAD"

before=$(git rev-parse origin/develop)
check 'second run says already merged' bash -c "bash '$script' develop | grep -q 'already contains'"
git fetch -q origin
check 'second run pushes nothing' test "$(git rev-parse origin/develop)" = "$before"

if [ "$failures" -gt 0 ]; then
  echo "$failures failure(s)"
  exit 1
fi
echo 'all back-merge checks passed'
