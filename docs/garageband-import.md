# Importing GarageBand / Logic instruments ("My Samples")

`tools/import-garageband.mjs` converts the sampled instruments that ship with GarageBand and Logic (EXS/Sampler
instruments: Yamaha and Steinway grands, strings, choirs, bells, …) into Worship Rig's sample format. The app loads
them as **My Samples** next to the built-in instruments.

It runs with Node 18 or later and has no npm dependencies. For audio it uses **ffmpeg** when it is installed
(`brew install ffmpeg`), otherwise the `afconvert` command that ships with macOS. ffmpeg is needed for the best
results: it cuts zones out of Apple's consolidated `.caf` files by exact sample counts, and it writes mp3 like the
bundled library. afconvert has no mp3 encoder and no sample-accurate cut (details below).

## Personal use only

The instruments are Apple's content, covered by the GarageBand/Logic software licence. As far as I understand it,
that licence lets you use the sounds in your own music and performances. It does not let you redistribute the samples
themselves. (That is a plain-language reading, not legal advice.) So:

- The converted files go to `~/Music/Worship Rig/Samples/` (default) or `<repo>/user-samples/`. Both are scanned by
  the app, both are outside what gets packaged, and `user-samples/` is git-ignored. **Never commit, bundle or share
  them.**
- Every instrument's manifest entry carries `"license": "personal-use"` and
  `"attribution": "Apple Logic/GarageBand sound library — personal use only, not redistributable"`.
- The six real Apple instrument *definitions* (zone maps, no audio) used as parser test fixtures are Apple files, so
  they are not in the repo: they live on the Mac in `~/Music/Worship Rig/exs-fixtures/` (override with
  `RIG_EXS_FIXTURES=<dir>`), and `test/unit/exs/real-files.test.mjs` skips when that folder is missing.

## In the Mac app

**Worship Rig 2.0 (the native Mac and iPad app)** plays the packs this guide makes without any import: it reads the
same folder (`~/Music/Worship Rig/Samples/`, or the first `RIG_USER_SAMPLES` entry; on the iPad **Files › On My iPad
› Worship Rig › Samples**), lists them under "My Samples" and picks up new ones with **Settings › Sounds & Samples ›
Rescan**. At launch and on each Rescan the app writes its own merged list of the packs, with file paths, to
`~/Library/Application Support/Worship Rig Native/user-samples.json` (the iPad: the app's Application Support); the
sample files are read in place and never copied. On the Mac, the 2.0 app has the same **Import from GarageBand /
Logic…** dialog as 1.x (lane N6b, "Importer in the native app (N6b)" below): the same list, limits, progress, Stop and
automatic Rescan, but it converts with macOS's own frameworks (AAC .m4a at 48 kHz, 192 kb/s), never with ffmpeg. The
iPad has no importer (there is no GarageBand library on it): copy packs made on the Mac.

In **Worship Rig 1.x** (and the 2.0 Mac app), **Settings › My Samples › Import from GarageBand / Logic…** does the
same as the command line, without Terminal:

1. It looks through the same places the CLI searches (see "Where it looks") and lists every instrument it finds,
   with its size once converted (the same estimate as `--list`, after the 120 MB thinning) and a note when its sounds
   are missing ("Sounds not downloaded", "12 of 60 sounds found") or it is already in My Samples.
2. Tick the instruments you want (search narrows the list; at most 40 and about 2 GB per run) and press **Import**.
   Each instrument shows its own progress bar. **Stop** discards the instrument being converted; the finished ones
   stay. You can close the dialog or Settings meanwhile: a line under the button says how far it is.
3. When it finishes, My Samples is rescanned by itself, and the new instruments are in the picker under "My Samples".

The packs go to `~/Music/Worship Rig/Samples/` (never into the app). The conversion runs in a separate background
process at low priority, with at most 4 parallel encoders (two cores fewer than the Mac has), so the app keeps
playing. Without ffmpeg the dialog says so and uses macOS's afconvert (AAC .m4a, slower); it also finds a Homebrew
ffmpeg that is not on the app's PATH (`/opt/homebrew/bin`, `/usr/local/bin`). The Chrome version has no import
button: use the commands below. The code is `tools/exs/core.mjs` (the importer itself, over an injected filesystem;
see "Importer core (N6a)" below), `tools/exs/importer.mjs` (its Node binding, shared with the CLI),
`tools/exs/import-worker.mjs` (the worker) and `importer-host.js` (Electron main); see CONTRACT_CHANGES
"## v11-importer" and "## N6a: importer core".

## Quick start (Terminal)

```sh
cd ~/Projects/worship-rig
brew install ffmpeg                                        # optional but recommended
node tools/import-garageband.mjs --list                    # what's installed, sample counts, estimated size
node tools/import-garageband.mjs --import "Yamaha Grand Piano" --dry     # preview, writes nothing
node tools/import-garageband.mjs --import "Yamaha Grand Piano"
node tools/import-garageband.mjs --validate "$HOME/Music/Worship Rig/Samples/yamaha-grand-piano"
```

Then restart Worship Rig or use **Settings → Rescan samples**. The instrument appears under My Samples as
"Yamaha Grand Piano (Logic)".

Commands for importing the two pianos into the repo's `user-samples/` (what the first real run is set up to do;
`--batch 60` keeps each command short and is only needed where a command has a time limit):

```sh
node tools/import-garageband.mjs --list --pianos
node tools/import-garageband.mjs --out user-samples --import "Yamaha Grand Piano"
node tools/import-garageband.mjs --out user-samples --import "Steinway Grand Piano 2" \
  --id steinway-grand-piano --name "Steinway Grand Piano"
node tools/import-garageband.mjs --validate user-samples/yamaha-grand-piano
node tools/import-garageband.mjs --validate user-samples/steinway-grand-piano
```

When the library is not in the default place (for example a copy mounted elsewhere), add
`--root "<…>/Logic" --root "<…>/GarageBand/Instrument Library"`.

