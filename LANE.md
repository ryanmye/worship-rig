# LANE MONO: mono line after a stolen voice (T14, back in 2.0)

Ryan 2026-12-02: yes, fix for 2.0 (E2-skeptic "for Ryan" item 1; BACKLOG 2.0.x line ~101; E2-triage T14 row).
Base: origin/v2-native edbead5c.

## Checklist
- [x] reproduce in core (unit test): mono instrument, held note stolen by the voice limit, next legato note plays nothing
      (unit.perform "MONO: ..." x2 fail with the pre-MONO perform.cpp: slot 0 peak 0; log
      /home/claude/scratch/mono/repro-prefix.log)
- [x] match the web engine (golden oracle) behaviour exactly; fixture for it (mono-stolen-voice; web: retrigger, no
      glide from the stolen pitch, the struck voice glides back)
- [x] fix; 117 fixtures byte-identical (cmp vs edbead5c g++ base renders) + new fixture matches web (3.91e-7, exact)
- [x] BACKLOG/E2-triage moved back, CONTRACT_CHANGES "MONO", INTERFACE_LOG MONO-1..5, MAC_CHECK 20a
- [x] gates: g++ ctest 123/123; clang++-20 -Werror 123/123 (0 warnings); ASan+UBSan 123/123 (core3 tick-gap bound
      failed twice under another lane's load, passed alone); fixtures 117/117 cmp-identical to base, 118 g++ = clang;
      JS shell-unit 498/498, unit 1169/0/20; build dirs deleted; rebased onto origin/v2-native f8ac9111 (docs only)
- [x] release notes: the mono gap is off "Known gaps"

## Findings
- Cause: Perform::monoSwitch sent LegatoTo whenever the line had a current note; the instrument had no voice of
  `from` (Killed by the D4 limit / the cap) and did nothing. JS glides only a voice still 'held'.
- Fix: LegatoTo sub kLegatoOrStrike; the graph strikes NoteOn(to, vel, level) when Instrument::holdsVoice(from) is
  false (audio thread, at the frame), then applies the D4 limit.
- Golden harness: JS has no D4 limit, so the fixture steals with the per-instrument cap (web 16); the native run
  gets the web caps through the test-only bridge op `__webPolyphony` (fixture setup.webPolyphony).

## Scratch
/home/claude/scratch/mono: base-renders (117, edbead5c g++), gxx-renders, prefix-render, logs.

## Skeptic (2026-12-02)
- [x] native/docs/reviews/mono-skeptic.md: MERGE. Fixes: promote.mjs tier summary (manifest tiers, README table),
      MAC_CHECK 20a labels, two unit tests. Gates rerun: g++ / clang-20 -Werror / ASan+UBSan, fixtures cmp, JS.
