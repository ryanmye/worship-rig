# PL4 skeptic review (Settings › Plugins, Mac)

Reviewed: `lane-pl4` cfe54bb4..e523ad69 (3 commits), against worship-rig-plugins 7eba0d1 (spec/api.md §5 and §10,
spec/permissions.md), PLUGINS-PROPOSAL.md §4.3, §4.5 and §5, PL2-LANE.md, pl2-skeptic.md (S1, N7, R2-N4), and the PL3
mid-way security review (wt-pl3 a6d934d7, N1). LANE.md was treated as a set of claims to test.

"Ran" means I ran it and quote the output. "Reasoned" means I read it from the code and did not execute it. Every probe
and mutant ran in scratch copies, never in the worktree.

## Verdict: MERGE AFTER FIXES

The approval gate, the off-switch, the install queue, the form's write-only secrets and the Remove fence all hold, and
the gates pass. Three things must be fixed first:
- a secret the user replaces or clears is logged in plain text from then on (S1);
- the host checks approval only when a plugin is enabled, not when it starts, so an enabled entry with no approval
  runs (S2);
- the upgrade re-prompt that the PL3 review asked PL4 to own (wider read `types`) has no test: a mutant that ignores
  it passes every suite (S3).

Each fix is small.

## S-items (must fix)

### S1. A replaced or cleared secret is no longer redacted: the plugin's next log shows it in plain text

- **Where:** `RigPluginPolicy.swift:1042-1046` (`settingsChanged` replaces `settings`), `:975-980` (`secretValues`
  reads only the current `settings`), `:366` (`redact`).
- **Scenario:**
  1. A running integration has token `hunter22` from its `welcome`.
  2. The user types a new token in Settings › Plugins and saves it (or ticks Clear).
  3. The plugin still holds `hunter22` in memory and logs it.
  4. The line reaches NSLog, the runner's `recentLogs` and the page's Log overlay unredacted.
  api.md §5.1 says of a secret "Rig masks it and never logs it". This lane created the path: before `settingsChanged`,
  a session's secrets could not change.
- **Shown (ran):** a probe in a scratch copy of `tests/plugins/main.swift` printed:
  ```
  PROBE P1 before change: ["before •••"]
  PROBE P1 after replace: ["old one hunter22"]
  PROBE P1 after clear: ["cleared brand-new hunter22"]
  ```
  The existing test `testSettingsChanged` checks only that the new secret is redacted.
- **Fix:** keep every secret value the session has held (welcome, migrate and each change) and redact all of them.
  Add the probe's two cases (replace, clear) as tests.

### S2. Approval is enforced at Enable only; `start` and launch trust `enabled`

- **Where:** `RigPlugins.swift:111-116` (`launch` starts every enabled integration), `:122-140` (`start` checks
  `store.isEnabled` and the required settings, never `RigPluginGrants.covers`), `:300-305` (`notApproved`, used only by
  `pluginSetEnabled`).
- **Scenario:**
  1. On the base build (cfe54bb4, PL2), `pluginSetEnabled` had no gate (`RigPlugins.swift:226-228` at cfe54bb4).
  2. A developer who enabled a plugin there has `rigPlugins.<id> = {enabled: true}` with no `approved`.
  3. After updating to this lane, the integration auto-starts at launch and Run works.
  4. The row shows Disable, as for an approved plugin, so the sheet never appears.
  LANE.md's claim "The host is the authority" is true of the enable switch only. Any later path that sets `enabled`
  (PL6 package install, a PL3 or PL7 change, a restored UserDefaults) would bypass the sheet the same way.
- **Shown:** reasoned. The only `setEnabled(…, true)` callers outside the page are in the self-test (`grep`), so today
  the PL2-era state is the reachable case.
- **Fix:** in `start`, refuse with `needs approval` when `notApproved(id) != nil`, before both branches. Optionally,
  at `init`, clear `enabled` on entries that aren't covered so the row shows Enable, which opens the sheet. Add a unit
  test or a self-test step with an entry that is enabled but not approved.

### S3. The wider-`types` upgrade (PL3 mid-way N1) has no test; a mutant that ignores it passes everything

