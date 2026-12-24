# Licences

This file covers everything in Worship Rig that is not the project's own code: the bundled samples, fonts and
vendored third-party code. The licence of the project's own code is separate:

- **Worship Rig 2.0 and later** (`v2-native`): PolyForm Noncommercial License 1.0.0, in `LICENSE` (SPDX
  `PolyForm-Noncommercial-1.0.0`; DECISIONS D38). Required Notice: Copyright Ryan Ye (https://github.com/ryanmye).
- **Worship Rig 1.x** (releases up to and including v1.1.2): GPL-3.0-only, unchanged (`LICENSE-1.x.md`).

The PolyForm licence applies to the project's own code only. It does not relicense anything listed below: the
samples, fonts and third-party code keep their own licences, which allow redistribution inside a noncommercial app,
and their attribution and share-alike terms still apply in full.

## Sample licenses

Worship Rig bundles three third-party sample libraries under `app/samples/`. All three are
redistributable under the licenses below; each section names the license, gives its URL (the
Creative Commons license texts are incorporated by that reference, as the licenses allow), the
required attribution, and what was changed. Per-instrument `license`, `source` and `attribution`
fields in `app/samples/manifest.json` repeat this.

| Library | License | Instruments (manifest ids) |
|---|---|---|
| Salamander Grand Piano V3 | CC BY 3.0 | `salamander-piano` |
| VS Chamber Orchestra 2: Community Edition | CC0 1.0 | `upright-piano` |
| Musyng Kite soundfont (via gleitz/midi-js-soundfonts) | CC BY-SA 3.0 | the other 21 (listed below) |

---

## Salamander Grand Piano (CC-BY 3.0)

- **Title:** Salamander Grand Piano V3
- **Author:** Alexander Holm
- **License:** Creative Commons Attribution 3.0 Unported (CC-BY 3.0)
- **License URL:** https://creativecommons.org/licenses/by/3.0/
- **Source URL:** https://github.com/sfzinstruments/SalamanderGrandPiano

Used in: `app/samples/salamander-piano/` (manifest id `salamander-piano`, "Grand Piano (Salamander)").

**Attribution:**

> Salamander Grand Piano V3 by Alexander Holm, licensed under a Creative Commons Attribution
> 3.0 Unported License (https://creativecommons.org/licenses/by/3.0/).
> Source: https://github.com/sfzinstruments/SalamanderGrandPiano

**Modifications from the original:** the original samples are 24-bit FLAC files (30 notes,
16 velocity layers). This project uses 3 of those velocity layers (v4, v9, v14), transcoded
to MP3 (libmp3lame, 160 kbps, 48 kHz), with trailing silence below −60 dBFS trimmed (only after
the first 8 seconds — onsets are never touched), a 0.5 s fade-out applied at the trimmed tail,
and total length capped at 20 seconds per file. Sharp-based source filenames (e.g. `D#1v9.flac`)
were renamed to flat equivalents (e.g. `Eb1.mp3`) for consistency with the app's other sample set.
No pitch, tuning, or timbral changes were made.

---

## Strings, brass, woodwinds and double bass (CC0 1.0) — optional packs, not in the app

| Library | Used for | Licence, as read | Source |
| --- | --- | --- | --- |
| VS Chamber Orchestra 2: Community Edition (Sam Gossner, Simon Dalzell; cutting: Elan Hickler / Soundemote) | Warm Strings, Solo Violin, French Horns, Warm Brass, Solo Horn, Solo Flute, Solo Oboe, Solo Clarinet, Bowed Bass | `LICENSE` line 1: "CC0 1.0 Universal" | https://github.com/sgossner/VSCO-2-CE |
| Karoryfer x bigcat cello (played by Kamila Borowiak) | Solo Cello | `LICENSE` line 3: "CC0 1.0 Universal"; `readme.txt` lines 3 and 11 | https://github.com/sfzinstruments/karoryfer-bigcat.cello |
| D. Smolken Rubner double bass | Upright Bass | `LICENSE` line 3: "CC0 1.0 Universal" | https://github.com/sfzinstruments/dsmolken.double-bass |

CC0 asks for no credit; the packs give it anyway ("About these sounds.txt", their manifests). **Modifications:** tuned, levelled, looped, sections
layered from several recordings, vibrato added to the cello and the soft flute, tops gently lowered, 16-bit FLAC (`tools/samples/orchestra-packs/`). The audio is not in this repository and
not in the app.

---

## bitKlavier Grand (CC-BY 4.0) — optional pack, not in the app

- **Title:** The bitKlavier Grand, microphones "Stage Lid ORTF" (a Steinway D, Taplin Auditorium, Princeton University, 2021)
- **Authors:** recorded by Andrés Villalta, played by Matt Wang, edited and denoised by Jeff Gordon, Katie Chou, Christien Ayers, Matt Wang
  and Dan Trueman; producer Dan Trueman
- **License:** Creative Commons Attribution 4.0 International — https://creativecommons.org/licenses/by/4.0/ (stated on the source's page and
  on the archive's)
- **Source URL:** https://bitklavier.com/the-bitklavier-grand/ and https://archive.org/details/bitKlavierGrand_StageLidORTF_48k24b

Used in: the optional packs "Concert Grand" and "Concert Grand (small)" (`tools/samples/piano-pack/`). The audio is not in this repository
and not in the app; the pack carries this attribution in its manifest and in "About these sounds.txt".

**Modifications from the original:** 10 (small: 8) of the 16 velocity layers; silence before the hammer trimmed; every file brought to its
layer's level; keys more than 3 cents off their neighbours repitched; ends cut and faded (up to 15 s; small: 8 s); every third of the
key-release sounds; 24-bit WAV to 16-bit FLAC with dither. Neither the authors nor Princeton University endorse Worship Rig.

---

## VS Chamber Orchestra 2: Community Edition — Upright Piano (CC0 1.0)

- **Title:** VS Chamber Orchestra 2: Community Edition (VSCO 2 CE), instrument "Upright Piano"
- **Authors:** Versilian Studios LLC / Sam Gossner; Simon Dalzell (Ivy Audio). Sample cutting: Elan Hickler / Soundemote.
- **License:** CC0 1.0 Universal (public domain dedication) — https://creativecommons.org/publicdomain/zero/1.0/
- **License file fetched from:** https://raw.githubusercontent.com/sgossner/VSCO-2-CE/master/LICENSE (begins "CC0 1.0 Universal"; the download script refuses to run if that changes)
- **Source URL:** https://github.com/sgossner/VSCO-2-CE (region map `SFZ` branch `UprightPiano.sfz`; audio `master` branch `Keys/Upright Piano/Player_dyn{1,2,3}_rr1_*.wav`)
- **Homepage:** http://vis.versilstudios.net/vsco-community.html

Used in: `app/samples/upright-piano/` (manifest id `upright-piano`, "Upright Piano (VSCO)").

CC0 requires no attribution. The library README asks users to credit Versilian Studios / Sam
Gossner and Ivy Audio / Simon Dalzell, link the VSCO CE homepage, and not sell the samples
directly (a request, not a license condition); we honour it:

> Upright Piano from VS Chamber Orchestra 2: Community Edition by Versilian Studios (Sam Gossner)
> and Simon Dalzell (Ivy Audio), CC0 1.0. http://vis.versilstudios.net/vsco-community.html

**Modifications from the original:** 3 dynamic layers × 23 notes (every major third A0..C8,
round-robin 1 only) from 24-bit/44.1 kHz WAV; 10 Hz DC high-pass; per-file gain so every note sits
on a smooth key-level curve per layer (the originals jump up to ±6 dB note to note, and the SFZ's
flat per-layer volumes made the soft layer louder than the loud one in the bass) with the layers
4.5 dB apart; trailing audio below −60 dBFS trimmed after the first 8 s, 0.5 s fade-out, 20 s cap;
MP3 (libmp3lame, 160 kbps, 48 kHz); files renamed to flat note names (`Db4.mp3`) in layer folders
`dyn1` (vel 0–60), `dyn2` (61–110), `dyn3` (111–127). No pitch or timbral changes. Per-file source
URLs and gains: `tools/samples/vsco-upright-sources.json`.

---

## Musyng Kite soundfont samples (CC BY-SA 3.0)

- **Soundfont:** Musyng Kite (`Musyng Kite.sfpack`, http://www.synthfont.com/SoundFonts/Musyng.sfpack)
- **Rendered to MP3 by:** gleitz/midi-js-soundfonts — https://github.com/gleitz/midi-js-soundfonts (folder `MusyngKite/`)
- **License:** Creative Commons Attribution-ShareAlike 3.0 (CC BY-SA 3.0) — https://creativecommons.org/licenses/by-sa/3.0/
- **License statement:** the repository README (https://raw.githubusercontent.com/gleitz/midi-js-soundfonts/master/README.md,
  checked 2026-09-28): "Musyng Kite Soundfont … Released under Creative Commons Attribution Share-Alike 3.0 license".

> **Correction (samples-2):** earlier versions of this file listed these samples as MIT. The
> repository's `LICENSE.txt` (MIT, reproduced below) covers the repository itself; the README
> licenses the rendered Musyng Kite samples under CC BY-SA 3.0, which is what applies to the audio.

Used in (manifest id → folder `app/samples/<id>/`):
`bright-piano` "Bright Piano", `honky-tonk` "Honky-Tonk Piano", `harpsichord` "Harpsichord",
`ep-rhodes` "Rhodes (MusyngKite)", `ep-wurli` "Wurlitzer (MusyngKite)", `electric-grand` "Electric Grand",
`clavinet` "Clavinet", `vibes` "Vibraphone", `celesta` "Celesta", `music-box` "Music Box",
`marimba` "Marimba", `xylophone` "Xylophone", `glockenspiel` "Glockenspiel", `tubular-bells` "Tubular Bells",
`steel-drums` "Steel Drums", `nylon-guitar` "Nylon Guitar", `steel-guitar` "Steel-String Guitar",
`clean-guitar` "Clean Electric Guitar", `harp` "Harp", `dulcimer` "Dulcimer", `kalimba` "Kalimba".

**Attribution:**

> Musyng Kite soundfont samples, rendered to MP3 by gleitz/midi-js-soundfonts
> (https://github.com/gleitz/midi-js-soundfonts), licensed under CC BY-SA 3.0
> (https://creativecommons.org/licenses/by-sa/3.0/). Modified by the Worship Rig project as described below.

**ShareAlike:** the modified sample files in the folders above are adaptations and are distributed
under CC BY-SA 3.0 as well. This applies to those audio files only; it does not relicense the
rest of Worship Rig.

**Modifications from the original:** per instrument, all 88 notes A0..C8 (`<folder>-mp3/<Note>.mp3`,
flat names) were downloaded, then: notes whose peak is below −80 dBFS were dropped (ep-rhodes: A0, Bb0,
B0, Ab7, A7, Bb7, B7, C8 — silent placeholder files; neighbouring notes are repitched instead);
10 Hz high-pass (DC offset removal); 0.4 s fade-out at the end of each file (the originals are cut
off at ~3.1 s, often still sounding); one gain per instrument so its loudest note peaks at −1 dBFS
(note-to-note balance kept), except `kalimba`, `marimba`, `harp` and `steel-guitar`, where each note
was additionally set onto a smooth key-level curve to remove soundfont zone steps of 9–13 dB;
re-encoded as MP3 (libmp3lame VBR quality 2, 44.1 kHz). Per-instrument gains and dropped notes:
`tools/samples/musyngkite-processing.json`. No pitch or timbral changes.

**midi-js-soundfonts repository license (MIT), reproduced for completeness:**

```
Copyright (C) 2012 Benjamin Gleitzman (gleitz@mit.edu)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software
and associated documentation files (the "Software"), to deal in the Software without
restriction, including without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

---

## User-imported pad files

Worship Rig lets a user point the app at a local folder of their own audio files ("pad
folder") for use as drone/pad material. These user-supplied files are read locally at
runtime (via a local file URL/handle) and are **never bundled, copied, uploaded, or otherwise
redistributed by the app** — they stay wherever the user put them on their own machine.

---

## Theme fonts (SIL Open Font License 1.1)

The themes (`app/themes/*/theme.css`, see `app/themes/README.md`) load these fonts from `app/fonts/`. Each file is a
Latin-subset woff2, and its OFL text sits next to it. Subsetting and instancing (for example Fraunces SOFT 100 /
WONK 0) are modifications the OFL permits. None of the bundled OFL texts declares a Reserved Font Name. The fonts
are only bundled with the app and are never sold on their own.

| File | Font | Copyright | License text |
|---|---|---|---|
| `Alegreya-wght.woff2` | Alegreya (variable wght) | 2011 The Alegreya Project Authors (github.com/huertatipografica/Alegreya) | `OFL-Alegreya.txt` |
| `Figtree-wght.woff2` | Figtree (variable wght) | 2022 The Figtree Project Authors (github.com/erikdkennedy/figtree) | `OFL-Figtree.txt` |
| `Fraunces-soft.woff2` | Fraunces (instanced) | 2018 The Fraunces Project Authors (github.com/undercasetype/Fraunces) | `OFL-Fraunces.txt` |
| `InstrumentSans-var.woff2` | Instrument Sans (variable) | 2022 The Instrument Sans Project Authors (github.com/Instrument/instrument-sans) | `OFL-InstrumentSans.txt` |
| `NunitoSans-var.woff2` | Nunito Sans (variable) | 2016 The Nunito Sans Project Authors (github.com/Fonthausen/NunitoSans) | `OFL-NunitoSans.txt` |
| `Rubik-var.woff2` | Rubik (variable) | 2015 The Rubik Project Authors (github.com/googlefonts/rubik) | `OFL-Rubik.txt` |
| `YoungSerif-Regular.woff2` | Young Serif | 2023 The Young Serif Project Authors (github.com/noirblancrouge/YoungSerif) | `OFL-YoungSerif.txt` |

License: SIL Open Font License, Version 1.1 (https://openfontlicense.org). Total: 7 woff2 files, 274 KB
(280,248 bytes), plus 7 OFL texts (30 KB). They were deduplicated from the per-theme `fonts/` folders: files with the
same name had the same SHA-256.

---

## Third-party code

The 2.0 engine (`native/core`) vendors the code below, each with its licence text next to it; `native/core/third_party/
README.md` and `native/core/src/num/README.md` record upstream, version and changes. All of it is permissive, so it
can be shipped inside a PolyForm Noncommercial app, provided the notices travel with it. They do: the Mac and iPad
apps carry `LICENSE`, this file and every licence text in the last column of a shipped row (not the rows marked "not
shipped") in their `Licenses` folder, at the paths below (`native/apple/scripts/stage-licenses.sh` reads this table,
so a new row must name its licence file in backticks; the release packaging checks the built apps). The Electron app
ships `LICENSE` and this file in `app.asar`.

| Code | Where | Licence | Licence text |
|---|---|---|---|
| Chromium Web Audio ports (Biquad, DynamicsCompressor, PeriodicWave, Oscillator, SincResampler, Up/DownSampler, DirectConvolver, Reverb normalisation, Delay, WaveShaper, StereoPanner, AudioBufferSource, Gain, ConstantSource, AudioParamTimeline) | `native/core/src/**` (each file names its source) | BSD-3-Clause (the WebKit-era files: BSD-2 / BSD-3 texts naming Apple or Google) | `native/core/third_party/chromium/LICENSE`, `native/core/third_party/chromium/NOTICE.webaudio` (the copyright lines and texts of the WebKit-era files whose code was copied or ported line for line; files only read are not listed, D57) |
| V8 12.4 `ieee754.cc` (fdlibm) and V8 15.7 sinh/cosh | `native/core/third_party/v8_ieee754/`, `native/core/src/num/` | BSD-3-Clause + Sun fdlibm notice | `native/core/third_party/v8_ieee754/LICENSE` |
| LLVM libc math subset | `native/core/src/num/llvm_libc/` | Apache-2.0 WITH LLVM-exception | `native/core/src/num/llvm_libc/LICENSE.TXT` |
| Arm optimized-routines pow (= glibc `__pow_fma`) and logf | `native/core/src/num/js_pow*.{cpp,inc}`, `native/core/src/dsp/compressor.cpp` | MIT (or Apache-2.0 WITH LLVM-exception) | `native/core/src/num/LICENSE.arm-optimized-routines` |
| glibc `__tanh_fma` / `__expm1_fma` (fdlibm), glibc `log10f` (fdlibm) | `native/core/src/num/js_tanh.cpp`, `native/core/src/dsp/compressor.cpp` | Sun fdlibm notice; see the note below | `native/core/src/num/LICENSE.fdlibm` (also in the file) |
| pffft (marton78 fork) | `native/core/third_party/pffft/` | BSD-like (FFTPACK / UCAR) | `native/core/third_party/pffft/LICENSE.txt` |
| dr_mp3, dr_wav (dr_libs) | `native/core/third_party/dr_libs/` | public domain (Unlicense) or MIT-0 | `native/core/third_party/dr_libs/LICENSE` (= the end of each header) |
| Unicode / ICU collation order (data, generated) | `native/core/src/hostkit/collation_table.inc` | Unicode License V3 | `native/core/src/hostkit/LICENSE.unicode` |
| Unicode Character Database properties (data, generated: device-name tables, busv2-review N2-3) | `native/core/src/hostkit/remote_v2_names.inc` (from `native/core/tools/hostkit/gen_name_tables.py`) | Unicode License V3 | `native/core/src/hostkit/LICENSE.unicode` |
| SADIE II binaural database, subject D1 (Neumann KU 100 dummy head), University of York (data, processed: a table of short filters, no audio; what was changed is listed in `tools/surround/make-head-table.py`) | `native/core/src/surround/head_table.inc`, `native/core/tests/surround_reference.inc` (tests only) | Apache-2.0 | `native/core/src/surround/LICENSE.sadie` |
| yyjson | `native/core/third_party/yyjson/` | MIT | `native/core/third_party/yyjson/LICENSE` |
| QR Code generator (Project Nayuki, C++) | `native/core/third_party/qrcodegen/` | MIT | `native/core/third_party/qrcodegen/LICENSE` |
| doctest (tests only, not shipped) | `native/core/third_party/doctest/` | MIT | `native/core/third_party/doctest/LICENSE.txt` |
| acorn (tests only, not shipped: the remote page's ES5 check, an npm dev dependency) | `node_modules/acorn/` | MIT | `node_modules/acorn/LICENSE` |
| Worship Rig plugin SDK `rig-plugin.js`, an exact copy of the plugin SDK's 9ba2f49 `sdk/js/rig-plugin.js` (API 1.1, as SetFlow 1.1 bundles it; Ryan's own code; not shipped in the app: it travels inside the SetFlow plugin's package, api.md §3 "Bundle the SDK") | `plugins/setflow/rig-plugin.js` | MIT | the file's SPDX header; the full text is worship-rig-plugins' `LICENSE` |
| The SDK's fake host (tests only, not shipped: worship-rig-plugins 5f49d30 `test/lib/fake-host.mjs`, three import paths changed and one test option added, `checkCall`) | `test/unit/plugins/lib/setflow/fake-host.mjs` | MIT | the file's SPDX header, as above |
| miniaudio (Linux/Mac dev host only, not shipped; in the Windows app: next section) | `native/devhost/third_party/miniaudio/` | public domain (Unlicense) or MIT-0 | `native/devhost/third_party/miniaudio/LICENSE` |

**Note on `js_tanh.cpp`:** glibc 2.39's `s_expm1.c` is fdlibm code under the Sun notice with a one-line note
"Modified by Naohiko Shimizu/Tokai University, Japan 1997/08/25" (the split `R1`/`R2`/`R3` evaluation of expm1's
polynomial), which an earlier review (WAVE0B_REVIEW) counted as glibc LGPL-2.1-or-later code. Lane small2 (LIC-F2)
rewrote the file from fdlibm 5.3's `s_tanh.c` / `s_expm1.c`: the polynomial's evaluation is written out afresh from
the polynomial itself (Estrin's scheme, a textbook method since 1960) and the fused IEEE operations, with fdlibm's
names and none of glibc's lines, so the file carries only the Sun notice (`native/core/src/num/LICENSE.fdlibm`).
The bits the golden renders need fix the order of the operations: fdlibm's own Horner order changes 14535 of 4.0e8
tanh values, so the new code necessarily performs the same arithmetic as glibc's build. It is bit-identical to the
previous port on all 4.0e8 inputs tested (g++ and clang), and `native/core/tests/num_tanh_test.cpp` pins a digest.
The rewrite was done by a session that had read the previous port, so it is not a clean-room re-implementation.
Not legal advice: whether an evaluation order dictated by the bits it must reproduce was ever LGPL-covered
expression is the maintainer's call (D38, lic-skeptic Q3); the file no longer copies glibc's text either way.

---


## Third-party code only in the Windows app (alpha)

The Windows app carries everything above and these, all in its `Licenses` folder (`native/windows/ci/app.ps1`):

| Code | Where | Licence | Licence text |
|---|---|---|---|
| WebView2 SDK, static loader (Microsoft; NuGet `Microsoft.Web.WebView2` 1.0.4402.50, fetched by checksum when it is built, not in this repository) | linked into `Worship Rig.exe` | BSD-3-Clause | `native/windows/third_party/webview2/LICENSE.txt` |
| miniaudio 0.11.22 | `native/devhost/third_party/miniaudio/` | public domain (Unlicense) or MIT-0 | `native/devhost/third_party/miniaudio/LICENSE` |
| Monocypher 4.0.3, with its optional Ed25519 (plugins' and the catalogue's signatures), unchanged | `native/windows/third_party/monocypher/` | BSD-2-Clause or CC0-1.0 | `native/windows/third_party/monocypher/LICENCE.md` |
| miniz 3.1.2 (unpacking plugins' zips only), unchanged | `native/windows/third_party/miniz/` | MIT | `native/windows/third_party/miniz/LICENSE` |

## Bundled sample size

Total size of `app/samples/` (all instrument audio + manifest): **79.2 MB** (1,999 files, 23 instruments;
budget ≤ 120 MB). Salamander 22.1 MB; VSCO upright 15.4 MB; 21 Musyng Kite instruments 41.7 MB combined
(1.3–2.7 MB each). Per-instrument table: `node tools/samples/validate.mjs --quick`.
