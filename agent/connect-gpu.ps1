# Connects this Windows PC's GPU to Resonance, so the dashboard's GPU page can run Parallax on it.
#
#   $env:RESONANCE_AGENT_KEY='rsa_...'; $env:RESONANCE_AGENT_NAME='Team PC'
#   irm https://<your dashboard>/connect-gpu.ps1 | iex
#
# Parallax runs on Linux, so this uses WSL (Windows Subsystem for Linux):
#   1. checks the GPU Windows sees (NVIDIA, or AMD Radeon with Adrenalin 26.1.1 or newer),
#   2. checks WSL and an Ubuntu distro (installing Ubuntu 24.04 if there's none),
#   3. turns on systemd in that distro, so the services keep running,
#   4. runs connect-gpu.sh inside Ubuntu, which installs Parallax and the Resonance runner,
#   5. keeps WSL running while you're signed in to Windows (a hidden launcher in your Startup folder);
#      WSL otherwise stops its Linux services once no Windows program is using it.
#
# Settings come from environment variables: RESONANCE_AGENT_KEY (asked if missing),
# RESONANCE_AGENT_NAME (default: this PC's name), RESONANCE_AUTH_URL, RESONANCE_SITE (where the
# scripts come from; default https://scout.chatfieldrobotics.org) and RESONANCE_WSL_DISTRO (to pick
# a distro). RESONANCE_NO_INSIGHTS=1 skips the insights model (--no-insights on Linux), and
# RESONANCE_INSIGHTS_MODEL chooses a Hugging Face model (--insights-model ID).
# Run it again any time to update; finished steps are skipped.

