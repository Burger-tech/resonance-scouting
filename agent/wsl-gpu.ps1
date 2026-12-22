# Windows performance counters for AMD in WSL. A compute queue need not appear as 3D.
$ErrorActionPreference = 'SilentlyContinue'
# One reading at a time. On a busy PC the counters can take longer than the runner waits, and a copy
# started every 15 seconds would pile up and use the memory that's already short.
$lock = New-Object Threading.Mutex($false, 'Local\ResonanceGpuReadings')
try { $mine = $lock.WaitOne(0) } catch { $mine = $true }  # the last one was killed while holding it
if (!$mine) {
  Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object {
    $_.ProcessId -ne $PID -and $_.CommandLine -like '*wsl-gpu.ps1*' -and $_.CreationDate -lt (Get-Date).AddMinutes(-1)
  } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  exit 1
}
$samples = (Get-Counter '\GPU Engine(*)\Utilization Percentage', '\GPU Adapter Memory(*)\Dedicated Usage').CounterSamples
$engines = @{}; $mem = @{}
foreach ($c in $samples) {
  if ($c.InstanceName -match 'luid_(0x[0-9a-f]+_0x[0-9a-f]+)') { $adapter = $Matches[1] } else { continue }
  if ($c.InstanceName -match 'phys_(\d+)_eng_(\d+)_engtype_') {
    # Sum processes sharing an engine, not percentages across different engines.
    if (!$engines.ContainsKey($adapter)) { $engines[$adapter] = @{} }
    $engines[$adapter]["$($Matches[1]):$($Matches[2])"] += $c.CookedValue
  } elseif ($c.Path -like '*dedicated usage') {
    $mem[$adapter] += $c.CookedValue
  }
}
$adapter = ($mem.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 1).Key
if (!$adapter) { exit 1 }
$load = ''
if ($engines.ContainsKey($adapter)) {
  $peak = ($engines[$adapter].Values | Measure-Object -Maximum).Maximum
  $load = [math]::Min(100, [math]::Round($peak))
}
$total = (Get-ItemProperty 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*' |
  ForEach-Object { $_.'HardwareInformation.qwMemorySize' } | Measure-Object -Maximum).Maximum
'{0},{1},{2}' -f $load, [math]::Round($mem[$adapter] / 1MB), [math]::Round([double]$total / 1MB)
