# LANE N4: My Pads (native)

Brief: native/docs/lanes/NATIVE-GAPS.md "### N4: My Pads" and row 1a pads (line ~96).
Base: origin/v2-native c4ca7442, rebased onto fa64ad9f (2026-11-29).

## Checklist
- [x] hostkit rig_hostkit_list_pads (walkPads parity) + ctest (hostkit-pads, hostkit-core round trip,
      pads-parity.test.mjs)
- [x] RigPads.swift (Mac NSOpenPanel + UserDefaults; iPad bookmark) + shell script 55-pads.js
- [x] JS gates isElectron -> member presence (N0 had moved them; attachPads takes {name,path})
- [x] padFolder.kind decision + D11 check: D54 (kind 'electron' kept; Mac-only rig.usePadFolder adopts a found
      block folder; iPad skips) -- number to be claimed on the thread by the orchestrator
- [x] getInfo.padsRoot
- [x] tests: unit/native-shell/pads.test.mjs, phase2 native-shell "My Pads", migration-1x "D54", devhost --pads e2e
      (unit/hostkit/pads-devhost.test.mjs), self-test `pads` / `pads-note`
- [x] CONTRACT_CHANGES "N4: My Pads (native)", MAC_CHECK step 4 item 27 + step 5 bullet + self-test rows,
      NATIVE-GAPS status
- [x] gates: JS (shell-unit, native-shell, migration-1x, settings, unit, ui-v6, ui-v6-edit) via gates.mjs
- [x] gates: native base render (scratch/n4/base.sh), g++ / clang++-20 / ASan full ctest + 117 cmp
      (scratch/n4/native-gate.sh)
- [x] final rebase onto bb399738 (docs-only overlap: CONTRACT_CHANGES, MAC_CHECK; both sides kept), report

## Gate results
- JS (on the fa64ad9f rebase): shell-unit PASS; native-shell PASS 46/46; migration-1x PASS 116 (after the browser
  fake got RigPads' methods); settings 134/134; unit 1068 pass 0 fail 37 skip; ui-v6 97/98 and ui-v6-edit 50/51 in
  the full suites, the one failure each = flag-off purity "DOM shape" at select[setting-midi-clock] > option (flips
  direction between runs; the purity tests alone pass 2/2 each): a load / timing flake (Chrome paths unchanged).
- native (on the 29cd4709 rebase, tip e58cec07): base 29cd4709 rendered 117 (identical to the fa64ad9f base);
  g++ Release cmp 117 / 0 differ, ctest 121/121 (13 golden skips counted as passed); ASan+UBSan ctest 121/121;
  clang++-20 (-Werror, 0 warnings) cmp 117 / 0 differ, ctest 119/120 on fa64 tree with unit.core3 the only failure
  (gap 64 ms > 50 under load 5; quiet rerun passes), then on the tip: build clean, ctest -R hostkit 31/31.
- pads-devhost e2e (RIG_DEVHOST): pass; meter synth-in-D 0.106, files-in-D 0.0006, files-in-C 0.421.
- After the final rebase onto 964ac3d6: D53 was taken by the remote lane, so this lane's decision is D54.

## Next step
Done: hand back (report below in the final message).

## Skeptic (n4-skeptic, 2026-11-29)
Rebased onto bc64702b (clean). Own base render bb399738 (the builder's was 29cd4709; perform.cpp changed since).
- [x] hostkit read vs walkPads; extended parity trees (links, exact caps, unicode, huge names, PATH_MAX, non-root
      permissions, churn): 7/7 as root and as uid 65534
- [x] Swift read; fixes S1 (iPad scope balance), S2 (usePadFolder NUL / length), S3 (pads-note 1 s fade),
      S4 (packs failure -> pads); watch list W1-W9
- [x] D54: adopt only for an unset + untouched padFolder (test added); router guard covers it
- [x] g++ cmp 117/0, ctest 121/121; clang++-20 0 warnings, cmp 117/0, ctest 121/121
- [x] ASan+UBSan ctest 121/121, 0 reports
- [x] JS gates (ui-v6 97/98: the known purity race, also on a base control)
- [x] rebased onto cd45bceb (logs only; hostkit ctest 32/32)
- [x] report native/docs/reviews/n4-skeptic.md
Findings / questions: Q1 Forget does not clear the shell's folder (also 1.x); Q2 Settings' import of another Mac's
backup can adopt its folder; O3 a block at / walks a capped tree while D11 waits; O6 fs_node vs Node on DT_UNKNOWN.
