# PL3 mid-way security review (importer kind)

Reviewed: lane-pl3 at **87831912** (base cfe54bb4). The later commit 2953492d changes only
`native/apple/tests/plugins/import.swift`, so every source line below is the same at both commits. Contract: worship-rig-plugins
7eba0d1 (api.md §8, §9.3, §11, §12; permissions.md; NOTES.md "For PL2"). Design: PLUGINS-PROPOSAL §3.3–3.6.

**Verdict: CONTINUE AFTER FIXES** (S1–S3). The read boundary held under every attack I ran. All three must-fix items are
resource bounds that a hostile importer can get past: disk (S1, S2) and the app's memory (S3).

## How this was tested

- **Harnesses.** I built swiftc harnesses over the real `RigPluginImportFS` / `RigPluginImportPolicy` sources, with the same
  file list as `tools/plugins/swift-unit.sh`. They ran on scratch trees under the session scratchpad. Nothing ran in
  `~/Music`, the store, or the worktree.
- **Benchmarks.** A swiftc benchmark measured the big-message cost. `/usr/bin/afconvert` ran with the lane's exact argv
  for the conversion bomb.
- **Kill test.** I sent kill -9 to a harness child in the middle of `RigImportFS.stage`.
- **Not run.** I did not run the app self-test or `tools/mac/check.sh`, because another lane's check.sh was using the
  shared heavy slot. Anything about `RigPluginImports` (WebKit-bound) is reasoned from the code. Each item says which.

## S-items (must fix)

### S1. A deep staging tree can never be deleted, so it outlives the run's quota and stays on disk

`RigPluginImportFS.swift:282`: `removeTree` gives up at `depth < 64`. A staging path is limited only by the relPath
pattern: 1024 bytes, so about 500 one-letter segments (`RigPluginManifest.swift:162`). `mkdirs` (`:221`) creates any
depth.

Scenario:
1. The plugin calls `out.write {path: "a/a/…(80×)…/big.wav"}` up to its quota.
2. The commit's `walk` reports `.other` past 16 levels, so the commit refuses and quarantines the item.
3. `prune` (`RigPluginImports.swift:940`), `out.abort`, `abortRun` (`:617`), `closeArea` (`:1502`), `endRun` (`:360`)
   and `cleanLeftovers` (`:269`) all call `removeTree`. Each one fails silently and keeps the data.

The next run gets a fresh budget, so per-run `quotaGB` is bypassed. The plugin can fill the disk down to the 25 GB floor
with data hidden in `<plugins>/<id>/.import-staging*` or `.import-quarantine`. The data stays across launches until the
plugin is removed. It also breaks the quarantine's 8-item / 256 MiB cap.

Shown: an 80-deep `RigImportFS.write` of 4 MiB returned success. `removeTree(run)` returned false, and 84 entries plus
the 4 MiB stayed on disk.

Fix:
- Refuse staging paths deeper than the commit's walk allows, in `out.write`, `out.mkdir` and convert `dst`. The pads
  rule needs 4 levels; 16 matches `walk`.
- Make `removeTree` iterative, with no depth cap, or have it fail loudly.

### S2. `convert` output has no size bound, so one call can blow through the quota and the 25 GB floor

`RigPluginImports.swift:1006` checks the budget with `size: 0` before the child starts. The real size is checked only
after afconvert exits (`:1127`). Up to 2 children run per run (`:1013`), each for up to 120 s (`:1062`). A source can be
a tiny staged file (bounded by the quota) or a granted file.

Measured: a 198 KB FLAC of 20 minutes of silence became a 230 MB WAV with the lane's argv
(`-f WAVE -d LEI16@48000 /dev/fd/3 out`) in **0.15 s**. That is about 1160× amplification at about 1.5 GB/s.

