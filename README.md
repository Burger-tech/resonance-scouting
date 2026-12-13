<img src="assets/icon.svg" width="64" height="64" alt="">

# Resonance Scouting

FRC 9068's scouting system, in one repo, open to any FRC team.

| Path | What | CI |
| --- | --- | --- |
| [`android/`](android) | Offline tablet app (Kotlin, Jetpack Compose) that scouts matches and saves reports locally | [![Android CI](https://github.com/Burger-tech/resonance-scouting/actions/workflows/android-ci.yml/badge.svg)](https://github.com/Burger-tech/resonance-scouting/actions/workflows/android-ci.yml) |
| [`web/`](web) | Stands dashboard (React, Vite) that reads the reports the tablets sync to CouchDB. Live at **https://scout.chatfieldrobotics.org** with team sign-up | [![Web CI](https://github.com/Burger-tech/resonance-scouting/actions/workflows/web-ci.yml/badge.svg)](https://github.com/Burger-tech/resonance-scouting/actions/workflows/web-ci.yml) |
| [`selfhost/`](selfhost) | One-command install of CouchDB + the dashboard for a single team, no accounts | [![Self-host CI](https://github.com/Burger-tech/resonance-scouting/actions/workflows/selfhost-ci.yml/badge.svg)](https://github.com/Burger-tech/resonance-scouting/actions/workflows/selfhost-ci.yml) |

```
tablets ──(local JSON reports)──▶ CouchDB on the stands server ──(_changes feed)──▶ web dashboard
```

The dashboard copies the app's look: same palette, type scale, top bar,
cards, team board, and composite score, so numbers match across both.

## Android app

Open `android/` in Android Studio, or:

```sh
cd android
./gradlew testDebugUnitTest assembleDebug
```

**Releases:** push a tag like `v1.2.0`. `android-release.yml` builds a signed
APK and attaches it to a GitHub Release here; the in-app updater
(Settings → App updates) installs it. Needs these repo secrets:
`RELEASE_KEYSTORE_BASE64`, `RELEASE_KEYSTORE_PASSWORD`, `RELEASE_KEY_ALIAS`,
`RELEASE_KEY_PASSWORD`. Only the Android app publishes GitHub Releases, so
"latest release" always means the latest APK.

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

See [`selfhost/README.md`](selfhost/README.md).

## CI

Each project has its own workflow, triggered only by changes under its folder:

- `.github/workflows/android-ci.yml`: unit tests and a debug APK (uploaded as an artifact)
- `.github/workflows/android-release.yml`: signed release APK on `v*` tags
- `.github/workflows/web-ci.yml`: typecheck, tests, production build; on `main` it also deploys to GitHub Pages at https://scout.chatfieldrobotics.org (team accounts on https://db.burgernet.work), plus the self-host installer and bundle
- `.github/workflows/selfhost-ci.yml`: runs the installer on a runner with Docker and smoke-tests the stack
