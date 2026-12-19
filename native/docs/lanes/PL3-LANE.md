# Lane PL3: the importer kind (Mac app)

Branch `lane-pl3`, now on v2-native f9ebf975 (PL4 merged). Spec: PL1's `spec/api.md` §6, §8.1, §9.3, §11, §12
and `permissions.md` (`read`, `write`, `convert`, `quotaGB`), PLUGINS-PROPOSAL §3.3–3.6 and §4.5. Everything here is
behind the developer switch: `RigHost.attachPlugins` makes a `RigPluginImports` only when `RigPlugins` exists, so
with the switch off none of it exists, registers or loads.

The mid-way security review is `native/docs/reviews/pl3-security-midway.md` (verdict CONTINUE AFTER FIXES). The
pre-merge skeptic review is `native/docs/reviews/pl3-skeptic.md` (verdict MERGE AFTER FIXES, S1–S3). Every S- and
N-item of both is fixed or ruled on below; each fix has a check that failed with the fix reverted ("Evidence").
Rebased onto v2-native f9ebf975 (PL4 merged): the self-test's importer is approved through PL4's `allow()`, and
`window.rig.plugins` (PL4's page API) has members for this lane's rigShell methods.

## Design as built

### Grants (`RigPluginImports` grants section, `RigPluginStore.grants`, `RigGrantRules`)

- One NSOpenPanel sheet per manifest `read` entry (`pluginGrantPick`): a folder, or a file of the listed `types`. The
  answer is kept as a security-scoped, read-only bookmark in `RigPluginStore` state (`state[id].grants`, a list of
  `{index, pick, label, types, bookmark, name}`).
- A grant is bound to its `read` entry by index, and records that entry's `pick`, `label` and `types` as they were
  when the user picked. An upgrade that changes any of them at that index, a reorder or a removal included, voids the
  grant: `validGrants` drops it from the store the next time it is read, and the user picks again (coordinator's
  ruling on PL4 review N3; this also closes review N1, where a widened `types` reused the old pick).
- `pluginGrantRevoke` removes one (or all) and stops a running importer with reason `revoked`. A re-pick that replaces
  a grant stops it the same way (skeptic N5). From the moment the stop starts, no `/~f/` request is served and every
  stream in flight stops (review N2).
- When a run starts (`RigPlugins.grantsFor`, as the session is created), each grant is resolved
  (`.withoutUI, .withoutMounting`) and opened once as an fd (`RigGrantRoot`: O_NOFOLLOW, O_DIRECTORY for folders), off
  the main thread (`RigGrantOpen`, one concurrent queue); main waits for them at most 2 s in all, and a pick not there
  in time (a hung or unmounted volume) is left out of the run and closed when it comes (skeptic N6). welcome's
  `grants.read` gets an opaque random handle and the picked item's name per grant (≤ 16), in `read[i]` order whatever
  order the picks were made in (skeptic N2). A bookmark that no longer resolves or opens is skipped, with a log line.

### A run (`RigImportRun`)

A run lasts from `grantsFor` to the runner's end (`stopped`, `failed`, `suspended`, `restarting`). It owns:

- the grant roots;
- `RigHandleTable` (random 22-character ids, at most 100,000);
- `RigCursorTable` (at most 256, 600 s TTL, each bound to its handle);
- the listings (at most 16 kept);
- the staging folder `<plugins>/<id>/.import-staging/<token>/` (0700);
- the budget (`RigRunBudget`);
- a serial `io` queue: every fd is used and closed there.

The end of a run kills its conversions, drops waiting streams, answers every host wait `stopped`, and deletes its
staging. A grant root's fd is reached only through `RigGrantRoot.dupFd()`, under the lock `close()` takes, so a stream
queue never dups a number the run has closed (review N13).

### fs.list / fs.stat / fs.open (`RigImportFS`)

- Every use re-opens the handle's path component by component from the root fd with `openat(O_NOFOLLOW)`, O_NONBLOCK
  at the last component. A link or FIFO swapped in after a listing is refused, never followed or waited on.
- A listing shows folders and the files the pick's `types` offer. Hidden items are never listed or opened: a leading
  dot, or the Finder's UF_HIDDEN flag (`~/Library` when someone grants their home folder), on the way or at the end
  (review N4).
- A link is listed only when its target resolves inside the same grant and isn't hidden or reached through a hidden
  folder. It is then listed under its own name with the target's own link-free path.
- **Hard links are accepted.** A hard link inside the granted folder to a file outside it is read like any file there:
  the user made it inside the folder they granted. Reviewer finding N4 (T2) and coordinator ruling.
- Pages are capped at 1000 entries or 60 KiB of JSON. `next` is a cursor bound to its handle; another handle's, a
  forged or an expired cursor answers `scope`.
- `rewinddir` follows every `fdopendir`: dup'd fds share the directory offset, so without it a second listing of the
  root came back empty (found by the self-test).

### /~f/<h> streams (`RigPluginRunner`'s scheme seam → `RigPluginImports.handleFile`)

- `fs.open` answers `rig-plugin://<id>/~f/<h>`. The scheme handler gives `/~f/` of the plugin's own host to
  `handleFile` before PL2's request gate.
- Limits come from `RigStreamGate`: 4 streams running and 4 waiting per plugin, 8 running in all, and 40 requests a
  second (burst 80). Past those, the request is answered 503 and counted as rate-limited, like PL2's fetch flood.
- Responses: a `Range` (`RigByteRange`) is clipped to 16 MiB with an honest `Content-Range`. No Range on a file over
  16 MiB answers 413; anything but GET answers 405.
- Reads are 1 MiB on a concurrent `streamIO` queue. A chunk goes to WebKit only while the task is live: WebKit's `stop`
  reaches `stopFile` (PL2's stop is forwarded for tasks it doesn't know). Calling `didReceive` after a stop throws, as
  the stopFile mutant showed.
- Since review N2, `handleFile` and `going` also need the runner to be `.running`. A stopping plugin gets 404 and its
  streams end.

### out.* (staging) and out.commit

- `out.begin {out, kind, slug}`, then `out.write {out, path, b64, append?}` and `out.mkdir`.
- Staging paths are `relPath`s of at most 16 components (review S1). A path outside the item answers `scope`; a case or
  file/folder clash (`RigCaseIndex`) answers `invalid`.
- `out.write`'s base64 is decoded on `io`, not the main thread (review N5). The budget is checked on main with the exact
  decoded size, computed from the length and the padding (`writeSize`: past `limits.chunk` is `too-large`, not
  `invalid`: skeptic N10).
- A path a conversion of the item is writing answers `busy` to `out.write`, `out.mkdir` and another `convert` (as dst or
  staged src) until the conversion ends (skeptic S3).
- Writes open without O_TRUNC, check that the target is a plain file with one link, and only then `ftruncate`, so a
  hard link out of staging is never emptied (review N3).
- The budget (`RigRunBudget`) counts quotaGB, 2000 files a run (out.mkdir's folders included: review N6) and the
  free-disk floor (25 GB). The free space is read (statfs on main, the app's own support folder) right before every
  out.write and every conversion's reservation, and what is promised but not on the disk yet comes off it: running
  conversions' reservations and queued writes (`unwritten`; skeptic S2). An unknown figure refuses growth (review N6).
  Conversions' reservations live in their own map (`reserve` / `release`), which no out.write can shrink, and a
  finished conversion's real size is checked against the quota once more (`settle`; skeptic S3). An item being
  committed counts as installed from out.commit on (`committing` / `refund`), so its area closing first can't take
  it out of the quota (found with skeptic N8). Past any limit the call answers `too-large` and the run aborts: the
  plugin is sent `importer.cancel` (enforced: see the drivers), conversions are killed and staging is emptied. Items
  already installed stay (PL1 ruling).
- `out.commit` runs as one block on `io`:
  1. `raw/` goes, then the item is walked (lstat, never followed).
  2. `RigCommitRules` makes the plan: the kind's allowlist (permissions.md `write`), the header sniff, and the samples
     manifest. The manifest passes only the keys `normalizeManifest` and rig_hostkit read, each type-checked, and at
     most 1 MiB (review N9).
  3. Every planned audio file is opened by AudioToolbox through its fd, as its extension's type (review N10).
  4. The collision rules apply: no name already in the destination in any case, and no slug another My Samples root
     has.
  5. The floor is checked on the destination's volume when the install copies there (review N6).
  6. The planned files go into `<dest>/.rig-plugin-commit-<rand>/<slug>/`, renamed when the volume is the same and
     copied otherwise, each 0644 with `com.apple.quarantine`.
  7. rig_hostkit, the app's own scanner, reads that folder.
  8. Under one lock for every importer (`RigInstrumentIds`), the folder's instrument ids are checked against My
     Samples as it is now (rig_hostkit, read inside the lock, so another importer's install that just finished is
     seen), and one `renameatx_np(RENAME_EXCL)` puts the folder in place, never over one (skeptic N10: each run read
     the ids once, so two importers at once could install the same id). A clash answers `failed` (`exists`).
- Anything refused is quarantined: `<plugins>/<id>/.import-quarantine/<stamp>-<slug>-<rand>/` with `reason.json`
  (PLUGINS-PROPOSAL §4.5). The newest 8 items within 256 MB are kept, and older ones are removed whole.
- `removeTree` works at any depth without recursion and with two fds. It flattens: subfolders move up into the top
  folder under fresh names with `renameatx_np(RENAME_EXCL)`, then go. It never follows a link (review S1: the old
  depth-64 cap left deep trees on the disk).
- Destinations: samples and patch packs go to My Samples' first root (`RigPaths.userSamplesHome`); pads go to
  `~/Music/Worship Rig/Pads` (the self-test uses `<tmp>/Pads`).

### convert (`afconvert` in a child)

- `convert {src, dst, format, rate?}`. `src` is a file handle, or `"<out>:<path>"` in the same open item; `dst` is
  `"<out>:<path>"` ending `.m4a` (aac) or `.wav`.
- Each conversion counts toward the files cap when it is asked for (review S2). Then:
  1. On `io`, the source is opened through the grant and AudioToolbox reads its channels, rate and length
     (`RigAudioProbe.info`; the longest of the estimated duration and packets × frames per packet).
  2. On main, the output's most bytes are reserved in the budget: `outputCap`, 16-bit PCM (or 192 kb/s per stereo pair
     for AAC) × 1.25 + 1 MiB. Past the quota or the floor the conversion answers `too-large` before anything runs, and
     the run aborts.
  3. afconvert runs through `/bin/bash -c 'ulimit -c 0 && ulimit -t <2×timeout> && ulimit -f <cap> ...; exec
     afconvert'` with a fixed script and positional arguments (`RigImportFS.spawnLimited`). A child that writes past
     its reservation dies of SIGXFSZ, even when the app is gone. bash is used, not /bin/sh, because `ulimit -f` counts
     1024-byte blocks there and 512 in zsh and dash, which /bin/sh can point at (measured). The child starts with an
     empty signal mask and SIGXFSZ / SIGXCPU at their default action (POSIX_SPAWN_SETSIGMASK | SETSIGDEF): it is
     spawned from the run's io queue, a GCD worker thread that blocks both, and posix_spawn passes the caller's mask
     on, so before skeptic S1 the CPU limit never fired and RLIMIT_FSIZE only gave EFBIG.
  4. A 100 ms size watch on the temp file kills past the reservation too.
- The child gets the source as fd 3 (`/dev/fd/3`), /dev/null for stdio, nothing else inherited, and PATH alone in its
  environment. It leads its own process group (POSIX_SPAWN_SETPGROUP).
- Kills go to the group, on main, only while the pid is unreaped. The child is waited for with `waitid(WNOWAIT)` and
  reaped on main, so a kill never reaches a reused pid (review N8).
- Lifecycle:
  - Every live child is listed with its start time in `<plugins>/.import-children.json` by `RigChildLedger`, on the
    thread that spawns it, before the spawn call returns (skeptic N7). The next launch kills those still running,
    matched by pid, start time and executable `/usr/bin/afconvert` only (skeptic N7: `/bin/bash` was accepted too), so
    a reused pid is left alone (review N8).
  - App quit kills every child in the ledger, one main hasn't heard of yet included.
  - Committing, aborting or closing an item kills its conversions (review S2).
- At most 2 conversions run and 16 wait per run, each for at most 120 s (`timeout`). `convert.cancel` cancels all.

### Drivers for PL4 (rigShell methods)

- `pluginImportScan` pages `importer.scan` through `RigScanTracker`: 100 per page, 40 pages, 2000 items, 600 s. A
  repeated key, or `next` with no items, answers `invalid`.
- `pluginImportRun` sends `importer.import` of the ticked keys, 500 per call, each call with a staging area `out` of
  its own. When the call answers, the area and anything uncommitted in it are deleted.
- `pluginImportCancel`, `pluginImportState`, `pluginGrantPick`, `pluginGrantList`, `pluginGrantRevoke`. The page
  reaches them through PL4's `window.rig.plugins`: `grants`, `pickGrant`, `revokeGrant`, `scan`, `importItems`,
  `cancelImport`, `importState`.
- Each scan has a number: a page answer to an older scan (one that timed out while a new one runs) is dropped, and the
  deadline forgets its call's wait (skeptic N3).
- `importer.cancel` is enforced (skeptic N4). After the user's Cancel, a run's abort, or an `importer.import` call past
  `importTimeout` (1 h), the waiting call has `cancelGrace` (10 s) to answer; then Rig answers it `cancelled` itself and
  stops the plugin (reason `user`: api.md has no word for it; a spec question).
- Progress keeps only `name`, `state`, `done` and `total` per scanned key. The session refuses unknown item fields and
  counts past 2^40. Progress is not activity for the idle drop: a plugin that only reports progress is idle (review
  S3).
- After an import call with samples installed, Rig rescans My Samples once (`samples.handle("rescanUserSamples")`).
  `out.commit` answers `rescanned: false`, which is the truth: the rescan is per import call, not per item (review
  N11d).
- A commit that lands after its `importer.import` call was answered (the plugin answered without waiting for it, or
  stopped meanwhile) still installs: it was atomic and under way. Rig rescans My Samples for it then and sends an
  `imported` event of its own with `late: true` (skeptic N8; this lane's pick of the two the review offered).
- Events through `RigPlugins.onEvent`: `importProgress {state, items}` and `imported {ok, imported, failed, installed,
  error}`.
- What a plugin installed is logged in `<plugins>/<id>/.imports.json` (≤ 5000 records), appended on one serial queue
  (`RigImportLedger`; skeptic N1: concurrent appends lost records).

### Idle drop

A running importer with no message for `RigPluginLimits.idleDrop` (600 s) is stopped (`idle`). A message here means
a call or an answer, not progress. Runs with a conversion running are skipped. The check runs every 30 s.

## Files

| File | What |
|---|---|
| `native/apple/Sources/Shared/RigPluginImports.swift` | the kind: runs, grants, fs.*, out.*, commit, convert, streams, drivers |
| `native/apple/Sources/Shared/RigPluginImportFS.swift` | pure file I/O: grant roots, link-free opens, list, write, removeTree, walk, stage/finish/abandon, spawnLimited, RigChildLedger, RigImportLedger, RigInstrumentIds, RigGrantOpen, RigAudioProbe |
| `native/apple/Sources/Shared/RigPluginImportPolicy.swift` | pure policy: limits, handles, cursors, pages, Range, stream gate, scan tracker, staging rules, budget, grant rules, commit rules, sniff |
| `native/apple/Sources/Shared/RigSelfTestImports.swift` | the self-test rows below |
| `native/apple/tests/plugins/import.swift` | unit tests and the scope-vector table (190 vectors) |
| `test/unit/plugins/import-api.test.mjs` | `rig.plugins`' importer members post this lane's rigShell methods |
| small additive hooks | `RigPlugins` (`runEvent`, `stopFile`), `RigPluginRunner` (/~f/ seam, `streamLimited`, stop forwarding, `chunkBytes = 0` for non-importers), `RigPluginPolicy` (big out.write messages, `validProgress`), `RigPluginStore` (grants), `RigHost` (attach), `RigSelfTestPlugins` (runs the rows, with PL4's `allow()`), `app/js/plugin-host/rig-plugins.js` (PL4's page API: 7 importer members), `channel.js` (bigChars bucket), `tools/plugins/swift-unit.sh` |

## Self-test rows (`RigSelfTestImports`, after PL2's rows)

All rows run inside the plugin rows' 75 s budget (PLCI). Measured on the rebased branch (check8, e1d75a9): the
importer rows take 4.5 s together (import 0.44, scan 0.04, convert 0.16, idle 1.28, writes 2.55, streams 0.06), and
all plugin rows take 27.4 s. The whole self-test takes 64.9 s.

| Row | What it shows |
|---|---|
| plugins-import | A bookmark grant gives welcome one opaque handle. fs.list lists the WAVs, the sub-folder and the inside link, but not the hidden file, the .txt or the outside link. Scan, then import: a samples pack from Range fetches (two pieces, append) plus an afconvert AAC, and a pads item from two conversions. Both are installed 0644 with com.apple.quarantine, `raw/` is gone, and My Samples reads both instruments. 31 scope probes are refused with their codes, including (review N12) `/~f/` from another plugin's origin and from `rig://app`, a path where the handle goes, an iframe (blocked by CSP) and a top-frame navigation (refused by the delegate), with that handle never served. |
| plugins-import-bad | Refused: a .sh in the item, a manifest naming `../`, text named .wav, an installed slug, and an installed instrument id. Each leaves no trace in Samples and no commit folder, the installed pack is unchanged, and each is quarantined with reason.json. |
| plugins-import-scan | 21 pages of 100: too-large. 41 pages: too-large. A repeated key: invalid. `next` with no items: invalid. |
| plugins-import-convert (S2; skeptic S3) | A 10-minute source (mono 8 kHz, 4.8 MB) is converted to AAC. While it runs, `out.write` and `out.mkdir` on its dst answer `busy`. Its item is aborted 150 ms in: the conversion answers `cancelled` at once. Its WAV conversion (57 MB, past the plugin's 0.05 GB quota) is refused `too-large` before any child runs, and the run aborts. |
| plugins-import-idle (S3, N2) | A plugin that only sends progress every 150 ms is stopped as idle (idleDrop 0.6 s for the row). A `/~f/` fetch it makes after `stop` gets 404. |
| plugins-import-lifecycle (skeptic N3, N4, N5, N8) | A commit the plugin doesn't wait for lands 0.4 s after its `importer.import` was answered (`commitDelay`, self-test only): it is installed, My Samples is rescanned for it, its bytes stay in the run's quota. An `importer.import` that never answers is cancelled 0.2 s in: Rig answers it `cancelled` after the 0.4 s grace and stops the plugin. A scan that timed out (1 s) answers at 1.3 s, while a second scan runs: the second still ends with its own item. Re-picking the grant stops the run as `revoked`. |
| plugins-import-floor (skeptic S2) | The free space is faked (`freeProbe`) 30 MB over the floor. Two WAV conversions at once, about 20 MB reserved each: the second is refused `too-large` ("would be left"). In a new run, the free space falls to 15 MB over the floor once a first conversion is done: the next one is refused. |
| plugins-import-writes (N5) | 1 MiB out.write chunks at the channel's byte rate for 2.4 s: 13 MiB at 5.2 MiB/s, with the main thread's CPU time 2.1% of the span (`thread_info` on main; WebKit's own work on main included). |
| plugins-import-streams | A 16 MiB clip of a 17 MiB file (206, honest Content-Range); no Range: 413. 8 fetches aborted 5 ms in reach the gate. 150 at once: peak 4 running per plugin, 100 answered 503, the plugin suspended. Nothing is read on the main thread, every stream finishes, and the largest main-thread gap is 13 ms. |
| (after) | The plugin stopped and its staging folder is gone. |

## Evidence

### Before the review (pre-midpoint, commits bcb36ddb, c4734cec)

| What | Found by | Without it |
|---|---|---|
| `rewinddir` after `fdopendir` | plugins-import (first run), then a unit test | the root's second listing was empty |
| `stopFile` forwarded from PL2's scheme `stop` | app mutant | the app crashed: "This task has already been stopped" (`didReceive` after a stop) |
| the installed-instrument-id check (`knownIds`) | app mutant | plugins-import-bad: `clash` installed |
| 24 Swift policy mutants | `pl3-mutate.py`, unit tests | all killed (6 survived the first run; the tests that kill them were added in c4734cec) |
| 3 channel.js mutants (the bigChars bucket) | node tests | all killed |

### The review's fixes, each reverted (unit tests: `swift-unit.sh`; app: check.sh self-test)

| Fix | Reverted to | What failed |
|---|---|---|
| S1 depth cap | `validPath` without the 16-component cap | unit: "S1: a 17-component staging path: valid" (and convert dst) |
| S1 removeTree | the old recursive version with depth < 64 | unit: "S1: a 301-deep tree is removed: left on the disk" |
| S2 reservation | no budget check of the predicted size | self-test plugins-import-convert: "huge ok", 0 refused by size, 1 conversion finished, the run did not abort |
| S2 item kill | out.abort without `cancelConverts(of:)` | self-test: "cancelled" after 858 ms (the encode ran to its end) |
| S2 RLIMIT_FSIZE | the `ulimit -f` step removed | unit: dd wrote 204800 bytes, exit 0 (want SIGXFSZ at 10 KiB) |
| S2 output cap | WAV cap 1 byte per sample | unit: "20 min of stereo WAV is bounded" |
| S3 progress fields | `validProgress` without the field allowlist | unit: "a progress item with an unknown field: accepted" |
| S3 progress bound | counts unbounded | unit: "a progress count past 2^40: accepted" |
| S3 idle | progress `touch`es the run again | self-test plugins-import-idle: "progress alone kept the run alive" |
| N2 | `handleFile` and `going` without `.running` | self-test plugins-import-idle: "stopfetch 206 (want 404)" |
| N3 | O_TRUNC before the link check | unit: "N3: out.write (replace) through a hard link: truncated" |
| N4 UF_HIDDEN | listed | unit: "only the visible file is listed: [Library, a.wav, flagged.wav]" |
| N4 open | no UF_HIDDEN check on the way | unit: a link into a UF_HIDDEN folder listed |
| N4 dot names | `openChain` allows them in a grant | unit: "open a file in a dot folder: opened" |
| N4 inside() | dot components allowed | unit: "inside() through a dot component: [.hid, secret.wav]" (first run: survived, because the vector used a path that doesn't exist; fixed to use the real tree) |
| N5 decodedCount | padding ignored | unit: "decodedCount of 1 bytes" |
| N6 unknown free | allowed | unit: "a write before the free space is known: allowed" |
| N6 out.mkdir | not counted | unit: "out.mkdir past the files cap: allowed" |
| N6 destination | no floor on another volume (and unknown free allowed) | unit: both destinationRoom vectors allowed |
| N8 process group | no POSIX_SPAWN_SETPGROUP | unit: "the child leads its own process group" |
| N8 leftovers | pid matched without start time | unit: the other process (a reused pid) killed too (killed 2) |
| N9 | any instrument key / any layer key / top-level junk / values unchecked / unused notes unchecked | unit: each of the 12 N9 vectors planned |
| N10 | the header sniff alone (and no packet check) | unit: "ID3 and shell text named .mp3: opened"; "a WAV header with no data chunk: opened" |
| N11a | a path for a handle is `invalid` again | self-test plugins-import: "probe statPath: invalid (want scope)" |
| N13 | `dupFd` dups a closed number | unit: "a closed root's fd: dup'd" (the number is reused by the next open) |
| grants bound to read[i] | only the pick compared / not bound to the index | unit: types widened, label changed, reorder: kept |

All 52 unit mutants and reverts (`pl3-revert.py`: the 24 earlier ones and 28 for this round) are killed, and the tree
is restored byte for byte after each. The app reverts ran in two builds (S2 ×2, S3, N11a together, each failing its
own line; N2 alone).

### N5: the main-thread cost, measured

- Unit benchmark (`-O`, this M4, Swift side only): `RigPluginSession.receive` of a 1 MiB out.write message takes
  1.78 ms (JSON parse and checks). `decodedCount` takes 0 ms. The decode (4.4 ms) now runs on io.
- At 8 MiB/s of characters that is about 1.1% of the main thread; at the old 32 MiB/s it was 4.3%. The reviewer's
  16.4 ms per message included the decode and was not reproduced here.
- Self-test end to end (WebKit's main-thread work included): 2.1% of the main thread at 5.2 MiB/s decoded, which is the
  channel's limit for 1 MiB chunks.

### Grants and upgrades

Unit only: `RigGrantRules` vectors (types widened, label changed, pick changed, reordered, removed, a grant recording
only its pick). The app's `validGrants` (drop from the store) has no end-to-end row.

### The skeptic review's fixes, each reverted (`native/docs/reviews/pl3-skeptic.md`)

Unit (`pl3-revert2.py`: each revert applied alone, `swift-unit.sh` run, the file restored byte for byte):

| Fix | Reverted to | What failed |
|---|---|---|
| S1 signal mask | no `POSIX_SPAWN_SETSIGMASK \| SETSIGDEF` | "a child writing past its RLIMIT_FSIZE: status 256, wrote 10240" (exit 1, EFBIG: the test now spawns from a GCD queue) and "a child spinning past its CPU limit, spawned from a GCD queue: status 9 after 6.1 s" (the test's own kill) |
| S2 open promises | `free - grow < floor` | "a second 4.5 GiB reservation against the same 30 GiB free (floor 25): reserved"; "a write past the floor once a queued write's bytes count: allowed" |
| S3 own map | reservations kept in `staged` | "a second 1.9 GB conversion after an out.write to the first's path (quota 2 GB): reserved" |
| S3 settle | no quota check | "a finished conversion settling past the quota: settled" |
| N1 | appends on a concurrent queue | "20 concurrent ledger appends: 0 of 20 recorded" |
| N2 | grants in stored order | "a re-picked index 0 stored after index 1: order [1, 0]" |
| N6 | each pick opened on the calling thread | "opening grants with one on a hung volume: 2.01 s" |
| N7 record | not recorded at spawn | "a conversion child recorded before spawn returns: not in the file: []" |
| N7 tools | `/bin/bash` accepted | "a leftover record naming a running bash: killed 1" |
| N10 chunk | chunk + 1 `invalid` | "out.write of chunk + 1 bytes answers too-large: invalid" |
| N10 vanished | `failed` | "fs.list of a folder that vanished: failed" |
| N10 ids | `claim` without its lock | "the same instrument id from two importers at once: installed 2 times" |
| (N8) committing | `committing` doesn't count the bytes | "a write while another area's commit is in flight (quota 2 GB, 1.5 GB committing): allowed" |

All 13 are killed (`swift-unit.sh` exit 1 each), and the tree is restored byte for byte after each.

App (`pl3-appmut3.py`: a mutated copy of the tree built by `check.sh --src`; the worktree is never changed):

| Build | Fix reverted | What failed (self-test line) |
|---|---|---|
| A | S3: out.write / out.mkdir busy guards | plugins-import-convert: "out.write / out.mkdir on a converting dst: ok / invalid (want busy)" |
| A | S2: open promises not subtracted | plugins-import-floor: two conversions over the floor: `{c: ok, d: ok}` |
| A | S2: free not read again before a reservation | plugins-import-floor: after the free space fell: `{a: ok, b: ok}` |
| A | N5: a re-pick leaves the run going | plugins-import-lifecycle: "N5: a re-pick left the run going (running)" |
| A | N8: a late commit not rescanned for | plugins-import-lifecycle: "N8: 0 late commits, 0 rescans" |
| B | N3: no scan generation, and the deadline keeps the wait | plugins-import-lifecycle: "N3: the second scan: no answer" |
| B | (N8) committing bytes not held | plugins-import-lifecycle: "N8: the run counts 0 bytes" |
| C | N4: cancel not enforced | plugins-import-lifecycle: "N4: no answer after 3022 ms; N4: the plugin stopped as nil" (and, as a consequence, N3's first scan answered `busy`: the stuck import was still running; that is why N4 had a build of its own) |

Each build failed only its own lines; every other row passed in it.

### N9 (probe time on huge files): a note

The AudioToolbox probe runs on the run's `io` queue, never on main, and the reviewer's fuzzing found no crash. Its
time grows with a hostile file's packet count (5.1 s for 200 MB of minimal MP3 frames). Not capped: a cap would
refuse long legitimate MP3s (a pad), and the cost falls on the plugin's own run. Extrapolated by the reviewer, not run:
a 2 GB staged file would hold that run's `io` for about 50 s.

## Gates

On lane-pl3 cacbe37e (the skeptic fixes), rebased onto v2-native f9ebf975 (PL4 merged):

| Gate | Result |
|---|---|
| `tools/mac/check.sh --rev lane-pl3 --stage apple-mac,selftest --jobs 3` | apple-mac PASS (1 warning: `RigApp.swift:423`, not this lane's file, on v2-native as it is); selftest PASS: 77 checks, every required one passed, 70.2 s of the 90 s budget. The plugin rows took 32.7 s of their 75 s; the nine importer rows 7.6 s (import 0.44, scan 0.04, convert 0.16, idle 1.29, lifecycle 2.91, floor 0.16, writes 2.52, streams 0.06) |
| `tools/plugins/swift-unit.sh` | exit 0: ok 1096, 190 of 190 scope vectors refused |
| `node --test test/unit/plugins/*.test.mjs` | 53 pass, 0 fail (PL4's tests included, and `import-api.test.mjs`) |
| `SETTINGS_MODES=mac node test/phase2/settings/run.mjs` | 38 of 38 passed (PL4's Settings › Plugins tests included); ports 8437/8438 checked free first; run with `node_modules` linked from the main checkout for the run, then unlinked |
| fixtures | `git status` clean; the self-test writes only under its temporary root |

## Seams

### PL4 (Settings › Plugins)

- rigShell: `pluginGrantPick {id, index}` → `{ok, picked | cancelled | error}`; `pluginGrantList {id}` →
  `{grants: [{index, pick, label, types, picked}]}`; `pluginGrantRevoke {id, index?}`; `pluginImportScan {id}` →
  `{ok, items, pages}` or `{ok: false, code, error}`; `pluginImportRun {id, keys}` → `{ok, imported, failed,
  installed, error}`; `pluginImportCancel {id}`; `pluginImportState {id}` → `{state, items, installed, bytes, files,
  aborted}`.
- Events (`RigPlugins.onEvent`): `importProgress`, `imported`.
- Grants are bound to `read[i]` by index and voided by any change there (pick, label, types, a reorder). PL4's upgrade
  sheet re-prompts on any positional change. After an upgrade `pluginGrantList` shows `picked: null` for a voided pick.
- `.imports.json` per plugin: the ledger for "installed by".
- After the PL4 merge: the page reaches these through `window.rig.plugins` (`grants`, `pickGrant`, `revokeGrant`,
  `scan`, `importItems`, `cancelImport`, `importState`), next to PL4's own members. Settings › Plugins doesn't show an
  importer's picks or a Run/Scan flow yet; PL4's `pl-run-<id>` button is where it would hang. An `imported` event can
  now carry `late: true` (a commit that landed after its call was answered).

### PL5 / later

- Updating or removing what a plugin installed: the ledger has slug, kind, bytes and time. Nothing removes installs
  yet.
- Leftovers are cleaned only with the switch on (review N7, accepted): staging, crashed commit folders
  (`.rig-plugin-commit-*`, which no scanner lists since every scanner skips dot names) and conversion children. A
  conversion child left by a crash also stops by its own CPU limit and RLIMIT_FSIZE.

## Unverified (said plainly)

- The NSOpenPanel path (`pluginGrantPick`) was never clicked. The self-test grants through `grant(url:)`, the same code
  after the panel.
- A cross-volume install (copy instead of rename, and the destination floor) runs on no test: this Mac has one volume.
  `destinationRoom` is unit-tested; its call in `commit` is not.
- The 8-streams-across-plugins cap is unit-tested only (`RigStreamGate`); the self-test has one plugin.
- The idle drop at its real 600 s is not run; the self-test runs it at 0.6 s.
- Revoke end to end (with a running import) is not run. The stopping path is the same as the idle row's stop.
- convert's timeout and `convert.cancel` with a real child are not run end to end; item abort is.
- The launch cleanup of conversion children is unit-tested (`killLeftoverChildren` with `sleep`), not after a real
  crash.
- Grant roots are resolved and opened off the main thread now (skeptic N6), but `grantsFor` is synchronous (PL2's
  seam: welcome is built as the session starts), so main still waits for them, at most 2 s in all. No network volume
  was tried; `.withoutMounting` is reasoned from Apple's documentation, not seen.
- The S1 fix is shown by the unit tests (spawned from a GCD queue, as the app does); no self-test row makes a real
  afconvert pass its RLIMIT_FSIZE (its cap comes from the source's length, which afconvert keeps under).
- N6, N7, N1, N2 and the N10 items are unit-tested at the function the app calls; their wiring in RigPluginImports is
  read, not reverted in an app build.
- The cancel enforcement's stop uses reason `user` (api.md's list has no better word); the 1 h `importTimeout` is not
  run at its real length (the row uses the cancel path, which the timeout calls).
- The self-test streams 64 KiB chunks, not the app's 1 MiB: at 1 MiB an aborted fetch is already fully handed over.
- AudioToolbox parses plugin-written files in the app's process (commit and convert sources). A crash there would take
  the app down. A child process per file was the alternative; this was chosen for simplicity, and the files are only
  imported while the developer switch is on.
- An MP3 frame header followed by other bytes still opens as MP3: AudioToolbox found 2 packets in `0xFF 0xFB` + HTML.
  MP3 has no container to check. Such a file is inert: 0644, quarantined, and decoded only by WebAudio.
- Ogg, Opus and WebM keep the header sniff alone: AudioToolbox does not read them.
- WebKit's own cost of a big message on the main thread is in the self-test's end-to-end figure only; the unit
  benchmark covers the Swift side (1.8 ms per 1 MiB chunk, `-O`).

## Spec questions for PL1

From the skeptic round:

- **A stop reason for an importer that ignored `importer.cancel`** (skeptic N4). Rig answers the call `cancelled` after
  10 s and stops the plugin with reason `user`. A new word (`unresponsive`) would be clearer; api.md §8 allows more
  reasons, but PL2's unit test pins today's ten, so it was not added.
- **An `importer.import` timeout** (skeptic N4): 1 h per call (500 keys) here; the spec has none.
- **A commit that lands after its call was answered** (skeptic N8): installed, rescanned for, and reported in an
  `imported` event with `late: true`. Should api.md say a plugin must await its commits before answering?
- **`index` on welcome's handles** (skeptic N2): `grants.read` is in `read[i]` order, but an entry with no pick is
  skipped, so handle position ≠ `read` index then. An `index` field would make that explicit.
- **8-channel AAC** (skeptic N10): afconvert refuses it; `convert` answers `failed`.
- **Busy** (skeptic S3): `out.write`, `out.mkdir` or `convert` on a path a conversion is writing answers `busy`.

From earlier rounds:

- **Path where a handle goes** (review N11a; ruling: follow §11 exactly): `scope`, as §11.1 says ("a handle or path
  outside what was granted or staged"). A non-string `h` stays `invalid`.
- **Quota abort** (N11b; ruling): items committed before the abort stay installed. PL1 will change §9.3's "nothing is
  installed".
- **A refused commit is quarantined** (N11c; ruling, proposal §4.5), not deleted as permissions.md says.
- **`rescanned`** (N11d; ruling: return the truth): `false`. The rescan runs once per `importer.import` call. The
  example in §3.5 shows `true`.
- **Unknown progress item fields** are refused (`invalid`). The schema's `progressItem` doesn't say
  `additionalProperties: false`; should it? Counts are capped at 2^40.
- **The samples manifest** accepts only the keys the engine reads (listed in `RigCommitRules.instrumentKeys` /
  `layerKeys`) and only `instruments` at the top, at most 1 MiB. permissions.md could list them.
- **Staging depth**: at most 16 components. Not in §4.3.
- **Hidden files** (dot names and UF_HIDDEN) are never listed or opened inside a grant, and **hard links** inside a
  grant are accepted. Neither is in permissions.md `read`.
- **`types` filter**: a folder grant lists only the pick's `types` (plus folders); a file grant is the file.
- **Collisions**: never replace. A slug taken in the destination (any case) or in another My Samples root, or an
  installed instrument id, answers `failed` with a message starting `exists`.
- **`out` ids** are per `importer.import` call; another call's `out` answers `scope`.
- **Streams**: 4 running + 4 waiting per plugin, 8 in all, 503 past them (counted as rate-limited), 16 MiB per
  response (413 without a Range on a larger file).
- **Pads destination**: `~/Music/Worship Rig/Pads`, not the user's chosen pad folder (D60 Q2).
- **A scan with no grants** is refused before the plugin is asked ("nothing picked").
- **Grants and upgrades**: bound to `read[i]` by index and voided by any change there (the coordinator's ruling). The
  spec could say so.
