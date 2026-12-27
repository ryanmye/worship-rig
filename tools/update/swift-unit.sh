#!/usr/bin/env bash
# AUTOUPDATE (2.0.2): compile the installer's pure Swift (native/apple/Sources/Shared/RigUpdateInstall.swift) with its
# unit tests (native/apple/tests/update/main.swift) using swiftc alone (no Xcode project, no app) and run them.
# Lane DELTA (2.14.2): only what changed is downloaded (RigUpdateDelta.swift, RigRangeFetch.swift; tests/update/delta.swift).
#   bash tools/update/swift-unit.sh [--out <dir>]   → exit 0 when every test passed (leaves <dir>/update-unit, which
#                                                    test/unit/native-shell/update-install.test.mjs runs with
#                                                    --print-helper for the shell test)
# test/unit/native-shell/update-install.test.mjs runs it on a Mac (skipped where there is no swiftc).
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd -P)"
out=""
if [ "${1:-}" = "--out" ] && [ -n "${2:-}" ]; then out="$2"; fi
if [ -z "$out" ]; then
  out="$(mktemp -d "${TMPDIR:-/tmp}/rig-update-unit.XXXXXX")"
  trap 'rm -rf "${out:?}"' EXIT
fi
mkdir -p "$out"
swiftc=(xcrun swiftc)
command -v xcrun > /dev/null 2>&1 || swiftc=(swiftc)
"${swiftc[@]}" -swift-version 5 -Onone -o "$out/update-unit" \
  "$root/native/apple/Sources/Shared/RigUpdateInstall.swift" "$root/native/apple/Sources/Shared/RigUpdateDelta.swift" \
  "$root/native/apple/Sources/Shared/RigRangeFetch.swift" "$root/native/apple/tests/update/delta.swift" \
  "$root/native/apple/tests/update/main.swift"
"$out/update-unit" "$out"
