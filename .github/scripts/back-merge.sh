#!/usr/bin/env bash
# Merges master into each branch given and pushes it; a conflict or a rejected push leaves that
# branch to a human with a notice, and never fails the release that already shipped.
# Usage: back-merge.sh develop staging:skip-ci
# `:skip-ci` keeps the push from starting that branch's release, which fails without a new changeset.
set -uo pipefail

remote="${REMOTE:-origin}"
master="${MASTER_REF:-master}"

notice() {
  echo "::notice::$1"
}

git fetch -q "$remote" "$master" || { notice "Back-merge skipped: cannot fetch $master."; exit 0; }

for spec in "$@"; do
  branch="${spec%%:*}"
  message="Merge $master back into $branch after the release"
  [ "$spec" != "$branch" ] && message="$message [skip ci]"
  manual="git fetch $remote && git checkout $branch && git merge $remote/$master && git push"

  if ! git fetch -q "$remote" "$branch" 2>/dev/null; then
    notice "No $branch branch on $remote: nothing to merge back."
    continue
  fi
  git checkout -q -B "$branch" "$remote/$branch"
  if git merge-base --is-ancestor "$remote/$master" HEAD; then
    echo "$branch already contains $master."
    continue
  fi
  if ! git merge -q --no-ff -m "$message" "$remote/$master"; then
    git merge --abort
    notice "Merging $master into $branch conflicts. Merge it by hand before the next push to $branch (the release guard fails until then): $manual"
    continue
  fi
  if git push -q "$remote" "HEAD:$branch"; then
    echo "Merged $master back into $branch."
  else
    notice "Pushing the back-merge to $branch failed. Merge it by hand: $manual"
  fi
done
exit 0
