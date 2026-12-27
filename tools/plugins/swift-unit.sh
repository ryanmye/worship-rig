#!/usr/bin/env bash
# Lanes PL2 / PL3 / PL7: compile the plugin host's pure Swift with its unit tests (native/apple/tests/plugins/
# main.swift) using swiftc alone (no Xcode project, no app, no WebKit) and run them against the manifest vectors.
# PL7's net broker (RigPluginNet.swift) needs Network.framework only; its tests run a fake server on 127.0.0.1
# (tests/plugins/net.swift). Lane PL8: RigPower.swift's `page` hold (tests/plugins/power.swift), the self-test's CI
# policy (RigSelfTestCI.swift, tests/plugins/selftest-ci.swift), the plugins hold's debounce (RigPluginPageHold.swift,
# tests/plugins/page-hold.swift). Lane REDPL8: the self-test's page stamp (RigSelfTestClock.swift,
# tests/plugins/selftest-clock.swift). Lane PLUGINS21 (2.1): signing, the catalogue and the package check
# (RigPluginSigning.swift, RigPluginCatalog.swift, with RigUpdateInstall.swift's downloader; tests/plugins/signing.swift);
# Lane PLAYNOTES (2.2): the `play` permission and RigPluginPlayPolicy (tests/plugins/play.swift).
# Lane PANELS (2.2): plugin panels and settings.set (RigPluginPanel.swift; tests/plugins/panel.swift and
# panel-vectors.json).
# Lane WINDOW (2.3): a plugin's own window, its rules (RigPluginWindowPolicy.swift; tests/plugins/window.swift).
# Lane SOUNDS (2.3): a plugin's recordings: rules, the file check, the user's copies (RigPluginSoundPolicy.swift;
# tests/plugins/sounds.swift).
# Lane SONGMAKE (2.5): songs of a plugin's own and the instruments there are (RigPluginSongPolicy.swift;
# tests/plugins/songs.swift and songs-vectors.json, which test/unit/plugins/songs.test.mjs runs over the page too).
# Lane SURROUND (2.5): spots, positions and the Surround switch (RigPluginPlayPolicy.swift; tests/plugins/surround.swift
# and surround-vectors.json, which test/unit/plugins/surround.test.mjs runs over the page too).
# Lane CATALOG (2.2): a catalogue entry's `newer` releases and the one this Rig picks (signing.swift, testCatalogNewer).
# Lane PLUGSOUNDS (2.8): the sampled sounds a plugin brings (RigPluginPack.swift; tests/plugins/pack.swift).
# Lane AFTERGLOW (2.9): the `keys` permission and RigPluginKeysPolicy (tests/plugins/keys.swift).
# Lane PLUGAUTO (2.6): plugins that update by themselves (RigPluginAutoUpdate.swift; tests/plugins/autoupdate.swift).
# Lane DELTA (2.14.1): an update downloads only what changed (RigPluginDelta.swift; tests/plugins/delta.swift).
# Lane PAUSEKEY (2.14.3): the Mac's play/pause key and a plugin's picture (RigPluginNowPlayingPolicy.swift;
# tests/plugins/now-playing.swift).
# 2.10: no plugin matter, but the same kind of test: which output the app plays on (RigOutputKeeper.swift;
# tests/plugins/output.swift).
# `plugin-unit --sign-vectors <file>` and `--catalog-e2e …` are run by test/unit/plugins/swift-unit.test.mjs.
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
  "$src/RigPluginImportFS.swift" "$src/RigPluginNetPolicy.swift" "$src/RigPluginNet.swift" "$src/RigPower.swift" \
  "$src/RigSelfTestCI.swift" "$src/RigPluginPageHold.swift" "$src/RigSelfTestClock.swift" \
  "$src/RigPluginSigning.swift" "$src/RigPluginCatalog.swift" "$src/RigUpdateInstall.swift" \
  "$src/RigPluginStateWatch.swift" "$root/native/apple/tests/plugins/state-watch.swift" \
  "$src/RigPluginPlayPolicy.swift" "$root/native/apple/tests/plugins/play.swift" \
  "$root/native/apple/tests/plugins/signing.swift" \
  "$src/RigPluginPanel.swift" "$root/native/apple/tests/plugins/panel.swift" \
  "$src/RigPluginWindowPolicy.swift" "$root/native/apple/tests/plugins/window.swift" \
  "$src/RigPluginSoundPolicy.swift" "$root/native/apple/tests/plugins/sounds.swift" \
  "$src/RigPluginSongPolicy.swift" "$root/native/apple/tests/plugins/songs.swift" \
  "$root/native/apple/tests/plugins/surround.swift" \
  "$src/RigPluginAutoUpdate.swift" "$root/native/apple/tests/plugins/autoupdate.swift" \
  "$src/RigPluginKeysPolicy.swift" "$root/native/apple/tests/plugins/keys.swift" \
  "$src/RigPluginPack.swift" "$root/native/apple/tests/plugins/pack.swift" \
  "$src/RigPluginDelta.swift" "$src/RigRangeFetch.swift" "$root/native/apple/tests/plugins/delta.swift" \
  "$src/RigPluginNowPlayingPolicy.swift" "$root/native/apple/tests/plugins/now-playing.swift" \
  "$src/RigOutputKeeper.swift" "$root/native/apple/tests/plugins/output.swift" \
  "$root/native/apple/tests/plugins/import.swift" "$root/native/apple/tests/plugins/net.swift" \
  "$root/native/apple/tests/plugins/power.swift" "$root/native/apple/tests/plugins/page-hold.swift" \
  "$root/native/apple/tests/plugins/selftest-ci.swift" "$root/native/apple/tests/plugins/selftest-clock.swift" \
  "$root/native/apple/tests/plugins/main.swift"
"$out/plugin-unit" "$root/native/apple/tests/plugins/manifest-vectors.json" "$out"
