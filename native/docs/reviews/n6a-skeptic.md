# N6a skeptic review: importer core over an injected fs, plus converter test vectors

Lane `lane-n6a` (worktree `/home/claude/wt-n6a`), builder tip e6ed13e3 on origin/v2-native 895699b7. During the
review origin moved to 5d6994ca (full remote step 10). I rebased onto it; the only conflict was the appended
CONTRACT_CHANGES log, and I kept both sides (full remote first, N6a last). Reviewer commits are prefixed
`n6a-skeptic:`.

**Verdict: MERGE** (after the three fixes below, which are already on the branch). The refactor keeps 1.x
behaviour for the CLI and for the Electron worker on everything I could throw at it. The fixes are small and
regression-tested: two matter only to the native page (N6b), and one is a latent crash on a misused adapter.

## What I checked, and how

### 1. Parity is real, not self-fulfilling

- **The golden was regenerated independently.** I made a temporary detached worktree of base 43620c13 (deleted
  afterwards) and ran `test/unit/exs/parity-golden.mjs` on it. The output is **byte-identical** to the committed
  `parity-golden.json` (92 332 bytes), so the recording is from the base and is deterministic.
- **Normalizations** (`parity-scenarios.mjs normalizer`): temp dir → `<T>`, repo → `<REPO>`, home → `<HOME>`,
  `.probe-<pid>`, `.old-<pid>`, `in N.N s` timings, afconvert's `whole-<sha1(abs src)>` / `cut-<pid>-<random>`
  temp names, and the cache's `builtAt` / root `mtimeMs`. All are machine or clock values. A wrong home or a
  wrong cwd would still show up, because those strings change shape and not just a value. Two comparisons are
  weaker than the rest; both are acceptable, but you should know about them:
  - converter calls are **sorted** before comparing, so call *order* is not checked. That only matters for
    afconvert's source-sorted serial order, which affects speed, not output;
  - `cancel-inside-a-conversion` compares results, events and files, but not converter calls (racy by nature).
- **My own scenarios** (`/home/claude/scratch/n6a-skeptic/scenarios.mjs`, not committed because it needs the base
  tree). Each runs base importer.mjs, the new importer.mjs and the worker's path (the core over the Node adapter
  through the async driver) on fresh synthetic libraries, and deep-compares the normalized output. **All
  identical**; the only difference is extra stack frames in the `x.stack` log line (one frame through the
  adapter).
  1. *Multi-root, duplicates, unicode*: two roots, a duplicate `Test Grand Piano.exs` in the second, `Flügel`,
     NFD `é`, a BOM-prefixed name, `日本ピアノ` and `中文弦乐.EXS` (both slug to `instrument`; upper-case extension),
     a symlinked folder (not descended), the same root listed twice and once with a trailing `/`, and strings
     resolved by stem with another extension in the other root. Scan, then import of everything listed.
  2. *Index cache*: corrupted JSON, a BOM-prefixed cache, an old version, fresh, stale (a sample deleted after
     indexing with the root mtime unchanged → rebuild), cache folder is a file (logged EEXIST), and
     sample-index `loadOrBuildIndex` directly.
  3. *Re-import*: an installed pack with a stale extra file, a work folder from other settings (wiped), a leftover
     `.old-<pid>` folder (rename fails ENOTEMPTY → `reason:'error'`, then the next run resumes), and a run where
     one sample fails to convert (`failed:1`, `message` = first failure).
  4. *Write errors*: real **ENOSPC** (full 96 KB tmpfs), out path is a file (EEXIST), out path too long
     (ENAMETOOLONG). All three map to `reason:'error'` with Node's message, as in 1.x, and leave the same work
     folder behind.

### 2. The sync / async drivers

- `runSync`: a sync adapter receives only plain values. A Promise from a `sync:true` adapter, including one
  mixed into an otherwise sync adapter, throws at once. **F2**: the refused Promise was left unhandled, so a
  later rejection was an `unhandledRejection`, which is fatal under Node's default. Fixed (handled before
  throwing) and tested.
- `runAsync`: a rejection is thrown back in at the `yield`, so the generators' own try/catch sees it. A
  synchronous throw from an async adapter's method happens while the `yield` operand is evaluated, so it is
  caught in the same place. An uncaught error in a generator rejects the returned Promise. Nothing is
  swallowed: every catch in the generators is one 1.x had around the same fs call. No deadlock is possible,
  since the driver awaits exactly one value per step.
