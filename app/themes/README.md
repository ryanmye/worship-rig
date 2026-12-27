# Themes

Ryan's decision (2026-09-28): every warmth direction ships as a selectable theme in Settings › Appearance. The
backend, the DOM and the behaviour are the same for all of them. A theme is **CSS only**: one `theme.css`, its own
images, and fonts from the shared `/fonts/`.

## Registry

`app/js/shared/themes.js` holds the only list. `app/themes/boot.js` keeps a copy of `id → {css, mode, body}`, and
`test/unit/shared/themes.test.mjs` fails when the two drift apart. Entries are keyed by css path, so renaming a
folder means changing one string in each file.

| id | name | mode | file | notes |
|---|---|---|---|---|
| `classic` | Classic | dark | none | today's look (styles.css alone); the rollback |
| `sanctuary` | Sanctuary | dark | `/themes/sanctuary-v2/theme.css` | **default** (`DEFAULT_THEME_ID`) |
| `sanctuary-day` | Sanctuary Day | light | `/themes/sanctuary-v2/theme.css` | `coming: true` (hidden) until the light-dark() sibling lands |
| `daylight-stage` | Daylight Stage | dark | `/themes/daylight-v2/theme.css` | body `data-mode="dusk"` |
| `daylight-day` | Daylight Day | light | `/themes/daylight-v2/theme.css` | body `data-mode="day"` |
| `studio` | Studio | dark | `/themes/studio/theme.css` | |
| `ember` | Ember | dark | `/themes/ember/theme.css` | |
| `nave` | Nave | dark | `/themes/sanctuary/theme.css` | the v1 Sanctuary |

`app/themes/daylight/` (v1) is not registered. It stays on disk until someone deletes it.

Each registry entry also carries `swatch: {bg, panel, text, accent}`, which is what the picker's colour strip shows.
The values are copied by hand from the theme's tokens. **If you change those tokens, update the swatch.**

## How a theme is applied

1. **Boot, before first paint.** `index.html` and `mini.html` include `/themes/boot.js` twice: as the first script in
   `<head>`, and as the last element of `<head>`.
   - The first include reads `localStorage['worship-rig.theme']`, which mirrors `settings.theme`. It validates the
     id against its map (unknown or blocked storage means `sanctuary`). It then sets `html[data-theme]`,
     `html[data-mode]` and `html.style.colorScheme`, starts a `rel=preload` of the sheet, and sets
     `body[data-theme]`/`[data-mode]` as soon as `<body>` exists.
   - The second include appends `<link rel=stylesheet id=theme-css blocking=render>` after the app's CSS. The sheet
     has to come after the app's CSS because theme rules have zero specificity and win on source order.
2. **Runtime.** `applyTheme(id)` in `app/js/main.js` runs from a store subscription on `settings.theme`. It also
   runs once at boot, where the store wins over the mirror. It writes the mirror, then adds the new sheet at the end
   of `<head>` with `media="not all"`. Once the sheet has loaded, it adds copies of the sheet's `@font-face` rules to
   `document.fonts` (every descriptor: metric overrides, `unicode-range`…), enables the new sheet, removes the old one
   and flips the attributes, all in one task. Once the sheet's own faces have loaded, the copies are deleted
   (`views/components/themeFonts.js`), so a runtime switch renders exactly like a fresh boot. The page
   therefore shows the old theme or the new one, never an unstyled frame. Siblings that share a file (Daylight
   Stage and Day) only flip attributes.
3. **Picking.** Settings › Appearance › Theme is a radiogroup of swatch cards that writes `settings.theme`. Quick ›
   This Mac has a compact "Theme: <name> ▸" button that opens Settings › Appearance. Entries marked `coming` are
   hidden in the picker, but they are still valid in the store.

`settings.theme` is optional. When it is absent, the default applies. An unknown id falls back to the default and
never throws. There is no SCHEMA bump. Picking a theme does not mark the library as edited.

## The contract (every theme file)

1. **One convention: `html[data-theme]`.** Going forward, every rule sits inside
   `:where(html[data-theme="<id>"]) { … }`. For a file that serves two ids, use
   `:where(html:is([data-theme="a"], [data-theme="b"]))`. `html[data-mode]` is `light` or `dark`.
   - *Transition:* today's files still guard on `body[data-theme="<folder>"]`. Daylight also uses
     `body[data-mode="day"|"dusk"]`. So boot.js and applyTheme currently write the registry's legacy `body` values
     (`{theme, mode}`) on `<body>`, and the canonical id and mode on `<html>`.
   - When you move your file to the html guard, delete its `body` entry from `themes.js` **and** `boot.js` (the sync
     test checks both). `<body>` then gets the canonical values too. Once every theme has moved, the shim goes.
