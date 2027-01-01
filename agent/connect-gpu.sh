#!/usr/bin/env bash
# Connects this computer's GPU to Resonance, so the dashboard's AI page can run Parallax on it.
#
#   curl -fsSL https://<your dashboard>/connect-gpu.sh | RESONANCE_AGENT_KEY='rsa_…' bash -s -- --name 'Team PC'
#
# On Linux (Ubuntu/Debian, Arch, Fedora) or inside WSL Ubuntu on Windows (connect-gpu.ps1 runs it
# there). It:
#   1. checks the GPU: NVIDIA (driver with nvidia-smi) or AMD (ROCm; installed for you on WSL Ubuntu),
#   2. installs Parallax's system packages, uv and deno,
#   3. clones Parallax (github.com/Burger-tech/frc-vision-scorer) and builds its Python env with the
#      CUDA or ROCm PyTorch, as Parallax's README describes,
#   4. puts The Blue Alliance and Hugging Face keys (asked once) in Parallax's .env,
#   5. installs two systemd user services: Parallax's app, and the Resonance runner with --local-gpu,
#      which reports this computer on the AI page and runs an event when someone presses Start.
#
# Re-running it is safe: finished steps are skipped, and it updates the runner to this dashboard's
# version. Options (or the environment variables in brackets):
#   --name NAME          name on the AI page [RESONANCE_AGENT_NAME] (default: the hostname)
#   --key KEY            agent key from Settings → AI insights → Our own computer [RESONANCE_AGENT_KEY]
#   --auth-url URL       sign-in service, for a hosted site other than the default [RESONANCE_AUTH_URL]
#   --couch URL          a self-hosted server's CouchDB instead of a key (with --db, --user;
#                        password in RESONANCE_COUCH_PASSWORD)
#   --site URL           where to download the runner from [RESONANCE_SITE] (default: the dashboard
#                        this script came from, else https://scout.chatfieldrobotics.org)
#   --parallax-dir DIR   Parallax checkout (default ~/parallax/frc-vision-scorer)
#   --max-hours N        longest run the AI page may start (default 12)
#   --no-insights        skip the local AI insights model and disable insights [RESONANCE_NO_INSIGHTS=1]
#   --insights-model ID  Hugging Face model instead of automatic Qwen sizing [RESONANCE_INSIGHTS_MODEL]
#   --no-services        set everything up but don't install or start the services
set -euo pipefail

# Everything runs from main(), called on the last line: under `curl | bash`, bash then has the whole
# script before any step runs, so a command that reads stdin can't swallow the steps after it.
main() {

NAME="${RESONANCE_AGENT_NAME:-}"
KEY="${RESONANCE_AGENT_KEY:-}"
GUI=0
INSIGHTS_ONLY=0
BUNDLE=""
COUCH_PASS="${RESONANCE_COUCH_PASSWORD:-}"
unset RESONANCE_COUCH_PASSWORD RESONANCE_AGENT_KEY
AUTH_URL="${RESONANCE_AUTH_URL:-}"
COUCH="" DB="scouting" COUCH_USER=""
SITE="${RESONANCE_SITE:-https://scout.chatfieldrobotics.org}"
PARALLAX_DIR="$HOME/parallax/frc-vision-scorer"
PARALLAX_REPO="https://github.com/Burger-tech/frc-vision-scorer.git"
MAX_HOURS=12
NO_INSIGHTS="${RESONANCE_NO_INSIGHTS:-0}"
INSIGHTS_MODEL="${RESONANCE_INSIGHTS_MODEL:-}"
SERVICES=1
RUNNER_DIR="$HOME/.local/share/resonance-runner"
CONFIG_DIR="$HOME/.config/resonance-runner"
# ROCm for WSL (AMD's ROCDXG route; amdgpu-install 7.2.1 has no "wsl" usecase any more).
ROCM_WSL_INSTALLER="https://repo.radeon.com/amdgpu-install/7.2.1/ubuntu/noble/amdgpu-install_7.2.1.70201-1_all.deb"
ROCDXG_DEB="https://github.com/ROCm/librocdxg/releases/download/v1.2.2/rocdxg-roct_1.2.2_amd64.deb"

while [ $# -gt 0 ]; do
  case "$1" in
    --desktop) GUI=1; shift ;;
    --insights-only) INSIGHTS_ONLY=1; shift ;;
    --name) NAME="$2"; shift 2 ;;
    --key) KEY="$2"; shift 2 ;;
    --auth-url) AUTH_URL="$2"; shift 2 ;;
    --couch) COUCH="$2"; shift 2 ;;
    --db) DB="$2"; shift 2 ;;
    --user) COUCH_USER="$2"; shift 2 ;;
    --site) SITE="$2"; shift 2 ;;
    --parallax-dir) PARALLAX_DIR="$2"; shift 2 ;;
    --max-hours) MAX_HOURS="$2"; shift 2 ;;
    --no-insights) NO_INSIGHTS=1; shift ;;
    --insights-model) INSIGHTS_MODEL="$2"; shift 2 ;;
    --no-services) SERVICES=0; shift ;;
    -h|--help)
      if [ -f "$0" ]; then sed -n '2,/^set -/p' "$0"
      else printf '%s\n' 'connect-gpu.sh [--name NAME] [--key KEY | --couch URL --db NAME --user USER]' \
        '  [--auth-url URL] [--site URL] [--parallax-dir DIR] [--max-hours N] [--no-services]' \
        '  [--no-insights | --insights-model HUGGING_FACE_ID]'; fi
      exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
done
SITE="${SITE%/}"
if [ "$INSIGHTS_ONLY" = 1 ] && { [ "$GUI" != 1 ] || [ "$NO_INSIGHTS" = 1 ]; }; then
  echo 'Insights-only mode requires desktop setup and insights enabled.' >&2; exit 2