- **Where:** `RigPluginGrants.swift:36-40`, `plugin-sheet.js:141-144`, tests in `tests/plugins/main.swift`
  `testGrants` and `settings-ui.test.mjs` "an upgrade shows only the new permissions".
- **Scenario:** v2 keeps the read entry's label and widens `types` from `[".wav"]` to `[".wav", ".plist", ".sqlite"]`.
  The code is correct today: canonical-JSON identity makes the entry new, and the sheet shows it again (ran:
  `addedPermissions` gives the whole widened entry, worded `Read a folder you pick: “L” (.wav, .plist, .sqlite files
  inside)`). But nothing pins this rule.
- **Shown (ran):**
  - Swift: I replaced the list identity with "the entry's label, else canonical JSON". `tools/plugins/swift-unit.sh`
    printed `ok 689`, so the mutant survived.
  - JS: the same mutant in `addedPermissions` gave `# pass 9  # fail 0` for `settings-ui.test.mjs`.
  - The only read-entry test (`a changed read entry is a new one`) changes the label, which the mutant still catches.
- **Fix:** add the same-label, wider-`types` case and a changed-`pick` case to `testGrants` and to the node test.

## N-items (optional, or decide)

### N1. `pluginApprove` binds to the version string, not to what the sheet showed

- **Where:** `RigPlugins.swift:308-315`; the page sends `approve(p.id, p.version)` (`settings-plugins.js:244-247`).
- **Scenario:** a developer's Reload usually keeps the version.
  1. The sheet is open for 1.0.0 asking P1.
  2. A second install of 1.0.0 asking P2 commits.
  3. Allow records P2, which the user never saw.
- **Shown:** reasoned. This can't happen from today's page: `busy` blocks a second install, and the modal overlay
  covers Settings while the sheet is open. So this is defence in depth.
- **Fix:** the page sends the canonical JSON (or a hash) of the `permissions` it worded, and the host compares it.

### N2. A downgrade, then an upgrade back, is quiet; Disable doesn't "take them back"

- **Where:** `RigPluginStore.swift:83-101` (`approved` survives every install), `settings-plugins.js:208-215` and
  `:264`.
- **Scenario:**
  1. v1 asks `net` to the internet, and the user allows it.
  2. v2 drops it and installs quietly.
  3. v3 asks for it again. permissions.md says "one that asks for more shows the sheet again", but v3 installs quietly.
  The Permissions overlay says "To take them back, disable or remove the plugin". Disable keeps `approved`, so Enable
  grants everything again without a sheet.
- **Shown (ran):** probe `PROBE P2 downgrade covered: true; then back up covered (approved kept big): true`. This is
  LANE spec question 6. It isn't a consent bypass, because the user did approve those permissions once.
