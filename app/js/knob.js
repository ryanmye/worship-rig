// KNOB (2.13, D109): between the song and the engine. The song keeps a sound's settings as they are and one number beside
// them (slots.<i>.knob); the engine only knows settings. This turns the one into the other: a patch before it is prepared,
// and every slot setting the controller sends on its way out. Whoever moves something (a fader, Edit, a snapshot gliding in,
// a learned pedal) sends the song's own value as ever; what goes out has the knob in it. No knob in the song: everything
// passes as it is.
import { knobOf, knobRows, knobSlot } from './shared/one-knob.js';

const SLOT_RE = /^slots\.(\d+)\.(.+)$/;
const put = (o, segs, v) => {
  const out = { ...(o || {}) };
  if (segs.length > 1) out[segs[0]] = put(out[segs[0]], segs.slice(1), v);
  else out[segs[0]] = v;
  return out;
};

/**
 * @param {{metaOf:(ref:object) => object|null}} o  metaOf: the listInstruments() entry of an instrument
 */
export function createKnob({ metaOf }) {
  /** Per place, since the last commit: the slot with the song's own values, the knob, and the rows the engine was given. */
  let places = [];
  const meta = (slot) => {
    try {
      return metaOf(slot.instrument) || null;
    } catch {
      return null;
    }
  };
  return {
    /** The patch as the engine gets it. @param {object} patch @returns {object} the same one when no sound has a knob */
    patch(patch) {
      if (!patch || !Array.isArray(patch.slots) || !patch.slots.some((s) => s && s.knob !== undefined)) return patch;
      return { ...patch, slots: patch.slots.map((s) => (s && s.knob !== undefined ? knobSlot(s, meta(s)) : s)) };
    },
    /** A patch was committed (as the controller had it, before patch()). @param {object} patch */
    committed(patch) {
      places = (patch?.slots || []).map((slot) => {
        if (!slot) return null;
        const at = knobOf(slot.knob);
        return { slot, at, rows: at ? knobRows(slot, meta(slot), at) : null };
      });
    },
    /**
     * What to send for a slot setting. @param {string} path @param {*} v the song's own value
     * @returns {Array<[string, *]>|null} null: as it is
     */
    expand(path, v) {
      const m = SLOT_RE.exec(String(path));
      const p = m && places[Number(m[1])];
      if (!m || !p) return m && m[2] === 'knob' ? [] : null;
      const rel = m[2];
      if (rel === 'knob') p.at = knobOf(v);
      else p.slot = put(p.slot, rel.split('.'), v);
      if (!p.rows) {
        if (rel !== 'knob') return null;
        if (!p.at) return [];
        // the first turn: the EQ goes out whole (the engine may still have it in the form songs had it before bands)
        p.rows = Object.fromEntries(Object.entries(knobRows(p.slot, meta(p.slot), 0)).filter(([k]) => !k.startsWith('eq.')));
      }
      const next = knobRows(p.slot, meta(p.slot), p.at);
      const out = Object.entries(next).filter(([k, x]) => k === rel || p.rows[k] !== x);
      p.rows = next;
      if (rel !== 'knob' && !(rel in next)) out.push([rel, v]);
      return out.map(([k, x]) => [`slots.${m[1]}.${k}`, x]);
    },
  };
}
