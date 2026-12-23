# Real WASAPI on GitHub's machine (windows.yml, job `sound`): puts a virtual sound card in, then runs win.io-card, the
# probe and the app's own sound test against it. If Windows makes no output of the card, it tries the sound output of a
# remote session to this same machine instead. Never on a person's PC, and nothing from this machine is published: it
# trusts a driver's publisher and installs a kernel driver.
# The driver: Scream 4.0 (https://github.com/duncanthrax/scream, Microsoft Public License), signed by its author.
# Every outside program has a time limit; the whole ends within 15 minutes, with what it knows in out/sound.
param([switch]$Inside)  # Inside: the second half, in the remote session
$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
if (-not $env:GITHUB_ACTIONS -and -not $Inside) { Write-Host 'Only on GitHub''s machines.'; exit 1 }
$out = Join-Path (Resolve-Path "$PSScriptRoot/..").Path 'out'
$logs = Join-Path $out $(if ($Inside) { 'sound/remote' } else { 'sound' })
$work = Join-Path $out 'card'
$tests = Join-Path $out 'tests'
New-Item -ItemType Directory -Force $logs, $work | Out-Null
$end = (Get-Date).AddMinutes($(if ($Inside) { 6 } else { 14 }))
$script:bad = $false
function Say([string]$line) {  # at once in the file: a run that is cut off still tells
  Add-Content -Encoding utf8 (Join-Path $logs 'summary.txt') "$((Get-Date).ToString('HH:mm:ss')) $line"
  Write-Host $line
}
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
function Play([string[]]$cards) {
  $env:RIG_CARD = $cards -join ';'
  Test 'The probe' 'rig-win-probe.exe' '3' 60 'probe'
  $parts = [ordered]@{ sizes = 'each buffer size*'; minute = 'a minute without*' }
  if ($cards[0] -ne 'remote') {
    $parts['rate'] = 'the rate is changed*'
    $parts['default'] = 'the default output moves*'
    $parts['off-on'] = 'the device is switched off*'
  }
  foreach ($k in $parts.Keys) { Test "io-card, $k" 'win_io_tests.exe' @('-ts=io-card', "`"-tc=$($parts[$k])`"") 110 "io-card-$k" }
  $zip = Join-Path $out 'app/Worship-Rig-Windows-x64-alpha.zip'
  if (-not (Test-Path $zip)) { Say 'No packaged app from that run: its sound test is left out.'; return }
  $to = Join-Path $work "app$(if ($Inside) { '-remote' })"
  Expand-Archive $zip $to -Force
  $exe = (Get-ChildItem -Recurse $to -Filter 'Worship Rig.exe' | Select-Object -First 1).FullName
  $dir = Join-Path $logs 'app'
  $code = Exec $exe @('--self-test', '--only', 'sound', '--out', "`"$dir`"") 170 'app-output'
  if ($null -eq $code) { $script:bad = $true; Say 'The app''s sound test: ended, not finished' }
  elseif ($code) { $script:bad = $true; Say "The app's sound test: FAILED ($code)" }
  else { Say 'The app''s sound test: ok' }
  Get-Content -Encoding utf8 (Join-Path $dir 'self-test.txt') -ErrorAction SilentlyContinue |
    ForEach-Object { Say "  $($_.Substring(0, [Math]::Min(600, $_.Length)))" }
}
if ($Inside) {
  Say "In the remote session, as $env:USERNAME ($env:SESSIONNAME)"
  Start-Sleep 5
  Play @('remote')
  Set-Content (Join-Path $logs 'done.txt') ([int]$script:bad)
  exit [int]$script:bad
}

# ---- the card
$audio = 'AudioEndpointBuilder', 'Audiosrv'
function Endpoints {  # what Windows' sound system knows as active outputs
  @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Render' -ErrorAction SilentlyContinue |
    Where-Object { ($_.GetValue('DeviceState') -band 0xF) -eq 1 }).Count
}
function Cards { @(Get-PnpDevice -Class MEDIA -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains '*Scream' }) }
function Kick {  # both services end and start again, however stuck
  foreach ($s in 'Audiosrv', 'AudioEndpointBuilder') {
    $id = (Get-CimInstance Win32_Service -Filter "Name='$s'" -OperationTimeoutSec 15).ProcessId
    if (-not $id) { continue }
    $with = @(Get-CimInstance Win32_Service -Filter "ProcessId=$id" -OperationTimeoutSec 15 | Where-Object Name -notin $audio)
    if ($with) { $null = Exec 'sc.exe' @('stop', $s) 15 "sc-stop-$s" } else { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
  }
  Start-Sleep 2
  foreach ($s in $audio) { $null = Exec 'sc.exe' @('start', $s) 15 "sc-start-$s" }
  Say "Audio services started again: $((Get-Service $audio | ForEach-Object { "$($_.Name) $($_.Status)" }) -join ', ')"
}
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
Trust (Get-AuthenticodeSignature (Join-Path $drv 'scream.cat')).SignerCertificate @('TrustedPublisher')
# The author's certificate has run out, so Windows asks on a screen nobody sees whether to trust it. A copy whose list of
# files is signed by a key made here and now needs no question; the driver itself keeps its author's signature.
$own = Join-Path $work 'own'
Copy-Item -Recurse -Force $drv $own
$key = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Rig CI sound card' -CertStoreLocation Cert:\LocalMachine\My
Trust ([Security.Cryptography.X509Certificates.X509Certificate2]::new($key.RawData)) @('Root', 'TrustedPublisher')
$sig = Set-AuthenticodeSignature -FilePath (Join-Path $own 'scream.cat') -Certificate $key -HashAlgorithm SHA256
Say "List of files signed here: $($sig.Status) $($sig.StatusMessage)"
# it sends what it plays over the network: keep that inside this machine
$opt = 'HKLM:\SYSTEM\CurrentControlSet\Services\Scream\Options'
New-Item -Force $opt | Out-Null
New-ItemProperty -Force $opt -Name UnicastIPv4 -Value '127.0.0.1' | Out-Null
foreach ($s in $audio) { Set-Service $s -StartupType Automatic; $null = Exec 'sc.exe' @('start', $s) 15 "sc-first-$s" }
$n = 0
foreach ($from in $own, $own, $drv, $drv) {  # two cards, to move between; the author's own list if ours isn't taken
  if (@(Cards | Where-Object Status -eq 'OK').Count -ge 2) { break }
  $code = Exec $devcon @('install', 'Scream.inf', '*Scream') $(if ($from -eq $own) { 40 } else { 75 }) "devcon-$((++$n))" $from
  Say "devcon $n ($(Split-Path -Leaf $from)): $(if ($null -eq $code) { 'ended by the clock' } else { "ended with $code" })"
}
Cards | ForEach-Object { Say "$($_.InstanceId): $($_.Status) $($_.Problem)" }
$ok = @(Cards | Where-Object Status -eq 'OK')
for ($i = 0; $ok -and $i -lt 50 -and (Endpoints) -lt $ok.Count; ++$i) {
  if ($i -in 8, 30) { Kick }
  Start-Sleep 1
}
Say "Active sound outputs: $(Endpoints)"
Get-PnpDevice -Class AudioEndpoint -ErrorAction SilentlyContinue | ForEach-Object { Say "  $($_.FriendlyName): $($_.Status)" }
if ((Endpoints) -gt 0) {
  Play @($ok.InstanceId)
  Say $(if ($script:bad) { 'Something FAILED.' } else { 'All ok.' })
  exit [int]$script:bad
}

# ---- no output: why, as far as Windows says
Shot 'no-output'
Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.Class -in 'MEDIA', 'AudioEndpoint', 'SoftwareDevice', 'SoftwareComponent' } |
  ForEach-Object { Say "  $($_.Class) $($_.InstanceId): $($_.Status) $($_.Problem)" }
