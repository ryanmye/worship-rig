# Lane PL4: Settings › Plugins (Mac app)

Approved in DECISIONS D58 / D60 / D61 (cut C: everything behind the developer switch). The design is
`native/docs/PLUGINS-PROPOSAL.md` §5 (flows 1–3, the permission sheet), §4.3 and §4.5; this lane is its §7 row
"List, permission sheet, form, Remove, Run → hidden without the switch". Branch `lane-pl4`, rebased on 7dd1f4d0
(v2-native with PL2 and PLCI; first built on cfe54bb4). Nothing has been pushed. Round 1 of the skeptic review
(`native/docs/reviews/pl4-skeptic.md`, MERGE AFTER FIXES) is fixed: see "Round 1" under Evidence. The API contract
is PL1's spec at worship-rig-plugins 7eba0d1 (`spec/api.md` §5, §13, §15; `spec/permissions.md`).

## Design as built

```
developer switch on ─▶ RigHost.attachPlugins ─▶ WKUserScript app/js/plugin-host/rig-plugins.js (window.rig.plugins)
Settings (settings.js) ── rig.plugins? ──▶ category "Plugins" ── first shown ──▶ import('./settings-plugins.js')
settings-plugins.js ─▶ rig.plugins.* ─▶ __rigShell.call ─▶ RigShellRouter ─▶ RigPlugins (pluginList, …, pluginLogs)
RigPlugins.changed() (≤ 1 per 0.3 s) ─▶ __rigShell.pluginChanged() ─▶ rig.plugins.onChange ─▶ the list redraws
shared/plugin-sheet.js (pure): the sheet's words, the upgrade diff, the row states, the form's parsing
RigPluginGrants / RigPluginForm (pure Swift): the host's authority for the same rules
```

### The switch off: nothing exists (§4.3, extending PL2's guarantee to the UI)

- `rig-plugins.js` is not one of `app/js/native-shell/*.js` (the always-injected document-start files). RigHost adds
  it as its own user script only in `attachPlugins`, which runs only when `RigPlugins.make` made a host (the switch on).
  Switch off: no `window.rig.plugins`, no `__rigShell.pluginChanged`, no plugin text in the page at all.
- `settings.js` shows the Plugins category only when `rig.plugins.list` exists (native, macOS). Its module
  (`views/settings-plugins.js`, which imports `shared/plugin-sheet.js` and `shared/plugin-text.js`) is a dynamic
  import made the first time the category is shown. Switch off: no tab, no panel, no DOM, no request, no call.
- The v6 Settings lists `plugins` as a `mac` category, so it is kept only when today's Settings has the tab.
- The phone remote can't reach any of it: no remote-ops entry (checked by a unit test), and RigShellRouter answers the
  rig:// main frame only.
- The self-test's `plugins-off` row now also checks that the page has no `rig.plugins`, no `pluginChanged`, no Plugins
  category, and requested no `settings-plugins` / `plugin-sheet` / `plugin-text` module.

### The list

One row per installed plugin: name, version, kind, Unsigned badge, id, description, the state, the plugin's own status
light (`status.set`, while running), the last error, the required settings still empty, and the buttons. Folders that
failed to load (`store.problems`) are listed with why and a Remove.

