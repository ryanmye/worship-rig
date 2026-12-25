// The small v6 dialogs (UI v6 U7c; mockup native/docs/design/mockups/dialogs.html "Save snapshot", mock_dialogs.py
// save_snapshot()): a modal frame over the stage (role=dialog aria-modal, so Esc cancels it and never panics, even
// with "Esc always panics" on: main.js escModalOpen, D24.7), the Save snapshot dialog, and the one-field name dialog
// the song menu's Rename… uses. Writes go through controller.scenes.save / store.set only.
import { h, setText, disposer } from '../components/util.js';
import { openOverlay } from '../components/overlay.js';
import { say } from '../components/voice.js';
import { COME_IN_BARS, COME_IN_SECS, comeInFrom, comeInOf } from '../../shared/come-in.js';
import { scenesOf, sceneNameOf, applyScene, SCENE_NAME_MAX } from '../../shared/scenes.js';
import { gainToDb, describe } from '../../shared/params.js';
import { SPACE_PRESETS, ECHO_PRESETS, matchPreset } from '../../shared/fx-presets.js';
import { keyName, mod12 } from '../../shared/music.js';
import { slotMuteState, noteFxWord, hasSoundFx } from './perform-lib.js';
import { button, COME_IN_KEY } from './lib.js';

/** Level change (dB, the mean over the instruments that play in both) that makes a suggestion "louder" / "softer". */
export const SUGGEST_DB = 1.5;

const isOn = (slot) => !!slot && !slotMuteState(slot).muted && slotMuteState(slot).level > 0.001;
const fxReader = (song) => (p) => p.split('.').slice(1).reduce((o, k) => o?.[k], song?.patch?.fx);
const keyWord = (song) => keyName(song.hearIn, song.minor);

/**
 * D26.1: the suggestion for a snapshot that changes only the Space, Echo or drone against `prev` (its levels and ON
 * switches within 0.5 dB / the same), or null.
 */
function mixOnlyName(live, prev) {
  if (!prev?.patch || !live.patch.fx || !prev.patch.fx) return null;
  const a = live.patch.slots;
  const b = prev.patch.slots;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if (!a[i] || !b[i]) {
      if (!!a[i] !== !!b[i]) return null;
      continue;
    }
    if (isOn(a[i]) !== isOn(b[i]) || (isOn(a[i]) && Math.abs(levelDb(a[i]) - levelDb(b[i])) > 0.5)) return null;
  }
  if (live.drone && prev.drone && Math.abs(db(live.drone.gain) - db(prev.drone.gain)) > 0.5) return null;
  const words = [];
  const preset = (list, own) => (song) => matchPreset(list, fxReader(song))?.name || own;
  for (const [name, keys, unit] of [[preset(SPACE_PRESETS, 'Own room'),
    ['size', 'damp', 'predelay', 'returnGain', 'lowCut', 'highCut', 'shimmer', 'shimmerFifth'], 'reverb'],
    [preset(ECHO_PRESETS, 'Own Echo'), ['time', 'feedback', 'pingpong', 'tone', 'sync', 'returnGain'], 'delay']]) {
    const differs = keys.some((k) => {
      const off = describe(`fx.${unit}.${k}`);
      const x = live.patch.fx[unit]?.[k] ?? (off.offAbsent ? off.default : undefined); // ATTACK (D72)
      const y = prev.patch.fx[unit]?.[k] ?? (off.offAbsent ? off.default : undefined);
      return typeof x === 'number' && typeof y === 'number' ? Math.abs(x - y) > 1e-6 : x !== y;
    });
    if (differs) words.push(name(live));
  }
  const dl = live.drone;
  const dp = prev.drone;
  if (dl && dp) {
    const onL = dl.mode !== 'off';
    if (onL !== (dp.mode !== 'off')) words.push(onL ? `Drone ${keyWord(live)}` : 'Drone off');
    else if (onL && (live.hearIn !== prev.hearIn || !!live.minor !== !!prev.minor || dl.mode !== dp.mode)) {
      words.push(`Drone ${keyWord(live)}${dl.mode !== dp.mode ? (dl.mode === 'files' ? ' pads' : ' synth') : ''}`);
    }
  }
  return words.length ? words.join(' + ') : null;
}
const db = (g) => gainToDb(Math.max(1e-4, Number(g) || 0));
const levelDb = (slot) => db(slotMuteState(slot).level);

