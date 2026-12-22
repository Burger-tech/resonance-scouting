<img src="assets/icon.svg" width="64" height="64" alt="">

# Resonance Scouting

FRC 9068's scouting system, in one repo, open to any FRC team.

| Path | What | CI |
| --- | --- | --- |
| [`android/`](android) | Tablet app (Kotlin, Jetpack Compose) that scouts matches offline-first and syncs reports to the cloud or a self-hosted server | [![Android CI](https://github.com/Burger-tech/resonance-scouting/actions/workflows/android-ci.yml/badge.svg)](https://github.com/Burger-tech/resonance-scouting/actions/workflows/android-ci.yml) |
| [`web/`](web) | Stands dashboard (React, Vite): live stats from every tablet, plus a Scout page for reporting matches from a laptop or phone. Live at **https://scout.chatfieldrobotics.org** with accounts and teams | [![Web CI](https://github.com/Burger-tech/resonance-scouting/actions/workflows/web-ci.yml/badge.svg)](https://github.com/Burger-tech/resonance-scouting/actions/workflows/web-ci.yml) |
| [`auth/`](auth) | Sign-in service for the public site (Cloudflare Worker): Google, GitHub and email accounts, teams, join approvals. All data in CouchDB | [![Auth CI](https://github.com/Burger-tech/resonance-scouting/actions/workflows/auth-ci.yml/badge.svg)](https://github.com/Burger-tech/resonance-scouting/actions/workflows/auth-ci.yml) |
| [`agent/`](agent) | Runs beside [Parallax](https://github.com/Paradox2102/frc-vision-scorer) on a GPU machine: GPU status for the dashboard's AI page, and Parallax's AI match results for the team board. Also a runner that rents RunPod GPUs for an event when an admin presses Start. Includes the [event-day guide](agent/README.md) | [![Agent CI](https://github.com/Burger-tech/resonance-scouting/actions/workflows/agent-ci.yml/badge.svg)](https://github.com/Burger-tech/resonance-scouting/actions/workflows/agent-ci.yml) |
| [`desktop/`](desktop) | Resonance Desktop (Windows and Linux): connects a team's own GPU, or a ChatGPT or Claude account for AI insights, without a terminal | (Web CI) |
| [`docs/`](docs) | User docs: getting started, tablets, scouting, the dashboard, AI scouting, self-hosting. Built into **https://scout.chatfieldrobotics.org/docs/** | (Web CI) |
| [`selfhost/`](selfhost) | One-command install of CouchDB + the dashboard for a single team, no accounts; copies reports off tablets plugged in by USB | [![Self-host CI](https://github.com/Burger-tech/resonance-scouting/actions/workflows/selfhost-ci.yml/badge.svg)](https://github.com/Burger-tech/resonance-scouting/actions/workflows/selfhost-ci.yml) |

```
tablets ───┐                          ┌──▶ web dashboard (live stats)
web Scout ─┼──▶ CouchDB ──(_changes)──┤
agent ─────┘                          └──▶ tablets (the whole team's reports)
  (Parallax on a GPU)
```

In the cloud each team has its own database (`team-<n>`) on the public
instance; a self-hosted server has one `scouting` database on the stands
network.

**Using it?** Start with the docs at https://scout.chatfieldrobotics.org/docs/
(the Markdown is in [`docs/`](docs)).

**Preparing for competition?** See [Running an event](docs/events.md) for
event imports, assignments, offline strategy, match briefings and alliance picks.

**New team?** Sign up at https://scout.chatfieldrobotics.org and register your
team number. A setup guide walks you through choosing how you scout, putting
the app on your tablets (https://scout.chatfieldrobotics.org/app), inviting
your teammates and, for AI scouting, adding the keys for cloud GPUs.

**Matches by people, AI or both.** Teams choose in the dashboard
(Settings → Match scouting). With AI, Parallax scouts the matches from video on a
rented GPU and people do pit scouting: the tablets and the dashboard put the pit
checklist first and rank the team board by Parallax's numbers. On the hosted
site a team admin saves the team's RunPod, Hugging Face and The Blue Alliance
keys in Settings and starts
[cloud GPUs](agent/README.md#cloud-gpus-hosted-site) from the AI page; they
run on the team's own RunPod account. Or the team runs Parallax on
[a GPU of its own](docs/own-gpu.md), connected with [Resonance Desktop](desktop/README.md), and starts it
from the same page. Self-hosted, see the
[event-day guide](agent/README.md), or leave the
[runner](agent/README.md#runner-runpod-gpus-from-the-ai-page) on an always-on
computer.

**AI insights** explain team rankings and suggest alliance partners for your
robot. An admin enables them in the team setup guide or Settings. With a
ChatGPT or Claude account signed in on one of your computers, or the team's own
Claude or OpenAI API key, they need no GPU: scouting summaries go to that service. On RunPod, opt in on the AI page before pressing **Start**. The runner
sends scouting summaries to an idle pod from that run, not to a separate AI
service. It never rents an extra pod for insights. The model download and
inference use paid time on the existing rental. On your own GPU, the model
runs locally instead. See [AI scouting](docs/ai-scouting.md).

Both apps share Chatfield Robotics' colors and the Resonance mark (the team
logo in a scouting viewfinder, see [`assets/`](assets)), the same report format,
and the same composite score, so numbers match everywhere. The layouts differ:
the tablet app is built for thumbs in the stands, the dashboard for a laptop or
projector (it collapses to a bottom tab bar on phones).

## Android app

Open `android/` in Android Studio, or:

```sh
cd android
./gradlew testDebugUnitTest assembleDebug
```

To review the UI without a device, render every main screen (phone and tablet
sizes) to PNGs with Robolectric:

```sh
./gradlew testDebugUnitTest --tests '*ScreenshotsTest*' -Pscreenshots=/tmp/shots
```

First launch asks where reports go:

- **Cloud:** sign in with Google, GitHub or email (or the team's shared
  tablet login), then join or register your team. Reports sync to your team's
  database on the public instance.
- **Self-hosted:** no account, just the address of your stands server (for
  example `http://192.168.1.20:8080`). The app finds the database through the
  dashboard's `config.json` or CouchDB directly.
- **Set up later:** scout offline now and connect a server from Settings.

With a self-hosted server there's no need for Wi-Fi at all: plug a tablet
(USB debugging on) into the server computer and the server copies its reports
off, and the app syncs both ways over the cable. See
[`selfhost/README.md`](selfhost/README.md#usb-sync-reports-off-the-tablets-without-wi-fi).

Scouting never waits on the network: reports save on the tablet first, then
upload in the background (on save, every minute, and when the app opens). The
team's other reports, AI results and pit reports are pulled down for the stats
screens and kept in memory only, so the only reports stored on a tablet are its
own. Its active event plan and drafts also survive offline restarts.

**Releases:** push a tag like `v1.2.0`. `android-release.yml` builds a signed
APK and attaches it to a GitHub Release here; the in-app updater
(Settings → App updates) downloads it, checks its SHA-256 against the release,
and hands it to Android's installer. Settings shows a dot when an update is
out. Needs these repo secrets:
`RELEASE_KEYSTORE_BASE64`, `RELEASE_KEYSTORE_PASSWORD`, `RELEASE_KEY_ALIAS`,
`RELEASE_KEY_PASSWORD`. Only the Android app publishes GitHub Releases, so
"latest release" always means the latest APK. [Desktop builds](desktop/README.md#desktop-release-tags)
use `desktop-vX.Y.Z` Git tags and are distributed through the dashboard, not GitHub Releases.

History from the original
[Android-Scouting](https://github.com/Burger-tech/Android-Scouting) repo is
kept (imported with `git subtree`).

## Web dashboard

```sh
cd web
npm install
npm run dev
```

See [`web/README.md`](web/README.md) for CouchDB setup (CORS) and the
document format.

## Self-hosting

```sh
curl -fsSL https://scout.chatfieldrobotics.org/install.sh | sh
```

Tablets sync over Wi-Fi or, at events without it, over a USB cable to the
server computer. See [`selfhost/README.md`](selfhost/README.md).

## CI

Each project has its own workflow, triggered only by changes under its folder:

- `.github/workflows/android-ci.yml`: unit tests and a debug APK (uploaded as an artifact)
- `.github/workflows/android-release.yml`: signed release APK on `v*` tags
- `.github/workflows/web-ci.yml` (also runs on changes under `docs/` and `desktop/`): typecheck, tests, production build including the docs library, and the desktop app's packages; on `main` it also deploys to GitHub Pages at https://scout.chatfieldrobotics.org (reading team databases on https://db.burgernet.work), plus the self-host installer and bundle
- `.github/workflows/auth-ci.yml`: typecheck and tests; an end-to-end run against a real CouchDB with the Worker in `wrangler dev`; on `main` it configures CouchDB and deploys the Worker to https://auth.chatfieldrobotics.org (skipped until its secrets are set, see [`auth/README.md`](auth/README.md))
- `.github/workflows/selfhost-ci.yml`: runs the installer on a runner with Docker and smoke-tests the stack
- `.github/workflows/agent-ci.yml`: the agent's tests on the oldest and newest supported Python

## License

[MIT](LICENSE). The bundled Barlow and Rajdhani fonts keep their own
[SIL Open Font License](android/app/src/main/assets/licenses/). Parallax and the
AI models it downloads are separate projects with their own licenses.