| State shown | From `pluginList` |
|---|---|
| Running | `state: running` |
| Starting… / Stopping… / Restarting after a crash… | `starting` / `stopping` / `restarting` |
| Suspended until Rig restarts | `suspended` (§3.4: 100 rate-limited in a minute) |
| Stopped after crashing | `crashStopped` (new: the runner's crash rule, 3 in 10 minutes) |
| Stopped by an error | `failed` (sandbox, hello mismatch, probing) |
| Disabled | `enabled: false` |
| Stopped | otherwise |

The last error is the runner's `reason` for suspended, crash-stopped, failed and restarting rows, cleaned. The list
redraws every time the category is shown, and when Swift says something changed (state events, status, logs:
coalesced to one push per 0.3 s). Swift pushes only while the page watches: the view calls `rig.plugins.watch(true)`
when the category is shown and `watch(false)` when another category is shown or Settings closes (`pluginWatch`,
review N9), so a chatty plugin costs the main page nothing during a performance.

### Install from folder, and the permission sheet (§5 flows 2, 3)

1. **Install from folder…** asks RigPlugins for the native panel (PL2's `pluginInstallFromFolder`).
2. The copy and its hashes now run on a serial install queue (`RigPluginStore.stageAsync` → `stage`), never the main
   thread (PL2 review N7). The main thread then stops a running copy of the same id and `commit`s: the staged folder
   is renamed into place, installed.json written, older versions moved aside and deleted on the install queue, and the
   plugin disabled (S1). Only `commit` touches the store's state.
3. The page lists again and opens the sheet:
   - a first install (never approved): "If you allow it, it can:" and every permission in plain words;
   - an upgrade or reinstall: "Version x asks for n new permissions:" and only those (`addedPermissions`);
   - an upgrade asking for nothing new: no sheet. It is enabled again if it was, and started again if it was running
     (spec permissions.md: "An update that asks for the same permissions or fewer installs quietly"). One the user
     had disabled stays off; a host refusal is said ("It stays off: …", "It didn't start again: …"; review N8). The
     commit shrinks `approved` to the new request, so a later version asking again for what this one dropped shows
     the sheet (review N2).
   - another kind (content that now runs code): the commit forgets the approval, so the full sheet shows (N5).
   - an unsigned plugin adds "Not signed: nobody has reviewed this plugin." (spec text, verbatim).
4. **Allow and enable** calls `pluginApprove {id, version, permissions}` with the permissions the sheet worded. The
   host records the manifest's `permissions` as `approved` (with `approvedKind`) and enables. It refuses if another
   version is installed now, or if the installed version asks for other permissions than the sheet showed (a
   developer's reinstall of the same version while the sheet was open: review N1, `RigPluginGrants.same`).
   **Not now** and Esc leave it disabled.
5. The host is the authority, at Enable and at every start (review S2): `pluginSetEnabled {on: true}` and `start`
   (so launch's auto-start too) answer `needs approval` unless `RigPluginGrants.covers` (approved ⊇ requested). At
   init, RigPlugins disables every entry that is enabled without such an approval (an Enable from the PL2 build, or
   any later path that sets `enabled`), so its row shows Enable, which opens the sheet. Enable on a row goes to the
   sheet when anything is unapproved.

"Covers" (Swift `RigPluginGrants.added`, mirrored in JS `addedPermissions`): a list item not in the approved list
(compared as canonical JSON, so key order doesn't matter), a `true` switch not approved, a quota above the approved
one (2 GB by default for an importer that writes), any other changed value. Never approved covers nothing, not even
`{}`. **`read` entries compare by position** (review N3, the ruling for PL3's seam): PL3 binds the file or folder the
user picked to `read[index]`, so an entry that changed at all (its label, `pick`, or a wider `types`: PL3 review N1,
review S3) or moved to another index is new and asks again; entries dropped from the end ask nothing.

**The words** (`shared/plugin-sheet.js` `permissionLines`): one line per grant. Plugin text in them (read labels and
types, export labels, hosts, setting names) is cleaned with PL2's `cleanPluginText` (plainText rules: controls become a
space; bidi, invisible, tag characters and a 5th combining mark go). Where permissions.md gives wording, it is used:
"Add instruments to My Samples (up to 40 GB)", the unsigned line. The rest is this lane's (spec question 1 below). A
`$setting:` host names its field and default: "Connect to the address in its “Server” setting (by default
evil.example), port 443, on the internet", or "(none until you type one)" (review N6: a later version can change the
default without asking for anything new).

### Settings form (api.md §5)

- `pluginSettings {id}` answers `{fields, values, secrets: {key: isSet}, version}` (`RigPluginForm.view`): the
  values are the stored ones fitted to the fields, or the defaults, **without any secret**.
- Field types: text, lan-host (text box), number (with an Off box when `off: true`), bool (checkbox), choice (select),
  map (`name = value` lines), secret.
- A secret is a password box that is always empty ("Saved (type to replace)" or "Not set"), with Clear when one is
  set. Left empty, nothing is sent and the stored secret stays; typed, it is sent once; Clear sends null. The box is
  emptied after Save, and the form is rebuilt each time it opens.
- `pluginSetSettings {id, values, secrets}` (`RigPluginForm.merge`): every key must be a field of the manifest (a
  secret only in `secrets`), every value must fit its field (`RigPluginSettings.fits`, PL2's), 16 KiB in all. It is
  merged over the stored values and stored under the manifest's settingsVersion through PL2's
  `RigPluginStore.setSettings`, which puts secrets in the Keychain. A running plugin gets `settings.changed` with
  the whole object (api.md §10; `RigPluginSession.settingsChanged`).
- Redaction after a change (review S1): the plugin may still hold the secret it was given before, so a session masks
  every secret value it has held (`heldSecrets`: welcome, migration, each change), longest first, and passes them to
  the runner's next session; on a save the runner also re-masks its kept lines (`recentLogs`, `logs`) with them, in
  case the plugin logged the text before the user made it the secret. NSLog lines already written can't be taken
  back.
- An optional number or host left empty is sent in `unset` and dropped, so the plugin gets the default or no key
  (api.md §5.2 "absent from the object"; review N7).
- api.md §5.2: a plugin whose `required` field has no value is not started. The host answers "fill in its settings
  first: <labels>"; the row shows "Needs settings before it can run" and disables Run.

### Run, Stop, Reload, Enable, Disable, Remove, Log

- Run / Stop: PL2's `pluginStart` / `pluginStop` (importers and integrations; a content pack has neither).
- Reload: `pluginReload {id}` installs again from the folder it was installed from (recorded as `source` at commit),
  through the same off-main path, then the same sheet rules as Install. If that folder now holds another plugin, the
  staged copy is discarded and Reload answers `other-plugin` (review N4).
- Remove: a confirm step ("Its files, its stored data and its settings (secrets too) are deleted. Anything it added to
  My Samples, My Pads or your patch packs stays: that is yours."). Then PL2's `pluginRemove`, which deletes only
  `<Plugins>/<id>` (code, installed.json, data.json), the UserDefaults record and the Keychain items.
  - R2-N4 fence: `RigPluginStore.remove` adds the id to `removed`. Until the next `commit` of that id, `storageSet`
    answers `stopped` and `storage` answers `{}` without caching, so a late write can't rebuild the cache and a
    reinstall starts empty.
- Log: `pluginLogs {id}` answers the runner's last 200 lines (`recentLogs`, new; PL2's `logs` keeps the first 500 for
  the self-test). The session already cleaned and redacted them; the page cleans again and shows time, level, text.
- Permissions: the same lines as the sheet, read-only ("Disable stops it from running. To take these permissions back,
  remove the plugin.": Disable keeps the approval; no per-grant revoke, see guesses; review N2).

### Safe start (⌥ at launch, or RigPluginsOff)

`pluginList.safeStart` (PL2's, `!autoStart`) shows "Safe start: plugins were not started automatically this time (⌥
was held at launch, or RigPluginsOff is set). Run starts one." at the top of the category.

### The overlay

The sheet, the form, the log, the permissions and the Remove confirm share one overlay over the Settings dialog, in
the GarageBand import's look. While it is open it sets `data-gb-import` on `<html>` (the existing "a panel over
Settings owns Esc" flag), so Esc closes the overlay only. Tab stays inside it.

## Files

| File | What |
|---|---|
| `app/js/plugin-host/rig-plugins.js` | `window.rig.plugins` (injected by RigHost only with the switch on) |
| `app/js/views/settings-plugins.js` | the category: list, overlay (sheet, form, log, permissions, remove) |
| `app/js/shared/plugin-sheet.js` | pure: permission words, `addedPermissions` / `covers`, `stateOf`, form parsing |
| `app/js/shared/plugin-text.js` | `cleanPluginText` / `cleanPluginName`, moved from plugin-actions.js (re-exported) |
| `app/js/views/settings.js`, `views/v6/settings.js`, `app/styles-settings.css` | the category gate, lazy load, CSS |
| `native/apple/Sources/Shared/RigPluginGrants.swift` | new, pure: `RigPluginGrants`, `RigPluginForm` |
| `native/apple/Sources/Shared/RigPluginStore.swift` | `stage` / `stageAsync` / `commit` / `discard`; the fence; `approved`, `source` |
| `native/apple/Sources/Shared/RigPlugins.swift` | 6 rigShell methods, the approval gate (Enable, start, init), required settings, `changed()` while watched, install via the queue (`expect` for Reload) |
| `native/apple/Sources/Shared/RigPluginRunner.swift` | `settingsChanged` (re-masks kept lines), `recentLogs`, `crashStopped`, `heldSecrets` (additive) |
| `native/apple/Sources/Shared/RigPluginPolicy.swift` | `RigPluginSession.settingsChanged`, `heldSecrets` / `pastSecrets` (additive) |
| `native/apple/Sources/Shared/RigHost.swift` | `attachPlugins` injects rig-plugins.js (not for the self-test's host) |
| `native/apple/Sources/Shared/RigSelfTestPlugins.swift` | `plugins-install` waits for async installs; the rows enable through `allow` (approve + enable); `plugins-off` extended; new `plugins-ui` row |
| `native/apple/tests/plugins/main.swift`, `tools/plugins/swift-unit.sh` | PL4 unit tests; the new file in the unit build |
| `test/unit/plugins/settings-ui.test.mjs` | node: words, diff, states, form parsing, purity, the gate, rig.plugins |
| `test/phase2/settings/plugins.mjs`, `run.mjs` | the settings suite's Plugins tests (mac mode) |

No new third-party code; `LICENSES.md` unchanged; `app/js/engine` untouched.

## Evidence (each fix reverted → what failed)

Every mutant ran in a scratch copy (never committed); each row is "the fix reverted, or the rule broken" → what
failed. The scripts: Swift through `tools/plugins/swift-unit.sh`, JS units through `node --test`, the view through
the settings suite's Plugins tests, the host's approval gate through `tools/mac/check.sh --src <copy>`.

| Mutant | Caught by | What failed |
|---|---|---|
| N7: `stageAsync` stages synchronously (`queue.sync`) | Swift unit | `N7: stageAsync returned after 24 ms (the copy must not run on the caller)` |
| N7: the stage queued as a main-thread block | Swift unit | `N7: copied while the main thread was blocked (0 of 14 files)`. **This survived the first version of the test** (it checked only how fast the call returned); the blocked-main check was added for it |
| R2-N4: both `removed` checks gone | Swift unit | 3 fails: `a storage.set after Remove is refused: stored`, `nothing is kept for a removed id: ["ghost"]`, `the reinstall inherits nothing: ["ghost"]` |
| R2-N4: `commit` doesn't lift the fence | Swift unit | `the fence is lifted by the install` |
| `RigPluginGrants.covers` always true | Swift unit | `never approved: not covered, even {}`, `a changed read entry is a new one` |
| `RigPluginForm.view` keeps the secret | Swift unit | `the form's view never holds a secret`, `the secret is reported set, without its value` |
| `commit` leaves an enabled copy enabled (S1) | Swift unit | 3 fails (`an upgrade over an enabled copy lands disabled`, …) |
| the host's approval gate in `pluginSetEnabled` removed | self-test | `FAIL plugins-ui: enabled before the sheet: ["ok": 1]` (check.sh selftest FAIL, 1 required check) |
| `hasPlugins` ignores `rig.plugins` (the switch) | settings suite; node unit | `switch off …: tabs: sound,keyboards,samples,look,library,plugins,about`; `switch off: nothing … loads` |
| settings.js imports the module statically | node unit | `switch off: nothing … loads`. **The first version of the check missed a bare `import './settings-plugins.js'`**; the regex was widened |
| Enable on a row skips the sheet | settings suite | the install-sheet test (timeout) and the upgrade test |
| `approve` called when the sheet opens (before Allow) | settings suite | `the permission sheet lists every grant; nothing is enabled before Allow` (calls differ) |
| an upgrade's sheet lists every permission | settings suite; node unit | the upgrade test (lines differ); `sheet: an upgrade shows only the new permissions` |
| an empty secret box sends `""` | settings suite | the form test (`saveSettings` secrets differ) |
| the secret box filled from the host's values | settings suite | the form test. **Survived at first** (the fake host never sends a secret, as the real one doesn't); a step with a leaking host was added |
| Remove without the confirm | settings suite | the Remove test (no `pl-remove-confirm`) |
| `crashStopped` ignored | settings suite; node unit | the list test (`org.example.crashed`); `rows: the states` |
| safe start line never shown | settings suite | the safe-start test |
| the overlay doesn't own Esc (`data-gb-import`) | settings suite | the sheet test: Esc closed Settings too |
| plugin text in the sheet not cleaned | node unit | `sheet: plugin text is cleaned`, `rows: …` |
| `rig.plugins.setEnabled` passes `!!on` | node unit | `rig.plugins: … each member posts its method` |

### Round 1 (pl4-skeptic, MERGE AFTER FIXES): each fix reverted → what failed

| Fix | Mutant | Caught by | What failed |
|---|---|---|---|
| S1 | `secretValues` = the current secrets only | Swift unit | 4 fails: `a replaced secret stays redacted: old one hunter22`, `a cleared secret stays redacted: cleared brand-new hunter22`, `held: []`, `a past session's secret` |
| S1 | a new session doesn't get the runner's `pastSecrets` | Swift unit | `a past session's secret: ["kept hunter22"]` |
| S1 | held secrets not longest first | Swift unit | `the longer secret masked whole: tok •••-longer`. **Survived the first test** (it called `redact` with a list it sorted itself); a session-level case replaced it |
| S1 | the runner doesn't re-mask its kept lines on a save | self-test | `plugins-ui: the kept log lines hold the new secret: ["pre=RIG-UI-PRESET-TOKEN"]` |
| S2 | `start` doesn't ask `notApproved` (both branches) | self-test | `plugins-ui: S2: enabled, never approved, start: fill in its settings first: Token` |
| S2 | RigPlugins' init doesn't disable unapproved entries | self-test; Swift unit (`disableUnapproved` emptied) | `plugins-ui: S2: still enabled after a host's start`; `S2: disabled []` |
| S3 | `read` entries identified by label | Swift unit; node unit | 4 fails (`S3: the same label with wider types is new: [:]`, `S3: … another pick`, `N3: read entries that moved ask again`, `N1: read order matters`); `sheet: an upgrade shows only the new permissions` |
| N3 | `read` compared as a set (by canonical JSON) | Swift unit; node unit | `N3: read entries that moved ask again`, `N1: read order matters`; the same node test |
| N1 | the host ignores the shown permissions | self-test; Swift unit (`same` always true) | `plugins-ui: N1: approved permissions the sheet didn't show`; `N1: not the same` |
| N1 | the page doesn't send them | settings suite; node unit | the sheet test (refused: other permissions) and 5 after it; `rig.plugins: … each member posts its method` |
| N2 | a covered commit doesn't shrink `approved` | Swift unit | `N2: the approval shrank to {}: ["notify": 1]`, `N2: asking again for notify is new` |
| N2 | the old hint ("disable or remove") | settings suite | the permissions test (`pl-perm-hint`) |
| N4 | Reload ignores `expect` | self-test | `plugins-ui: N4: a reload of another plugin's folder: success(… org.selftest.big …)` |
| N5 | no kind check at commit | Swift unit | `N5: a content pack that now runs code asks again` |
| N6 | the `$setting:` default not worded | node unit | `sheet: a $setting: host names its default` |
| N7 | `merge` ignores `unset`; JS empty number an error again; the view drops `unset` | Swift unit; node unit; settings suite | `N7: an empty host is dropped: ["host", "n", "on", "token"]`; `form: typed text → values`; the form test |
| N8 | the quiet path always re-enables (`if (true)`, the reviewer's mutant) | settings suite | the upgrade test (`setEnabled` called for a disabled plugin) |
| N8 | a refusal not said | settings suite | the upgrade test (status text) |
| N9 | the host ignores `pageWatching` | self-test | `plugins-ui: N9: pushed 1 while not watching` |
| N9 | the view never stops watching / settings.js never calls `hidden` | settings suite | the category test: `another category: no pushes` |
| N10 | rig-plugins.js back in `native-plugin/`; `watch` dropped | node unit | `switch off: nothing … loads`; `rig.plugins: …` |

The six self-test mutants (S1 ring, S2 start, S2 init, N1, N4, N9) ran together in one scratch tree
(`check.sh --src`): each has its own message in `plugins-ui`, and all six appeared (selftest FAIL, 1 required check).
The Swift and JS mutants ran one at a time.

A real bug the suite found on its first run: a typed secret was never sent. The form's `read()` looked at `control`,
which had been reassigned to the field's wrapper span, so `control.value` was `undefined` and every secret was
"left empty". Fixed in 77d44f14 before it was committed (the box has its own name now). The form test failed with
`saveSettings` secrets `{}` against `{token: '<19 chars>'}`.

## Gates

At 004721a4 (lane-pl4 rebased on 7dd1f4d0, with the round-1 fixes), on this Mac, one heavy job at a time (no other
check.sh or xcodebuild running), memory 63 % free, ports 8437/8438 free.

| Gate | Result |
|---|---|
| `tools/plugins/swift-unit.sh` | ok 748 (`note: N7 48 MiB staged in 46 ms; the call took 0.02 ms`) |
| `node --test test/unit/plugins/*.test.mjs` | 51/51 |
| `SETTINGS_MODES=mac node test/phase2/settings/run.mjs` | 38/38 (27 of the mac mode + 11 Plugins) |
| `tools/mac/check.sh --rev lane-pl4 --stage apple-mac,selftest --jobs 3` | apple-mac PASS (32 s, 1 warning: RigApp.swift:423, not this lane's); selftest PASS, 68 checks in 62.1 s (budget 90 s, then 75 s for the plugin rows); the plugin rows 25.1 s in all, `plugins-ui` 2.0 s; not required and not passing, as at the base: `window-visible`, `window-timers` |
| fixtures | `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty |

The other settings modes were not run again after the rebase (they don't load Settings › Plugins; `[v6] TOUCH3`
fails at the base, see below).

### Before the review

At 97d32b8f (lane-pl4: 77d44f14 + the two test changes, on cfe54bb4), on this Mac, one heavy job at a time, memory ≥
60 % free.

| Gate | Result |
|---|---|
| `tools/plugins/swift-unit.sh` | ok 689 (`note: N7 48 MiB staged in 31 ms; the call took 0.01 ms`) |
| `node --test test/unit/plugins/*.test.mjs` | 49/49 (includes the swiftc build and the manifest vectors) |
| `SETTINGS_MODES=mac node test/phase2/settings/run.mjs` | 38/38 (27 of the existing mac mode + 11 Plugins) |
| `node test/phase2/settings/run.mjs` (all modes) | 157/158: the one fail is `[v6] TOUCH3` (a toast's "Use its curve" click times out), **which fails the same way at the base cfe54bb4** (run in a scratch copy): not this lane's |
| `tools/mac/check.sh --rev lane-pl4 --stage apple-mac,selftest --jobs 3` (at 77d44f14) | apple-mac PASS (30 s, 1 warning: RigApp.swift:423, which is not in this lane's files); selftest PASS, 68 checks in 60.8 s (budget 90 s); `plugins-ui: 48 MiB installed off the main thread (largest main gap 12.0 ms); disabled until approved; a required secret blocks Run; the secret never reached the page, a log or UserDefaults; settings.changed delivered; Remove kept content and fenced storage`; `plugins-off` and `plugins-install` pass with the new checks |
| fixtures | `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty |

The 97d32b8f changes are tests only (main.swift, plugins.mjs), so check.sh was not run again; swift-unit and the mac
settings suite were.

## Seams

- **PL3 (importer runs, grants, commits).** PL3 owns the Run picker for an importer (`grantsFor`, the picked files and
  folders) and the import commit records. This lane's Run is PL2's `pluginStart`, which starts the process; an
  importer's "pick what to import, then run" flow is PL3's to add next to it (a `pl-run-<id>` button exists to hang it
  on). Remove's confirm says in general words that imported content stays; it can't list *what* a plugin added,
  because those records are PL3's. When PL3 lands, Remove's overlay can show the list from them.
- **Approved grants vs PL3's grants.** `approved` (UserDefaults, this lane) is what the user allowed on the sheet,
  the whole `permissions` object. PL3's per-run grants (the files picked) are separate and narrower. If PL3 stores
  grants in the same `rigPlugins` entry, it should use its own key; `forget(id)` drops both on Remove.
- **The ruling for PL3 (review N3): grants bind by index.** PL3's `grantsFor` binds a stored pick to `read[index]`.
  PL4 compares `read` entries by position, so any reorder or change of an entry asks again on the sheet. PL3's side:
  on commit, a stored pick whose `read` entry at its index changed (canonical JSON) is dropped, so the user picks
  again (and a wider `types` never silently reuses an older pick: PL3 review N1).
- **Shared Swift files.** Changes to PL2/PL3 files are additive: new methods, new list keys, new fields
  (`recentLogs`, `crashStopped`, `removed`) and new rigShell method names. `install(from:rigVersion:)` keeps its
  signature (now `commit(stage(...))`). The one behaviour change in a shared path: `RigPlugins.install` is async
  through the install queue, so `plugins-install` in the self-test now waits for its answers. Whichever of PL3/PL4
  merges second rebases.
- **PL7 (integrations).** `settings.changed` is delivered to any running plugin; `lan-host` is a plain text box here.
  The status light shows `status.set` of a running plugin.
- **PL6 (signing).** The sheet shows the spec's unsigned line for every plugin today (`signed: false` at install).

## Unverified, and guesses

- **Not seen in the real app by a person.** The UI was checked in the settings suite's fake native page
  (screenshots of the list, the sheet, the form and safe start) and end to end by the self-test's `plugins-ui` row,
  which drives `rig.plugins` from the page script but doesn't click the view. Nobody opened Settings › Plugins in a
  running Worship Rig with the switch on. The native folder panel (Install from folder…) was not exercised at all
  (PL2's, unchanged; the self-test calls `install(from:)`).
- **The self-test budget.** Rebased on 7dd1f4d0 (PLCI: 90 s, then 75 s for the plugin rows): `plugins-ui` took 1.1–2.0 s
  and the plugin rows 23.7–25.1 s in all over three runs (see Gates).
- **The self-test's main-gap check is coarse.** `plugins-ui` fails when the main thread stalls over 150 ms during the
  48 MiB install, but a synchronous install of 48 MiB takes about 30–40 ms on this Mac, so the row would not catch an
  N7 regression here. The Swift unit test (blocked-main check) is the real guard.
- **Keychain.** The Swift unit store runs with `persist: false`; the Keychain path is PL2's, exercised by the
  self-test (`rawState` lacks the secret; the secret is redacted in the logs). Not checked: what the Keychain holds
  after Remove (PL2's `forgetSecrets`, unchanged).
- **Reload's source folder** is a path in UserDefaults. A moved or deleted folder gives an error answer on Reload
  ("not installed from a folder this Mac still knows" when unknown; the copy's error when it is gone). Tested: the
  path is recorded, and a folder that holds another plugin now is refused (N4). Not tested: Reload of a folder that
  has gone.
- **S1's limits.** A secret the plugin logged before the user typed it is masked in the kept lines on Save, but the
  NSLog line written at the time stays in the system log. A plugin can also hold a value in its storage and log it
  after a restart; the runner passes its held secrets to the next session, but a new runner (after Remove and a
  reinstall, or a relaunch) starts with the stored secret only.
- **N5 is tested on the store only.** 2.0 refuses to install a content pack ("installed by Worship Rig 2.0.x"), so
  the unit test writes the approval a pack would have and reinstalls as an integration.
- **S2 at init** runs in RigPlugins' init (a `store.list`, so it reads every installed manifest once at launch). The
  self-test builds a second RigPlugins on the same store to check it.
- **Guesses** (decided here, see the spec questions): the wording of most permission lines (and of a `$setting:`
  host's default); Enable doesn't start; `map` as `name = value` lines; no per-grant revoke; the log keeps the last
  200 lines; the change push is coalesced to 0.3 s.
- **Remove can't say what a plugin added** (PL3's records): the confirm says it in general words.
- The list screenshot (`mac-plugins-list.png`) is cut off at the dialog's scroll edge (a black band at the
  bottom): an artefact of the element screenshot, not of the page.

## Spec questions for PL1

1. **The permission wording.** permissions.md gives example wording for a few grants only. This lane's table
   (`permissionLines` in `app/js/shared/plugin-sheet.js`) words every grant; PL1 should either adopt it as the
   spec's display text or give its own, in which case the table changes in one place.
2. **Quota wording.** "up to N GB" on the write line when one kind is written; "(up to N GB a run, in all)" when
   more than one kind is; a separate "Write up to N GB a run" line when only the quota grows in an upgrade. Is the
   quota per run (as PL2 enforces it) or in all?
3. **Does Enable start the plugin?** Here it doesn't (Enable is a permission, Run is an action), except after a
   quiet upgrade of a plugin that was running. And does an enabled importer/integration auto-start at the next
   launch? PL2 starts enabled plugins at launch unless safe start; this lane leaves that as is.
4. **The `map` field's editing syntax.** The form takes `name = value` lines. The spec says only "map".
5. **Reload.** Here Reload is a reinstall from the remembered source folder (developer use), through the same
   sheet rules. Should Reload also exist for plugins installed from a package (PL6), or only from a folder?
6. **An upgrade that asks for fewer permissions.** Installs quietly (as permissions.md says), and `approved` shrinks
   to the new request (review N2), so a later version asking again for what was dropped shows the sheet. A change of
   kind always shows the full sheet (N5). PL1 may want to say both in permissions.md.
7. **Required settings and a running plugin.** A required field cleared while the plugin runs: it keeps running
   with the new (empty) value (`settings.changed`); only the next start is refused. Should Save refuse instead?
8. **Revoking one grant.** No per-grant revoke here (Remove takes the approval back; Disable keeps it). Is one wanted?
9. **A `$setting:` host on the sheet** (review N6). Worded with its setting's label and default ("by default
   evil.example", or "none until you type one"). The spec could require a default for an internet-scope
   `$setting:` host, or word it itself.
10. **Read-entry identity** (review N3). Entries bind by index (PL3), so a reorder asks again. If the spec wants
    reorders to be quiet, entries need a stable key (an `id` per read entry).
