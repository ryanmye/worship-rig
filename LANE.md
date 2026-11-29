# LANE KBD3: D50 follow-up, shared note on an Any layer

Ryan (2026-11-29, on kbd2-skeptic O1 / question 2: "potentially this could be annoying"): with a pedal on each keyboard and the same note held on both on an Any layer, the note must keep sounding while EITHER keyboard still holds it (its key down, or its own pedal down per the D50 rule). Today the keyboard released last decides.
Base: origin/v2-native 964ac3d6.

## Checklist
- [x] core change (native/core model/perform, where D50 lives)
- [x] unit.kbd cases: both orders, pedal A/B, filters off/on, panic, unplug
- [x] web-engine path unchanged / bit-identical with no filters; fixtures 117 cmp
- [x] DECISIONS D50 amendment line, CONTRACT_CHANGES, MAC_CHECK item 20 line
- [x] gates

## kbd3-skeptic (review in progress)
Brief: adversarial review of KBD3 (D50 amendment) + core3 answer bound; report native/docs/reviews/kbd3-skeptic.md.
- [ ] g++ Release full ctest (build in /home/claude/scratch/kbd3-skeptic/build-gxx)
- [ ] reference-model fuzz (unit.kbd-fuzz "kbd3-skeptic: ... reference model"), many seeds
- [ ] mutation: model catches the KBD2 rule
- [ ] directed cases (rename, first CC64 mid-hold, 3 keyboards, re-strike while pedal-held, voice limit)
- [ ] own base render of 8cde90d2 + fixtures cmp (g++, clang)
- [ ] clang++-20 -Werror, ASan+UBSan ctest
- [ ] core3 mutation (prebuild adoption off / inline build), core3 5x
- [ ] JS shell-unit, unit, native-midi
- [ ] report
Findings so far: (none yet)