/**
 * D25: a name for a new snapshot, from what plays now against the song's own levels. Kept simple on purpose:
 *   1. the instruments that are on (ON and above silence), by position: "Piano", "Piano + Warm Pad", or
 *      "Piano + Warm Pad + 2 more"; none on = "Drone only" when the drone plays, else "All off";
 *   2. then ", louder" / ", softer" when those instruments are on average more than SUGGEST_DB louder / softer than the
 *      song's own levels, else ", drone up" / ", drone down" when the drone level moved that much (neither word when
 *      no instrument is on);
 *   3. cut to SCENE_NAME_MAX; " 2", " 3" … added when another snapshot of the song has that name.
 * A snapshot holds levels, ON switches, the drone level and the wheel, and (D26.1) the sends, Space / Echo and the
 * drone's ON / sound / key (shared/scenes.js). The words name only levels (never "warmer": tone is not in a
 * snapshot).
 * @param {object} live  the song as it plays now (controller.scenes.view)
 * @param {object} own   the song's own levels (the store's song)
 * @param {{name(ref:object):string}} names  lib.js instrumentNames
 * D26.1: when the levels and ON switches are those of `prev` (the snapshot that plays, else the song's own) and only
 * the Space, the Echo or the drone differ, the name says that instead: "Hall", "Hall + Dotted Eighth", "Drone D",
 * "Drone off" (the room / echo preset names as the song bar shows them; "Own Space" / "Own Echo" for no preset).
 * @param {string[]} [taken]  names the song's snapshots already have
 * @param {object} [prev]  what played before the moves (default `own`)
 * @returns {string}
 */
export function suggestSnapshotName(live, own, names, taken = [], prev = own) {
  if (!live?.patch) return 'Snapshot';
  const mix = mixOnlyName(live, prev);
  if (mix) return uniqueName(sceneNameOf(mix) || 'Snapshot', taken);
  const slots = live.patch.slots;
  const on = slots.map((s, i) => (isOn(s) ? i : -1)).filter((i) => i >= 0);
  const droneOn = !!live.drone && live.drone.mode !== 'off' && Number(live.drone.gain) > 0.001;
  let base;
  if (!on.length) base = droneOn ? 'Drone only' : 'All off';
  else {
    const nm = on.map((i) => names.name(slots[i].instrument));
    base = nm.length <= 2 ? nm.join(' + ') : `${nm[0]} + ${nm[1]} + ${nm.length - 2} more`;
  }
  const both = on.filter((i) => isOn(own?.patch?.slots[i]));
  let word = '';
  if (both.length) {
    const dd = both.reduce((a, i) => a + levelDb(slots[i]) - levelDb(own.patch.slots[i]), 0) / both.length;
    if (dd > SUGGEST_DB) word = 'louder';
    else if (dd < -SUGGEST_DB) word = 'softer';
  }
  if (!word && on.length && live.drone && own?.drone) {
    const dd = db(live.drone.gain) - db(own.drone.gain);
    if (dd > SUGGEST_DB) word = 'drone up';
    else if (dd < -SUGGEST_DB) word = 'drone down';
  }
  return uniqueName(sceneNameOf(word ? `${base}, ${word}` : base) || 'Snapshot', taken);
}

/** `name`, or "name 2", "name 3" … when another snapshot of the song has it (cut to SCENE_NAME_MAX). */
function uniqueName(name, taken) {
  const used = new Set(taken.map((t) => String(t).toLowerCase()));
  if (used.has(name.toLowerCase())) {
    for (let k = 2; k < 100; k++) {
      const tail = ` ${k}`;
      const c = `${[...name].slice(0, SCENE_NAME_MAX - tail.length).join('').trimEnd()}${tail}`;
      if (!used.has(c.toLowerCase())) {
        name = c;
        break;
      }
    }
  }
  return name;
}

/**
 * A modal dialog over the v6 stage: a dimmed backdrop (a tap on it cancels), Esc cancels (an overlay; never a panic),
 * focus goes to `o.focus` (else the first field) and back to nothing on close (Space stays the sustain pedal).
 * @param {object} v  the v6 view context (host)
 * A song switch (a footswitch, the setlist) closes it: what it would write belongs to the song it was opened on
 * (`o.stays`: not this one's, SHARE).
 * @param {{label:string, testid:string, className?:string, build:(body:HTMLElement, pd:object, close:() => void) =>
 *   (HTMLElement|void), onClose?:(reason:string) => void}} o  build returns the element to focus
 * @returns {{el:HTMLElement, close():void}}
 */
