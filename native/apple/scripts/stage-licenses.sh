#!/usr/bin/env bash
# The licence notices the native app ships (LIC-F1, lic-skeptic Q4): LICENSE (PolyForm Noncommercial + the Required
# Notice), LICENSES.md (samples, fonts, third-party code) and every licence text that LICENSES.md's "Third-party code"
# table names for code that ships (rows marked "not shipped", e.g. doctest, acorn, miniaudio, are left out). The
# BSD / MIT / Apache / Unicode licences of that code want their notices in binary copies too.
#
#   bash native/apple/scripts/stage-licenses.sh --list         the repo-relative paths, one per line
#   bash native/apple/scripts/stage-licenses.sh <dir>          (re)create <dir> with those files at their repo paths
#   bash native/apple/scripts/stage-licenses.sh --check <dir>  exit 1 unless each is in <dir>, byte-identical
#
# The table is the single list: a new shipped row must name its licence file(s) in backticks in the last column (every
# backticked path there is shipped), or this script fails. build-core.sh stages native/apple/build/Licenses, which
# project.yml copies into both apps (Resources/Licenses on the Mac, Licenses/ in the iPad bundle); package-release.sh
# checks the built app with --check. Exit 0 = ok, 1 = a file is missing / differs / the table names none, 2 = usage. Runs under bash 3.2.
set -euo pipefail

root="$(cd "$(dirname "$0")/../../.." && pwd -P)"
die() { echo "stage-licenses: $*" >&2; exit 1; }

list() {
  [ -f "$root/LICENSE" ] || die "no LICENSE in $root"
  [ -f "$root/LICENSES.md" ] || die "no LICENSES.md in $root"
  printf '%s\n' LICENSE LICENSES.md
  # rows of the "## Third-party code" table: | Code | Where | Licence | Licence text |
  awk '
    /^## / { insec = ($0 == "## Third-party code"); next }
    !insec || !/^\|/ { next }
    {
      # small2-skeptic: the closing pipe is optional in Markdown, and the last cell may name several files
      line = $0
      sub(/\r$/, "", line)
      n = split(line, c, "|")
      last = (c[n] ~ /^ *$/) ? c[n - 1] : c[n]
      if (c[2] ~ /^ *Code *$/ || c[2] ~ /^ *:?-+:? *$/) next
      if (c[2] ~ /not shipped/) next
      found = 0
      while (match(last, /`[^`]+`/)) {
        print substr(last, RSTART + 1, RLENGTH - 2)
        last = substr(last, RSTART + RLENGTH)
        found = 1
      }
      if (!found) { print "stage-licenses: a shipped row names no licence file: " $0 > "/dev/stderr"; bad = 1 }
      rows++
    }
    END {
      if (!rows) { print "stage-licenses: no rows under \"## Third-party code\" in LICENSES.md" > "/dev/stderr"; bad = 1 }
      exit bad
    }
  ' "$root/LICENSES.md" || exit 1
}

paths="$(list)" || exit 1
for p in $paths; do
  [ -f "$root/$p" ] || die "LICENSES.md names $p, which is not in the checkout"
done

case "${1:-}" in
  --list)
    printf '%s\n' "$paths" ;;
  --check)
    [ $# -eq 2 ] || { echo "usage: stage-licenses.sh --check <dir>" >&2; exit 2; }
    bad=0
    for p in $paths; do
      if [ ! -f "$2/$p" ]; then echo "stage-licenses: missing from $2: $p" >&2; bad=1
      elif ! cmp -s "$root/$p" "$2/$p"; then echo "stage-licenses: differs from the checkout: $2/$p" >&2; bad=1; fi
    done
    [ "$bad" -eq 0 ] || exit 1
    echo "stage-licenses: $(printf '%s\n' "$paths" | wc -l | tr -d ' ') licence files present in $2" ;;
  ""|-*)
    echo "usage: stage-licenses.sh --list | <dir> | --check <dir>" >&2; exit 2 ;;
  *)
    [ $# -eq 1 ] || { echo "usage: stage-licenses.sh <dir>" >&2; exit 2; }
    # only ever replace a directory this script made (or an empty / new one)
    if [ -d "$1" ] && [ -n "$(ls -A "$1")" ] && [ ! -f "$1/LICENSES.md" ]; then
      die "$1 exists and is not a staged licence folder: not replacing it"
    fi
    rm -rf "$1"
    mkdir -p "$1"
    for p in $paths; do
      mkdir -p "$1/$(dirname "$p")"
      cp "$root/$p" "$1/$p"
    done ;;
esac
