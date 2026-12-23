#!/usr/bin/env bash
# Run the core's rig_tests (doctest) on a shared CI machine and say what failed (release-intel.yml).
#   bash tools/mac/rig-tests.sh <rig_tests> <log file> [doctest filters...]
# The whole output goes to the log file; every failing case is printed in full. Each failing case then runs twice more by
# itself (also logged and printed): one that fails again fails this script; one that passes both times lost a race with a busy
# machine and is a ::warning::. A crash or a failure with no case to name always fails. Bash 3.2 and BSD awk (macOS).
set -uo pipefail
[ $# -ge 2 ] || { echo "usage: rig-tests.sh <rig_tests> <log> [filters...]" >&2; exit 2; }
bin="$1"; log="$2"; shift 2

# the blocks between doctest's ===== lines that hold a failure
failing() {
  awk '/^={70,}$/ { if (bad) printf "%s", b; b = ""; bad = 0 }
       { b = b $0 "\n"; if ($0 ~ /(FATAL )?ERROR: /) bad = 1 }
       END { if (bad) printf "%s", b }' "$1"
}

rc=0
"$bin" "$@" > "$log" 2>&1 || rc=$?
grep -E '^\[doctest\] (test cases|assertions|Status)' "$log" || true
[ "$rc" -ne 0 ] || exit 0

failing "$log"
names="$(failing "$log" | sed -n 's/^TEST CASE:  //p' | sort -u)"
if [ "$rc" -gt 128 ] || [ -z "$names" ] || ! grep -q '^\[doctest\] Status: FAILURE' "$log"; then
  tail -n 40 "$log"
  echo "::error title=core tests::rig_tests ended with $rc and names no failing case (see the log)"
  exit 1
fi

real=0
while IFS= read -r name; do
  # doctest's filters: a comma separates, a backslash escapes it; * is a wildcard on both ends (long names are cut there)
  filter="$(printf '%s' "$name" | sed 's/,/\\,/g')"
  again=0
  for try in 1 2; do
    out="$log.again"
    trc=0  # RIG_COMBO_NOSHRINK: the first run already cut the failing player down to its few acts (minutes)
    RIG_COMBO_NOSHRINK=1 "$bin" -tc="$filter" > "$out" 2>&1 || trc=$?
    { echo "---- again ($try): $name"; cat "$out"; } >> "$log"
    # a filter that finds nothing is no pass
    grep -qE '^\[doctest\] test cases: +[1-9]' "$out" || trc=99
    if [ "$trc" -ne 0 ]; then again=$((again + 1)); failing "$out"; fi
    rm -f "$out"
  done
  if [ "$again" -gt 0 ]; then
    real=$((real + 1))
    echo "::error title=core tests::failed, and again $again of 2 times by itself: $name"
  else
    echo "::warning title=core tests::failed once and passed twice by itself (timing on this machine?): $name"
  fi
done <<< "$names"
[ "$real" -eq 0 ]