So a run with the default 2 GB quota can put 2 × (WAV's ~4 GiB) on the disk before any check. I did not verify whether
afconvert stops at 4 GiB for WAVE; if it doesn't, the bound is 120 s at disk speed. That lands below the floor on a disk
with under 33 GB free. Two importers can run at once.

Two more gaps:
- A convert whose item was committed or aborted is not killed (`:1097-1100` only discards the output at the end), so it
  keeps writing for up to 120 s.
- A conversion is never charged to the files cap before it runs, so up to 18 extra files are possible.

Fix:
- Before spawning, bound the output: read the source's frames and channels (ExtAudioFile / `afinfo`) and refuse if
  `frames × channels × 2` (at the target rate) is over the remaining quota or the floor.
- Also watch the temp file's size from a timer, and SIGKILL past the remaining budget.
- Kill an item's converts when it commits or aborts.

### S3. `progress` fields pile up without limit in the app's memory

`RigPluginImports.swift:1353-1357` merges every field of every progress item into `run.progress[key]`.
`RigPluginSession.validProgress` (`RigPluginPolicy.swift:1114`) checks `key`, `state`, `name`, `done` and `total`, but
lets any other field through. Shown: an item with a 60 KB unknown field validates `true`.

Keys are capped at 2000 (the scan), but field names are not. A plugin sending 10 progress messages a second, each with
new 60 KB fields, grows the host by about 600 KB/s (about 2 GB an hour). Every message also `touch`es the run, so the
idle drop never fires. `state()` (`:1530`) then serialises the whole lot to the main page on every poll.

Fix: keep only `name`, `state`, `done` and `total`, and cap `name` as the validator does.

## N-items (should fix or decide; not blocking)

### N1. Grants survive an upgrade that changes what they expose

`grantsFor` (`RigPluginImports.swift:289-291`) matches a stored grant to `read[index]` by index and `pick` only.
`RigPluginStore.install` keeps `state[id]`, grants included. Version 2 can widen `types`, for example from `[".wav"]` to
`[".plist", ".sqlite", ".json"]`, or change the label, and the user's old folder grant is reused without a new pick.

The upgrade does leave the plugin disabled, and PL4's sheet re-enables it. But nothing tells the user that the old pick
now reads more. Fix: store `{pick, types, label}` with the grant and drop it when they change. PL4 should know about this.

### N2. Stream reads continue for the stop grace after a revoke

`revoke` → `stop` → state `.stopping` (`RigPluginRunner.swift:397-416`). Calls are refused once stopping starts
(`:240-244`). But `handleFile` (`RigPluginImports.swift:1185`) and `going` (`:1216`) check only `live(r)`. `endRun` runs
on `stopped`, not on `stopping` (`:375`). So `/~f/` requests keep being served for `stopGrace` (2 s) plus the kill grace.
`storage.set` still works while stopping (§6), so up to 256 KB of a just-revoked file can be kept. Reasoned from the
code, not run.

Fix: `going` and `handleFile` require `r.state == .running`, or end the run on `stopping`.

### N3. `out.write` truncates before it checks for a hard link

`RigPluginImportFS.swift:248-255` opens with `O_TRUNC` and only then checks `st_nlink == 1`. Shown: with a hard link to
an outside file in staging, `write(append: false)` answers `invalid`, but the outside file is already 0 bytes.

A plugin cannot create links in staging, so this is defence in depth. Fix: open without `O_TRUNC`, check with `fstat`,
then `ftruncate`.

### N4. The hidden-file rule has gaps

Shown (T1):
- An in-grant link `tohidden.wav → .hid/secret.wav` is listed with the hidden target's path (`:158-166`; `inside` at
  `:190` allows dot components).
- `UF_HIDDEN` items are listed, because only a leading dot is checked (`:149`). An example is `~/Library` when the user
  grants their home folder. This part is reasoned from the code.
- A hard link inside the grant reads a file outside it (T2: read "SECRET"). The user made that link, but say so in the
  docs.

### N5. Main-thread cost of 1 MiB `out.write` messages

Measured 16.4 ms per message (JSON parse + byte check + base64 decode, `-O`). At `bigBytesRate` = 32 MiB/s
(`RigPluginPolicy.swift:68`) that is about 38% of the main thread, before WebKit's own copy (not measured). The 8 MiB
burst makes a gap of about 100 ms, which is under PL2's 250 ms bar.

Fix: lower the rate to about 8 MiB/s, or parse and decode big messages off the main thread. Measure it in the self-test
like PL2's flood row.

### N6. Disk-floor gaps

- `run.free` is nil until the io queue fills it in (`:98`, `:328`), and `check` skips the floor when it is nil.
- A cross-volume install copies into the destination volume with no free-space check (`RigPluginImportFS.swift:402-418`).
  Example: My Samples on an external disk.
- `out.mkdir` is not counted (`:677-697`), so a plugin can make any number of folders.

### N7. Leftovers are cleaned only with the switch on

`cleanLeftovers` (`:247-273`) runs only when `RigPluginImports` exists, and only for the current destinations. A
quota-sized dot-folder or staging tree left by a crash stays hidden if the developer switch is then turned off.

Shown, the "bad pack leaves none" gate: kill -9 in the middle of `stage` (400 files) left only
`.rig-plugin-commit-K/pack/`, with 70–185 files in it, and never a slug folder. Every scanner skips dot names: hostkit
`samples.cpp:278`, `pads.cpp:47`, `patches.cpp:58`, and `server.js:225/369/475`. So no scanner ever lists a half-committed
pack. The gate holds; this item is only about the leftover disk use.

### N8. afconvert lifecycle

- A child outlives an app crash, with no timeout.
- `kill(job.pid)` from the timer or cancel (`:1059`, `:1139`) can race the reaping `waitpid` (`:1065`) before
  `convertDone` zeroes `pid`. That is a small PID-reuse window.

Fold the fix into S2. One option is a process group or `POSIX_SPAWN_SETSID` with a watchdog. Reasoned only.

