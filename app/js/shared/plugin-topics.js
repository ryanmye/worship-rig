// Plugin API 1.0, integrations (lane PL7; Rig 2.1 draft): what an integration's `rig.get {what}` answers and what its
// `state.<topic>` events carry. Pure: no DOM, no store, no engine.
//
// The values come from remote-host.js's own feed, never from the store directly (one state path, PLUGINS-PROPOSAL
// §2.1): plugin-actions.js gives its remote-host instance a `publish` that keeps a mirror here, exactly as a phone does
// (a `snap` as the base, then `patch` and `ctl` frames), so a plugin sees what remote-host shows a trusted phone and
// nothing more (mirrorState already leaves out device-local settings and notes history). Each topic is a small,
// fixed view of that mirror, built field by field (an allowlist, like remote-host's remoteStatus), and capped so its
// event fits in one 64 KiB message (api.md §8.1).
//
//   song            the current song: {id, name, key, playKey, tempo, timeSig, index, cued, places}; places
//                   (PLAYNOTES 2.2) = its filled places: [{place, name, kind, group, muted}] (play.notes `place`)
//   setlist         the current setlist: {id, name, index, songs: [{id, name, key, tempo}], more}
//   snapshot        the playing song's snapshot: {songId, n, count} (n is 0-based, null when none plays)
//   transport       the click and the tempo: {click: {on, counting, available}, tempo, timeSig}
//   lock            Perform Lock: {locked}
//   library.index   every song's name, id, key and tempo (permissions.md: "only names, ids, keys and tempo"):
//                   {songs: [{id, name, key, tempo}], more}
//   library.charts  the current song's chart: {id, name, chart: {text, format?, key?} | null, truncated}

import { keyName } from './music.js';
import { songAt } from './place-keys.js';
import { humanizeId, kindOf, stageName } from './instrument-names.js';

/** permissions.md `read` (integrations): the topics, in the spec's order. */
export const TOPICS = Object.freeze(['song', 'setlist', 'snapshot', 'transport', 'lock', 'library.index',
  'library.charts']);

/**
 * The most UTF-8 bytes a topic's value may take as JSON: the event envelope ({"v":1,"t":"event","name":
 * "state.library.charts","data":…}) adds under 70, so the event stays inside api.md §8.1's 64 KiB.
 */
export const VALUE_MAX_BYTES = 64 * 1024 - 1024;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/**
 * A string cut to `max` UTF-16 units, never inside a surrogate pair: a lone high surrogate can't be encoded as UTF-8,
 * and Swift dropped the whole event (or never answered rig.get) for one (pl7-security-midway S7).
 */
const str = (v, max = 200) => {
  if (typeof v !== 'string') return null;
  const s = v.slice(0, max);
  return /[\ud800-\udbff]$/.test(s) ? s.slice(0, -1) : s;
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const int = (v) => (Number.isInteger(v) ? v : null);
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** UTF-8 bytes of a string (no TextEncoder needed). */
export function utf8Bytes(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff) {
      n += 4;
      i += 1;
    } else n += 3;
  }
  return n;
}
const bytesOf = (v) => utf8Bytes(JSON.stringify(v));

/** A remote-host feed mirror: {lib, ctl, seq, inst} (inst: the snap's instrument list, for the places' names). */
export function createMirror() {
  return { lib: null, ctl: null, seq: null, inst: null };
}

function setIn(root, path, value) {
  const segs = path.split('.');
  if (segs.some((s) => BAD_KEYS.has(s) || s === '')) return;
  let o = root;
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i];
    let next = Array.isArray(o) && /^\d+$/.test(s) ? o[Number(s)] : (hasOwn(o, s) ? o[s] : undefined);
    if (next === null || typeof next !== 'object') {
      next = {};
      o[s] = next;
    }
    o = next;
  }
  o[segs[segs.length - 1]] = value;
}

function delIn(root, path) {
  const segs = path.split('.');
  if (segs.some((s) => BAD_KEYS.has(s) || s === '')) return;
  let o = root;
  for (let i = 0; i < segs.length - 1; i++) {
    o = o && typeof o === 'object' && hasOwn(o, segs[i]) ? o[segs[i]] : null;
    if (!o) return;
  }
  if (o && typeof o === 'object') delete o[segs[segs.length - 1]];
}

/**
 * One frame remote-host published (its JSON text or the object), into the mirror.
 * @param {{lib:object|null, ctl:object|null, seq:number|null}} m
 * @param {string|object} frame
 * @returns {'snap'|'patch'|'ctl'|'gap'|null} what changed; 'gap' = a patch out of order (ask for a new snap)
 */