export function modalDialog(v, o) {
  const pd = disposer();
  const songId = v.store.get().settings.currentSongId;
  if (!o.stays) pd.add(v.store.subscribe((state) => {
    if (state.settings.currentSongId !== songId || state.settings.view !== 'perform') queueMicrotask(close);
  }));
  const dlg = h(`div.v6-dlg${o.className ? `.${o.className}` : ''}`, {
    role: 'dialog', 'aria-modal': 'true', 'aria-label': o.label, 'data-testid': o.testid,
  });
  const back = h('div.v6-dlg-back', { 'data-testid': `${o.testid}-back` }, dlg);
  let closeFn = null;
  const close = () => closeFn?.('api');
  const focusEl = o.build(dlg, pd, close);
  v.host.append(back);
  closeFn = openOverlay({
    // no swallow: the backdrop takes the tap that closes it (nothing under it got the press), and an armed swallow
    // would eat the next tap when that press makes no click (its target, the backdrop, is gone by pointerup)
    el: dlg, anchors: [], group: 'v6-dlg',
    underModal: true, // polish batch 2: an Esc for Settings (⌘, over it) never closes it (U7c F3)
    onClose: (reason) => {
      closeFn = null;
      pd.dispose();
      back.remove();
      if (dlg.contains(document.activeElement)) document.activeElement.blur?.();
      o.onClose?.(reason);
    },
  });
  // arrows / Home / End inside the dialog are the fields' (never Prev / Next song or the mod wheel outside)
  pd.listen(dlg, 'keydown', (e) => {
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
      e.stopPropagation();
    }
  });
  const f = focusEl || dlg.querySelector('input, button');
  f?.focus({ preventScroll: true });
  if (f instanceof HTMLInputElement) f.select();
  return { el: dlg, close };
}

/** A name field (48 px, the mockup's .namebox) with a caption; Enter runs `onEnter`. */
function nameField(pd, { value, label, caption, maxlength, testid, onEnter }) {
  const input = h('input.v6-dlg-name', { type: 'text', value, maxlength: String(maxlength), 'aria-label': label,
    spellcheck: 'false', autocomplete: 'off', 'data-testid': testid });
  const cap = h('small', { text: caption || '' });
  pd.listen(input, 'keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // IME: Enter confirms the candidate
    if (e.key === 'Enter') {
      e.preventDefault();
      onEnter();
    }
  });
  return { input, cap, el: h('div.v6-dlg-namebox', {}, input, cap) };
}

/** SNAPTIME (D98): "Over 2 bars", "Over 4 seconds", "At once". @param {{bars:number}|{sec:number}|null} v */
export function comeInLabel(v) {
  if (!v) return 'At once';
  const [n, unit] = v.bars ? [v.bars, 'bar'] : [v.sec, 'second'];
  return `Over ${n} ${unit}${n === 1 ? '' : 's'}`;
}
/** What a new snapshot is offered: the last choice on this device, else two bars (in this song's unit). */
function offeredComeIn(song) {
  let last = { bars: 2 };
  try {
    const raw = localStorage.getItem(COME_IN_KEY);
    if (raw === 'once') return null;
    if (raw) last = comeInFrom(JSON.parse(raw)) || last;
  } catch {
    /* storage blocked, or not ours: two bars */
  }
  if (song.tempo > 0) return last.bars ? last : { bars: 2 };
  return last.sec ? last : { sec: 4 };
}
/**
 * The select "How it comes in": bars for a song with a tempo, seconds without; what is set now is always there. The
 * dialog saves a new snapshot or updates the playing one, and a snapshot that exists keeps its own until somebody
 * chooses: where the two differ, the first line says both and stands until then.
 * @param {object} pd  the dialog's disposer
 * @param {object} song
 * @param {{own?:object|null, canNew:boolean}} o  own: the playing snapshot's (absent: none plays)
 */
