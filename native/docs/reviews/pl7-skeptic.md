# PL7 skeptic review (lane-pl7, ce11e470..eb37fd47 on 792277a8)

Scope: steps 4 and 5 (exports → `action.invoke` through MIDI Learn, Pause all, the connection line), the switch-off
regressions, PL2/PL3 regressions, and whether the midway fixes and their tests hold. The broker itself was the midway
review's ground (`pl7-security-midway.md`) and is only re-checked where the fixes added limits.

Everything was run on a scratch copy (`git archive HEAD`, `node_modules` linked from the main checkout): the
worktree is untouched apart from this file.

- `tools/plugins/swift-unit.sh`: `ok 1539`, `net escapes: 47 of 47`, same as the lane says.
- `node --test --test-concurrency=1 test/unit/plugins/*.test.mjs` (without swift-unit): 62/62.
- `test/phase1/shell/{store,learn-any,midi,midi-l3}.test.mjs`: 46/46.
- Probes (scratch tests, not in the repo): `orphan.test.mjs` (S1) and `steal.test.mjs` (S2).
- Mutations: 4 Swift and 1 JS, each on a fresh copy of the file. Results are in "Checked and fine" and S7.

## Findings

### S1 (major)

A learned plugin button outlives its plugin, swallows its key or pedal, and can't be seen or cleared outside Settings ›
Plugins. **Reproduced.**

`controller.js:1919-1920` (notes) and `:1934-1936` (CCs) treat any learned id that `isButtonControl` accepts as a
button and **return without playing the note**. Since `controller.js:1776`, that includes every `plugin:<id>:<name>`,
whether or not a plugin or `rig.plugins` exists. A mapping is cleared only from Settings › Plugins' export rows
(`settings-plugins.js:230-249`), and those rows are drawn only from the current manifest's `exports`. Every other
surface hides it:

- the Learn table (`settings.js:89-90` `customLearnIds` → `learn.js:50` `isCustomLearn` accepts only PARAMS paths);
- the v6 Settings "learned" list (`views/v6/settings.js:249-256`) shows the raw `plugin:org.x:next` but has no
  Forget, because Forget needs a Learn-table row.

Scenarios. The user learned a key or footswitch to an export, and then:

1. removes the plugin;
2. updates it to a version that renames or drops that export;
3. installs it under a new id (renamed);
4. turns the developer switch **off**.

In each case that key or pedal goes dead on stage. With the switch on, nothing explains why; the console gets a
`console.warn`. With the switch off, there is no UI at all to find or clear the mapping.
This is a switch-off regression:
with the switch off, a key that used to play is silently swallowed, and nothing in the app explains it. The lane file
says such a mapping "fires nothing". It doesn't say that it also eats the note.

Reproduced. `orphan.test.mjs` uses the real controller, `MidiInput`, a store with `rig: null` (Chrome, or the switch
off), and `store.setMidiLearn('plugin:org.gone.plugin:next', {note: 60})`:

- `noteOn` count before the mapping 1, after it 0;
- `customLearnIds(midiLearn)` → `[]`.

Fix (small):

1. In `triggerButton`/`isButtonControl`, treat a `plugin:` id as a button only when `rig?.plugins?.invoke` exists.
   With the switch off, the note then plays as before.
2. Show plugin mappings in the Learn table and the v6 list with Remove. `learnName` can render
   "Plugin org.x: next".
3. Optionally, Settings › Plugins clears a plugin's `plugin:<id>:*` mappings after a successful Remove, and lists
   mappings whose export is no longer in the manifest with Clear.

(1) and (2) are enough to merge.

### S2 (major)

Learn in Settings › Plugins silently takes the control from another mapping, PANIC included. **Reproduced (controller);
the view's message by reading.**

`controller.learn` clears every button mapping on the same note or CC (skeptic midi-learn-any C1) and returns them in
`replaced`. The Learn table tells the user (`settings.js:1029-1031`: "… (it was PANIC)"). Settings › Plugins drops
`replaced`: `settings-plugins.js:270` says only ``${label} → ${learn.text(r, id)}``.

