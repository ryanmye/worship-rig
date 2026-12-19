# Switch-on review B: full remote (functional completeness, UX, Mac integration)

Reviewer: switch-on reviewer B, 2026-11-29. REMOTE-FULL §9 step 11, the second of the two final reviews before Ryan
turns on "Full remote (beta)" and tries it on his iPhone and laptop. Tree: origin/v2-native at f0f21af, worktree
`/home/claude/wt-review-b`. Reviewer A covers security.

Method:
- Read REMOTE-FULL §2–§4, every Status block and D52; DECISIONS D49, D52 and D53; the views and Mac skeptic reviews;
  every "Full remote" section of CONTRACT_CHANGES; and MAC_CHECK item 19.
- Built `rig-remote-dev` from this tree.
- Ran the remote-full e2e suite: **41/41 PASS** (`/home/claude/scratch/switchon-b/suite.log`).
- Walked the flows in Playwright Chromium against `rig-remote-dev --v2 --static app`:
  - an iPhone Pro Max portrait profile (430 × 932, touch, DPR 3, iOS Safari UA);
  - landscape (932 × 430);
  - a laptop (1440 × 900).
- The walk scripts live in `/home/claude/scratch/switchon-b/` (scratch, not committed):
  - `walk.mjs` and `lib.mjs`;
  - `fake-mac-sl.mjs`, the suite's fake Mac with remote-host's `screenLocked` wired the way remote-mac.js wires it;
  - the probes `probe-keys.mjs` and `probe-v2off.mjs`.
- The walk's own log is `walk.log`, and its notes are in `walk-notes.json`.
- WebKit could not be installed here (the download is refused), so **nothing was run in Safari**. See S8.

## Verdict: OK-AFTER-FIXES

The core flows work end to end. With the fixes below, Ryan can switch it on:
- pairing from the QR link;
- full access through the pick-from-three card;
- Next, faders and Revert;
- Edit down to an EQ band, both from the numeric field and by dragging a point on the curve;
- charts and notes;
- Lock and the screen lock, for Control and for Full access;
- the whole D52 helper flow: a phone-shown pairing code, a phone approval with "Charts & notes only" ticked by
  default, the held edit, Show now, Keep, then applied at the song's end;
- Remove and Forget all;
- a Wi-Fi drop: back in 1.3 s, and in 5.5 s after a 40 s outage, still Full access;
- a Mac update, where the page reloads into the new build.

PANIC was in the viewport and on top in every module, layout and state I tried: 92 × 46 on phones, 92 × 44 in landscape,
104 × 46 on the laptop. There were no console errors and no HTTP ≥ 400 apart from the ERR_INTERNET_DISCONNECTED lines the
offline test causes.

Fix before switch-on: **B1**, the tier badge, which is the first tap of the first flow. Then preferably S1–S4, which are
all small. S5 is a decision for Ryan, and S8 is the reason MAC_CHECK item 19 must begin on the iPhone itself.

## Findings

### Blockers

**B1. Tapping the "Control" / "Full access" badge does nothing, and every "full access" hint points at the Mac with
no way to ask.** CONFIRMED.
- Code:
  - `app/remote/full/shell.js:113`: the badge dispatches `rf-module` on `root`, which is `#app`
    (`main.js:273`).
  - `app/remote/full/layout.js:310`: the listener sits on `shell.el`, the `.rf` child. An event dispatched on a parent
    never reaches a child, so 0 events arrive (`probe-keys.mjs`: "rf-module events seen on .rf after a badge click: 0").
  - The suite never taps the badge. It calls `layout.select('device')`.
- Scenario: Ryan pairs from the QR and lands on Play as Control. He taps Edit and reads "Ask at the Mac for full access
  to edit." (`layout.js:253`; the same text is in `views.js:131,150`, `panels.js:40` and `shell.js:15`). At the Mac,
  "Make trusted" is greyed with "On the phone, ask for full access first". The only way to ask is More › Device, and
  nothing says so.
  - Shots: `02-…`, `03-control-taps-edit-430.png`, `04-device-panel-control-430.png`.
- Fix:
  - Dispatch on `el`, or call a `ctx.onModule` callback.
  - Make the hints actionable. Since D52 a phone can approve too, so say "Ask for full access" with a button, or toast
    "Ask for access in Device" and open it.
  - Add an e2e case that taps `rf-tier`.

