# V6DOCS (D64 docs): skeptic review, rounds 1 and 2

Reviewed the `lane-v6docs` working tree on 708eddff, MacBook, 2026-12-07. Round 1: MERGE AFTER FIXES. All 7 findings
were fixed. Round 2: **MERGE**. Its one nit (the release notes' Chord charts line) was applied before the commit.
Reworded for length; the findings and their file:line evidence are unchanged.

## Round 1: MERGE AFTER FIXES

**Passed:**
- **Paths:** every path the diff adds exists in the v6 code:
  - Perform layout › Perform › Chord charts / Tapping a song (`v6/settings.js:312-317`);
  - MIDI Learn and Learn on Perform (`v6/settings.js:31,227`);
  - Open Song bank… (`v6/settings.js:331`);
  - Range › Played from (`v6/edit/instrument.js:47,607`);
  - Change instrument, Favorites and Recent (`v6/edit/chooser.js`);
  - Save snapshot (`v6/dialogs.js:219`).
- **Removed sentences:** each one held a fact that was true only of the classic screens.
- **Anchors and HTML:** `#the-new-layout` matches its heading, and no `#the-new-layout-preview` is left. The site HTML
  is well formed.
- **Append-only:** `DECISIONS.md` and `MAC_CHECK.md` only gain lines at the end, and `RELEASE-CHECKLIST-2.0.md` gains
  one inserted line.
- **Rules:** no added line is over 120 characters. The appended MAC_CHECK section doesn't mention item 40, item 42,
  19b or the self-test timing. No personal details or converted-instrument names appear. D64 matches CONTRACT_CHANGES
  "V6ONLY (D64)" and is dated 2026-12-06 everywhere.

**Findings:**
1. **Medium:** site:256 still had the classic "Settings › Look › Perform view › Tapping a song".
2. **Medium:** README:305 still had the classic Song bank path. It now says **Open Song bank…**
   (`v6/settings.js:325-334`).
3. **Medium:** lines the diff hadn't touched still pointed at classic Edit paths:
   - "Edit › Slots";
   - "Edit → Song → Scenes";
   - "Edit → Song → Click";
   - "Response";
   - "Edit → Songs" for export.

   Each was reworded to its v6 path.
4. **Low:** "Perform has a Chart button" became "Perform's sidebar has a Chart tab" (`v6/sidebar/sidebar.js:11`).
5. **Low:** two gaps in the appended MAC_CHECK section: item 33's Settings path, and item 41's wording.
6. **Low:** in the release notes, a bold path ran through a full stop. It now ends with a colon and is reflowed.
7. **Low, note only:** the site's theme gallery and screenshots show the classic Perform. A note now says so, and
   retaking the images is out of scope.

## Round 2: MERGE

Every new path was checked against `app/js/views/v6/`:
- **Slots:** "+ Add instrument" (`v6/strips-row.js:28`) and the strip's ⋯ › Remove (`v6/strip.js:147`).
- **Click:**
  - the header Time box sets only the time signature (`v6/edit/edit.js:309,324-326`);
  - count-in and level stay in Edit › Song, which the sidebar's **Count-in & level…** opens
    (`v6/sidebar/metronome.js:106-108,168`).
- **Scenes:** **+ Save** (`v6/snapshots.js:73`) and **Own levels** (`v6/snapshots.js:55`). Quick › This song › Save as
  scene is shared (`v6/left.js:3`).
- **Touch:** Light, Normal, Heavy, Fixed and Own (`v6/edit/instrument.js:49,60-64`).
- **Export:** Settings › Library & Backup › Export library / Import… (`views/settings.js:1816-1817`, reused by v6).
- **Chart:** `settings.chartView` hides the sidebar Chart module and Edit's Chart button (`v6/sidebar/notes.js:56`,
  `v6/edit/edit.js:331`).

The hard rules were checked again: append-only, every changed line within 120 characters, and the public-repo rules.

**Nit (Low):** the release notes' Chord charts line should match the README ("the Chart tab and Edit's Chart button").
Applied.
