# Builds native/core for Windows with clang-cl and runs its tests (windows.yml, job `core`; also by hand on a PC with
# Visual Studio's C++ tools, LLVM and Node). Logs, a summary and the renders' comparison go to native/windows/out/core.
# Goldens: native/golden/out. Renders of other systems, when there: native/windows/ref/<name>/ (identity.mjs).
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
[Console]::OutputEncoding = [Text.Encoding]::UTF8

$repo = (Resolve-Path "$PSScriptRoot/../../..").Path
$core = Join-Path $repo 'native/core'
$out = Join-Path $repo 'native/windows/out/core'
$build = Join-Path $core 'build/windows'
New-Item -ItemType Directory -Force $out | Out-Null
$summary = [Collections.Generic.List[string]]::new()
function Say([string]$line) { $summary.Add($line); Write-Host $line }
function Finish([int]$code) {
  $summary | Set-Content -Encoding utf8 (Join-Path $out 'summary.txt')
  if ($env:GITHUB_STEP_SUMMARY) { @('```') + $summary + @('```') | Add-Content -Encoding utf8 $env:GITHUB_STEP_SUMMARY }
  exit $code
}

# Visual Studio's environment (headers, libraries, mt.exe), then CMake, Ninja and the newest clang-cl there is
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
if (-not (Test-Path $vswhere)) { Say 'No Visual Studio on this PC.'; Finish 1 }
$vs = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
if (-not $vs) { Say 'Visual Studio has no C++ tools for x64.'; Finish 1 }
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
foreach ($tool in 'cmake', 'ctest', 'ninja', 'node') {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) { Say "No $tool on this PC."; Finish 1 }
}
Say "Worship Rig core on Windows: $(git -C $repo rev-parse --short HEAD)"
Say "clang-cl $($clang.Version), MSVC $env:VCToolsVersion, SDK $env:WindowsSDKVersion, $((cmake --version)[0]), $env:PROCESSOR_IDENTIFIER"

Push-Location $core
cmake --preset windows-clang-cl 2>&1 | Tee-Object (Join-Path $out 'configure.log')
if ($LASTEXITCODE) { Say 'Configure FAILED (configure.log)'; Finish 1 }
cmake --build $build -- -k 0 2>&1 | Tee-Object (Join-Path $out 'build.log')
$built = $LASTEXITCODE -eq 0
if ($built) { Say 'Build ok.' }
else {
  Say 'Build FAILED (build.log); the tests that did build run all the same:'
  Select-String -Path (Join-Path $out 'build.log') -Pattern 'error:|error LNK|error :|undefined symbol' |
    ForEach-Object { $_.Line.Trim() } | Select-Object -Unique -First 200 | ForEach-Object { Say "  $_" }
}

Push-Location $build
$junit = Join-Path $out 'ctest.xml'
ctest --timeout 900 --output-on-failure --output-junit $junit 2>&1 | Tee-Object (Join-Path $out 'ctest.log')
$tests = $LASTEXITCODE
Pop-Location
Pop-Location
Copy-Item (Join-Path $build 'Testing/Temporary/LastTest.log') $out -ErrorAction SilentlyContinue

$bad = @(); $skipped = @(); $good = 0
if (Test-Path $junit) {
  foreach ($t in ([xml](Get-Content -Raw -Encoding utf8 $junit)).testsuite.testcase) {
    if ($t.status -eq 'fail') { $bad += $t.name }
    elseif ($t.status -eq 'run') { $good++ }
    else {
      $said = "$($t.'system-out')" -split "`n" | Where-Object { $_ -match 'RIG-SKIP|GOLDEN-MISSING' } | Select-Object -First 1
      $why = if ($said -match 'RIG-SKIP [^ ]+: (.*)$') { $Matches[1].Trim() } elseif ($said) { $said.Trim() } else { $t.status }
      $skipped += "$($t.name): $why"
    }
  }
}
Say "Tests: $good passed, $($bad.Count) failed, $($skipped.Count) skipped."
$bad | ForEach-Object { Say "  FAILED $_" }
$skipped | ForEach-Object { Say "  skipped $_" }
# a golden that isn't there is a hole in the check here, not a skip
$holes = @($skipped | Where-Object { $_ -match 'GOLDEN-MISSING' })
if ($holes.Count) { Say 'Goldens are missing (native/golden/out).' }

$renders = Join-Path $build 'golden-out'
if (Test-Path $renders) {
  $refs = @(Get-ChildItem -Directory (Join-Path $repo 'native/windows/ref') -ErrorAction SilentlyContinue |
      ForEach-Object { "$($_.Name)=$($_.FullName)" })
  node (Join-Path $PSScriptRoot 'identity.mjs') $renders $out @refs 2>&1 | ForEach-Object { Say "$_" }
}
if (-not $built -or $tests -or -not $good -or $bad.Count -or $holes.Count) { Finish 1 }
Finish 0
