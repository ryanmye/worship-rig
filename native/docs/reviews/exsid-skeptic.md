# EXSID skeptic review: importer ids for non-Latin names, collision protection

Lane `lane-exsid` (worktree `/home/claude/wt-exsid`), builder tip af568b04 on origin/v2-native 591775f0. origin had
not moved when I checked, so no rebase was needed. Reviewer commits are prefixed `exsid-skeptic:`. Scratch probes:
`/home/claude/scratch/exsid-skeptic/probe.test.mjs` (not committed: it is fuzz and scenario code over the fake
library; the regressions it found are now in `exsid.test.mjs`).

**Verdict: MERGE** (after the two fixes below, which are already on the branch). No ASCII name changes id, no 1.x
pack changes id or stops playing, and I found no sequence of runs that writes into another instrument's folder.
F1 is the only real compatibility gap I found: an empty folder counted as taken, so a re-import would have moved to a
new id. F2 is a small 1.x-compatibility slip in the CLI. Both are fixed and regression-tested.

## Fixes

- **F1 (compat): an empty folder, or one that holds only a `.DS_Store`, was "taken".** Example: you delete a
  pack's files in Finder and keep the folder, then re-import. 1.x refilled `<id>/`. The lane sent the import to
  `<id>-<hash>`, so songs that use `user:<id>` would have stayed silent. Now `folderState` lists the folder when it
  has no usable manifest. If the folder holds nothing but `.DS_Store`, it is `free`. Anything else in it (a stray
  file, audio without a manifest) is still `taken`. `core.mjs` folderStateG; test `exsid.test.mjs` "F1".
- **F2 (compat): CLI `--id` went through the new `slugify`**, so `--id "Großer Flügel"` became
  `gro-er-<hash>` instead of 1.x's `gro-er-flugel`. Re-running an old command line would then have created a second
  folder. `--id` now uses `legacySlug` (the 1.x chain). The taken check still protects other instruments'
  folders. `tools/import-garageband.mjs`; test "F2".
- **Help text:** `--help` now says that `--id` exits 2 when the folder holds another instrument. The docs said so
  already. `docs/garageband-import.md` now also lists `sha1.mjs` among the core's page modules (two places) and
  covers F1/F2.
- **Browser id parity:** `core-browser-scenario.mjs` / `core-browser.test.mjs` now compute 16 ids (8 non-Latin,
  mixed, ß, emoji and accented names, each in NFC and NFD) in Chromium and in Node. The deep-equal shows they
  match, and they equal `slugify` (`ピアノ` → `instrument-64c02412`). Before this, the page test only covered
  ASCII names.
- CONTRACT_CHANGES "EXSID" has a closing "exsid-skeptic fixes" item for F1 and F2.

## 1. Compatibility

- **The sweep compares against the real 1.x slugify.** I checked the bytes of `v1.1.2:tools/exs/mapping.mjs`. Its
  mark class is the literal U+0300–U+036F (`od`: `314 200` … `315 257`), the same as the frozen `slugify1x`
  (`̀-ͯ`) and the new `folded`. The chain order matches: NFKD, strip marks, lower-case, `[^a-z0-9]+`→`-`,
  trim dashes, slice 60. The `source` label format (`sourceLabel`) is the same in v1.0.0, v1.1.x and the lane, so
  "own" detection works on every pack 1.x ever wrote.
- **Fuzz.** I ran 300 000 random ASCII strings: all 128 code points including controls, punctuation-heavy, 0–120
  characters. `slugLoses` was false for all of them and `slugify` equalled `slugify1x` for all of them. I also ran
  200 000 strings mixing Latin-1, Latin Extended-A/B, combining marks, ligatures, full-width forms, ①, ½ and Ⅷ.
  Every one either keeps its 1.x id or is lossy. A lossy one always has `legacySlug` = 1.x, a hashed id ≤ 60
  characters matching `^[a-z0-9]+(-[a-z0-9]+)*$`, and the suffix equal to node:crypto SHA-1. The characters that
  count as lossy are in `scratch/exsid-skeptic/loss-chars.txt`: ÐØÞßæðøđĦħıĸŁłŉŊŒœŦŧ and most of Latin
  Extended-B. Dotless `ı` (Turkish) and `ŉ` are among them. Accented letters that decompose (é ü ñ ç å Å Ö) are
  not lossy.
