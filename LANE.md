# LANE KBD3: D50 follow-up, shared note on an Any layer

Ryan (2026-11-29, on kbd2-skeptic O1 / question 2: "potentially this could be annoying"): with a pedal on each keyboard and the same note held on both on an Any layer, the note must keep sounding while EITHER keyboard still holds it (its key down, or its own pedal down per the D50 rule). Today the keyboard released last decides.
Base: origin/v2-native 964ac3d6.

## Checklist
- [x] core change (native/core model/perform, where D50 lives)
- [x] unit.kbd cases: both orders, pedal A/B, filters off/on, panic, unplug
- [x] web-engine path unchanged / bit-identical with no filters; fixtures 117 cmp
- [x] DECISIONS D50 amendment line, CONTRACT_CHANGES, MAC_CHECK item 20 line
- [x] gates

## kbd3-skeptic (done, wrap-up requested; report native/docs/reviews/kbd3-skeptic.md)
- [x] g++ Release / clang++-20 full ctest on the rebased tree (122/122 each); fixtures cmp 117/117 both
- [x] reference-model fuzz, 2000 seeds; mutation: the KBD2 rule fails it
- [x] directed cases (F1; mono + pedalHold with three keyboards)
- [x] core3 mutations M1-M3, core3 5x
- [ ] ASan + UBSan ctest (stopped for the wrap-up)
- [ ] JS shell-unit, unit, native-midi (no JS in the lane)
Findings: F1 fixed (pedal lifted and re-pressed while unrouted); O1-O5 in the report. No blocker.