- **Fix (suggested):** when a commit is covered, shrink `approved` to the new request. Reword the hint ("Remove it to
  take them back"), or make Disable forget the approval.

### N3. Seam with PL3: set identity here, index binding there

- **Where:** `RigPluginGrants.swift:36-40` compares read entries as a set. PL3 `RigPluginImports.swift:288-291`
  (wt-pl3 a6d934d7) matches a stored pick to `read[index]` by index and `pick`.
- **Scenario:**
  1. v1 has `read: [A, B]`, both folders. v2 has `read: [B, A]`, which is "nothing new", so it installs quietly.
  2. PL3 hands the folder the user picked for A to entry 0, which is now B, with B's types.
  3. Separately, for a wider-`types` upgrade this sheet asks again, but it doesn't say that the earlier pick will be
     reused with the wider types (PL3 N1).
- **Shown (ran):** `PROBE P2 reordered read entries covered: true`. The PL3 side is reasoned from wt-pl3.
- **Fix:** whichever of PL3/PL4 merges second drops the stored picks whose read entry changed or moved, on commit, or
  binds picks to the entry's canonical JSON.

### N4. Reload doesn't check that the folder still holds the row's plugin

- **Where:** `RigPlugins.swift:255-259`.
- **Scenario:**
  1. The folder remembered for plugin A now holds plugin C, which is installed, approved and enabled.
  2. Reload on A's row installs C's new code over C, and the quiet path enables C again (`before.get(C).enabled`).
  3. A is untouched.
  No permission is widened, but the user asked to reload A.
- **Shown:** reasoned.
- **Fix:** after staging, refuse and discard when `staged.manifest.id != id`.

### N5. A content pack that becomes a code plugin installs quietly

- **Where:** `RigPluginGrants.covers` doesn't compare `kind`.
- **Scenario:**
  1. A content pack, whose `permissions` must be `{}`, is approved, so `approved = {}`.
  2. v2 is an integration with `{}`. That is covered, so it installs quietly and is enabled again.
  3. It auto-starts at the next launch.
  The user never saw a sheet for a plugin that runs code. The impact is low because it holds no permissions.
- **Shown (ran):** `PROBE P2 content {} -> code {} covered: true`.
- **Fix:** treat a change of `kind` as new.

### N6. A `$setting:` network host is worded without its value or default

- **Where:** `plugin-sheet.js:103-111`.
- **Scenario:** `net: [{host: "$setting:host", scope: "internet"}]` with a `text` setting whose default is
  `evil.example`. The parser accepts it (ran: `PROBE P3b parsed … default host=["host": evil.example]`).
  - The sheet says "Connect to the address in its “host” setting, port 443, on the internet" and never names
    `evil.example`.
  - A later version can change the default with no new permission. Until the user saves the form, the new default is
    used.
- **Fix:** word the current value or default in the line, for example "(now: evil.example)". This is also a
  spec-wording question for PL1.

### N7. The form can't be saved with an empty `lan-host`, or an empty `number` that has no default

- **Where:**
  - `settings-plugins.js:296-301` sends every non-secret field.
  - `plugin-sheet.js:219-221` turns an empty host into `''`, and `:211-212` makes an empty number with no default an
    error.
  - `RigPluginPolicy.swift:465`: `lan-host` must match `{1,253}`.
- **Scenario:** a plugin with an optional `lan-host` and no default. Changing any other field and saving answers "Not
  saved: doesn't fit the field (host)". A number field with no default blocks Save with "Type a number." api.md §5.2:
  "A field with neither value nor default is absent from the object."
- **Shown:** reasoned. The suite's form fixture fills every such field.
- **Fix:** send no value for an empty optional field, and let the host drop the key.

### N8. The quiet path ignores the host's answers; re-enabling after a quiet upgrade is untested

- **Where:** `settings-plugins.js:208-215`.
- **Scenario:** if `setEnabled` answers `needs approval` (the JS and Swift mirrors disagree) or `start` answers `fill
  in its settings first` (v2 adds a required field), the status still says "It asks for nothing new." and nothing
  says that it stayed off or didn't start.
- **Shown (ran):** a mutant that re-enables after every quiet upgrade (`if (prev && prev.enabled)` changed to
  `if (true)`, which turns on a plugin the user had disabled) passed the mac settings suite, 38/38.
- **Fix:** report a refusal, and add the disabled-before-upgrade case to the upgrade test.

### N9. Swift pushes `pluginChanged` into the main page with Settings closed

- **Where:** `RigPlugins.swift:374-384`; `runnerEvent` calls `changed()` on every log, status and state event.
- **Scenario:** LANE.md says pushes happen "only while the Plugins category is on show". That is true of the page's
  `refresh` (`settings-plugins.js:155-157`), not of the push. A chatty plugin costs one `callAsyncJavaScript` in the
  main page every 0.3 s during a performance.
- **Shown:** reasoned.
- **Fix:** cheap, but it should be gated. For example, the page tells Swift when the category is shown or hidden.

### N10. Nits

- `BACKLOG.md:204` is 136 characters.
- `rig-plugins.js` (main page) sits in `app/js/native-plugin/`, beside `channel.js` and `page.js` (plugin side). That
  is harmless today because they are loaded by name, but it is a maintenance trap.

## Claims checked and found true

- **Switch off:**
  - `rig-plugins.js` is added only in `RigHost.attachPlugins` (`RigHost.swift:221-233`). The switch is read once at
    launch (`:192-197`), so toggling it while the app runs changes nothing until the next launch.
  - Ran:
    - the settings suite's "switch off: no category, no DOM, no request for its modules, no plugin call";
    - the node test "switch off: nothing … loads";
    - self-test `plugins-off: … no rig.plugins or Plugins category`.
  - The shell router answers rig://app main frames only (`RigShellRouter.swift:37-41`), and remote-ops has no plugin op.
  - Not claimed by this lane: base `main.js:1697-1714` defines `__rigShell.pluginAct` / `pluginNotify` with the
    switch off (PL2's).
- **Install:**
  - Off the main thread, and it lands disabled (`commit` → `setEnabled(false)`).
  - Ran: swift-unit `note: N7 48 MiB staged in 46 ms; the call took 0.01 ms`; self-test `plugins-ui: 48 MiB installed
    off the main thread (largest main gap 12.0 ms)`.
- **The sheet:**
  - A first install lists everything, an upgrade lists only what is new, and Allow is the only enable path the page
    has. Ran: the suite's sheet and upgrade tests.
  - The host refuses `pluginSetEnabled` without approval and refuses another version. Ran: self-test `plugins-ui`
    (`enableEarly`, `approveWrong`).
- **Secrets in the form:** `RigPluginForm.view` drops them. The box is empty and `type=password`. Clear sends null, and
  an empty box sends nothing.
  - Error text and `pluginList` carry keys, never values.
  - No localStorage is written (only `writeLastCat`).
  - The DOM uses `textContent` / `setAttribute` only (`settings.js:217-236`), so there is no injection path from
    plugin text.
- **Required settings** block Run on the host (`needsSettings` in both `start` branches) and in the row. Ran: self-test
  `startMissing`.
- **Remove:**
  - Deletes `<Plugins>/<id>`, `forget` drops `approved`, `source`, settings and `enabled`, `forgetSecrets` deletes the
    Keychain service, and the runner is dropped (logs too).
  - The fence holds until the next commit. Ran: swift-unit R2-N4 cases; self-test `Remove kept content and fenced
    storage`.
  - A reinstall inherits nothing I could find.
- **TOUCH3 [v6]:** it fails the same way at cfe54bb4 (ran: base `SETTINGS_MODES=v6` 27/28, `✗ [v6] TOUCH3 …`), so it
  isn't this lane's.
- **Mutation spot-checks (ran):**
  - The overlay not owning Esc fails 6 Plugins tests ("Settings is still open").
  - Dropping the `exports` line fails 2 node tests; dropping the `convert` line fails 1.
- **Text cleaning:**
  - Every plugin string drawn goes through `cleanPluginText` / `cleanPluginName`.
  - A 5000-character label with U+202E became a 231-character line (ran).
  - A choice whose label cleans to empty falls back to its raw `value` (`settings-plugins.js:334`). That value is
    1–64 characters, but it isn't cleaned (cosmetic).

## Gates (ran, at e523ad69, one heavy job at a time, memory ≥ 63 % free)

| Gate | Result |
|---|---|
| `tools/plugins/swift-unit.sh` | ok 689 |
| `node --test test/unit/plugins/*.test.mjs` | 49/49 |
| `SETTINGS_MODES=mac node test/phase2/settings/run.mjs` (scratch copy with node_modules linked) | 38/38 |
| other settings modes (v6, app, fixture, bridge) | 119/120: the one fail is `[v6] TOUCH3`, as at the base |
| `tools/mac/check.sh --rev lane-pl4 --stage apple-mac,selftest --jobs 3` (own cache, deleted after) | apple-mac PASS (31 s, 1 warning); selftest PASS, 68 checks in 61.9 s; `plugins-ui` 1.1 s, plugin rows 24.4 s in all (fits PLCI's 75 s plugin budget); not required and not passing: `window-visible`, `window-timers` |

Not done: nobody opened Settings › Plugins in the running app, and the native folder panel was not exercised (as
LANE.md says). The Keychain contents after Remove were not inspected; `forgetSecrets` was read, not run.

## Round 2

Reviewed: `lane-pl4` rebased onto v2-native 81cc971c, tip 8c2755e8. The round-1 fixes are f946c592, and LANE.md's
"Round 1" evidence table is in 8c2755e8. I re-ran my round-1 probes against the new code, ran four of the author's
revert claims, and ran one gate. Every run was in a scratch export of 8c2755e8.

### Verdict: MERGE

S1 to S3 are fixed, and so are N1 to N10. One new N-item is below (R2-N1), and none blocks the merge.

### The S-items, re-probed (ran)

- **S1, fixed.** The session now masks every secret it has held, longest first, and the runner passes them to its
  next session. The probe printed:
  ```
  PROBE2 S1 after replace: ["old one •••"]
  PROBE2 S1 after clear: ["cleared ••• •••"]
  PROBE2 S1 nested: ["x ••• y"]            (old "hunter22", new "hunter22-longer")
  PROBE2 S1 next session: ["next session ••• •••"]   (pastSecrets from the previous session)
  ```
  The re-masking of lines already kept (`RigPluginRunner.settingsChanged`) was read, not run. The author's self-test
  mutant covers it.
- **S2, fixed.**
  - Both `start` branches now ask `notApproved` (`RigPlugins.swift:134` and `:151`), so `launch` does too.
  - `disableUnapproved` at init turns off a PL2-era entry (enabled, never approved). It leaves alone an approved
    plugin whose permissions include actions, notify, a `net` entry with a port, and a non-ASCII `exports` label,
    including after a same-version reinstall followed by Enable. So the stored approval round-trips and doesn't
    disable good plugins at launch. The probe printed `[] enabled=true`, `[]`, then `["org.example.pl2"]
    enabled=false`.
- **S3 and N3, fixed.** The wider-`types` entry and the reordered `[A, B]` → `[B, A]` both ask again now (`covered:
  false`). Dropping the last entry is still quiet (`covered: true`), and N2's shrink then makes asking for it again
  new.

### Revert spot-checks (ran; each mutant alone)

| Mutant | Result |
|---|---|
| N1: `RigPluginGrants.same` always true | Swift unit: `N1: not the same`, `N1: read order matters` (2 failed, 762 passed) |
| S2: `disableUnapproved` disables nothing | Swift unit: `S2: disabled []` (1 failed) |
| S3/N3: JS `read` compared as a set again | node: `sheet: an upgrade shows only the new permissions` fails |
| N8: my round-1 mutant (`if (true)` in the quiet path) | settings suite 37/38: the upgrade test fails (it passed 38/38 in round 1) |

All four match LANE.md's Round 1 table.

### Gate (ran: one heavy slot free, memory 63 % free, ports 8437/8438 free)

| Gate | Result |
|---|---|
| `SETTINGS_MODES=mac node test/phase2/settings/run.mjs` | 38/38 |
| `tools/plugins/swift-unit.sh` | ok 764 (the author's count; my probes add no `expect`) |
| `node --test test/unit/plugins/*.test.mjs` (worktree) | 51/51 |

I didn't run `check.sh` again. The self-test rows (S1 ring, S2 start/init, N1, N4, N9) rely on the author's 8c2755e8
run (68 checks, plugin rows 25.0 s of 75 s).

### R2-N1. The init-disable is silent (optional)

- **Where:** `RigPlugins.swift:102-103`. The only trace is an NSLog line. `pluginList` doesn't say why a plugin is
  off, and the row reads "Disabled" like any other.
- **Scenario:** a developer whose integration auto-started under the PL2 build launches this build. The integration
  doesn't start and nothing on screen says why. If they open Settings › Plugins, they see Disabled, and Enable opens a
  first-install sheet. Nothing is lost, and the sheet is the right outcome.
- **Scope:** only entries enabled without an approval that covers them. Today that means PL2-era state on developer
  Macs, behind the developer switch. Approved plugins are never touched (probe above), so this is a nit for 2.0.
- **Suggested:** return the ids from `disableUnapproved` in `pluginList` (for example `turnedOff: [...]`) and show one
  line in the category, like the safe-start line ("X was turned off: allow its permissions to turn it back on"), or a
  toast at launch.

**Nit:** after View › Reload Window, `pageWatching` stays true until the new page's Settings › Plugins is shown and
hidden. That costs a no-op `pluginChanged` call every 0.3 s while a plugin logs. Reasoned.
