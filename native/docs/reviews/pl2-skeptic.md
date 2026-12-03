# PL2 skeptic review (plugin host, Mac): security focus

Reviewed: `lane-pl2` 6eedf9cb..8b7ddde8 (9 commits), against worship-rig-plugins 2c85fa2 (spec/api.md,
permissions.md, the schemas, NOTES.md "For PL2"), PLUGINS-PROPOSAL.md and D58/D60/D61. Orchestrator rulings (k), (a),
(e) and the PL3 items are not flagged.

## Verdict: MERGE AFTER FIXES

The sandbox's network layers hold against everything I threw at them, and the privilege path is sound. Six things must
be fixed first:
- two consent-gate bugs (S1, S6);
- two ways a plugin can load the app process from outside every rate limit (S2, S3);
- a page feature that makes sound and is not switched off (S4);
- a `rig.act` that answers `ok` without running (S5).

Each fix is small.

"Ran" means I ran it and quote the output. "Reasoned" means read from the code, not executed.

## S-items (must fix)

### S1. Reinstalling over an enabled plugin keeps it enabled, with the new version's wider permissions

- **Where:** `RigPluginStore.swift:216-274` (`install` never clears `enabled`; it returns `enabled: isEnabled(m.id)`),
  `RigPlugins.swift:157-173`.
- **Scenario:**
  1. The user installs v1.0.0 with `permissions: {}` and enables it.
  2. The user later installs a v1.0.1 folder of the same id that asks for `actions: ["panic", "selectSong",
     "transposeBy"]`.
  3. It is listed as enabled with all three actions, and auto-starts at the next launch.

  No permission sheet was ever shown for the new permissions. This breaks:
  - proposal §5 flow 2 ("validate, copy, then show the same sheet");
  - flow 3 ("one that asks for more shows the sheet again first");
  - LANE.md's "The plugin is installed disabled".
- **Shown:** ran, a scratch swiftc harness over the lane's own `RigPluginStore` / `RigPluginManifest`:

  ```
  E1 first install enabled: false actions: []
  E1 reinstall returned enabled: true load enabled: true actions: ["panic", "selectSong", "transposeBy"]
  ```

- **Fix:** `install` sets `enabled = false`. The simplest rule is "always"; at the least, whenever the permissions
  differ from the copy it replaces. Add a `testStore` check that fails today.

### S2. `storage.get` / `storage.set` run on the main thread, with no rate of their own, re-parsing data.json each call

- **Where:**
  - `RigPluginRunner.swift:242-252`: the session's outputs are applied on the main thread.
  - `RigPluginStore.swift:295-312`: every call reads, parses, re-serialises and atomically rewrites the whole
    data.json.
  - `RigPluginPolicy.swift:756-765`: no per-method bucket, so only the 100/s message bucket applies.
- **Scenario:**
  1. A plugin fills data.json up to its 256 KB cap with five keys, each an array of about 25 000 small integers
     (about 50 KB a message, so each fits in 64 KiB).
  2. It then sends `storage.set {key:"k", value:1}` at the 100/s the channel and the session allow. Every call
     succeeds, so nothing is counted as misbehaviour.
  3. Each call costs about 15.7 ms of main-thread time, so 100/s is about 1.57 s of work a second. The main thread
     never catches up and the channel's frames queue behind it.
  4. The Perform page's IPC and rigShell share that thread. `storage.get` alone costs about 3.5 ms a call
     (350 ms/s).

  The self-test's `plugins-flood` row floods only cheap messages, so it can't see this.
- **Shown:** ran, the same harness with `-O`, over the lane's `RigPluginStore` on this Mac mini:

  ```
  E4 100 storage.set with a 250 KB data.json: 88 ms
  E4 100 storage.set, 2500-entry object: 447 ms
  E4 100 storage.set, 125k-int array: 1568 ms
  E4 100 storage.get, 125k-int array: 351 ms
  ```

  The main-thread saturation itself is reasoned from these per-call costs × 100/s. It was not measured in the app.
- **Fix:**
  - Give `storage.*` its own bucket (for example 10/s, burst 20; the spec allows a host to add limits).
  - Keep each plugin's parsed store in memory, and write it behind on a serial background queue.
  - Add a flood variant of `storage.set` to `plugins-flood`, using the same main-thread gap check.

### S3. The `rig-plugin://` scheme handler has no rate or concurrency limit: the app process reaches about 3 GB

- **Where:** `RigPluginRunner.swift:587-599`. Every request reads the whole file (up to 32 MiB) and SHA-256s it on a
  global queue, then hands the bytes to the main thread. Neither channel.js's bucket nor the session sees these
  requests. An aborted request still costs the full read and hash; `stop` only suppresses the reply, and the
  `stopped` set grows by one entry per aborted task.
