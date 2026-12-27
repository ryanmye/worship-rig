#!/usr/bin/env bash
# Build and package the 2.x macOS Release app (lane N10, MAC_CHECK.md "2.0 release checklist" B3 / steps 2-3).
# UNRUN as written: no Mac on the box it was written on; its first run is release-native.yml's first dispatch.
#
#   bash native/apple/scripts/package-release.sh [--out <dir>] [--expect-version X.Y.Z] [--clean] [--app <path>]
#                                                 [--arch arm64|x64]
#
#   (default)              build-core.sh --mac-only, xcodegen, xcodebuild WorshipRig-macOS -configuration Release
#                          (ad-hoc), then package
#   --arch <a>             arm64 (default) or x64, the Intel build (D93, release-intel.yml): Worship-Rig-x64.* and
#                          SHA256SUMS-x64
#   --app <path>           package an already built "Worship Rig.app" instead of building (it is re-signed ad hoc)
#   --out <dir>            where the files go (default native/apple/build/release-dist)
#   --expect-version <v>   fail unless the bundle's CFBundleShortVersionString is <v> (release-native.yml passes the
#                          tag without its "v" on a tag ref); it must always equal native/VERSION as well
#   --clean                rm -rf native/apple/build first (the RigCore xcframework, CMake trees, DerivedData)
#
# Output in <out>: Worship-Rig-arm64.zip and Worship-Rig-arm64.dmg (the names 1.1's update check offers:
# update-check.js pickAsset, `Worship-Rig-<arch>.dmg`, else `.zip`), Worship-Rig-arm64.files.gz (2.14.2: what is in the zip, so an
# installed Rig downloads only what changed; tools/release/app-list.mjs, needs node), SHA256SUMS, release.json (version, build,
# identifier, signature, sizes, sha256), release-summary.md (a table for $GITHUB_STEP_SUMMARY) and app-path.txt (the
# built app, for `tools/mac/check.sh --stage selftest --app`).
# Signing is 1.x's: ad hoc (`codesign --force --deep --sign -`, build/afterPack.js), no hardened runtime, not
# notarized. Gates: the one architecture, Signature=adhoc, identifier com.ryanmye.worshiprig.native, the web app is in the
# bundle, so are the licence notices (Resources/Licenses = stage-licenses.sh --list, LIC-F1), nothing from My
# Samples / sound packs is (no Apple/pack audio types; every file of Resources/app and Resources/docs tracked in
# git), app size <= 480 MB (CLAUDE.md "Size budget": 500 MB rule, the
# same 480 MB line build-lint uses; warns above 400 MB), the zip and the dmg each hold an app that verifies.
# Exit 0 = packaged, 1 = a gate failed, 2 = usage. Written for /bin/bash 3.2 (macOS).
set -euo pipefail

usage() { awk 'NR > 1 && /^set -euo/ { exit } NR > 1' "$0" | sed 's/^# \{0,1\}//'; }
die() { echo "package-release: $*" >&2; exit 1; }
die_usage() { echo "package-release: $*" >&2; echo "run with --help for the options" >&2; exit 2; }

here="$(cd "$(dirname "$0")/.." && pwd -P)"  # native/apple
out=""
expect=""
clean=0
app_in=""
arch=arm64
while [ $# -gt 0 ]; do
  case "$1" in
    --out|--expect-version|--app|--arch)
      [ $# -ge 2 ] && [ -n "$2" ] || die_usage "$1 needs a value"
      case "$1" in
        --out) out="$2" ;;
        --expect-version) expect="$2" ;;
        --app) app_in="$2" ;;
        --arch) arch="$2" ;;
      esac
      shift 2 ;;
    --clean) clean=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die_usage "unknown argument '$1'" ;;
  esac
done
[ "$(uname -s)" = Darwin ] || die "needs macOS (Xcode, codesign, hdiutil)"
command -v node > /dev/null || die "node not found (the list of the zip's files, tools/release/app-list.mjs)"
case "$expect" in ""|[0-9]*) ;; *) die_usage "--expect-version '$expect' is not X.Y.Z (no leading v)" ;; esac

