# Resonance Desktop

Team admins: follow [Your own GPU](../docs/own-gpu.md#connect-it). No terminal or separate Python installation is needed. The downloads are named **Resonance Setup**: they install the app. Use a supported desktop, install the vendor GPU driver first, and have administrator rights for system packages. The app bundles the local installer and Python runner files, not GPU drivers, Parallax, models or logins. It needs the internet for installation.

The **Local AI** install uses a separate GPU Python environment and the public Qwen model; video keys, SAM 3 and the Parallax service are only needed for the full installation. The app reads a private, periodically replaced snapshot (`activity.json` in the local runner state directory) on Linux or in the dedicated Windows WSL distribution. Machine readings reuse the heartbeat sample and expire independently after 45 seconds. [Watching progress](../docs/own-gpu.md#watching-progress) explains the download and runtime displays.

The Windows installer checks for a connected GPU runner in `--resume`, even on silent installs. Opening the packaged app and pressing Start also check the runner against the bundled files. `upgrade_runner.py` runs as the normal desktop user in Linux or the selected WSL distribution. It stages and syntax-checks the modules, updates the Windows GPU sampler if present and restores the previous files if restart fails. A stopped WSL distribution stays stopped until requested. If the runner is busy, Home shows the pending update. End the event on the AI page and leave Desktop open: it retries once the runner is idle. Stopping WSL alone doesn’t end the event. See **Help → Logs → Desktop actions** for the update result.

Leave Resonance Desktop open or minimized to keep the computer awake. On Windows and Linux (systemd), Desktop requests that the computer stay awake without keeping the display on or changing power settings. Close the window to release the request. The background services alone don’t prevent sleep. If the request fails, check **Help → Logs → Desktop actions**.

### Automatic Parallax updates

On a full match-video install the packaged app also checks Parallax when it checks the runner, and after setup reuses an existing checkout. Each Desktop build carries a specific Parallax commit, not a request to pull whatever is newest. If the checkout already has that commit or is ahead, it stays put. A new installation still clones the fork's `main` as part of GPU setup.

Leave Desktop open during an event. The update waits for an idle runner, no match or queued work and no active calibration. It fetches the approved commit before pausing services, then checks again after stopping dispatch. The runner resumes only after the local Parallax API is ready on the new revision or after an attempted rollback. Check **Help → Logs → Desktop actions** for the result. A failed fetch is retried. After a rollback, reopen Desktop to try again.

Only the Desktop-managed `main` checkout of `Burger-tech/frc-vision-scorer` is eligible. Local edits, conflicting untracked files, other branches or forks, and changes requiring new dependencies or models require a manual update to the Parallax folder. Installing again leaves an existing checkout in place. Desktop doesn't clean the checkout, replace credentials, update weights, or wake a stopped WSL distribution. Account-only and local-insights-only installations don't need Parallax.

Maintainers: advance `REVISION` in `upgrade_parallax.py` to a full, merged fork commit after validating it with the bundled runner and installed environments. This is a code-only update path, not a dependency or database migration mechanism. Never pin an unmerged branch.

## Where things are

| File | What |
| --- | --- |
| `main.py` | Entry point and command-line switches |
| `app.py` | The window: Home, Performance, Help, Settings. One thread polls; the pages only draw what it saw |
| `wizard.py`, `account_ui.py` | The setup pages. Set up shows them the first time; afterwards Settings opens them inside its cards (`CardPlace`) |
| `theme.py` | Colors, type and rounded ttk styles, drawn at startup without image files |
| `services.py` | Start, stop, repair, checks, logs, hiding secrets |
| `connect.py`, `runtime.py` | Installing and upgrading the runner; WSL, folders, startup |
| `background.py`, `accounts.py` | The account's background program |
| `upgrade_parallax.py` | Linux/WSL helper for pinned Parallax updates and rollback |
| `bumper_reader.py` | Linux/WSL helper behind **Settings → Bumper reader**. Writes the same lines as `connect-gpu.sh` |
| `runner_settings.py` | Linux/WSL helper behind **Settings → GPU runner** and **Team connection**. Reads and edits the files `connect-gpu.sh` wrote |
| `updates.py` | Checking for, downloading and handing over to a new version |
| `installer.iss`, `package-linux.sh`, `build.py` | Packages |

Never call `services.py`, `connect.py` or WSL from the UI thread: use `App.work`. Images for ttk styles need a long middle (`stretch` in `theme.py`), because ttk tiles it.

**Set up is for the first time only.** Its nav entry hides once a runner or an account is connected (`App.set_up`). Anything setup asks for needs a way to change it in Settings that keeps the other answers. `Wizard.begin` opens a card, `Wizard.fill` takes over what a program here already knows, and `Wizard.save` runs the change. Only one change runs at a time. Keys travel to `runner_settings.py` over stdin, never on a command line.

## Insights with an account

The **ChatGPT or Claude account** choice skips the GPU installer, WSL and `connect-gpu.sh`. [User guide](../docs/ai-scouting.md#insights-with-a-chatgpt-or-claude-account).

**Match video and an AI account** (`split` in `wizard.py`) does both: the account's pages, then the full installer's. It installs the background program first, with the same connection key, because that takes a minute and finds a wrong key before the long downloads.

- `account_ui.py`: the pages, built with the helpers in `wizard.py`.
- `accounts.py`: ChatGPT sign-in and requests, and starting Claude Code.
- `background.py`: installs and runs the background program. It's the installed app started with `--background` (the portable Linux app makes a copy of itself, because people move it), using `agent/insights_api.py` and `agent/resonance_agent.py` for everything except the model call. `team-settings.aiInsightsSetup` must be `account`. It reports as `gpu-<name>-account` with `insights.via`.

**Files:** `~/.config/Resonance/insights` or `%LOCALAPPDATA%\Resonance\insights` holds the program, `config.json` (connection key and any API key), `chatgpt.json`, `status.json`, `log.txt` and a lock. Setup asks it to stop by creating `stop`, and knows it has stopped when the lock is free. It starts from the systemd user unit `resonance-insights.service` on Linux and the user's `Run` registry key on Windows. No administrator rights are used.

**ChatGPT** uses OpenAI's [sign-in for open-source and local apps](https://developers.openai.com/siwc/token-sharing-open-source): a loopback callback with PKCE, no client secret, and only the plan-usage scope beyond identity. Each refresh replaces the token, so the background program and the window take turns (`chatgpt.lock`). OpenAI requires `store: false` and `stream: true` and rejects `max_output_tokens`. This route is for open-source, locally run apps, so don't move it into the hosted Worker.

**Claude** has no such route. [Anthropic's terms](https://code.claude.com/docs/en/legal-and-compliance) don't let other apps offer Claude sign-in or use subscription credentials for their users. So Setup only runs Anthropic's own installer and the unmodified `claude` program, and the person signs in to it in its own window. Never read, copy or ask for its credentials. Requests run `claude -p` with no tools, settings, plugins or saved session, in an empty folder, with `ANTHROPIC_*` and `CLAUDE*` variables removed.

## Storage, shutdown and updates

Setup's folder step saves the two paths and, if necessary, a generated WSL distribution name in `Resonance/folders.json` under the user's configuration directory. On Windows, **Drive** sets the folder passed to `wsl --install --location`. Choosing a new empty folder installs directly there. If `Resonance-GPU` is already reserved, Setup gives the new distribution a unique suffix and remembers it for retries, startup, activity and shutdown. [Moving the disk](../docs/own-gpu.md#moving-the-wsl-disk) is a separate, confirmed action only for a disk that exists. The app only unregisters a distribution of its own whose disk is gone, from a drive that's connected (`remove_stale_distro`), and only when asked. The Linux setup script exports the selected cache roots for both the download and service environments.

[Cancel or stop WSL](../docs/own-gpu.md#cancelling-and-stopping-wsl) never invokes a global shutdown. The desktop updater checks `/downloads/VERSION`, then verifies the checksum of that metadata and the platform package against `/downloads/SHA256SUMS` over HTTPS. It doesn't use Android's GitHub releases. The checksums protect against partial or mismatched downloads, not a compromised download site. [Update instructions](../docs/own-gpu.md#updating-the-app).

## Desktop release tags

Set `desktop/VERSION` to the desktop version before building. Once the matching main build and downloads are verified, tag the commit with `desktop-v1.0.0` (substitute the version). Push the annotated Git tag only, not a GitHub Release. Desktop downloads live on Pages, and `v*` tags and GitHub's `/releases/latest` are reserved for Android.

## Building and testing

Build with Python 3.12 and Tcl/Tk on each target OS, x86-64. Windows also needs [Inno Setup 6](https://jrsoftware.org/isinfo.php). Linux packaging also needs GNU tar, binutils, bsdtar and zstd. The Web CI workflow builds Linux on Ubuntu 22.04 and Windows on a native Windows runner, tests the executables and the Windows installer, and publishes the downloads and SHA256SUMS under `/downloads/` on the dashboard. These are unsigned builds, not GitHub Releases: those are reserved for the Android updater.

From this directory in an isolated Python environment:

```sh
python -m pip install -r requirements-build.txt
python -m unittest -v
python build.py
```

`dist/` then has the app folder and `Resonance-Setup-Windows-x64.exe`, or the portable Linux app and `.deb` and `.pkg.tar.zst` packages that put the app in `/opt/resonance-desktop`. The Linux package is still called `resonance-setup`, so it replaces 1.x. Its removal doesn't stop the installed runner or erase its configuration. See [disconnecting](../docs/own-gpu.md#logs-stopping-and-disconnecting).

The Windows installer is per user (`%LOCALAPPDATA%\Programs\Resonance Desktop`) and never asks for an administrator. It keeps the old file name because 1.x updates itself by replacing its own file with that download and starting it. Before replacing files it runs the installed app with `--pause`, afterwards with `--resume`, and when uninstalling with `--uninstall`. The app updates itself by running it with `/SILENT /NORESTART /OPENAPP`. Never change `AppId`.

`icon.ico` is made from `assets/icon.svg`; make it again if the icon changes.

The app accepts `--smoke-test` (resources and imports) and `--smoke-gui` (draw every page, then close without changing anything). The tests use local stand-ins for system services and package tools. An actual install should be tested between events on a dedicated GPU machine.

## Installer contract

`connect.py` invokes the bundled `connect-gpu.sh --desktop` directly on Linux, or in a dedicated WSL 2 Ubuntu 24.04 distribution named `Resonance-GPU` (optionally with a suffix) on Windows. `FIELDS` lists the NUL-delimited UTF-8 values passed over stdin. The Linux installer uses sudo's graphical askpass mechanism; Windows runs the system package steps as root inside this distribution, not the scouting processes. The optional `--insights-only` flag leaves all video key fields blank and installs only the ranking service. A zero exit code and `RESONANCE_SETUP_OK` indicate local service startup; the dashboard separately verifies the team's live heartbeat. The installer never sends a Start command.
