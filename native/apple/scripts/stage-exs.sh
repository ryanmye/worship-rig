#!/usr/bin/env bash
# The importer core's pure modules the Mac app ships (lane N6b, NATIVE-GAPS N6 step 2): what app/exs-host.html loads
# as rig://app/exs/<name>.mjs. Exactly the modules tools/exs/core.mjs needs in a page (no node:*), plus buffer-shim.mjs
# (parser.mjs's Buffer slice) and sha1.mjs: test/unit/native-exs/whitelist.test.mjs checks this list against the
# core's import graph, RigSchemeHandler.exsModules and core-browser.test.mjs's PAGE_MODULES.
#
#   bash native/apple/scripts/stage-exs.sh --list         the file names, one per line
#   bash native/apple/scripts/stage-exs.sh <dir>          (re)create <dir> with exactly those files
#   bash native/apple/scripts/stage-exs.sh --check <dir>  exit 1 unless <dir> holds exactly those files, byte-identical
#
# build-core.sh stages native/apple/build/exs, which project.yml copies into the Mac app (Resources/exs);
# package-release.sh checks the built app with --check. Nothing else from tools/ ships. Runs under bash 3.2.
set -euo pipefail

root="$(cd "$(dirname "$0")/../../.." && pwd -P)"
die() { echo "stage-exs: $*" >&2; exit 1; }
MODULES="core.mjs posix-path.mjs parser.mjs layout.mjs mapping.mjs buffer-shim.mjs sha1.mjs"
for m in $MODULES; do [ -f "$root/tools/exs/$m" ] || die "tools/exs/$m is not in the checkout"; done

case "${1:-}" in
  --list)
    for m in $MODULES; do echo "$m"; done ;;
  --check)
    [ $# -eq 2 ] || { echo "usage: stage-exs.sh --check <dir>" >&2; exit 2; }
    [ -d "$2" ] || die "no folder $2"
    bad=0
    for m in $MODULES; do
      if [ ! -f "$2/$m" ]; then echo "stage-exs: missing from $2: $m" >&2; bad=1
      elif ! cmp -s "$root/tools/exs/$m" "$2/$m"; then echo "stage-exs: differs from the checkout: $2/$m" >&2; bad=1; fi
    done
    for f in $(cd "$2" && find . -type f ! -name .DS_Store | sed 's|^\./||'); do
      case " $MODULES " in *" $f "*) ;; *) echo "stage-exs: not an importer module: $2/$f" >&2; bad=1 ;; esac
    done
    [ "$bad" -eq 0 ] || exit 1
    echo "stage-exs: $(echo $MODULES | wc -w | tr -d ' ') importer modules present in $2" ;;
  ""|-*)
    echo "usage: stage-exs.sh --list | <dir> | --check <dir>" >&2; exit 2 ;;
  *)
    [ $# -eq 1 ] || { echo "usage: stage-exs.sh <dir>" >&2; exit 2; }
    # only ever replace a folder this script made (or an empty / new one)
    if [ -d "$1" ] && [ -n "$(ls -A "$1")" ] && [ ! -f "$1/core.mjs" ]; then
      die "$1 exists and is not a staged importer folder: not replacing it"
    fi
    rm -rf "$1"
    mkdir -p "$1"
    for m in $MODULES; do cp "$root/tools/exs/$m" "$1/$m"; done ;;
esac