Scenario: the player has PANIC on a footswitch, opens Settings › Plugins, presses Learn on "Follow: Next" and taps that
footswitch. The view says "Follow: Next → CC 85 · ch 1". PANIC is gone, and on stage the PANIC pedal now sends a plugin
action. `learnCapture` refuses to take the PANIC control for exactly this reason (UI6-U7c F1); this path doesn't.

Reproduced. `steal.test.mjs`: `panic` on CC 85, then `ctl.learn('plugin:org.x.y:next')` with CC 85 →
`{"cc":85,"channel":0,"replaced":["panic"]}`, and `midiLearn.panic` is undefined.

Fix:

- Show `replaced` as the Learn table does. Pass `learnName` through the `learn` adapter in `settings.js:2172-2194`.
- Better, for PANIC: refuse to take it here (`midi.learn(..., {pass: isPanicControl})`, as `learnCapture` does), or ask
  first.

### S3 (minor): closing Settings (or leaving the Plugins category) doesn't cancel an export's Learn. **Reasoning only.**

On close, `settings.js:2341-2342` calls `pluginsView.close()` and `pluginsView.hidden()`. Neither cancels `learning`.
Only `destroy()` does (`settings-plugins.js:635`).
The Learn table cancels its own learn on close (`settings.js:2346-2349`).

Scenario: Learn is pressed, then Settings is closed. For the rest of `midi.learn`'s 10 s (`midi.js:571`), the next key,
pad or pedal (PANIC included, see S2) is swallowed and mapped to the export with nothing on screen.

Fix: in `hidden()` and `close()`, `if (learning) { learning = null; learn.cancel(); }`.

### S4 (minor)

The DNS caps count per broker, not per plugin. One plugin can hold all 8 global slots across its own restarts, and the
other plugins' refusals count toward *their* suspension. **Reproduced by the lane's own test setup; the consequence by
reasoning.**

`RigPluginNet.resolving` (`RigPluginNet.swift:61`) is an instance field. A new run makes a new `RigPluginNet`
(`RigPluginIntegrations.swift:115-129`), so a restart resets the plugin's count to 0. Its old lookups keep the
static `resolvingAll` until getaddrinfo returns (`:147-153`). The S6 test does exactly this: five brokers of
the **same** plugin id `org.example.r` hold 8 lookups (`net.swift:1157-1166`, "8 resolutions running").

How a plugin gets there:

- it names a host whose DNS never answers, so getaddrinfo takes the system resolver's full timeout (tens of seconds);
- it crashes or hangs to be restarted, or the user presses Stop and Run;
- 4 runs fill the global 8.

From then on, every other plugin's name lookup answers `rate-limited`. `RigPluginRunner.swift:283-284` →
`handlerRefused` → `limitedHit` counts each one toward **that** plugin's 100-a-minute suspension. Suspension lasts
until relaunch, so a well-behaved plugin with a reconnect loop can be suspended
for the session because of another plugin.

It isn't "forever": getaddrinfo returns eventually, and a stop and start frees the plugin's own count (the brief's
worry). The cross-plugin lockout is the real effect.

Fix:

- Keep the per-plugin count in a static `[pluginId: Int]`, decremented on the real return, so a plugin holds at most
  2 of the 8 whatever its restarts.
- Don't count a refusal caused by the **global** cap toward the caller's suspension: answer it `busy`, which
  `handlerRefused` ignores, or skip `handlerRefused` for it.

### S5 (minor): the connection line goes stale. **Reasoning only.**

`list()`'s `net` (`RigPluginIntegrations.swift:155-159`) is read only when the page redraws. The page redraws on
`RigPlugins.changed()`, which is called on runner events, settings and installs (`RigPlugins.swift:200, 299, 382,
430, 472`). Nothing in `RigPluginNet` or `RigPluginIntegrations` calls it.

