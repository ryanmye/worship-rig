// AUHOST (2.7, D90): Audio Unit instruments, the pure half: what a song keeps about one
// (`slot.instrument = {type:'au', id, name, maker, state}`), the picker's entries, and the one sentence a place shows.
// `id` is "<sub type>-<maker>" in hex, `state` the plugin's own settings as text ("z1:…", RigAudioUnitFormat.swift).

export const AU_GROUP = 'Audio Units';
/** The most characters of settings a song keeps for one of them (RigAudioUnitFormat.stateMaxChars; a chart's limit). */
export const AU_STATE_MAX = 65536;
const NAME_MAX = 80;
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{8}$/;
const STATE_RE = /^z1:[A-Za-z0-9+/]*={0,2}$/;

/** @param {*} ref @returns {boolean} */
export const isAu = (ref) => !!ref && typeof ref === 'object' && ref.type === 'au';
const words = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, NAME_MAX) : '');

/**
 * An Audio Unit reference as a song stores it, or null when it is none. Settings that are too long or no settings are
 * dropped: the plugin then starts with its own.
 * @param {*} raw
 * @returns {{type:'au', id:string, name:string, maker?:string, state?:string}|null}
 */
export function auRef(raw) {
  if (!isAu(raw) || typeof raw.id !== 'string' || !ID_RE.test(raw.id)) return null;
  const out = { type: 'au', id: raw.id, name: words(raw.name) || 'Audio Unit' };
  const maker = words(raw.maker);
  if (maker) out.maker = maker;
  if (typeof raw.state === 'string' && raw.state.length <= AU_STATE_MAX && STATE_RE.test(raw.state)) {
    out.state = raw.state;
  }
  return out;
}

/** The shell's list as picker entries (engine.listInstruments()' shape), by maker then name. */
export function auEntries(list) {
  const out = [];
  const seen = new Set();
  for (const x of Array.isArray(list) ? list : []) {
    const ref = auRef({ type: 'au', id: x && x.id, name: x && x.name, maker: x && x.maker });
    if (!ref || seen.has(ref.id)) continue;
    seen.add(ref.id);
    out.push(auEntry(ref));
  }
  const by = (a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true });
  return out.sort((a, b) => by(a.maker, b.maker) || by(a.name, b.name));
}

/** The entry of one: also for a place whose plugin isn't on this computer. @param {object} ref */
export function auEntry(ref) {
  const r = auRef(ref);
  return r && { ref: { type: 'au', id: r.id }, name: r.name, maker: r.maker || 'Other makers', group: AU_GROUP, params: [] };
}

/**
 * What a place with an Audio Unit says, and what can be done about it.
 * @param {{name:string}} ref
 * @param {{here:boolean, on:boolean, state?:string, reason?:string, tooBigKB?:number}} x  here: this app can play them
 *   (the Mac's); on: Settings › Audio Units; state / reason: the core's `ext` event
 * @returns {{text:string, tone:'ok'|'wait'|'bad', window:boolean, retry:boolean, settings:boolean}}
 */
export function auSentence(ref, x) {
  const n = (ref && ref.name) || 'This Audio Unit';
  const say = (text, tone, more = {}) => ({ text, tone, window: false, retry: false, settings: false, ...more });
  if (!x.here) return say(`${n} is an Audio Unit: it plays in Worship Rig on the Mac.`, 'bad');
  if (!x.on || x.reason === 'off') {
    return say(`Audio Units are off, so ${n} is silent.`, 'bad', { settings: true });
  }
  if (x.state === 'ready') {
    return x.tooBigKB > 0
      ? say(`Its settings are too big to keep in the song (${x.tooBigKB} KB; the most is ${AU_STATE_MAX / 1024} KB). `
        + 'Save them as a preset in its window.', 'bad', { window: true })
      : say('You set its sound in its own window. The song keeps what you change there.', 'ok', { window: true });
  }
  if (x.state !== 'failed') return say(`Loading ${n}…`, 'wait');
  switch (x.reason) {
    case 'missing': return say(`${n} isn’t on this Mac, so this place is silent. Install it, or pick another sound.`, 'bad',
      { retry: true });
    case 'crashed': return say(`${n} stopped working, so this place is silent.`, 'bad', { retry: true });
    case 'hung': return say(`${n} doesn’t answer, so this place is silent.`, 'bad', { retry: true });
    default: return say(`${n} could not be loaded, so this place is silent.`, 'bad', { retry: true });
  }
}

/** A song for a phone or another feed: without the plugins' settings (64 K characters each, and nobody's there). */
export function withoutAuState(song) {
  const slots = song && song.patch && song.patch.slots;
  if (!Array.isArray(slots) || !slots.some((s) => s && isAu(s.instrument) && 'state' in s.instrument)) return song;
  return { ...song, patch: { ...song.patch, slots: slots.map(slotWithoutAuState) } };
}
export function slotWithoutAuState(slot) {
  if (!slot || !isAu(slot.instrument) || !('state' in slot.instrument)) return slot;
  const { state, ...instrument } = slot.instrument;
  return { ...slot, instrument };
}

/**
 * A slot written by a remote, which never saw the settings: the Mac's own stay with the same plugin, and none are taken
 * from outside.
 * @param {object|null} next
 * @param {object|null} cur  the Mac's slot at that place
 * @param {object[]} [slots]  the song's slots, for one the remote moved here
 */
export function keepAuState(next, cur, slots = []) {
  if (!next || !isAu(next.instrument)) return next;
  const has = (s) => s && isAu(s.instrument) && s.instrument.id === next.instrument.id;
  const from = has(cur) ? cur : slots.find(has);
  const { state, ...instrument } = next.instrument;
  if (from && from.instrument.state) instrument.state = from.instrument.state;
  return { ...next, instrument };
}