# INTEL (D93): one switch. arm64 keeps the file names every installed 2.x and the site ask for; the Intel files are
# named x64 (1.x's names, which 1.1's update check on an Intel Mac looks for) and carry their own checksum file, so they
# can join a release later without touching the arm64 ones.
case "$arch" in
  arm64) NAME="Worship-Rig-arm64"; cpu=arm64; SUMS=SHA256SUMS; dest='platform=macOS'; kind="arm64" ;;
  x64) NAME="Worship-Rig-x64"; cpu=x86_64; SUMS=SHA256SUMS-x64; dest='generic/platform=macOS'; kind="Intel (x86_64)" ;;
  *) die_usage "--arch '$arch' is not arm64 or x64" ;;
esac
BUNDLE_ID="com.ryanmye.worshiprig.native"
MAX_MB=480
COMFORT_MB=400

say() { printf '[package-release %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }

if [ "$clean" -eq 1 ]; then
  [ -z "$app_in" ] || die_usage "--clean and --app cannot be combined"
  say "rm -rf $here/build"
  rm -rf "$here/build"
fi
[ -n "$out" ] || out="$here/build/release-dist"
mkdir -p "$out"
out="$(cd "$out" && pwd -P)"
work="$here/build/release-work"
rm -rf "$work"
mkdir -p "$work"
rm -f "$out/$NAME.zip" "$out/$NAME.dmg" "$out/$NAME.files.gz" "$out/$SUMS" "$out/release.json" "$out/release-summary.md" \
  "$out/app-path.txt"

# ---- build -------------------------------------------------------------------------------------------------------
if [ -n "$app_in" ]; then
  [ -d "$app_in" ] || die "--app $app_in is not a directory"
  app="$(cd "$app_in" && pwd -P)"
else
  command -v xcodegen >/dev/null || die "xcodegen not found (brew install xcodegen)"
  say "build-core.sh --mac-only (Release core, $cpu)"
  (cd "$here" && RIG_CMAKE_GENERATOR="${RIG_CMAKE_GENERATOR:-Ninja}" bash scripts/build-core.sh --mac-only --arch "$cpu")
  say "xcodegen"
  (cd "$here" && xcodegen generate --spec project.yml)
  dd="$here/build/dd-release"
  rm -rf "$dd" "$here/build/sym-release" "$here/build/obj-release"
  log="$work/xcodebuild.log"
  say "xcodebuild WorshipRig-macOS -configuration Release (log: $log)"
  rc=0
  # one architecture: the xcframework has that slice only (build-core.sh --arch), so another half could never link
  (cd "$here" && xcodebuild -project WorshipRig.xcodeproj -scheme WorshipRig-macOS -configuration Release \
    -destination "$dest" -derivedDataPath "$dd" CODE_SIGN_IDENTITY=- ARCHS="$cpu" ONLY_ACTIVE_ARCH=NO \
    COMPILER_INDEX_STORE_ENABLE=NO build) > "$log" 2>&1 || rc=$?
  app="$dd/Build/Products/Release/Worship Rig.app"
  if [ "$rc" -ne 0 ] && grep -q 'does not contain a scheme named' "$log"; then
    # XcodeGen writes no shared schemes for this project.yml; the same fallback as tools/mac/check.sh xcode_build
    say "no scheme WorshipRig-macOS: building the target instead"
    rc=0
    (cd "$here" && xcodebuild -project WorshipRig.xcodeproj -target WorshipRig-macOS -configuration Release \
      -sdk macosx -arch "$cpu" SYMROOT="$here/build/sym-release" OBJROOT="$here/build/obj-release" \
      CODE_SIGN_IDENTITY=- ONLY_ACTIVE_ARCH=NO COMPILER_INDEX_STORE_ENABLE=NO build) >> "$log" 2>&1 || rc=$?
    app="$here/build/sym-release/Release/Worship Rig.app"
  fi
  if [ "$rc" -ne 0 ]; then
    grep -E ':[0-9]+:([0-9]+:)? (fatal )?error: |^ld: |^Undefined symbols|^xcodebuild: error|^error: ' "$log" \
      | awk '!seen[$0]++' | head -n 40 >&2 || true
    tail -n 30 "$log" >&2
    die "xcodebuild Release failed (exit $rc; log $log)"
  fi
  cp "$log" "$out/xcodebuild-release.log"
fi
exe="$app/Contents/MacOS/Worship Rig"
[ -x "$exe" ] || die "no executable at $exe"
say "app: $app"
printf '%s\n' "$app" > "$out/app-path.txt"

# ---- sign (ad hoc, as 1.x's build/afterPack.js) and check the bundle ---------------------------------------------
plist="$app/Contents/Info.plist"
pb() { "${PLISTBUDDY:-/usr/libexec/PlistBuddy}" -c "Print :$1" "$plist" 2>/dev/null || true; }
version="$(pb CFBundleShortVersionString)"
build="$(pb CFBundleVersion)"
ident="$(pb CFBundleIdentifier)"
say "bundle: $ident $version ($build)"
[ "$ident" = "$BUNDLE_ID" ] || die "CFBundleIdentifier is '$ident', expected $BUNDLE_ID"
# shellcheck disable=SC2016  # a literal "$(": an unexpanded build setting
case "$version" in *'$('*|"") die "CFBundleShortVersionString is '$version' (a build setting left unexpanded?)" ;; esac
if [ -n "$expect" ] && [ "$version" != "$expect" ]; then
  die "the bundle says version $version, expected $expect (project.yml MARKETING_VERSION; MAC_CHECK step 7)"
