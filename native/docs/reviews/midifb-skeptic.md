Reviewed on the Mac mini, 2026-12-14, verbatim below. R1-1 to R1-6 are answered in the commits after this file.

---

# MIDIFB skeptic review, round 1

**Verdict: FIX FIRST.** The logic is right and the tests pass. Two problems show up on the very device the bug was reported on, the iPad. First, the "Listening: <port>" words never appear in the top bar at any iPad width (R1-1). Second, the piano now shows computer-key letters on the iPad (R1-2). Both are small fixes.

Reviewed: `git diff 196c5c1f 7ec5588d` (a67a74cb, 7ec5588d).

## Findings

### R1-1 (Medium): at iPad widths the amber lamp shows no words
- **Where:** `app/js/main.js:917`, together with `app/styles.css:390`.
- **Problem:** the listening branch calls `midiName.classList.remove('off')`. That makes "Listening: Network Session 1" style as a device name, not a state. At ≤ 1250 px, `styles.css:390` sets `.midi-name:not(.off) { display: none; }`, and `styles-v6-ipad.css` does not override it.
- **Measured** (probe in Chromium with an iPad context and the fallback status; log `lamp-probe.log`; same result in v6 and classic):

| Viewport | What the lamp text does |
|---|---|
| 1180×820 | `display:none`, 0 px |
| 1024×768 | `display:none`, 0 px |
| 820×1180 | `display:none`, 0 px |
| 1366×1024 | cut to 130 of 186 px ("Listening: Netwo…") |
| 1280×800 | 54–85 px |

- **Failure scenario:** on the iPad, after the Start here card is closed and the toast has gone, the top bar shows only an amber dot next to "MIDI". There is no word and no tooltip, because a touch screen has no hover. The player sees a warning with no reason. So the agreed "Listening: <port>" wording never reaches the device where the bug was seen. The tests miss this because they check `textContent`, not whether the text is visible.
- **Fix:**
  - Treat the fallback as a state, not a name. Either keep `.off` (amber text, `flex-shrink:0`, 104 px max at ≤ 1250) or add a `.listen` class with the same rules.
  - At narrow widths show just "Listening". The port name stays in Settings and the card.
  - Add a ui-v6-ipad check at 1180×820 and 820×1180 that the lamp text renders (width > 0, not `display:none`).

### R1-2 (Medium): the iPad piano now shows computer-key letters
- **Where:** `app/js/views/perform.js:1858`, `app/js/views/v6/perform.js:568`, `app/js/views/v6/edit/bottom.js:117`.
- **Problem:** the letters now follow `keyboard`, so they stay up in the fallback. A real iPad always has the built-in "Network Session 1" port. Before this lane, `connected` was true there, so the letters were hidden. Now an iPad without a keyboard always shows "A W S E D F…" on the on-screen piano. `computerKeyboard` defaults to true (`store.js:676`), and nothing checks for the iPad.
- **Failure scenario:** Ryan opens the iPad app with no keyboard. The card carefully avoids mentioning the computer, but the keys are labelled with computer letters. That breaks the decision that the iPad copy must not mention the computer. The lane's own ui-v6-ipad test asserts `letters > 0` in the fallback, and it isn't run in an iPad shell.
- **Not a sound problem:** there are no double notes. The letters are only labels, and computer keys play based on `settings.computerKeyboard` alone (`controller.js:2385`).
- **Fix:**
  - Add `&& !isIpadShell(ctx.rig)` (or `v.ctx.rig`) to the three letter conditions.
  - If letters are wanted on an iPad with a Magic Keyboard, use the old `connected` rule there instead; that is Ryan's call.
  - Add a letter-count assertion to the native-shell ipados test.
  - Note: with no MIDI port at all, an iPad already showed letters before this lane. That case only happens in the simulator.

### R1-3 (Low): the menu-bar popover still names the port as the device
- **Where:** `app/js/views/mini.js:66`, reading `controller.js:5105` `menuBarState().midi`.
- **Problem:** in the fallback, the popover's status line reads "Sound OK · 4 ms · IAC Driver Bus 1". This is the Mac and Electron menu bar; `RigMenuBar` is `#if os(macOS)`. Meanwhile the main lamp says "Listening: IAC Driver Bus 1". The browser remote doesn't carry `status.midi`, and the remote views mount with `rig: null`, so the remote is unaffected.
- **Is it acceptable?** Yes. Bus contract v1 is frozen and validated (`shared/bus.js:64`), the popover's lamp shows audio only, and the line shows a name, not a claim.
- **Fix:** CONTRACT_CHANGES calls carrying `fallback` over the bus a "BACKLOG candidate", but `BACKLOG.md` is not in the diff. Add the row.

### R1-4 (Nit): line too long
`app/js/controller.js:4755` is 122 characters; the limit is 120. Wrap it the way the `unavailable` handler is wrapped.

### R1-5 (Nit): stale comment
`app/js/views/components/startCard.js:57` cites `shared/midi-status.js`, which does not exist; the helper moved to `midi.js`. Change it to `midi.js midiListen`.