Scenario: a socket opens, closes, or the broker refuses something, and the plugin doesn't log or change its status at
that moment. Settings › Plugins keeps showing "Connections: 0 open", or an old "last refused".

Fix: an `onChange` from the broker (socket state change, `lastError` set) that calls `plugins?.changed()`. That call
is already throttled to one every 0.3 s and silent while the view isn't watching.

### S6 (minor): `connectedTo` grows without bound for the life of a run. **Reasoning only.**

`RigPluginNet.swift:68` is appended on every connection (`:312` ws, `:660` http). Outside the self-test only `.last`
is read (`RigPluginIntegrations.swift:158`). An integration polling `net.http` at its 30 a minute adds about 43 000
strings a day. A rig left running for a week keeps tens of MB for one field.

Fix: keep the last 16 (or only `lastAddress`, plus a counter for the self-test).

### S7 (minor, test gap): the escaped-size close code isn't tested. **Reproduced (mutation survives).**

Mutation `RigPluginNet.swift:393`: `fail(s, c, 1009, "too-large")` → `1008`. Result: **`ok 1539`, nothing fails.** The
test checks only `reason == "too-large"` (`net.swift:705`). The other 1009 paths (the decoder's payload and fragment
caps) are asserted (`net.swift:702, 1118`).

Fix: assert `qc?["code"] as? Int == 1009` at `net.swift:705`.

## Nits

- **N1. Rig's own limit closes (1008/1009).**
  - `fail()` (`RigPluginNet.swift:433`) doesn't mark the socket finished on the broker queue. `readFrames` keeps
    reading (`:375` checks only `decoder.ended`) until `s.gone` comes back from the main thread. Meanwhile each
    further frame can call `fail()` again: another close frame is reserved and sent after the first, `wsFailed` is
    bumped again, and `lastError` is set again.
  - `drop()` then cancels at once (`:460`), because the state is `.open`, not `.closing`. With a send backlog, Rig's
    own close frame can be lost: the N1 fix covered only the plugin's close.
  - Fix: a `failed` flag set in `fail()` on the queue and checked in `inbound`/`readFrames`. In `drop`, use the 2 s
    grace whenever a close frame was queued.
- **N2.** An `action.invoke` the plugin never answers frees the gate after 10 s (`RigPluginIntegrations.swift:189-192`),
  but its id stays in the session's `hostCalls` (`RigPluginPolicy.swift:989-993`). It grows by at most 0.4 a second
  for a run that never answers. The gate's comment
  ("holds at most that many host calls", `RigPluginNetPolicy.swift:941`) isn't true of the session.
- **N3.** `openSockets`'s doc says "Open or opening" (`RigPluginNet.swift:81`); it counts `.open` only, which is what
  the line wants (`connectingSockets` is separate). Fix the comment.
- **N4.** `settings.js:2181-2192` `learn.subscribe` JSON-stringifies the plugin mappings on every store notification
  (live levels included) for as long as Settings stays mounted. That is cheap, but it runs during a performance with the
  switch on. Comparing the `settings.midiLearn` object's identity first would skip almost all of it.
- **N5.** Export rows (Learn / Clear) show for an integration that is disabled or not yet approved. That is harmless:
  the gate needs `running`, which needs approval. A hint ("works once it runs") would help.
- **N6.** 18 added lines are over 120 characters, all in Markdown: the `CONTRACT_CHANGES.md` headings, the tables in
  `PL7-LANE.md`, and the headings in `pl7-security-midway.md`. No code line is over 120.
- **N7.** The `lan` host rule is Rig's only: `spec/manifest.schema.json` (and `rigp validate`) accept
  `mixer.example.com` under `lan`, and Rig refuses it at install. The lane lists this as a PL1 question; make sure it's
  carried there, or the SDK's validator says OK to a manifest Rig refuses.
- **N8.** Every press on a stale mapping (S1, switch on) logs a `console.warn`. That is not an error, but it is noise.

## Checked and fine