fi
# native/VERSION is the 2.x version the engine reports (rig_version_string); the bundle must say the same
native_version="$(tr -d '[:space:]' < "$here/../VERSION" 2>/dev/null || true)"
if [ "$version" != "$native_version" ]; then
  die "the bundle says version $version, native/VERSION says '${native_version}' (project.yml MARKETING_VERSION" \
    "must equal native/VERSION)"
fi

archs="$(lipo -archs "$exe")"
[ "$archs" = "$cpu" ] || die "executable architectures are '$archs', expected $cpu only"
[ -f "$app/Contents/Resources/app/index.html" ] || die "the web app is not in the bundle (Resources/app/index.html)"
# the app's icon: 2.0 to 2.11 went out without one, and the Dock showed an empty tile
icon=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIconFile' "$app/Contents/Info.plist" 2>/dev/null || true)
[ -n "$icon" ] && [ -s "$app/Contents/Resources/${icon%.icns}.icns" ] && [ -s "$app/Contents/Resources/Assets.car" ] \
  || die "the app has no icon (project.yml Assets.xcassets, ASSETCATALOG_COMPILER_APPICON_NAME)"
# CLAUDE.md: My Samples, GarageBand/Logic conversions, pack songs and sound-pack audio never ship in the app.
# (N10 skeptic F3: the check was names only, user-samples / sound-packs / *.exs.) Two checks:
# 1. names and extensions nothing in the bundle uses (the bundled samples are app/samples/*.mp3): Apple and pack
#    audio and instruments, GarageBand/Logic files, pack.json. find errors go into $leak too, so they fail (F5).
leak="$(find "$app" \( -iname 'user-samples' -o -iname 'sound-packs' -o -iname '*.exs' -o -iname '*.caf' \
  -o -iname '*.aif' -o -iname '*.aiff' -o -iname '*.aifc' -o -iname '*.m4a' -o -iname '*.wav' -o -iname '*.flac' \
  -o -iname '*.ogg' -o -iname '*.sfz' -o -iname '*.aupreset' -o -iname '*.cst' -o -iname '*.pst' \
  -o -iname '*.patch' -o -iname '*.band' -o -iname '*.logicx' -o -name 'pack.json' \) -print 2>&1 | head -n 5 || true)"
