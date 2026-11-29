# LANE N4: My Pads (native)

Brief: native/docs/lanes/NATIVE-GAPS.md "### N4: My Pads" and row 1a pads (line ~96).
Base: origin/v2-native c4ca7442, rebased onto fa64ad9f (2026-11-29).

## Checklist
- [x] hostkit rig_hostkit_list_pads (walkPads parity) + ctest (hostkit-pads, hostkit-core round trip,
      pads-parity.test.mjs)
- [x] RigPads.swift (Mac NSOpenPanel + UserDefaults; iPad bookmark) + shell script 55-pads.js
- [x] JS gates isElectron -> member presence (N0 had moved them; attachPads takes {name,path})
- [x] padFolder.kind decision + D11 check: D53 (kind 'electron' kept; Mac-only rig.usePadFolder adopts a found
      block folder; iPad skips) -- number to be claimed on the thread by the orchestrator
- [x] getInfo.padsRoot
- [x] tests: unit/native-shell/pads.test.mjs, phase2 native-shell "My Pads", migration-1x "D53", devhost --pads e2e
      (unit/hostkit/pads-devhost.test.mjs), self-test `pads` / `pads-note`
- [x] CONTRACT_CHANGES "N4: My Pads (native)", MAC_CHECK step 4 item 27 + step 5 bullet + self-test rows,
      NATIVE-GAPS status
- [ ] gates: JS (shell-unit, native-shell, migration-1x, settings, unit, ui-v6, ui-v6-edit) via gates.mjs
- [ ] gates: native base render (scratch/n4/base.sh), g++ / clang++-20 / ASan full ctest + 117 cmp
      (scratch/n4/native-gate.sh)
- [ ] final rebase, report

## Next step
Run the gates one at a time (logs in /home/claude/scratch/n4/, gates.mjs logs in the git dir).
