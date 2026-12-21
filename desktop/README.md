# Resonance Setup

Team admins: follow [Your own GPU](../docs/own-gpu.md#connect-it). No terminal or separate Python installation is needed. Use a supported desktop, install the vendor GPU driver first, and have administrator rights for system packages. The app bundles the local installer and Python runner files, not GPU drivers, Parallax, models or logins. It needs the internet for installation.

Connected computers open the **Performance dashboard**. The default **AI insights only** install uses a separate GPU Python environment and the public Qwen model; video keys, SAM 3 and the Parallax service are only needed for the full installation. The dashboard reads a private, periodically replaced snapshot (`activity.json` in the local runner state directory) on Linux or in the dedicated Windows WSL distribution. Machine readings reuse the heartbeat sample and expire independently after 45 seconds. [Watching progress](../docs/own-gpu.md#watching-progress) explains the download and runtime displays.

Opening a newer packaged app runs `upgrade_runner.py` inside Linux or the selected WSL distribution as the normal desktop user. It stages and syntax-checks the runner modules, updates the Windows GPU sampler if present, and restarts only an idle runner. The previous files are restored if restart fails. The launcher, systemd configuration, keys and model caches are separate from those files. A stopped WSL distribution is not started until requested.

## Storage, shutdown and updates

The Folders step saves the two paths and, if necessary, a generated WSL distribution name in `Resonance/folders.json` under the user's configuration directory. On Windows, **WSL drive** sets the folder passed to `wsl --install --location`. Choosing a new empty folder installs directly there. If `Resonance-GPU` is already reserved, Setup gives the new distribution a unique suffix and remembers it for retries, startup, activity and shutdown. [Move WSL disk](../docs/own-gpu.md#moving-the-wsl-disk) is a separate, confirmed action only for a disk that exists. Setup never unregisters a distribution. The Linux setup script exports the selected cache roots for both the download and service environments.

[Cancel or stop WSL](../docs/own-gpu.md#cancelling-and-stopping-wsl) never invokes a global shutdown. The desktop updater checks `/downloads/VERSION`, then verifies the checksum of that metadata and the platform package against `/downloads/SHA256SUMS` over HTTPS. It doesn't use Android's GitHub releases. The checksums protect against partial or mismatched downloads, not a compromised download site. [Update instructions](../docs/own-gpu.md#updating-resonance-setup).

## Desktop release tags

Set `desktop/VERSION` to the desktop version before building. Once the matching main build and downloads are verified, tag the commit with `desktop-v1.0.0` (substitute the version). Push the annotated Git tag only, not a GitHub Release. Desktop downloads live on Pages, and `v*` tags and GitHub's `/releases/latest` are reserved for Android.

## Building and testing

Build with Python 3.12 and Tcl/Tk on each target OS, x86-64. Linux packaging also needs GNU tar, binutils, bsdtar and zstd. The Web CI workflow builds Linux on Ubuntu 22.04 and Windows on a native Windows runner, tests the executables, and publishes the downloads and SHA256SUMS under `/downloads/` on the dashboard. These are unsigned builds, not GitHub Releases: those are reserved for the Android updater.

From this directory in an isolated Python environment:

```sh
python -m pip install -r requirements-build.txt
python -m unittest -v
python build.py
```

`dist/` contains a Windows `.exe` or the portable Linux app and `.deb` and `.pkg.tar.zst` wrappers. The packages only add the launcher, icon and application-menu entry. Removing the launcher does not stop the installed runner or erase its configuration. See [disconnecting](../docs/own-gpu.md#logs-stopping-and-disconnecting).

The packaged launcher accepts `--smoke-test` (resources and Tk import) and `--smoke-gui` (open the wizard and activity view, then close without installing). Neither runs GPU workloads. The tests use local stand-ins for system services and package tools. An actual install should be tested between events on a dedicated GPU machine.

## Installer contract

`connect.py` invokes the bundled `connect-gpu.sh --desktop` directly on Linux, or in a dedicated WSL 2 Ubuntu 24.04 distribution named `Resonance-GPU` (optionally with a suffix) on Windows. `FIELDS` lists the NUL-delimited UTF-8 values passed over stdin. The Linux installer uses sudo's graphical askpass mechanism; Windows runs the system package steps as root inside this distribution, not the scouting processes. The optional `--insights-only` flag leaves all video key fields blank and installs only the ranking service. A zero exit code and `RESONANCE_SETUP_OK` indicate local service startup; the dashboard separately verifies the team's live heartbeat. The installer never sends a Start command.