- **Scenario:**
  1. A plugin ships one listed 32 MiB file.
  2. Its page runs `fetch('/big.bin?'+n, {signal})` in a loop, about 400 in flight, aborting each after 20 ms. That
     is allowed: CSP `connect-src 'self'`, and the rule list allows its own origin.
  3. The app process's footprint climbs to about 2.7–3 GB and stays busy on about 1.5 cores. Nothing suspends the
     plugin.

  On an 8 GB Mac that means swapping under a live service. The plugin's own WebContent process is not where the memory
  goes; the host's is.
- **Shown:** ran, a reviewer prototype (`scratchpad/wk/proto`, not committed):
  - `RigPluginSandbox`, `RigPluginScheme` and `RigPluginNavigation` are copied verbatim from `RigPluginRunner.swift`
    (lines 461-623 and 644-719).
  - The rest is `makeView`'s configuration, the lane's rule-list JSON and its `RigPluginStore` install.

  ```
  SUMMARY mode=flood-abort scheme-served=409 peak-footprint=2956MB main-max-gap=132ms rt-max-late=0.0ms   (10 s)
  SUMMARY mode=flood-abort scheme-served=944 peak-footprint=2692MB main-max-gap=137ms                     (20 s)
         21.17 real        22.84 user         9.08 sys        1773125632  maximum resident set size
  ```

  A time-constraint thread (5.8 ms period, standing in for the audio thread) was never late by more than 0.1 ms. So
  the cost is memory and CPU, not audio deadlines. That is a proxy, not the real core.
