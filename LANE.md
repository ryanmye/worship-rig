# LANE N4: My Pads (native)

Brief: native/docs/lanes/NATIVE-GAPS.md "### N4: My Pads" and row 1a pads (line ~96).
Base: origin/v2-native c4ca7442.

## Checklist
- [x] hostkit rig_hostkit_list_pads (walkPads parity) + ctest (hostkit-pads, hostkit-core round trip, pads-parity.test.mjs)
- [x] RigPads.swift (Mac NSOpenPanel + UserDefaults; iPad bookmark) + shell script 55-pads.js
- [x] JS gates isElectron -> member presence (N0 had moved them; attachPads takes {name,path})
- [x] padFolder.kind decision + D11 check (kind electron kept; Mac usePadFolder adopt) -> D53 text pending
- [x] getInfo.padsRoot
- [ ] tests (node gates, devhost --pads, self-test RIG_PADS_DIR)
- [ ] CONTRACT_CHANGES, MAC_CHECK item, gates