fi

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
note() { printf '    %s\n' "$*"; }
die() { printf '\n\033[31mStopped: %s\033[0m\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }
# Reads from the terminal even when this script itself arrives on stdin (curl | bash).
# Someone can answer questions: output goes to a terminal and /dev/tty opens. Run remotely (wsl.exe
# from a program, ssh without -t), bash can still have a terminal while nobody watches it, so its
# output being a pipe is what counts. RESONANCE_NONINTERACTIVE=1 says so outright.
interactive() {
  [ -z "${RESONANCE_NONINTERACTIVE:-}" ] && { [ -t 1 ] || [ -t 2 ]; } && { [ -r /dev/tty ] && : </dev/tty; } 2>/dev/null
}
ask() {  # ask VAR "prompt" [secret]
  local __v=""
  interactive || die "$2: no one to ask (no terminal). Set it in the environment and run again."
  if [ "${3:-}" = secret ]; then read -r -s -p "    $2: " __v </dev/tty; echo; else read -r -p "    $2: " __v </dev/tty; fi
  printf -v "$1" '%s' "$__v"
}
# WSL can retain the original name after a missing disk. Only accept names
# generated by the desktop installer and always target this same distribution.
desktop_wsl() {
  [[ "$GUI" = 1 && "${WSL_DISTRO_NAME:-}" =~ ^Resonance-GPU(-[0-9a-f]{12})?$ ]]
}
# With SUDO_ASKPASS set (a remote run), sudo asks that program for the password.
sudo_() {
  if [ "$(id -u)" = 0 ]; then "$@"
  elif desktop_wsl; then
    # The dedicated WSL distro has no Linux password. Run just these setup
    # operations as root there, never the app or the runner.
    /mnt/c/Windows/System32/wsl.exe -d "$WSL_DISTRO_NAME" -u root --cd / --exec "$@"
  elif [ -n "${SUDO_ASKPASS:-}" ]; then sudo -A "$@"
  else sudo "$@"; fi
}
# The runner is a systemd user service. WSL can fail to start those, or mount over /run/user after
# they start, which leaves them running but out of reach: "systemctl start" then does nothing.
# Starting them and their folder over fixes it. See https://github.com/microsoft/WSL/issues/13826.
user_services() {
  local uid try
  systemctl --user show-environment >/dev/null 2>&1 && return 0
  desktop_wsl && [ -d /run/systemd/system ] || return 1
  uid="$(id -u)"
  for try in 1 2 3; do
    note "Restarting Linux user services (try $try)"
    sudo_ systemctl restart "user-runtime-dir@$uid.service" "user@$uid.service" >/dev/null 2>&1 || true
    sleep 2
    systemctl --user show-environment >/dev/null 2>&1 && return 0
  done
  return 1
}
need_user_services() {
  user_services && return 0
  if ! grep -qi microsoft /proc/version 2>/dev/null; then
    die "systemd user services aren't available, so the runner can't stay running. Re-run with --no-services and start it yourself."
  elif [ -d /run/systemd/system ]; then
    die "WSL couldn't start Linux user services. Close other WSL apps such as Docker, run 'wsl --update' and then 'wsl --shutdown' in PowerShell, and retry. Finished downloads are kept."
  fi
  die "systemd isn't on in this WSL distro. Add '[boot]' and 'systemd=true' to /etc/wsl.conf, run 'wsl --shutdown' in Windows, then run this again (connect-gpu.ps1 does this for you)."
}
# A question that can be skipped: unanswered (empty) when there's no terminal to ask on.
ask_optional() {
  if interactive; then ask "$@"; else printf -v "$1" '%s' ""; fi
}

# The desktop app starts this file directly. Its single-use pipe carries the
# form values, not shell code. Nothing sensitive goes in argv or the environment.
if [ "$GUI" = 1 ]; then
  RESONANCE_NONINTERACTIVE=1
  PARALLAX_DIR="${RESONANCE_INSTALL_DIR:-$PARALLAX_DIR}"
  MODEL_DIR="${RESONANCE_MODEL_DIR:-}"
  for path in "$PARALLAX_DIR" "$MODEL_DIR"; do
    [[ -z "$path" || ( "$path" = /* && "$path" != / && "$path" != *[[:cntrl:]]* ) ]] || die "Choose a valid absolute folder."
  done
  if [ -n "$MODEL_DIR" ]; then
    mkdir -p -- "$MODEL_DIR" || die "Cannot create the model folder. Check permissions and free space."
    [ -w "$MODEL_DIR" ] || die "The model folder is not writable."
    # Use the same paths during prefetch and in both systemd services.
    export HF_HOME="$MODEL_DIR/huggingface" HF_HUB_CACHE="$MODEL_DIR/huggingface/hub"
    export TORCH_HOME="$MODEL_DIR/torch" EASYOCR_MODULE_PATH="$MODEL_DIR/easyocr"
    unset TRANSFORMERS_CACHE HUGGINGFACE_HUB_CACHE HF_XET_CACHE
  fi
  BUNDLE="$(dirname "$(realpath "${BASH_SOURCE[0]}")")"
  unset KEY COUCH_PASS TBA HF JEV_INPUT
  for field in NAME KEY COUCH DB COUCH_USER COUCH_PASS TEAM TBA HF JEV_INPUT; do
    IFS= read -r -d '' "$field" || die "The setup form was incomplete."
    [[ "${!field}" != *[[:cntrl:]]* ]] || die "Invalid control character in form."
  done
  [[ "$KEY" =~ ^rsa_[0-9a-f]{16}_[[:alnum:]_-]{16,64}$ || ( -z "$KEY" && -n "$COUCH" ) ]] || die "Enter an agent key or a self-hosted server."
  [[ "$INSIGHTS_ONLY" = 1 || ( -n "$HF" && -n "$TBA" ) ]] || die "Enter the Blue Alliance and Hugging Face keys."
  [ -z "$COUCH" ] || [[ "$TEAM" =~ ^[1-9][0-9]{0,4}$ ]] || die "Enter your team number."
  if desktop_wsl; then
    export PATH="$PATH:/usr/lib/wsl/lib"
    export XDG_RUNTIME_DIR="/run/user/$(id -u)"
    sudo_ loginctl enable-linger "$USER" || true
    sudo_ systemctl start "user@$(id -u).service" || true
    need_user_services  # before the long downloads
  fi
fi

[ "$(uname -s)" = Linux ] || die "this script is for Linux (on Windows, use connect-gpu.ps1, which sets up WSL)."
[ "$(id -u)" != 0 ] || die "run it as your normal user, not root. It asks for sudo when it needs it."
if ! have curl; then
  if [ "$GUI" = 1 ] && have apt-get; then sudo_ apt-get update; sudo_ apt-get install -y curl ca-certificates
  else die "curl isn't installed."; fi
fi
WSL=0; grep -qi microsoft /proc/version 2>/dev/null && WSL=1
[ -n "$NAME" ] || NAME="$(cat /etc/hostname 2>/dev/null || echo 'My GPU')"
if [ -z "$COUCH" ] && [ -z "$KEY" ]; then
  echo "This needs an agent key: Settings → AI insights → Our own computer → Connect your computer on the dashboard."
  ask KEY "Agent key (rsa_…)" secret
fi
[ -n "$COUCH" ] || [[ "$KEY" == rsa_* ]] || die "that doesn't look like an agent key (they start with rsa_)."

# -- 1. the GPU -------------------------------------------------------------------------------
say "Checking the GPU"
VENDOR="" VRAM_GB=0
hint=""
if [ "$WSL" = 1 ]; then
  [ -e /dev/dxg ] || die "WSL cannot see the Windows GPU device (/dev/dxg). Update WSL and the GPU driver in Windows, restart Windows and retry."
  # Respect the Windows selection even if the other vendor's tools are present.
  hint="${RESONANCE_GPU_VENDOR:-}"
fi
if [ "$hint" != amd ] && have nvidia-smi; then
  say "Checking NVIDIA in Linux"
  if memory=$(timeout -k 5s 20s nvidia-smi --query-gpu=memory.total --format=csv,noheader,nounits 2>/dev/null); then
    memory=${memory%%$'\n'*}
    if [[ "$memory" =~ ^[[:space:]]*([0-9]+)[[:space:]]*$ ]]; then
      VRAM_GB=$(( 10#${BASH_REMATCH[1]} / 1024 ))
      VENDOR=nvidia
      note "NVIDIA, ${VRAM_GB} GB"
    elif [ "$hint" = nvidia ]; then
      die "nvidia-smi did not report GPU memory. Check the NVIDIA driver in Windows and retry."
    fi
  else
    case "$?" in
      124|137) die "nvidia-smi timed out after 20 seconds. Restart the computer and check the NVIDIA driver." ;;
    esac
  fi
fi
if [ -z "$VENDOR" ]; then
  if [ "$hint" = nvidia ]; then
    die "nvidia-smi doesn't work in WSL. Install or update the NVIDIA driver in Windows, or select AMD Radeon if appropriate."
  elif [ "$hint" = amd ] || have rocminfo || [ -x /opt/rocm/bin/rocminfo ] || { [ -e /dev/kfd ] && lspci 2>/dev/null | grep -qi 'AMD/ATI'; }; then
    VENDOR=amd
  elif [ "$WSL" = 1 ]; then
    a=""; ask a "Is this PC's GPU an AMD Radeon? [y/N]"
    case "$a" in [yY]*) VENDOR=amd ;; esac
  fi
fi
[ -n "$VENDOR" ] || die "no NVIDIA or AMD GPU found. Parallax needs one with 16 GB or more (an NVIDIA RTX 3090/4090/5090 or AMD RX 7900/7800 class)."

if [ "$VENDOR" = amd ]; then
  export PATH="$PATH:/opt/rocm/bin"
  if [ "$WSL" = 1 ]; then
    export HSA_ENABLE_DXG_DETECTION=1
    # An interrupted setup can leave rocminfo installed without the WSL bridge.
    if ! have rocminfo || { desktop_wsl && [ ! -e /opt/rocm/lib/librocdxg.so.1 ]; }; then
      # shellcheck disable=SC1091
      codename="$(. /etc/os-release && echo "${VERSION_CODENAME:-}")"
      [ "$codename" = noble ] || die "Automatic AMD setup needs Ubuntu 24.04 in WSL."
      tmp="$(mktemp -d)"
      if ! have rocminfo; then
        say "Downloading AMD installer"
        curl -fsSL --retry 2 --max-time 120 -o "$tmp/amdgpu-install.deb" "$ROCM_WSL_INSTALLER" || die "Could not download AMD's Ubuntu installer from repo.radeon.com. Check the WSL network and retry."
        say "Preparing AMD packages"
        sudo_ apt-get update || die "Ubuntu could not refresh its package lists for ROCm. Check the WSL network and retry."
        sudo_ apt-get install -y "$tmp/amdgpu-install.deb" || die "Ubuntu could not install AMD's package manager (apt exit $?). Check free space in the WSL disk and retry."
        sudo_ apt-get update || die "Ubuntu could not refresh AMD's package repository. Check access to repo.radeon.com and retry."
        say "Installing ROCm for WSL (AMD's ROCm 7.2.1; a few GB)"
        sudo_ env DEBIAN_FRONTEND=noninteractive amdgpu-install -y --usecase=rocm --no-dkms || die "AMD's ROCm installer failed in Ubuntu (exit $?). Check WSL disk space and retry."
      fi
      say "Installing AMD WSL bridge"
      curl -fsSL --retry 2 --max-time 120 -o "$tmp/rocdxg.deb" "$ROCDXG_DEB" || die "Could not download AMD's ROCDXG bridge from GitHub. Check the WSL network and retry."
      sudo_ dpkg -i "$tmp/rocdxg.deb" || die "Ubuntu could not install AMD's ROCDXG bridge (dpkg exit $?). Retry setup."
      sudo_ ldconfig || die "Ubuntu could not refresh the library cache for AMD's WSL bridge."
      echo 'export HSA_ENABLE_DXG_DETECTION=1' | sudo_ tee /etc/profile.d/rocdxg.sh >/dev/null || die "Could not enable AMD GPU detection in WSL."
      rm -rf "$tmp"
    fi
  fi
  say "Checking AMD with rocminfo"
  info=$(timeout -k 5s 30s rocminfo 2>/dev/null) || {
    code=$?
    case "$code" in
      124|137) die "rocminfo timed out after 30 seconds. Restart the computer and check the AMD driver." ;;
      *) die "rocminfo failed (exit $code). On Windows, check that Adrenalin 26.1.1 or newer is installed and restart Windows. On Linux, check ROCm." ;;
    esac
  }
  name=$(grep -m1 -E '^\s*Marketing Name:.*(Radeon|Instinct)' <<< "$info" | sed 's/.*Name:\s*//') || true
  arch=$(grep -m1 -oE 'gfx[0-9a-f]+' <<< "$info") || true
  [ -n "$arch" ] || die "ROCm can't see the AMD GPU (rocminfo shows no gfx device). On native Linux, install ROCm per AMD's guide; on WSL, update the Adrenalin driver."
  # WSL exposes /dev/dxg, not native Linux render nodes or rocm-smi counters.
  if [ "$WSL" != 1 ]; then
    if ! id -nG | grep -qw render; then
      sudo_ usermod -a -G render,video "$USER" || die "Cannot grant GPU access. Check the Linux render and video groups."
      note "Added you to the render and video groups. If PyTorch can't see the GPU below, sign out and in again."
    fi
    memory=$(timeout -k 5s 10s rocm-smi --showmeminfo vram --json 2>/dev/null || true)
    if [[ "$memory" =~ \"VRAM\ Total\ Memory\ \(B\)\":[[:space:]]*\"([0-9]+)\" ]]; then
      VRAM_GB=$(( 10#${BASH_REMATCH[1]} / 1073741824 ))
    fi
  fi
  if [ "$VRAM_GB" -gt 0 ]; then note "${name:-AMD GPU} ($arch), ${VRAM_GB} GB"; else note "${name:-AMD GPU} ($arch)"; fi
  [[ "$arch" == gfx11* || "$arch" == gfx12* ]] || note "Parallax is only tested on RDNA3 (gfx11) AMD cards; this one may not work."
fi
if [ "$INSIGHTS_ONLY" = 0 ] && [ "$VRAM_GB" -gt 0 ] && [ "$VRAM_GB" -lt 15 ]; then
  die "the GPU has ${VRAM_GB} GB of memory; Parallax needs about 16 GB."
fi

# -- 2. packages ------------------------------------------------------------------------------
export PATH="$HOME/.local/bin:$HOME/.deno/bin:$PATH"
if [ "$INSIGHTS_ONLY" = 1 ]; then
  say "Building local AI environment"
  mkdir -p -- "$PARALLAX_DIR"
  if ! have python3 && have apt-get; then sudo_ apt-get update; sudo_ apt-get install -y python3; fi
  have python3 || die "Install Python 3 for the background runner."
  have uv || { curl -LsSf https://astral.sh/uv/install.sh | sh >/dev/null; }
  PY="$PARALLAX_DIR/.venv-insights/bin/python"
  [ -x "$PY" ] || uv venv --python 3.12 "$PARALLAX_DIR/.venv-insights"
else
say "Installing Parallax's system packages"
if have apt-get; then
  sudo_ apt-get update
  sudo_ env DEBIAN_FRONTEND=noninteractive apt-get install -y python3 git git-lfs ffmpeg tesseract-ocr tesseract-ocr-eng libgl1 libglib2.0-0 curl unzip
elif have pacman; then
  sudo_ pacman -S --needed --noconfirm python git git-lfs ffmpeg tesseract tesseract-data-eng curl unzip
elif have dnf; then
  sudo_ dnf install -y git git-lfs ffmpeg tesseract tesseract-langpack-eng mesa-libGL curl unzip
else
  note "Unknown package manager: install git, git-lfs, ffmpeg, tesseract (English data), curl and unzip yourself."
fi
git lfs install --skip-repo >/dev/null
have uv || { note "installing uv"; curl -LsSf https://astral.sh/uv/install.sh | sh >/dev/null; }
have deno || { note "installing deno (yt-dlp uses it for YouTube)"; curl -fsSL https://deno.land/install.sh | sh -s -- -y >/dev/null; }

# -- 3. Parallax ------------------------------------------------------------------------------
say "Parallax in $PARALLAX_DIR"
if [ ! -d "$PARALLAX_DIR/.git" ]; then
  mkdir -p "$(dirname "$PARALLAX_DIR")"
  if [ "$GUI" = 1 ]; then
    # Pull large model files separately so LFS can report progress to the GUI.
    GIT_LFS_SKIP_SMUDGE=1 git clone --progress -b main "$PARALLAX_REPO" "$PARALLAX_DIR"
  else
    git clone -b main "$PARALLAX_REPO" "$PARALLAX_DIR"
  fi
else
  note "already cloned; leaving its files as they are"
fi
cd "$PARALLAX_DIR"
if [ "$GUI" = 1 ]; then
  say "Downloading tracking models"
  GIT_LFS_FORCE_PROGRESS=1 git lfs pull
else
  git lfs pull
fi
# Models the app loads must be real files. Parallax's .lfsconfig leaves its archival models as
# pointers on purpose (lfs.fetchexclude), so those don't count; `git config` only reads that file
# with -f.
ex="$(git config -f .lfsconfig --get lfs.fetchexclude || true)"
small=$(git lfs ls-files -X "$ex" -I 'runs/train/**,data/teacher/models/**' 2>/dev/null | awk '$2=="-"{print $3}' | head -3 || true)
[ -z "$small" ] || die "some model files are still Git LFS pointers ($small). Run 'git lfs pull' in $PARALLAX_DIR and try again."

PY="$PARALLAX_DIR/.venv/bin/python"
fi
# AMD's WSL guide: PyTorch's bundled HSA runtime can't reach the GPU through WSL; use ROCm's.
use_rocm_hsa() {  # use_rocm_hsa PYTHON
  local lib f
  lib=$("$1" -c 'import torch, os; print(os.path.join(os.path.dirname(torch.__file__), "lib"))')
  for f in "$lib"/libhsa-runtime64.so*; do [ -e "$f" ] && mv -f "$f" "$f.bundled"; done
  cp -f /opt/rocm/lib/libhsa-runtime64.so* "$lib/"
}
gpu_ok() { "$PY" -c 'import torch, sys; sys.exit(0 if torch.cuda.is_available() else 1)' 2>/dev/null; }
if [ "$INSIGHTS_ONLY" = 1 ]; then
  if ! gpu_ok; then
    index=cu128
    [ "$VENDOR" != amd ] || index=rocm7.1
    uv pip install --python "$PY" --index-url "https://download.pytorch.org/whl/$index" "torch==2.10.0+$index" || die "Could not install GPU PyTorch for local insights."
    if [ "$VENDOR" = amd ] && [ "$WSL" = 1 ] && ! gpu_ok; then use_rocm_hsa "$PY"; fi
  fi
  uv pip install --python "$PY" 'transformers==5.3.0' || die "Could not install the local model libraries."
elif [ -x "$PY" ] && gpu_ok; then
  note "Python env already works with the GPU"
else
  say "Building Parallax's Python env (PyTorch for $VENDOR; several GB)"
  R=deploy/runpod
  [ -x "$PY" ] || uv venv --python 3.12 .venv
  if [ "$VENDOR" = amd ]; then
    uv pip install --python "$PY" --index-url https://download.pytorch.org/whl/rocm7.1 \
      torch==2.10.0+rocm7.1 torchvision==0.25.0+rocm7.1
    grep -vE '^(--extra-index-url|torch==|torchvision==)' "$R/requirements-runpod.txt" > "$PARALLAX_DIR/.venv/requirements-rocm.txt"
    uv pip install --python "$PY" --override "$R/requirements-runpod-overrides.txt" -r "$PARALLAX_DIR/.venv/requirements-rocm.txt"
  else
    uv pip install --python "$PY" --index-strategy unsafe-best-match \
      --override "$R/requirements-runpod-overrides.txt" -r "$R/requirements-runpod.txt"
  fi
  uv pip uninstall --python "$PY" opencv-python >/dev/null 2>&1 || true
  uv pip install --python "$PY" --reinstall --no-deps opencv-python-headless==4.10.0.84
  SAM2_BUILD_CUDA=0 uv pip install --python "$PY" --no-deps --no-build-isolation -r "$R/requirements-runpod-git.txt"
  if [ "$VENDOR" = amd ] && [ "$WSL" = 1 ] && ! gpu_ok; then use_rocm_hsa "$PY"; fi
fi
if ! gpu_ok && [ "$VENDOR" = amd ] && HSA_OVERRIDE_GFX_VERSION=11.0.0 gpu_ok; then
  GFX_OVERRIDE=11.0.0
  note "PyTorch needs HSA_OVERRIDE_GFX_VERSION=11.0.0 for this card; the services set it."
fi
# Only ever set it to a real version: ROCm treats an empty HSA_OVERRIDE_GFX_VERSION as invalid and
# hides the GPU.
[ -z "${GFX_OVERRIDE:-}" ] || export HSA_OVERRIDE_GFX_VERSION="$GFX_OVERRIDE"
gpu_ok || die "PyTorch in $PY can't use the GPU. Check the driver (nvidia-smi or rocminfo), then run this again."
note "$("$PY" -c 'import torch; print("PyTorch", torch.__version__, "sees", torch.cuda.get_device_name(0))' 2>/dev/null)"

# Parallax's own bumper reader ("FRC Judge": Gemma 4 E4B with its LoRA, served on :8105 in the
# Jev format), for teams without a Jev token. Its own venv, since it needs transformers 5 while
# Parallax pins 4.x. Same pins as Parallax's deploy/runpod/requirements-gemma-judge.txt, with ROCm
# PyTorch on AMD. Models go to the default Hugging Face cache, where the judge looks when it starts.
setup_judge() {
  local jpy="$PARALLAX_DIR/.venv-gemma4/bin/python" req="$PARALLAX_DIR/deploy/runpod/requirements-gemma-judge.txt"
  local judge_ok='import torch, transformers, peft, sys; sys.exit(0 if torch.cuda.is_available() else 1)'
  say "Parallax's own bumper reader (FRC Judge; about 10 GB the first time)"
  [ -f "$req" ] || { note "this Parallax has no $req"; return 1; }
  if ! [ -x "$jpy" ] || ! "$jpy" -c "$judge_ok" 2>/dev/null; then
    [ -x "$jpy" ] || uv venv --managed-python --python 3.12 "$PARALLAX_DIR/.venv-gemma4" || return 1
    if [ "$VENDOR" = amd ]; then
      uv pip install --python "$jpy" --index-url https://download.pytorch.org/whl/rocm7.1 \
        torch==2.10.0+rocm7.1 torchvision==0.25.0+rocm7.1 || return 1
      grep -vE '^(--extra-index-url|torch==|torchvision==|bitsandbytes)' "$req" > "$PARALLAX_DIR/.venv-gemma4/req-rocm.txt"
      uv pip install --python "$jpy" -r "$PARALLAX_DIR/.venv-gemma4/req-rocm.txt" || return 1
      if [ "$WSL" = 1 ] && ! "$jpy" -c "$judge_ok" 2>/dev/null; then use_rocm_hsa "$jpy"; fi
    else
      uv pip install --python "$jpy" --index-strategy unsafe-best-match -r "$req" || return 1
    fi
    "$jpy" -c "$judge_ok" || { note "the reader's PyTorch can't use the GPU"; return 1; }
  fi
  # Base model, the speech model its /v1/transcribe loads, and the LoRA adapter (unpacked from the repo).
  HF_TOKEN="$(envget HF_TOKEN || true)" "$jpy" - "$PARALLAX_DIR" "${BUNDLE:-}" <<'PYEOF' || return 1
import os, sys
sys.path.insert(0, sys.argv[1])
os.chdir(sys.argv[1])
from huggingface_hub import snapshot_download
from web.frc_judge.server import resolve_adapter_dir
if sys.argv[2]:
    sys.path.insert(0, sys.argv[2])
    from setup_progress import download
for label, repo in [("bumper", os.environ.get("FRC_JUDGE_MODEL") or "google/gemma-4-E4B-it"),
                    ("speech", os.environ.get("FRC_JUDGE_ASR_MODEL") or "openai/whisper-large-v3-turbo")]:
    if sys.argv[2]:
        download(repo, label)
    else:
        print("    model", repo, "->", snapshot_download(repo, token=os.environ.get("HF_TOKEN") or None))
print("    adapter ->", resolve_adapter_dir(os.environ.get("FRC_JUDGE_ADAPTER") or None))
PYEOF
}

# -- 4. keys ----------------------------------------------------------------------------------
READER_ENV=""
if [ "$INSIGHTS_ONLY" = 0 ]; then
say "Parallax's keys (.env)"
[ -f .env ] || cp .env.example .env
chmod 600 .env
envget() { grep -E "^$1=" .env | tail -1 | cut -d= -f2- | sed -e 's/^["'\'']//' -e 's/["'\'']$//'; }
envset() {  # envset NAME VALUE: replace or append, without the value ever reaching a command line
  local tmp; tmp="$(mktemp)"; grep -vE "^$1=" .env > "$tmp" || true
  printf '%s=%s\n' "$1" "$2" >> "$tmp"; cat "$tmp" > .env; rm -f "$tmp"
}
if [ "$GUI" = 1 ]; then
  envset TBA_API_KEY "$TBA"
  envset HF_TOKEN "$HF"
  envset JEV_TYPESAFE_API_TOKEN "$JEV_INPUT"
  unset HF TBA JEV_INPUT
fi
v="$(envget TBA_API_KEY || true)"
if [ -z "$v" ]; then
  note "The Blue Alliance read key: thebluealliance.com/account → Read API Keys"
  ask v "TBA key" secret; [ -n "$v" ] || die "Parallax needs a TBA key to follow events."; envset TBA_API_KEY "$v"
fi
v="$(envget HF_TOKEN || true)"
if [ -z "$v" ]; then
  note "Hugging Face token (read) from an account with access to facebook/sam3"
  ask v "Hugging Face token" secret; [ -n "$v" ] && envset HF_TOKEN "$v" || note "skipped: tracking falls back to a weaker tracker"
fi
v="$(envget JEV_TYPESAFE_API_TOKEN || true)"
if [ -z "$v" ]; then
  note "Robots are named by reading bumper numbers. With a Jev token (TypeSafe, hosted) that's quick;"
  note "without one, Parallax runs its own reader on this GPU (set up next; it takes a few more minutes a match)."
  ask_optional v "Jev token (Enter to skip)" secret; [ -z "$v" ] || envset JEV_TYPESAFE_API_TOKEN "$v"
fi
JEV="$(envget JEV_TYPESAFE_API_TOKEN || true)"
if [ -z "$JEV" ]; then
  if setup_judge; then
    # The app starts the judge for bumper reads and stops it before SAM3 tracking (phase-exclusive),
    # so the two never share the GPU's memory.
    READER_ENV="TEAM_READER=jev JEV_URL=http://127.0.0.1:8105/v1/systemone JUDGE_PHASE_EXCLUSIVE=1"
    # 4-bit (8.8 GB instead of 14.8) needs bitsandbytes, which is NVIDIA-only here.
    if [ "$VENDOR" = nvidia ] && [ "$VRAM_GB" -lt 24 ]; then READER_ENV="$READER_ENV FRC_JUDGE_4BIT=1"; fi
    # On or off, as chosen in Resonance Desktop (desktop/bumper_reader.py writes the same lines). At full size it
    # needs about 15 GB plus what the desktop uses. On a 16 GB card it crashes, hangs, or takes the match down.
    reader="$(sed -n 's/^RESONANCE_BUMPER_READER=//p' "$CONFIG_DIR/env" 2>/dev/null | tail -1 || true)"
    case "$reader" in
      on|off) READER_ENV="$READER_ENV RESONANCE_BUMPER_READER=$reader" ;;
      *) reader=on
         # rocm-smi doesn't work in WSL, so ask PyTorch. A "20 GB" card reports a little less, which rounds down to 19.
         if [ "$VENDOR" = amd ] && [ "$VRAM_GB" = 0 ]; then
           VRAM_GB="$("$PY" -c 'import torch; print(torch.cuda.get_device_properties(0).total_memory // 2**30)' 2>/dev/null | tail -1 || true)"
           [[ "$VRAM_GB" =~ ^[0-9]+$ ]] || VRAM_GB=0
         fi
         if [ "$VENDOR" = amd ] && [ "$VRAM_GB" -gt 0 ] && [ "$VRAM_GB" -lt 19 ]; then
           reader=off
           note "The bumper reader stays off: it needs a card with 20 GB or more. Robots are still named, less often."
         fi ;;
    esac
    # Parallax can't start it without its Python. JEV_URL stays, or Parallax wouldn't name robots at all.
    [ "$reader" = on ] || READER_ENV="$READER_ENV FRC_JUDGE_VENV=/nonexistent/bumper-reader-off"
  else
    [ "$GUI" = 0 ] || die "Bumper reader installation failed. Check Hugging Face access, or supply a Jev token and retry."
    note "the reader didn't set up; robots stay unnamed until it does (run this script again)"
  fi
fi

fi

# -- 5. the runner ----------------------------------------------------------------------------
say "The Resonance runner ($SITE)"
mkdir -p "$RUNNER_DIR" "$CONFIG_DIR"
for f in resonance-agent.py parallax-runner.py insights.py insights-llm.py fvs-engine.py; do
  if [ "$GUI" = 1 ]; then
    cp "$BUNDLE/${f//-/_}" "$RUNNER_DIR/${f//-/_}.new"
  else
    curl -fsSL "$SITE/$f" -o "$RUNNER_DIR/${f//-/_}.new" || die "couldn't download $SITE/$f. Pass --site with your dashboard's address."
  fi
  head -1 "$RUNNER_DIR/${f//-/_}.new" | grep -q python || die "$SITE/$f isn't the Python file (is --site right?)."
  mv -f "$RUNNER_DIR/${f//-/_}.new" "$RUNNER_DIR/${f//-/_}"
done

# Reuse a GPU Python rather than changing Parallax's pins. Cache one model now; no need for
# internet or a Hugging Face token in the runner, and no model stays loaded between requests.
setup_insights() {
  local ipy
  local insights_ok='import sys, torch, transformers; sys.exit(0 if torch.cuda.is_available() else 1)'
  say "AI insights (about 1–6 GB the first time)"
  local token=""
  local candidates=("$PY")
  if [ "$INSIGHTS_ONLY" = 0 ]; then
    candidates=("$PARALLAX_DIR/.venv-gemma4/bin/python" "$PY")
    token="$(envget HF_TOKEN || true)"
  fi
  for ipy in "${candidates[@]}"; do
    if [ -x "$ipy" ] && "$ipy" -I -c "$insights_ok" 2>/dev/null; then
      HF_TOKEN="$token" "$ipy" -I - "$RUNNER_DIR" "$INSIGHTS_MODEL" "${BUNDLE:-}" <<'PYEOF' || return 1
import os, sys, torch
from huggingface_hub import snapshot_download
sys.path.insert(0, sys.argv[1])
from insights_llm import choose_model
repo = sys.argv[2] or choose_model(torch.cuda.mem_get_info()[1] / 2**30)
if not repo:
    sys.exit("Not enough GPU memory for AI insights")
if sys.argv[3]:
    sys.path.insert(0, sys.argv[3])
    from setup_progress import download
    download(repo, "ranking")
else:
    print("    model", repo, "->", snapshot_download(repo, token=os.environ.get("HF_TOKEN") or None))
PYEOF
      INSIGHTS_ARGS=(--insights-python "$ipy")
      return 0
    fi
  done
  note "neither Parallax Python has both GPU PyTorch and transformers"
  return 1
}
INSIGHTS_ARGS=(--no-insights)
if [ "$NO_INSIGHTS" != 1 ]; then
  if ! setup_insights; then
    [ "$GUI" = 0 ] || die "Model setup failed. Check disk space, GPU drivers and internet access, then retry."
    note "AI insights stay off; run this script again to retry"
  fi
fi

umask 077
{
  [ -z "$KEY" ] || printf 'RESONANCE_AGENT_KEY=%s\n' "$KEY"
  [ -z "$AUTH_URL" ] || printf 'RESONANCE_AUTH_URL=%s\n' "$AUTH_URL"
  if [ -n "$COUCH_PASS" ]; then
    escaped="${COUCH_PASS//\\/\\\\}"
    printf 'RESONANCE_COUCH_PASSWORD="%s"\n' "${escaped//\"/\\\"}"
  fi
  if [ "$GUI" = 1 ] && [ -n "$COUCH" ]; then printf 'RESONANCE_TEAM=%s\n' "$TEAM"; fi
  if [ "$GUI" = 1 ] && [ -n "$MODEL_DIR" ]; then
    for var in HF_HOME HF_HUB_CACHE TORCH_HOME EASYOCR_MODULE_PATH; do
      value="${!var}"
      escaped="${value//\\/\\\\}"
      printf '%s="%s"\n' "$var" "${escaped//\"/\\\"}"
    done
  fi
  if [ "$WSL" = 1 ] && [ "$VENDOR" = amd ]; then printf 'HSA_ENABLE_DXG_DETECTION=1\n'; fi
  [ -z "${GFX_OVERRIDE:-}" ] || printf 'HSA_OVERRIDE_GFX_VERSION=%s\n' "$GFX_OVERRIDE"
  for kv in $READER_ENV; do printf '%s\n' "$kv"; done
  printf 'PATH=%s\n' "$HOME/.local/bin:$HOME/.deno/bin:/opt/rocm/bin:/usr/local/bin:/usr/bin:/bin:/usr/lib/wsl/lib"
} > "$CONFIG_DIR/env"
chmod 600 "$CONFIG_DIR/env"
umask 022
WHERE=()
if [ -n "$COUCH" ]; then WHERE=(--couch "$COUCH" --db "$DB"); [ -z "$COUCH_USER" ] || WHERE+=(--user "$COUCH_USER"); fi
GPU_CMD=()
[ "$INSIGHTS_ONLY" = 0 ] || GPU_CMD+=(--insights-only)
# Compiling SAM3 (torch.compile) is very slow on AMD GPUs; NVIDIA cards keep it, it's faster there.
[ "$VENDOR" != amd ] || GPU_CMD+=(--no-sam3-compile)
if [ "$WSL" = 1 ] && [ "$VENDOR" = amd ]; then
  # rocm-smi can't reach the GPU under WSL, but Windows' own GPU counters can: the AI page gets
  # load and memory from them (no temperature or power). Printed as one nvidia-smi CSV row.
  if [ "$GUI" = 1 ]; then
    cp "$BUNDLE/wsl-gpu.ps1" "$RUNNER_DIR/wsl-gpu.ps1.new"
  else
    curl -fsSL "$SITE/wsl-gpu.ps1" -o "$RUNNER_DIR/wsl-gpu.ps1.new" || die "Could not download the Windows GPU monitor."
  fi
  mv -f "$RUNNER_DIR/wsl-gpu.ps1.new" "$RUNNER_DIR/wsl-gpu.ps1"
  {
    echo '#!/usr/bin/env bash'
    echo '# GPU readings for the Resonance runner under WSL (written by connect-gpu.sh): one nvidia-smi CSV row.'
    printf 'name=%q\n' "$(printf '%s' "${name:-AMD GPU}" | tr -d ',' | sed 's/ *$//')"
    printf 'ps1=%q\n' "$(wslpath -w "$RUNNER_DIR/wsl-gpu.ps1")"
    cat <<'EOF'
ps=/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe
out=$("$ps" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$ps1" </dev/null 2>/dev/null | tr -d '\r' | tail -1)
IFS=, read -r util used total <<<"$out"
if [ -z "$used" ]; then echo "Windows didn't give GPU readings (powershell.exe from WSL: ${out:-no output})" >&2; exit 1; fi
echo "0, $name, $util, $used, ${total:-}, , , , , "
EOF
  } > "$RUNNER_DIR/wsl-gpu-stats.sh"
  chmod 755 "$RUNNER_DIR/wsl-gpu-stats.sh"
  if row="$("$RUNNER_DIR/wsl-gpu-stats.sh" </dev/null 2>&1)"; then note "GPU readings from Windows: $row"; else note "GPU readings: $row"; fi
  GPU_CMD+=(--gpu-cmd "$RUNNER_DIR/wsl-gpu-stats.sh")
fi
# A launcher, so names with spaces or quotes survive (systemd's own quoting differs from the shell's).
{
  echo '#!/usr/bin/env bash'
  [ -z "$INSIGHTS_MODEL" ] || printf 'export RESONANCE_INSIGHTS_MODEL=%q\n' "$INSIGHTS_MODEL"
  printf 'exec python3 %s\n' "$(printf '%q ' "$RUNNER_DIR/parallax_runner.py" --parallax-dir "$PARALLAX_DIR" --name "$NAME" \
    --local-gpu --max-hours "$MAX_HOURS" "${INSIGHTS_ARGS[@]}" ${WHERE[@]+"${WHERE[@]}"} ${GPU_CMD[@]+"${GPU_CMD[@]}"})"
} > "$RUNNER_DIR/run-runner.sh"
chmod 755 "$RUNNER_DIR/run-runner.sh"

if [ "$SERVICES" = 0 ]; then
  say "Done (no services). Start Parallax's app and the runner yourself:"
  note "cd $PARALLAX_DIR && .venv/bin/python -m uvicorn --app-dir web app:app --host 127.0.0.1 --port 8004"
  note "set -a; . $CONFIG_DIR/env; set +a; $RUNNER_DIR/run-runner.sh"
  exit 0
fi

need_user_services

say "Installing the services"
UNIT_DIR="$HOME/.config/systemd/user"; mkdir -p "$UNIT_DIR"
services=(resonance-runner)
video_deps=''
if [ "$INSIGHTS_ONLY" = 0 ]; then
services=(parallax-app resonance-runner)
video_deps=$'After=parallax-app.service\nWants=parallax-app.service'
# Keep the user-selected checkout path out of systemd's command parser
# (spaces, percent specifiers, quotes and dollar signs must stay literal).
{
  echo '#!/usr/bin/env bash'
  printf 'cd -- %q || exit 1\n' "$PARALLAX_DIR"
  # Transformers 5 copies weights to the GPU from several threads. On AMD WSL this can
  # crash the local bumper reader in librocdxg's CreateContext during loading.
  if [ "$WSL" = 1 ] && [ "$VENDOR" = amd ] && [ -n "$READER_ENV" ]; then
    echo 'export HF_DEACTIVATE_ASYNC_LOAD="${HF_DEACTIVATE_ASYNC_LOAD:-1}"'
  fi
  echo 'exec .venv/bin/python -m uvicorn --app-dir web app:app --host 127.0.0.1 --port 8004'
} > "$RUNNER_DIR/run-parallax.sh"
chmod 755 "$RUNNER_DIR/run-parallax.sh"
cat > "$UNIT_DIR/parallax-app.service" <<EOF
# Parallax's app (written by Resonance's connect-gpu.sh). Matches are analysed here.
[Unit]
Description=Parallax app (FRC match video analysis)
After=network-online.target

[Service]
EnvironmentFile=%h/.config/resonance-runner/env
Environment=AUTO_CALIB_ON_LOAD=0 PYTHONUNBUFFERED=1
ExecStart=%h/.local/share/resonance-runner/run-parallax.sh
# If the bumper reader runs the computer out of memory, lose the reader and not the match.
OOMPolicy=continue
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
EOF
fi
cat > "$UNIT_DIR/resonance-runner.service" <<EOF
# Resonance runner for this computer's GPU (written by connect-gpu.sh): reports it on the
# dashboard's AI page and runs an event when someone presses Start there.
[Unit]
Description=Resonance runner (own GPU)
After=network-online.target
$video_deps

[Service]
EnvironmentFile=%h/.config/resonance-runner/env
ExecStart=%h/.local/share/resonance-runner/run-runner.sh
KillMode=mixed
TimeoutStopSec=90
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
systemctl --user enable "${services[@]}" >/dev/null
systemctl --user restart "${services[@]}"
loginctl enable-linger "$USER" 2>/dev/null || sudo_ loginctl enable-linger "$USER" || true

say "Waiting for the runner to report in"
for _ in $(seq 1 12); do
  sleep 5
  if journalctl --user -u resonance-runner --since "-2min" --no-pager 2>/dev/null | grep -q "parallax-runner"; then break; fi
done
journalctl --user -u resonance-runner -n 5 --no-pager 2>/dev/null | sed 's/^/    /' || true
systemctl --user is-active --quiet resonance-runner || die "the runner didn't start. See: journalctl --user -u resonance-runner"

if [ "$GUI" = 1 ]; then
  [ "$INSIGHTS_ONLY" = 1 ] || systemctl --user is-active --quiet parallax-app || die "Parallax did not start. Check the driver and retry."
  if [ -f "$BUNDLE/VERSION" ]; then
    cp "$BUNDLE/VERSION" "$RUNNER_DIR/desktop-version.new"
    mv -f "$RUNNER_DIR/desktop-version.new" "$RUNNER_DIR/desktop-version"
  fi
  echo RESONANCE_SETUP_OK
  return 0
fi
cat <<EOF

$(printf '\033[32m')Connected.$(printf '\033[0m') "$NAME" shows up on the dashboard's AI page within a minute, with a Start button.

  Logs:        journalctl --user -u resonance-runner -f     (Parallax: -u parallax-app)
  Stop:        systemctl --user stop resonance-runner parallax-app
  Disconnect:  revoke the key in Settings → AI insights → Our own computer, then
               systemctl --user disable --now resonance-runner parallax-app
EOF
}

main "$@"