| option | meaning |
|---|---|
| `--list` | Instruments found. `samples` = audio files found / files needed; size = estimate of the converted output. `(consolidated)` marks instruments that live in one `.caf`. Combine with `--pianos` / `--import` to filter. |
| `--import "<text>"` | Import every instrument whose name contains the text (case-insensitive); an exact name match wins over substring matches. Repeatable. |
| `--pianos` | Import every name matching `piano\|grand\|upright\|keys`. |
| `--dry` | Print the plan (layers, notes, size), write nothing. |
| `--out <dir>` | Output root (default `~/Music/Worship Rig/Samples`; `<repo>/user-samples` also works). A folder inside `<repo>/app` is refused, since it would be packaged. |
| `--format mp3\|m4a\|wav` | `mp3` (default with ffmpeg) = 160 kb/s, 48 kHz, like the bundled library. `m4a` (default with afconvert only) = AAC 192 kb/s. `wav` = 16-bit PCM. |
| `--bitrate 160k` / `--rate 48000` | Encoder bitrate / output sample rate (rate: ffmpeg only). |
| `--encoder auto\|ffmpeg\|afconvert` | Default: ffmpeg if installed. |
| `--max-mb N` | If the estimate is above N MB (default 120), thin every layer to a minor-third grid (then evenly) until it fits. `0` = off. |
| `--max-notes-per-layer N` | Thin each velocity layer to at most N notes (minor-third grid first, lowest and highest kept). |
| `--max-seconds auto\|N\|0` | Cut each file after N s. `auto` (default) = the app's own cap + 1 s: 17 s up to C4, 11 s above (the sampler never plays further). |
| `--no-levels` | Don't bake Logic's group + zone volume into the files (see "Levels"). |
| `--id <slug>` / `--name <text>` | Override the output folder/id and the display name (one instrument per run). `--id` refuses a folder that holds another instrument. |
| `--jobs N` | Parallel ffmpeg conversions (default: CPU count, max 8). |
| `--batch N` | Convert at most N files, keep the work folder, exit with code 3. Run the same command again to continue; the finished instrument is installed on the last run. |
| `--dump <file.exs>` | Print everything the parser read from one file, plus the plan. `--hex` adds raw chunk bytes, `--json` gives JSON. |
| `--validate <pack dir>` | Check an imported pack: manifest keys/shape match `app/samples/manifest.json`, velocity layers tile 0–127, every file exists, decodes (ffprobe), lasts > 0.2 s, is not silent (peak ≥ −60 dBFS), has no DC offset (\|dc\|/peak ≤ 5e-4) and is not clipped; total ≤ `--max-mb`. Prints a size table. Needs ffmpeg/ffprobe. |
| `--root <dir>` | Search this folder instead of the Apple locations (repeatable; used for both instruments and audio). |
| `--cache <file>` / `--reindex` | Sample-index cache location / force a rebuild. |

## Where it looks

Instruments (`.exs`):

- `/Library/Application Support/GarageBand/Instrument Library/` (whole tree)
- `/Library/Application Support/Logic/Sampler Instruments/`
- `~/Music/Audio Music Apps/Sampler Instruments/`

Audio files. An `.exs` stores each sample's file name plus a folder path from Apple's authoring machine, so files are
found by name, in this order:

1. next to the `.exs`
2. the stored folder, if it exists on this Mac
3. an index of every audio file under the GarageBand Instrument Library (including `Sampler Files`), `Logic/EXS
   Factory Samples`, `Logic/Sampler Instruments` and `~/Music/Audio Music Apps/{Samples,Sampler Instruments}`. The
   match is by exact name, ignoring case. If two files share a name, the one whose folders match the stored path wins.
4. the same name with a different audio extension (`.aif` → `.caf`, etc.)

The index is cached in `~/Library/Caches/worship-rig-exs-index.json`. It is rebuilt when a search folder's
modification time changes, when it is more than 7 days old, with `--reindex`, or once per run if a selected
instrument has missing samples.

## What gets written

```
<out>/yamaha-grand-piano/
  manifest.json
  v0-64/A0.mp3  C1.mp3  Db1.mp3 …
  v65-99/…
  v100-127/…
```

`manifest.json` has exactly the shape of `app/samples/manifest.json`: `{ "instruments": [ … ] }`, and each instrument
uses the bundled keys in the bundled order. Layer `dir`s are relative to the pack folder:

```json
{
  "instruments": [{
    "id": "yamaha-grand-piano",
    "name": "Yamaha Grand Piano (Logic)",
    "category": "piano",
    "ext": "mp3",
    "layers": [{ "vel": [0, 64], "dir": "v0-64", "notes": ["A0", "C1", "Db1", "…"] }, "…"],
    "release": 0.12,
    "gainTrim": 0,
    "license": "personal-use",
    "source": "Logic Sampler Instruments/01 Acoustic Pianos/Yamaha Grand Piano.exs",
    "attribution": "Apple Logic/GarageBand sound library — personal use only, not redistributable"
  }]
}
```

The app loads each `<slug>/manifest.json` as a secondary manifest, with ids namespaced `user:<id>` by the engine, and
serves the files through `/user-samples/…` (see CONTRACT_CHANGES "## shell-3"). Re-importing an instrument replaces
its folder atomically. To remove one in the Mac app: Settings › Sounds & Samples › My Samples › **Delete sounds…**
(it goes to the Trash; CONTRACT_CHANGES "DELSOUNDS"). Elsewhere, delete its folder and rescan.

**Half-memory storage** (optional, per instrument; CONTRACT_CHANGES "## HALFMEM"): `"storage": "int16"` makes the
native app keep the instrument's decoded samples as 16-bit, half the memory, within half an LSB of the float32
original. `"float32"` (or no key) means the app's own storage: float32 on the Mac, but int16 on the iPad, whose whole
sample cache is int16. It never forces float32. Any other value is ignored with one warning. The web engine ignores
the key.

