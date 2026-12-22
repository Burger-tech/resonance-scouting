#!/usr/bin/env bash
# Usage: merge-if-ready.sh PR_NUMBER HEAD_SHA
# Needs GH_TOKEN, REPO, MAX_LINES and MAX_FILES. Run from a full checkout of main.
# GitHub may refuse to let the Actions token merge a workflow change. This then sets
# needs_token=true in GITHUB_OUTPUT, and works when run again with MERGE_TOKEN.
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
author="$(q .author_association)"
case "$author" in
  OWNER|MEMBER|COLLABORATOR) ;;
  *) skip "author is $author" ;;
esac

changed="$(gh api --paginate "repos/$REPO/pulls/$PR/files?per_page=100" --jq '.[] | .filename, (.previous_filename // empty)')"
github=false
if grep -q '^\.github/' <<<"$changed"; then github=true; fi
if [ "$github" = true ] && [ "$author" != OWNER ]; then skip "changes .github/"; fi

ci="$(gh api "repos/$REPO/commits/$HEAD_SHA/check-runs?check_name=All%20checks%20passed" \
  --jq 'if any(.check_runs[]; .conclusion == "success") then "success" else (.check_runs[0].conclusion // "pending") end')"
[ "$ci" = success ] || skip "All checks passed is $ci"

lines=$(( $(q .additions) + $(q .deletions) ))
files="$(q .changed_files)"
if [ "$github" = true ] || [ "$lines" -ge "$MAX_LINES" ] || [ "$files" -gt "$MAX_FILES" ]; then
  read -r verdict reviewed < <("$(dirname "$0")/last-verdict.sh" "$PR") || true
  case "$verdict" in
    fixed) why="Claude's follow-up review found everything fixed" ;;
    clean)
      [ "$author" = OWNER ] || skip "a clean first review waits for a person unless the owner opened the PR"
      why="Claude's review found nothing to fix" ;;
    *) skip "needs a review, and Claude's last verdict is ${verdict:-missing} ($lines lines, $files files, .github: $github)" ;;
  esac
  if [ "$reviewed" != "$HEAD_SHA" ]; then
    "$(dirname "$0")/only-main-changed.sh" "$reviewed" "$HEAD_SHA" \
      || skip "Claude's $verdict verdict was for different code (${reviewed:0:7})"
    why="$why at ${reviewed:0:7}, and only main's changes came in since"
  fi
else
  why="It's small"
fi

if ! out="$(GH_TOKEN="${MERGE_TOKEN:-$GH_TOKEN}" gh api -X PUT "repos/$REPO/pulls/$PR/merge" -f merge_method=squash -f sha="$HEAD_SHA" 2>&1)"; then
  echo "$out"
  if [ -z "${MERGE_TOKEN:-}" ] && grep -q '^\.github/workflows/' <<<"$changed" \
    && grep -qiE 'workflow|not accessible' <<<"$out"; then
    echo "needs_token=true" >> "$GITHUB_OUTPUT"
    exit 0
  fi
  gh api "repos/$REPO/issues/$PR/comments" -f body="$why, so this PR can merge on its own, but GitHub refused: \`$out\`. If the branch is behind \`main\`, rebase onto \`main\` and push; it merges once it's ready again." >/dev/null
  exit 0
fi
echo "Merged #$PR"

branch="$(q .head.ref)"
gh api -X DELETE "repos/$REPO/git/refs/heads/$branch" >/dev/null || echo "Branch $branch already deleted"

# A merge made with the Actions token doesn't fire push workflows, so start the deploys here.
[ -z "${MERGE_TOKEN:-}" ] || exit 0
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
