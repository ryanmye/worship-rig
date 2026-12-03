#!/usr/bin/env bash
# Lanes PL2 / PL3: compile the plugin host's pure Swift with its unit tests (native/apple/tests/plugins/main.swift) using
# swiftc alone (no Xcode project, no app, no WebKit) and run them against the manifest vectors.
#   bash tools/plugins/swift-unit.sh [--out <dir>]     → exit 0 when every test passed (leaves <dir>/plugin-unit,
#                                                        which manifest-schema.test.mjs runs with --classify)
# test/unit/plugins/swift-unit.test.mjs runs it on a Mac (skipped where there is no swiftc).
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd -P)"
out=""
if [ "${1:-}" = "--out" ] && [ -n "${2:-}" ]; then out="$2"; fi
if [ -z "$out" ]; then
  out="$(mktemp -d "${TMPDIR:-/tmp}/rig-plugin-unit.XXXXXX")"
  trap 'rm -rf "${out:?}"' EXIT # a directory of our own: gone when we are
fi
mkdir -p "$out"
src="$root/native/apple/Sources/Shared"
swiftc=(xcrun swiftc)
command -v xcrun > /dev/null 2>&1 || swiftc=(swiftc)
"${swiftc[@]}" -swift-version 5 -Onone -o "$out/plugin-unit" \
  "$src/RigPluginManifest.swift" "$src/RigPluginPolicy.swift" "$src/RigPluginFiles.swift" "$src/RigPluginStore.swift" \
  "$src/RigPluginDiag.swift" "$src/RigPluginGrants.swift" "$src/RigPluginImportPolicy.swift" \
  "$src/RigPluginImportFS.swift" \
  "$root/native/apple/tests/plugins/import.swift" "$root/native/apple/tests/plugins/main.swift"
"$out/plugin-unit" "$root/native/apple/tests/plugins/manifest-vectors.json" "$out"