- **Store schema.**
  - No schema bump.
  - `normalizeMidiLearn` (`store.js:1229-1241`) keeps any key with a valid note or CC, so `plugin:` ids pass
    migrate unchanged and stay idempotent; unknown ids are kept.
  - `setMidiLearn` accepts a `plugin:` id as a note or a CC button and still refuses CC 64.
  - The `PLUGIN_CONTROL_RE` id and name patterns match `RigPluginManifest.idPattern` (≤ 64) and `exportNamePattern`.
- **Module boundaries.**
  - `settings-plugins.js` reaches the store and controller only through the adapter `settings.js` builds; views call
    `store.setMidiLearn` and `controller.*` only.
  - No view touches the engine.
  - `plugin-actions.js` keeps PL2's store/controller/engine hand-off; `shared/plugin-topics.js` is pure.
- **Perform Lock.**
  - Learning is refused (`perform-locked`, and the message shows).
  - A press still fires, as permissions.md:147 and api.md:714 allow for declared actions.
  - Clear behaves as the Learn table's Clear does.
- **Switch off: nothing new loads, listens, shows or prompts** (apart from S1).
  - `RigHost.attachPlugins` makes `RigPluginIntegrations` only after `RigPlugins`, and `rig-plugins.js` is injected
    only then.
  - `plugin-actions.js` and `plugin-topics.js` are loaded only on a Swift call.
  - No `RigPluginNet` exists, so there is no outgoing connection and no Local Network prompt.
  - Settings › Plugins (and its Learn rows) need `rig.plugins`.
  - `invokePlugin` is a no-op without `rig.plugins.invoke`.
  - `main.js` defines `__rigShell.pluginState` as `pluginAct` already was: a function, nothing loaded.
- **Pause, stop, press and restart races.**
  - `RigPlugins.start` checks `paused` in both branches, and the `whenStopped` re-entry goes through `start` again.
  - A pending crash restart is voided by the stop's `gen` bump.
  - `invoke` checks `paused`, then `state == .running`, synchronously. `stop` sets `.stopping` synchronously.
  - A late answer from an old run is ignored (`invoked` checks `runSession`).
  - A new run gets a new gate.
  - Resume restarts nothing.
  - Importers are not paused (the lane says so; it's a spec question).
- **PL2/PL3 regressions.**
  - `handlerRefused` returns `[]` for any kind but integration.
  - `RigPluginSession.wire` changes only an un-encodable result (now `failed`, before: dropped) and `/` escaping (fewer
    bytes, so nothing that fit before is refused now).
  - `grantsFor`, `runEvent` and `hostResult` are chained, so PL3's handlers still answer their kind
    (`action.invoke` is the only method intercepted).
  - `RigPluginCallError` only moved.
  - The existing self-test rows are unchanged; `integration` was added to the "not run" list.
  - `RigPluginPolicy.swift`'s new buckets apply only to the new methods.
- **Midway fixes.** Each mutation was run on a fresh copy, with the unit build run on it:

  | Mutation | Result |
  |---|---|
  | ping control bucket off (S3) | 1 failing ("a ping flood: nil") |
  | migrate pin loop emptied (S4) | 3 failing |
  | DNS slots freed at the 5 s timeout instead of the real return (S6) | 4 failing |
  | JS: `state({op:'watch'})` sets `watched` before `ensure()` (the lane's double push) | topics.test.mjs: 2 vs 1 |

  The lane's mutation claims I re-ran are consistent. The S4 pin compares values already fitted to the new manifest,
  so a restored value can't bypass `fit`.
- **Content rules.**
  - No binaries, samples or Apple content in the diff. The largest changed file is `CONTRACT_CHANGES.md` (1.4 MB,
    which existed before).
  - No third-party code: SHA-1 is CryptoKit's (a system framework), and `FakeNetServer` is the lane's own.
    `LICENSES.md` rightly unchanged.
  - Code lines ≤ 120 (see N6 for Markdown).
- `app/js/engine` is not touched.