export function applyFeed(m, frame) {
  let f = frame;
  // a frame parsed here is ours already; an object handed in (tests) is copied, so the mirror never aliases it
  const copy = typeof frame === 'string' ? (v) => v : structuredCloneish;
  if (typeof frame === 'string') {
    try {
      f = JSON.parse(frame);
    } catch {
      return null;
    }
  }
  if (!isObj(f)) return null;
  if (f.t === 'snap' && isObj(f.lib)) {
    m.lib = copy(f.lib);
    m.ctl = isObj(f.ctl) ? f.ctl : m.ctl;
    m.seq = int(f.seq);
    if (Array.isArray(f.inst)) m.inst = copy(f.inst);
    return 'snap';
  }
  if (f.t === 'patch') {
    if (!m.lib || m.seq === null || f.seq !== m.seq + 1) return m.lib ? 'gap' : null;
    m.seq = f.seq;
    for (const e of Array.isArray(f.set) ? f.set : []) {
      if (Array.isArray(e) && typeof e[0] === 'string') setIn(m.lib, e[0], copy(e[1]));
    }
    for (const p of Array.isArray(f.del) ? f.del : []) if (typeof p === 'string') delIn(m.lib, p);
    return 'patch';
  }
  if (f.t === 'ctl') {
    m.ctl = f;
    return 'ctl';
  }
  return null;
}

function structuredCloneish(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}

const songOf = (lib, id) => (typeof id === 'string' && isObj(lib?.songs) && hasOwn(lib.songs, id)
  && isObj(lib.songs[id]) ? lib.songs[id] : null);
const pc = (v) => (Number.isInteger(v) && v >= 0 && v <= 11 ? v : null);

/** A song as every list shows it: {id, name, key, tempo}. */
function brief(id, s) {
  const hear = pc(s.hearIn) ?? pc(s.playIn) ?? 0;
  return { id, name: str(s.name) ?? '', key: keyName(hear, s.minor === true), tempo: num(s.tempo) };
}

/** SETS (D102): the song at a place of the current setlist, in the key it has there. */
const atPlace = (lib, sl, id, i) => songAt(lib, sl.sl, i, id);

/** The most places a song has (shared/params.js MAX_SLOTS). */
const MAX_PLACES = 16;
/**
 * PLAYNOTES (2.2): a song's filled places, as a plugin aims notes at them (play.notes `place`): {place (0-based,
 * the song's slots.<place>), name (the stage name Perform shows), kind (instrument-names.js kindOf), group (the
 * picker group), muted}. Empty places are left out.
 */
function placesOf(song, inst) {
  const slots = Array.isArray(song?.patch?.slots) ? song.patch.slots : [];
  const byRef = new Map();
  for (const e of Array.isArray(inst) ? inst : []) {
    if (isObj(e) && isObj(e.ref) && typeof e.ref.id === 'string') byRef.set(`${e.ref.type}:${e.ref.id}`, e);
  }
  const out = [];
  for (let i = 0; i < Math.min(slots.length, MAX_PLACES); i++) {
    const sl = slots[i];
    const ref = isObj(sl) && isObj(sl.instrument) && typeof sl.instrument.id === 'string' ? sl.instrument : null;
    if (!ref) continue;
    const e = byRef.get(`${ref.type}:${ref.id}`) || null;
    const before = num(sl.gainBeforeMute) ?? num(sl.mutedGain);
    const muted = sl.muted === true || (sl.muted === undefined && sl.gain === 0 && before !== null);
    out.push({
      place: i,
      name: str(stageName(e && typeof e.name === 'string' ? e.name : ref.type === 'au' ? ref.name : humanizeId(ref.id), ref),
        80) ?? '',
      kind: kindOf(e || { ref }),
      group: str(e && typeof e.group === 'string' ? e.group : '', 40) ?? '',
      muted,
    });
  }
  return out;
}

/** As many items of `list` as fit in `budget` bytes of JSON; `more` when some didn't. */
function capped(items, budget) {
  const out = [];
  let used = 2;
  for (const it of items) {
    const b = bytesOf(it) + 1;
    if (used + b > budget) return { items: out, more: true };
    out.push(it);
    used += b;
  }
  return { items: out, more: false };
}