- **Cancel**: the generators are the scan side, which has no cancel in 1.x either. In `importOne`, the
  `signal.aborted` checks are at the same points as 1.x (before the work folder, inside the pool, after the
  pool). Over the sync Node adapter, the async driver only yields microtasks, so the worker reads `cancel` at
  the same macrotask turns as before (`pool` + `tick` = `setImmediate`).
- **Error → reason**: every write error inside `importOne` propagates to `importInstruments`'s catch
  (`reason:'error'`, `message` = the error's message), exactly as before. That held for the ENOSPC, EEXIST,
  ENAMETOOLONG and ENOTEMPTY runs above and for the builder's injected ENOSPC test. A failed index-cache write is
  still only logged.

### 3. The scope guard and checkOutDir / S7

- **Lexical bypasses**: all refused with ESCOPE: `..`, `//`, a trailing `/`, `./`, a fullwidth solidus
  `／..／`, an embedded NUL (`a\0/../..`), a relative path, a sibling with the same prefix (`/homex`), and case
  (`/LIB` for `/lib`). Case and Unicode-normalization differences on APFS fail *closed*: a refusal, never an
  escape. A NUL that a C API would truncate yields a prefix, and a prefix of a path under a root is the root or
  inside it.
- **F3**: `importInstruments` handed the adapter `o.out` unnormalized. A trailing `/` or a `./` passed every
  check (they realpath it), and then a scoped adapter refused every write, so the import failed with
  `reason:'error'`. Node never noticed. Now the core normalizes `out` once after the absolute check (1.x's
  `path.join` / `path.resolve` saw the same folder, so Node behaviour is unchanged) and has a test.
- **`remove` never follows a symlink**: checked on the Node adapter (`rmSync` on a link to a folder, and on a
  folder holding a link to a folder) and on the memory adapter. The targets stay intact.
- **Writes do follow a symlink that already exists under the home**: a write to `<home>/link-dir/x` lands in
  the link's target. That is 1.x behaviour and the doc says so ("symlinks are followed by the filesystem").
  The core never creates symlinks.
- Smaller points for N6b, not bugs:
  - `readRoots` must be normalized by whoever builds the scope. A root of `/` would allow everything, so the
    roots must come from Swift's own list, never from a page message.
  - `mkdir` of the cache folder is recursive and creates missing ancestors outside the scope.
  - `remove` is allowed anywhere under the home, so a compromised page could delete other packs there. Only the
    page itself is that adversary, and rename-then-remove could do the same, so this is acceptable as designed.
- Pre-existing and unchanged (1.x has the same):
  - `checkOutDir` / `insideDir` use Node's JS `realpathSync`, which (as I understand it; I could not test this on
    Linux) does not canonicalize case on APFS. On a case-insensitive disk, a differently-cased `--out` could slip
    past the `<repo>/app` rule in the **CLI**. The app is also bound by `allowedOut`, which fails closed.
  - Instruments whose names are entirely non-Latin all slug to `instrument`, and dedupe keeps one of them.

### 4. Ported helpers

- `sha1Hex` = node:crypto on the FIPS vectors, 1 000 000 × `a`, and 12 000 random strings (lengths 0–299, including
  NUL, a lone surrogate, astral characters and BOMs). The builder's browser test also checks it in Chromium.
- `posix-path` = node:path.posix on 162 014 calls (every string of up to 6 atoms from `/ . a b.c .. ''`, plus
  40 000 random joins and resolves), in addition to the builder's 180k sweep.
- `buffer-shim` covers what parser.mjs calls. I grepped it: `Buffer.isBuffer`, `Buffer.from(ab, off, len)`,
  `toString('latin1' | 'utf8', s, e)`, `readUInt32LE/BE`, `readInt32LE/BE`, `readInt8`, `subarray` (keeps the
  class), `some`, indexing and `length`. **F1**: its UTF-8 decoder stripped a leading BOM, while Node's
  `buf.toString('utf8')` keeps it as U+FEFF, so an `.exs` name or sample fileName starting with a BOM parsed
  differently in the page. Fixed (`ignoreBOM: true`); a Node-side test now compares the shim with Buffer on
  BOM, invalid UTF-8, latin1, clamped ranges and every read method.
- core.mjs's own decoder (`ignoreBOM: true`, for `readFileSync(p, 'utf8')`) was already right.

