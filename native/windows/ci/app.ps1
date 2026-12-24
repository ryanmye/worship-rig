# Builds Worship Rig.exe with clang-cl, tests it, lets the packaged app test itself, and makes the files to publish
# (windows.yml, job `app`; also by hand on a PC with Visual Studio's C++ tools and LLVM).
# Logs and pictures: native/windows/out/logs. Files: native/windows/out/release.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$repo = (Resolve-Path "$PSScriptRoot/../../..").Path
$win = Join-Path $repo 'native/windows'
$out = Join-Path $win 'out'
$logs = Join-Path $out 'logs'
$release = Join-Path $out 'release'
$build = Join-Path $out 'build'
$stage = Join-Path $out 'stage'
foreach ($d in $logs, $release, $stage) {
  if (Test-Path $d) { Remove-Item -Recurse -Force $d }
  New-Item -ItemType Directory -Force $d | Out-Null
}
$summary = [Collections.Generic.List[string]]::new()
function Say([string]$line) { $summary.Add($line); Write-Host $line }
function Finish([int]$code) {
  $summary | Set-Content -Encoding utf8 (Join-Path $logs 'summary.txt')
  if ($env:GITHUB_STEP_SUMMARY) { @('```') + $summary + @('```') | Add-Content -Encoding utf8 $env:GITHUB_STEP_SUMMARY }
  exit $code
}

trap { Say "The script stopped: $_ ($($_.InvocationInfo.ScriptLineNumber))"; Finish 1 }

$pre = 'alpha.3'
$version = "$((Get-Content (Join-Path $repo 'native/VERSION') -First 1).Trim())-$pre"
Say "Worship Rig for Windows $version, $(git -C $repo rev-parse --short HEAD)"

# ---- tools: Visual Studio's environment, then the newest clang-cl there is (as core.ps1)
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path $vswhere)) { Say 'No Visual Studio on this PC.'; Finish 1 }
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
cmd /c "`"$vs\Common7\Tools\VsDevCmd.bat`" -arch=x64 -host_arch=x64 -no_logo && set" | ForEach-Object {
  if ($_ -match '^([^=]+)=(.*)$') { Set-Item -Path "env:$($Matches[1])" -Value $Matches[2] }
}
$env:PATH += ";$vs\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin;$vs\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja"
$clang = @("$env:ProgramFiles\LLVM\bin", "$vs\VC\Tools\Llvm\x64\bin") | Where-Object { Test-Path "$_\clang-cl.exe" } |
  ForEach-Object {
    $v = (& "$_\clang-cl.exe" --version | Select-String 'clang version (\d+\.\d+\.\d+)').Matches[0].Groups[1].Value
    [pscustomobject]@{ Dir = $_; Version = [version]$v }
  } | Sort-Object Version -Descending | Select-Object -First 1
if (-not $clang) { Say 'No clang-cl (LLVM) on this PC.'; Finish 1 }
$env:PATH = "$($clang.Dir);$env:PATH"
Say "clang-cl $($clang.Version), MSVC $env:VCToolsVersion, SDK $env:WindowsSDKVersion"

# ---- Microsoft's WebView2 SDK, this version and no other
$wvVersion = '1.0.4402.50'
$wvSha = 'CE932A5FC2E49A050839434EEC3D31F8FF0B7CB8E2FFCC79CB541B256F4B1F2B'
$wv = Join-Path $out "webview2-$wvVersion"
if (-not (Test-Path "$wv/build/native/include/WebView2.h")) {
  $pkg = Join-Path $out 'webview2.zip'
  Invoke-WebRequest "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$wvVersion/microsoft.web.webview2.$wvVersion.nupkg" -OutFile $pkg
  $got = (Get-FileHash -Algorithm SHA256 $pkg).Hash
  if ($got -ne $wvSha) { Say "WebView2 SDK: the download's checksum is $got, not $wvSha"; Finish 1 }
  Expand-Archive $pkg $wv
  Remove-Item $pkg
}

# ---- build
cmake -S $win -B $build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_C_COMPILER=clang-cl -DCMAKE_CXX_COMPILER=clang-cl `
  "-DWEBVIEW2_SDK=$($wv.Replace('\', '/'))" "-DRIG_WIN_PRE=$pre" 2>&1 | Tee-Object (Join-Path $logs 'configure.log')