**Folder names (ids) and non-Latin names** (EXSID). The id is the instrument's name in lower-case ASCII
(`Yamaha Grand Piano` → `yamaha-grand-piano`, accents dropped: `Bösendorfer` → `bosendorfer`). A name that loses
letters or digits that way (Japanese, Chinese, Korean, Cyrillic, Greek, Arabic, `ß`, `ø`, `ł`, or only emoji) gets
`-` and 8 hex characters of a hash of the name: `ピアノ` → `instrument-64c02412`, `Piano 钢琴` → `piano-…`. The
display name (`"name"` in the manifest, the importer list, My Samples, the slot pickers) keeps the original script.
An import never replaces a folder that holds something else (another instrument's pack, your own pack, a patch-pack
folder): it takes the next id (`<id>-<hash>`, then `-2`, `-3` …). A re-import of the same instrument (the same `.exs`
name, from GarageBand or Logic) updates its own folder, wherever it is, so songs keep their sounds. That includes a
pack that an older version put at `instrument`: re-importing it keeps that folder. An empty folder (or one holding
only a `.DS_Store`) counts as free. `--id` is used as given (lower-cased the 1.x way, never hashed, so an old command
line writes the same folder), but the CLI stops with exit code 2 if that folder holds another instrument. Details:
CONTRACT_CHANGES "## EXSID".

### How zones become layers

- **Only the key-down, pedal-up sound is kept.** Skipped: groups selected by the sustain pedal being *down*
  (group "select by" = CC64 64–127: Yamaha "… sus", Steinway "p… pedal …", Grand Piano "Sustain pedal #2"), release-
  trigger groups, groups named like release / key-off / noise / hammer, muted groups, reversed zones and zones whose
  sample index is invalid. Groups selected by CC64 0–63 (pedal up) and key-range groups such as Steinway's
  "No Dampers" (the top octaves) are kept.
- **Velocity** is what Logic uses: the zone's own range if its velocity-range flag is on, otherwise 0–127, then
  narrowed to its group's range. (Yamaha and Steinway zones have the flag off and their velocity comes from the
  groups; Grand Piano and the Keyboard Collection use zone ranges.)
- **Velocity layers:** one manifest layer per velocity band. The tool takes the union of all split points, gives each
  root in each band one zone, and merges neighbouring bands that play the same audio (same file, same start within
  0.1 s), also when one of them maps a root or two to a neighbour's file. Yamaha's "f" (100–117) and "ff" (118–127)
  both use the `_H` files, so they become one layer 100–127. The first layer is extended to 0 and the last to 127.
- **Notes:** each zone contributes its root key, as a flat name (`Db4`, C4 = MIDI 60). Apple's file names use
  C3 = 60, so `084_C5KM56_H.wav` (MIDI 84) becomes `C6.mp3`. The zone's key range is ignored because the app repitches
  the nearest sample. Coarse tune is folded into the root. Fine tune is not carried over (warning above 10 cents).
- **Duplicates** (round-robins, split-stereo L/R zones, layered groups on the same root and band): the zone whose key
  range contains its root wins, then the first in file order. So a borrowed neighbour (Yamaha's soft layer plays
  `042_ped_s.wav` on key 41) never replaces a note's own sample.
- **Sample start/end:** a zone that plays part of a file is cut to that frame range, and two-segment zones in
  consolidated CAFs are joined (see "Format notes").
- **Levels:** Logic's group volume + zone volume (dB) is baked into each file, relative to the loudest zone kept, so
  nothing is boosted and soft layers stay softer than loud ones (Yamaha: soft −2 dB, medium −1 dB, loud 0 dB).
  `--no-levels` turns this off. The instrument's overall level is still `gainTrim` (0; `tools/calibrate.mjs` sets it).
- **DC offset:** the ffmpeg encode chain runs every file through a 10 Hz high-pass, the same fix `tools/samples/process-musyngkite.mjs` uses (S2), so files pass the importer's own `--validate` DC check (`|dc|/peak ≤ 5e-4`).
- **Headroom:** mp3 and m4a output is lowered by a further 1 dB (`LOSSY_HEADROOM_DB`), uniformly, so layers keep
  their relative levels. Lossy encoders overshoot the source peak: Yamaha's `107_B6KM56_H.wav` peaks at 0.00 dBFS
  and came out of libmp3lame 160k at +0.22 dBFS (clipped). WAV output gets no headroom. With afconvert this means
  every file takes the decode → level in JS → encode path (two afconvert calls instead of one).
- **Length:** by default each file stops at the app's cap + 1 s (17 s up to C4, 11 s above) with a 0.25 s fade, since
  the sampler never plays past its cap.
- **Release τ** comes from the name: 0.6 s for strings, choir, voice and pads; 0.4 s for organ, brass, winds and
  synths; 0.12 s for pianos, EPs, mallets, bells, guitars and plucks. `gainTrim` is 0.
- **Category / group** also come from the name. Strings, Choir and Pads get an explicit `group`.

## Status: verified on real files

The parser was checked byte by byte against six real Apple instruments, kept outside the repo in `~/Music/Worship Rig/exs-fixtures/`:
Yamaha Grand Piano, Grand Piano, Steinway Grand Piano 2, Steinway Piano 2 (Logic "01 Acoustic Pianos"), and Flea
Market Wurli and Lullaby Vibes (Logic "Keyboard Collection"). All six are little-endian (`TBOS`). The consolidated
layout was checked against the audio in `Steinway Piano_consolidated.caf` on Ryan's Mac.
`test/unit/exs/real-files.test.mjs` pins every finding below; `test/unit/exs/convert.test.mjs` checks the sample-exact
cuts on a synthetic CAF whose every frame carries its own index.

### Format notes (with evidence)

Offsets are from the start of each chunk (84-byte header included). All fields are in `tools/exs/layout.mjs`.

- **Header chunk:** u32 counts at 88 / 92 / 96 / 100 = zones / groups / samples / params. They match the chunks that
  follow in all six files (Yamaha: 688 / 8 / 477 / 1).
- **Zone:** root at 85, key range at 90/91 and velocity at 93/94 are right. Every one of Yamaha's 688 zones has a
  root equal to its file's `NNN_` prefix (`084_C5KM56_H.wav` → 84). Sample start/end at 96/100 are frame offsets into
  the file, and sample index at 176 and group index at 172 are right. Options bit 3 (0x08) is the velocity-range flag:
  0x08 on Grand Piano and Keyboard Collection zones, 0x00 on Yamaha and Steinway zones. With the flag off, the groups'
  ranges tile 0–127 exactly (Yamaha 0–64 / 65–99 / 100–117 / 118–127, Steinway 0–39 / 40–59 / 60–89 / 90–127). The
  zones' own stale ranges (0–51 / 52–88 / 89–107 / 108–127) would leave gaps, so they are clearly unused.