Get-WinEvent -FilterHashtable @{ LogName = 'System'; Level = 1, 2, 3; StartTime = (Get-Date).AddMinutes(-10) } -MaxEvents 12 -ErrorAction SilentlyContinue |
  ForEach-Object { Say "  $($_.ProviderName) $($_.Id) $($_.Message -replace '\s+', ' ')" }
foreach ($log in 'Microsoft-Windows-CodeIntegrity/Operational', 'Microsoft-Windows-Audio/Operational') {
  Get-WinEvent -LogName $log -MaxEvents 8 -ErrorAction SilentlyContinue | ForEach-Object { Say "  $($_.Id) $($_.Message -replace '\s+', ' ')" }
}
Copy-Item "$env:windir\INF\setupapi.dev.log" $logs -ErrorAction SilentlyContinue

# ---- instead: Windows' own output in a remote session to this machine
Say 'Trying the sound output of a remote session.'
$user = 'rigsound'
$word = "Rig-$([guid]::NewGuid().ToString('N').Substring(0, 16))-A1"
New-LocalUser $user -Password (ConvertTo-SecureString $word -AsPlainText -Force) -PasswordNeverExpires | Out-Null
foreach ($g in 'Administrators', 'Remote Desktop Users') { Add-LocalGroupMember $g $user -ErrorAction SilentlyContinue }
$ts = 'HKLM:\SYSTEM\CurrentControlSet\Control\Terminal Server'
Set-ItemProperty $ts fDenyTSConnections 0
Set-ItemProperty "$ts\WinStations\RDP-Tcp" UserAuthentication 0
Set-ItemProperty "$ts\WinStations\RDP-Tcp" fDisableCam 0
$pol = 'HKLM:\SOFTWARE\Policies\Microsoft\Windows NT\Terminal Services'
New-Item -Force $pol | Out-Null
New-ItemProperty -Force $pol fDisableCam -Value 0 -PropertyType DWord | Out-Null  # a server gives a session no sound otherwise
$cli = 'HKCU:\Software\Microsoft\Terminal Server Client'
New-Item -Force $cli | Out-Null
New-ItemProperty -Force $cli AuthenticationLevelOverride -Value 0 -PropertyType DWord | Out-Null
$null = Exec 'sc.exe' @('start', 'TermService') 15 'sc-start-TermService'
$pwsh = (Get-Command pwsh).Source
$act = New-ScheduledTaskAction -Execute $pwsh -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$PSCommandPath`" -Inside"
$who = New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\$user" -LogonType Interactive -RunLevel Highest
Register-ScheduledTask -TaskName 'rig-sound' -Action $act -Principal $who -Trigger (New-ScheduledTaskTrigger -AtLogOn -User "$env:COMPUTERNAME\$user") | Out-Null
$null = Exec 'cmdkey.exe' @('/generic:TERMSRV/127.0.0.2', "/user:$env:COMPUTERNAME\$user", "/pass:$word") 15 'cmdkey'
$rdp = Start-Process mstsc.exe -ArgumentList '/v:127.0.0.2', '/w:1024', '/h:768' -PassThru
$done = Join-Path $logs 'remote/done.txt'
for ($i = 0; $i -lt 360 -and (Get-Date) -lt $end -and -not (Test-Path $done); ++$i) {
  if ($i -in 15, 40, 90) { Shot "remote-$i"; $null = Exec 'query.exe' @('session') 10 "sessions-$i" }
  if ($i -eq 90 -and -not (Test-Path (Join-Path $logs 'remote/summary.txt'))) { Say 'The remote session didn''t begin in 90 s.'; break }
  Start-Sleep 1
}
try { $rdp.Kill() } catch { }
Get-Content -Encoding utf8 (Join-Path $logs 'remote/summary.txt') -ErrorAction SilentlyContinue | ForEach-Object { Say "  $_" }
$good = (Test-Path $done) -and (Get-Content $done) -eq '0'
Say $(if ($good) { 'No sound card, but real WASAPI in the remote session: ok.' } else { 'Real WASAPI has not run to the end.' })
exit [int](-not $good)
