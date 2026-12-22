#!/usr/bin/env bash
# Usage: merge-if-ready.sh PR_NUMBER HEAD_SHA
# Needs GH_TOKEN, REPO, MAX_LINES and MAX_FILES. Run from a full checkout of main.
set -euo pipefail
PR="$1"
HEAD_SHA="$2"
skip() { echo "Not merging #$PR: $1"; exit 0; }

pr="$(gh api "repos/$REPO/pulls/$PR")"
q() { jq -r "$1" <<<"$pr"; }
[ "$(q .state)" = open ] || skip "closed"
[ "$(q .draft)" = false ] || skip "draft"
[ "$(q .base.ref)" = main ] || skip "base is $(q .base.ref)"
[ "$(q .head.repo.full_name)" = "$REPO" ] || skip "fork"
[ "$(q .head.sha)" = "$HEAD_SHA" ] || skip "new commits since $HEAD_SHA"
case "$(q .author_association)" in
  OWNER|MEMBER|COLLABORATOR) ;;
  *) skip "author is $(q .author_association)" ;;
esac

changed="$(gh api "repos/$REPO/pulls/$PR/files?per_page=100" --jq '.[] | .filename, (.previous_filename // empty)')"
if grep -q '^\.github/' <<<"$changed"; then skip "changes .github/"; fi

ci="$(gh api "repos/$REPO/commits/$HEAD_SHA/check-runs?check_name=All%20checks%20passed" \
  --jq 'if any(.check_runs[]; .conclusion == "success") then "success" else (.check_runs[0].conclusion // "pending") end')"
[ "$ci" = success ] || skip "All checks passed is $ci"

lines=$(( $(q .additions) + $(q .deletions) ))
files="$(q .changed_files)"
if [ "$lines" -ge "$MAX_LINES" ] || [ "$files" -gt "$MAX_FILES" ]; then
  verdict="$(gh api --paginate "repos/$REPO/issues/$PR/comments?per_page=100" \
    --jq '.[] | select(.user.login == "claude[bot]") | .body' \
    | grep -oE '<!-- claude-review: (issues|clean|fixed) [0-9a-f]+ -->' | tail -1 || true)"
  reviewed="$(sed -nE 's/^<!-- claude-review: fixed ([0-9a-f]+) -->$/\1/p' <<<"$verdict")"
  why="Claude's follow-up review found everything fixed"
  if [ "$reviewed" != "$HEAD_SHA" ]; then
    { [ -n "$reviewed" ] && "$(dirname "$0")/only-main-changed.sh" "$reviewed" "$HEAD_SHA"; } \
      || skip "large ($lines lines, $files files) and Claude's follow-up hasn't found everything fixed in this code"
    why="$why at ${reviewed:0:7}, and only main's changes came in since"
  fi
else
  why="It's small"
fi

if ! out="$(gh api -X PUT "repos/$REPO/pulls/$PR/merge" -f merge_method=squash -f sha="$HEAD_SHA" 2>&1)"; then
  echo "$out"
  gh api "repos/$REPO/issues/$PR/comments" -f body="$why, so this PR can merge on its own, but GitHub refused: \`$out\`. If the branch is behind \`main\`, rebase onto \`main\` and push; it merges once it's ready again." >/dev/null
  exit 0
fi
echo "Merged #$PR"

branch="$(q .head.ref)"
gh api -X DELETE "repos/$REPO/git/refs/heads/$branch" >/dev/null || echo "Branch $branch already deleted"

# A merge made with the Actions token doesn't fire push workflows, so start the deploys here.
for wf in .github/workflows/*.yml; do
  yq -e '.on.push.branches[] | select(. == "main")' "$wf" >/dev/null 2>&1 || continue
  hit=false
  while read -r pat; do
    while read -r f; do
      # shellcheck disable=SC2053
      if [[ $f == $pat ]]; then hit=true; fi
    done <<<"$changed"
  done < <(yq -r '.on.push.paths // [] | .[]' "$wf")
  if [ "$hit" = true ]; then
    echo "Starting $(basename "$wf")"
    gh api -X POST "repos/$REPO/actions/workflows/$(basename "$wf")/dispatches" -f ref=main
  fi
done