function comeInSelect(pd, song, { own, canNew }) {
  const fresh = offeredComeIn(song);
  const id = (v) => (!v ? '' : v.bars ? `bars:${v.bars}` : `sec:${v.sec}`);
  const list = [null,
    ...(song.tempo > 0 ? COME_IN_BARS.map((bars) => ({ bars })) : COME_IN_SECS.map((sec) => ({ sec })))];
  for (const v of [own, fresh]) if (v && !list.some((x) => id(x) === id(v))) list.push(v);
  const both = canNew && own !== undefined && id(own) !== id(fresh);
  const low = (v) => comeInLabel(v).toLowerCase();
  const el = h('select.v6-savesnap-key.v6-comein', { 'data-testid': 'v6-savesnap-comein' },
    both ? h('option', { value: 'each', text: `New: ${low(fresh)} · Update: ${low(own)}` }) : null,
    ...list.map((v) => h('option', { value: id(v), text: comeInLabel(v) })));
  el.value = both ? 'each' : id(own !== undefined && !canNew ? own : fresh);
  let chosen = false;
  pd.listen(el, 'change', () => {
    chosen = el.value !== 'each';
  });
  return {
    el,
    /** For the snapshot being saved; a choice is remembered for the next new one. */
    take(isNew) {
      if (el.value === 'each') return isNew ? fresh : own;
      const v = list.find((x) => id(x) === el.value) || null;
      if (chosen) {
        try {
          localStorage.setItem(COME_IN_KEY, v ? JSON.stringify(v) : 'once');
        } catch {
          /* storage blocked: two bars again next time */
        }
      }
      return v;
    },
  };
}

/**
 * Save snapshot (mockup "Save snapshot"; D25, D26.1): a name (suggested from what changed), what a snapshot keeps
 * (exactly what shared/scenes.js captureScene holds, with what plays now; UI-14: folded under "What it keeps"), then
 * Update "<playing>" (when a snapshot plays) / Save as new / Cancel.
 * Update keeps the snapshot's name unless the field was edited; Save as new takes the field (an empty field = no name,
 * "Scene n"). Live under Lock (D24.1).
 * @param {object} v  the v6 view context (store, controller, names, toast, host)
 * @param {{from?:'save'|'new', onClose?:() => void}} [o]
 * @returns {{el:HTMLElement, close():void}|null} null when there is no playing song
 */
