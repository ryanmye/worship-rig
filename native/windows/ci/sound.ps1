# Real WASAPI on GitHub's machine (windows.yml, job `sound`), which has no sound card: puts a virtual one in and plays
# through it. The driver: Scream 4.0 (https://github.com/duncanthrax/scream, Microsoft Public License), signed by its
# author. One step after the other, each with its own logs, because a sound driver can take the machine down with it
# (run 51446817935 ended so). Never on a person's PC, and nothing from this machine is published: it trusts a driver's
# publisher and installs a kernel driver. Every outside program has a time limit.
param([Parameter(Mandatory)][ValidateSet('card', 'outputs', 'first', 'minute', 'app', 'rate', 'off-on')][string]$Step)
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
if (-not $env:GITHUB_ACTIONS) { Write-Host 'Only on GitHub''s machines.'; exit 1 }
$out = Join-Path (Resolve-Path "$PSScriptRoot/..").Path 'out'
$logs = Join-Path $out "sound/$Step"
$work = Join-Path $out 'card'
$tests = Join-Path $out 'tests'
New-Item -ItemType Directory -Force $logs, $work | Out-Null
$end = (Get-Date).AddMinutes(9)  # of this step
$script:bad = $false
function Say([string]$line) {  # at once in the file: a run that is cut off still tells
  Add-Content -Encoding utf8 (Join-Path $logs 'summary.txt') "$((Get-Date).ToString('HH:mm:ss')) $line"
  Write-Host $line
}
function Finish { Say $(if ($script:bad) { "$Step`: FAILED" } else { "$Step`: ok" }); exit [int]$script:bad }
function Shot([string]$name) {  # what the screen shows: a question nobody sees
  try {
    Add-Type -AssemblyName System.Windows.Forms, System.Drawing
    $b = [Windows.Forms.SystemInformation]::VirtualScreen
    $img = [Drawing.Bitmap]::new($b.Width, $b.Height)
    [Drawing.Graphics]::FromImage($img).CopyFromScreen($b.Left, $b.Top, 0, 0, $img.Size)
    $img.Save((Join-Path $logs "$name.png"))
  } catch { Say "No picture of the screen: $($_.Exception.Message)" }
}
# Runs a program for at most $seconds; its exit code, or $null when it had to be ended.
function Exec([string]$exe, [string[]]$with, [int]$seconds, [string]$log, [string]$in = $work) {
  $ms = [int](1000 * [Math]::Max(1, [Math]::Min($seconds, ($end - (Get-Date)).TotalSeconds)))
  $p = Start-Process $exe -ArgumentList $with -PassThru -NoNewWindow -WorkingDirectory $in `
    -RedirectStandardOutput (Join-Path $logs "$log.txt") -RedirectStandardError (Join-Path $logs "$log.err.txt")
  if (-not $p) { return -1 }
  $null = $p.Handle
  if ($p.WaitForExit($ms)) { return $p.ExitCode }
  Shot "$log-stuck"
  try { $p.Kill($true) } catch { }
  return $null
}
function Test([string]$what, [string]$exe, [string[]]$with, [int]$seconds, [string]$log) {
  $code = Exec (Join-Path $tests $exe) $with $seconds $log
  if ($null -eq $code) { $script:bad = $true; Say "$what`: ended after $seconds s, not finished" }
  elseif ($code) { $script:bad = $true; Say "$what`: FAILED ($code)" }
  else { Say "$what`: ok" }
  Get-Content -Encoding utf8 (Join-Path $logs "$log.txt") -ErrorAction SilentlyContinue |
    Where-Object { $_ -notmatch '"ev":' -and $_.Trim() } | ForEach-Object { Write-Host "    $($_.Substring(0, [Math]::Min(700, $_.Length)))" }
}