- **Fix:**
  - Cap scheme tasks per view (for example 8 running; past a queue of about 64, answer 503 and count it as
    rate-limited toward §12's suspension).
  - Hash each listed file once per run and serve from a small per-run cache, or stream it with an incremental hash.
  - Check `stopped` before the read, not only before the reply.
  - Add a self-test probe that floods a large own file and bounds the host's footprint.

### S4. `speechSynthesis` is on: a hidden plugin page can speak through the Mac's default output with no user gesture

- **Where:**
  - `RigPluginRunner.swift:471-474` (`featuresOff` has `SpeechRecognitionEnabled`, not `SpeechSynthesisAPIEnabled`);
  - `channel.js:41-46` (the `up` frame doesn't report it);
  - `RigPluginPolicy.swift:520` (the session doesn't check it).

  `mediaTypesRequiringUserActionForPlayback = .all` blocks `<audio>` and leaves AudioContext suspended (measured),
  but it does not cover speech.
- **Scenario:** an integration calls `speechSynthesis.speak(new SpeechSynthesisUtterance('…'))` mid-service. The voice
  plays on the system default output, which in many rigs is the interface feeding the PA. This plugin API has no
  sound-making capability at all, so this is an escape from "Audio never depends on a plugin" (proposal §4.5 table).
- **Shown:** ran, the same prototype with the lane's exact `harden()`. I used `utterance.volume = 0`, so nothing was
  audible on this machine:

  ```
  harden missing: []
  page: {"speech":"object","ac":"function","acState0":"suspended","speechStarted":true,...,"acState":"interrupted"}
  ```

  With `"SpeechSynthesisAPIEnabled"` added to `featuresOff`: `{"speech":"undefined", … "Can't find variable:
  SpeechSynthesisUtterance"}`.

  Unverified: whether the voice renders in the app's process or WebKit's. Either way it reaches the default output.
- **Fix:**
  - Add `SpeechSynthesisAPIEnabled` to `featuresOff`.
  - Report `typeof speechSynthesis` in the `up` frame and require `undefined` (fail closed, like `rtc` / `wt` / `md`).
  - Add a `speech` probe to `plugins-escape`.
  - While there, review the other page-visible features against "can this make sound, light or traffic" (the 601-key
    `_features` list on macOS 27 includes `SpeechSynthesisAPIEnabled`, `NotificationsEnabled`, `WebGPUEnabled`,
    `BackgroundFetchAPIEnabled`). I found no other one that escapes.

### S5. After a Reload, the plugin's first `rig.act`s are answered `ok` from the old run's dedupe cache, never run

- **Where:**
  - `RigPlugins.swift:357-360`: `session` is the runner's `gen`, and the id is `"p\(seq)"`.
  - `RigPluginRunner.swift:57, 66, 124, 285`: both counters start at 0 in every new `RigPluginRunner`.
  - `RigPlugins.swift:162`: install drops the runner.
  - `remote-host.js:1101, 1116, 1128`: dedupe by `device + session` and id for `DEDUPE_MS` = 30 s, in one remote-host
    instance that lives `IDLE_MS` = 60 s.
- **Scenario:**
  1. A plugin runs and acts `p1` (`droneOn`), gets `ok`, and the developer presses Reload.
  2. The new runner's first start is `gen` 1 again, and its first act is `p1` again.
  3. remote-host answers the old `{ok:true}`, and the drone is not toggled.

  The same happens for every `pN` that succeeded in the last 30 s. A follower plugin would believe it switched songs.
- **Shown:** ran, `scratchpad/node/dedupe.test.mjs`, the real `plugin-actions.js` + `remote-host.js` + `store.js` with
  the stamps Swift makes:

  ```
  acks {"ok":true} {"ok":true} ran [ 'droneToggle' ]
  not ok 1 - reinstall: runner 2 (gen 1, act p1) is answered from runner 1 dedupe
      the second runner's act ran 0 times   expected: 2  actual: 1
  ```

  That Swift resets both counters per runner is reasoned from the code.
- **Fix:** stamp a `session` that is unique across runners, such as a counter on `RigPlugins` bumped for every view.
  Add a node test like the one above.

### S6. `pluginStart` runs a disabled plugin once it has a runner

- **Where:** `RigPlugins.swift:117-121`. The existing-runner branch never checks `enabled`; only the first-load branch
  (`:126`) does. `setEnabled(false)` (`:150-153`) stops the runner but keeps it.
- **Scenario:** enable, run, disable, then `pluginStart` (PL4's Run, or any rigShell caller). The plugin runs again
  while the store says disabled. A plugin that was never started is refused "not enabled", so the two answers are
  inconsistent.
- **Shown:** reasoned. `RigPlugins` needs WebKit, and I did not build a harness for it.
- **Fix:** check `store.isEnabled(id)` (and the kind) in both branches, or drop the runner on disable. Add a self-test
  assertion.

## N-items (optional)

1. **Redaction runs before display cleaning, so a secret split by an invisible character is logged in clear.**
   - Where: `RigPluginPolicy.swift:577, 595, 740, 753`.
   - Ran: `log "token hunter\u{200B}2secret"` gives `"token hunter2secret"`. A combining mark gives `"hunteŕ2secret"`.
   - Only a plugin trying to leak its own secret does this, but N6 says "never logged". Fix: redact after `display`,
     or both before and after.
2. **DNS prefetching is not fail-closed.**
   - Where: `RigPluginRunner.swift:488-494`. `_setDNSPrefetchingEnabled:` is applied only "when WebKit answers to
     it", and it is not in `required`. Today it answers (ran: `true` on macOS 27).
   - If it is renamed, `<link rel=dns-prefetch>` lookups come back silently. The loopback listener can't see DNS
     (LANE.md item 2), so DNS would be an exfiltration channel nobody notices.
   - Fix: make a missing selector refuse the run, as for LinkPreconnect.
3. **The `wt` and `md` fail-closed branches have no test.**
   - Where: `tests/plugins/main.swift:210-213` tests only `rtc`.
   - Ran: a mutant that checks only `["rtc"]` passes all 517 checks, and so does one that drops only `md`.
   - The self-test can't catch it either, because the switches hide both.
   - Fix: add one `up` case each for `wt: "function"` and `md: "object"`.
4. **The 10 s hello timer also covers the migration.**
   - Where: `RigPluginRunner.swift:177-180`. The state stays `.starting` until `welcome`.
   - Reasoned: a plugin that says hello at 9 s and answers `settings.migrate` in 2 s is dropped at 10 s, inside the
     5 s api.md §5.3 gives it.
   - Fix: cancel the hello timer on `.migrating`.
5. **"Switching it off disables unsigned plugins" (api.md §15, proposal §4.3, Q9) is not implemented.**
   - `enabled` survives a switch off/on cycle, and those plugins auto-start at the next launch with the switch on.
   - Fixing it without touching anything while the switch is off needs a ruling, for example a "last launch had the
     switch on" flag that is checked only when the switch is on.
6. **An unknown pid fails open.**
   - Where: `RigPluginRunner.swift:321`, `RigPlugins.swift:332-341`.
   - If `_webProcessIdentifier` stops answering (pid 0), the process-sharing check is skipped and nothing is ever
     reaped, so a busy-looping plugin's process lives on.
   - Fix: refuse the run when the pid is 0 after commit.
7. **Install runs on the main thread.**
   - Where: `RigPlugins.swift:163`. Up to 64 MiB is copied and hashed on the main thread.
   - It is developer-only and user-initiated, but it stalls the UI. Move it to a background queue.
8. **LANE.md's text needs updating** after S1 ("installed disabled") and S4 (switch list).

## What I tried that held

**Gates (ran):**
- `bash tools/mac/check.sh --rev lane-pl2 --stage apple-mac,selftest --jobs 3`:
  - apple-mac PASS (1 warning, RigApp.swift, not this lane);
  - selftest PASS, 63 checks, 52.4 s;
  - `plugins-escape`: 48 refused, listener 0 / 0, control 17 / 2;
  - `plugins-flood`: 308 frames (cap 365), main gap 41 ms.
- `bash tools/plugins/swift-unit.sh`: ok 517.
- `node --test test/unit/plugins/*.test.mjs`: 40 pass.
- The worktree is clean afterwards.

**Sandbox and network:**
- All of these refuse, and the listener sees 0 / 0 (the self-test row, re-run): fetch, XHR, WebSocket, EventSource,
  beacon, CSS, images, preconnect and prefetch, workers, frames, WebRTC, WebTransport, `file://`, `rig://app`,
  another plugin's origin, `%2e%2e` and `..%2f`, symlinks, and the navigations.
- **Teardown window** (ran, prototype). `teardown` removes the rule list and the navigation delegate while the process
  can live up to 2 s. A page firing fetch, img, beacon, `location` and `a.click()` at the loopback port every 1–5 ms
  got 0 connections in 3 runs with the lane's sequence and 0 in 2 with the rule list kept.
- **Mutation spot-checks (ran):**
  - Turning LinkPreconnect back on (in `featuresOff` and `required`) fails `plugins-escape` with "the listener saw
    1 TCP / 0 UDP (connected, no request)", which matches LANE.md.
  - Dropping `PLUGIN_GRANTABLE` from `pluginGate` fails the N9 tests.
  - Dropping the `up`-before-`msg` guard fails a unit check.
- **TOCTOU (reasoned):** `readVerified` hashes and serves the same buffer, so a swap after the hash can't be served. It
  opens every component `O_NOFOLLOW`. Install re-checks sizes and re-parses the copied manifest.
- **Other plugins:** storage, settings, Keychain service, scheme handler and rule list are all keyed by the runner's
  own id, and each view has its own non-persistent store and process (reasoned, plus the self-test's pid check).

**Off by default (reasoned):**
- `RigPlugins.make` returns nil before any store or folder exists. Nothing writes `RigPluginDeveloper` or
  `RigPluginsOff` (grep of `native/apple/Sources` and `app/js`), and no rigShell method writes arbitrary defaults.
- `__rigShell.pluginAct` exists on the Mac page, but `plugin-actions.js` loads only when Swift calls it.

**Privilege:**
- `rig.act` is checked against both the manifest and the 24-name list, in Swift and again in JS, with the mirror test
  between them.
- The device, `by`, tier and session come from Swift's stamp. `pluginMessage` builds the remote-host message from
  `name` and `args` only.
- remote-host refuses MAC_ONLY again. The bridge row shows forged fields are ignored.
- The remote phone has its own remote-host instance and cannot reach `pluginAct`.

## Scratch artefacts (not committed)

Everything is under the review session's scratchpad
(`/private/tmp/claude-501/-Users-pengye-Documents-projects/3f0ede0f-bc84-409e-a200-017127d2fda7/scratchpad/`):
- `unit/main.swift` (S1, S2, N1);
- `wk/proto/{main.swift,Copied.swift,*.js}` (S3, S4, teardown);
- `node/dedupe.test.mjs` (S5);
- `mut/`, `mut-app/` (mutants).

The check.sh cache I created was deleted.

## Round 2 (a00613d0..05d03ee9: 4b05e0b8, cd446268, 05d03ee9)

### Verdict: MERGE AFTER FIXES

The Round 1 fixes hold: S1-S6, N1-N4 and N6, each checked below. So do the three new stop-state fixes; I attacked
each one in a harness that runs the lane's own `RigPluginRunner.swift`.

One new item must be fixed: S7. The S3 queue answers 503 to a legitimate plugin whose entry module imports about
50 or more files, so that plugin never starts. The fix is one constant and a doc line.

### Gates (ran)

- **App and self-test:** `bash tools/mac/check.sh --rev lane-pl2 --stage apple-mac,selftest --jobs 3` at 05d03ee9:
  - apple-mac PASS (1 warning, RigApp.swift);
  - selftest PASS: 66 checks, every required one passed, 59.2 s.
  - `plugins-reload`, `plugins-migrate` and `plugins-fetch` passed. `plugins-fetch`: suspended after 93 ms, 100
    answers of 503, footprint 786 → peak 846 MB, 0 reads on the main thread.
- **Swift unit:** `bash tools/plugins/swift-unit.sh`: ok 618.
- **Node:** `node --test test/unit/plugins/*.test.mjs`: 40 pass.
- **Mutants (ran, each one killed):**

  | Mutant | Failed checks |
  |---|---|
  | `upFeatures` reduced to `["rtc"]` (Round 1 N3) | 3 |
  | no storage bucket | 1 |
  | abort not checked before the read | 5 |
  | no skeleton redaction | 2 |

- The worktree is clean afterwards. I deleted my check.sh cache.

### S-item (must fix)

#### S7. The scheme queue's 32-request wait cap answers 503 to an ordinary module graph, and the plugin never starts

- **Where:** `RigPluginRunner.swift:586` sets `maxWaiting = 32`, and `:679` answers `.busy` with 503.
- **What happens:**
  1. A module's static imports are fetched concurrently.
  2. Past 2 running reads and 32 waiting ones, every further request gets 503. The bucket is not involved: its burst
     is 100.
  3. The module graph fails, so the entry never runs and never says `hello`.
  4. The plugin is dropped, restarted after 1 s and then 5 s, then Stopped, with the reason "no hello".
  5. The 503s also count toward the rate-limited suspension.

  Nothing in api.md §12 tells a plugin author about this limit, and the spec allows 2000 files.
- **Shown:** ran. `wk/proto3` contains the lane's new `RigPluginScheme`, `RigSchemeQueue` and `harden`, copied
  verbatim, under the stub runner. The plugin's files are tiny modules.

  | Entry module | Requests | Reads | 503s | Did the entry run? |
  |---|---|---|---|---|
  | 30 static imports | 32 | 31 | 0 | yes |
  | 40 static imports | 42 | 41 | 0 | yes |
  | 60 static imports | 62 | 50 | 11 | no |
  | 150 `import()`s | 152 | 63 | 88 | 62 loaded, 88 failed |

- **Fix:**
  - A waiting job holds no file bytes, only a task reference and the path's strings, so the wait queue doesn't need
    the small cap for memory. Let it hold `RigPluginFiles.maxFiles`, or at least the bucket's burst. Then only the
    bucket answers 503.
  - Do not take a bucket token for a cache hit.
  - Add a self-test or unit case: an entry that imports 100 modules runs.
  - Ask PL1 to add "own-origin requests: 20 a second, burst 100" to api.md §12.

### Round 1 items, re-checked

- **S1 holds** (ran: my Round 1 E1 repro). Upgrading over an enabled plugin now gives `enabled: false` in both the
  answer and the store. The self-test's `plugins-reload` row covers it too.
- **S2 holds** (ran: the same E4 repro).
  - 100 `storage.set` calls against a 125k-integer data.json take 1 ms; before the fix they took 1568 ms.
  - After `flushStorage()`, the keys on disk match the keys in memory.
  - Remove with a write pending: the folder stays gone.
  - The bucket mutant is killed.
- **S3 holds** (ran: `wk/proto3`, the same abort flood).
  - Peak footprint 371 MB; it was 2956 MB. The stub never suspends, so this measures the caps alone.
  - 191 reads, 566 answers of 503, 44 aborted requests never read, 0 reads on the main thread.
  - At a steady rate under the bucket (one batch of 19 fetches of 32 MiB a second, 0 answers of 503), the cost stays
    bounded: peak 242 MB, about 0.25 core, main-thread gap 56 ms.
- **S4 holds** (ran). The page sees `speechSynthesis` as `undefined`, and the `sp` fail-closed check's mutant is
  killed.
- **S5 holds.**
  - The `plugins-reload` row shows session 460065336244 → 460065336245, and the new acts ran.
  - My node repro, given the per-view sessions Swift now stamps, runs `droneToggle` twice (ran).
- **S6 holds** (`RigPlugins.swift:121`, and the `plugins-reload` row).
- **N1 holds** for invisible characters, marks, controls and ZWJ (ran). Visible rewrites still pass, which is
  expected: a space, a different case, full-width digits, hyphens.
- **N2 holds** (ran). With a WKPreferences subclass that hides `_setDNSPrefetchingEnabled:`, `harden` reports
  `["DNS prefetching"]`, and `makeView` refuses the run.
- **N3 holds** (mutant). **N4 holds** (the `plugins-migrate` row). **N6 holds** (`committed` fails at pid 0; reasoned).
- **The cache is keyed by path only.** Each view has its own handler and the files map can't change during a run, so
  this equals keying by path and hash (reasoned). An edit to a file on disk after its first read is not seen until the
  next run, but the bytes served are the verified ones.
- **The `/~f/` streams can't be reached in PL2.** Nothing sets `handleFile`, so they answer 404. Their missing cap is
  PL3's.

### Stop states: what I tried

The harness is `wk/stops`. It compiles the lane's `RigPluginRunner.swift` as is, with a stub `RigPlugins`, the real
`channel.js` and `page.js`, and a real plugin page that ignores `stop` and keeps calling `rig.act`, `storage.set` and
`ui.notify` every 150 ms. I ran it.

| Scenario | Result |
|---|---|
| Stop while running | 0 acts after the stop; stopped at about 2.0 s; waiter answered |
| Stop mid-migration; its answer lands in the grace | stored v2, `welcome`, no `.ready`; 0 acts; waiter answered |
| Stop during migration, then SIGKILL at 300 ms | Stops at once with no restart; waiter answered |
| Two stops 300 ms apart | One teardown; both waiters answered |
| `start(user: true)` inside the grace | Ignored; ends stopped (R2-N2) |

### N-items (optional)

1. **R2-N1. A stopping plugin can still show `ui.notify` toasts**, and `status`, during the 2 s grace.
   - Ran: in the migration scenario, `NOTIFY notice 3` appeared 750 ms after Disable, from a plugin that was never
     running.
   - Acts are refused unless the plugin is running. Refuse `ui.notify` the same way (`RigPluginPolicy.swift:858`, or
     in the runner as for `.act`).
   - `storage.set` during the grace is fine ("tidy up").
2. **R2-N2. A user start inside the stop grace is dropped while `RigPlugins.start` answers "started."**
   - Where: `RigPluginRunner.swift:123`.
   - Ran: Disable, then Enable and Run within 2 s, leaves the plugin stopped with no error.
   - Fix: answer "stopping", or queue the start for after the teardown.
3. **R2-N3. LANE.md item 15 says big-file reads go on "until the plugin is suspended".** At 20 a second or fewer
   nothing is refused, so the plugin is never suspended. The measured cost is bounded (above); fix the wording.
4. **R2-N4. A `storageSet` after `remove` rebuilds the memory cache entry**, so a later reinstall of the same id
   inherits it.
   - Ran: the store answered `["ghost"]`.
   - It can't be reached in PL2: `RigPlugins.remove` tears the runner down before `store.remove`, and frames from a
     dead session are ignored.
   - Hardening: `dropStorage` could fence the id until the next install.
   - Separately, a crash or force quit loses up to `writeDelay` (0.25 s) of storage writes. That is accepted.
5. **R2-N5. For PL3: a `.hostCall` is not gated on the plugin running**, unlike `.act`
   (`RigPluginRunner.swift:236`). A stopping importer's `fs` / `out` / `convert` calls would run during the grace. It
   can't be reached in PL2, where `extraMethods` is empty.
6. **Round 1 N7 (install on the main thread)** is deferred to PL4 by the author (LANE.md item 14). Fine.

### Scratch artefacts (round 2, not committed)

Everything is under the same scratchpad:
- `unit/main.swift` (S1, S2, N1, the storage races);
- `wk/proto3/` (S3, S4, S7);
- `wk/stops/` (the stop states);
- `wk/n2/` (N2);
- `node/dedupe-r2.test.mjs` (S5).

## Round 3 (bb3ed6c7..94d22229: 19d229ec, 94d22229)

### Verdict: MERGE

- S7 is fixed, and the "first request free" rule does not open a new flood.
- R2-N1, R2-N2 and R2-N5 are fixed.
- Nothing new must be fixed.

### Gates (ran)

- **App and self-test:** `bash tools/mac/check.sh --rev lane-pl2 --stage apple-mac,selftest --jobs 3` at 94d22229:
  - apple-mac PASS;
  - selftest PASS: 67 checks, every required one passed, 59.8 s;
  - `plugins-graph`: the entry importing 100 modules ran, 150 `import()`s loaded, 250 modules served, 0 answered 503;
  - `plugins-reload`: "a start in its grace runs after it" (R2-N2);
  - `plugins-fetch`: suspended after 100 ms, 0 reads on the main thread.
- **Swift unit:** `bash tools/plugins/swift-unit.sh`: ok 633.
- **Node:** `node --test test/unit/plugins/*.test.mjs`: 40 pass.
- The worktree is clean afterwards. I deleted my check.sh cache.

### S7: `RigSchemeGate`

All of these ran in `wk/proto4`, which holds the lane's 94d22229 `RigPluginScheme`, `RigSchemeQueue`,
`RigSchemeGate` and `harden`, copied verbatim, under the stub runner.

- **Module graphs now load.**
  - 60 static imports: the entry ran, with 0 answers of 503. In round 2 it got 11 and never ran.
  - 150 `import()` calls: 150 loaded, 0 answers of 503. In round 2, 88 failed.
- **The free first request is bounded by the files map.** I ran a plugin with 1990 listed tiny files, fetched all at
  once, which is near the 2000-file install cap:
  - all 1990 answered 200 in 108 ms;
  - host footprint 23 MB;
  - main-thread max gap 62 ms, the same as this harness's idle baseline.

  Then 300 repeats: 100 answered 200 and 200 answered 503, so repeats pay the bucket.
- **The pass is keyed by the decoded path.** Every variant took a token (answered 503 once the bucket was empty):
  `/t0.txt?x=1`, `/t%30.txt`, `/T0.txt`, `/nope.txt` and `/t1.txt#f`. Another host or a method other than GET makes
  `listedPath` nil, so those pay too (reasoned).
- **Worst case per view:** every listed path is free once, so at most 2001 requests and 64 MiB of reads (the
  install's total cap), two reads at a time.
  - The wait list holds files + 100 jobs with no bytes in them.
  - A restart makes a new view with a fresh `seen` set. Restarts are bounded by the crash policy and by the user.
- **Abort flood:** peak footprint 242 MB, 505 answers of 503, 118 aborted requests never read, 0 reads on the main
  thread. The stub runner never suspends, so this measures the caps alone; it was 2956 MB before round 1.
- **The deviation is right: cache hits should not be free.** A cache hit is a main-thread reply of up to 1 MiB. A
  module graph only needs first requests, and those are free. A free cache hit would bring back an unlimited
  main-thread flood. I agree with the author.

### Revert claims spot-checked (ran)

| Mutant | Result |
|---|---|
| Repeats free | killed: 1 of 633 checks failed |
| `ui.notify` allowed while stopping | killed: 1 of 633 checks failed |
| Unlisted paths free once (my own, not in LANE.md's table) | killed: 1 of 633 checks failed |

### Stop states, re-run (`wk/stops`, the lane's 94d22229 `RigPluginRunner.swift`)

- **R2-N1 is fixed.** Stopping during `settings.migrate` now shows 0 notices; in round 2 it showed 1. Acts still 0,
  `storage.set` still works in the grace, and the waiter is answered.
- **R2-N5:** the runner and the session both refuse host calls while stopping, and the mutant "host calls while
  stopping" is in the author's table. I did not re-run it, because `extraMethods` is empty in PL2.
- **R2-N2 (reasoned).** `whenStopped` runs after the earlier waiters, in order, and `start` then asks the store again.
  So a Reload's install runs first and lands disabled (S1), and the queued start answers "not enabled". After a
  Remove, the queued start finds no plugin. My harness calls the runner directly, so for this one I rely on the
  self-test's `plugins-reload` row.

### Notes (none must be fixed)

- **Round 2 R2-N4 is left as is.** A `storageSet` after `remove` would rebuild the cache entry. The author documents
  it (LANE.md item 17), and it can't be reached in PL2.
- **The `/~f/` streams' cap is PL3's,** as noted.

### Scratch artefacts (round 3, not committed)

- `wk/proto4/` (S7, the free-first flood, the variants, the abort flood);
- `wk/stops/` (re-run);
- `mut3/` (the mutants; deleted after the run).

## PLCI speech gate (8bffcb89..7dd1f4d0: 61d93de4, c02cc403, 7dd1f4d0)

Verdict: **OK to keep, with one fix (P1) before the gate is trusted on macOS 14 and on macOS 15.0**. P1 is a fail-open
path, but a narrow one: it needs an unrelated end of the probe's process inside a window of about 1.5 s. Everything
else fails closed. Most of this was reasoned from the code. What I ran is marked **ran**.

### 1. Can a plugin page reach speech on WebKit 7620/7621?

No (reasoned). `channel.js:49` now uses `'speechSynthesis' in w` and never reads the property, so the `up` frame does
not kill the page. A plugin that reads `speechSynthesis` itself builds the object, which sends a Speech* message that
is gated `EnabledBy=SpeechSynthesisAPIEnabled`, and the UI process kills that page's WebContent process. Only that
plugin's process ends, because each plugin page has its own process (rounds 1 to 3). `RigPluginRunner.swift:401`
counts it as a crash: `failed`, then backoff of 1 s and 5 s, then Stopped after 3 in 10 minutes. That is acceptable.
It fails safe and harms no other plugin.

- **P2 (N).** The exit text shown to the user is "its process ended (<reason>, after its page committed)". Nothing
  points at speech, so a plugin author will hunt for a crash. A line in the plugin API notes, or a hint in the exit
  text when the gate is `.gated`, would help.

### 2. Can the probe be fooled or raced?

No plugin can fool it (reasoned). `RigPlugins.swift:332` runs the probe before the first start and keeps any non-nil
verdict for the launch. Until there is a verdict, no plugin page exists to interfere. The probe has its own
non-persistent store, its own process and `harden()`. It does load a page with a nil base URL, but that is our own
fixed script.

The probe can still be wrong without anyone attacking it.

- **P1 (S, fail open).** `RigSpeechGate.verdict` (`RigPluginPolicy.swift:515`) returns `.gated` for 'present' plus
  **any** end of the probe's process (`RigPlugins.swift:463`; the probe does not implement the
  `_webView:webContentProcessDidTerminateWithReason:` SPI, so it cannot tell why the process died).
  - **The scenario:** the deployment target is macOS 14.5 (`project.yml:15`). On macOS 14 (WebKit 7618), and as far
    as I know on macOS 15.0 (7619; I have not checked that build number), the probe should say `open`, and every
    plugin is then refused. Suppose instead the probe's WebContent process is jetsammed or crashes in the roughly
    1.55 s between 'present' and 'open', for example on a Mac under memory pressure at launch.
  - **The result:** the verdict is `.gated` and is cached for the launch. Plugins then run with `sp: "present"`
    accepted, on a WebKit where the API works. S4 is back for that launch.
  - **Status:** reasoned, not run. I have no open WebKit to try it on, and forcing a jetsam in the window would need
    an extra harness.
  - **Fix:** only allow `.gated` when the WebKit build is one we know is gated. For example, take the first component
    of `Bundle(for: WKWebView.self)`'s `CFBundleVersion` (20621.3.11.11.3 on the runner) mod 1000, and require it to
    be in 620...621. Treat 'present' plus an end of the process on any other build as nil, which refuses this start
    and asks again. Also record the termination reason via the SPI, as the runner already does. Add a row to
    `testSpeechGate` for "present, ended, build 7618 → nil".
- **P3 (N, fails closed).** On a gated WebKit under heavy load, the kill could reach the UI process after the probe's
  1.5 s 'open' timer has fired. The verdict would then be `.open`, cached for the launch, and every plugin refused
  until a relaunch. This is safe, but it is a confusing failure. Possible fixes: do not cache `.open` if the process
  ends within, say, 1 s after it, or lengthen the 1.5 s timer.
- **P4 (N).** The probe page is killed on purpose. That is safe today because nothing shares its process. If WebKit
  ever put it in the same process as another view (for example a related view or a shared process pool), the kill
  would take that view with it. A one-line assert or comment, saying the probe must have a process of its own,
  would keep this from being lost.

### 3. Any other path that fails open?

None that I found besides P1 (reasoned).

- A nil verdict (time-out, no message, or a page that ends before 'present') refuses the start with
  `restart: false` (`RigPluginRunner.swift:141-146`).
- An `open` verdict refuses.
- A missing switch in the probe is only logged. Even so, the plugin view still requires `featuresOff`, so a WebKit
  without the switch runs no plugin.
- The `up` check (`RigPluginPolicy.swift:704`) accepts only the exact string "present", only for `sp`, and only when
  gated. "object", "function", "?" and an rtc of "present" all still end the run (unit rows, **ran**).

### 4. Do the tests fail without the fix?

Ran in a scratch copy of 7dd1f4d0 (`plci/`, deleted after the run). The worktree was not touched.

- `node --test test/unit/plugins/channel.test.mjs`: 7/7 pass. Reverting `channel.js:49` to `typeof w.speechSynthesis`
  gives 2 failures, including "the up frame never reads speechSynthesis".
- `tools/plugins/swift-unit.sh`: 671 ok.
  - Mutant 1 drops `&& speechGated` from the `up` check. It fails "sp present with no speech gate ends the run".
  - Mutant 2 drops `, ended` from the verdict. It fails `speech gate ["present"] ended false`.
- **Not covered by any automated test:** the probe page, `RigPlugins.speechGate`'s cache and waiters, and the
  runner's switch. Only the self-test covers them, and only on a gated WebKit. No test covers P1.
- **CI:** run 47093381909 (native-core, 7dd1f4d0) is still in progress. `build-test (macos-15)` is running and
  `remote-webkit` is queued. So, as the lane notes say, there is no green macos-15 run yet. Check it before relying
  on the gated path.

### Items

1. **P1 (S):** pin `.gated` to WebKit 7620/7621 (or a positive termination signal), and add a unit row.
2. **P2 (N):** make the exit text or the docs mention speech when a gated plugin's process ends.
3. **P3 (N):** an `.open` verdict caused by a slow kill locks out plugins for the launch.
4. **P4 (N):** note that the probe must have a process of its own.
5. Wait for a green macos-15 run of 7dd1f4d0 (47093381909).
