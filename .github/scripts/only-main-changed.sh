#!/usr/bin/env bash
# Usage: only-main-changed.sh REVIEWED_SHA HEAD_SHA
# Succeeds only if HEAD is exactly what git gets by merging REVIEWED into the commit
# of main that HEAD is based on. A conflict, an edit or a missing commit fails.
set -euo pipefail
git fetch --quiet origin +refs/heads/main:refs/remotes/origin/main "$1" "$2"
base="$(git merge-base origin/main "$2")"
merged="$(git merge-tree --write-tree "$base" "$1")"
[ "$merged" = "$(git rev-parse "$2^{tree}")" ]
