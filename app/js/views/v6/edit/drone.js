// UI v6 Edit › Drone (U5b; native DECISIONS D15 "same module everywhere", D18 "Drone (Key & sound = the sidebar's
// Drone module, My Pads, Behaviour)"; mockup native/docs/design/mockups/edit.html "Drone", mock_edit.py drone_nav).
//
// Key & sound mounts the v6 sidebar's Drone module itself (views/v6/sidebar/drone.js, the same component and writes
// as Perform's sidebar: ON tile, Synth / My Pads, key grid, Major / Minor, Level, Bright, Move) in its wide layout,
// plus today's Width slider. My Pads and Behaviour hold the rest of today's Drone panel (views/edit/panels/drone.js):
// the same store addresses, so the writes are today's (no new params, no engine call).
import { h, setText, wordSlider } from '../../edit/lib.js';
import { formatValue } from '../../../shared/params.js';
import droneModule, { droneKeyLabel } from '../sidebar/drone.js';
import { catPanel, relsDiffer } from './catpanel.js';
import { openChooser } from './chooser.js';

/** A shell that rescans a pad folder itself: Electron, and the native app since lane N4 (its rig.listPads). */
const shellPads = (rig) => !!(rig
  && (rig.isElectron || (rig.shell === 'native' && typeof rig.listPads === 'function')));

/** The categories (mockup DRONE_CATS). */
export const DRONE_CATS = Object.freeze([
  { id: 'sound', label: 'Key & sound', blurb: 'the same Drone module as Perform’s sidebar' },
  { id: 'pads', label: 'My Pads', blurb: 'your own pad recordings, one per key' },
  { id: 'behave', label: 'Behaviour', blurb: 'how it moves between keys and songs' },
]);
/**
 * What each category's dot compares with the song's start (U5b: all of the category's paths). The drone's Level and
 * its ON tile are live moves, like an instrument's fader and ON tile (today's rule, the Drone panel's footer "never
 * count as changes"): Level is left out and the source counts only as Synth ↔ My Pads (song-diff's drone.mode rule).
 */
const DOT_RELS = Object.freeze({
  sound: ['hearIn', 'playIn', 'minor', 'drone.brightness', 'drone.movement', 'drone.width'],
  pads: ['drone.minorUsesRelativeMajorFile', 'drone.instrument', 'drone.padSpeed'],
  behave: ['drone.fade', 'drone.continueAcrossSongs', 'drone.chordFollow'],
});
const SOURCE = { synth: 'Synth', files: 'My Pads' };
/**
 * DRONEPAD (D62): the engine is the native core's bridge (engine-bridge/native-recorder.js isBridgeEngine, duck-typed
 * the same way; not imported: the remote's full page never serves js/engine-bridge/). Only it plays a pad drone.
 */
const nativeEngine = (engine) => {
  try {
    const link = engine && typeof engine._req === 'function' && engine._link;
    return !!(link && typeof link.request === 'function');
  } catch {
    return false;
  }
};
/**
 * DRONEPAD (skeptic S5): the browser's own engine, which plays the synth drone in place of a pad. Not the native
 * bridge, and not the full remote's stub (remote-engine.js, `remote: true`): the Mac it drives plays the pad.
 * @param {object|null|undefined} engine  ctx.engine
 * @returns {boolean} true: Edit says the pad plays in the app only
 */
export function browserEngine(engine) {
  return !!engine && engine.remote !== true && !nativeEngine(engine);
}
/** DRONEPAD (D62): words that make a sound a pad (its kind or its name: "Synth Pads", "Sunday Keys / Pads"). */
const PAD_WORDS = /\bpads?\b/i;
/**
 * DRONEPAD (D62): a sound the drone can play as its pad instrument: a sampled or synth pad of the engine's list (the
 * chooser's pads-only filter). The drone's own oscillator is not one.
 * @param {object} it  a listInstruments() entry
 * @returns {boolean}
 */
