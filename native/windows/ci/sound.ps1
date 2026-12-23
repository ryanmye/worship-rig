# Real WASAPI on GitHub's machine (windows.yml, job `sound`): puts a virtual sound card in, then runs win.io-card, the
# probe and the app's own sound test against it. Never on a person's PC, and nothing from this machine is published: it
# trusts a driver's publisher and installs a kernel driver.
# The driver: Scream 4.0 (https://github.com/duncanthrax/scream, Microsoft Public License), signed by its author.
$ErrorActionPreference = 'Continue'
$PSNativeCommandUseErrorActionPreference = $false
[Console]::OutputEncoding = [Text.Encoding]::UTF8
if (-not $env:GITHUB_ACTIONS) { Write-Host 'Only on GitHub''s machines.'; exit 1 }
$out = Join-Path (Resolve-Path "$PSScriptRoot/..").Path 'out'
$logs = Join-Path $out 'sound'
$work = Join-Path $out 'card'
New-Item -ItemType Directory -Force $logs, $work | Out-Null
$summary = [Collections.Generic.List[string]]::new()
function Say([string]$line) { $summary.Add($line); Write-Host $line }
function Finish([int]$code) {
  $summary | Set-Content -Encoding utf8 (Join-Path $logs 'summary.txt')
  if ($env:GITHUB_STEP_SUMMARY) { @('```') + $summary + @('```') | Add-Content -Encoding utf8 $env:GITHUB_STEP_SUMMARY }
  exit $code
}