if ($LASTEXITCODE) { Say 'Configure FAILED (configure.log)'; Finish 1 }
cmake --build $build -- -k 0 2>&1 | Tee-Object (Join-Path $logs 'build.log')
if ($LASTEXITCODE) {
  Say 'Build FAILED (build.log):'
  Select-String -Path (Join-Path $logs 'build.log') -Pattern 'error:|error LNK|error :|error RC|undefined symbol' |
    ForEach-Object { $_.Line.Trim() } | Select-Object -Unique -First 200 | ForEach-Object { Say "  $_" }
  Finish 1
}
Say 'Build ok.'
$bad = $false

# ---- the folder people get
$name = 'Worship Rig'
$dir = Join-Path $stage $name
New-Item -ItemType Directory -Force $dir | Out-Null
Copy-Item (Join-Path $build 'Worship Rig.exe') $dir
Copy-Item (Join-Path $build 'Worship Rig.pdb') $logs -ErrorAction SilentlyContinue
# the sound and MIDI check a tester can run and send
Copy-Item (Join-Path $build 'src/io/rig-win-probe.exe') $dir
# app/ and docs/*.md as they are in git, nothing that lies around beside them
git -C $repo -c core.quotepath=off ls-files -- app 'docs/*.md' | ForEach-Object {
  $to = Join-Path $dir $_
  New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null
  Copy-Item -LiteralPath (Join-Path $repo $_) $to
}
$bash = "$env:ProgramFiles\Git\bin\bash.exe"
& $bash (Join-Path $repo 'native/apple/scripts/stage-licenses.sh').Replace('\', '/') (Join-Path $dir 'Licenses').Replace('\', '/')
if ($LASTEXITCODE) { Say 'The licence texts could not be collected.'; Finish 1 }
foreach ($f in 'native/windows/third_party/webview2/LICENSE.txt', 'native/devhost/third_party/miniaudio/LICENSE',
  'native/windows/third_party/monocypher/LICENCE.md', 'native/windows/third_party/miniz/LICENSE') {
  $to = Join-Path $dir "Licenses/$f"
  New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null
  Copy-Item (Join-Path $repo $f) $to
}
node (Join-Path $PSScriptRoot 'phone-words.mjs') (Join-Path $dir 'app/remote')
if ($LASTEXITCODE) { Say 'The phone''s pages keep the Mac''s words.'; Finish 1 }
$text = (Get-Content -Raw -Encoding utf8 (Join-Path $PSScriptRoot 'read-me-first.txt')).Replace('@VERSION@', $version)
[IO.File]::WriteAllText((Join-Path $dir 'Read me first.txt'), ($text -replace "`r?`n", "`r`n"))
# what the program needs from Windows: no file that a clean PC lacks
$dlls = (dumpbin /nologo /dependents (Join-Path $dir 'Worship Rig.exe') | Select-String '^\s+(\S+\.dll)\s*$' | ForEach-Object { $_.Matches[0].Groups[1].Value }) -join ', '
Say "Uses: $dlls"
if ($dlls -match 'VCRUNTIME|MSVCP|ucrtbased|vcomp') { $bad = $true; Say 'It needs the Visual C++ runtime, which a clean PC may lack.' }

# ---- the packaged app tests itself, from a folder with a space and letters like people have
function SelfTest([string]$exe, [string]$where, [string]$title, [string[]]$more = @()) {
  $test = Join-Path $logs $where
  $p = Start-Process -FilePath $exe -ArgumentList (@('--self-test', '--out', "`"$test`"") + $more) -PassThru
  $null = $p.Handle  # else the exit code is lost
  if (-not $p.WaitForExit(20 * 60 * 1000)) { Say "${title}: didn't end in 20 minutes."; $p.Kill($true); $script:bad = $true; return }
  $result = Join-Path $test 'self-test.txt'
  if (Test-Path $result) { Get-Content -Encoding utf8 $result | ForEach-Object { Say "  $($_.Substring(0, [Math]::Min(400, $_.Length)))" } }
  if ($p.ExitCode -ne 0) { $script:bad = $true; Say "$title FAILED ($($p.ExitCode))" } else { Say "$title ok." }
}
$elsewhere = Join-Path $(if ($env:RUNNER_TEMP) { $env:RUNNER_TEMP } else { $env:TEMP }) 'Rig Jörg é'
if (Test-Path $elsewhere) { Remove-Item -Recurse -Force $elsewhere }
Copy-Item -Recurse $dir (Join-Path $elsewhere $name)
$exe = Join-Path $elsewhere "$name/Worship Rig.exe"
SelfTest $exe 'no-card' 'A PC without a sound output' @('--only', 'sound')

# ---- unit tests, with what a PC has and Windows Server lacks
# Windows Server, which GitHub's machines are, has no Media Foundation by itself; a PC has, and .m4a files need it
if (-not (Test-Path "$env:SystemRoot\System32\mfreadwrite.dll") -and (Get-Command Install-WindowsFeature -ErrorAction SilentlyContinue)) {
  $f = Install-WindowsFeature Server-Media-Foundation
  Say "Media Foundation installed here: $($f.Success), restart needed: $($f.RestartNeeded)"
}
if ($env:GITHUB_ACTIONS) { $env:RIG_NEED_MF = '1' }
# -V: the io tests print what they measured
ctest --test-dir $build -V 2>&1 | Tee-Object (Join-Path $logs 'ctest.log')
if ($LASTEXITCODE) { $bad = $true; Say 'Unit tests FAILED (ctest.log)' } else { Say 'Unit tests ok.' }

# the sound and MIDI check a tester can run and send
& (Join-Path $dir 'rig-win-probe.exe') 1 2>&1 | Tee-Object (Join-Path $logs 'probe.txt')
if ($LASTEXITCODE) { $bad = $true; Say "rig-win-probe FAILED ($LASTEXITCODE)" }
$mac = '--mac-library', "`"$(Join-Path $repo 'test/fixtures/library-2x/mac.export.json')`""
SelfTest $exe 'self-test' 'Self-test' $mac
SelfTest $exe 'ambient' 'Ambient from the catalogue' @('--only', 'ambient')

# ---- zip, installer, checksums
$base = 'Worship-Rig-Windows-x64-alpha'
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($dir, (Join-Path $release "$base.zip"), 'Optimal', $true, [Text.Encoding]::UTF8)
$inno = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $inno) { Say 'No Inno Setup here: no installer.' }
else {
  & $inno /Qp "/DVersion=$version" "/DNumbers=$(($version -split '-')[0])" "/DStage=$dir" "/DOut=$release" "/DName=$base-setup" (Join-Path $PSScriptRoot 'setup.iss') 2>&1 |
    Tee-Object (Join-Path $logs 'setup.log')
  if ($LASTEXITCODE) { $bad = $true; Say 'The installer was not made (setup.log)' }
  else {
    # in, tested where it was put, and out again: the program and its entries come and go, the songs stay
    $to = Join-Path $env:LOCALAPPDATA 'Programs\Worship Rig'
    $link = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Worship Rig.lnk'
    $entry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{6C1A5D0E-52A4-4B7C-9C41-0B6E6D1B7A2F}_is1'
    $theirs = (Join-Path $env:APPDATA 'Worship Rig\backups\rig-20260101-000000.json'), (Join-Path $env:LOCALAPPDATA 'Worship Rig\WebView2\songs.txt')
    foreach ($f in $theirs) { New-Item -ItemType Directory -Force (Split-Path $f) | Out-Null; Set-Content $f '{}' }
    $quiet = '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', "/LOG=`"$(Join-Path $logs 'install.log')`""
    $p = Start-Process -Wait -PassThru (Join-Path $release "$base-setup.exe") -ArgumentList $quiet
    $in = ($p.ExitCode -eq 0) -and (Test-Path "$to\Worship Rig.exe") -and (Test-Path "$to\app\index.html") -and (Test-Path $link) -and (Test-Path $entry)
    if ($in) { SelfTest "$to\Worship Rig.exe" 'installed' 'Self-test of the installed app' $mac }
    # the app's own update: the same setup as the app starts it. It waits for that process, installs over what is there,
    # leaves its line and opens the app again
    $updated = $false
    if ($in) {
      $line = Join-Path $env:LOCALAPPDATA 'Worship Rig\update-result.txt'
      $old = Start-Process -PassThru powershell -ArgumentList '-NoProfile', '-Command', 'Start-Sleep 6' -WindowStyle Hidden
      $null = $old.Handle
      Set-Content "$to\app\old-version.txt" 'x'
      # not -Wait: that would also wait for the app it opens
      $p = Start-Process -PassThru (Join-Path $release "$base-setup.exe") -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', '/RIGUPDATE=1', "/RIGPID=$($old.Id)", "/LOG=`"$(Join-Path $logs 'update.log')`""
      $null = $p.Handle
      if (-not $p.WaitForExit(5 * 60 * 1000)) { Say 'The setup did not end in 5 minutes.'; $p.Kill($true) }
      $waited = $old.HasExited
      for ($i = 0; $i -lt 40 -and -not ($again = Get-Process 'Worship Rig' -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }
      # the app may have read its line already: then its log says so
      $said = "$(if (Test-Path $line) { Get-Content $line }) $(Get-ChildItem (Join-Path $env:LOCALAPPDATA 'Worship Rig\logs') -File -ErrorAction SilentlyContinue | Get-Content -Encoding utf8 | Select-String 'update: the last one says')"
      $updated = $p.ExitCode -eq 0 -and $waited -and $again -and $said -match "ok $([regex]::Escape($version))" -and -not (Test-Path "$to\app\old-version.txt")
      Say "Update over itself: $(if ($updated) { 'ok' } else { "FAILED (exit $($p.ExitCode), waited $waited, opened again $([bool]$again), said '$said')" })"
      if (-not $updated) { $bad = $true }
      Get-Process 'Worship Rig' -ErrorAction SilentlyContinue | Stop-Process -Force
      Start-Sleep 3
    }
    if ($in) { Start-Process -Wait "$to\unins000.exe" -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART' }
    for ($i = 0; $i -lt 60 -and (Test-Path $to); $i++) { Start-Sleep 1 }  # it finishes from a copy of itself
    $gone = -not (Test-Path $to) -and -not (Test-Path $link) -and -not (Test-Path $entry)
    $kept = -not ($theirs | Where-Object { -not (Test-Path $_) })
    if ($in -and $gone -and $kept) { Say 'Installer ok: in, out again, songs kept.' }
    else {
      $bad = $true
      Say "Installer FAILED: installed $in ($($p.ExitCode)), removed $gone, songs kept $kept"
      if (Test-Path $to) { Get-ChildItem -Recurse $to | Select-Object -First 20 | ForEach-Object { Say "  left: $($_.FullName)" } }
    }
  }
}
$sums = Get-ChildItem $release -File | Where-Object Name -ne 'SHA256SUMS' | Sort-Object Name | ForEach-Object {
  Say ('{0,-48} {1,7:N1} MB' -f $_.Name, ($_.Length / 1MB))
  "$((Get-FileHash -Algorithm SHA256 $_.FullName).Hash.ToLower())  $($_.Name)"
}
[IO.File]::WriteAllText((Join-Path $release 'SHA256SUMS'), ($sums -join "`n") + "`n")
$all = (Get-ChildItem -Recurse -File $dir | Measure-Object Length -Sum).Sum
Say ('Unpacked: {0:N1} MB, of which the program is {1:N1} MB' -f ($all / 1MB), ((Get-Item (Join-Path $dir 'Worship Rig.exe')).Length / 1MB))
if ($bad) { Say 'Something FAILED.'; Finish 1 }
Finish 0
