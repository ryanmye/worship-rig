# Puts a virtual sound card into GitHub's machine, for the tests of real WASAPI (win.io-card). Only there, never on a
# person's PC and never shipped: it trusts the driver's publisher and installs a kernel driver.
# Scream 4.0 (https://github.com/duncanthrax/scream, Microsoft Public License), signed by its author.
# Sets RIG_CARD to the device instances (a;b) when it runs. A machine that refuses it is reported, not an error.
param([Parameter(Mandatory)][string]$Dir)
$ErrorActionPreference = 'Continue'
if (-not $env:GITHUB_ACTIONS) { Write-Host 'Only on GitHub''s machines.'; return }
$sha = 'FA33E25F9A46C61E4E0CD83362C51C3D2A45C6FE4091AAD7507E240E40F1A520'
New-Item -ItemType Directory -Force $Dir | Out-Null
$zip = Join-Path $Dir 'scream.zip'
Invoke-WebRequest 'https://github.com/duncanthrax/scream/releases/download/4.0/Scream4.0.zip' -OutFile $zip
$got = (Get-FileHash -Algorithm SHA256 $zip).Hash
if ($got -ne $sha) { Write-Host "Sound card: the download's checksum is $got, not $sha"; return }
Expand-Archive $zip (Join-Path $Dir 'scream') -Force
$drv = Join-Path $Dir 'scream/Install/driver/x64'
$devcon = Join-Path $Dir 'scream/Install/helpers/devcon-x64.exe'

try { $sb = Confirm-SecureBootUEFI } catch { $sb = "unknown ($($_.Exception.Message))" }
Write-Host "Secure Boot: $sb"
foreach ($f in 'Scream.sys', 'scream.cat') {
  $s = Get-AuthenticodeSignature (Join-Path $drv $f)
  Write-Host "$f signature: $($s.Status), $($s.SignerCertificate.Subject), until $($s.SignerCertificate.NotAfter)"
}
$store = [Security.Cryptography.X509Certificates.X509Store]::new('TrustedPublisher', 'LocalMachine')
$store.Open('ReadWrite')
$store.Add((Get-AuthenticodeSignature (Join-Path $drv 'scream.cat')).SignerCertificate)
$store.Close()
# it sends what it plays over the network: keep that inside this machine
New-Item -Force 'HKLM:\SYSTEM\CurrentControlSet\Services\Scream\Options' | Out-Null
New-ItemProperty -Force 'HKLM:\SYSTEM\CurrentControlSet\Services\Scream\Options' -Name UnicastIPv4 -Value '127.0.0.1' | Out-Null
foreach ($s in 'AudioEndpointBuilder', 'Audiosrv') { Set-Service $s -StartupType Automatic; Start-Service $s }

Push-Location $drv
$job = Start-Process $devcon -ArgumentList 'install', 'Scream.inf', '*Scream' -PassThru -NoNewWindow
if (-not $job.WaitForExit(120000)) { $job.Kill(); Write-Host 'devcon didn''t end in two minutes' }
$job = Start-Process $devcon -ArgumentList 'install', 'Scream.inf', '*Scream' -PassThru -NoNewWindow  # a second one, to move between
if (-not $job.WaitForExit(120000)) { $job.Kill() }
Pop-Location
Start-Sleep 3
$cards = @(Get-PnpDevice -Class MEDIA -ErrorAction SilentlyContinue | Where-Object { $_.HardwareID -contains '*Scream' })
$cards | ForEach-Object { Write-Host "$($_.InstanceId): $($_.Status) $($_.Problem)" }
Get-PnpDevice -Class AudioEndpoint -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "endpoint $($_.FriendlyName): $($_.Status)" }
$good = @($cards | Where-Object Status -eq 'OK')
if ($good) { $env:RIG_CARD = $good.InstanceId -join ';'; Write-Host "Sound card: $env:RIG_CARD" }
else {
  Write-Host 'Sound card: Windows here doesn''t take the driver. What it says:'
  Get-WinEvent -LogName 'Microsoft-Windows-CodeIntegrity/Operational' -MaxEvents 8 -ErrorAction SilentlyContinue |
    ForEach-Object { Write-Host "  $($_.Id) $($_.Message -replace '\s+', ' ')" }
  Get-Content "$env:windir\INF\setupapi.dev.log" -Tail 40 | ForEach-Object { Write-Host "  $_" }
}
# is there a MIDI port that needs no driver? (Windows MIDI Services' loopback)
Write-Host "MIDI service: $((Get-Service MidiSrv, midisrv -ErrorAction SilentlyContinue | Select-Object -First 1 | ForEach-Object { "$($_.Name) $($_.Status)" }))"
Get-ChildItem "$env:windir\System32" -Filter '*midi*' -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "  $($_.Name) $($_.VersionInfo.FileVersion)" }