# ---- the card
$sha = 'FA33E25F9A46C61E4E0CD83362C51C3D2A45C6FE4091AAD7507E240E40F1A520'
$zip = Join-Path $work 'scream.zip'
Invoke-WebRequest 'https://github.com/duncanthrax/scream/releases/download/4.0/Scream4.0.zip' -OutFile $zip
$got = (Get-FileHash -Algorithm SHA256 $zip).Hash
if ($got -ne $sha) { Say "The driver's checksum is $got, not $sha"; Finish 1 }
Expand-Archive $zip (Join-Path $work 'scream') -Force
$drv = Join-Path $work 'scream/Install/driver/x64'
$devcon = Join-Path $work 'scream/Install/helpers/devcon-x64.exe'
$store = [Security.Cryptography.X509Certificates.X509Store]::new('TrustedPublisher', 'LocalMachine')
$store.Open('ReadWrite')
$store.Add((Get-AuthenticodeSignature (Join-Path $drv 'scream.cat')).SignerCertificate)
$store.Close()
# it sends what it plays over the network: keep that inside this machine
$opt = 'HKLM:\SYSTEM\CurrentControlSet\Services\Scream\Options'
New-Item -Force $opt | Out-Null
New-ItemProperty -Force $opt -Name UnicastIPv4 -Value '127.0.0.1' | Out-Null
$audio = 'AudioEndpointBuilder', 'Audiosrv'
foreach ($s in $audio) { Set-Service $s -StartupType Automatic; Start-Service $s }
pnputil /add-driver (Join-Path $drv 'Scream.inf') 2>&1 | Tee-Object (Join-Path $logs 'pnputil.txt')  # devcon only makes the devices then
foreach ($n in 1, 2) {  # two, to move between
  $p = Start-Process $devcon -ArgumentList 'install', 'Scream.inf', '*Scream' -WorkingDirectory $drv -PassThru -NoNewWindow `
    -RedirectStandardOutput (Join-Path $logs "devcon-$n.txt")
  $null = $p.Handle
  if ($p.WaitForExit(30000)) { Say "devcon $n ended with $($p.ExitCode)" } else { $p.Kill(); Say "devcon $n didn't end in 30 s" }
}
function Endpoints {  # what Windows' sound system knows as active outputs
  @(Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Render' -ErrorAction SilentlyContinue |
    Where-Object { ($_.GetValue('DeviceState') -band 0xF) -eq 1 })
}
$cards = @(Get-PnpDevice -Class MEDIA -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains '*Scream' })
$cards | ForEach-Object { Say "$($_.InstanceId): $($_.Status) $($_.Problem)" }
for ($i = 0; $i -lt 60 -and (Endpoints).Count -lt $cards.Count; ++$i) {
  # the services that were there before the card don't always notice it
  if ($i % 20 -eq 0) {
    foreach ($s in $audio) { Restart-Service $s -Force -ErrorAction Continue }
    Say "Windows' audio services started again after $i s"
  }
  Start-Sleep 1
}
Say "Active sound outputs in the registry: $((Endpoints).Count)"
Get-PnpDevice -Class AudioEndpoint -ErrorAction SilentlyContinue | ForEach-Object { Say "  $($_.FriendlyName): $($_.Status)" }
if (-not (Endpoints)) {
  Say 'The driver is in, but Windows makes no sound output of it. What there is:'
  Get-Service $audio | ForEach-Object { Say "  $($_.Name): $($_.Status)" }
  Get-PnpDevice -PresentOnly -ErrorAction SilentlyContinue | Where-Object { $_.Class -in 'MEDIA', 'AudioEndpoint', 'SoftwareDevice', 'SoftwareComponent' } |
    ForEach-Object { Say "  $($_.Class) $($_.InstanceId): $($_.Status) $($_.Problem)" }
  Get-WinEvent -FilterHashtable @{ LogName = 'System'; Level = 1, 2, 3; StartTime = (Get-Date).AddMinutes(-10) } -MaxEvents 12 -ErrorAction SilentlyContinue |
    ForEach-Object { Say "  $($_.ProviderName) $($_.Id) $($_.Message -replace '\s+', ' ')" }
  foreach ($log in 'Microsoft-Windows-CodeIntegrity/Operational', 'Microsoft-Windows-Audio/Operational') {
    Get-WinEvent -LogName $log -MaxEvents 8 -ErrorAction SilentlyContinue | ForEach-Object { Say "  $($_.Id) $($_.Message -replace '\s+', ' ')" }
  }
  Copy-Item "$env:windir\INF\setupapi.dev.log" $logs -ErrorAction SilentlyContinue
  Finish 1
}
$env:RIG_CARD = $cards.InstanceId -join ';'

# ---- what we play through it
$bad = $false
$tests = Join-Path $out 'tests'
function Run([string]$what, [string]$exe, [string[]]$with, [int]$seconds, [string]$log) {  # never longer than it may take
  $p = Start-Process (Join-Path $tests $exe) -ArgumentList $with -PassThru -NoNewWindow -RedirectStandardOutput (Join-Path $logs $log) `
    -RedirectStandardError (Join-Path $logs "$log.err")
  $null = $p.Handle
  if (-not $p.WaitForExit($seconds * 1000)) { $p.Kill($true); $script:bad = $true; Say "$what didn't end in $seconds s ($log says how far it got)" }
  elseif ($p.ExitCode) { $script:bad = $true; Say "$what FAILED ($($p.ExitCode))" }
  else { Say "$what ok" }
  Get-Content -Encoding utf8 (Join-Path $logs $log) | Where-Object { $_ -notmatch '"ev":' } | ForEach-Object { Write-Host $_ }
}
Run 'rig-win-probe' 'rig-win-probe.exe' '3' 120 'probe.txt'
foreach ($t in 'each buffer size*', 'the rate is changed*', 'the default output moves*', 'the device is switched off*', 'a minute without*') {
  Run "io-card: $t" 'win_io_tests.exe' '-ts=io-card', "`"-tc=$t`"" 150 "io-card $($t.TrimEnd('*')).txt"
}
$app = Join-Path $out 'app/Worship-Rig-Windows-x64-alpha.zip'
if (Test-Path $app) {
  Expand-Archive $app (Join-Path $work 'app') -Force
  $exe = (Get-ChildItem -Recurse (Join-Path $work 'app') -Filter 'Worship Rig.exe' | Select-Object -First 1).FullName
  $dir = Join-Path $logs 'app'
  $p = Start-Process $exe -ArgumentList '--self-test', '--only', 'sound', '--out', "`"$dir`"" -PassThru
  $null = $p.Handle
  if (-not $p.WaitForExit(300000)) { $p.Kill($true); $bad = $true; Say 'The app''s sound test didn''t end in 5 minutes.' }
  elseif ($p.ExitCode) { $bad = $true; Say "The app's sound test FAILED ($($p.ExitCode))" }
  else { Say 'The app''s sound test ok' }
  Get-Content -Encoding utf8 (Join-Path $dir 'self-test.txt') -ErrorAction SilentlyContinue | ForEach-Object { Say "  $($_.Substring(0, [Math]::Min(500, $_.Length)))" }
} else { Say 'No packaged app from this run: its sound test is left out.' }
Finish ([int]$bad)
