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

$pre = 'alpha.1'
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
# Windows Server, which GitHub's machines are, has no Media Foundation by itself; a PC has, and .m4a files need it
if (-not (Test-Path "$env:SystemRoot\System32\mfreadwrite.dll") -and (Get-Command Install-WindowsFeature -ErrorAction SilentlyContinue)) {
  $f = Install-WindowsFeature Server-Media-Foundation
  Say "Media Foundation installed here: $($f.Success), restart needed: $($f.RestartNeeded)"
}
if ($env:GITHUB_ACTIONS) { $env:RIG_NEED_MF = '1' }
# a virtual sound card, so that real WASAPI is tested too (GitHub's machines only)
& (Join-Path $PSScriptRoot 'sound-card.ps1') -Dir (Join-Path $out 'card') *>&1 | Tee-Object (Join-Path $logs 'sound-card.txt')
Say "Sound card for the tests: $(if ($env:RIG_CARD) { $env:RIG_CARD } else { 'none (sound-card.txt)' })"
# -V: the io tests print what they measured
ctest --test-dir $build -V 2>&1 | Tee-Object (Join-Path $logs 'ctest.log')
if ($LASTEXITCODE) { $bad = $true; Say 'Unit tests FAILED (ctest.log)' } else { Say 'Unit tests ok.' }

# ---- the folder people get
$name = 'Worship Rig'
$dir = Join-Path $stage $name
New-Item -ItemType Directory -Force $dir | Out-Null
Copy-Item (Join-Path $build 'Worship Rig.exe') $dir
Copy-Item (Join-Path $build 'Worship Rig.pdb') $logs -ErrorAction SilentlyContinue
# the sound and MIDI check a tester can run and send
Copy-Item (Join-Path $build 'src/io/rig-win-probe.exe') $dir
& (Join-Path $dir 'rig-win-probe.exe') 1 2>&1 | Tee-Object (Join-Path $logs 'probe.txt')
if ($LASTEXITCODE) { $bad = $true; Say "rig-win-probe FAILED ($LASTEXITCODE)" }
# app/ and docs/*.md as they are in git, nothing that lies around beside them
git -C $repo -c core.quotepath=off ls-files -- app 'docs/*.md' | ForEach-Object {
  $to = Join-Path $dir $_
  New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null
  Copy-Item -LiteralPath (Join-Path $repo $_) $to
}
$bash = "$env:ProgramFiles\Git\bin\bash.exe"
& $bash (Join-Path $repo 'native/apple/scripts/stage-licenses.sh').Replace('\', '/') (Join-Path $dir 'Licenses').Replace('\', '/')
if ($LASTEXITCODE) { Say 'The licence texts could not be collected.'; Finish 1 }
foreach ($f in 'native/windows/third_party/webview2/LICENSE.txt', 'native/devhost/third_party/miniaudio/LICENSE') {
  $to = Join-Path $dir "Licenses/$f"
  New-Item -ItemType Directory -Force (Split-Path $to) | Out-Null
  Copy-Item (Join-Path $repo $f) $to
}
$text = (Get-Content -Raw -Encoding utf8 (Join-Path $PSScriptRoot 'read-me-first.txt')).Replace('@VERSION@', $version)
[IO.File]::WriteAllText((Join-Path $dir 'Read me first.txt'), ($text -replace "`r?`n", "`r`n"))
# what the program needs from Windows: no file that a clean PC lacks
$dlls = (dumpbin /nologo /dependents (Join-Path $dir 'Worship Rig.exe') | Select-String '^\s+(\S+\.dll)\s*$' | ForEach-Object { $_.Matches[0].Groups[1].Value }) -join ', '
Say "Uses: $dlls"
if ($dlls -match 'VCRUNTIME|MSVCP|ucrtbased|vcomp') { $bad = $true; Say 'It needs the Visual C++ runtime, which a clean PC may lack.' }

# ---- the packaged app tests itself, from a folder with a space and letters like people have
$elsewhere = Join-Path $env:RUNNER_TEMP 'Rig Jörg é'
if (-not $env:RUNNER_TEMP) { $elsewhere = Join-Path $env:TEMP 'Rig Jörg é' }
if (Test-Path $elsewhere) { Remove-Item -Recurse -Force $elsewhere }
Copy-Item -Recurse $dir (Join-Path $elsewhere $name)
$test = Join-Path $logs 'self-test'
$p = Start-Process -FilePath (Join-Path $elsewhere "$name/Worship Rig.exe") -ArgumentList '--self-test', '--out', "`"$test`"" -PassThru
if (-not $p.WaitForExit(20 * 60 * 1000)) { Say 'The self-test didn''t end in 20 minutes.'; $p.Kill($true); $bad = $true }
$result = Join-Path $test 'self-test.txt'
if (Test-Path $result) { Get-Content -Encoding utf8 $result | ForEach-Object { Say "  $($_.Substring(0, [Math]::Min(400, $_.Length)))" } }
if ($p.ExitCode -ne 0) { $bad = $true; Say "Self-test FAILED ($($p.ExitCode))" } else { Say 'Self-test ok.' }

# ---- zip, installer, checksums
$base = 'Worship-Rig-Windows-x64-alpha'
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($dir, (Join-Path $release "$base.zip"), 'Optimal', $true, [Text.Encoding]::UTF8)
$nsis = @("${env:ProgramFiles(x86)}\NSIS\makensis.exe", "$env:ProgramFiles\NSIS\makensis.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$inno = @("${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
Say "Installer tools here: NSIS $(if ($nsis) { 'yes' } else { 'no' }), Inno Setup $(if ($inno) { 'yes' } else { 'no' })"
if ($nsis) {
  $setup = Join-Path $release "$base-setup.exe"
  & $nsis /V2 "/DVERSION=$version" "/DSTAGE=$dir" "/DOUT=$setup" (Join-Path $PSScriptRoot 'setup.nsi') 2>&1 | Tee-Object (Join-Path $logs 'setup.log')
  if ($LASTEXITCODE) { $bad = $true; Say 'The installer was not made (setup.log)' }
  else {
    # in and out again, silently: the shortcut and the program come and go, the songs stay
    $to = Join-Path $env:LOCALAPPDATA 'Programs\Worship Rig'
    $link = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Worship Rig.lnk'
    $songs = Join-Path $env:APPDATA 'Worship Rig\backups\rig-20260101-000000.json'
    New-Item -ItemType Directory -Force (Split-Path $songs) | Out-Null
    Set-Content $songs '{}'
    Start-Process -Wait $setup '/S'
    $in = (Test-Path "$to\Worship Rig.exe") -and (Test-Path "$to\app\index.html") -and (Test-Path $link)
    Start-Process -Wait "$to\Uninstall.exe" -ArgumentList '/S', "_?=$to"
    $gone = -not (Test-Path "$to\Worship Rig.exe") -and -not (Test-Path "$to\app") -and -not (Test-Path $link) -and
      -not (Test-Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\WorshipRig')
    $kept = Test-Path $songs
    if ($in -and $gone -and $kept) { Say 'Installer ok: in, out again, songs kept.' }
    else { $bad = $true; Say "Installer FAILED: installed $in, removed $gone, songs kept $kept" }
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