2. **No unguarded branch.** No `body:not([data-theme])` or other always-on selector (OPTIONS.md §3.1 #8). The page
   always has a `data-theme`, so that branch is dead in the app and only makes injected previews lie.
3. **No infinite animations** and **no `backdrop-filter`**. Motion runs at rest only, stops under Lock and under
   `prefers-reduced-motion`, and is opacity/transform only.
4. **Assets are root-absolute** (`/themes/<dir>/x.svg`), so the file works linked or inlined.
5. **Light and dark** use `light-dark()` tokens plus `color-scheme`, driven by `data-mode`, which boot sets. Use no
   media query on the OS appearance: the default is decided by the registry entry, not the Mac.
6. **Fonts come from `/fonts/`** (`app/fonts/`, woff2 plus the OFL text, listed in `LICENSES.md`). If two themes use
   the same file name, it must be the same file. Don't add a font without its OFL text and a LICENSES.md line.
7. **Size ≤ 250 KB per theme.** That counts the theme folder plus the `/fonts/` files it names, and a unit test
   enforces it. Today: Sanctuary 119 KB, Daylight v2 165 KB, Studio 90 KB, Ember 98 KB, Nave 122 KB.
8. **One mark.** The logo is `app/assets/mark.svg` (the Sanctuary v2 lancet) in every theme. It is used by the top
   bar, the start overlay, the mini panel and the favicons. **Themes must not override the mark or the wordmark
   glyph.** That means no `content: url(...)` on `.tb-logo` or `.overlay-card img`, and no swapped `.tb-name` text.
   Colour through `currentColor` is fine, and so is the wordmark's font.
9. **Must pass:** `node test/phase2/themes/run.mjs` (boot, switch, picker, coverage) and the contrast audit in
   `node tools/themes/shoot.mjs --theme <id>`, with 0 fails at 1440×900.

## Selector coverage

`test/phase2/themes/run.mjs` parses each theme file and checks its selectors against the DOM. It resolves nesting,
drops pseudo-elements, and ignores `:hover`/`:focus…`. The DOM is visited across these states: Perform (idle,
notes held, locked), a toast, Quick, Edit (notes held; Advanced › Tone with the EQ) and Settings.

The check **fails** in two cases: more than 5 % of selectors match nothing, or any selector names a class that no
longer exists anywhere in `app/` outside `app/themes/`. The per-theme list is written to
`test/phase2/themes/coverage-<id>.json`, with each selector's line, its nesting context and a `dead` flag. The
dead-class list is the one to clear first. It is mostly start-screen mock hooks such as `.sanct-before`, `.dl-today`,
`.studio-session` and `.ember-welcome`.

## Per-theme agent checklist

1. Remove your mark overrides: `.tb-logo { content: … }` and `.overlay-card img { content: … }`. Delete your
   `mark.svg` if nothing else uses it.
2. Remove the unguarded `body:not([data-theme])` branch. Move the guard to
   `:where(html[data-theme="<your id>"])` and drop your `body` shim in `themes.js` and `boot.js`.
3. Apply your critics' must-fixes from `design/warmth/OPTIONS.md` at 292f783e (for Daylight, §3.1) and from the warmth journal.
   For Sanctuary, add the `sanctuary-day` light-dark() sibling, set real swatch values, and remove `coming`.
4. Clear your `coverage-<id>.json`: first the dead classes, then unmatched selectors down to ≤ 5 %.
5. Shoot: run `node tools/themes/shoot.mjs --theme <id>` to get perform, quick, edit and edit-tone-eq screenshots
   plus the audit JSON. Get 0 contrast fails, and attach the screenshots to your report.
6. Keep the folder ≤ 250 KB, use `/fonts/` for fonts, and never add infinite animation or `backdrop-filter`.

## Popover (menu-bar mini panel)

`app/mini.html` (the menu-bar popover, 320×440, a transparent Electron window) is themed by the same sheet as the
app. `app/mini.css` uses **tokens only**: every colour reads the app's token names (`--bg`, `--panel`, `--panel-2`,
`--panel-3`, `--line-2`, `--text`, `--muted`, `--faint`, `--accent`, `--accent-ink`, `--ok`, `--warn`, `--danger`,
`--danger-ink`, `--panic`, `--rec-idle`, `--thumb`, `--focus`, `--font`), each with the popover's Classic value as
the `var()` fallback (mini.html loads no styles.css). So a theme that sets its tokens on `html[data-theme]` (or on
`body`) themes the popover for free.

- The card is `<main class="mini-frame">`: `--bg`, 12 px radius, a 1 px `--line-2` hairline and a soft shadow;
  html/body paint nothing. A theme's `body` background and its `body::before/::after` layers are switched off in the
  popover, so the rounded corners stay transparent.
- Hooks a theme may set (none has to): `--accent-text` (the accent as text on the card, for a theme whose `--accent`
  is a fill; Daylight sets it) and `--mini-shadow`.
