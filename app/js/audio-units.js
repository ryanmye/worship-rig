// AUHOST (2.7, D90): Audio Unit instruments, the controller's half: Settings › Audio Units (beta), the list for the
// picker (scanned when it is opened), how each place's plugin is doing (the core's `ext` events), its window, and the
// settings changed there, written into the song. The plugins themselves are RigAudioUnits.swift's, over
// window.rig.audioUnits (native-shell/95-audio-units.js): only the Mac app's own page has it.
import { auEntries, auRef, isAu } from './shared/audio-units.js';

/**
 * @param {object} o
 * @param {object} o.store
 * @param {object|null} o.engine
 * @param {object|null} o.rig
 * @param {(type:string, detail:object) => void} o.emit
 * @param {(message:string) => void} o.warn
 * @param {() => string|null} o.songId  the song that plays
 * @param {(id:string) => void} o.reload  prepare and commit that song again
 */
export function createAudioUnits({ store, engine, rig, emit, warn, songId, reload }) {
  const shell = rig && rig.audioUnits ? rig.audioUnits : null;
  const here = () => !!shell && !!engine && engine.externals === true;
  const on = () => here() && store.get().settings.audioUnits === true;
  let entries = null;
  let scanning = null;
  /** slot → {source, state, reason, tooBigKB, window} of the song that plays */
  let places = new Map();
  /** slot → the settings its plugin last reported: a store change to exactly these is not news to it */
  const reported = new Map();
  const changed = () => emit('audio-units', {});

  function enable() {
    entries = null;
    if (shell) shell.enable(store.get().settings.audioUnits === true); // (before the engine has said hello, too)
    changed();
  }
  /** Scan (names only). @returns {Promise<object[]>} picker entries */
  function load() {
    if (!on()) return Promise.resolve([]);
    if (entries) return Promise.resolve(entries);
    if (!scanning) {
      shell.enable(true); // the switch may have been turned on in this very turn
      scanning = shell.list().then((l) => {
        entries = auEntries(l);
        if (!entries.length) entries = null; // Apple's own are always there: a scan without them is asked again
        scanning = null;
        changed();
        return entries || [];
      });
    }
    return scanning;
  }

  function onExt(m) {
    if (Array.isArray(m.live)) { // a song is in place: what the one before had is over
      const live = new Set(m.live);
      for (const [i, p] of places) if (!live.has(p.source)) places.delete(i);
      shell?.keepWindows(m.live);
      return changed();
    }
    if (typeof m.saved === 'string') return onSaved(m);
    const old = places.get(m.slot);
    const same = old && old.source === m.source;
    places.set(m.slot, { source: m.source, state: m.state, reason: m.reason || '', tooBigKB: same ? old.tooBigKB : 0,
      window: !!same && old.window });
    if (same && m.state === 'failed' && old.state === 'ready' && (m.reason === 'crashed' || m.reason === 'hung')) {
      const sl = store.getSong(songId())?.patch.slots[m.slot];
      const name = isAu(sl?.instrument) ? sl.instrument.name : 'An Audio Unit';
      warn(m.reason === 'hung' ? `${name} doesn’t answer. Your other sounds play on.`
        : `${name} stopped working. Your other sounds play on.`);
    }
    return changed();
  }
  function onSaved(m) {
    const sl = store.getSong(m.song)?.patch.slots[m.slot];
    if (!isAu(sl?.instrument) || sl.instrument.id !== m.instrument) return; // the place has another sound by now
    if (m.song === songId()) reported.set(m.slot, m.saved);
    store.set(`songs.${m.song}.patch.slots.${m.slot}.instrument.state`, m.saved);
  }
  shell?.on((e) => {
    for (const [i, p] of places) {
      if (p.source !== e.source) continue;
      if (e.type === 'tooBig') places.set(i, { ...p, tooBigKB: e.kb });
      if (e.type === 'window') places.set(i, { ...p, window: !!e.open });
      changed();
    }
  });

  return {
    enable, load, onExt,
    /** This app plays them (the Mac's, with a core that takes them). */
    get here() { return here(); },
    get on() { return on(); },
    /** The picker's entries, or null before the first scan. */
    list: () => (on() ? entries : null),
    /** 'au:<id>' from the picker as the song stores it: with its name, for a computer that doesn't have it. */
    ref(value) {
      const id = String(value).slice(3);
      const e = (entries || []).find((x) => x.ref.id === id);
      return auRef({ type: 'au', id, name: e?.name, maker: e?.maker });
    },
    /** @param {number} i the place, in the song that plays */
    status(i) {
      const p = places.get(i) || { state: 'loading', reason: '', tooBigKB: 0, window: false };
      return { here: here(), on: on(), ...p };
    },
    async openWindow(i, title) {
      const p = places.get(i);
      if (!on() || !p || p.state !== 'ready') return false;
      const r = await shell.openWindow(p.source, title);
      if (r && r.error) warn('Its window could not be opened. Try again in a moment.');
      return !(r && r.error);
    },
    retry() {
      const id = songId();
      if (id && on()) reload(id);
    },
    /** A new song (or sound) is committed: what plugins said before is about other places. */
    committed: () => reported.clear(),
    /** Whether `b`'s plugin settings differ from `a`'s in a way the plugin doesn't know (Undo, Revert, an import). */
    stateChanged(a, b) {
      if (!here()) return false;
      return (b?.slots || []).some((y, i) => {
        const x = a?.slots?.[i];
        if (!isAu(x?.instrument) || !isAu(y?.instrument) || x.instrument.id !== y.instrument.id) return false;
        const s = y.instrument.state || '';
        return s !== (x.instrument.state || '') && s !== reported.get(i);
      });
    },
  };
}