### Should fix

**S1. The phone's approval card shows a literal "null".** CONFIRMED.
- Code: `app/remote/full/shell.js:324-325`. `approvals.replaceChildren(..., approveMsg ? h(...) : null)`.
  `replaceChildren` turns `null` into the text "null". `h()` filters falsy children; `replaceChildren` doesn't.
- Scenario: every request card Ryan sees mid-service ends with "null" (`24-trusted-request-card-430.png`).
- Fix: `...[…].filter(Boolean)`, and assert the card's text in the D52 e2e.

**S2. The Mac's "Charts & notes only" (the pick card) has no visible pressed state.** CONFIRMED by code and CSS.
- Code:
  - `app/js/views/settings-remote.js:421` sets only `aria-pressed` on an `.ed-btn`.
  - No stylesheet or theme styles `.ed-btn[aria-pressed]`. Only `.ed-btn.on` exists (`styles-settings.css:23`). The
    label never changes either.
- Scenario: Ryan presses it and sees no change, so he presses again, which turns it off. He then picks the number and
  grants **full access** while believing he granted charts only. He only finds out from the result line or the row.
- Fix: toggle `.on` (or style `[aria-pressed="true"]`), make it a checkbox like the phone's, and say the grant on the
  card ("Picking the number gives: Charts & notes").

**S3. Switching Full remote off strands a phone on a bare "not found" page.** CONFIRMED.
- Code: `app/remote/full/main.js:167`. After the restart without v2, the page's build probe gets a 404 for `boot.js`,
  so `buildChanged()` runs `location.reload()` (`:139`). The v1-only server answers `/full/` with 404 "not found"
  (9 bytes).
- Scenario: Ryan flips the beta switch off with his phone open on the page. The phone shows "not found", and reloading
  doesn't help. Only typing the address or scanning the QR again recovers.
  - `probe-v2off.mjs`, `70-full-page-after-v2-off.png`, `71-…`.
- Fix, either of:
  - in C++ with v2 off, answer `/full/` (and `/basic/`) with a 302 to `/`;
  - in the page, on a 404 probe whose welcome never came, `location.replace('/')` instead of reloading.

**S4. Below full access, the chart's "Add a chart…" button is live-looking and dead.** CONFIRMED.
- Code: `layout.js` `CONTROL_ONLY_HIDDEN` hides `v6-chart-add`. The panel's header button `v6-chart-edit` reads "Add a
  chart…" when the song has none (`views/v6/chart/panel.js:177`).
- Scenario:
  - On Control, a tap does nothing, with no toast (`22b-control-taps-add-chart-430.png`).
  - On Charts & notes under Perform Lock it is disabled, with no reason given (`32-guest-under-lock-430.png`).
- This is the button a mid-service helper will try first.
- Fix: hide `v6-chart-edit` for Control as well. For a locked charts device, show "The Mac is locked" on tap.