[ -z "$leak" ] || die "personal or pack content in the bundle: $leak"
# 2. Resources/app and Resources/docs are folder references, copied verbatim from the checkout (project.yml), so
#    every file in them must be tracked in git: a converted GarageBand .m4a/.mp3 or a pack copied into app/ (never
#    committed, often git-ignored) is caught even when its name looks like a bundled sample's.
res="$app/Contents/Resources"
[ -d "$res/docs" ] || die "no Resources/docs in the bundle (project.yml folder reference ../../docs)"
# LIC-F1: LICENSE, LICENSES.md and every shipped third-party licence text, byte-identical to this checkout
bash "$here/scripts/stage-licenses.sh" --check "$res/Licenses" \
  || die "licence notices missing or stale in Resources/Licenses (project.yml build/Licenses; build-core.sh stages it)"
# lane N6b: Resources/exs holds exactly the importer page's pure modules, byte-identical to tools/exs
bash "$here/scripts/stage-exs.sh" --check "$res/exs" \
  || die "importer modules missing, stale or extra in Resources/exs (project.yml build/exs; build-core.sh stages it)"
repo_root="$(git -C "$here" rev-parse --show-toplevel 2>/dev/null || true)"
[ -n "$repo_root" ] || die "$here is not in a git checkout: cannot check the bundle's web app against git"
(cd "$repo_root" && git ls-files -z -- app docs) | tr '\0' '\n' | LC_ALL=C sort > "$work/tracked.txt" \
  || die "git ls-files app docs failed in $repo_root"
(cd "$res" && find app docs -type f ! -name .DS_Store) | LC_ALL=C sort > "$work/bundled.txt" \
  || die "cannot list $res/app and $res/docs"
[ -s "$work/tracked.txt" ] && [ -s "$work/bundled.txt" ] || die "empty file list (git ls-files or find failed)"
untracked="$(LC_ALL=C comm -13 "$work/tracked.txt" "$work/bundled.txt")"
if [ -n "$untracked" ]; then
  printf '%s\n' "$untracked" | head -n 20 >&2
  die "$(printf '%s\n' "$untracked" | wc -l | tr -d ' ') file(s) in the bundle's app/ or docs/ are not tracked in git" \
    "(untracked or git-ignored in $repo_root: personal content? commit or remove them)"
fi

say "codesign --force --deep --sign - (ad hoc)"
codesign --force --deep --sign - "$app"
codesign --verify --deep --strict "$app"
sig="$(codesign -dv "$app" 2>&1 || true)"
signature="$(printf '%s\n' "$sig" | sed -n 's/^Signature=//p' | head -n 1)"
sig_ident="$(printf '%s\n' "$sig" | sed -n 's/^Identifier=//p' | head -n 1)"
[ "$signature" = adhoc ] || die "codesign says Signature='$signature', expected adhoc"
[ "$sig_ident" = "$BUNDLE_ID" ] || die "codesign says Identifier='$sig_ident', expected $BUNDLE_ID"

app_kb="$(du -sk "$app" | cut -f1)"
app_mb=$((app_kb / 1024))
say "app size: $app_mb MB"
# in KB, as build-lint (totalKB <= 480 * 1024): whole MB rounded down let 480.0-480.99 MB through (N10 skeptic F4)
if [ "$app_kb" -gt $((MAX_MB * 1024)) ]; then
  die "Worship Rig.app is $app_kb KB (> $MAX_MB MB; CLAUDE.md size budget)"
fi
size_note="under the $COMFORT_MB MB comfort zone"
if [ "$app_kb" -gt $((COMFORT_MB * 1024)) ]; then
  size_note="above the $COMFORT_MB MB comfort zone (limit $MAX_MB)"
  echo "::warning title=App size::Worship Rig.app is $app_mb MB, $size_note"
fi

# ---- zip + dmg -----------------------------------------------------------------------------------------------------
zip="$out/$NAME.zip"
dmg="$out/$NAME.dmg"
say "ditto -> $NAME.zip"
ditto -c -k --sequesterRsrc --keepParent "$app" "$zip"
stage="$work/dmg"
mkdir -p "$stage"
ditto "$app" "$stage/Worship Rig.app"
ln -s /Applications "$stage/Applications"
say "hdiutil create -> $NAME.dmg"
ok=0
# hdiutil create sometimes fails with "Resource busy" on CI runners: up to three tries
for try in 1 2 3; do
  if hdiutil create -volname "Worship Rig" -srcfolder "$stage" -ov -format UDZO "$dmg"; then ok=1; break; fi
  say "hdiutil create failed (try $try of 3)"
  sleep 10