### N9. The samples manifest passes unknown keys through

`samplesManifest` serialises the plugin's object as given (`RigPluginImportPolicy.swift:754-755`).

The engine reads several of those keys (`app/js/engine/sampler.js:96-150`):
- `group` puts a plugin instrument into a factory group such as "Piano";
- `release`, `gainTrim`, `undampedFrom` and `maxSec` are clamped there;
- `license` and `attribution` are any type and any length.

Top-level junk up to 4 MiB also passes. Factory ids can't be shadowed, because user ids get the `user:` prefix.

Fix: allowlist the keys `normalizeManifest` reads, and check the strings with `plainText`.

### N10. The sniff is a header check

Shown (T9): `"ID3"` followed by shell text, and `0xFF 0xFB` followed by HTML, both pass as `.mp3`. Installed files are
0644 with `com.apple.quarantine` (T14: a 0755 staged file was installed as `-rw-r--r--` with the xattr), so nothing
executable lands.

Folders named `Foo.app` are allowed in pads and samples items. No Info.plist and no executable can be put in them, so
they are inert. A cheap extra rule: refuse folder names with a package extension.

### N11. Spec conformance

- **(a)** A path given as `h` answers `invalid` (`RigPluginImports.swift:435-437`). A bad `out.write` path answers
  `scope` (`:563-565`). §11.1 `scope` covers "a handle or path outside what was granted or staged". Pick one and say
  which in LANE.md.
- **(b)** A quota abort keeps the items already installed. §9.3 says "nothing is installed". This needs a PL1 ruling.
- **(c)** A refused commit is quarantined. permissions.md says "the item's staging is deleted".
- **(d)** `out.commit` always answers `rescanned: false`; the spec example shows `true` (§3.5).
- **(e)** `RigImportLimits` says that past the bytes cap "only the item's file list and the reason are kept"
  (`RigPluginImportPolicy.swift:65-66`). `prune` removes the whole folder (`RigPluginImports.swift:940`).

### N12. Escape tests the proposal asks for

The self-test probes a path where a handle should be (`fs.stat '/etc/hosts'`, `/~f/../../../etc/hosts`, and others). It
has no `/~f/` probe for an off-origin fetch (another plugin's or the main page's origin) or a navigation (top-level or
iframe to `/~f/<h>`).

The scheme handler accepts `/~f/` only when `host == plugin.id` (`RigPluginRunner.swift:663`), so I expect a 404. That is
reasoned only. Add both rows.

### N13. `RigGrantRoot.closed` crosses queues

`begin` reads `closed` and dups `root.fd` on `streamIO` (`:1241`), while `endRun` closes it on `io` (`:365`). A reused fd
number could be dup'd. The result is discarded, because the run has ended, so this is not exploitable. Do the open and the
close on one queue. Reasoned only.

## Claims that held (tested unless marked)

| Claim | How it was shown |
|---|---|
| A link in a grant that points outside is never listed or opened (absolute, relative `../`, folder) | T1: `out.wav`, `rel.wav`, `outdir` absent; `in.wav` listed as `sub/b.wav` |
| Opens go link-free, component by component; a swap between check and use is refused | T3: `sub` swapped for a link to an outside folder → fd −1; a FIFO swapped in → −1, no hang |
| A grant that is itself a symlink is refused | T4: `openRoot` → nil |
| No `..` or `/` reaches `openat` | T6: crafted components → −1; handles never carry plugin text |
| Staging paths: `..`, `%2e%2e`, absolute, dot, `\`, NUL, non-ASCII, trailing dot or space, `~`, `//` refused | T8: all 14 refused |
| A case or file/folder clash in one item is `invalid` | T7 |
| A link in staging is refused, and `abandon` leaves the destination as it was | T12; `out.write` over a link refused (T13) |
| Never installs over an existing folder in any case | T15: slug `mine` over the user's `Mine` → `exists`, `keep.txt` intact |
| Installed files are 0644 with quarantine; folders 0755 | T14 |
| Range: multi-range 416, `-0` 416, inverted 416, no Range over 16 MiB 413, long Range clipped to 16 MiB | T10 |
| Handles and cursors are random, per run, and `scope` when forged or from another handle | author's unit vectors plus code (`RigHandleTable`, `RigCursorTable`) |
| A stream URL for another plugin | the handler requires `host == plugin.id`, and handles are looked up in this run's table (reasoned) |
| convert argv is fixed (no plugin text), source is fd 3, `POSIX_SPAWN_CLOEXEC_DEFAULT`, stdio /dev/null, minimal env | code, `RigPluginImports.swift:1151-1179` (reasoned) |
| TOCTOU between the scanner and RENAME_EXCL | only the io queue writes the 0700 dot-folder, and the plugin has no path into it (reasoned) |
| Gated by the developer switch | `RigHost.attachPlugins` is the only constructor (reasoned) |