- **Don't target `.mini-*` classes**, except to fix a contrast failure the audit finds. Generic class names the popover
  shares with the app (`.led`, `.rec-dot`, `.nav-btn`) do pick up theme rules; that's intended.
- Live: the open popover follows a switch in Settings through the mirror's `storage` event (and an optional bus
  `state.theme`), with the same no-flash swap as `applyTheme`.
- The selector-coverage walk includes the popover (states `mini-waiting`, `mini`, `mini-6-flags`,
  `mini-drone-keys`; `test/phase2/mini/theme-lib.mjs` `walkMini`).
- **The critic shoots it per theme**: `node tools/themes/shoot.mjs --theme <id> --only mini` writes `mini.png` and
  `mini-drone-keys.png` plus their audits (the popover live on the app's real bus state), with 0 contrast fails
  required. `node test/phase2/mini/theme.mjs --only themes` checks every theme for an opaque card and no overflow.

## JS hooks a theme may style (v11-polish, CONTRACT_CHANGES "## v11-polish")

A theme is still CSS only. These are the app's own classes and tokens a theme file may use; none shows anything
without a theme rule, so Classic is unchanged.

- **Voice.** The app's words per theme live in `app/js/shared/voice.js` (keyed by registry id; Classic = the app's
  words). Never fake copy with `::after` / `font-size: 0`: add or change an entry there.
- **EQ canvases.** `eq-keyboard.js` paints every colour from `--eqk-*` tokens on `.eqk` / `.eqk-mini`
  (`eq-keyboard.css`): Classic's literals as the base, derived from your `--bg`, `--panel*`, `--text`, `--muted`,
  `--faint`, `--line*`, `--accent`, `--danger` otherwise. Set any `--eqk-*` on `.eqk` (or `.eqk-graph`) to override.
- `.p-drone.audible` / `.ev2-drone.audible`: the drone can be heard (on, above −∞, not faded).
- `.ontile.lit-now`: for 700 ms after a real off → on (a one-shot lamp; keep it finite, off under Lock and reduced
  motion).
- `.piano .pkey.held[data-part]` with `--kp: var(--slot-N)`: the part a held key sounds on.
- `.perform.pedal-down`: the sustain pedal is down.
- **Light switch** (`LIGHT_SWITCH` in `themes.js`, Daylight only): Day · Stage · Auto in Settings › Appearance; Auto is
  per Mac (`localStorage['worship-rig.light']`), Lock shows the dark sibling while locked.


## Colour-blind colours (U-CVD, DECISIONS D32)

Settings › Look › Appearance › **Colour-blind colours: Off / Red–green / Blue–yellow** (`settings.cvd` = absent |
`'rg'` | `'by'`, per device, not exported). main.js puts `html.cvd-rg` / `html.cvd-by` and mirrors the value to
`localStorage['worship-rig.cvd']`; `boot.js` reads the mirror and sets the class before first paint. Off adds nothing.

- The palettes live in **`app/styles.css`**, in the block between `cvd:palettes begin` / `cvd:palettes end`: one rule
  per theme id × type, `html.cvd-<type>[data-theme="<id>"], … > body { --slot-0..7; --cvd-ink }`. Slots 8..15 repeat
  0..7 (the number tells them apart). The rules are in styles.css, not in the theme files, so a theme file needs
  nothing for this, but **a new theme needs its own two palettes** (the unit test fails without them).
- They are designed by `node tools/themes/cvd-design.mjs [--theme id] [--type rg|by] [--seed n] --write` (a seeded
  search; it keeps the other palettes) and checked by `node tools/themes/cvd-check.mjs`: under Machado 2009
  simulation (severity 1.0; `rg` = deutan and protan, `by` = tritan) every pair of slots 0..7 differs by OKLab
  ΔE×100 ≥ 10, neighbours (incl. 7–0) by OKLab L ≥ 0.08, and the theme's lamp ink is ≥ 4.5 : 1 on each colour, flat
  and in the ON label's window. `test/unit/shared/cvd-palettes.test.mjs` runs it, and checks the ink / window values
  in `cvd-check.mjs` `THEMES` still appear in the theme file. **If you change a theme's lamp ink or its ON window,
  update `THEMES` there and re-run the design.**
- The non-colour cue: each instrument's number on its range bar (`.rbar[data-slot]::before`, a badge in the lamp
  colour with `--cvd-ink`) and before its name on the v6 strip and Edit tab. Today's strips and Edit tabs already
  carry words (KEYS, PAD…, SOUND 5).
- The browser audit with cvd on: `node test/phase2/ui-v6-themes/run.mjs --cvd only` (Sanctuary, Daylight Day,
  Studio × rg, by; `--cvd-themes id,id` for others).