# ---- what we play through it
function Card([string]$what, [string]$case) { Test "io-card, $what" 'win_io_tests.exe' @('-ts=io-card', "`"-tc=$case`"") 110 "io-card-$what" }
function App {
  $zip = Join-Path $out 'app/Worship-Rig-Windows-x64-alpha.zip'
  if (-not (Test-Path $zip)) { Say 'No packaged app from that run: its sound test is left out.'; return }
  $to = Join-Path $work 'app'
  Expand-Archive $zip $to -Force
  $exe = (Get-ChildItem -Recurse $to -Filter 'Worship Rig.exe' | Select-Object -First 1).FullName
  function Phase([string]$only, [string]$what, [int]$seconds) {
    $dir = Join-Path $logs $only
    $code = Exec $exe @('--self-test', '--only', $only, '--out', "`"$dir`"") $seconds "$only-output"
    if ($null -eq $code) { $script:bad = $true; Say "${what}: ended, not finished" }
    elseif ($code) { $script:bad = $true; Say "${what}: FAILED ($code)" }
    else { Say "${what}: ok" }
    Get-Content -Encoding utf8 (Join-Path $dir 'self-test.txt') -ErrorAction SilentlyContinue |
      ForEach-Object { Say "  $($_.Substring(0, [Math]::Min(600, $_.Length)))" }
  }
  Phase 'sound' 'The app''s sound test' 80
  # the real Ambient through the card, on one of the two systems: it is 150 MB. Its sounds are .m4a (app.ps1 says why)
  if ([Environment]::OSVersion.Version.Build -lt 26100) { return }
  if (-not (Test-Path "$env:SystemRoot\System32\mfreadwrite.dll")) { Say "Media Foundation: $((Install-WindowsFeature Server-Media-Foundation).Success)" }
  Phase 'ambient-card' 'Ambient through the card' 150
}
switch ($Step) {
  'first' { Test 'The probe' 'rig-win-probe.exe' '3' 60 'probe'; Card 'sizes' 'each buffer size*'; Finish }
  'minute' { Card 'minute' 'a minute without*'; Finish }
  'app' { App; Finish }
  'rate' { Card 'rate' 'the rate is changed*'; Finish }
  'off-on' { Card 'off-on' 'the output is switched off*'; Finish }
}