**S5 (Ryan's call). The D52 helper can't fix a chart while the Mac is in Perform Lock, and the screen lock behaves
differently.** CONFIRMED.
- D52's "(mine, tier 2): under either Lock it is Control" makes the use case fail whenever Ryan keeps Perform Lock on
  during the service.
- Under Perform Lock:
  - the charts device's views see `performLock` (`remote-store.js:221`);
  - Edit chart is disabled;
  - the notes box is read-only.
- Under the screen lock alone (the views see no Lock):
  - the editor opens and takes a whole chart;
  - Save is refused "Not saved: the Mac is locked (PANIC only)";
  - the message line under the text box is clipped to a sliver (`33-guest-save-under-screenlock-430.png`);
  - Save stays off.
- A chart edit makes no sound, and on the playing song it is already held. So letting the charts level write charts
  and notes under Lock costs little. That would change only `remote_v2` `gate`, `remote-ops` `tierError` and this
  overlay.
- Ask Ryan. Either way:
  - make the two locks consistent (no editor that can't save);
  - unclip the dialog's message.

**S6. With the default device names, every request reads "iPhone #3 · 127.0.0.1 asks for Full access."** CONFIRMED.
- Code: the pairing card asks for no name. Settings › "Name at the Mac" applies "after the next connection".
- Scenario: Ryan approving a helper from his phone or from the Mac sees "iPhone", "iPhone #2", "iPhone #3"
  (`24-…`, Mac `walk.log` "Settings card for d3").
  - The check number still ties the request to the right phone, so this is not a security issue.
  - But the Devices list, "Allowed by …", "Edited from …" and the revocation toasts are all unreadable.
- Fix: an optional "Your name" field on the pairing card (sent with the first hello). The approver message (`shell.js:282`
  "Allowed iPhone #3.") should also say what was granted ("…: Charts & notes").

**S7. The Mac's request banner always says "asks for full access".** CONFIRMED by reading.
- Code: `app/js/remote-mac.js:179`. A D52 charts request is announced as a full-access request.
- Also stale, since D52 (CONFIRMED by reading):
  - `REMOTE_HINT` ("Nothing else"), `FULL_REMOTE_HINT` (`settings-remote.js:22,30`). Neither mentions Charts & notes or
    phone approval.
  - The phone's "The request for full access ended." for a charts request (`shell.js:614`).
  - The aria-label "Requests for full access" (`settings-remote.js:284`).
- Fix: use `scopeWords(r.scope)` in the banner, plus a hint line per level.

**S8. The full page has never run in WebKit.** CONFIRMED (environment).
- The suite's WebKit project is skipped on this box. Playwright's WebKit download was refused here too. The Safari 17.5
  lint is a parse and API check only.
- Unchecked items that only Safari can settle:
  - views review N9 (the iOS keyboard shifting the fixed header, and PANIC with it);
  - N8 (⌘L, ⌘E and ⌘. reserved by Safari);
  - `isMobile` touch behaviour, and the `inputmode`/`autocomplete="one-time-code"` code field.
- Fix: MAC_CHECK item 19 starts on the iPhone (step 1 below). Run the suite's WebKit project on the Mac once
  (`npx playwright install webkit`) before Sunday.

### Nits

- **N1** The laptop's on-screen keyboard and the wheel are drawn, and touching them does nothing. No message is sent
  and no toast appears (`probe-keys.mjs`, `53-laptop-after-key-wheel.png`). §3.1 and §3.2 say "no". Hide `.v6-kb` and
  the wheel column on the remote (`MAC_ONLY_HIDDEN`), or show "plays at the Mac only". CONFIRMED.
- **N2** The wheel readout and the Fade out state are never mirrored. The engine stub answers `faded: false` and a
  wheel at rest (`remote-engine.js:48-49`), so Fade out on the remote never turns into "Faded — play to resume" while
  the Mac is faded. Snapshot tweaks are not in the ctl either (page core notes). PLAUSIBLE: read only, not run against
  a fading Mac.
- **N3** Phone Edit's floating More… / Fewer covers the EQ curve's right-hand (high-shelf) point while the curve is on
  screen (`12-edit-eq-430.png`). Dock it in the Edit header, or give the curve's card a right margin. CONFIRMED.
- **N4** Touch targets under 44 px: CONFIRMED.
  - Phone:
    - the strip names `v6-who-*` (128 × 24);
    - Edit's sentence words (24 px, the v6 view's own);
    - Brightness / Warmth / Fade-in ranges (28 px tall);
    - the "Basic page" link (68 × 17);
    - the approval checkbox (13 × 13; its label is 157 × 44 and tappable, so it is fine).
  - Landscape: "Key C … Open Easy Transpose" is 22 px wide.
  - Laptop: the tier badge is 93 × 32 (fine with a mouse).
- **N5** In landscape (932 × 430) any strip above the stage pushes the strips' faders almost off screen (`40-land932-play.png`).
  The strips are a phone at a music stand's main controls. Those strips are the banner, the approvals card and the held
  line (about 300 px on its own).
  - Fix: put the banner / requests / held line in an overlay in landscape, or collapse them to one line with "Show".
  - PLAUSIBLE for the held line and requests: seen with the banner, and their height measured in portrait.
- **N6** After a Mac update or restart the reloaded page shows the pairing card with no reason ("The Mac restarted:
  enter its new code") and an empty code box (`61-after-update-430.png`). This is the expected path for "trust is never
  saved". The reason is lost because the token is cleared before the reload. Keep the end reason in sessionStorage
  across the reload. CONFIRMED.
- **N7** Wrong pick at the Mac: the phone says "The request for full access ended." and only on asking again "…ask again
  in 29 seconds" (`06-after-wrong-pick-430.png`). Say "Not allowed: the Mac picked another number. You can ask again in
  30 s" at once. CONFIRMED.
- **N8** The e2e fake Mac never gives remote-host `screenLocked` (`test/phase2/remote-full/fake-mac.mjs`
  `createRemoteHost`), so no e2e case shows the page's "Mac screen locked · PANIC only" header. With it wired as
  remote-mac.js does, it shows correctly, and trusted Next works under the screen lock (`19-…`, `20-…`). Add the option
  to fake-mac.mjs and one case. CONFIRMED.
- **N9** The "Chart updated" chip on the Mac is `position: fixed` at the top centre over Perform (`styles.css:1197`).
  It may cover the v6 song bar (name, key) while it shows. PLAUSIBLE: not rendered on a Mac here. Item 19 step 9 checks
  it.

### Checked and fine

- **The basic page with v2 off is unchanged.** `rig-remote-dev` without `--v2` serves `/` byte-identical to
  `app/remote/index.html`, and `/basic/`, `/full/` and `/detect.html` are 404. With v2 on, `/basic/` is byte-identical
  and `/` is the 1 721-byte detector.
  - Since D34 the basic page changed only by cf543c4's extra `too-many-phones` sentence, which only a v2 server sends.
  - Self-test `remote-v2-static` checks `/` going back to the basic page after Full remote off.
- **Switching on → off → on is clean on the Mac side:**
  - RigBus restarts the server;
  - pairings and trust end;
  - the power reason is held (self-test `remote-v2-power`);
  - Settings hides the lists.
- **The phone side is clean, except S3:** with v2 on again, a reload of `/full/` shows the pairing card. (A tab that
  stayed on the basic page `/` re-pairs the basic page from a same-document `#p=` link, which is expected.)
- **Re-pair every time (D49):**
  - after Forget all, the pages are blocked and never auto-pair;
  - after a reload, Remove still blocks;
  - after a Mac restart or update, the page must pair and ask again.
- **Meters and spectrum:** covered by the suite (step 9 case). In the walk the fake engine is silent, so the bars were
  at the floor.

## Inventory (§3), row by row

Key:
- **E2E**: a remote-full suite case or this walk drove it through the remote end to end.
- **BUILT**: in the mounted v6 view or the remote's own code, with unit tests at most.
- **HIDDEN**: a "no" row hidden on the remote, as designed.
- **MISSING** / **PARTIAL**: not there, or only partly there.

### §3.1 Perform stage

| feature | tier | status | note |
|---|---|---|---|
| Song name, key, tempo, loading | read | E2E | play bar "n / 19", song bar |
| Previous / Next | control | E2E | play bar, Device, ⌘← / ⌘→; "loading…" while switching |
| Pick / Cue / Go / clear cue | trusted | BUILT | setlist row; not driven end to end |
| Song menu: rename, duplicate, add to set, export | trusted | BUILT | v6 song-menu over remote-store helpers; export not tried |
| Play-in / transpose / Sing it in | trusted | BUILT | transpose hidden for Control (S2 of the views review) |
| Space chip | trusted | BUILT | |
| Snapshot Prev / Next | control | E2E | `[` / `]`, cmd |
| Snapshot chip tap | trusted | BUILT | inert for Control |
| Snapshot Save / Update / rename / remove | trusted | BUILT | |
| Strip on/off, fader | trusted | E2E | ON tile (suite), fader drag (walk: gain 0.7 → 0.09 on the Mac) |
| Strip meter, output meter | read | E2E | step 9 case |
| Strip ⋯ dup / order / remove, Arrange | trusted | BUILT | helpers allowlisted; not driven |
| Range bars | trusted | BUILT | |
| On-screen keyboard notes | no | **PARTIAL** | refused, but still drawn on tablet and laptop (N1) |
| Revert | trusted | E2E | held on the phone: the Mac's gain went back to 0.7 |
| Fade out | trusted | BUILT | the faded state is never shown (N2) |
| PANIC | control | E2E | every module, layout and state |
| Lock on / off | trusted | E2E | header Lock / Unlock, the Mac's real Lock |
| Learn mode | no | HIDDEN | |
| Empty library: new song / Song bank | trusted | BUILT | not tried |
| Banners | read | E2E | |

### §3.2 Quick sheet and wheel

| feature | tier | status | note |
|---|---|---|---|
| Tempo, Tap, swell time, snapshot save | trusted | BUILT | |
| This Mac: Touch, pedal | no | HIDDEN | |
| Restart audio | trusted | E2E | |
| Theme | local | BUILT | |
| Wheel readout | read | **MISSING** | stub at rest (N2) |
| Virtual wheel / bend / expression | no | **PARTIAL** | inert but drawn (N1) |
| Swell | trusted | BUILT | |

### §3.3 Sidebar modules

| feature | tier | status | note |
|---|---|---|---|
| Drone on / off | control | E2E | |
| Drone key / level / bright / move / source | trusted | BUILT | |
| Setlist list | read | E2E | |
| Setlist pick / cue / add / reorder / remove | trusted | BUILT | |
| Notes read | read | E2E | |
| Notes write | trusted (+charts) | E2E | the remote's Notes panel |
| Click on/off, BPM, Tap, count-in | trusted | BUILT | |
| Chart view | read | E2E | |
| Chart edit | trusted (+charts) | E2E | held when on the playing song |
| Module order / chart placement | local | BUILT | |

### §3.4 Song bank

| feature | tier | status | note |
|---|---|---|---|
| Browse / search / details | trusted | E2E | S3 leak case |
| Try it / Back / Keep | trusted | BUILT | the suite has no Try it case, although §6 lists one |
| Add to library / setlist | trusted | BUILT | |
| Rescan packs | no | HIDDEN | |

### §3.5 Edit: one instrument

| feature | tier | status | note |
|---|---|---|---|
| Change instrument | trusted | BUILT | list = the Mac's real registry (the suite checks the count) |
| Smart Sound sliders | trusted | BUILT | |
| Level, pan, width, mono, transpose, octave | trusted | BUILT | |
| Range low / high fields | trusted | BUILT | |
| Range by played key | no | HIDDEN | |
| Tone EQ bands, shelves | trusted | E2E | dB field (suite) and a dragged curve point (walk: b1 +8.5 dB on the Mac) |
| EQ spectrum | read (trusted) | E2E | step 9 |
| EQ A/B, audition, Copy as text | no | HIDDEN | |
| Touch, Sustain, Space/Echo sends, chorus | trusted | BUILT | behind More… on a phone |
| Bend on/off, voices | trusted | BUILT | |
| Add / remove instrument | trusted | BUILT | |
| Undo | trusted | BUILT | |
| Show wiring | read | **MISSING** | H-v2 only, by design (R1) |

### §3.6 Edit: Drone, Effects, Master, Song

| feature | tier | status | note |
|---|---|---|---|
| Drone panel | trusted | BUILT | |
| My Pads folder | no | HIDDEN | |
| Space / Echo / Chorus / Tape | trusted | BUILT | |
| Master volume, EQ, Glue, Tape | trusted | BUILT | |
| Wheels & pedal | trusted | BUILT | |
| Song: name, Easy Transpose, tempo, time signature, click, scenes | trusted | BUILT | |

### §3.7 Library, setlists, charts

| feature | tier | status | note |
|---|---|---|---|
| New / duplicate / delete / reset song | trusted | BUILT | |
| Setlists CRUD, set current | trusted | BUILT | |
| Songs in a setlist | trusted | BUILT | |
| Import chart (file or paste) | trusted (+charts) | E2E | phone file import; the laptop import was not driven |
| CSV song list | trusted | **HIDDEN (decided)** | Ryan 2026-11-29, until a batch import exists |
| PDF charts | no | — | no PDF import anywhere |
| Export library / song | trusted | BUILT | Settings › Export library; not tried |
| Import / restore / backups | no | HIDDEN | |

### §3.8 and §3.9: app shell and Settings

| feature | tier | status | note |
|---|---|---|---|
| Perform / Edit switch | local | E2E | |
| Master fader (top bar) | trusted | **PARTIAL** | no top bar on the remote; Master volume is in Edit › Master only |
| Record / stop | trusted | BUILT | the remote's Record panel; no e2e |
| Settings (remote card) | mixed | E2E | Chord charts toggle (suite); Theme, CVD, Esc, Mono, name built |
| MIDI Learn list (read) | read | **MISSING** | noted by the views lane |
| About | read | BUILT | |

### D49 and D52 extras

| feature | status | note |
|---|---|---|
| Pick-from-three Allow at the Mac, a wrong pick = Not now plus a cooldown | E2E (walk, via `rig-remote-dev`) | |
| Charts & notes level | E2E | |
| Phone approval with the charts-only default | E2E | S1, S6 |
| Pairing code from a phone | E2E | no QR on the phone, only the code and link; fine |
| Held chart / Show / Keep / applied at the song's end | E2E | |
| "Edited from" | E2E | |
| Trust never saved (re-pair every time) | E2E | |
| Mac chip | E2E (native-shell suite) | |

Things Ryan would expect that are missing or broken:
- B1: asking for full access from the badge or the hints.
- N1 / N2: a keyboard and wheel that look live, and a Fade out that never shows "faded".
- Master volume is not one tap away on Play, though he asked for "faders". §3.8 lists the top-bar master fader as
  trusted, and the remote has no top bar.
- S5: chart fixing under Lock.

## Mac side

Read:
- `settings-remote.js`, `remote-mac.js` (banner, chip, Edited-from line, toasts);
- `RigBus.swift`: D52 calls, the `phonesCanApprove` persistence key `rig.remote.phonesCanApprove.v1`, the
  `staticBuild` id, tier 3 → `charts`;
- the RigSelfTest rows: `remote-v2`, `-lock`, `-static`, `-session-lock`, `-d52`, `-held`, `-power`.

The wiring is complete against §4.15 and the D52 "For the UI lane" list. Gaps are S2, S7 and N9.

MAC_CHECK item 19 is not runnable in 15 minutes as written:
- The full-remote sub-steps are about 70 lines inside N5's menus item.
- They need three devices without saying how.
- They mix rare paths (a launch while locked over ssh, the APFS curl matrix) with the main flow.
- They lack what only a Mac and an iPhone can show:
  - Safari / WebKit at all (S8);
  - the iOS keyboard over PANIC;
  - the Mac update with a phone on the page (views review S5 asked for it);
  - a Wi-Fi drop;
  - Full remote off with a phone on the page (S3).

Proposed: move the full-remote part out as its own item, **19a, "Full remote: switch-on"**. Leave the rare checks
(launch while locked, the APFS case matrix, menu-bar mode) as **19b**, for a later sitting.

### Proposed MAC_CHECK item 19a (about 15 minutes)

You need the Mac, your iPhone (Safari) and your laptop on the same Wi-Fi. A laptop private window counts as a third
device (it has its own pairing).
1. **Switch on (1 min).** Settings › Mac › Remote: Remote on, then Full remote (beta) on. Scan the QR with the iPhone.
   - Look for: the full page (header with PANIC, tabs Play · Setlist · Chart · Edit · More), "Control".
   - Note the load time and anything unstyled or missing.
   - If Safari shows the basic page instead, note the iOS version.
2. **Full access (2 min).** On the iPhone tap the **Control** badge (B1: it should open Device), then Full access.
   - At the Mac, pick a **wrong** number first: the phone is told, and asking again at once waits about 30 s.
   - Then pick the right one: the badge turns brass "Full access" and the Devices row says so.
3. **Play (2 min).** Next twice, then move a fader. The Mac follows within about ¼ s and toasts "Edited from <phone>".
   Hold Revert on the phone: the fader goes back on both.
   - Rotate the phone: tabs go down the left, and PANIC and the faders stay on screen.
4. **Edit (2 min).** Edit › an instrument › More… › Tone EQ. Drag a point on the curve (not the number field): the
   Mac's EQ moves. Hold a chord on the Mac: the spectrum shows behind the curve on the phone.
5. **Notes and keyboard (1 min).** More › Notes: type two lines and they appear in the Mac's Notes. With the iOS
   keyboard up, check that PANIC is still on screen and tappable (views review N9).
6. **Laptop (2 min).** Open the address on the laptop and pair (the code is in Settings). Ask for full access, allow it,
   and check the layout (rail plus the Mac layout).
   - Import a `.cho` file into a song that is **not** playing: it appears on the Mac.
   - Press ⌘. (PANIC), ⌘→ (Next) and ⌘E: say if Safari or Chrome swallowed any of them (views review N8).
7. **Lock (1 min).** On the phone tap Lock: the Mac is locked, and the phone keeps working. On the laptop press "Drop
   full access": it says Mac locked · PANIC only, its Next is greyed, and PANIC works. Unlock from the phone.
   - Then ⌃⌘Q the Mac's screen: the laptop (Control) can only PANIC, and the phone still edits.
   - Unlock the Mac.
8. **Helper, D52 (3 min).** In a laptop private window, open the address and type the code the **phone** shows (Device
   › Pairing code). Ask for **Full access**.
   - On the phone a request card shows with "Charts & notes only" ticked. Pick the number the private window shows: it
     becomes "Charts & notes", and the Mac toasts "Allowed by <phone>".
   - In the private window, Chart › Edit chart… on the playing song, change a line, Save.
     - The private window says it goes after this song.
     - The Mac shows "Chart updated by …" over Perform (note whether it covers the song name, N9).
     - The phone shows "Show new chart / Keep".
   - Tap **Show new chart** on the phone: the Mac's chart changes.
   - Edit again and tap **Keep**: the Mac keeps the old chart until you press Next, then shows the new one.
   - (S5) Turn Lock on and say whether the helper should still be able to fix charts.
9. **Remove and Forget (1 min).** Remove the private window at the Mac: it says so and doesn't re-pair after a reload.
   Then Forget phones: the phone and laptop say so.
10. **Wi-Fi (1 min).** Pair the phone again. Turn its Wi-Fi off for about 10 s, then on: "Connecting…", then it is
    back. Say whether it still had full access (it should, unless the address changed).
11. **Update / off (1 min).** With the phone on the page, switch Full remote off: the phone should land on the basic
    page, not "not found" (S3). Switch it on again and re-pair.
    - When the next build is installed with a phone open, it reloads into the new build and asks for the code.
12. **Awake.** `pmset -g assertions | grep -i worship` lists "Worship Rig remote" while the remote is on.
13. Quit with a trusted phone, relaunch: the phone has to pair and be allowed again.

The 19b leftovers (unchanged text, later):
- the screen lock with another app in front and in menu-bar mode, and the launch while locked (remote-mac-skeptic S1,
  S2);
- the basic page under the screen lock (B1 of that review);
- the "last seen" / "ends in" times, the `<b>Test</b>` name, Make charts / Make control, "Phones can approve" off
  with its question, the Mac cap;
- the trusted 15-minute screen lock;
- the APFS static-route curl matrix.

## Screenshots

All in `/home/claude/scratch/switchon-b/shots/`. The suite's own landscape shots are in
`/home/claude/scratch/switchon-b/suite-shots/`.

Phone (430 × 932), pairing and access:
- `01-pair-card-430`
- `02-paired-control-play-430`
- `03-control-taps-edit-430`
- `04-device-panel-control-430`
- `05-asking-full-check-430`
- `06-after-wrong-pick-430`
- `07-device-panel-full-430`

Phone, Play, Edit, Chart and Notes:
- `08-play-full-430`
- `09-play-after-fader-430`
- `10-play-scrolled-430`
- `11-edit-friendly-430`
- `12-edit-eq-430`
- `13b-edit-eq-plot-430`
- `13c-edit-eq-dragged-430`
- `14-chart-module-430`
- `15-more-sheet-430`
- `16-notes-430`

Lock and screen lock:
- `17-locked-trusted-430`
- `18-locked-control-430`
- `19-screenlock-control-430`
- `20-screenlock-trusted-430`

D52 helper flow:
- `21-trusted-pairing-code-430`
- `22-guest-control-chart-430`
- `22b-control-taps-add-chart-430`
- `23-guest-asks-full-430`
- `24-trusted-request-card-430` (S1's "null")
- `25-guest-charts-device-430`
- `26-trusted-after-approve-430`
- `27-guest-chart-editor-430`
- `28-guest-held-430`
- `29-trusted-held-chooser-430`
- `30-guest-after-show-430`
- `31-guest-applied-430`
- `32-guest-under-lock-430`
- `33-guest-save-under-screenlock-430`

Remove, Forget and Wi-Fi:
- `34-guest-removed-430`
- `35-trusted-forgotten-430`
- `36-offline-430`
- `37-back-online-430`

Landscape (932 × 430): `40-land932-{play,setlist,chart,edit,notes,device}`.

Laptop:
- `50-laptop-device-control`
- `51-laptop-{play,chart,edit,notes,settings,bank}`
- `52-laptop-edit-eq`
- `53-laptop-after-key-wheel`

Update and the Full remote switch:
- `60-mac-down-430`
- `61-after-update-430`
- `70-full-page-after-v2-off` (S3)
- `71-full-page-reloaded-v2-off`
- `72-full-page-v2-on-again`