### 5. Packaging

- `build.files` gains `core`, `posix-path` and `node-adapter`. I simulated the package: I copied **only** the
  `tools/` entries of `build.files` (11 files) into a temp dir and forked the worker from there. Its imports all
  resolved; a scan, an import (27 notes, 31 progress events) and the `<packaged root>/app` refusal (`bad-out`)
  worked. `buffer-shim`, `convert-ref`, `convert-vectors.json`, `writer`, `validate-pack`, the fixtures and the CLI
  are not packaged. That matches the CLAUDE.md rule that only the tools/exs modules ship.
- build-lint (`--no-boot`) builds with electron-builder and checks the real output; result in Gates.

### 6. Converter vectors

- The chain matches `convert.mjs ffmpegArgs`: one `atrim → asetpts → highpass` instance per segment (so the
  filter state resets per segment), `concat`, then `volume=<round2> dB` (|gain| ≥ 0.05), then `afade t=out`
  with `st` printed with `toFixed(6)` and `d` in microseconds, converted to frames by rounding.
- `ffmpegArgs` drops a `{start:0, end:null}` segment even inside a multi-segment list, while the reference keeps
  it. `zoneSlice` only adds `segment2` when the first segment has an end, so the importer never builds that
  list. Not a bug, but a native runner should not "fix" it differently.
- Tolerances are meaningful:
  - frame counts and the cut map are exact;
  - the checkpoints (64–78 per vector) include both sides of every segment join, both fade edges and both ends;
  - the RMS covers the whole output;
  - `native: 1e-5` is about ⅓ of a 16-bit step;
  - double precision is stated for Swift (a float32 biquad drifts by about 5e-4).
- ffmpeg 6.1 here:
  - cuts are bit-exact; gain is within 0.5 LSB; fades are within 1 LSB;
  - with `precision=f64` the high-pass is within 0.5 LSB;
  - at ffmpeg's **default** precision, which is what 1.x ships, the high-pass is 12–28 LSB away. So a native
    converter that passes the vectors will match the exact maths, not 1.x's bytes. The difference is about
    −60 dB and inaudible; the docs say so.
- The `native` slot is inert in Node: the Node adapter's `encoders()` never sets it, the CLI accepts only
  `auto|ffmpeg|afconvert`, and `publicEncoder` adds `native` only when it is set.

### 7. No behaviour change for users

- The CLI (`tools/import-garageband.mjs`) and `importer-host.js` are untouched.
- The export surface of importer.mjs, sample-index.mjs and convert.mjs is unchanged, apart from the added
  `NODE_ADAPTER` and a `native` key in `FORMATS`, which nothing iterates.
- The parity golden compares, byte for byte, the progress events, logs, converter argv, output trees (manifests
  by content hash) and refusals. `gainTrim` and level rounding are in mapping.mjs (untouched), and the builder
  showed that a one-character rounding change fails the "import" scenario.
- One wording change, documented in CONTRACT_CHANGES: `chooseEncoder`'s "cannot write" note now names the
  encoder. 1.x said "afconvert" even for ffmpeg, which is reachable only by a CLI format ffmpeg lacks.
- Behaviour notes (no user impact):
  - sample-index's `loadOrBuildIndex(roots, null)` now falls back to the default cache file, where 1.x threw and
    logged. Nothing passes null: the CLI passes its default, and the app path already used `o.cache || DEFAULT`;
  - the probe's leftover clean-up removes recursively (1.x would have thrown on a folder named `whole-*`).

### 8. Gates

All on the reviewed tree (9969babb before the rebase). One suite at a time, in the background with logs (another
heavy agent was running).

| gate | result |
|---|---|
| exs + importer-host (`node --test test/unit/exs/*.test.mjs test/unit/shell/importer-host.test.mjs`) | 92 tests: 85 pass, 0 fail, 7 skipped (opt-in real-Apple-file tests, as on base); ffmpeg vector checks ran |
| unit (gates.mjs) | PASS, 1123 tests: 1090 pass, 0 fail, 33 opt-in skips (includes core-browser in Chromium) |
| shell-unit (gates.mjs) | PASS |
| electron (xvfb-run, electron.boot + electron.importer) | PASS, 24 tests: 23 pass, 1 macOS-only skip |
| build-lint `--no-boot` | 45/45 pass, 2 skipped (no .app on Linux; no boot); all 11 tools/exs modules packaged, nothing else from tools/ |
| fixtures | `git status --porcelain native/golden native/core/tests/fixtures test/fixtures` empty |