- **Group:** min/max velocity at 89/90. "Select group by" at 168–171: type (3 = MIDI controller), controller number,
  low, high. Pedal-up groups are `03 40 00 3F` (CC64 0–63) and pedal-down groups `03 40 40 7F` (CC64 64–127), in all
  three pianos that have them. The group key range is at 172/173 (Steinway "Single Wound" 0–28, "Double Wound" 29–40,
  "Triple Unwound" 41–91, "No Dampers" 92–127, matching their zones exactly). The release-trigger byte (157) and the
  mute bit are 0 everywhere, so they remain unverified.
- **Sample chunk:** length 88, rate 92, bit depth 96 and channels 100 are right (Steinway CAF: 45,988,864 frames,
  which is ffprobe's `duration_ts`). The 4CC at 112 is stored as a u32 in file byte order, so it reads `EVAW` / `ffac`
  in little-endian files: it means `WAVE` / `caff`, and the parser now reverses it. 84 is the byte offset of the audio
  in the file: 512 for the Yamaha WAVs, 4096 for the Steinway CAF (its `data` chunk + 4-byte edit count, confirmed
  by reading the file). 116 is the file size: 1,576,252 = `061_C#3KM56_H.wav` on disk, and 183,959,552 = the Steinway
  CAF. Keyboard Collection files store 0 and the bare audio byte count there. The folder path is at 164 and the file
  name at 420.
- **Consolidated CAFs:** the sample chunk names one file (`Steinway Piano_consolidated.caf`, PCM s16be 44.1 kHz
  stereo, 184 MB). Each zone's 96/100 are offsets inside that file. Newer zones add a **second segment** at 200/204.
  Evidence from `Zone #1`: start 0, end 179064, segment 2 = 180224…802559. The frames from 179064 to 180223 are exact
  zeros. The audio runs 343, 350, 357, 366, 377 up to the end, then continues 389, 402, 414… at 180224, a seamless
  continuation. The loop points (796034…801399) are in the joined timeline: 802559 = loop end + (180224 − 179064).
  Segment 1 is always exactly 4 s (3 s, 2 s … 0.8 s for the higher notes) and segment 2 holds the rest of the decay.
  In the Steinway instruments only the softest layer's zones own their tail. The louder layers' zones ("Zone #14
  copy …") have their own peak-normalised attack segment, and their segment 2 points back at the softest layer's
  tail. For C4, all four attacks end at −42 dBFS and the shared tail starts at −42.2 dBFS, so the splice is
  seamless. Keyboard Collection zones use only the first segment (e.g. Lullaby Vibes: five zones at 8192…364075,
  380928…823351, …). The importer extracts segment 1 + segment 2 in order.
- **Levels:** zone volume (88) and group volume (84) vary. Steinway Piano 2 zones are −5 / −6 dB and its groups
  −6 … −10 dB, and Yamaha groups are +2 / 0 / −1 / −2 dB. Hence the baked levels.
- Other chunk types, all ignored: `0x0B` (Grand Piano has one per sample; Steinway Piano 2 has one), `0x08` ×16 and
  `0x0A` ×1 in Keyboard Collection files.

### Extraction (ffmpeg vs afconvert)

- **ffmpeg** (preferred) cuts with `atrim=start_sample=S:end_sample=E,asetpts=PTS-STARTPTS`. Those sample counts are
  frames of the decoded input at its own rate, applied before resampling to 48 kHz. Two-segment zones use
  `asplit` + two `atrim`s + `concat`. Levels use `volume=…dB` and truncation uses `afade`. Reading to a late offset
  in the 184 MB CAF takes about 0.4 s. Output goes through `<file>.part` and is then renamed. The cut math is
  unit-tested frame-exact on a synthetic CAF.
- **afconvert** (no ffmpeg) is only ever used for whole-file conversions, because it cannot cut by sample and cannot
  write mp3. For zones that play part of a file, the whole source is converted to 16-bit WAV once and held in memory,
  each zone's segments are cut and levelled in JS, and the result is encoded to m4a (AAC 192 kb/s) or kept as WAV.
  It works for consolidated CAFs too, but needs roughly the CAF's size in memory and temp space. If the encoder fails
  on the first file of a run, the run falls back along mp3 → m4a → wav (ffmpeg) or m4a → wav (afconvert).

## Results on Ryan's Mac

First real run, 2026-09-28, in the Mac's Linux workspace (4 cores, ffmpeg 160k mp3, `--jobs 4`), with
`--root "<…>/Logic" --root "<…>/GarageBand/Instrument Library"`. The finished packs are in `user-samples/`.

`--list --pianos` found 30 instruments (163 MB estimated for all). The two grands:

| instrument | zones | samples found | layers | notes | est. |
|---|---|---|---|---|---|
| Yamaha Grand Piano | 688 | 249/249 | 3 | 252 | 35 MB |
| Steinway Grand Piano 2 (consolidated) | 224 | 1/1 | 4 | 120 | 23 MB |
| Steinway Piano 2 (consolidated, same audio) | 280 | 1/1 | 4 | 120 | 23 MB |

Others with real multisamples: Classical Grand (GarageBand, 52 notes × 2 layers, 9.9 MB), Grand Piano (69 × 3,
9.9 MB), Record Collection Grand (69 × 3, 11 MB), Rise Above Piano (70 × 3, 11 MB), Small Amped Acoustic Piano
(60 × 2, 13 MB). Most of the rest are 1–10-zone character patches. Upright Jazz Bass matched `keys` in the filter and
is missing its samples (0/65).

| pack | layers (velocity) | notes per layer | files | size | audio | peak dBFS | wall time |
|---|---|---|---|---|---|---|---|
| `yamaha-grand-piano` "Yamaha Grand Piano (Logic)" | 0–64, 65–99, 100–127 | 80 / 86 / 86 | 252 | 35.8 MB | 1871 s | −12.7 … −0.5 | 9 s |
| `steinway-grand-piano` "Steinway Grand Piano (Logic)" | 0–39, 40–59, 60–89, 90–127 | 30 each (A0–C8, minor thirds) | 120 | 22.9 MB | 1195 s | −12.5 … −1.5 | 7 s |

Both pass `--validate`: the manifest keys match the bundled schema, every file decodes, none is silent or clipped,
and DC is at most 7.8e-5 of peak. The app's server (`createServer({ userSamples })`) lists both under
`/api/user-samples/manifest.json` and serves their mp3s (200, `audio/mpeg`). The unit tests pass (239/239).

Findings from the run:

- **Clipping, fixed.** The first Yamaha pass failed `--validate` on two loud-layer files (`v100-127/Eb7` 0.00 dBFS,
  `B7` +0.22 dBFS). The sources peak at −0.13 and 0.00 dBFS, and the mp3 encoder overshot them. Fix: the 1 dB lossy
  headroom (see "Levels"). `cli.test.mjs` was updated because the afconvert path now makes two calls per source.
- **Yamaha's samples are split across two packages.** 182 of its `KM56` files are in Logic's `EXS Factory
  Samples/01 Acoustic Pianos/Yamaha Grand Piano/`. The other 68 (for example `060_C3KM56_*`, `099_D#6KM56_*`) are
  only in GarageBand's `Instrument Library/Sampler/Sampler Files/Grand Piano/`. The two sets don't overlap, so
  both roots are needed. The index resolves this by itself.
- **"L/R anti-correlated" warnings** (Yamaha 40, Steinway 47, mostly from F5 up) come from Apple's recordings, not
  the converter. Correlations match the source: Yamaha `091_G5KM56_S.wav` is −0.80 at the source and −0.80 in
  `v0-64/G6.mp3`. The Steinway C6 attack cut from the CAF is −0.95 in both. This looks like a spaced mic pair on
  high notes. It only matters if the signal is summed to mono.
- The Linux workspace can't delete files on the mounted Projects folder, and the importer removes its temp and probe
  files. The packs were therefore built in a VM-local folder and copied into `user-samples/` (identical, `diff -rq`).
  On macOS this doesn't apply: `--out user-samples` works directly.

## Audio format

**mp3 at 160 kb/s, 48 kHz** is the default because the bundled library is mp3 and every Chromium/Electron build
decodes it. AAC/m4a (the afconvert default) needs proprietary codecs in Electron. That is expected on macOS but not
verified for this app's build. If an m4a import is silent in the app, re-import with ffmpeg installed (mp3) or with
`--format wav`. MP3 and AAC add some encoder priming at the start, and the app's onset trim (−50 dBFS) removes that
leading silence.

## Caveats and limitations

- **Pedal-down variants are not imported.** The app has no pedal-down sample set (it plays pedal-up samples and holds
  them). Yamaha's `ped_s` / `ped_mf` / `ped_h` files (all 344 zones of the four "sus" groups) and Steinway's
  "p… pedal" groups are skipped. With the pedal down, Logic switches to those recordings, which include sympathetic
  string resonance.
- **No loops.** The app's sampler is one-shot and caps each note at 10 s above C4 and 16 s at or below, with a 1 s
  fade. Logic loops the tails of these pianos, so very long held notes fade out in the app.
- **Borrowed notes are kept as Apple mapped them.** Yamaha's soft layer has 80 roots, not 86, because Apple maps a few
  keys to a neighbour's file. The app repitches the nearest root, as Logic does.
- **Fine tune** (up to ±25 cents on some Yamaha and Grand Piano zones) and **per-zone pan** are not carried over.
- **Velocity crossfades** (if a group sets one; not located in the format yet) are not applied: layers switch hard at
  their boundaries, as the app's sampler does for the bundled pianos.
- **The two Steinway instruments share one CAF and are the same audio.** "Steinway Piano 2" only differs in levels
  (zone volume −5/−6 dB, group −6 … −10 dB) and in a V6 group (121–127) that reuses V5's audio. Import one of them.
- **Keyboard Collection instruments** (Flea Market Wurli, Lullaby Vibes, …) map one zone per octave, or one zone
  for the whole keyboard, in their `.exs`, and carry extra `0x08` / `0x0A` chunks that are ignored. Their sound in
  Logic probably depends on the patch's effects too (not verified), so an import may sound plainer than the Logic
  patch. They are consolidated 24-bit CAFs; they parse and plan, but were not converted in the first real run.
- Instruments that are not sample-based (Alchemy patches, software-synth patches, Drummer kits, Ultrabeat) are not
  EXS instruments and are not found.
- Only little-endian files were available. Big-endian (`SOBT`) parsing uses the same table and is covered by
  synthetic tests only.

## Troubleshooting

| symptom | fix |
|---|---|
| `No instrument folders found` | Open GarageBand once and let it download its Sound Library (GarageBand → Sound Library → Download All Available Sounds), or pass `--root <folder>`. |
| `samples 0/60` or `(missing samples)` in `--list` | The sound pack isn't downloaded, or the samples are elsewhere: `--root "/path/to/folder"` (add the instrument folder too, since `--root` replaces the defaults), or `--reindex`. |
| `could not be parsed` for some files | Send `--dump <file> --hex`. |
| `Neither ffmpeg nor afconvert was found` | `brew install ffmpeg`, or run on a Mac. `--list`, `--dry` and `--dump` work anywhere. |
| Exit code 3 | You used `--batch`; run the same command again until it exits 0. |
| Instrument silent in the app | Check `--validate`. If you imported as m4a, re-import as mp3 (install ffmpeg) or `--format wav`. Check the app's console for 404s; file names must be `<Note>.<ext>` with flats (`Db4`, not `C#4`). |
| Wrong pitch | `--dump` the file and check the root notes. |
| Too big | `--max-mb 60`, or `--max-notes-per-layer 30` (every minor third across 88 keys). |

## Importer core (N6a)

The importer's orchestration lives in `tools/exs/core.mjs`: the library walk, the sample index and its cache, sample
resolution with the S7 path checks, the plan and the 120 MB thinning, the conversion jobs, install and manifest,
`checkOutDir`, the in-app limits, cancel and progress. It imports nothing from Node (only `posix-path.mjs`,
`sha1.mjs`, `parser.mjs` and `mapping.mjs`), so the 2.0 Mac app's importer page can run it in a WKWebView (NATIVE-GAPS N6 steps
2-4). Every filesystem and process step goes through an **adapter** that the caller injects:

- **Node** (`tools/exs/node-adapter.mjs`): node:fs plus convert.mjs's ffmpeg / afconvert runner. `importer.mjs`,
  `sample-index.mjs` and the CLI keep their 1.x API on it (the scan side synchronous); the Electron worker runs the
  core through its async driver over the same adapter.
- **The Mac app** (N6b): Swift primitives behind the page, with the same contract.

`createImporterCore(adapter)` returns `{ scanLibrary, importInstruments, importOne, checkOutDir, insideDir, discover,
entryFor, resolvePlan, loadOrBuildIndex, buildIndex, walkFiles, resolveSample, underRoots, appEncoder, libraryRoots,
locations, defaultJobs }`. With `adapter.sync === true` (Node only) the scan-side calls return plain values; with any
other adapter every call returns a Promise. `importOne` / `importInstruments` are always async. The arguments, results
and progress events are those of 1.x's `importer.mjs` (`scanLibrary`, `importInstruments`, above and in
`importer-host.js`).

