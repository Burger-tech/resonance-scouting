<img src="assets/icon.svg" width="64" height="64" alt="">

# Resonance Scouting

FRC 9068's scouting system, in one repo.

| Path | What | CI |
| --- | --- | --- |
| [`android/`](android) | Offline tablet app (Kotlin, Jetpack Compose) that scouts matches and saves reports locally | [![Android CI](https://github.com/Burger-tech/resonance-scouting/actions/workflows/android-ci.yml/badge.svg)](https://github.com/Burger-tech/resonance-scouting/actions/workflows/android-ci.yml) |
| [`web/`](web) | Stands dashboard (React, Vite) that reads the reports the tablets sync to CouchDB. Live at **https://scout.chatfieldrobotics.org** | [![Web CI](https://github.com/Burger-tech/resonance-scouting/actions/workflows/web-ci.yml/badge.svg)](https://github.com/Burger-tech/resonance-scouting/actions/workflows/web-ci.yml) |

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

## CI

Each project has its own workflow, triggered only by changes under its folder:

- `.github/workflows/android-ci.yml`: unit tests and a debug APK (uploaded as an artifact)
- `.github/workflows/android-release.yml`: signed release APK on `v*` tags
- `.github/workflows/web-ci.yml`: typecheck, tests, production build; on `main` it also deploys to GitHub Pages at https://scout.chatfieldrobotics.org (pointed at the `scouting` database on https://db.burgernet.work)
