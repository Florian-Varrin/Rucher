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
git checkout -q -b staging main
commit version '0.2.0-beta.0' 'beta bump'
git push -q origin staging
git checkout -q main
commit version '0.2.0' 'CI : version bump [skip ci]'
git push -q origin main

git clone -q "$root/remote.git" "$root/ci"
cd "$root/ci"
git config user.name ci
git config user.email ci@example.invalid
status=0
output=$(bash "$script" develop staging:skip-ci missing) || status=$?

check 'never fails the run' test "$status" = 0
git fetch -q origin
check 'develop contains main on the remote' git merge-base --is-ancestor origin/main origin/develop
check 'develop keeps its work' git cat-file -e origin/develop:feature
check 'develop merge has no [skip ci]' bash -c "! git log -1 --format=%s origin/develop | grep -q 'skip ci'"
check 'conflicting staging is left untouched' test "$(git rev-parse origin/staging)" = "$(git -C "$root/seed" rev-parse staging)"
check 'staging conflict gives a notice' grep -q '::notice::Merging main into staging conflicts' <<<"$output"
check 'a missing branch gives a notice' grep -q '::notice::No missing branch' <<<"$output"
check 'no merge left in progress' bash -c "! test -f .git/MERGE_HEAD"

# A staging without conflict is merged with [skip ci], and a second run changes nothing.
cd "$root/seed"
git checkout -q staging
git reset -q --hard main~1
commit beta-notes 'beta' 'beta work'
git push -q -f origin staging
cd "$root/ci"
bash "$script" staging:skip-ci >/dev/null
git fetch -q origin
check 'clean staging is merged' git merge-base --is-ancestor origin/main origin/staging
check 'staging merge carries [skip ci]' bash -c "git log -1 --format=%s origin/staging | grep -q '\[skip ci\]'"
before=$(git rev-parse origin/staging)
check 'second run says already merged' bash -c "bash '$script' staging:skip-ci | grep -q 'already contains'"
git fetch -q origin
check 'second run pushes nothing' test "$(git rev-parse origin/staging)" = "$before"

if [ "$failures" -gt 0 ]; then
  echo "$failures failure(s)"
  exit 1
fi
echo 'all back-merge checks passed'