### The adapter

Every method may return its value or a Promise of it. Paths are absolute, normalized POSIX strings (no `.`, `..`,
`//` or trailing `/`), exactly as the core builds them.

| member | does | scope |
|---|---|---|
| `env` | plain data: `{ home, cwd, pid, cpus, repoRoot }`. `home`: the default Apple roots under `~`, the index cache (`~/Library/Caches/worship-rig-exs-index.json`), the default output (`~/Music/Worship Rig/Samples`). `cwd`: resolves relative `roots` (`'/'` in a page). `pid`: in the names `.probe-<pid>.<ext>` and `.<id>.old-<pid>`. `cpus`: `defaultJobs` (cpus − 2, 1..4). `repoRoot`: checkOutDir refuses `<repoRoot>/app` (null: no such rule) | — |
| `list(dir)` | `[{ name, type: 'file' \| 'dir' \| 'symlink' \| 'other' }]`, lstat semantics, any order, dot-files included (the core skips them and does not descend into symlinked folders) | read |
| `stat(p)` | `{ size, mtimeMs, isFile, isDir }`, following symlinks | read |
| `read(p)` | the whole file as a `Uint8Array` (an `.exs`, the index cache, a work folder's `settings.json`; never audio) | read |
| `realpath(p)` | the canonical path (symlinks resolved) | read, or an ancestor of the output home or of `repoRoot` (the checkOutDir / insideDir walk-up) |
| `mkdir(p)` | recursive; an existing folder is fine | write, or the cache file's folder |
| `write(p, data)` | create or replace; `data` is a string (UTF-8) or a `Uint8Array` | write, or the cache file |
| `rename(from, to)` | atomic rename; `to` does not exist | write (both) |
| `remove(p)` | recursive and forced (missing is fine); a symlink itself, never its target | write |
| `link(from, to)` | hard link, or a copy where it can't; `to` does not exist | write (both) |
| `freeBytes(dir)` | free bytes on the volume of `dir` or its nearest existing parent; `null` when unknown | the output home or an ancestor |
| `encoders()` | `{ ffmpeg, afconvert, native?, ffmpegPath }` booleans: what can convert. `native` is the app's own converter (m4a / 16-bit WAV at 48 kHz, jobs in parallel); Node never reports it | — |
| `convert(job, ctx)` | the convert job runner (below) | `job.src` read; `job.dst`, `ctx.tmpDir` write |
| `tick()` | optional: a macrotask turn between jobs while a cancel is possible (Node: `setImmediate`; default `setTimeout 0`) | — |
| `sync` | optional: `true` only for an adapter that never returns a Promise | — |

**Scope.** *read* = inside one of the library roots in use (instrument and sample roots), inside the output home (the
My Samples folder the import writes to), or the index cache file. *write* = inside the output home (including the home
itself), plus the index cache file. The checks are lexical on the normalized path; symlinks are followed by the
filesystem as in 1.x (a link inside the library that points elsewhere is read; the S7 checks still compare
realpaths for the `.exs` an import names and for absolute sample paths stored in an `.exs`). `scopedAdapter(adapter,
{ readRoots, outHome, cache, repoRoot })` in core.mjs wraps any adapter with exactly these rules and records what it
refused; the tests run the core through it, and the only refusals are the lookups the S7 rules exist to refuse (an
`.exs` or a stored sample path outside the roots, an output folder outside the home).

**Errors.** A failed call throws (or rejects with) an `Error` whose `code` is Node's: `ENOENT`, `ENOTDIR`, `EISDIR`,
`EEXIST`, `ENOTEMPTY`, `EACCES`, `ENOSPC`…, and `ESCOPE` for a request outside the scope. The core treats a failed
`list` / `stat` / `read` / `realpath` as "not there" (1.x did the same with node:fs), logs a failed index-cache write
and goes on, and fails the instrument being installed on any other write error (`reason: 'error'`, `message` = the
error's message). It never inspects `code`, so a precise code is for logs and tests.

**Convert jobs.** `convert(job, ctx)` gets plain data:
`job = { encoder, src, dst, format, bitrate, rate, segments, gainDb, fadeOutSec, totalSec, highpassHz }` and
`ctx = { tmpDir, signal, cache }`. `src` is the resolved source file, `dst` a file in the work folder
(`<out>/.<id>.importing/_src/<hash>.<ext>`, or `.probe-<pid>.<ext>` for the run's probe), `segments` the source-frame
ranges `[start, end)` (`end: null` = to the end) from `planSegments`, `rate` the output rate (0 = the source's). The
runner writes `dst` atomically (via a `.part` file and a rename), may use `tmpDir` for scratch files named
`whole-*` / `cut-*` (the core deletes those), and resolves `{ ok: true }` or `{ ok: false, msg, cancelled? }`; it does
not throw for a failed conversion. `signal` (an AbortSignal) aborts a running conversion at once. `cache` is an opaque
per-instrument object a runner may use (Node's afconvert path keeps the decoded source there). The maths a native
runner must reproduce is in "Converter test vectors".

### Converter test vectors

`tools/exs/convert-vectors.json` (about 100 KB) specifies what one job does to the source samples **before
resampling and encoding**, as the 1.x ffmpeg chain does it: cut each segment, a 10 Hz high-pass per segment, join,
gain, fade-out. The executable spec is `tools/exs/convert-ref.mjs`; `test/unit/exs/convert-vectors.test.mjs`
checks the file against it, against the importer's own planning (`planSegments`), against ffmpeg (bit-exact cuts;
the high-pass within 1 LSB at ffmpeg's `precision=f64`) and against the afconvert path's slicer.
`node test/unit/exs/convert-vectors.gen.mjs` rewrites it.

```
{ format, version: 1, spec,
  highpass: { hz: 10, q: 0.707, form },
  tolerances: { native: 1e-5, ffmpegLsb: { plain, highpass, highpassF64 }, afconvertLsb, note },
  vectors: [{
    id, note, rate,                               // source sample rate (Hz)
    signal: { kind: 'index' | 'noise', frames, channels, seed?, amp?, dc? },
    plan?: { zone, sampleLength, maxSeconds },    // the zone this job came from (planSegments)
    job: { segments: [{ start, end|null }], gainDb, fadeOutSec, totalSec, highpassHz },
    expect: {
      frames,                                     // output length, exact
      cuts: [[outFrame, srcFrame, length], ...],  // output frame outFrame + i is source frame srcFrame + i
      gain,                                       // the factor applied (1 = none: |gainDb| < 0.05)
      fade: { start, frames } | null,             // output frames: gain (start + frames - t) / frames, clamped 0..1
      highpass: { b0, b1, b2, a1, a2 } | null,    // normalized, y = b0 x + b1 x1 + b2 x2 - a1 y1 - a2 y2
      checks: [[frame, [ch0, ch1]], ...],         // expected float samples (±1 full scale) at these output frames
      rms: [ch0, ch1],                            // over the whole output
      afconvert,                                  // true: cut + gain only (the afconvert path does these too)
    } }] }
```

Signals are integer-only so any language makes the same int16 frames (float = int16 / 32768): `index` is
ch0 = `i & 0x7fff`, ch1 = `i >> 15`; `noise` is xorshift32 from `seed` (`x ^= x << 13; x ^= x >>> 17; x ^= x << 5`
on a uint32, one step per sample, frame-major), sample = `trunc(((x >>> 16) - 32768) × amp / 32768) + dc[c]`, clamped.
The chain: (1) clamp each segment to the file; (2) when `highpassHz` > 0, an RBJ 2-pole high-pass at Q 0.707
(ffmpeg's `highpass` default), direct form I, **state reset to zero at the start of each segment**; (3) join;
(4) × `gain`; (5) the fade, where ffmpeg derives `start = round(us(round6(totalSec - fadeOutSec)) × rate / 1e6)` and
`frames = round(us(fadeOutSec) × rate / 1e6)`. A replay passes when `frames` and the cut map match exactly and every
check and rms is within `tolerances.native` (1e-5 ≈ ⅓ of a 16-bit step). Run the biquad in double precision: a
float32 one drifts ~5e-4 at 10 Hz (ffmpeg's own default precision drifts up to ~30 LSB, hence its wider
`ffmpegLsb.highpass`). Resampling to 48 kHz and the encoder come after this and are not covered (the CI self-test
checks cuts "within the codec's priming").

## Importer in the native app (N6b)

The 2.0 Mac app runs the same core (`tools/exs/core.mjs`) in a page of its own, over Swift primitives. Lane N6b,
NATIVE-GAPS row 1e and "### N6"; CONTRACT_CHANGES "N6b: importer in the native app".

```
Settings (settings-import.js, unchanged) ─ window.rig.garageBand* (app/js/native-shell/80-importer.js)
   └─rigShell─▶ RigImporter.swift ──callAsyncJavaScript──▶ importer page: rig://app/exs-host.html, a HIDDEN WKWebView
                ◀── progress (≤ 10/s) ──                   (app/js/native-exs: gb-importer.js = importer-host.js +
                                                            import-worker.mjs; swift-adapter.js; the core and its
                                                            modules from rig://app/exs/*.mjs)
                                          importer page ──rigExs──▶ RigImporterPage: list stat read realpath mkdir
                                                                    write rename remove link freeBytes encoders
                                                                    convert convertCancel (+ config ready progress log)
                                          convert ──▶ RigAudioConvert.swift (AVAudioFile decode, maths, AAC / WAV)
```

- **The page** is made on the first `garageBand*` call in a hidden `WKWebView` with its own WebContent process (as
  1.x's utilityProcess) and a non-persistent data store, and dropped after 10 minutes with nothing running. Only that
  view has the `rigExs` handler, and only for its main frame on `rig://app/exs-host.html`; the main window never gets
  a path or a file primitive (it holds the scan's opaque keys, as 1.x's renderer did). If its process dies mid-run,
  the run ends `failed` / `worker-exit` (80-importer.js `garageBandGone`), as a dead 1.x worker's.
- **Modules**: `rig://app/exs/<name>.mjs` serves exactly `core`, `posix-path`, `parser`, `layout`, `mapping`,
  `buffer-shim` and `sha1` (`RigSchemeHandler.exsModules`), copied into the app as `Resources/exs` by
  `native/apple/scripts/stage-exs.sh` (build-core.sh; package-release.sh checks it). Nothing else from `tools/` ships.
- **Configuration from Swift only**: the library roots (`RIG_GB_LIBRARY`, ':'-separated, or the Apple locations of
  "Where it looks"), the My Samples home (the output; `RigPaths.userSamplesHome`), the allowed output folders (the My
  Samples roots), the index cache (`~/Library/Caches/worship-rig-exs-index.json`, the CLI's file) and `repoRoot` =
  the app's `Resources` (so checkOutDir refuses `Resources/app`). The page asks for them (`config`) and never names
  another.
- **Scope** (`RigImporterScope`; vectors `tools/exs/scope-vectors.json`, replayed by the JS mirror
  `test/unit/native-exs/scope-mirror.mjs` and by the self-test step `importer-scope`):
  - every path must be absolute and normalized: no `.`, `..`, `//`, trailing `/` or NUL (ESCOPE), at most 1023 UTF-8
    bytes (ENAMETOOLONG). Comparisons are on bytes: a path in another Unicode form or case is refused, never let in;
  - `list` / `stat`: under a root, the home or the cache file. `read` returns bytes only for `*.exs` under a root
    (symlinks followed, as 1.x), the cache file, `<home>/.<id>.importing/settings.json` and `<home>/<id>/manifest.json`
    (EXSID's folder check), at most 32 MB. The two home reads return JSON only, at most 4 MB (n6b-skeptic S1: else
    a page could convert library audio into the home, link it to a `manifest.json` and read it back). Audio is never
    read into a page;
  - `realpath`: what `stat` may see, ancestors of the home, the app's `Resources` and its ancestors;
  - `mkdir`: the home (created with its parents) or inside it, or the cache's folder. `write`: strictly inside the
    home, or the cache file. `remove`, `rename`, `link`: strictly inside the home (never the home itself);
  - writes, renames, links, removes and the two home reads also need the **parent's realpath inside the home's
    realpath**, open the last component with `O_NOFOLLOW`, and `remove` deletes a link itself and empties folders by
    file descriptor (`openat` + `O_NOFOLLOW`, `unlinkat`), so a link planted in My Samples cannot redirect anything;
    `write` truncates only a file with one link (n6b-skeptic S4: never through a hard link to another file);
  - `convert`: `src` an audio file (AUDIO_EXT) under a root, `dst` strictly inside the home and named `.<format>`,
    `tmpDir` in it; the converter checks `dst`'s folder again right before its final rename (S3);
  - every primitive runs on one serial queue; errors carry Node's codes (ENOENT, EEXIST, … and ESCOPE).
- **The converter** (`RigAudioConvert.swift`, the core's `native` encoder): decodes only the segments' frames with
  AVAudioFile at the source rate, applies the "Converter test vectors" maths in double precision (each segment's
  10 Hz high-pass from a zero state, join, gain, fade), resamples to 48 kHz with AVAudioConverter (mastering
  quality) when needed, writes AAC (ExtAudioFile, `.m4a`, 192 kb/s; the priming is in the file) or 16-bit WAV to
  `<dst>.part` and renames it. At most cpus − 2 (1…4) jobs at `.utility` QoS; Stop cancels running jobs between 64k
  frame chunks.
- **Settings needs no change**: the members, answers and snapshots are 1.x's (`importer-host.js` ported line for
  line; `test/unit/native-exs/gb-importer.test.mjs` compares the two). One change in settings-import.js: the dialog's
  "ffmpeg isn't installed … install ffmpeg" note is not shown when the scan's encoder is `native` (n6b-skeptic U1:
  ffmpeg changes nothing in the native app); Electron never reports `native`, so 1.x is unchanged.
- **After an import** Settings rescans (`controller.rescanUserSamples` → `rig.rescanUserSamples`, N2 → the engine's
  `reloadManifests`); when Settings is not listening, 80-importer.js asks the controller itself (menu id
  `rescanUserSamples`), once per run.
- **Tests**: Linux runs the page in Chromium over a fake Swift bridge (`test/unit/native-exs`: the scope rules over
  node:fs with planted links, a scan identical to the port in Node, an import, Stop reaching the running conversions)
  and Settings' whole flow over the polyfill and the real page (`test/phase2/native-shell`, lane N6b). The Swift is
  built and run only by CI's mac-check: self-test steps `importer-scope`, `importer-vectors`, `importer-escape`,
  `importer` and `importer-cuts` (MAC_CHECK "Self-test"); Ryan's checks with real content are MAC_CHECK step 4
  item 28.
- **Differences from 1.x**: AAC m4a instead of mp3 (the bundled library is mp3; WebKit decodes both). The high-pass
  is the exact maths (1.x's ffmpeg default precision is within ~30 LSB of it, about −60 dB). The index cache is the
  CLI's file (1.x's app kept its own in its userData folder). A stale scan list after the page was dropped (10 idle
  minutes) answers "That didn't work. Press Scan again…" where 1.x would still import it.

## Files

- `tools/import-garageband.mjs`: the CLI (flags, `--list` / `--dump` output, the run loop)
- `tools/exs/core.mjs`: discover → resolve → thin → convert → install over an injected adapter (no Node imports;
  N6a); `tools/exs/posix-path.mjs` its path helper; `tools/exs/sha1.mjs` its pure SHA-1 (work files, EXSID name hashes);
  `tools/exs/buffer-shim.mjs` the Buffer slice parser.mjs needs
  in a page
- `tools/exs/importer.mjs`, `tools/exs/node-adapter.mjs`: the core bound to Node, shared by the CLI and the 1.x Mac app
  (`scanLibrary` / `importInstruments` add progress, cancel, path checks and limits for the app)
- `tools/exs/convert-ref.mjs`, `tools/exs/convert-vectors.json`: the converter maths and its replayable vectors
- `tools/exs/import-worker.mjs`, `importer-host.js`: the app's worker process and its Electron-main side
- `tools/exs/layout.mjs`: binary layout (offsets, flags, what was verified and how)
- `tools/exs/parser.mjs`: defensive `.exs` parser
- `tools/exs/writer.mjs`: synthetic `.exs` writer (`node tools/exs/writer.mjs desc.json out.exs`)
- `tools/exs/mapping.mjs`: zones → manifest layers, segments, levels, name → category/release, note thinning
- `tools/exs/sample-index.mjs`: sample-file index and resolution (the core's, synchronous over Node)
- `tools/exs/convert.mjs`, `tools/exs/wav.mjs`: ffmpeg / afconvert conversion and WAV slicing
- `tools/exs/validate-pack.mjs`: `--validate` (reuses `tools/samples/audio-stats.mjs`)
- `tools/exs/fixtures/*.json`: synthetic instrument descriptions. The real Apple
  instrument definitions live in `~/Music/Worship Rig/exs-fixtures/` (`RIG_EXS_FIXTURES`), not in the repo
- `test/unit/exs/*.test.mjs`: node:test suites (`npm run test:unit`)
- The 2.0 Mac app (N6b): `app/exs-host.html`, `app/js/native-exs/{exs-host,gb-importer,swift-adapter}.js`,
  `app/js/native-shell/80-importer.js`, `native/apple/Sources/Shared/{RigImporter,RigAudioConvert,
  RigSelfTestImporter}.swift`, `native/apple/scripts/stage-exs.sh`, `tools/exs/scope-vectors.json`;
  tests `test/unit/native-exs/*`, `test/unit/native-shell/importer.test.mjs`