function currentSetlist(lib) {
  const id = lib?.settings?.currentSetlistId;
  const sl = typeof id === 'string' && isObj(lib.setlists) && hasOwn(lib.setlists, id) ? lib.setlists[id] : null;
  return isObj(sl) ? { id, sl } : null;
}

/**
 * The value of `topic` for this mirror (null when there is nothing to say: no library yet, no current song).
 * @param {string} topic one of TOPICS
 * @param {{lib:object|null, ctl:object|null}} m
 * @returns {*}
 */
export function topicValue(topic, m) {
  const lib = m.lib;
  const ctl = isObj(m.ctl) ? m.ctl : {};
  const settings = isObj(lib?.settings) ? lib.settings : {};
  const curId = typeof settings.currentSongId === 'string' ? settings.currentSongId : null;
  const cur = songOf(lib, curId);
  switch (topic) {
    case 'song': {
      if (!cur) return null;
      const b = brief(curId, cur);
      const sl = currentSetlist(lib);
      const index = sl && Number.isInteger(settings.setlistIndex) && settings.setlistIndex >= 0
        ? settings.setlistIndex : null;
      const gt = isObj(ctl.goTarget) ? ctl.goTarget : null;
      return {
        ...b,
        playKey: keyName(pc(cur.playIn) ?? 0, cur.minor === true),
        timeSig: str(cur.timeSig, 8),
        index,
        cued: gt && gt.cued && typeof gt.id === 'string' ? gt.id : null,
        places: placesOf(cur, m.inst),
      };
    }
    case 'setlist': {
      const sl = currentSetlist(lib);
      if (!sl) return null;
      const ids = Array.isArray(sl.sl.songIds) ? sl.sl.songIds : [];
      const songs = ids.map((id, i) => songOf(lib, id) && brief(id, atPlace(lib, sl, id, i))).filter(Boolean);
      const head = { id: sl.id, name: str(sl.sl.name) ?? '',
        index: Number.isInteger(settings.setlistIndex) ? settings.setlistIndex : -1 };
      const c = capped(songs, VALUE_MAX_BYTES - bytesOf(head) - 40);
      return { ...head, songs: c.items, more: c.more };
    }
    case 'snapshot': {
      const sc = isObj(ctl.scenes) ? ctl.scenes : null;
      if (!sc) return null;
      return { songId: str(sc.id), n: int(sc.n), count: int(sc.count) ?? 0 };
    }
    case 'transport': {
      const c = isObj(ctl.status) && isObj(ctl.status.click) ? ctl.status.click : {};
      return { click: { on: c.on === true, counting: c.counting === true, available: c.available === true },
        tempo: cur ? num(cur.tempo) : null, timeSig: cur ? str(cur.timeSig, 8) : null };
    }
    case 'lock':
      return { locked: ctl.locked === true };
    case 'library.index': {
      if (!lib) return null;
      const order = Array.isArray(lib.songOrder) ? lib.songOrder : [];
      const songs = order.map((id) => songOf(lib, id) && brief(id, songOf(lib, id))).filter(Boolean);
      const c = capped(songs, VALUE_MAX_BYTES - 40);
      return { songs: c.items, more: c.more };
    }
    case 'library.charts': {
      if (!cur) return null;
      const ch = isObj(cur.chart) && typeof cur.chart.text === 'string' ? cur.chart : null;
      const out = { id: curId, name: str(cur.name) ?? '', chart: null, truncated: false };
      if (ch) {
        out.chart = { text: ch.text };
        if (typeof ch.format === 'string') out.chart.format = str(ch.format, 32);
        if (typeof ch.key === 'string') out.chart.key = str(ch.key, 16);
        // a chart over the budget is cut (whole characters), and says so
        let over = bytesOf(out) - VALUE_MAX_BYTES;
        while (over > 0) {
          const t = out.chart.text;
          out.chart.text = t.slice(0, Math.max(0, t.length - Math.max(64, Math.ceil(over / 3))));
          if (/[\ud800-\udbff]$/.test(out.chart.text)) out.chart.text = out.chart.text.slice(0, -1);
          out.truncated = true;
          over = bytesOf(out) - VALUE_MAX_BYTES;
        }
      }
      return out;
    }
    default:
      return undefined;
  }
}

/**
 * The topics whose value may have changed for a feed change (a cheap filter: unchanged values are also filtered by
 * comparing their JSON).
 * @param {'snap'|'patch'|'ctl'} what
 * @returns {Array<string>}
 */
export function topicsFor(what) {
  if (what === 'ctl') return ['song', 'snapshot', 'transport', 'lock'];
  return TOPICS.slice();
}