function Connect-ResonanceGpu {
    $ErrorActionPreference = 'Stop'
    $env:WSL_UTF8 = '1'  # wsl.exe prints UTF-16 otherwise

    function Say($text) { Write-Host "`n==> $text" -ForegroundColor Cyan }
    function Note($text) { Write-Host "    $text" }
    function Fail($text) { Write-Host "`nStopped: $text" -ForegroundColor Red; throw "connect-gpu: $text" }

    $site = if ($env:RESONANCE_SITE) { $env:RESONANCE_SITE.TrimEnd('/') } else { 'https://scout.chatfieldrobotics.org' }
    if ($site -notmatch '^https?://[^\s''"`$;&|]+$') { Fail "RESONANCE_SITE isn't a web address: $site" }

    # -- the agent key --------------------------------------------------------------------------
    if (-not $env:RESONANCE_AGENT_KEY) {
        Write-Host 'This needs an agent key: Settings -> Parallax -> Connect your computer on the dashboard.'
        $secure = Read-Host '    Agent key (rsa_...)' -AsSecureString
        $env:RESONANCE_AGENT_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
    }
    if ($env:RESONANCE_AGENT_KEY -notlike 'rsa_*') { Fail "that doesn't look like an agent key (they start with rsa_)." }
    if (-not $env:RESONANCE_AGENT_NAME) { $env:RESONANCE_AGENT_NAME = $env:COMPUTERNAME }

    # -- 1. the GPU -----------------------------------------------------------------------------
    Say 'Checking the GPU'
    $cards = @(Get-CimInstance Win32_VideoController | Where-Object { $_.Name -match 'NVIDIA|Radeon|AMD' })
    $nvidia = $cards | Where-Object { $_.Name -match 'NVIDIA' } | Select-Object -First 1
    # A Radeon RX/PRO card, not the processor's own graphics.
    $amd = $cards | Where-Object { $_.Name -match 'Radeon (RX|PRO|AI)' } | Select-Object -First 1
    if ($nvidia) {
        $env:RESONANCE_GPU_VENDOR = 'nvidia'; Note $nvidia.Name
    } elseif ($amd) {
        $env:RESONANCE_GPU_VENDOR = 'amd'; Note "$($amd.Name), driver $($amd.DriverVersion)"
        Note 'AMD on WSL needs the Adrenalin driver 26.1.1 or newer.'
    } else {
        Fail 'no NVIDIA GeForce/RTX or AMD Radeon RX GPU found. Parallax needs one with 16 GB or more.'
    }

    # -- 2. WSL and Ubuntu ----------------------------------------------------------------------
    Say 'Checking WSL'
    & wsl.exe --status *> $null
    if ($LASTEXITCODE -ne 0) {
        Fail ('WSL isn''t installed. Open PowerShell as administrator, run:  wsl --install --no-distribution' +
              "`n         then restart Windows and run this command again.")
    }
    $distros = @(& wsl.exe --list --quiet | ForEach-Object { $_.Trim([char]0, ' ') } | Where-Object { $_ })
    $distro = $env:RESONANCE_WSL_DISTRO
    if (-not $distro) { $distro = $distros | Where-Object { $_ -match '^Ubuntu' } | Select-Object -First 1 }
    if (-not $distro) {
        Say 'Installing Ubuntu 24.04 in WSL'
        Note 'Ubuntu opens and asks for a Linux username and password. Pick any; you''ll need the password again.'
        Note 'When it shows a Linux prompt, type  exit  and run this command again.'
        & wsl.exe --install -d Ubuntu-24.04
        return
    }
    if ($distros -notcontains $distro) { Fail "there's no WSL distro called $distro." }
    Note "Using the WSL distro '$distro'"
    $user = (& wsl.exe -d $distro -- id -un).Trim()
    if (-not $user -or $user -eq 'root') {
        Fail "the '$distro' distro has no normal user. Run  wsl -d $distro  once to finish Ubuntu's setup, then run this again."
    }

    # -- 3. systemd -----------------------------------------------------------------------------
    & wsl.exe -d $distro -- sh -c 'grep -qsE "^\s*systemd\s*=\s*true" /etc/wsl.conf'
    if ($LASTEXITCODE -ne 0) {
        Say "Turning on systemd in '$distro' (restarts that distro)"
        & wsl.exe -d $distro -u root -- sh -c 'printf "\n[boot]\nsystemd=true\n" >> /etc/wsl.conf'
        & wsl.exe --terminate $distro | Out-Null
        Start-Sleep -Seconds 3
    }

    # -- 4. Parallax and the runner, inside Ubuntu -----------------------------------------------
    Say "Setting up Parallax inside '$distro' (sudo may ask for your Linux password)"
    $pass = 'RESONANCE_AGENT_KEY/u:RESONANCE_AGENT_NAME/u:RESONANCE_AUTH_URL/u:RESONANCE_SITE/u:RESONANCE_GPU_VENDOR/u:RESONANCE_NONINTERACTIVE/u:SUDO_ASKPASS/u'
    $pass += ':RESONANCE_NO_INSIGHTS/u:RESONANCE_INSIGHTS_MODEL/u'
    $oldWslEnv = $env:WSLENV
    $env:WSLENV = if ($oldWslEnv) { "${oldWslEnv}:$pass" } else { $pass }
    $env:RESONANCE_SITE = $site
    try {
        & wsl.exe -d $distro --cd '~' -- bash -lc "curl -fsSL '$site/connect-gpu.sh' | bash -s --"
        $code = $LASTEXITCODE
    } finally {
        $env:WSLENV = $oldWslEnv
    }
    if ($code -ne 0) { Fail "the setup inside Ubuntu stopped (exit $code). Fix what it said above and run this again." }

    # -- 5. keep WSL running ------------------------------------------------------------------------
    Say 'Keeping WSL running while you''re signed in'
    $startup = [Environment]::GetFolderPath('Startup')
    $launcher = Join-Path $startup 'resonance-gpu-wsl.vbs'
    $cmd = "wsl.exe -d $distro --exec /bin/sleep infinity"
    Set-Content -Path $launcher -Encoding ASCII -Value @(
        "' Keeps WSL ($distro) running so the Resonance runner and Parallax stay up. Written by connect-gpu.ps1.",
        "CreateObject(""WScript.Shell"").Run ""$cmd"", 0, False"
    )
    $running = Get-CimInstance Win32_Process -Filter "Name = 'wsl.exe'" | Where-Object { $_.CommandLine -like '*sleep infinity*' }
    if (-not $running) { Start-Process -FilePath 'wscript.exe' -ArgumentList "`"$launcher`"" }
    Note "Launcher: $launcher (delete it to stop keeping WSL running)"

    Write-Host "`nAll set: WSL keeps the runner going while you're signed in to Windows." -ForegroundColor Green
    Note "Logs from Windows:  wsl -d $distro -- journalctl --user -u resonance-runner -f"
}

Connect-ResonanceGpu