- **ß / ø / æ … with a 1.x pack.** I imported `Großer Flügel` and `Æolian Organ`, moved them to their 1.x ids
  (`gro-er-flugel`, `olian-organ`) with the manifest id rewritten, then re-imported both in reverse order. Both were
  adopted in place. The scan said `installed` at the 1.x id, and no second folder was created. The builder's test
  covers the `instrument` case (all-Japanese). Songs keep `user:<old id>` because the manifest id and folder don't
  change.
- **Silent duplication.** None in the cases above. The only remaining ways to get a second folder for "the same"
  instrument are deliberate: see "Risk" below.

## 2. adopt / own / taken (`assignIds`, `nameKey`)

The rule is: *own* means the manifest has exactly one instrument, and its `source` ends in an `.exs` with the same
NFC, case-folded name.

- **Can a re-import write into a folder that holds a different instrument?** Only when that instrument has the
  *same name* (up to case and NFC), and dedupe already merges those into one entry, exactly as 1.x did. I tested
  each of these and none was overwritten: a manifest with two instruments (one of them matching), no `source`,
  unreadable JSON, a plain file at the id, a hand-made pack, and a patch-pack folder (the builder's test).
- **Pack from another Mac.** A source label of
  `GarageBand Instrument Library/Sampler Instruments/01 Pianos/ピアノ.exs`, in NFD, is own. So is
  `Logic …/TEST GRAND PIANO.EXS`, a case difference. Only the basename counts, and the origin word is stripped.
  `EXS` labels work too, since every origin is one word.
- **Sequences.** I ran `Piano?` alone, then `Piano!`, then both in either order, then deleted `Piano?`'s folder and
  re-imported `Piano!`, then ran a 4-instrument mix three times. Every instrument stayed in its own folder. A pack
  never moved into a freed folder, and there were never more folders than instruments.
- **`installed` vs 1.x.** 1.x checked `exists(<out>/<plan.id>/manifest.json)`, which was true even when the folder
  held *another* instrument's pack. Now it means "this instrument's own pack is installed". For every 1.x pack of a
  uniquely-slugged name, the result is the same. For a 1.x `instrument` pack, it is shown on the instrument that
  owns it, at id `instrument`.
- **CLI `--id` exits 2 on a taken folder** (it used to replace). I think that is right. 2 is already the CLI's
  usage-error code (`--id` with several matches, a bad `--out`). The message says what to do. A re-import onto
  your own `--id` folder still works (the builder's test). Docs and help now both say it.
- **One unlikely gap:** if your own pack sits at `-3` and `-2` is free, the adopt pass stops at the first free
  numbered id and would allocate `-2`. Getting there needs three instruments whose names share a slug, a
  hash-suffixed folder that is taken, and then a deletion. I left it.

## 3. Dedupe

- **ASCII, the same as 1.x for the cases that matter.** GarageBand and Logic copies of one name are still merged,
  keeping the copy with the most found samples. 1.x merged by *id*. That also merged different names with one slug
  (`Piano!` / `Piano?`, `Café` / `Cafe`, `Grand Piano` / `Grand-Piano`, full-width `ＰＩＡＮＯ` / `PIANO`). Now those
  are separate entries, and the second one gets `<id>-<hash>`. Existing packs still keep their folder, because own
  wins over run order.
- **Two genuinely different instruments with the same name in GarageBand and Logic** (plain terms): the app treats
  them as one instrument, exactly as 1.x did. The list shows one row. An import brings in whichever copy has more of
  its audio files on this Mac, into one folder. If that changes later (for example, you download Logic's extra
  content), a re-import fills the *same* folder from the other copy, so songs using it would then play that copy.
  You cannot import the other one from the app. The workaround is the CLI with `--import <path>` and a different
  `--id`. This is unchanged from 1.x.

## 4. Hash

- `sha1.mjs`'s `sha1Hex` is **byte-identical** to the body removed from `core.mjs` (diff of the two function
  bodies: identical). `core.mjs` re-exports it, and the work-file name and node:crypto tests pass.
- Determinism across engines: the browser test (Chromium via `PLAYWRIGHT_BROWSERS_PATH=/root/.cache/rig-pw`, not
  skipped) passes with the 16 added non-Latin / NFD ids.
- The cap holds: I swept 130 lengths × 4 bodies × 4 tails. Every id was ≤ 60 characters with no trailing `-`, and
  NFD gave the same id as NFC. One note: 1.x itself *can* produce a trailing `-` for ASCII names cut at 60
  characters (`'a'×59 + ' b'`), and `legacySlug` keeps that on purpose, because that is the folder 1.x made.

## 5. Packaging

- `sha1.mjs` is in `build.files`, in build-lint's `shippedFromTools` (`PASS packaged: tools/exs/sha1.mjs`), and in
  the core-browser page whitelist (the "exactly the whitelist" assertion passes).
- **Simulation:** I copied only the `tools/exs` and `importer-host.js` entries of `build.files` (plus
  package.json) into a temp dir. There, `importer.mjs`, `core.mjs` and `sample-index.mjs` imported and ran. The
  static import closure of `import-worker.mjs` is core, posix-path, sha1, parser, layout, mapping, importer,
  node-adapter, convert and wav, with nothing missing. I then deleted the temp dir.

## 6. Gates (tip after fixes)

| gate | result |
|---|---|
| exs + importer-host (`node --test test/unit/exs/*.test.mjs test/unit/shell/importer-host.test.mjs`) | 104 tests: 97 pass, 7 opt-in skips, 0 fail (builder: 102; +2 F1/F2) |
| unit (`gates.mjs unit`) | PASS, 1105 pass / 33 skip / 0 fail |
| shell-unit (`gates.mjs shell-unit`) | PASS, 473 |
| build-lint `--no-boot` | 46/46, 2 skipped (no .app on Linux; --no-boot) |
| electron.boot + electron.importer (`xvfb-run`, shell `--only electron`) | PASS, 24 tests: 23 pass, 1 macOS-only skip (30.6 s) |

The parity golden and the fixture folders are unchanged (`git status` clean).

## Risk, in plain terms for Ryan

- **Packs people already have:** nothing moves and nothing is renamed. English (ASCII) names keep exactly the same
  folder and id; I checked this against the real 1.x code and with 300 000 random names. Packs that 1.x put at
  `instrument`, `gro-er-flugel` and the like stay there, and re-importing them updates them in place.
- **What changes for an existing user:** a re-import no longer overwrites a folder that the importer can't prove
  holds *the same instrument*. Examples: a pack you made by hand, a folder whose `manifest.json` you deleted, or a
  pack from an `.exs` Apple later renamed with different accents or punctuation (case alone is fine). In those
  cases the new import goes into a second folder (`<id>-<8 hex>`). The old folder keeps playing, and songs keep
  using it. That is a deliberate trade: a stray duplicate folder instead of losing someone's files. Empty folders
  are reused, as in 1.x (F1).
- **CLI only:** `--id` onto a folder holding a different instrument now stops with exit code 2 instead of replacing
  it. A half-finished `--batch` CLI import of a non-Latin instrument, started on 1.x, restarts its conversions
  rather than resuming. 1.x's hidden `.instrument.importing` work folder is left behind (harmless, hidden).
- **Cosmetic:** the id the import list shows can differ from the one used when you import only some of several
  instruments whose names share a slug (`Piano!` / `Piano?`). The UI tracks rows by `.exs` path, not by id, so
  nothing breaks, and a rescan shows the real id.