export function saveSnapshotDialog(v, o = {}) {
  const { store, controller } = v;
  const sc = controller.scenes?.state();
  const song = store.currentSong();
  if (!sc || !sc.id || !song || sc.id !== song.id) return null;
  const list = scenesOf(song);
  const max = controller.scenes.max ?? 3;
  const live = controller.scenes.view(song);
  const playing = sc.n !== null ? list[sc.n] : null;
  const playingName = playing ? playing.name || say('sceneLabel', { n: sc.n + 1 }) : null;
  const suggested = suggestSnapshotName(live, song, v.names, list.map((x) => x.name).filter(Boolean),
    playing ? applyScene(song, playing) : song); // D26.1: against what played before the moves
  const wheelRouted = (() => {
    const t = song.patch.modWheel?.target;
    return typeof t === 'string' && t !== '' && t !== 'none';
  })();
  return modalDialog(v, {
    label: 'Save snapshot', testid: 'v6-savesnap', className: 'v6-savesnap', onClose: () => o.onClose?.(),
    build: (body, pd, close) => {
      let touched = false;
      const field = nameField(pd, {
        value: suggested, label: 'Snapshot name', caption: 'Suggested from what changed', maxlength: SCENE_NAME_MAX,
        // Enter = Save as new; with the song full (max snapshots) = Update the one that plays
        testid: 'v6-savesnap-name', onEnter: () => (list.length >= max && playing ? doUpdate() : doNew()),
      });
      pd.listen(field.input, 'input', () => {
        touched = true;
        setText(field.cap, field.input.value.trim() ? '' : 'No name: it shows as “Snapshot n”');
      });
      const n = live.patch.slots.filter(Boolean).length;
      const fxv = (p) => p.split('.').slice(1).reduce((o, k) => o?.[k], live.patch.fx);
      const space = matchPreset(SPACE_PRESETS, fxv);
      const echo = matchPreset(ECHO_PRESETS, fxv);
      // UI-14: a room that is no preset is the song's own, as the song bar says it (was "Custom"); UI-4: "Room"
      const spaceEcho = `Room: ${space ? space.name : 'Song’s own'} · Echo: ${echo ? echo.name : 'Song’s own'}`;
      const dr = live.drone || {};
      const droneNow = dr.mode && dr.mode !== 'off' ? `on · ${dr.mode === 'files' ? 'My Pads' : 'Synth'}` : 'off';
      // D26.1a: the drone's key follows the song's key unless one is chosen here (kept as semitones above the song's
      // key, so an Easy Transpose moves it too); preselected = the key that plays now when it is not the song's
      const keyLabel = (pc, minor) => `${keyName(pc, minor).replace(/m$/, '')} ${minor ? 'minor' : 'major'}`;
      const keySel = h('select.v6-savesnap-key', { 'aria-label': 'The drone’s key in this snapshot',
        'data-testid': 'v6-savesnap-key' },
      h('option', { value: 'follow', text: `Follows the song’s key (${keyLabel(song.hearIn, song.minor)})` }),
      ...[false, true].flatMap((mi) => Array.from({ length: 12 }, (_, pc) => h('option', {
        value: `${pc}:${mi ? 1 : 0}`, text: keyLabel(pc, mi) }))));
      const chosenNow = live.hearIn !== song.hearIn || !!live.minor !== !!song.minor;
      keySel.value = chosenNow ? `${live.hearIn}:${live.minor ? 1 : 0}` : 'follow';
      const keyShiftNow = () => {
        if (keySel.value === 'follow') return null;
        const [pc, mi] = keySel.value.split(':').map(Number);
        return { semis: mod12(pc - song.hearIn), minor: mi === 1 };
      };
      const names = live.patch.slots.filter(Boolean).map((s) => v.names.name(s.instrument));
      const keepRow = (title, small, on = true, tid = '') => h(`div.v6-keeps-r${on ? '' : '.off'}`,
        tid ? { 'data-testid': tid } : {}, h('span.v6-keeps-ck', { 'aria-hidden': 'true', text: on ? '✓' : '–' }),
        h('span', {}, h('b', { text: title }), h('small', { text: small })));
      const keeps = h('div.v6-keeps', { 'data-testid': 'v6-savesnap-keeps' },
        keepRow(`Each instrument’s level and ON / OFF (${n})`,
          names.length > 4 ? `${names.slice(0, 4).join(', ')} + ${names.length - 4} more` : names.join(', ') || '—',
          true, 'v6-keeps-levels'),
        // D26.1: the sends, the Space room / Echo with their levels, the drone's ON / sound / key (what plays now)
        keepRow('Each instrument’s Room and Echo', 'how much of each goes to the Room and the Echo', true,
          'v6-keeps-sends'),
        // ARP (D76): named only in a song that uses one
        live.patch.slots.some(noteFxWord) || song.patch.slots.some(noteFxWord)
          ? keepRow('Chord & Arp', 'which instruments play chords or arpeggios', true, 'v6-keeps-notefx') : null,
        // KNOB (D109): the same
        live.patch.slots.some((s) => s?.knob) || song.patch.slots.some((s) => s?.knob)
          ? keepRow('Tone', 'how each sound’s knob is turned', true, 'v6-keeps-knob') : null,
        // SOUNDFX (D105): the same
        live.patch.slots.some(hasSoundFx) || song.patch.slots.some(hasSoundFx)
          ? keepRow('Effects', 'which sounds go through effects of their own', true, 'v6-keeps-soundfx') : null,
        keepRow('Room and Echo', `${spaceEcho}, with their levels`, true, 'v6-keeps-fx'),
        (() => {
          // UI6-snap O5: the title says what is always kept; the key is the choice below (it follows the song's key
          // unless one is chosen), so the title no longer reads as if the key were pinned
          const r = keepRow('The drone: ON / OFF, sound and level', droneNow, true, 'v6-keeps-drone');
          r.lastChild.append(h('label.v6-keeps-key', {}, h('small', { text: 'Its key' }), keySel));
          return r;
        })(),
        wheelRouted ? keepRow('Where the wheel is', 'it moves what the wheel drives in this song', true,
          'v6-keeps-wheel')
          : keepRow('The wheel', 'not kept: the wheel drives nothing in this song', false, 'v6-keeps-wheel'),
        // UI-14: one line (it was a paragraph listing every part)
        h('p.v6-keeps-not', { 'data-testid': 'v6-savesnap-not',
          text: 'Not kept: the sounds and how each is set up, the chorus, tape and master.' }));
      // UI-14 (DESIGN-E): mid-set you want a name and Save; what a snapshot keeps (and the drone's key) is folded
      // away, closed each time it opens. Nothing in it changes what Save does by default.
      const fold = h('details.v6-keeps-fold', { 'data-testid': 'v6-savesnap-fold' },
        h('summary.v6-keeps-sum', { 'data-testid': 'v6-savesnap-more' }, 'What it keeps'), keeps);
      const comeIn = comeInSelect(pd, song, { // SNAPTIME (D98)
        ...(playing ? { own: comeInOf(song, sc.n) } : {}), canNew: list.length < max });
      const cancel = button(pd, '.ghost.v6-savesnap-cancel', 'Cancel', { 'data-testid': 'v6-savesnap-cancel' });
      pd.listen(cancel, 'click', () => close());
      const update = playing ? button(pd, '.v6-savesnap-update', `Update “${playingName}”`, {
        'data-testid': 'v6-savesnap-update', title: 'Save what you hear now over the snapshot that plays',
      }) : null;
      const saveNew = button(pd, '.plate.v6-savesnap-new', 'Save as new', { 'data-testid': 'v6-savesnap-new',
        disabled: list.length >= max,
        title: list.length >= max ? `${max} snapshots is the most a song keeps for now` : say('sceneSaveTitle',
          { n: list.length + 1 }) });
      const nameNow = () => field.input.value;
      // the playing snapshot changed under the dialog (a footswitch, the bus): Update would name the wrong one
      pd.listen(controller, 'scene', () => {
        const now = controller.scenes.state();
        if (now.id !== sc.id || now.n !== sc.n || now.count !== list.length) close();
      });
      function doUpdate() {
        if (!playing) return;
        const nm = touched ? sceneNameOf(nameNow()) : playing.name || null;
        close();
        if (controller.scenes.save(sc.n, { name: nm, keyShift: keyShiftNow(), comeIn: comeIn.take(false) })) {
          v.toast(`“${nm || say('sceneLabel', { n: sc.n + 1 })}” updated.`, 'ok', { ms: 2500 });
        }
      }
      function doNew() {
        if (list.length >= max) return;
        const nm = sceneNameOf(nameNow());
        close();
        if (controller.scenes.save(list.length, { name: nm, keyShift: keyShiftNow(), comeIn: comeIn.take(true) })) {
          v.toast(`Saved “${nm || say('sceneLabel', { n: list.length + 1 })}”. A footswitch or a tap brings it back.`,
            'ok', { ms: 3000 });
        }
      }
      if (update) pd.listen(update, 'click', doUpdate);
      pd.listen(saveNew, 'click', doNew);
      body.append(
        h('div.v6-pop-h', {}, 'Save snapshot ', h('span', { text: 'a sound you can bring back with one tap' })),
        field.el, h('label.v6-comein-row', {}, h('span', { text: 'How it comes in' }), comeIn.el), fold,
        h('div.v6-dlg-btns', {}, cancel, update, saveNew));
      return field.input;
    },
  });
}