After the rebase (conflict in CONTRACT_CHANGES.md only, so per Gate scope no suite reruns): core, core-parity,
importer and convert-vectors pass 23/23.

## Fixes made (on lane-n6a)

- **F1** `tools/exs/buffer-shim.mjs`: `TextDecoder('utf-8', { ignoreBOM: true })`, so `toString('utf8')` keeps a
  BOM as Node does. Test: core.test.mjs "buffer-shim = Node Buffer…".
- **F2** `tools/exs/core.mjs runSync`: the refused Promise gets a no-op rejection handler before the throw. Test:
  the runSync test now asserts there is no `unhandledRejection`.
- **F3** `tools/exs/core.mjs importInstruments`: the `out` folder is normalized once (`outDir`) and used for
  `allowedOut`, `freeBytes` and `importOne`. Test: core.test.mjs "n6a-skeptic F3…".
- Style: wrapped the four new lines over 120 characters (import-worker, buffer-shim, sample-index, convert-ref).
  core.mjs keeps the long lines it moved verbatim from 1.x, which keeps the diff against base reviewable.

## Recommendation for N6b: what to read through symlinks

Keep the core's checks **lexical, on normalized paths** (refuse, never resolve, anything with `.`, `..`, `//`, a
trailing `/` or a NUL), and **follow symlinks on read as 1.x does**. Then shrink what a followed link can expose:

1. **`read` returns bytes only for what the core reads**: `*.exs` under the library roots, the one index-cache file,
   and `<out>/.<id>.importing/settings.json`. Cap the size (for example 32 MB). Audio is never returned to the page;
   only the Swift converter opens it (`convert`), and only for an audio extension (`AUDIO_EXT`).
2. **Writes, `rename`, `link` and `remove` are strict**: the realpath of the parent must be inside the realpath of
   the output home, the last component is opened with `O_NOFOLLOW`, and `remove` deletes a link itself (lstat). The
   core only writes inside folders it creates, so this costs nothing, and a symlink planted in My Samples cannot
   redirect a write. If the user has made the whole home a link to another drive, comparing realpaths still
   works.
3. **Reads stay lexical plus follow, not realpath-strict**, unless Ryan says his libraries are never relocated.
   Logic's "Relocate Sound Library" (as I understand it, not verified here) moves the content to another drive
   and leaves symlinks behind. A strict "the realpath must be inside a root" rule would then refuse his whole
   library. A realpath check against the realpath of each root only tolerates a link at the root itself, not at a
   subfolder. The S7 checks the core already does (realpath for the `.exs` an import names and for absolute
   sample paths stored in an `.exs`) stay as they are.
4. The scope (roots, home, cache) comes from Swift's own configuration, normalized, never from a page message.
   Use `realpath(3)` or `URL.resolvingSymlinksInPath()` consistently on both sides of each comparison, and check
   on the Mac whether it canonicalizes case.

Residual risk with (1)–(3): a symlink inside a library root pointing at a private file lets the page parse that
file as an `.exs` (named `*.exs`) or have Swift try to decode it (named `*.wav`). Neither sends the file's bytes
to the page. Only someone who can already write into the user's library can plant such a link.

## Questions for Ryan

1. **Is your Logic / GarageBand sound library on an external drive** (Logic › Sound Library › Relocate)? If not, the
   2.0 Mac importer can be strict and read only files that really sit inside the Apple library folders. If yes, it
   has to follow the links to the other drive, as the current importer does.
2. **Is `~/Music/Worship Rig/Samples` a link to another drive?** (Either answer works with the recommendation; it
   only decides what the self-test should cover.)
3. Instruments whose names are entirely non-Latin (for example Japanese names) all get the same id, so only one of
   them can be imported. The current app has the same limit. Fix it in a later lane (it would change the folder
   names of such packs)?

## For the orchestrator

- Pre-existing, not N6a, so no fix: the non-Latin slug collision; the CLI `checkOutDir` case point on APFS; and
  `ffmpegArgs` dropping a whole-file segment inside a multi-segment list (unreachable).
- Temporary state removed: the base worktree, the tmpfs mount and the scratch temp dirs (the scenario scripts stay
  in `/home/claude/scratch/n6a-skeptic/` for reruns).
