#!/usr/bin/env bash
# Usage: last-verdict.sh PR_NUMBER
# Prints the verdict and commit of Claude's last review ("fixed 1a2b..."), or nothing.
# Needs GH_TOKEN and REPO.
set -euo pipefail
gh api --paginate "repos/$REPO/issues/$1/comments?per_page=100" \
  --jq '.[] | select(.user.login == "claude[bot]") | .body' \
  | { grep -oE '<!-- claude-review: (issues|clean|fixed) [0-9a-f]+ -->' || true; } \
  | tail -1 | cut -d' ' -f3,4