export function isDronePad(it) {
  const ref = it && it.ref;
  if (!ref || (ref.type !== 'sampler' && ref.type !== 'synth') || ref.id === 'drone-osc') return false;
  return PAD_WORDS.test(String(it.group || '')) || PAD_WORDS.test(String(it.name || ''));
}
/**
 * DRONEPAD (D62): the drone's sound as the Edit choice shows it: 'synth' (the built-in synth drone), 'files' (My
 * Pads), 'pad' (a pad instrument: drone.instrument while the mode is synth), null (off).
 * @param {string} mode  the drone's mode as it plays
 * @param {object|null|undefined} instrument  song.drone.instrument
 * @returns {'synth'|'files'|'pad'|null}
 */
export function droneSound(mode, instrument) {
  if (mode === 'off' || !mode) return null;
  if (mode === 'files') return 'files';
  return instrument ? 'pad' : 'synth';
}
/** Today's Drone panel words (views/edit/panels/drone.js). */
const widthWord = (v) => (v < 0.1 ? 'Centred' : v < 0.45 ? 'Narrow' : v < 0.8 ? 'Wide' : 'Very wide');
const fadeWord = (v) => (v < 2.5 ? 'Quick' : v < 8 ? 'Smooth' : 'Slow');
const pctText = (v) => `${Math.round(Number(v) * 100)}%`;
const secText = (v) => `${Number(v).toFixed(v < 10 ? 1 : 0)} s`;
/** DRONESPEED (D63): the pad's Speed, absent = 1x (the store keeps 0.5..2, rounded to 1/1000). */
const padSpeedOf = (d) => (d && typeof d.padSpeed === 'number' ? d.padSpeed : 1);
const speedWord = (v) => (v < 0.97 ? 'Slower' : v > 1.03 ? 'Faster' : 'As recorded');
const speedText = (v) => `${Math.round(Number(v) * 100) / 100}×`;
// DRONESPEED skeptic N1: the Speed track is log over 1000 positions, so a native arrow press (one position) moved
// less than its 0.05 quantum and nothing changed for 10-36 presses. One press is one quantum here (Page Up / Down
// five, Home / End the ends); set() repaints aria-valuetext at once (the binder repaints it again from the store).
// Skeptic R2-N3: with Alt / Ctrl / Cmd / Shift held a key steps the same, not the native one-position step (the
// other v6 sliders have no handler: their native step is their only one, modifier or not).
const SPEED_KEYS = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 5, PageDown: -5 };
const speedKeys = (ws, onChange) => {
  ws.input.addEventListener('keydown', (e) => {
    const k = e.key === 'Home' ? -Infinity : e.key === 'End' ? Infinity : SPEED_KEYS[e.key];
    if (!k) return;
    e.preventDefault();
    const cur = ws.get();
    const q = cur / 0.05;  // the next quantum that way (a value between two, written elsewhere, goes to the nearer)
    const base = k > 0 ? Math.floor(q + 1e-6) : Math.ceil(q - 1e-6);
    const to = Math.min(2, Math.max(0.5, Number.isFinite(k) ? (base + k) * 0.05 : k));
    const v = Math.round(to * 1000) / 1000;
    if (v === cur) return;
    ws.set(v);
    onChange(v);
  });
  return ws;
};
const srcChanged = (a, b) => !!a && !!b && a !== 'off' && b !== 'off' && a !== b;

/**
 * The Drone categories whose dot is on (also the rig tab's dot, edit.js).
 * @param {object|null} s  the song
 * @param {object|null} b  its Revert snapshot
 * @returns {Set<string>}
 */
export function droneChanges(s, b) {
  const out = new Set();
  if (!s || !b) return out;
  if (srcChanged(s.drone?.mode, b.drone?.mode)) out.add('sound');
  for (const [id, rels] of Object.entries(DOT_RELS)) if (relsDiffer(s, b, rels)) out.add(id);
  return out;
}

/**
 * Mount the v6 Drone panel.
 * @param {HTMLElement} host
 * @param {object} ctx  the panel ctx
 * @param {{focus?:string}} opts  today's focus ids: 'source' / 'level' / 'sound' → Key & sound, 'options' →
 *   Behaviour
 * @param {{prefs:{get():string, set(id:string):void}, moduleCtx:object}} env  moduleCtx: the sidebar module ctx
 *   (the v6 view context + size), one per Edit mount so the ON tile's remembered source survives a tab switch
 * @returns {{update(o:object):void, destroy():void, _debug:object}}
 */
