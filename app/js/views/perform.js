// Perform view (SPEC §10, §13; reviews/ux.md; design/H-v2). Built once; every update patches the DOM in place from
// store.subscribe / controller events (no re-render on song switch).
// Writes: store.set(...) for persisted song/settings values, controller.* for transient actions.
//
// H-v2 layout (design/H-v2/perform.png): song header (KEY ▾ → "Sing it in…"), Transpose, one-tap Space / Echo chips,
// Chord; setlist row with Prev / Next; Wheel · four strips (ON tile = the mute, fader, Space · Echo · Octave · Sustain
// chips) · Key & drone (the same ON tile) · Notes; keyboard with range bars · Revert (hold) · Fade out · PANIC · Lock.
// UIA (native DECISIONS D3): a song has 1..16 strips; more than four scroll sideways (makeStrip / layoutStrips).
// A white dot marks what changed since the song was loaded (shared/song-diff.js); Revert counts the dots.
//
// Lock rule (H-v2 concept §1.3, OK'd by Ryan; the LOCK table below): playing stays live, the song key and Revert need
// a 600 ms hold, soundcheck settings are frozen.
import { keyName, transposeSemis, mod12 } from '../shared/music.js';
import { transposeSemisOf } from '../store.js';
import { SLOT_COUNT, MAX_SLOTS, isValidPath, formatValue, slotName } from '../shared/params.js';
import { midiListen } from '../midi.js';
import { SPACE_PRESETS, ECHO_PRESETS, VIBE_PRESETS, matchPreset } from '../shared/fx-presets.js';
import { changedPaths, hasChange, droneOnMode, sameValue } from '../shared/song-diff.js';
import { h, setText, disposer, blurAfterPointer, rafCoalesce } from './components/util.js';
import { fader } from './components/fader.js';
import { levelMeter } from './components/levelMeter.js';
import { toggle, segmented } from './components/buttons.js';
import { keyGrid, pianoKeyboard, keyLayout, cvdBadges } from './components/keys.js';
import { chordReadout, wheelStrip } from './components/readouts.js';
import { setlistStrip } from './components/setlist.js';
import { stageName, groupOf } from './components/instrument-groups.js';
import { onTile } from './components/onTile.js';
import { stepChip, AMOUNT_STEPS, OCTAVE_STEPS, SUSTAIN_STEPS, formatAmount, formatOctave } from './components/stepChip.js';
import { headerChipRow, SPACE_CHIPS, SPACE_MORE, ECHO_CHIPS, SONG_OWN } from './components/headerChipRow.js';
import { holdButton } from './components/holdButton.js';
import { quickSheet } from './components/quickSheet.js';
import { startCard, isIpadShell } from './components/startCard.js';
import { KEY_MAP } from '../controller.js';
import { openOverlay } from './components/overlay.js';
import { say, onVoiceChange } from './components/voice.js';

/** A shell that rescans a pad folder itself: Electron, and the native app since lane N4 (its rig.listPads). */
const shellPads = (rig) => !!(rig
  && (rig.isElectron || (rig.shell === 'native' && typeof rig.listPads === 'function')));

const lerp = (a, b, x) => a + (b - a) * x;
const MINUS = '−';
const HOLD_MS = 600;
const PEDAL_STUCK_MS = 20000;
const humanize = (id) => String(id || '').replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const signed = (n) => (n > 0 ? `+${n}` : n < 0 ? `${MINUS}${-n}` : '0');
/** UIA: the one-line note before the strips the web engine does not play (slots 5..16; they play on the 2.0 engine). */
export const SILENT_NOTE = 'Silent here · these play on the 2.0 engine';

/**
 * What each Perform control does while Perform lock is on (H-v2 concept §1.3; OPTIONS.md decision 2, OK'd).
 * live: works as unlocked · hold: needs a 600 ms press-and-hold (amber HOLD tag) · frozen: disabled.
 * Revert needs the hold whether locked or not (OPTIONS.md round-3 fix 2).
 */
// round4-perform P6: the table also covers the top bar and the banners, and says which pad-folder button is which.
export const LOCK = Object.freeze({
  live: Object.freeze([
    'slot faders', 'ON tiles', 'drone ON tile', 'drone level', 'wheel', 'Swell', 'strip chips', 'header Space / Echo',
    'Quick › This song', 'Quick › restart audio', 'Prev / Next-Go / setlist tap (cues)', 'Clear cue', 'Fade out',
    'PANIC', 'Click',
    // TAPGO: with Settings › Tapping a song on "Play it at once" a setlist tap switches, live as in 1.x
    'setlist tap (Play it at once: switches)',
    'pad folder Rescan (Mac app, pads loaded)', 'Notes toggle', 'top bar: master volume / REC / Quick',
    'banner: Restart sound / Not now', 'scene numbers', // v11-scenes
  ]),
  hold: Object.freeze(['KEY ▾ Sing it in…', 'Transpose −/+', 'drone key grid', 'Major / Minor', 'Revert']),
  frozen: Object.freeze([
    'Edit', 'Settings', 'drone Synth / My Pads', 'Brightness', 'Movement', 'Follow chords', 'Continue across songs',
    'pad folder choose / change', 'setlist reorder', 'Quick › This Mac', 'banner: Open Settings / Use that library',
  ]),
});

/**
 * Room a strip's step panel needs above its chip (polish-2A): five 44 px steps, their gaps, the title row with the
 * 44 px ×, padding and border (299 px), plus the ON tile it opens below (≈ 52 px incl. the strip padding), so the
 * tile stays a one-tap mute while the panel is open. The hint and footnote drop out of a short panel
 * (styles.css @container sp).
 * @returns {number}
 */
export function stepPanelNeed() {
  return 5 * 44 + 4 * 5 + 38 + 17 + 4 + 52;
}

/** Wheel target → short label. */
export function wheelTargetLabel(target) {
  const m = /^slots\.(\d+)\.gain$/.exec(target || ''); // UIA: slots.0..15 ('Sound 5 level')
  if (m) return `${slotName(Number(m[1]))} level`;
  return (
    {
      'drone.gain': 'Drone',
      'fx.reverb.returnGain': 'Space level', // round4-perform P12: polish-2B's one name (Edit, Settings learn table)
      'master.volume': 'Master',
      'macro.intensity': 'Intensity',
      'macro.wash': 'Wash',
      none: 'Nothing',
    }[target] || ''
  );
}

/**
 * Effective multiplier the wheels apply to slot i (mirrors engine._factorFor + macro.intensity on slot 1).
 * @returns {number|null} null when no wheel routes to this slot
 */
export function slotWheelFactor(patch, i, w) {
  if (!patch) return null;
  const t = `slots.${i}.gain`;
  let f = 1;
  let routed = false;
  const mw = patch.modWheel || {};
  const ex = patch.expression || {};
  if (mw.target === t) {
    f *= lerp(mw.min ?? 0, mw.max ?? 1, w.mod);
    routed = true;
  }
  if (ex.target === t) {
    f *= lerp(ex.min ?? 0, ex.max ?? 1, w.expr);
    routed = true;
  }
  if (patch.volume?.target === t) {
    f *= w.vol;
    routed = true;
  }
  if (i === 1) {
    let I = null;
    if (mw.target === 'macro.intensity') I = lerp(mw.min ?? 0, mw.max ?? 1, w.mod);
    if (ex.target === 'macro.intensity') I = (I ?? 1) * lerp(ex.min ?? 0, ex.max ?? 1, w.expr);
    if (I !== null) {
      f *= lerp(0.35, 1, I);
      routed = true;
    }
  }
  return routed ? f : null;
}

/** Slot mute state: first-class `muted` (store), falling back to the old gain 0 + mutedGain convention. */
export function slotMuteState(slot) {
  if (!slot) return { muted: false, level: null };
  const before = Number.isFinite(slot.gainBeforeMute) ? slot.gainBeforeMute : Number.isFinite(slot.mutedGain) ? slot.mutedGain : null;
  const muted = slot.muted === true || (slot.muted === undefined && slot.gain === 0 && before !== null);
  return { muted, level: muted ? (before ?? 0) : slot.gain };
}

/** Song fields a "Revert to saved" restores (what Perform can change). */
// same fields as controller.revertSong() (shell-3 §2); tempo and swell time also change from Quick (H-v2)
const SAVED_FIELDS = ['patch', 'drone', 'tempo', 'hearIn', 'playIn', 'transposeOctave', 'minor'];
const savedJSON = (s) => (s ? JSON.stringify(SAVED_FIELDS.map((k) => s[k])) : '');
/** The song key is one change for Revert's count, though a key tap writes hearIn + playIn (or + transposeOctave). */
const KEY_PATHS = new Set(['hearIn', 'playIn', 'transposeOctave']);
/** "↺ Revert · ● n changed": changed paths (shared/song-diff.js), the key counted once. */
export const changeCount = (paths) => new Set([...paths].map((p) => (KEY_PATHS.has(p) ? 'key' : p))).size;

/** Current value of an FX preset path ('fx.<unit>.<key>' / 'master.<key>') in a song. */
export function songFxValue(song, path) {
  if (!song) return undefined;
  const [a, b, c] = String(path).split('.');
  if (a === 'fx') return song.patch?.fx?.[b]?.[c];
  if (a === 'master') return song.patch?.fx?.master?.[b];
  return undefined;
}

/**
 * The transpose step that makes the band hear `pc` while the hands stay in the song's Play-In key ("Sing it in…"):
 * the nearest shift in −6…+5 semitones (H implementation §2: D → G = +5, D → B = −3).
 * @param {number} playIn  0..11
 * @param {number} pc      0..11, the key the band should hear
 * @returns {number} semitones, −6..+5
 */
export function singItInShift(playIn, pc) {
  return mod12(pc - playIn + 6) - 6;
}

/** Words for the drone's two character sliders (display only; the value is the PARAMS number). */
export const brightnessWord = (v) => (v < 0.25 ? 'Dark' : v < 0.55 ? 'Soft' : v < 0.8 ? 'Clear' : 'Bright');
export const movementWord = (v) => (v < 0.1 ? 'Still' : v < 0.45 ? 'Gentle' : v < 0.75 ? 'Moving' : 'Restless');

// ---------------------------------------------------------------------------------------------- icons (24×24 stroke)
const ICONS = {
  piano: '<path d="M3 21V5.5A2.5 2.5 0 0 1 5.5 3H12c3.6 0 5 3.2 6.6 6 1.4 2.4 2.4 4.2 2.4 7v5H3z"/><path d="M3 16.5h18"/><path d="M7 16.5V21M11 16.5V21M15 16.5V21"/>',
  pad: '<path d="M2 10c2.7-4.5 5.3-4.5 8 0s5.3 4.5 8 0c1.3-2.2 2.7-3 4-3"/><path d="M2 16c2.7-4.5 5.3-4.5 8 0s5.3 4.5 8 0c1.3-2.2 2.7-3 4-3" opacity=".55"/>',
  bass: '<path d="M2 12c2.4-8 5.6-8 8 0s5.6 8 8 0" stroke-width="2.6"/><path d="M19 12h3"/>',
  wave: '<path d="M2 12h3l2-6 3 12 3-9 2 5 2-2h5"/>',
  room: '<path d="M3.5 20V11a8.5 8.5 0 0 1 17 0v9"/><path d="M8 20v-8a4 4 0 0 1 8 0v8"/><path d="M2 20h20"/>',
  echo: '<circle cx="5.5" cy="12" r="3"/><circle cx="12.5" cy="12" r="2.2" opacity=".72"/><circle cx="18.5" cy="12" r="1.5" opacity=".45"/>',
  down: '<path d="M6 9l6 6 6-6"/>',
  chevron: '<path d="M9 6l6 6-6 6"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  note: '<path d="M6 3h9l4 4v14H6z"/><path d="M9 11h7M9 15h7M9 7h4"/>',
  click: '<path d="M6.5 21 10 3h4l3.5 18z"/><path d="M12 16.5l6.5-10"/><path d="M7.4 17h9.2"/>',
};
/** Inline stroke icon (static markup from the table above, never user data). */
function icon(name, size = 20) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({ class: `ic ic-${name}`, width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.9', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, String(v));
  s.innerHTML = ICONS[name] || '';
  return s;
}
const GROUP_ICON = { Piano: 'piano', 'Electric Piano': 'piano', Organ: 'piano', 'Synth Keys': 'piano', 'Mallets & Bells': 'piano', 'Synth Pads': 'pad', Bass: 'bass' };

/**
 * Press-and-hold gate for a group of plain buttons (the drone key grid, Major/Minor) while locked: a tap does nothing
 * and shows the hint; a 600 ms hold runs `run(button)`. Unlocked, the buttons work as usual (the gate is off).
 * The progress is the `--hold` custom property on the held button (0..1), like holdButton().
 */
export function holdGate(root, { selector, ms = HOLD_MS, enabled, run, onHint, d }) {
  let timer = null;
  let raf = 0;
  let btn = null;
  let t0 = 0;
  let key = null;
  let doneUntil = 0;
  const stop = () => {
    clearTimeout(timer);
    timer = null;
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    if (btn) {
      btn.classList.remove('holding');
      btn.style.removeProperty('--hold');
    }
    btn = null;
  };
  const tick = () => {
    raf = 0;
    if (!timer || !btn) return;
    btn.style.setProperty('--hold', Math.min(1, (performance.now() - t0) / ms).toFixed(3));
    raf = requestAnimationFrame(tick);
  };
  const start = (b) => {
    stop();
    btn = b;
    t0 = performance.now();
    b.classList.add('holding');
    timer = setTimeout(() => {
      const target = btn;
      stop();
      doneUntil = performance.now() + 700; // the click that follows the release is not a second (short) press
      run(target);
    }, ms);
    raf = requestAnimationFrame(tick);
  };
  const cancel = (early) => {
    if (!timer) return;
    stop();
    if (early) onHint?.();
  };
  const target = (e) => (e.target instanceof Element ? e.target.closest(selector) : null);
  d.listen(root, 'pointerdown', (e) => {
    const b = target(e);
    if (!b || !enabled() || b.disabled || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault(); // no focus (Space stays the sustain pedal)
    try {
      root.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic */
    }
    start(b);
  }, true);
  d.listen(root, 'pointerup', () => cancel(true), true);
  d.listen(root, 'pointercancel', () => cancel(false), true);
  d.listen(root, 'lostpointercapture', () => cancel(false), true);
  d.listen(root, 'keydown', (e) => {
    if ((e.key !== 'Enter' && e.key !== ' ') || !enabled()) return;
    const b = target(e);
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat && key === null) {
      key = e.key;
      start(b);
    }
  }, true);
  d.listen(root, 'keyup', (e) => {
    if (e.key !== key) return;
    e.preventDefault();
    key = null;
    cancel(true);
  }, true);
  d.listen(root, 'focusout', () => {
    key = null;
    cancel(false);
  });
  // L-24: a pointer hold keeps focus off the grid (no focusout): a window blur / hidden document abandons it
  d.listen(window, 'blur', () => {
    key = null;
    cancel(false);
  });
  d.listen(document, 'visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    key = null;
    cancel(false);
  });
  d.add(stop);
  return {
    /** A short tap (or an arrow key) reached the control while locked: true when a hold just completed instead. */
    justHeld: () => performance.now() < doneUntil,
  };
}