/**
 * A one-field name dialog (the song menu's Rename…). `save(name)` gets the trimmed name; an empty one is refused.
 * @param {object} v
 * @param {{title:string, sub?:string, value:string, maxlength:number, testid:string, action?:string,
 *   save:(name:string) => void}} o
 * @returns {{el:HTMLElement, close():void}}
 */
export function nameDialog(v, o) {
  return modalDialog(v, {
    label: o.title, testid: o.testid, className: 'v6-namedlg',
    build: (body, pd, close) => {
      const go = () => {
        const nm = field.input.value.replace(/\s+/g, ' ').trim();
        if (!nm) {
          setText(field.cap, 'A name is needed.');
          field.input.focus();
          return;
        }
        close();
        o.save(nm);
      };
      const field = nameField(pd, { value: o.value, label: o.title, caption: '', maxlength: o.maxlength,
        testid: `${o.testid}-name`, onEnter: go });
      const cancel = button(pd, '.ghost', 'Cancel', { 'data-testid': `${o.testid}-cancel` });
      pd.listen(cancel, 'click', () => close());
      const ok = button(pd, '.plate', o.action || 'Save', { 'data-testid': `${o.testid}-ok` });
      pd.listen(ok, 'click', go);
      body.append(h('div.v6-pop-h', {}, `${o.title} `, o.sub ? h('span', { text: o.sub }) : null), field.el,
        h('div.v6-dlg-btns', {}, cancel, ok));
      return field.input;
    },
  });
}