done
[ "$ok" -eq 1 ] || die "hdiutil create failed three times"

# each file holds an app that still verifies (catches a zip that dropped the signature or a broken image)
say "checking the zip and the dmg"
mkdir -p "$work/unzip"
ditto -x -k "$zip" "$work/unzip"
codesign --verify --deep --strict "$work/unzip/Worship Rig.app" || die "the app in $NAME.zip does not verify"
node "$here/../../tools/release/app-list.mjs" "$zip" "$work/unzip/Worship Rig.app" "$version" "$out/$NAME.files.gz" \
  || die "no list of the files in $NAME.zip"
# a fresh image can be "temporarily unavailable" for a moment (GitHub, 12-23); a broken one fails every time
verified=0
for wait in 0 5 15; do
  sleep "$wait"
  if hdiutil verify "$dmg" > /dev/null; then verified=1; break; fi
done
[ "$verified" = 1 ] || die "hdiutil verify $NAME.dmg failed"
mnt="$work/mnt"
mkdir -p "$mnt"
hdiutil attach -nobrowse -readonly -noautoopen -mountpoint "$mnt" "$dmg" > /dev/null || die "cannot attach $NAME.dmg"
dmg_ok=1
codesign --verify --deep --strict "$mnt/Worship Rig.app" || dmg_ok=0
[ -L "$mnt/Applications" ] || dmg_ok=0
hdiutil detach "$mnt" > /dev/null 2>&1 || hdiutil detach -force "$mnt" > /dev/null 2>&1 || true
[ "$dmg_ok" -eq 1 ] || die "the dmg's app does not verify, or its Applications link is missing"

# ---- sizes, sha256, summary --------------------------------------------------------------------------------------
(cd "$out" && shasum -a 256 "$NAME.dmg" "$NAME.zip" "$NAME.files.gz" > "$SUMS")
bytes() { wc -c < "$1" | tr -d ' '; }
sha() { awk -v n="$1" '$2 == n { print $1 }' "$out/$SUMS"; }
dmg_b="$(bytes "$dmg")"
zip_b="$(bytes "$zip")"
commit="$(git -C "$here" rev-parse HEAD 2>/dev/null || echo unknown)"
xcode="$(xcodebuild -version 2>/dev/null | head -n 1 || true)"
cat > "$out/release.json" <<EOF
{"tool":"package-release.sh","schema":1,"commit":"$commit","version":"$version","build":"$build",
 "identifier":"$ident","signature":"$signature","arch":"$archs","xcode":"$xcode",
 "app":{"kb":$app_kb,"mb":$app_mb,"limit_mb":$MAX_MB},
 "files":[{"name":"$NAME.dmg","bytes":$dmg_b,"sha256":"$(sha "$NAME.dmg")"},
          {"name":"$NAME.zip","bytes":$zip_b,"sha256":"$(sha "$NAME.zip")"}]}
EOF
mb() { awk -v b="$1" 'BEGIN { printf "%.1f", b / 1048576 }'; }
{
  echo "### Worship Rig $version ($build), macOS $kind, ad-hoc signed"
  echo
  echo "| file | size | sha256 |"
  echo "|---|---|---|"
  echo "| Worship Rig.app (installed) | $app_mb MB ($size_note) | |"
  echo "| $NAME.dmg | $(mb "$dmg_b") MB | \`$(sha "$NAME.dmg")\` |"
  echo "| $NAME.zip | $(mb "$zip_b") MB | \`$(sha "$NAME.zip")\` |"
  echo
  echo "commit \`$commit\`, $xcode, identifier \`$ident\`, Signature=$signature"
} > "$out/release-summary.md"
cat "$out/release-summary.md"
say "packaged into $out"