### R1-6 (Nit): only unit tests check how the controller derives `keyboard`
- The browser tests build their status objects by hand with `keyboard`/`fallback` already set. They test the views, not the controller.
- My mutation M-a (`keyboard: sel.length > 0`, without `&& !d.fallback`) is caught by exactly one unit test (`midi-default` "MIDIFB: one virtual port…"). native-midi, where the IAC port goes through the bridge, also covers this end to end; I did not run it.
- That coverage is acceptable. Consider one ui-core case that uses `window.__rig.midi` with a fake access holding a single virtual port.

## Checked, no problem found

**`keyboard` in every state** (from reading `midi.js` `_resolve` and controller `devices`):
- **Hardware and virtual ports together:** the best hardware keyboard is picked; `fallback` is false, so green.
- **Remembered keyboard unplugged (standIn):** if another hardware port is there, it stands in and stays green. If none is, `_resolve` returns `fallback: true, standIn: false`, so amber. Correct.
- **Explicit choice of a virtual port** (Network Session 1 picked in Settings): `chosen` resolves, `fallback` is false, so green, and the card says "Your keyboard is connected". I think that is right. The amber state means Rig guessed, and here the player stated a fact. Keeping it amber would nag forever with no way to clear it except unplugging the port.
- **Remembered virtual names:** they count as hardware, so green.
- **Mode 'all' chosen by the user:** `fallback` is false, so green, and the name is all ports joined. That is acceptable for the same reason: it is an explicit choice. (With only Network Session 1, the card then says "Your keyboard is connected". The player asserted it.)
- **Fallback vs connected:** `connected && !keyboard` happens if and only if the all-ports fallback is on, so `midiListen` cannot misread any status the controller produces.
- **Pending, denied, unsupported, initial:** `keyboard` is false and `connected` is false, so state 'none'. The lamp branches are unchanged.
- **Hot-plug, both ways:** each change emits `devices`, then `setStatus` and `onStatus`, which re-render the lamp, `start.setMidi` (its key includes the label, so the port name refreshes) and the letters. Going from fallback to hardware also fires the "Now using X" toast. Going from hardware to unplugged brings back the `NO_KEYBOARD_HINT` toast, as before.

**Other checks:**
- **Bus contract:** `menuBarState()` is byte-identical to base, and the unit test asserts `{connected:true, name:'Network Session 1'}`. The Electron self-test stub (`main.js:1775`) is unchanged.
- **`isIpadShell` on the real iPad shell:** `RigHost.swift` `platformName` returns `"ipados"` under `#else` of `#if os(macOS)`. `shellConfig` goes to `RigShellScripts.documentStart` as `window.__rigShellConfig`. `native-shell/00-core.js:29` normalises it to `'ipados'|'macos'`, and line 58 sets `window.rig = {shell:'native', platform}`. `project.yml:141` has `SUPPORTS_MACCATALYST: NO`, so a Mac Catalyst build can't be misread as the iPad. `ctx.rig` reaches classic Perform through `main.js:396`, and v6 through `v.ctx`.
- **Copy:** short and neutral. The iPad strings contain no "computer" or "Space"; native-shell checks all three states on both Performs.
- **Style:** no `/Users` paths and no `console.error` added. `app/js/engine` is untouched. JSDoc is present on `midiListen` and `isIpadShell`. Line length: one violation (R1-4).
- **Pre-existing reds:**
  - settings `TOUCH3 [v6]`: confirmed. I ran the settings suite on a `git archive` of base 196c5c1f, and it fails the same way: 161/162, the same test, "Use its curve" click timeout.
  - ffmpeg: confirmed missing on this machine (`which ffmpeg` finds nothing).
  - remote and chart flakes: UNVERIFIED.
- **Not checked:** the real iPad and whether notes arrive on Network Session 1 are UNVERIFIED, as the author also says.

## Runs

| Run | Result | Log (tier2 `rigbuild/midifb-review/`) |
|---|---|---|
| unit midi-default + ui-v6-settings | 17/17 pass | `unit.log` |
| native-shell | 51/51 pass (23 s) | `native-shell.log` |
| ui-v6-ipad | 38/38 pass, 1 skipped (LAMPS in WebKit) (4 min 24 s) | `ui-v6-ipad.log` |
| ui-core | 80/80 pass (3 min 47 s) | `ui-core.log` |
| settings (lane) | 161/162: `TOUCH3 [v6]` fails | `settings.log` |
| settings (base 196c5c1f) | 161/162: same `TOUCH3 [v6]` failure, so pre-existing | `settings-base.log` |
| Mutation M-a: controller `keyboard: sel.length > 0` | caught: unit fails 1 ("one virtual port → fallback…") | `mut-a-unit.log` |
| Mutation M-b: startCard fallback ignores `ipad` (computer keys always offered) | caught: native-shell fails ("classic: no computer keys") | `mut-b-native-shell.log` |
| Lamp visibility probe, 5 viewports × v6/classic | words hidden at ≤ 1250 px (R1-1) | `lamp-probe.log` |

Each UI suite was started only after `lsof -i :8437 -i :8438` showed both ports free (the suites themselves bind port 0). Free memory was 66–70%. Worktree left clean: `git status` shows only the `node_modules` symlink, and the temporary base tree has been deleted.
