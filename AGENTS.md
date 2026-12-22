# Resonance Scouting

FRC 9068's scouting system. One monorepo:

| Folder | What | Check before a PR |
| --- | --- | --- |
| `android/` | Tablet app (Kotlin, Compose) | `cd android && ./gradlew testDebugUnitTest assembleDebug` |
| `web/` | Dashboard, browser Scout/Pit pages, docs site build | `cd web && npm ci && npm run typecheck && npm test && npm run build` |
| `auth/` | Sign-in Worker (Cloudflare) | `cd auth && npm ci && npm run typecheck && npm test` |
| `agent/` | Python glue beside Parallax on a GPU | `cd agent && python -m unittest -v` |
| `desktop/` | Resonance Desktop app and its installers | `cd desktop && python -m unittest -v` |
| `selfhost/` | Docker install for one team | `shellcheck selfhost/install.sh selfhost/init.sh && python3 -m unittest discover -s selfhost/usb -v` |
| `docs/` | User docs, built by `web/` (a broken link fails the web build) | `cd web && npm run build` |

## Working with other agents

Several agents work in this repo at the same time. To keep them from colliding:

- Never push to `main`. Work on your own branch named `agent/<short-task>`, in your own git worktree (`git worktree add ../rs-<short-task> -b agent/<short-task> origin/main`).
- Open a pull request for every change. `main` only accepts PRs whose `CI / All checks passed` check is green, and each branch must be up to date with `main` before it merges.
- Before opening a PR, rebase onto the latest `main` and run the checks for every folder you touched (table above).
- Stay inside the folder of your task. If another folder needs a change, say so in the PR rather than spreading the change around.
- The report format is shared. If you change match, pit or status fields, update both apps in the same PR: Android `MatchScoring.kt` (`MatchData`) and `data/Reports.kt`, `PitScouting.kt`; web `lib/scout.ts`, `lib/couch.ts`, `lib/transfer.ts`, `lib/types.ts`, `lib/teamdocs.ts`, and `web/README.md`.
- If your PR conflicts with `main`, rebase and resolve it on your own branch. Never force-push to someone else's branch.
- Commenting `@claude rebase onto main and fix the conflicts` on a PR asks the Claude GitHub Action to do that on the PR's branch.

## How PRs merge

`.github/workflows/pr-automation.yml` handles merging, so don't merge PRs yourself.

- **Small PRs** (under 200 changed lines and 10 files or fewer) from the owner or a collaborator squash-merge on their own once `All checks passed` is green and the branch is up to date with `main`. If the branch is behind, the workflow comments; rebase and push, and it merges after CI passes again.
- **Large PRs** from the owner or a collaborator get a Claude review when they're opened or marked ready (not while they're drafts). If it finds problems, fix them and push: each push then gets a follow-up review that says which problems are fixed. Once a follow-up finds everything fixed and nothing new, the PR merges on its own like a small one. Rebasing onto `main` or merging it in doesn't trigger another review after that, unless you had to resolve conflicts or changed anything else. The owner's large PRs also merge when the first review is clean; a collaborator's waits for a person then. Comment `@claude review again` to ask for a review by hand.
- **PRs that touch `.github/`:** the owner's get a Claude review whatever their size, started from `main` once CI passes, and merge when it's clean or everything is fixed. A collaborator's always waits for a person. GitHub only lets this happen for `.github/workflows/` with the owner's `MERGE_TOKEN` secret (in the `merge` environment, limited to `main`). Without it, the workflow comments when the PR is ready to merge by hand.
- PRs from anyone else always wait for a person.
- Keep PRs small when you can, and split big work into several PRs. Open a draft to keep a PR from merging.
- Merged branches are deleted, so start each new task from a fresh branch off `main`.

## Things to keep in mind

- The repo is public. Secrets go in repository secrets or Worker vars, never in files.
- Ratings are strings `"1"`..`"5"`, and team numbers are canonicalized (`"09068"` → `"9068"`) on both sides.
- `v*` tags release the Android app; the desktop app uses `desktop-v*` tags. Don't create tags unless asked.
- Pushes to `main` deploy the public site (`web/`, `docs/`, `selfhost/`) and the auth Worker (`auth/`).