export function mountDrone(host, ctx, opts, env) {
  let openPad = null; // DRONEPAD-SB: the pads pane's chooser, once that pane is built
  const C = ctx.C || {};
  const base = () => ctx.editState.baseline;
  let padsInfo = null;
  const padCount = () => {
    if (padsInfo) return padsInfo;
    try {
      // the controller's one 'pads' event may have come before this mount: the engine's matched files (as the module)
      const n = ctx.engine?.drone?.files?.size;
      return Number.isFinite(n) && n > 0 ? { count: n, total: n } : null;
    } catch {
      return null;
    }
  };
  /** DRONEPAD (D62): a pad instrument's name (the engine's list), or "<id> (not available)". */
  const padLabel = (ref) => {
    if (!ref) return '';
    const it = (ctx.instruments?.() || []).find((x) => x.ref && x.ref.type === ref.type && x.ref.id === ref.id);
    return it ? it.name : `${ref.id} (not available)`;
  };
  const padsText = (s) => {
    const p = padCount();
    const folder = ctx.store.get().settings.padFolder;
    if (p && p.total > 0) return `${p.count} key${p.count === 1 ? '' : 's'}`;
    if (folder) return s.drone.mode === 'files' ? 'folder not connected' : 'folder chosen';
    return 'no folder yet';
  };

  function build(id, pane) {
    const { binder } = pane;
    if (id === 'sound') {
      // the sidebar module, wide (styles-v6-sidebar.css container v6sb ≥ 600 px: ON · keys · sound + sliders); its
      // Keep / Follow toggles and pad line are this panel's Behaviour / My Pads (hidden here, styles-v6-edit.css)
      const modHost = h('div.v6e-dmod', { 'data-testid': 'v6e-drone-module' });
      const inst = droneModule.mount(modHost, env.moduleCtx);
      // Perform's sidebar may have its own Drone module mounted (hidden): the same test ids twice in the document
      // (skeptic UI6-U5b F5: the module's root 'v6-drone' would be 'v6e-drone', the panel's own id: 'v6e-dmod-root')
      for (const n of modHost.querySelectorAll('[data-testid^="v6-"]')) {
        n.dataset.testid = n.dataset.testid === 'v6-drone' ? 'v6e-dmod-root' : `v6e-${n.dataset.testid.slice(3)}`;
      }
      pane.offs.push(() => inst?.destroy?.());
      const width = binder.ctl('drone.width', (onChange) => wordSlider({
        label: 'Width', default: 0.7, word: widthWord, format: pctText, ends: ['centred', 'wide'], onChange,
        color: 'var(--drone)',
      }));
      width.el.dataset.testid = 'v6e-drone-width';
      return h('div.v6e-dsound', {}, modHost, h('div.v6e-row.v6e-dwide', {}, width.el));
    }
    if (id === 'pads') {
      // DRONEPAD (D62): Synth / My Pads / Pad instrument. A pad instrument is drone.instrument with the mode synth;
      // choosing it opens the instrument chooser filtered to pads (nothing is written until Use)
      const instName = padLabel;
      let chooser = null;
      let source = null;
      const shown = (s) => droneSound(((ctx.view && ctx.view()) || s).drone.mode, s.drone.instrument);
      let offEsc = null;
      const choosePad = (o = {}) => {
        if (chooser) return;
        const s = ctx.song();
        if (!s) return;
        const cur = s.drone.instrument || null;
        let used = false;
        // skeptic S1 (as instrument.js): the first Esc empties the search box, the next one is Cancel
        offEsc = ctx.onEscape?.(() => {
          if (!chooser) return false;
          if (chooser.clearSearch()) return true;
          chooser.close('escape');
          return true;
        }) || null;
        chooser = openChooser({
          host,
          instruments: () => ctx.instruments?.() || [],
          slot: 0,
          current: cur ? { instrument: cur } : null,
          currentName: instName(cur),
          color: 'var(--drone)',
          filter: isDronePad,
          place: 'the drone',
          keepText: 'The drone holds the song’s key with it (root, fifth, octave) and glides to a new key.',
          onUse: (value) => {
            const k = value.indexOf(':');
            used = true;
            ctx.set('song.drone.instrument', { type: value.slice(0, k), id: value.slice(k + 1) });
            if (ctx.song()?.drone.mode !== 'synth') ctx.set('song.drone.mode', 'synth');
          },
          markDialog: (open) => ctx.markDialog?.(open, 'v6-chooser'),
          outsideCancels: true,
          onClose: () => {
            chooser = null;
            offEsc?.();
            offEsc = null;
            if (o.back) queueMicrotask(() => env.back?.()); // DRONEPAD-SB: opened from Perform's sidebar
            // Cancel (or the same pad again): the choice shows the sound as it is
            const now = ctx.song();
            if (!used && now && source) source.set?.(shown(now));
          },
        });
      };
      pane.offs.push(() => chooser?.close('api'));
      openPad = choosePad;
      pane.offs.push(() => { if (openPad === choosePad) openPad = null; });
      source = binder.ctl('song.drone.mode', (onChange) => C.segmented({
        label: 'Drone sound',
        options: [
          { value: 'synth', label: 'Synth', title: 'The built-in synth drone' },
          { value: 'files', label: 'My Pads', title: 'Pad files from your My Pads folder (Settings)' },
          { value: 'pad', label: 'Pad instrument', title: 'A pad from your instruments (e.g. Sunday Keys / Pads)' },
        ],
        onChange,
      }), {
        rels: ['drone.mode', 'drone.instrument'],
        read: (own) => shown(own), // D26.1: the drone as it plays (a snapshot may hold its sound)
        write: (v) => {
          if (v === 'pad') return choosePad();
          if (v === 'synth' && ctx.song()?.drone.instrument) ctx.set('song.drone.instrument', null);
          return ctx.set('song.drone.mode', v);
        },
      });
      source.el.dataset.testid = 'v6e-drone-source';
      const minorPad = binder.ctl('song.drone.minorUsesRelativeMajorFile', (onChange) => C.toggle({
        label: 'Minor keys use the major pad', title: 'For a minor key with no pad file, use the relative-major pad',
        onChange,
      }));
      minorPad.el.dataset.testid = 'v6e-drone-minorpad';
      const status = h('p.v6e-hint.v6e-padstat', { 'aria-live': 'polite', 'data-testid': 'v6e-drone-padstat' });
      const padName = h('span.v6e-padname', { 'data-testid': 'v6e-drone-padname' });
      const padBtn = h('button.btn.v6e-padpick', { type: 'button', text: 'Change pad…',
        'data-testid': 'v6e-drone-padpick' });
      padBtn.addEventListener('click', () => choosePad());
      const padRow = h('div.v6e-row.v6e-padrow', { 'data-testid': 'v6e-drone-padrow' }, padName, padBtn);
      const padNote = h('p.v6e-hint.v6e-padnote', { role: 'note', 'data-testid': 'v6e-drone-padnote' });
      // DRONESPEED (D63): the pad's own motion faster or slower, at the same pitch (the native core time-stretches the
      // loop when it bakes it). Only while the pad instrument is the sound: the synth drone and My Pads have no Speed.
      const speed = binder.ctl('song.drone.padSpeed', (onChange) => speedKeys(wordSlider({
        label: 'Speed', min: 0.5, max: 2, curve: 'log', step: 0.05, default: 1, word: speedWord, format: speedText,
        ends: ['0.5×', '2×'], color: 'var(--drone)', onChange,
      }), onChange), {
        read: (own) => padSpeedOf(own.drone), write: (v) => ctx.set('song.drone.padSpeed', v === 1 ? null : v),
      });
      speed.el.dataset.testid = 'v6e-drone-speed';
      const speedReset = h('button.btn.v6e-padbtn', { type: 'button', text: '1×', title: 'Back to the recorded speed',
        'data-testid': 'v6e-drone-speedreset' });
      speedReset.addEventListener('click', () => ctx.set('song.drone.padSpeed', null));
      const speedRow = h('div.v6e-row.v6e-dwide.v6e-speedrow', { 'data-testid': 'v6e-drone-speedrow' }, speed.el,
        speedReset);
      const speedHint = h('p.v6e-hint', { 'data-testid': 'v6e-drone-speedhint', text: 'Plays the pad’s own movement '
        + 'slower or faster; the pitch stays. A change glides in over the key fade.' });
      const folderBtn = h('button.btn.v6e-padbtn', { type: 'button', 'data-testid': 'v6e-drone-folder' });
      // the sidebar module's button: Rescan in the Mac app once a folder has pads, else Settings › My Pads
      folderBtn.addEventListener('click', () => {
        const st = ctx.store.get().settings;
        const p = padCount();
        if (p && p.total > 0 && shellPads(ctx.app?.rig) && typeof ctx.controller?.reloadPads === 'function'
          && st.padFolder) {
          ctx.controller.reloadPads().then((r) => {
            if (!r || r.error) return;
            ctx.toast(`Pad folder rescanned: ${r.count} key${r.count === 1 ? '' : 's'} found.`, 'ok');
          });
        } else ctx.openSettings?.({ section: 'pads' });
      });
      const paint = (s) => {
        // DRONEPAD (D62): the chosen pad instrument, and what the web engine plays instead (it has no pad drone)
        // (skeptic S4: only while the pad instrument is the sound; My Pads and Off keep drone.instrument unshown)
        const inst = shown(s) === 'pad' ? s.drone.instrument : null;
        padRow.hidden = !inst;
        speedRow.hidden = !inst;
        speedHint.hidden = !inst;
        speedReset.disabled = padSpeedOf(s.drone) === 1;
        setText(padName, inst ? `Pad: ${instName(inst)}` : '');
        const web = !!inst && browserEngine(ctx.engine);
        padNote.hidden = !web;
        setText(padNote, web ? 'In this browser the drone plays the built-in synth drone; the pad instrument plays '
          + 'in the Worship Rig app.' : '');
        const p = padCount();
        const folder = ctx.store.get().settings.padFolder;
        const files = s.drone.mode === 'files';
        let t;
        if (p && p.total > 0) t = `Your pad folder has a pad for ${p.count} key${p.count === 1 ? '' : 's'}.`;
        else if (folder) {
          t = files ? 'The pad folder is not connected: the built-in synth drone plays.' : 'A pad folder is chosen.';
        }
        else t = files ? 'No pad folder yet: the built-in synth drone plays.' : 'No pad folder yet.';
        setText(status, t);
        setText(folderBtn, p && p.total > 0 && shellPads(ctx.app?.rig) && folder ? 'Rescan'
          : folder ? 'Pad folder…' : 'Choose folder…');
      };
      binder.fn(['drone'], paint);
      pane.paint = () => {
        const s = ctx.song();
        if (s) paint(s);
      };
      return h('div.v6e-dpads', {},
        h('div.v6e-row', {}, h('span.v6e-cap', { text: 'This song plays' }), source.el),
        padRow,
        speedRow,
        speedHint,
        padNote,
        status,
        h('div.v6e-row', {}, folderBtn),
        h('p.v6e-hint', { text: 'Put the key in each file name, e.g. “Pad - Eb.mp3” or “Warm Pad F#m.wav”. '
          + 'The folder is this computer’s (Settings › My Pads); each song chooses Synth or My Pads.' }),
        minorPad.el);
    }
    // Behaviour
    const fade = binder.ctl('drone.fade', (onChange) => wordSlider({
      label: 'Key fade', min: 1, max: 20, default: 4, word: fadeWord, format: secText, ends: ['quick', 'slow'],
      color: 'var(--drone)', onChange,
    }));
    fade.el.dataset.testid = 'v6e-drone-fade';
    const cont = binder.ctl('song.drone.continueAcrossSongs', (onChange) => C.toggle({
      label: 'Keep across songs', title: 'Keeps sounding when you move to the next song (it glides to the new key)',
      onChange,
    }));
    cont.el.dataset.testid = 'v6e-drone-keep';
    const follow = binder.ctl('song.drone.chordFollow', (onChange) => C.toggle({
      label: 'Chord follow', title: 'The synth drone follows the chords you play', tag: 'experimental', onChange,
    }));
    follow.el.dataset.testid = 'v6e-drone-follow';
    const note = h('p.v6e-hint', { 'aria-live': 'polite' });
    binder.fn(['drone'], (s) => {
      // DRONEPAD (D62, review M11): a pad instrument does not follow chords either
      const files = s.drone.mode === 'files' || droneSound(s.drone.mode, s.drone.instrument) === 'pad';
      follow.setDisabled?.(files);
      follow.el.classList.toggle('disabled', files);
      setText(note, files ? 'Chord follow only works with the synth drone.'
        : 'Key fade is how long the drone takes to glide to a new key.');
    });
    return h('div.v6e-dbehave', {}, fade.el, h('div.v6e-row', {}, cont.el, follow.el), note);
  }

  const panel = catPanel(host, ctx, {
    kind: 'drone',
    color: 'var(--drone)',
    cats: DRONE_CATS,
    initial: env.prefs.get(),
    remember: (id) => env.prefs.set(id),
    build,
    summary(id, s) {
      const d = s.drone;
      if (id === 'sound') {
        const pad = droneSound(d.mode, d.instrument) === 'pad';
        return `${droneKeyLabel(s.hearIn, s.minor)} · ${d.mode === 'off' ? 'off' : pad ? 'Pad'
          : SOURCE[d.mode] || 'Synth'}`;
      }
      if (id === 'pads') return padsText(s);
      return `${d.continueAcrossSongs ? 'keeps across songs' : 'stops between songs'} · ${secText(d.fade ?? 4)} fade`;
    },
    changes: () => droneChanges(ctx.song(), base()),
    sentence(s) {
      const d = s.drone;
      const key = droneKeyLabel(s.hearIn, s.minor);
      if (d.mode === 'off') {
        return ['The ', { text: key, cat: 'sound', focus: '.v6-d-keys' }, ' drone is ',
          { text: 'off', cat: 'sound', focus: '.v6-d-on' }, ' for this song.'];
      }
      return ['A ', { text: key, cat: 'sound', focus: '.v6-d-keys' }, ' drone from ',
        droneSound(d.mode, d.instrument) === 'pad' // DRONEPAD (D62)
          ? { text: padLabel(d.instrument), cat: 'pads', focus: '.v6e-padpick' }
          : { text: d.mode === 'files' ? 'My Pads' : 'the synth', cat: d.mode === 'files' ? 'pads' : 'sound',
            focus: d.mode === 'files' ? '.v6e-padbtn' : '.v6-d-sound' },
        ' at ', { text: formatValue('drone.gain', d.gain), cat: 'sound', focus: '.v6-d-sl' },
        ', ', { text: d.continueAcrossSongs ? 'kept across songs' : 'not kept across songs', cat: 'behave',
          focus: '[data-testid="v6e-drone-keep"]' }, '.'];
    },
  });
  // the pad count arrives with the controller's 'pads' event (a rescan, a folder pick in Settings)
  ctx.listen(ctx.controller, 'pads', (e) => {
    padsInfo = e.detail || null;
    panel.render();
    panel.pane()?.paint?.();
  });

  const FOCUS = { source: 'sound', level: 'sound', sound: 'sound', options: 'behave', pads: 'pads', pad: 'pads',
    'pad-back': 'pads' };
  const applyFocus = (f) => {
    const id = FOCUS[f];
    if (!id) return;
    panel.choose(id);
    panel.focusIn(host.querySelector('.v6e-pane')?.firstElementChild);
    // DRONEPAD-SB: the sidebar's Pad opens the chooser; from Perform ('pad-back') Use or Cancel goes back there
    if (f === 'pad' || f === 'pad-back') openPad?.({ back: f === 'pad-back' });
  };
  applyFocus(opts?.focus);

  return {
    update(next = {}) {
      applyFocus(next.focus);
    },
    destroy() {
      panel.destroy();
    },
    /** Test hooks. */
    _debug: { cat: () => panel.cat(), choose: (id) => panel.choose(id, { persist: true }) },
  };
}