# ---- the card
$audio = 'AudioEndpointBuilder', 'Audiosrv'
function Endpoints {  # what Windows' sound system knows as active outputs
  @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Render' -ErrorAction SilentlyContinue |
    Where-Object { ($_.GetValue('DeviceState') -band 0xF) -eq 1 }).Count
}
function Cards { @(Get-PnpDevice -Class MEDIA -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains '*Scream' }) }
if ($Step -eq 'card') {
  $sha = 'FA33E25F9A46C61E4E0CD83362C51C3D2A45C6FE4091AAD7507E240E40F1A520'
  $zip = Join-Path $work 'scream.zip'
  Invoke-WebRequest 'https://github.com/duncanthrax/scream/releases/download/4.0/Scream4.0.zip' -OutFile $zip -TimeoutSec 60
  $got = (Get-FileHash -Algorithm SHA256 $zip).Hash
  if ($got -ne $sha) { Say "The driver's checksum is $got, not $sha"; exit 1 }
  Expand-Archive $zip (Join-Path $work 'scream') -Force
  $drv = Join-Path $work 'scream/Install/driver/x64'
  $devcon = Join-Path $work 'scream/Install/helpers/devcon-x64.exe'
  function Trust($cert, [string[]]$stores) {
    foreach ($n in $stores) {
      $store = [Security.Cryptography.X509Certificates.X509Store]::new($n, 'LocalMachine')
      $store.Open('ReadWrite')
      $store.Add($cert)
      $store.Close()
    }
  }
  # The author's certificate has run out, so Windows asks on a screen nobody sees whether to install the driver, and until
  # somebody answers there is a device without a driver (run 51453174346). So its list of files is signed with a key made
  # here and now, trusted on this machine only. These machines run in Windows' test mode, which loads the driver.
  $key = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Rig CI sound card' -CertStoreLocation Cert:\LocalMachine\My
  Trust ([Security.Cryptography.X509Certificates.X509Certificate2]::new($key.RawData)) @('Root', 'TrustedPublisher')
  $cat = Join-Path $drv 'scream.cat'
  $sig = Set-AuthenticodeSignature -FilePath $cat -Certificate $key -HashAlgorithm SHA256
  Say "The driver's list of files, signed here: $($sig.Status) $($sig.StatusMessage)"
  # It sends what it plays over the network. Told to write into a shared memory device, which isn't there, it drops
  # everything instead (Scream's ivshmemsavedata.cpp); the address is for the case that it doesn't.
  $opt = 'HKLM:\SYSTEM\CurrentControlSet\Services\Scream\Options'
  New-Item -Force $opt | Out-Null
  New-ItemProperty -Force $opt -Name UseIVSHMEM -Value 1 -PropertyType DWord | Out-Null
  New-ItemProperty -Force $opt -Name UnicastIPv4 -Value '127.0.0.1' | Out-Null
  # one card only: two of them share one piece of the driver's memory (its static work item)
  $code = Exec $devcon @('install', 'Scream.inf', '*Scream') 90 'devcon' $drv
  Say "devcon: $(if ($null -eq $code) { 'ended by the clock (devcon-stuck.png)' } else { "ended with $code" })"
  foreach ($c in Cards) {
    $inf = (Get-PnpDeviceProperty -InstanceId $c.InstanceId -KeyName DEVPKEY_Device_DriverInfPath -ErrorAction SilentlyContinue).Data
    Say "$($c.InstanceId): $($c.Status) $($c.Problem), driver $(if ($inf) { $inf } else { 'NONE: the device is only a name' })"
    if (-not $inf) { $script:bad = $true }
  }
  if (-not (Cards)) { $script:bad = $true }
  Get-CimInstance Win32_SystemDriver -Filter "Name='Scream'" | ForEach-Object { Say "The driver is $($_.State)" }
  Copy-Item "$env:windir\INF\setupapi.dev.log" $logs -ErrorAction SilentlyContinue
  Finish
}
if ($Step -eq 'outputs') {
  # the services start only now, so that they find the cards; ones that ran before are asked to stop, never ended by force
  foreach ($s in 'Audiosrv', 'AudioEndpointBuilder') {
    Say "$s was $((Get-Service $s).Status)"
    if ((Get-Service $s).Status -ne 'Stopped') { $null = Exec 'sc.exe' @('stop', $s) 15 "sc-stop-$s"; Start-Sleep 3 }
  }
  foreach ($s in $audio) { $null = Exec 'sc.exe' @('config', $s, 'start=', 'auto') 15 "sc-auto-$s"; $null = Exec 'sc.exe' @('start', $s) 15 "sc-start-$s" }
  for ($i = 0; $i -lt 90 -and (Endpoints) -lt 1; ++$i) { Start-Sleep 1 }
  Start-Sleep 5
  Get-Service $audio | ForEach-Object { Say "$($_.Name) is $($_.Status)" }
  Say "Active sound outputs after $i s: $(Endpoints)"
  Get-PnpDevice -Class AudioEndpoint -ErrorAction SilentlyContinue | ForEach-Object { Say "  $($_.FriendlyName): $($_.Status)" }
  if ((Endpoints) -gt 0) {
    Add-Content $env:GITHUB_ENV "RIG_CARD=$((Cards | Where-Object Status -eq 'OK').InstanceId -join ';')"
    Finish
  }
  # why, as far as Windows says
  Shot 'no-output'
  Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.Class -in 'MEDIA', 'AudioEndpoint', 'SoftwareDevice', 'SoftwareComponent' } |
    ForEach-Object { Say "  $($_.Class) $($_.InstanceId): $($_.Status) $($_.Problem)" }
  Get-WinEvent -FilterHashtable @{ LogName = 'System'; Level = 1, 2, 3; StartTime = (Get-Date).AddMinutes(-10) } -MaxEvents 12 -ErrorAction SilentlyContinue |
    ForEach-Object { Say "  $($_.ProviderName) $($_.Id) $($_.Message -replace '\s+', ' ')" }
  foreach ($log in 'Microsoft-Windows-CodeIntegrity/Operational', 'Microsoft-Windows-Audio/Operational') {
    Get-WinEvent -LogName $log -MaxEvents 8 -ErrorAction SilentlyContinue | ForEach-Object { Say "  $($_.Id) $($_.Message -replace '\s+', ' ')" }
  }
  Copy-Item "$env:windir\INF\setupapi.dev.log" $logs -ErrorAction SilentlyContinue
  $script:bad = $true
  Finish
}
