# Runs the built Windows installer for real: install, replace a running copy, update from 1.x, uninstall.
# For CI or a spare Windows account only. It removes the installed app and its AI account connection.
param([switch]$Yes)
$ErrorActionPreference = 'Stop'
if (-not ($env:CI -or $Yes)) { throw 'This uninstalls Resonance Desktop and disconnects its AI account. Add -Yes to run it.' }
$setup = Join-Path $PSScriptRoot 'dist\Resonance-Setup-Windows-x64.exe'
$folder = Join-Path $env:LOCALAPPDATA 'Programs\Resonance Desktop'
$app = Join-Path $folder 'Resonance.exe'
$data = Join-Path $env:LOCALAPPDATA 'Resonance'
$log = Join-Path $env:TEMP 'resonance-install.log'

function Run($file, $arguments, $seconds = 180) {
    # Not Start-Process -Wait: that also waits for programs the installer leaves running.
    $process = Start-Process $file -ArgumentList $arguments -PassThru
    $null = $process.Handle  # keeps ExitCode readable
    if (-not $process.WaitForExit($seconds * 1000)) { $process.Kill(); throw "$file $arguments didn't finish" }
    if ($process.ExitCode) {
        if (Test-Path $log) { Get-Content $log -Tail 60 }
        throw "$file $arguments ended with $($process.ExitCode)"
    }
}
function WaitFor($what, $condition, $seconds = 45) {
    for ($i = 0; $i -lt $seconds * 2; $i++) { if (& $condition) { Write-Host "ok: $what"; return }; Start-Sleep -Milliseconds 500 }
    if (Test-Path $log) { Get-Content $log -Tail 60 }
    Copies | Format-Table Id, MainWindowTitle, StartTime | Out-String | Write-Host
    Get-ChildItem $data -Recurse -File -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName
    Get-Content "$data\desktop-error.txt", "$data\insights\log.txt" -ErrorAction SilentlyContinue
    throw "Failed: $what"
}
function Copies { @(Get-Process Resonance -ErrorAction SilentlyContinue) }
function Windows_ { @(Copies | Where-Object { $_.MainWindowTitle -eq 'Resonance Desktop' }) }

Run $setup "/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /LOG=`"$log`""
Run $app '--smoke-test'
Run $app '--smoke-gui'
WaitFor 'in the Start menu' { Test-Path "$env:APPDATA\Microsoft\Windows\Start Menu\Programs\Resonance Desktop.lnk" }
WaitFor 'a silent install opens nothing' { (Copies).Count -eq 0 }

# A background program that can't reach its server, but runs.
New-Item -ItemType Directory -Force "$data\insights", "$data\Desktop" | Out-Null
'{"source": "anthropic", "apiKey": "none", "model": "none", "name": "CI", "server": "http://127.0.0.1:9", "db": "none", "team": "1"}' |
    Set-Content -Encoding ascii "$data\insights\config.json"
Start-Process $app '--background'
WaitFor 'the background program runs' { Test-Path "$data\insights\status.json" }
$before = (Copies)[0].Id
Set-Content "$folder\_internal\left-behind.txt" 'old'
# What 1.x leaves: a single file and a shortcut to it.
'1.6.1' | Set-Content -Encoding ascii "$data\Desktop\VERSION"
'old' | Set-Content "$data\Desktop\Resonance-Setup-Windows-x64.exe"
Start-Process $app
WaitFor 'the window opens' { (Windows_).Count -eq 1 }
WaitFor 'the 1.x copy is removed' { -not (Test-Path "$data\Desktop") }
$window = (Windows_)[0].Id

Run $setup "/SILENT /SUPPRESSMSGBOXES /NORESTART /OPENAPP /LOG=`"$log`""
WaitFor 'an update opens the app again' { (Windows_).Count -eq 1 -and (Windows_)[0].Id -ne $window }
WaitFor 'and starts the background program again' { (Copies).Count -eq 2 -and (Copies).Id -notcontains $before }
WaitFor 'old files are gone' { -not (Test-Path "$folder\_internal\left-behind.txt") }

$null = (Windows_)[0].CloseMainWindow()
WaitFor 'the window closes and its process ends' { (Copies).Count -eq 1 }
# Closed the moment it appears, while it's still starting.
for ($round = 1; $round -le 8; $round++) {
    $process = Start-Process $app -PassThru
    while (-not $process.HasExited -and -not $process.CloseMainWindow()) { Start-Sleep -Milliseconds 5; $process.Refresh() }
    WaitFor "closing it while it starts, $round of 8" { $process.HasExited } 15
}
Run (Join-Path $folder 'unins000.exe') '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART'
WaitFor 'everything stops' { (Copies).Count -eq 0 }
WaitFor 'the app is gone' { -not (Test-Path $app) }
WaitFor 'the account is disconnected' { -not (Test-Path "$data\insights\config.json") }