/**
 * @param {HTMLElement} root
 * @param {{store, controller, engine, midi, recorder, toast, openSettings, closeSettings, setView, quickButton?}} ctx
 * @returns {{el:HTMLElement, savedSnapshot:object|null, toggleQuick():void, openQuick():void, closeQuick():void,
 *            readonly quickOpen:boolean, destroy():void}}
 */
export function mountPerform(root, ctx) {
  const { store, controller, engine, midi } = ctx;
  const d = disposer();
  const comps = [];
  const use = (c) => (comps.push(c), c);
  const btn = (cls, content, attrs = {}) => {
    const b = h(`button.btn${cls}`, { type: 'button', ...attrs }, content);
    blurAfterPointer(b, d);
    return b;
  };
  const isLocked = () => !!store.get().settings.performLock;
  const holdTag = () => h('span.hold-tag', { 'aria-hidden': 'true', text: 'HOLD' });

  // ---------------------------------------------------------------- head: song, key, transpose, effects, chord
  const songName = h('div.song-name', { 'data-testid': 'song-name', text: '—', 'aria-live': 'polite' });
  const songKey = h('b.song-key', { 'data-testid': 'song-key', text: '' });
  const keyBtn = use(
    holdButton({
      content: [songKey, icon('down', 18)],
      ms: HOLD_MS,
      requireHold: isLocked,
      className: 'key-open',
      title: 'Sing it in a different key: the band hears the new key, your hands stay where they are',
      ariaLabel: 'Key: sing it in a different key',
      holdText: 'keep holding… (0.6 s)',
      testid: 'key-button',
      onActivate: () => toggleKeyPop(),
    }),
  );
  keyBtn.el.setAttribute('aria-haspopup', 'true');
  keyBtn.el.setAttribute('aria-expanded', 'false');
  const songPlayIn = h('span.song-playin', { 'data-testid': 'song-playin', hidden: true });
  const songBpm = h('span.song-bpm', { 'data-testid': 'song-bpm', text: '' });
  const songLoading = h('span.song-loading', { role: 'status' }, h('span.song-loading-spin', { 'aria-hidden': 'true' }), h('span', { text: 'Loading…' }));
  const fadedChip = h('span.faded-chip', { hidden: true, role: 'status', 'data-testid': 'faded-chip', text: say('fadedChip') });
  const notesBtn = btn('.notes-btn', [icon('note', 16), 'Notes'], { 'aria-pressed': 'false', 'aria-controls': 'perform-notes', 'data-testid': 'notes-toggle' });
  // v11-metronome: the click chip sits by the tempo. Hidden while the song has no tempo; a tap starts the click (with
  // the count-in from Edit › Song) or stops it. Live under Lock: it never touches the sound, the song or held notes.
  const clickText = h('span.click-l', { text: say('clickOff') });
  // ≤ 1340 px the chip is the metronome + the tempo (styles.css): the BPM line gives it its room there
  const clickBpm = h('span.click-bpm', { text: '' });
  const clickBtn = btn('.click-btn', [icon('click', 16), clickText, clickBpm], {
    'aria-pressed': 'false', 'data-testid': 'click-toggle', hidden: true, title: say('clickTitle'),
  });
  d.listen(clickBtn, 'click', () => controller.toggleClick());
  const renderClick = () => {
    const c = status.click || {};
    clickBtn.hidden = !c.available && !c.on;
    clickBtn.classList.toggle('on', !!c.on);
    clickBtn.classList.toggle('counting', !!c.counting);
    clickBtn.setAttribute('aria-pressed', c.on ? 'true' : 'false');
    const word = say(c.counting ? 'clickCounting' : c.on ? 'clickOn' : 'clickOff');
    setText(clickText, word);
    const bpm = store.currentSong()?.tempo;
    setText(clickBpm, bpm ? String(Math.round(bpm)) : '');
    clickBtn.setAttribute('aria-label', bpm ? `${word} (${Math.round(bpm)} BPM)` : word);
    clickBtn.title = say('clickTitle');
  };
  // v11-scenes: "SCENE 1 2 3", only for a song with scenes. A tap plays that scene; the lit one goes back to the
  // song's own levels. Live under lock (a playing move, like the faders).
  const sceneDots = h('span.scene-dots', { hidden: true, role: 'group', 'data-testid': 'scene-dots' });
  d.listen(sceneDots, 'click', (e) => {
    const b = e.target.closest('button[data-n]');
    if (!b) return;
    const n = Number(b.dataset.n);
    controller.scenes?.go(controller.scenes.state().n === n ? null : n);
  });
  const songBlock = h(
    'section.panel.song-block',
    { 'aria-label': 'Current song' },
    songName,
    // onboarding O2: "Loading…" sits in the KEY row (it takes the BPM's place while it shows), never over the title
    h('div.song-sub', {}, h('span.song-key-cap', { text: 'Key' }), keyBtn.el, songPlayIn, songBpm, clickBtn,
      songLoading, holdTag(), sceneDots, notesBtn),
  );

  const tDown = use(holdButton({ label: MINUS, ms: HOLD_MS, requireHold: isLocked, className: 't-down', capBounds: '.transpose', ariaLabel: 'Transpose down a semitone', testid: 'transpose-down', onActivate: () => controller.transposeDown() }));
  const tUp = use(holdButton({ label: '+', ms: HOLD_MS, requireHold: isLocked, className: 't-up', capBounds: '.transpose', ariaLabel: 'Transpose up a semitone', testid: 'transpose-up', onActivate: () => controller.transposeUp() }));
  const tVal = h('b.transpose-val', { 'data-testid': 'transpose-val', text: '0' });
  const transposeBox = h(
    'section.panel.transpose',
    { 'aria-label': 'Transpose' },
    h('div.transpose-head', {}, h('span.section-title', { text: 'Transpose' }), holdTag()),
    h('div.transpose-row', {}, tDown.el, tVal, tUp.el),
  );

  // Space / Echo: one tap applies an fx-presets.js preset to this song (H-v2 concept §1.5 4a). "…" holds Ambient Wash
  // and the whole-song Vibes (space + echo together), which today's Perform had as its own picker.
  const VIBE_MORE = VIBE_PRESETS.map((p) => ({ id: `vibe:${p.id}`, label: p.name, hint: 'vibe: space + echo', title: p.blurb }));
  const SPACE_OWN = { id: SONG_OWN, label: 'Song’s own', hint: 'as saved', own: true, title: 'This song’s own room, as it was saved' };
  // Space's "Song's own" is always built and only shown for songs saved with a room that is no preset, so a song
  // switch never rebuilds the row (DOM patched in place)
  const spaceRow = use(headerChipRow({ label: 'Space', options: [...SPACE_CHIPS, SPACE_OWN], more: [...SPACE_MORE, ...VIBE_MORE], icon: icon('room', 20), onSelect: (id) => pickFx('reverb', id) }));
  spaceRow.el.dataset.testid = 'space-row';
  const spaceOwnChip = spaceRow.el.querySelector(`.fxc[data-id="${SONG_OWN}"]`);
  const echoRow = use(headerChipRow({ label: 'Echo', options: ECHO_CHIPS, icon: icon('echo', 20), onSelect: (id) => pickFx('delay', id) }));
  echoRow.el.dataset.testid = 'echo-row';
  let spaceHasOwn = false;
  const fxBox = h('section.panel.p-fx', { 'aria-label': 'Shared effects (this song)' }, spaceRow.el, echoRow.el);

  const chord = use(chordReadout({ label: 'Chord' }));
  chord.el.classList.add('panel');
  chord.el.append(fadedChip); // covers the (idle) chord readout while faded — never over the song name
  const head = h('div.p-head', {}, songBlock, transposeBox, fxBox, chord.el);

  // ---------------------------------------------------------------- setlist row
  // Prev / Next pass through an open step panel's outside-tap swallow (OPTIONS.md round-3 fix 4)
  const prevBtn = btn('.nav-btn.prev', '◀ Prev', { 'aria-label': 'Previous song', 'data-testid': 'prev-song', 'data-overlay-pass': '' });
  const nextName = h('b.nav-next-name', { 'data-testid': 'next-name', text: '' });
  const nextCap = h('small.nav-next-cap', { text: say('nextCap') });
  // Lane S (DECISIONS D6, "Cue, then Go"): the Next button is the GO control. Nothing cued: it plays the next song
  // (1.x). A cued song: "Go" + its name + its load state; a cold one is waited for. The look is provisional (D6).
  const goLoad = h('small.nav-load', { 'data-testid': 'go-load', text: '' });
  const nextBtn = h(
    'button.btn.nav-btn.next',
    { type: 'button', 'aria-label': 'Next song', 'data-testid': 'next-song', 'data-overlay-pass': '' },
    h('span.nav-next-text', {}, h('span.nav-next-caprow', {}, nextCap, goLoad), nextName),
    icon('chevron', 22),
  );
  blurAfterPointer(nextBtn, d);
  const clearCueBtn = btn('.cue-clear', '✕', {
    'aria-label': 'Clear cue', title: 'Clear cue', 'data-testid': 'clear-cue', 'data-overlay-pass': '', hidden: true,
  });
  const goBox = h('div.nav-go', {}, nextBtn, clearCueBtn);
  d.listen(prevBtn, 'click', () => controller.prevSong());
  d.listen(nextBtn, 'click', () => (controller.go ? controller.go() : controller.nextSong()));
  d.listen(clearCueBtn, 'click', () => controller.clearCue());
  /**
   * Lane S: a chip tap cues (also under Lock: GO is the deliberate action); tapping the cued chip again clears the
   * cue. S-review S7: Enter / Space on the cued chip GOes instead: the key keeps the focus on the chip, so the
   * second Enter is "go", not "un-cue" (a pointer tap blurs the chip, so taps keep the toggle).
   */
  // TAPGO: with settings.songTapAction 'switch' (Settings › Perform view › Tapping a song) the controller plays the
  // tapped song at once instead (1.x); the cue rules above are its 'cue' branch
  const tapChip = (id, index, how) => {
    if (typeof controller.tapSong === 'function') return controller.tapSong(id, { index, key: !!(how && how.key) });
    if (typeof controller.cueSong !== 'function') return controller.selectSong(id, { index });
    if (controller.songState(id, index)?.cued) return how && how.key ? controller.go() : controller.clearCue();
    return controller.cueSong(id, { index });
  };
  const setlist = use(
    setlistStrip({
      label: 'Setlist',
      dragNeedsAlt: true, // a sloppy click-drag must not reorder the service (UX S2)
      onSelect: tapChip,
      onReorder: (from, to) => {
        if (isLocked()) return;
        const st = store.get();
        const slId = st.settings.currentSetlistId;
        const sl = slId && st.setlists[slId];
        store.moveSong(sl && sl.songIds.length ? slId : null, from, to);
      },
    }),
  );
  setlist.el.classList.add('panel');
  setlist.el.dataset.testid = 'setlist';
  const nav = h('div.p-nav', {}, prevBtn, setlist.el, goBox);

  // ---------------------------------------------------------------- wheel strip
  const wheel = use(
    wheelStrip({
      label: 'Wheel',
      relative: true,
      onSwell: () => controller.swell(),
      onWheel: (v) => controller.perform.wheel(v),
    }),
  );
  const wheelPanel = h('section.panel.p-wheel', { 'data-testid': 'wheel-strip' }, wheel.el);

  // ---------------------------------------------------------------- strips
  // UIA (native DECISIONS D3): a song has 1..16 slots. The first SLOT_COUNT strips are built here as before; more are
  // built the first time a song needs them (makeStrip) and kept (hidden) after. Up to 4 strips share the row as
  // always; with more the row scrolls sideways (.scroll: four strips' width visible, keyboard, wheel and touch), and
  // a strip that takes focus or a touch scrolls fully into view. On the web engine (4 slots) a one-line note marks
  // where the silent strips start: they are stored and shown, and play on the 2.0 engine.
  const slots = [];
  let rbars = null; // the keyboard's range bars (built below; makeStrip adds a bar for each later strip)
  let rbBadges = null; // UI6-cvd O1: their numbers (colour-blind colours on) placed so none stacks
  const slotsEl = h('section.p-slots', { 'aria-label': 'Instrument slots' });
  const silentNote = h('div.p-silent-note', { hidden: true, role: 'note', 'data-testid': 'slots-silent-note' },
    h('span.slot-vt', { text: SILENT_NOTE }));
  function makeStrip(i) {
    const role = { name: slotName(i) };
    const ROLE = role.name.toUpperCase();
    const color = `var(--slot-${i})`;
    // UIA: past the four roles the tile reads "SOUND 5"; a narrow strip keeps the number ("5 ON", styles.css)
    const tile = use(onTile(i < SLOT_COUNT
      ? { label: ROLE, color, testid: `slot-on-${i}`, onToggle: (on) => setMuted(i, !on) }
      : { label: 'SOUND', sub: String(i + 1), className: 'xslot', title: `Tap to turn ${role.name} on or off`, color,
        testid: `slot-on-${i}`, onToggle: (on) => setMuted(i, !on) }));
    const instIcon = h('span.slot-icon', {}, icon('wave', 20));
    const inst = h('span.slot-inst', { text: '—' });
    // "↻ wheel 60%": the word is its own span so a narrow strip can drop it (polish-2A, styles.css @container slot)
    const badgeVal = h('span.wb-val', { text: '' });
    const badge = h('span.wheel-badge', { hidden: true }, '↻ ', h('span.wb-word', { text: 'wheel ' }), badgeVal);
    const chorusBadge = h('span.slot-badge.chorus-badge', { hidden: true });
    const octBadge = h('span.slot-badge.oct-badge', { hidden: true }, h('em.cdi', { hidden: true }), h('span', {}));
    const susBadge = h('span.slot-badge.sus-badge', { hidden: true, text: 'Sus. off' });
    const f = use(
      fader({
        path: `slots.${i}.gain`,
        label: `${role.name} level`,
        vertical: true,
        relative: true,
        resetOnDoubleClick: false,
        color,
        onChange: (v) => setSlotGain(i, v),
      }),
    );
    f.el.dataset.testid = `slot-fader-${i}`;
    // polish-1: the slot's level beside the fader (read only while the strip is on screen; engine tap idles after 2 s)
    const lvl = use(levelMeter({ read: () => controller.slotLevel?.(i) ?? null, label: `${role.name} level meter` }));
    lvl.el.dataset.testid = `slot-level-${i}`;
    f.el.querySelector('.fader-track')?.append(lvl.el);
    // polish-2A (ux-round2 #7): the steps keep 44 px at every size, so a strip without room above its chips (1024×700,
    // 1366×768, a banner up) opens the panel over the strip below the ON tile ('cover') instead of squeezing them
    const chip = (o) => use(stepChip({ owner: ROLE, color, placement: 'auto', placementNeed: stepPanelNeed, ...o }));
    const space = chip({
      label: 'Space',
      steps: AMOUNT_STEPS,
      format: formatAmount,
      lit: (v) => Number(v) > 0.0005,
      amount: (v) => Number(v) || 0,
      fine: { min: 0, max: 1, format: (v) => `${Math.round(v * 100)}%` },
      hint: 'how much goes into the Space',
      footnote: 'Tap a step: done. Slide for in-between.',
      testid: `slot-space-${i}`,
      onChange: (v) => setSlot(i, 'sends.reverb', v),
    });
    const echo = chip({
      label: 'Echo',
      steps: AMOUNT_STEPS,
      format: formatAmount,
      lit: (v) => Number(v) > 0.0005,
      amount: (v) => Number(v) || 0,
      fine: { min: 0, max: 1, format: (v) => `${Math.round(v * 100)}%` },
      hint: 'how much goes into the Echo',
      footnote: 'Tap a step: done. Slide for in-between.',
      testid: `slot-echo-${i}`,
      onChange: (v) => setSlot(i, 'sends.delay', v),
    });
    const octave = chip({
      label: 'Octave',
      steps: OCTAVE_STEPS,
      format: formatOctave,
      lit: (v) => Number(v) !== 0,
      hint: `shifts only the ${role.name.toLowerCase()}`,
      footnote: 'Tap one: done. Starts on your next note; held notes keep ringing.',
      className: 'x4',
      testid: `slot-octave-${i}`,
      onChange: (v) => setSlot(i, 'octave', v),
    });
    const sustain = chip({
      label: 'Sustain',
      steps: SUSTAIN_STEPS,
      format: (v) => (v ? 'Sustain' : 'Sustain off'),
      lit: (v) => v === true,
      className: 'x4 sus-chip',
      title: 'Does the sustain pedal hold this sound? Tap to switch.',
      testid: `slot-sustain-${i}`,
      onChange: (v) => setSlot(i, 'sustain', !!v),
    });
    const addBtn = btn('.slot-add', icon('plus', 18), { 'aria-label': `${role.name} is empty: add a sound in Edit`, title: 'Empty slot: add a sound in Edit', 'data-testid': `slot-add-${i}` });
    // opens Edit on this slot's tab with the instrument picker open (H-v2 Edit: focus 'instrument')
    d.listen(addBtn, 'click', () => ctx.setView?.('edit', { block: `slot:${i}`, focus: 'instrument' }));
    const emptyWord = h('span.slot-vt-word', { text: say('emptySlot') });
    const empty = h('div.slot-empty', { hidden: true }, addBtn, h('div.slot-vt', {}, ROLE, emptyWord));
    const elSlot = h(
      'div.panel.slot.strip',
      { dataset: { slot: String(i) }, 'data-testid': `slot-${i}`, style: { '--c': color } },
      tile.el,
      h('div.slot-who', {}, instIcon, inst),
      h('div.slot-tag', {}, badge, chorusBadge, octBadge, susBadge),
      h('div.slot-body', {}, f.el),
      h('div.slot-mods', {}, space.el, echo.el, octave.el, sustain.el),
      empty,
    );
    slots.push({
      el: elSlot, tile, instIcon, inst, badge, badgeVal, chorusBadge, octBadge, susBadge, fader: f, lvl, space, echo,
      octave, sustain, empty, emptyWord, gain: null, muted: false,
    });
    slotsEl.append(elSlot);
    if (rbars) {
      const rb = h('i.rbar', { hidden: true, style: { '--c': color }, dataset: { slot: String(i) } });
      rangeBars.push(rb);
      rbars.append(rb);
    }
  }
  for (let i = 0; i < SLOT_COUNT; i++) makeStrip(i);
  slotsEl.append(silentNote); // hidden (display: none) until a song has slots the engine does not play
  /** UIA: strips for a song with `n` slots (built once, never removed). */
  function ensureStrips(n) {
    while (slots.length < Math.min(MAX_SLOTS, n)) makeStrip(slots.length);
  }
  // keyboard (a focused row: ←/→ one strip, Home/End) and the strip in use scrolled into view. The arrows are Prev /
  // Next song elsewhere, so the row keeps them while it has focus (the controller ignores defaultPrevented keys).
  d.listen(slotsEl, 'keydown', (e) => {
    if (e.target !== slotsEl || !slotsEl.classList.contains('scroll') || e.altKey || e.metaKey || e.ctrlKey) return;
    const step = (slots[0]?.el.getBoundingClientRect().width || 120) + 8;
    const dx = { ArrowLeft: -step, ArrowRight: step, PageUp: -4 * step, PageDown: 4 * step }[e.key];
    if (dx !== undefined) slotsEl.scrollBy({ left: dx, behavior: 'smooth' });
    else if (e.key === 'Home') slotsEl.scrollTo({ left: 0, behavior: 'smooth' });
    else if (e.key === 'End') slotsEl.scrollTo({ left: slotsEl.scrollWidth, behavior: 'smooth' });
    else return;
    e.preventDefault();
    e.stopPropagation();
  });
  // a soft edge on the side(s) the row can still scroll to, so more strips read as "there is more"
  const edges = rafCoalesce(() => {
    const on = slotsEl.classList.contains('scroll');
    const max = slotsEl.scrollWidth - slotsEl.clientWidth;
    slotsEl.classList.toggle('more-l', on && slotsEl.scrollLeft > 2);
    slotsEl.classList.toggle('more-r', on && slotsEl.scrollLeft < max - 2);
  });
  d.add(() => edges.cancel());
  d.listen(slotsEl, 'scroll', () => edges.push(), { passive: true });
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => edges.push());
    ro.observe(slotsEl);
    d.add(() => ro.disconnect());
  }
  const revealStrip = (el) => {
    if (!slotsEl.classList.contains('scroll') || !el) return;
    const a = slotsEl.getBoundingClientRect();
    const b = el.getBoundingClientRect();
    if (b.left >= a.left - 1 && b.right <= a.right + 1) return;
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  };
  // keyboard focus reveals at once; a touch / click reveals when it lets go, so a fader drag on a half-shown strip
  // never has the row slide under the finger
  let pressed = null;
  d.listen(slotsEl, 'focusin', (e) => {
    if (!pressed) revealStrip(e.target.closest?.('.strip'));
  });
  d.listen(slotsEl, 'pointerdown', (e) => {
    pressed = e.target.closest?.('.strip') || null;
  });
  const letGo = () => {
    const el = pressed;
    pressed = null;
    if (el) revealStrip(el);
  };
  d.listen(document, 'pointerup', letGo);
  d.listen(document, 'pointercancel', () => {
    pressed = null; // a pan took over (touch scroll): nothing to reveal
  });

  // ---------------------------------------------------------------- key & drone
  // The drone uses the same ON tile (OPTIONS.md round-3 fix 1); the card keeps the title "Key & drone" because the
  // grid re-keys everything the band hears (fix 2). Selections inside the card are outline-only.
  let lastDroneSource = null; // Synth / My Pads before the tile turned the drone off (view memory, fix 5)
  const droneTile = use(
    onTile({
      label: 'DRONE',
      color: 'var(--drone)',
      testid: 'drone-on',
      title: 'Tap to turn the drone on or off',
      onToggle: (on) => setDroneOn(on),
    }),
  );
  const droneMode = use(
    segmented({
      label: 'Drone sound',
      options: [
        { value: 'synth', label: 'Synth' },
        { value: 'files', label: 'My Pads' },
      ],
      onChange: (v) => {
        if (isLocked() || !shownId) return renderSong(store.get()); // frozen under lock
        setSong('drone.mode', v);
      },
    }),
  );
  droneMode.el.dataset.testid = 'drone-mode';
  const grid = use(
    keyGrid({
      label: 'Song key',
      onSelect: (pc) => {
        if (isLocked()) {
          if (!gridGate.justHeld()) lockHint();
          return renderSong(store.get());
        }
        setSongKey(pc);
      },
    }),
  );
  grid.el.dataset.testid = 'key-grid';
  const quality = use(
    segmented({
      label: 'Major or minor',
      options: [
        { value: false, label: 'Major' },
        { value: true, label: 'Minor' },
      ],
      onChange: (v) => {
        if (isLocked()) {
          if (!qualityGate.justHeld()) lockHint();
          return renderSong(store.get());
        }
        setSongMinor(!!v);
      },
    }),
  );
  quality.el.dataset.testid = 'key-quality';
  const gridGate = holdGate(grid.el, { selector: '.key-btn', enabled: isLocked, run: (b) => setSongKey(Number(b.dataset.pc)), onHint: () => lockHint(), d });
  const qualityGate = holdGate(quality.el, { selector: '.seg', enabled: isLocked, run: (b) => setSongMinor(b.dataset.value === 'true'), onHint: () => lockHint(), d });
  const droneGain = use(fader({ path: 'drone.gain', label: 'Drone level', compact: true, color: 'var(--drone)', relative: true, resetOnDoubleClick: false, onChange: (v) => sceneLevel('drone.gain', v) || setSong('drone.gain', v) }));
  droneGain.el.dataset.testid = 'drone-gain';
  const brightness = use(fader({ path: 'drone.brightness', label: 'Brightness', compact: true, color: 'var(--drone)', relative: true, resetOnDoubleClick: false, format: (v) => `${brightnessWord(v)} · ${Math.round(v * 100)}%`, onChange: (v) => setSong('drone.brightness', v) }));
  brightness.el.dataset.testid = 'drone-brightness';
  const movement = use(fader({ path: 'drone.movement', label: 'Movement', compact: true, color: 'var(--drone)', relative: true, resetOnDoubleClick: false, format: (v) => `${movementWord(v)} · ${Math.round(v * 100)}%`, onChange: (v) => setSong('drone.movement', v) }));
  movement.el.dataset.testid = 'drone-movement';
  // v11-polish (ux-round2 §2): no EXPERIMENTAL tag on the stage card; the tooltip and Edit › Drone still say so
  const follow = use(toggle({ label: 'Follow chords', title: 'The synth drone follows the chords you hold below middle C (experimental)', onChange: (v) => setSong('drone.chordFollow', v) }));
  follow.el.dataset.testid = 'drone-follow';
  const cont = use(toggle({ label: 'Continue across songs', title: 'Keep the drone playing when you switch songs (it glides to the new key)', onChange: (v) => setSong('drone.continueAcrossSongs', v) }));
  cont.el.dataset.testid = 'drone-continue';
  const padText = h('span.pad-status-text', { text: '' });
  const padBtn = btn('.pad-btn', 'Choose folder…', { 'data-testid': 'pad-folder-btn' });
  d.listen(padBtn, 'click', () => {
    const st = store.get().settings;
    if (padsInfo && padsInfo.total > 0 && shellPads(ctx.rig) && typeof controller.reloadPads === 'function' && st.padFolder) {
      controller.reloadPads().then((r) => {
        if (r && !r.error) ctx.toast?.(`Pad folder rescanned: ${r.count} key${r.count === 1 ? '' : 's'} found.`, 'ok');
      });
    } else ctx.openSettings?.({ section: 'pads' });
  });
  const padStatus = h('div.pad-status', { 'data-testid': 'pad-status' }, padText, padBtn);
  // "Eb major · −9.1 dB" from what the engine plays; spoken (aria-live), the tile shows the key
  const droneReadout = h('span.drone-readout', { 'data-testid': 'drone-readout', role: 'status', 'aria-live': 'off', text: '' });
  const lockLine = h('div.drone-lockline', {}, h('span.hold-tag', { text: 'HOLD' }), h('span', { text: 'a key or Major/Minor to change it while locked' }));
  const droneEl = h(
    'section.panel.p-drone.drone-block',
    { 'aria-label': 'Song key and drone', 'data-testid': 'drone' },
    h('div.drone-title', {}, h('span.section-title', { text: 'Key & drone' }), droneReadout),
    h('div.drone-head', {}, droneTile.el, droneMode.el),
    grid.el,
    h('div.drone-row', {}, quality.el, h('div.drone-level', {}, droneGain.el)),
    lockLine,
    h('div.drone-char', {}, brightness.el, movement.el),
    h('div.drone-toggles', {}, follow.el, cont.el),
    padStatus,
  );

  // ---------------------------------------------------------------- notes
  const notesText = h('div.notes-text', { 'data-testid': 'notes', tabindex: '0' });
  // round2-ui #12: a keyboard-focused notes panel scrolls itself; the keys must not also reach the controller
  // (↑/↓ = mod wheel there, which would change the sound while the player only meant to read on).
  d.listen(notesText, 'keydown', (e) => {
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const line = 40;
    const page = Math.max(line, notesText.clientHeight * 0.9);
    const dy = { ArrowUp: -line, ArrowDown: line, PageUp: -page, PageDown: page }[e.key];
    if (dy !== undefined) notesText.scrollTop += dy;
    else if (e.key === 'Home') notesText.scrollTop = 0;
    else if (e.key === 'End') notesText.scrollTop = notesText.scrollHeight;
    else return;
    e.preventDefault(); // the controller ignores defaultPrevented keys
    e.stopPropagation();
  });
  const notesClose = btn('.notes-close', 'Close', { 'aria-label': 'Close notes' });
  // onboarding "first 60 seconds": a one-time Start here card at the top of the Notes panel (components/startCard.js)
  const start = use(startCard({ ipad: isIpadShell(ctx.rig), onDismiss: () => startGone() }));
  const notesEl = h('section.panel.p-notes', { id: 'perform-notes', 'aria-label': 'Song notes' }, h('div.notes-head', {}, h('span.section-title', { text: 'Notes' }), notesClose), start.el, notesText);

  const main = h('div.p-main', {}, wheelPanel, slotsEl, droneEl, notesEl);

  // ---------------------------------------------------------------- bottom: keyboard + actions
  const PIANO_FROM = 36;
  const PIANO_TO = 96;
  const piano = use(
    pianoKeyboard({
      from: PIANO_FROM,
      to: PIANO_TO,
      label: 'On-screen keyboard (C2–C7)',
      onNoteOn: (n, v) => controller.perform.noteOn(n, v),
      onNoteOff: (n) => controller.perform.noteOff(n),
    }),
  );
  piano.el.dataset.testid = 'piano';
  // range bars: where each sound plays (display only, from lowNote/highNote); an OFF sound's bar is grey
  const layout = new Map(keyLayout(PIANO_FROM, PIANO_TO).map((k) => [k.note, k]));
  // UIA: one bar per strip; strips built later (makeStrip) add theirs
  const rangeBars = Array.from({ length: slots.length }, (_, i) => h('i.rbar', { hidden: true, style: { '--c': `var(--slot-${i})` }, dataset: { slot: String(i) } }));
  rbars = h('div.rbars', { 'aria-hidden': 'true', 'data-testid': 'range-bars' }, ...rangeBars);
  rbBadges = cvdBadges(rbars);
  d.add(() => rbBadges.destroy());

  const revertCount = h('span.rv-cnt-t', { text: '' });
  const revertBtn = use(
    holdButton({
      content: [h('span.rv-l', { text: '↺ Revert' }), h('span.rv-cnt', {}, h('i.rv-dot', { 'aria-hidden': 'true' }), revertCount), holdTag()],
      ms: HOLD_MS,
      requireHold: true, // always a hold: it also un-parks mutes and snaps every fader (OPTIONS.md round-3 fix 2)
      className: 'btn-revert',
      // onboarding O12: changes are kept with the song; say so, and where a factory song's original is
      title: 'Press and hold: put this song back the way it was when you selected it (levels, key, drone, effects). '
        + 'Changes are saved with the song until then; Edit › ⋯ Song › Reset to factory restores a factory song.',
      testid: 'revert-song',
      onActivate: () => revertSong(),
    }),
  );
  revertBtn.setDisabled(true);
  const fadeLabel = h('span.fade-label', { text: 'Fade out' });
  const fadeBtn = btn('.btn-fade', fadeLabel, { title: 'Fade everything out over 6 s (⌘⇧F). Play any note to bring the sound back.', 'data-testid': 'fade-out' });
  const panicBtn = btn('.btn-panic', [h('span.panic-l', { text: 'PANIC' }), h('small.panic-k', { text: 'Esc' })], { title: 'All notes off and the click stops (Esc, ⌘.)', 'data-testid': 'panic', 'aria-label': 'Panic: all notes off' });
  // Lock: one press locks; unlocking needs a 600 ms press-and-hold (UX S1). round2-ui #5 lives in holdButton.
  const lockText = h('span.lock-text', { text: 'Lock' });
  const lockSub = h('span.lock-sub', { text: '' });
  const lockBtn = use(
    holdButton({
      content: [h('span.lock-l', {}, icon('lock', 18), lockText), lockSub],
      ms: HOLD_MS,
      requireHold: isLocked,
      className: 'lock-toggle',
      testid: 'perform-lock',
      holdText: 'keep holding… (0.6 s)',
      title: 'Perform lock: playing stays live (faders, ON tiles, chips, Space/Echo, wheel, Prev/Next, Fade out, '
        + 'PANIC, master volume, REC, Quick); the key, transpose and Revert need a hold; Edit, Settings, the drone '
        + 'sound and library changes are frozen. Hold to unlock.',
      onActivate: () => store.set('settings.performLock', !isLocked()),
    }),
  );
  const flash = (el) => {
    el.classList.remove('flash-action');
    void el.offsetWidth;
    el.classList.add('flash-action');
  };
  d.listen(fadeBtn, 'click', () => {
    controller.fadeOutAll();
    flash(fadeBtn);
    setFaded(true);
  });
  d.listen(panicBtn, 'click', () => {
    controller.panic();
    flash(panicBtn);
  });
  const bottom = h(
    'div.p-bottom',
    {},
    h('section.panel.p-keys', {}, rbars, piano.el),
    h('div.p-actions', {}, revertBtn.el, fadeBtn, panicBtn, lockBtn.el),
  );

  // ---------------------------------------------------------------- Quick sheet (over the header + setlist rows)
  const quick = use(
    quickSheet({
      anchor: ctx.quickButton || null,
      onTempo: (bpm) => setSong('tempo', bpm),
      onSwell: (s) => setSong('patch.swell.seconds', s),
      onTouch: (v) => !isLocked() && store.set('settings.velocitySens', v),
      onPedalReversed: (b) => !isLocked() && store.set('settings.pedalInvert', !!b),
      onRestartAudio: () => controller.restartAudio(),
      onSaveScene: (n) => {
        if (controller.scenes?.save(n)) ctx.toast?.(say('sceneSaved', { n: n + 1 }), 'ok', { ms: 3000 });
      },
      onResumeAudio: () =>
        (typeof controller.resumeAudio === 'function' ? controller.resumeAudio() : controller.restartAudio()),
      onAllSettings: () => {
        quick.close();
        ctx.openSettings?.();
      },
    }),
  );

  const perform = h('div.perform', {}, head, nav, main, bottom, quick.el);
  root.replaceChildren(perform);
  // compact layouts (< 1340 px wide): the notes card shares the drone column and is toggled from the song block
  const showNotes = (on) => {
    perform.classList.toggle('show-notes', on);
    notesBtn.setAttribute('aria-pressed', String(on));
    if (on) checkNotesOverflow();
  };
  // v11-polish FR-1: at ≤ 1340 px Notes is hidden until opened, and the Start here card lives in it, so a fresh
  // library at 1280×800 never saw the card and the first song change then marked it done. While the card is pending, Notes
  // opens by itself in a narrow window; closing the card (× or the first song change) closes that auto-opened Notes
  // again (a Notes the player opened stays open). The card only counts as read once it was on screen.
  let autoNotes = false;
  let startSeen = false;
  const narrowMq = typeof matchMedia === 'function' ? matchMedia('(max-width: 1340px)') : null;
  const autoOpenNotes = () => {
    if (!start.shown || !narrowMq?.matches || perform.classList.contains('show-notes')) return;
    autoNotes = true;
    showNotes(true);
  };
  function startGone() {
    if (!autoNotes) return;
    autoNotes = false;
    showNotes(false);
  }
  d.listen(notesBtn, 'click', () => {
    autoNotes = false;
    showNotes(!perform.classList.contains('show-notes'));
  });
  d.listen(notesClose, 'click', () => {
    autoNotes = false;
    showNotes(false);
  });
  if (narrowMq) d.listen(narrowMq, 'change', autoOpenNotes);
  if (typeof IntersectionObserver === 'function') {
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        startSeen = true;
        io.disconnect();
      }
    });
    if (start.shown) io.observe(start.el);
    d.add(() => io.disconnect());
  } else startSeen = true;

  const openQuick = (opts) => {
    if (quick.isOpen) return;
    renderQuick();
    // the sheet's arrow points at the top-bar Quick button
    const a = ctx.quickButton?.getBoundingClientRect();
    const p = perform.getBoundingClientRect();
    if (a && a.width) quick.el.style.setProperty('--qx', `${Math.max(12, Math.round(a.left + a.width / 2 - p.left - 14 - 7))}px`);
    quick.open(opts);
  };

  // ---------------------------------------------------------------- "Sing it in…" (KEY ▾)
  let keyPop = null;
  let closeKeyPop = null;
  function toggleKeyPop() {
    if (closeKeyPop) return closeKeyPop('api');
    const song = store.currentSong();
    if (!song) return;
    const sing = keyGrid({ label: 'The key the band hears', onSelect: (pc) => singItIn(pc) });
    sing.el.dataset.testid = 'sing-grid';
    const hears = h('b.kp-hears');
    const plays = h('span.kp-plays');
    const shift = h('b.kp-shift');
    const back = h('button.btn.kp-back', { type: 'button', 'data-testid': 'sing-back' });
    const hands = h('b.kp-hands');
    const el = h(
      'div.keypop',
      { role: 'group', 'aria-label': 'Sing it in', 'data-perform-overlay': '', 'data-testid': 'sing-it-in' },
      h('h3', { text: 'Sing it in…' }),
      h('p', {}, 'Tap the key the band will sing in. ', h('b', {}, 'Your hands stay in ', hands), '; the app shifts every sound.'),
      sing.el,
      h('div.kp-foot', {}, 'Band hears ', hears, ' · ', plays, ' · ', shift, back),
      h('div.kp-note', {}, 'Want to play in the new key yourself too? Use the key grid in ', h('b.kp-drone', { text: 'Key & drone' }), '.'),
    );
    // round4-perform P5: the popover's listeners live on their own disposer (released on close), not Perform's, which
    // kept every closed popover (≈52 nodes, 26 listeners) alive until the view unmounted
    const pd = disposer();
    pd.listen(back, 'click', () => {
      const s = store.currentSong();
      if (s) singItIn(s.playIn);
    });
    blurAfterPointer(back, pd);
    const render = () => {
      const s = store.currentSong();
      if (!s) return;
      sing.set({ pc: s.hearIn, minor: s.minor });
      for (const b of sing.el.querySelectorAll('.key-btn')) b.classList.toggle('hands', Number(b.dataset.pc) === s.playIn);
      const semis = transposeSemisOf(s);
      setText(hands, keyName(s.playIn, s.minor));
      setText(hears, keyName(s.hearIn, s.minor));
      setText(plays, `you play ${keyName(s.playIn, s.minor)}`);
      setText(shift, signed(semis));
      setText(back, `Back to ${keyName(s.playIn, s.minor)}`);
      back.disabled = semis === singOctave(s);
    };
    render();
    const kb = keyBtn.el.getBoundingClientRect();
    const pr = perform.getBoundingClientRect();
    el.style.left = `${Math.max(8, Math.round(kb.left - pr.left - 36))}px`;
    el.style.top = `${Math.round(kb.bottom - pr.top + 10)}px`;
    perform.append(el);
    keyBtn.el.classList.add('open');
    keyBtn.el.setAttribute('aria-expanded', 'true');
    keyPop = { el, render, sing };
    closeKeyPop = openOverlay({
      el,
      anchors: [keyBtn.el],
      swallow: true,
      group: 'key-pop',
      onClose: () => {
        pd.dispose();
        sing.destroy();
        el.remove();
        keyPop = null;
        closeKeyPop = null;
        keyBtn.el.classList.remove('open');
        keyBtn.el.setAttribute('aria-expanded', 'false');
      },
    });
  }
  d.add(() => closeKeyPop?.('api'));
  /** "Sing it in…": the band hears `pc`, the hands stay in Play-In (the existing transpose path). */
  function singItIn(pc) {
    const s = store.currentSong();
    if (!s) return;
    const delta = singItInShift(s.playIn, pc) + singOctave(s) - transposeSemisOf(s);
    if (delta) controller.transposeBy(delta);
  }
  /**
   * round4-perform P10: the octave the song was loaded with (the Revert snapshot's transposeOctave, in semitones),
   * kept by "Sing it in…" and "Back to". Not the live song's octave: Transpose +7 flips transposeOctave to 1
   * (hear −5, one octave up), and Back must still return to 0 there.
   */
  function singOctave(s) {
    const base = snap && snap.id === s.id ? snap.song : null;
    return 12 * (Number(base?.transposeOctave) || 0);
  }

  // ---------------------------------------------------------------- lock hint (key grid / Major-Minor)
  let lockHintTimer = null;
  function lockHint() {
    lockLine.classList.remove('hint');
    void lockLine.offsetWidth;
    lockLine.classList.add('hint');
    clearTimeout(lockHintTimer);
    lockHintTimer = setTimeout(() => lockLine.classList.remove('hint'), 1600);
  }
  d.add(() => clearTimeout(lockHintTimer));

  /** Setlist "gap" position (current entry removed; Next plays that index) or null (round2-ui #4). */
  const gapOf = (nb) => (nb && Number.isInteger(nb.gap) ? nb.gap : null);

  // ---------------------------------------------------------------- writes
  let shownId = null; // id of the song the view shows
  /** A song field. The frozen / hold rules are enforced by the controls (LOCK); this only needs a song. */
  // D26.1: a field the playing snapshot holds (a send, the Space / Echo, the drone's ON / sound / key) goes on top of
  // it (controller.scenes.take / adjust: heard, transient, kept by Save as scene), never into the song
  const sceneTake = (addr, value) => !!(controller.scenes?.take && controller.scenes.take(addr, value));
  function setSong(field, value) {
    if (!shownId) return false;
    const addr = `songs.${shownId}.${field}`;
    return sceneTake(addr, value) || store.set(addr, value);
  }
  function setSlot(i, field, value) {
    if (!shownId || !store.getSong(shownId)?.patch.slots[i]) return;
    const addr = `songs.${shownId}.patch.slots.${i}.${field}`;
    if (!sceneTake(addr, value)) store.set(addr, value);
  }
  /** Major / Minor: the playing snapshot's drone key first (D26.1). */
  function setSongMinor(minor) {
    const h0 = shownId ? liveOf(store.getSong(shownId)) : null;
    if (h0 && controller.scenes?.adjust?.('drone.key', { pc: h0.hearIn, minor: !!minor })) return true;
    return setSong('minor', !!minor);
  }
  function setSlotGain(i, v) {
    if (!sceneLevel(`slots.${i}.gain`, v)) setSlot(i, 'gain', v);
  }
  /**
   * v11-scenes: while a scene plays, Perform's level moves (faders, ON tiles, drone level) are live moves on top of
   * it (controller.scenes.adjust): heard at once, kept by "Save as scene", dropped at the next scene change. The
   * song's own levels stay as saved. @returns {boolean} true when the playing scene took it
   */
  function sceneLevel(path, value) {
    return !!(shownId && controller.scenes?.state().id === shownId && controller.scenes.adjust(path, value));
  }
  /** The song as it sounds: its playing scene on top (the faders and ON tiles show this). */
  const liveOf = (song) => (song && controller.scenes ? controller.scenes.view(song) : song);
  function setMuted(i, muted) {
    if (!shownId) return;
    const slot = liveOf(store.getSong(shownId))?.patch.slots[i];
    if (!slot) return;
    // first-class mute (shell fixes §1 migrates the old gain 0 + mutedGain convention; round2-ui #9 dropped the
    // write fallback — a refused set means a read-only store, where the fallback writes were refused too)
    if (slotMuteState(slot).muted !== muted && !sceneLevel(`slots.${i}.muted`, muted)) {
      store.set(`songs.${shownId}.patch.slots.${i}.muted`, muted);
    }
    renderSlots(liveOf(store.getSong(shownId))); // a refused write puts the tile back
  }
  /** Drone ON tile: off ↔ the last source (this session), else the snapshot's source, else Synth (round-3 fix 5). */
  function setDroneOn(on) {
    const s = shownId && liveOf(store.getSong(shownId)); // D26.1: the drone as it plays
    if (!s) return;
    if (!on) {
      if (s.drone.mode !== 'off') lastDroneSource = s.drone.mode;
      setSong('drone.mode', 'off');
    } else if (s.drone.mode === 'off') {
      setSong('drone.mode', lastDroneSource || droneOnMode(snap && snap.id === s.id ? snap.song : s));
    }
    renderSong(store.get());
  }
  /** Key grid: the key the band hears. Keeps the current transpose amount (Play-In moves with it). */
  function setSongKey(pc) {
    if (!shownId) return;
    const s = store.getSong(shownId);
    if (!s) return;
    const semis = transposeSemis(s.playIn, s.hearIn);
    if (liveOf(s).hearIn === mod12(pc)) return;
    if (controller.scenes?.adjust?.('drone.key', { pc: mod12(pc) })) return; // D26.1: the playing snapshot's key
    store.set(`songs.${shownId}.hearIn`, mod12(pc));
    store.set(`songs.${shownId}.playIn`, mod12(pc - semis));
  }
  function applyPreset(list, id) {
    const p = list.find((x) => x.id === id);
    if (!p || !shownId) return;
    for (const [path, v] of Object.entries(p.params)) {
      if (!isValidPath(path)) continue; // e.g. an EQ/comp param this build doesn't have
      const target = path.startsWith('master.') ? `songs.${shownId}.patch.fx.master.${path.slice(7)}` : `songs.${shownId}.patch.${path}`;
      if (!sceneTake(target, v)) store.set(target, v); // D26.1: a snapshot's Space / Echo first
    }
  }
  /** Header chip → preset; "Song's own" writes back only that effect from the Revert snapshot (H implementation §2). */
  function pickFx(unit, id) {
    if (!shownId) return;
    if (id === SONG_OWN) {
      const own = snap && snap.id === shownId ? snap.song.patch?.fx?.[unit] : null;
      const addr = `songs.${shownId}.patch.fx.${unit}`;
      if (own && !sceneTake(addr, JSON.parse(JSON.stringify(own)))) store.set(addr, JSON.parse(JSON.stringify(own)));
    } else if (id.startsWith('vibe:')) applyPreset(VIBE_PRESETS, id.slice(5));
    else applyPreset(unit === 'reverb' ? SPACE_PRESETS : ECHO_PRESETS, id);
    renderPresets(store.getSong(shownId)); // a no-op write (same values) still re-syncs the row
  }

  // "Revert to saved": the song as it was when it was selected (or when Edit was left)
  let snap = null; // {id, song, json}
  // REMOTE-FULL §4.8 (R5; round 5 follow-up): as the v6 Perform, say when the Revert snapshot changes, so main.js's
  // ctx.macBaseline (what remote-host advertises as ctl.baseline) follows this Perform too: H-v2 is the Mac's default
  const noteBaseline = () => {
    try {
      ctx.onBaselineChange?.();
    } catch (err) {
      console.warn('[perform] onBaselineChange failed', err);
    }
  };
  const takeSnapshot = (song) => {
    snap = song ? { id: song.id, song, json: savedJSON(song) } : null;
    noteBaseline();
  };
  // skeptic UI6-small F4 (UI6-U1 review O4): a Perform swapped in by the v6 switch (main.js swapPerform) keeps the
  // one it replaces' Revert snapshot, so a flip from Settings never makes unsaved changes the new baseline
  if (ctx.carrySnapshot) takeSnapshot(ctx.carrySnapshot);
  /** @returns {boolean} reverted (remote-host's `act revert` acks `failed` on false) */
  function revertSong() {
    if (!snap || !shownId || snap.id !== shownId) return false;
    const s = snap.song;
    const cur = store.getSong(shownId);
    if (!cur) return false;
    for (const k of SAVED_FIELDS) {
      if (JSON.stringify(cur[k]) !== JSON.stringify(s[k])) store.set(`songs.${shownId}.${k}`, s[k]);
    }
    if (controller.scenes?.state().n !== null) controller.scenes?.go(null); // v11-scenes: the song's own levels
    ctx.toast?.(`“${s.name}” is back to how it was when you selected it.`, 'ok', { ms: 3000 });
    return true;
  }

  // ---------------------------------------------------------------- reads
  let instNames = new Map();
  let instGroups = new Map();
  const refreshNames = () => {
    try {
      const list = engine?.listInstruments?.() || [];
      instNames = new Map(list.map((x) => [`${x.ref.type}:${x.ref.id}`, x.name]));
      instGroups = new Map(list.map((x) => [`${x.ref.type}:${x.ref.id}`, groupOf(x)]));
    } catch {
      instNames = new Map();
      instGroups = new Map();
    }
  };
  refreshNames();
  const instName = (ref) => (ref ? stageName(instNames.get(`${ref.type}:${ref.id}`) || humanize(ref.id), ref) : '—');

  let status = controller.status || {};
  let padsInfo = null;
  let bendValue = 0;
  let lastView = store.get().settings.view;
  let changed = new Set();
  const seen = { expr: false, vol: false };
  const wheelNow = () => {
    try {
      return engine?.wheelValues?.() || { mod: 1, expr: 1, vol: 1 };
    } catch {
      return { mod: 1, expr: 1, vol: 1 };
    }
  };

  function renderSong(state) {
    const st = state.settings;
    const song = state.songs[st.currentSongId] || null;
    const newId = song ? song.id : null;
    if (newId !== shownId) {
      // round2-ui #2: a hand still on a fader when the song changes (MIDI Next / program change) must not carry
      // the drag into the new song; drop it before the faders show the new song's levels.
      for (const S of slots) S.fader.cancelDrag?.();
      droneGain.cancelDrag?.();
      brightness.cancelDrag?.();
      movement.cancelDrag?.();
      for (const S of slots) for (const c of [S.space, S.echo, S.octave]) c.close();
      closeKeyPop?.('api');
      lastDroneSource = null;
    }
    shownId = newId;
    const locked = !!st.performLock;
    // round2-ui #8: the snapshot follows the controller's *commit* ('songSelected'), not the store's selection
    // request, so a refused/failed load keeps the applied song's snapshot. Leaving Edit makes the edits the baseline.
    if (!song) {
      if (snap) takeSnapshot(null);
    } else if (!snap || (st.view === 'perform' && lastView === 'edit')) takeSnapshot(song);
    lastView = st.view;
    if (st.view !== 'perform') quick.close();
    changed = song && snap && snap.id === song.id ? changedPaths(song, snap.song) : new Set();
    // head
    // round4-perform P13: re-fit only when the name changes (and from the ResizeObserver), not on every store write:
    // fitName forces a layout, and renderSong runs on each fader tick
    const nameText = song ? song.name : 'No song';
    if (songName.textContent !== nameText) {
      setText(songName, nameText);
      fitName.push();
    }
    songName.title = song ? song.name : '';
    if (song) {
      setText(songKey, keyName(song.hearIn, song.minor));
      const semis = transposeSemisOf(song);
      const transposed = semis !== 0;
      const play = keyName(song.playIn, song.minor);
      const oct = song.transposeOctave ? ` · oct ${signed(song.transposeOctave)}` : '';
      songPlayIn.hidden = !transposed;
      songBpm.hidden = transposed;
      if (transposed) songPlayIn.replaceChildren(h('span.pl-cap', { text: 'you play ' }), `${play}${oct}`);
      setText(songBpm, `you play ${play}${song.tempo ? ` · ${Math.round(song.tempo)} BPM` : ''}`);
      setText(tVal, signed(semis));
      tVal.dataset.len = String(signed(semis).length); // hardware-fixes 2b: "−18" steps the size down (styles.css)
      tVal.classList.toggle('shift', transposed);
    } else {
      setText(songKey, '');
      songPlayIn.hidden = true;
      setText(songBpm, '');
      setText(tVal, '0');
      tVal.dataset.len = '1';
      tVal.classList.remove('shift');
    }
    renderClick(); // v11-metronome: the chip's tempo number
    keyBtn.setDisabled(!song);
    tDown.setDisabled(!song);
    tUp.setDisabled(!song);
    for (const b of [keyBtn, tDown, tUp, lockBtn]) b.refresh();
    keyPop?.render();
    // setlist
    const ids = store.navIds();
    setlist.set({
      songs: ids.map((id) => {
        const s = state.songs[id];
        return { id, name: s ? s.name : '?', key: s ? keyName(s.hearIn, s.minor) : '' };
      }),
      currentId: st.currentSongId,
      currentIndex: store.currentIndex(),
      gap: gapOf(store.neighbors()),
      loadingId: status.loading ? status.songId : null,
      reorderable: !locked,
      states: chipStates(ids),
    });
    const nb = store.neighbors();
    prevBtn.disabled = !nb.prev;
    // v11-polish: Daylight's "Start of set" on the first song (Classic keeps "◀ Prev", greyed)
    setText(prevBtn, nb.prev ? '◀ Prev' : say('prevStart'));
    atSetEnd = !nb.next && !!st.currentSetlistId && ids.length > 1;
    renderGo(state);
    // strips (v11-scenes: levels and ON tiles as they sound, the playing scene on top)
    perform.classList.toggle('chips-2', st.performChips === 2);
    const live = liveOf(song);
    renderSlots(live);
    renderScenes();
    // drone
    if (song) {
      const dr = live.drone; // D26.1: the drone's ON / sound / key as they play (a snapshot may hold them)
      const on = dr.mode !== 'off';
      droneTile.set(on);
      droneMode.set(on ? dr.mode : lastDroneSource || droneOnMode(snap && snap.id === song.id ? snap.song : song));
      grid.set({ pc: live.hearIn, minor: live.minor });
      quality.set(!!live.minor);
      droneGain.set(live.drone.gain);
      brightness.set(Number.isFinite(dr.brightness) ? dr.brightness : 0.5);
      movement.set(Number.isFinite(dr.movement) ? dr.movement : 0.3);
      follow.set(dr.chordFollow);
      follow.el.hidden = dr.mode !== 'synth';
      cont.set(dr.continueAcrossSongs);
      droneEl.classList.toggle('off', !on);
    }
    droneTile.setDisabled(!song);
    droneMode.setDisabled(locked || !song);
    grid.setDisabled(!song);
    quality.setDisabled(!song);
    droneGain.setDisabled(!song);
    brightness.setDisabled(locked || !song);
    movement.setDisabled(locked || !song);
    follow.setDisabled(locked);
    cont.setDisabled(locked);
    droneEl.classList.toggle('locked', locked);
    renderDroneReadout();
    renderAudible();
    renderPads(state);
    renderPresets(song);
    spaceRow.setDisabled(!song);
    echoRow.setDisabled(!song);
    renderRevert(song);
    wheel.set({ target: song ? wheelTargetLabel(song.patch.modWheel?.target) : '', bendMode: song?.patch.bend?.mode });
    renderWheel();
    // notes
    const notes = song && song.notes ? song.notes : '';
    notesText.classList.toggle('empty', !notes);
    notesBtn.classList.toggle('has-notes', !!notes);
    setText(notesText, notes || say('notesEmpty'));
    checkNotesOverflow();
    // lock
    renderLock(locked);
    root.classList.toggle('locked', locked);
    perform.classList.toggle('locked', locked);
    renderQuick();
  }

  /** Lane S: each nav entry's {load, cued} from the controller (D6 load states); null without the cue API. */
  function chipStates(ids) {
    if (typeof controller.songState !== 'function') return null;
    return ids.map((id, i) => controller.songState(id, i) || null);
  }
  const LOAD_TEXT = { ready: 'Ready', loading: 'Loading…', cold: 'Not loaded', playing: '' };
  /**
   * Lane S: the GO control. A GO under way names its song ("goes when ready" while its samples load); a cue shows
   * "Go" + the cued song + its load state; otherwise it is 1.x's Next (the next song after the one you hear).
   */
  function renderGo(state = store.get()) {
    const g = status.go || null;
    const t = g ? { id: g.id, index: g.index, cued: true }
      : typeof controller.goTarget === 'function' ? controller.goTarget()
        : (() => {
          const n = store.neighbors().next;
          return n ? { ...n, cued: false } : null;
        })();
    const ts = t ? state.songs[t.id] : null;
    const ss = ts && typeof controller.songState === 'function' ? controller.songState(t.id, t.index) : null;
    const mode = g ? 'going' : ts && t.cued ? 'cued' : 'next';
    nextBtn.classList.toggle('cued', mode === 'cued');
    nextBtn.classList.toggle('going', mode === 'going');
    nextBtn.dataset.mode = mode;
    if (ss) nextBtn.dataset.load = ss.load;
    else delete nextBtn.dataset.load;
    clearCueBtn.hidden = !status.cue;
    goBox.classList.toggle('has-cue', !!status.cue);
    nextBtn.disabled = !ts;
    setText(nextCap, mode === 'next' ? say('nextCap') : 'Go');
    const loadText = mode === 'going' ? (g.waiting ? 'Loading… goes when ready' : 'Switching…')
      : ss ? LOAD_TEXT[ss.load] || '' : '';
    setText(goLoad, loadText);
    if (ts) {
      const k = keyName(ts.hearIn, ts.minor);
      nextName.replaceChildren(`${ts.name} · `, h('em', { text: k }));
      nextBtn.title = `${ts.name} · ${k}${loadText ? ` · ${loadText}` : ''}`;
      const what = mode === 'next' ? 'Next song' : mode === 'cued' ? 'Go to cued song' : 'Going to';
      nextBtn.setAttribute('aria-label', `${what}: ${ts.name}, key ${k}${loadText ? `. ${loadText}` : ''}`);
    } else {
      setText(nextName, 'End of set');
      nextBtn.title = '';
      nextBtn.setAttribute('aria-label', 'Next song (end of set)');
    }
  }
  /** Lane S: chips + GO only (status / cue / load changes), without the whole renderSong. */
  function renderCue() {
    const st = store.get();
    setlist.set({ states: chipStates(store.navIds()) });
    renderGo(st);
    pollLoads();
  }
  // Lane S: the engine has no per-song "decoded" event, so the chips' load states are re-read every 500 ms while the
  // set is still loading or a cue / GO warms a song, and not at all once everything is ready (idle-cpu-ui)
  let loadPoll = null;
  function pollLoads() {
    const states = chipStates(store.navIds()) || [];
    const busy = !!status.go || states.some((x) => x && x.load === 'loading')
      || (!status.ready && states.some((x) => x && x.load === 'cold'));
    if (busy && !loadPoll) loadPoll = setInterval(renderCue, 500);
    else if (!busy && loadPoll) {
      clearInterval(loadPoll);
      loadPoll = null;
    }
  }
  d.add(() => {
    if (loadPoll) clearInterval(loadPoll);
    loadPoll = null;
  });

  function renderLock(locked) {
    lockBtn.el.classList.toggle('on', locked);
    lockBtn.el.setAttribute('aria-pressed', String(locked));
    lockBtn.el.setAttribute('aria-label', locked ? 'Perform lock is on. Press and hold to unlock.' : 'Lock Perform view');
    setText(lockText, locked ? 'Locked' : 'Lock');
    setText(lockSub, locked ? 'playing stays live · hold to unlock' : '');
  }

  function renderRevert(song = store.currentSong()) {
    const same = !song || !snap || snap.id !== song.id || savedJSON(song) === snap.json;
    const n = changeCount(changed);
    revertBtn.setDisabled(same);
    revertBtn.el.classList.toggle('none', n === 0);
    // faders and mutes carry no dot and aren't counted (concept §2, round-3 fix 2); Revert still restores them
    setText(revertCount, same ? say('revertNone') : n ? `${n} changed` : 'levels only');
    revertBtn.el.dataset.count = String(same ? 0 : n);
  }

  function renderPresets(song) {
    const base = song && snap && snap.id === song.id ? snap.song : null;
    // Space gets "Song's own" only when the song was loaded with a room that is no preset (Echo always has it)
    const own = !!base && !matchPreset(SPACE_PRESETS, (p) => songFxValue(base, p));
    spaceHasOwn = own;
    if (spaceOwnChip) spaceOwnChip.hidden = !own;
    for (const [row, unit, list] of [
      [spaceRow, 'reverb', SPACE_PRESETS],
      [echoRow, 'delay', ECHO_PRESETS],
    ]) {
      if (!song) {
        row.set(null);
        row.setChanged(false);
        continue;
      }
      const heard = liveOf(song); // D26.1: the Space / Echo as they play (a snapshot may hold them)
      const m = matchPreset(list, (p) => songFxValue(heard, p));
      const baseM = base ? matchPreset(list, (p) => songFxValue(base, p)) : null;
      const asSaved = !!base && sameValue(heard.patch.fx?.[unit], base.patch.fx?.[unit]);
      const hasOwn = unit === 'delay' || spaceHasOwn;
      row.set(hasOwn && asSaved && !baseM ? SONG_OWN : m ? m.id : null);
      row.setChanged(hasChange(changed, `patch.fx.${unit}`));
    }
  }

  const notesRaf = rafCoalesce(() => notesText.classList.toggle('overflowing', notesText.scrollHeight > notesText.clientHeight + 4));
  d.add(() => notesRaf.cancel());
  function checkNotesOverflow() {
    notesRaf.push();
  }
  function setWheelBadge(S, f) {
    if (S.badge.hidden !== (f === null)) S.badge.hidden = f === null; // performance #3: per frame; write a change only
    if (f !== null) setText(S.badgeVal, `${Math.round(f * 100)}%`);
  }
  // polish-2A (ux-round2 L1): the CSS size (clamp by row height) is the cap; a name wider than its column steps down to
  // 70 % of it before it ellipsizes, so "Sunday Pad + Piano" stays whole at 1280 wide. Runs on a rename and a resize.
  const fitName = rafCoalesce(() => {
    if (!songName.isConnected || songName.closest('[hidden]')) return;
    songName.style.fontSize = '';
    const max = parseFloat(getComputedStyle(songName).fontSize) || 40;
    const min = Math.round(max * 0.7);
    let fs = max;
    while (songName.scrollWidth > songName.clientWidth + 1 && fs > min) {
      fs -= 1;
      songName.style.fontSize = `${fs}px`;
    }
  });
  d.add(() => fitName.cancel());
  // v11-polish (theme-ember deferred #8, chord auto-fit): the data-len steps are the CSS cap; a name still wider
  // than the card (a wide theme face: "Cadd9" in Nunito, "F#m7b5" anywhere) steps down to 60 % before it would
  // ellipsize. Measured only when the shown name changes or the card resizes, at most once a frame.
  const chordName = chord.el.querySelector('.chord-name');
  let chordFitKey = '';
  const fitChord = rafCoalesce(() => {
    if (!chordName || !chordName.isConnected || chordName.closest('[hidden]')) return;
    chordName.style.fontSize = '';
    if (chordName.scrollWidth <= chordName.clientWidth + 1) return;
    const max = parseFloat(getComputedStyle(chordName).fontSize) || 46;
    const min = Math.round(max * 0.6);
    let fs = max;
    while (chordName.scrollWidth > chordName.clientWidth + 1 && fs > min) {
      fs = Math.max(min, fs - 2);
      chordName.style.fontSize = `${fs}px`;
    }
  });
  d.add(() => fitChord.cancel());
  const refitChord = () => {
    const k = `${chordName?.textContent}|${chord.el.dataset.len || ''}`;
    if (k === chordFitKey) return;
    chordFitKey = k;
    fitChord.push();
  };
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => fitName.push());
    ro.observe(songBlock);
    d.add(() => ro.disconnect());
    const rc = new ResizeObserver(() => fitChord.push());
    rc.observe(chord.el);
    d.add(() => rc.disconnect());
  }

  function renderSlots(song) {
    const w = wheelNow();
    const base = song && snap && snap.id === song.id ? snap.song : null;
    const spaceName = song ? matchPreset(SPACE_PRESETS, (p) => songFxValue(song, p))?.name : null;
    let bar = 0;
    const n = layoutStrips(song);
    for (let i = 0; i < slots.length; i++) {
      const S = slots[i];
      const rb = rangeBars[i];
      if (i >= n) {
        S.el.hidden = true; // UIA: a slot this song does not have
        S.gain = null;
        rb.hidden = true;
        continue;
      }
      S.el.hidden = false;
      const slot = song ? song.patch.slots[i] : null;
      const empty = !slot;
      S.el.classList.toggle('empty', empty);
      S.empty.hidden = !empty;
      S.fader.setDisabled(empty);
      for (const c of [S.space, S.echo, S.octave, S.sustain]) c.setDisabled(empty);
      S.tile.setDisabled(empty);
      if (empty) {
        setText(S.inst, 'Empty');
        S.inst.title = 'Empty slot (add an instrument in Edit)';
        setWheelBadge(S, null);
        S.el.classList.remove('muted');
        S.tile.set(true);
        S.gain = null;
        rb.hidden = true;
        continue;
      }
      const key = `${slot.instrument.type}:${slot.instrument.id}`;
      const name = instName(slot.instrument);
      setText(S.inst, name);
      S.inst.title = instNames.get(key) || name;
      const ic = GROUP_ICON[instGroups.get(key)] || 'wave';
      if (S.instIcon.dataset.icon !== ic) {
        S.instIcon.dataset.icon = ic;
        S.instIcon.replaceChildren(icon(ic, 20));
      }
      const { muted, level } = slotMuteState(slot);
      S.gain = level;
      S.muted = muted;
      S.fader.set(level);
      S.fader.setMuted(muted);
      S.el.classList.toggle('muted', muted);
      S.tile.set(!muted);
      const f = slotWheelFactor(song.patch, i, w);
      S.fader.setIndicator(f === null || muted ? null : level * f);
      setWheelBadge(S, f);
      // chips (+ the white dot = changed since loaded; "as loaded" in the step panel)
      const P = `patch.slots.${i}`;
      const sends = slot.sends || {};
      const bs = base?.patch.slots[i] || null;
      S.space.set(Number(sends.reverb) || 0);
      S.echo.set(Number(sends.delay) || 0);
      S.octave.set(Number(slot.octave) || 0);
      S.sustain.set(slot.sustain !== false);
      S.space.setLoaded(bs ? Number(bs.sends?.reverb) || 0 : undefined);
      S.echo.setLoaded(bs ? Number(bs.sends?.delay) || 0 : undefined);
      S.octave.setLoaded(bs ? Number(bs.octave) || 0 : undefined);
      S.sustain.setLoaded(bs ? bs.sustain !== false : undefined);
      S.space.setChanged(hasChange(changed, `${P}.sends.reverb`));
      S.echo.setChanged(hasChange(changed, `${P}.sends.delay`));
      S.octave.setChanged(hasChange(changed, `${P}.octave`));
      S.sustain.setChanged(hasChange(changed, `${P}.sustain`));
      S.space.setHint(`how much goes into the Space${spaceName ? ` (${spaceName})` : ''}`);
      // tag line: wheel + Chorus (changed in Edit); 2-chip mode adds Octave / Sustain badges when not normal
      const chorus = Number(sends.chorus) || 0;
      S.chorusBadge.hidden = !(chorus > 0.0005);
      setText(S.chorusBadge, `Chorus ${Math.round(chorus * 100)}%`);
      const oct = Number(slot.octave) || 0;
      S.octBadge.hidden = oct === 0;
      setText(S.octBadge.lastChild, `Oct ${signed(oct)}`);
      S.octBadge.firstChild.hidden = !hasChange(changed, `${P}.octave`);
      S.susBadge.hidden = slot.sustain !== false;
      // range bar
      const lo = Math.max(PIANO_FROM, Number.isFinite(slot.lowNote) ? slot.lowNote : 0);
      const hi = Math.min(PIANO_TO, Number.isFinite(slot.highNote) ? slot.highNote : 127);
      const a = layout.get(lo);
      const b = layout.get(hi);
      rb.hidden = !(a && b && hi >= lo);
      if (!rb.hidden) {
        rb.style.left = `${a.left.toFixed(2)}%`;
        rb.style.width = `${(b.left + b.width - a.left).toFixed(2)}%`;
        rb.style.setProperty('--row', String(bar));
        rb.classList.toggle('off', muted);
        rb.classList.toggle('open-l', (slot.lowNote ?? 0) < PIANO_FROM);
        rb.classList.toggle('open-r', (slot.highNote ?? 127) > PIANO_TO);
        bar += 1;
      }
    }
    // UIA: more than four bars share the strip's height (four rows of 6 px as before up to four)
    rbars.classList.toggle('dense', bar > SLOT_COUNT);
    if (bar > SLOT_COUNT) rbars.style.setProperty('--rstep', `${(23 / bar).toFixed(2)}px`);
    else rbars.style.removeProperty('--rstep');
    rbBadges?.update();
  }

  /**
   * UIA: build / show the strips for the song's slot count; > 4 → the scrolling row; the silent-strip note on an
   * engine that plays fewer slots than the song has. A song switch starts the row at its first strip.
   * @returns {number} strips shown
   */
  let stripsFor = null;
  function layoutStrips(song) {
    const n = song ? Math.min(MAX_SLOTS, song.patch.slots.length) : SLOT_COUNT;
    ensureStrips(n);
    const scroll = n > SLOT_COUNT;
    slotsEl.classList.toggle('scroll', scroll);
    if (scroll) slotsEl.tabIndex = 0;
    else slotsEl.removeAttribute('tabindex');
    slotsEl.setAttribute('aria-label', scroll ? `Instrument slots (${n}; scroll sideways for more)` : 'Instrument slots');
    const playable = typeof controller.engineSlots === 'function' ? controller.engineSlots() : SLOT_COUNT;
    const silent = n > playable;
    silentNote.hidden = !silent;
    if (silent && silentNote.nextSibling !== slots[playable].el) slotsEl.insertBefore(silentNote, slots[playable].el);
    for (let i = 0; i < slots.length; i++) {
      const off = i >= playable && i < n;
      slots[i].el.classList.toggle('silent', off);
      if (off) slots[i].el.title = SILENT_NOTE;
      else slots[i].el.removeAttribute('title');
    }
    const key = song ? song.id : null;
    if (key !== stripsFor) {
      stripsFor = key;
      if (slotsEl.scrollLeft) slotsEl.scrollLeft = 0;
    }
    edges.push();
    return n;
  }

  function renderWheel() {
    const w = wheelNow();
    wheel.set({ value: w.mod, swelling: !!w.swelling, expr: seen.expr ? w.expr : null, vol: seen.vol ? w.vol : null });
    const song = store.currentSong();
    if (song) {
      for (let i = 0; i < slots.length; i++) {
        const S = slots[i];
        if (S.gain === null) continue;
        const f = slotWheelFactor(song.patch, i, w);
        S.fader.setIndicator(f === null || S.muted ? null : S.gain * f);
        setWheelBadge(S, f);
      }
    }
  }
  const wheelRaf = rafCoalesce(renderWheel);
  d.add(() => wheelRaf.cancel());

  /**
   * "Eb major · −9.1 dB" from what the engine actually plays; "Drone off" when silent. The tile shows the key.
   * idle-cpu-ui: called by the 150 ms runtime tick, so it first compares its inputs with the last render and returns
   * without building strings or touching the DOM when nothing changed (the Mac profile's 6 layouts/s with the drone
   * on). The readout cell is visually hidden and contained (styles.css), so a text change never lays out anything else.
   */
  let droneSig = null;
  function renderDroneReadout() {
    const song = store.currentSong();
    let mode = song ? song.drone.mode : null;
    let key = song ? { pc: song.hearIn, minor: !!song.minor } : null;
    if (song) {
      try {
        const dr = engine?.drone;
        if (dr?.cfg?.mode) mode = dr.cfg.mode;
        if (dr?.key && Number.isInteger(dr.key.pc)) key = { pc: dr.key.pc, minor: !!dr.key.minor };
      } catch {
        /* engine not started */
      }
    }
    const sig = song ? `${song.id}|${song.drone.mode}|${song.hearIn}|${song.minor}|${song.drone.gain}|${mode}|${key.pc}|`
      + `${key.minor}|${padsInfo ? padsInfo.count : '-'}` : '';
    if (sig === droneSig) return;
    droneSig = sig;
    let text = '';
    let sub = '';
    if (song) {
      const kn = `${keyName(key.pc, key.minor).replace(/m$/, '')} ${key.minor ? 'minor' : 'major'}`;
      sub = song.drone.mode === 'off' ? `${keyName(song.hearIn, song.minor).replace(/m$/, '')} ${song.minor ? 'minor' : 'major'}` : kn;
      if (mode === 'off') text = 'Drone off';
      else {
        const pads = mode === 'files' ? (padsInfo && padsInfo.count > 0 ? ' · My Pads' : ' · synth (no pads)') : '';
        text = `${kn} · ${formatValue('drone.gain', song.drone.gain)}${pads}`;
      }
    }
    setText(droneReadout, text);
    if (droneTile.el.querySelector('.ot-sub')?.textContent !== sub) droneTile.setSub(sub);
  }

  function renderPads(state) {
    const st = state.settings;
    const song = state.songs[st.currentSongId];
    const mode = song?.drone.mode;
    const locked = !!st.performLock;
    if (padsInfo && padsInfo.total > 0) {
      setText(padText, `My Pads: ${padsInfo.count} key${padsInfo.count === 1 ? '' : 's'} from ${padsInfo.total} file${padsInfo.total === 1 ? '' : 's'}`);
      setText(padBtn, shellPads(ctx.rig) && st.padFolder ? 'Rescan' : 'Change…');
    } else if (st.padFolder) {
      setText(padText, mode === 'files' ? 'Pad folder not connected — using the synth drone' : 'Pad folder chosen (not loaded yet)');
      setText(padBtn, 'Pad folder…');
    } else {
      setText(padText, mode === 'files' ? 'No pad folder — using the synth drone' : say('padsNone'));
      setText(padBtn, 'Choose folder…');
    }
    padStatus.classList.toggle('attention', mode === 'files' && !(padsInfo && padsInfo.count > 0));
    padBtn.disabled = locked && !(shellPads(ctx.rig) && padsInfo && padsInfo.total > 0);
  }

  /** v11-scenes: the scene numbers (hidden until the song has a scene). */
  function renderScenes() {
    const sc = controller.scenes?.state() || { count: 0 };
    const count = sc.id && sc.id === shownId ? sc.count : 0;
    sceneDots.hidden = !count;
    if (!count) return;
    if (sceneDots.childElementCount !== count + 1) {
      sceneDots.replaceChildren(h('span.song-key-cap', { text: 'Scene' }));
      for (let n = 0; n < count; n++) {
        sceneDots.append(h('button.scene-dot', { type: 'button', 'data-n': String(n), 'data-testid': `scene-${n + 1}`,
          text: String(n + 1) }));
      }
    }
    sceneDots.setAttribute('aria-label', sc.n === null ? say('sceneOwn') : say('sceneLabel', { n: sc.n + 1 }));
    for (const b of sceneDots.querySelectorAll('button')) {
      const n = Number(b.dataset.n);
      b.classList.toggle('on', n === sc.n);
      b.setAttribute('aria-pressed', String(n === sc.n));
      b.title = n === sc.n ? say('sceneBack') : say('sceneLabel', { n: n + 1 });
    }
  }

  function renderQuick() {
    const state = store.get();
    const st = state.settings;
    const song = state.songs[st.currentSongId] || null;
    const dl = song?.patch.fx?.delay;
    const a = status.audio;
    const sc = controller.scenes?.state();
    quick.set({
      // v11-scenes: Save as scene 1..count+1 (≤ 3) for the playing song
      scenes: sc && song && sc.id === song.id ? { count: sc.count, n: sc.n, max: controller.scenes.max } : null,
      songName: song ? song.name : '',
      tempo: song?.tempo ?? null,
      swell: song?.patch.swell?.seconds ?? 8,
      touch: st.velocitySens,
      pedalReversed: !!st.pedalInvert,
      pedal: pedalDown,
      // round4-perform P3: the same state the top bar shows (Paused / Muted are not "Sound OK")
      sound: status.instance === 'secondary' ? 'muted' : a === 'suspended' ? 'paused'
        : a === 'stalled' || a === 'restarting' ? a : 'ok',
      latencyMs: Number(status.latencyMs) || null,
      outputDeviceId: st.outputDeviceId || 'default', // hardware-fixes: the latency hint is dismissed per device
      locked: !!st.performLock,
      audio: a, // lowres2: 'asleep' → This Mac's caption says how to wake it
      echoSynced: !dl || !(Number(dl.returnGain) > 0) ? null : dl.sync && dl.sync !== 'off',
    });
  }

  // ---------------------------------------------------------------- runtime lamps (pedal, faded, drone)
  let faded = false;
  let pedalDown = false;
  let pedalSince = 0;
  let atSetEnd = false; // the current song is the last of a setlist (renderSong)
  function setFaded(on) {
    faded = !!on;
    fadedChip.hidden = !faded;
    fadeBtn.classList.toggle('faded', faded);
    // v11-polish (Sanctuary §6.4, Ember §6.5, Studio §5): faded on the set's last song is the set's end, in the
    // voices that have that line (Classic and Daylight keep the plain faded chip)
    const end = faded && atSetEnd ? say('setEnd') : null;
    setText(fadedChip, end || say('fadedChip'));
    fadedChip.classList.toggle('set-end', !!end);
    setText(fadeLabel, faded ? say('fadedButton') : 'Fade out');
  }
  function readRuntime() {
    let p = false;
    let f = faded;
    try {
      p = !!engine?.pedal;
      const rs = typeof engine?.getRuntimeState === 'function' ? engine.getRuntimeState() : null;
      f = rs ? !!rs.faded : !!engine?._fade;
    } catch {
      /* engine not started */
    }
    const t = performance.now();
    if (p !== pedalDown) {
      pedalDown = p;
      pedalSince = t;
      // v11-polish (ux-round2 L4 / #9): the pedal shows on every strip it holds, not only as the wheel's 10 px dot
      perform.classList.toggle('pedal-down', p);
      if (quick.isOpen) quick.set({ pedal: p });
    }
    wheel.set({ pedal: pedalDown, pedalStuck: pedalDown && t - pedalSince > PEDAL_STUCK_MS });
    if (f !== faded) setFaded(f);
    renderDroneReadout();
    renderAudible();
  }
  /**
   * v11-polish (theme-sanctuary deferred #5): `.p-drone.audible` while the drone can actually be heard: on, its
   * level above −∞ and not faded out. Sanctuary's / Nave's lancet window lights on this, not on drone.mode (a Faded
   * or −∞ drone used to show it lit). One class write per change, from the runtime tick.
   */
  let audible = null;
  function renderAudible() {
    const song = liveOf(store.currentSong()); // v11-review-fixes R-6: the playing scene's drone level
    let mode = song ? song.drone.mode : 'off';
    try {
      if (song && engine?.drone?.cfg?.mode) mode = engine.drone.cfg.mode;
    } catch {
      /* engine not started */
    }
    const a = !!song && mode !== 'off' && Number(song.drone.gain) > 0.0005 && !faded;
    if (a === audible) return;
    audible = a;
    droneEl.classList.toggle('audible', a);
  }
  // round2-ui #10: no polling while Perform is hidden (Edit); showing it again catches up within one tick.
  // idle-cpu-ui: under <html data-low-resource> or a hidden window the pedal / wheel / faded lamps poll at 1 Hz (the
  // CC64 listener below still lights the pedal lamp at once); the period is re-read every tick, so no reload.
  const RUNTIME_MS = 150;
  const RUNTIME_LOW_MS = 1000;
  let runtimeTimer = 0;
  const runtimeTick = () => {
    if (!root.hidden) readRuntime();
    const de = document.documentElement;
    const low = de.hasAttribute('data-low-resource') || de.hasAttribute('data-window-hidden');
    runtimeTimer = setTimeout(runtimeTick, low ? RUNTIME_LOW_MS : RUNTIME_MS);
  };
  runtimeTimer = setTimeout(runtimeTick, RUNTIME_MS);
  d.add(() => clearTimeout(runtimeTimer));

  /**
   * v11-polish: the part a held key sounds on (the first unmuted slot whose range holds it; -1 none), for the
   * on-screen keys' `data-part` (components/keys.js). Read per new key, from the current song as it plays.
   * @param {number} n MIDI note
   * @returns {number}
   */
  function partOf(n) {
    const song = liveOf(store.currentSong()); // v11-review-fixes R-6: the playing scene's ON switches
    if (!song) return -1;
    // UIA: the slots the engine plays (slots 5..16 are silent on the web engine)
    const k = Math.min(song.patch.slots.length, controller.engineSlots?.() ?? SLOT_COUNT);
    for (let i = 0; i < k; i++) {
      const sl = song.patch.slots[i];
      if (!sl || slotMuteState(sl).muted) continue;
      const lo = Number.isFinite(sl.lowNote) ? sl.lowNote : 0;
      const hi = Number.isFinite(sl.highNote) ? sl.highNote : 127;
      if (n >= lo && n <= hi) return i;
    }
    return -1;
  }
  // ---------------------------------------------------------------- subscriptions
  d.add(store.subscribe((state) => renderSong(state)));
  // v11-polish: a theme switch re-words the strings this view wrote (shared/voice.js)
  d.add(onVoiceChange(() => {
    setText(nextCap, say('nextCap'));
    for (const S of slots) setText(S.emptyWord, say('emptySlot'));
    renderSong(store.get());
    setFaded(faded);
    renderClick();
  }));
  // ---------------------------------------------------------------- first run: Start card + computer-key letters
  // The card goes after the first song change (it said how); letters sit on the on-screen piano while no MIDI
  // keyboard is connected and the computer keyboard plays (Settings › Computer keyboard), following Z/X octaves.
  let cardSong = store.get().settings.currentSongId;
  d.add(store.subscribe((state) => {
    const id = state.settings.currentSongId;
    if (id === cardSong) return;
    if (cardSong && start.shown && startSeen) start.dismiss('next'); // FR-1: only a card that was on screen
    cardSong = id;
  }));
  const KEY_LABELS = Object.entries(KEY_MAP).map(([code, off]) => [off, code === 'Semicolon' ? ';' : code.slice(3)]);
  let lettersKey = '';
  function renderKeyLetters() {
    const st = store.get().settings;
    // MIDIFB: the all-ports fallback is no keyboard: the computer keys' letters stay up (the card offers them).
    // Skeptic R1-2: never on the iPad (its built-in "Network Session 1" is always there, and it has no computer keys)
    const on = st.computerKeyboard !== false && midiListen(status.midi).state !== 'keyboard' && !isIpadShell(ctx.rig);
    const oct = Number(controller.kbOctave) || 0;
    const key = on ? `on:${oct}` : 'off';
    if (key === lettersKey) return;
    lettersKey = key;
    piano.setKeyLetters(on ? new Map(KEY_LABELS.map(([off, l]) => [60 + 12 * oct + off, l])) : null);
  }
  d.add(store.subscribe((state, paths) => {
    if (!paths || paths.some((p) => p === 'settings' || p === 'settings.computerKeyboard')) renderKeyLetters();
  }));
  d.listen(controller, 'kb-octave', () => renderKeyLetters());
  renderKeyLetters();
  d.add(
    controller.onStatus((s) => {
      const prevLoading = status.loading;
      const prevSong = status.songId;
      status = s;
      start.setMidi(s.midi || null); // MIDIFB: keyboard / all-ports fallback (names the port) / none
      renderKeyLetters();
      songBlock.classList.toggle('loading', !!s.loading);
      renderClick();
      if (prevLoading !== s.loading || prevSong !== s.songId) {
        const st = store.get();
        setlist.set({ loadingId: s.loading ? s.songId : null, currentId: st.settings.currentSongId, currentIndex: store.currentIndex(), gap: gapOf(store.neighbors()) });
      }
      renderCue(); // Lane S: cue / GO / load states (cheap: the chips patch their classes in place)
      if (quick.isOpen) renderQuick();
    }),
  );
  // performance #3a: this runs per MIDI CC; the pickup ghost is only touched while it shows or when it changes
  let pickupShown = false;
  d.listen(controller, 'wheel', (e) => {
    const det = e.detail || {};
    if (det.source === 'mod' || det.source === 'virtual') {
      if (det.pickup) {
        pickupShown = true;
        wheel.set({ pickup: true, hardware: det.hardware });
      } else if (pickupShown) {
        pickupShown = false;
        wheel.set({ pickup: false });
      }
    }
    if (det.source === 'expr') seen.expr = true;
    if (det.source === 'vol') seen.vol = true;
    wheelRaf.push();
  });
  d.listen(controller, 'action', (e) => {
    const det = e.detail || {};
    if (det.type === 'swell') wheelRaf.push();
    // PANIC2 N5: a double PANIC stopped the drone: the ON tile brings back that sound (as when the tile turned it off)
    if (det.type === 'panic' && det.drone === 'stopped' && det.mode) lastDroneSource = det.mode;
    if (det.type === 'panic') {
      piano.releaseAll();
      bendValue = 0;
      wheel.set({ bend: 0 });
      wheelRaf.push();
      readRuntime();
    }
    if (det.type === 'fadeOutAll') setFaded(true);
    if (det.type === 'importBackup') {
      takeSnapshot(store.currentSong());
      renderSong(store.get());
    }
    // skeptic PP-1: a patch-pack update replaced the shown song in place (it was unedited); Revert follows it
    if (det.type === 'packSongsUpdated' && snap && Array.isArray(det.ids) && det.ids.includes(snap.id)) {
      takeSnapshot(store.getSong(snap.id));
      renderSong(store.get());
    }
  });
  // round2-ui #8: snapshot = the song as the controller committed it (a plain deep copy from the controller)
  d.listen(controller, 'songSelected', (e) => {
    const det = e.detail || {};
    const song = det.songSnapshot || store.getSong(det.id);
    if (!song) return;
    takeSnapshot(song);
    quick.close(); // the sheet belongs to the song it was opened on (H concept §2 Quick sheet)
    renderSong(store.get());
  });
  // a second window taking over re-reads the library (store.reload): the old snapshot would write stale values back
  d.listen(controller, 'instance', (e) => {
    if (e.detail?.instance !== 'primary') return;
    takeSnapshot(store.currentSong());
    renderSong(store.get());
  });
  // polish-2A (ux-round2 G1 / #8): the engine re-names the chord on every note-off, so a D chord released key by key
  // ended on "A". The readout is live only while ≥ 2 keys are physically held (the engine's `held` set, which the
  // 'notes' event carries; notes the pedal holds don't count); below that it idles, dimmed, on the last chord it showed
  // live, so a lone key never shows. The engine names only on a change (a lone D and D major are both "D"), so the
  // last name it sent is kept and re-read after each 'notes' event (the engine sends 'chord' right after 'notes').
  let physHeld = 0;
  let engineChord = null;
  const refreshChord = () => {
    const live = physHeld >= 2 && !!(engineChord && engineChord.name);
    if (live) {
      chord.set(engineChord);
      const n = String(engineChord.name).length;
      chord.el.dataset.len = n > 4 ? 'xl' : n > 2 ? 'l' : ''; // the chord column is narrow (H-v2: 116 px)
    } else if (chord.el.classList.contains('live')) chord.set(null); // keeps the last live name, dimmed
    refitChord();
  };
  d.listen(controller, 'chord', (e) => {
    engineChord = e.detail ? e.detail.chord : null;
    refreshChord();
  });
  d.listen(controller, 'notes', (e) => {
    const held = e.detail ? e.detail.held : [];
    physHeld = held ? (held.size ?? held.length ?? 0) : 0;
    queueMicrotask(refreshChord);
    piano.set(held, partOf);
    if (faded && held && (held.size || held.length)) queueMicrotask(readRuntime);
  });
  d.listen(controller, 'pads', (e) => {
    padsInfo = e.detail || null;
    renderPads(store.get());
    renderDroneReadout();
  });
  // Instrument names: the registry is ready at start and changes on a My Samples rescan (engine-3 / shell-3); the
  // same four sources Edit listens to (round2-ui #6), so a new `user:` pack shows its name, not its id.
  const onInstruments = () => {
    const before = [...instNames].join('\u0001');
    refreshNames();
    if ([...instNames].join('\u0001') !== before) renderSong(store.get());
  };
  d.listen(controller, 'ready', onInstruments);
  if (engine) {
    d.listen(engine, 'ready', onInstruments);
    d.listen(engine, 'instruments', onInstruments);
  }
  d.listen(controller, 'instruments', onInstruments);
  d.listen(controller, 'user-samples', onInstruments);
  d.listen(window, 'rig-instruments-changed', onInstruments);
  d.listen(controller, 'song', () => {
    wheelRaf.push();
    renderDroneReadout();
  });
  d.listen(controller, 'scene', () => renderSong(store.get())); // v11-scenes
  if (midi) {
    d.listen(midi, 'bend', (e) => {
      const v = Number(e.detail?.value) || 0;
      if (Math.abs(v - bendValue) < 0.02 && v !== 0) return;
      bendValue = v;
      wheel.set({ bend: v });
    });
    // sustain pedal: reflect CC64 immediately (the engine's pedal state is polled as the source of truth)
    d.listen(midi, 'cc', (e) => {
      if (e.detail?.cc === 64) queueMicrotask(readRuntime);
    });
  }

  renderSong(store.get());
  songBlock.classList.toggle('loading', !!status.loading);
  readRuntime();
  autoOpenNotes(); // FR-1 (after the first render: showNotes measures the notes text)

  return {
    el: perform,
    /** Test/debug: the snapshot "Revert song" restores. */
    get savedSnapshot() {
      return snap ? snap.song : null;
    },
    /** REMOTE-FULL §4.8: Revert to the snapshot (main.js ctx.macBaseline.revert). @returns {boolean} reverted */
    revert: () => revertSong(),
    /** Test/debug: the paths that carry a "changed" dot (shared/song-diff.js). */
    get changedPaths() {
      return [...changed];
    },
    /** Test/debug: the first-run Start here card (components/startCard.js). */
    get startCard() {
      return start;
    },
    /** The top-bar Quick button. */
    toggleQuick() {
      if (quick.isOpen) quick.close();
      else openQuick();
    },
    openQuick,
    closeQuick: () => quick.close(),
    /** Chart view (D7, hidden; views/chart/index.js): its toggle goes after Notes, its panel over the stage row. */
    chartMounts: { after: notesBtn, stage: main },
    get quickOpen() {
      return quick.isOpen;
    },
    destroy() {
      d.dispose();
      for (const c of comps.splice(0)) c.destroy();
      root.replaceChildren();
    },
  };
}
