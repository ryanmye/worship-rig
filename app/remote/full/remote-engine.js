// The full remote's engine stub (D49; native/docs/lanes/REMOTE-FULL.md §4.5, §9 step 5). The remote makes no sound:
// views read the engine directly in a few places, and this answers them from what the Mac sent, so they degrade the
// way §4.5 says:
// - listInstruments(): the Mac's list from the snapshot (`inst`); 'instruments' fires when a new one differs (the
//   cache rule in views/edit/CONTRACT.md: views re-read on 'ready' / 'instruments').
// - getRuntimeState(), wheelValues(), drone.cfg: neutral values (the ctl carries none of them yet; §4.5 has them
//   from the ctl later).
// - getEqResponse, getSlotPlayRange, eqAudition, auditionNote, slotAnalysers, reloadManifests: absent, so views that
//   feature-detect them (eq-keyboard computes its curve and greyed zones from the store) do without.
// - analyserL / analyserR / ctx / slotLevel (the meter + spectrum feed) come with §9 step 9: absent until then, as on
//   an engine without analysers.
// Pure (no DOM, no Web Audio).

/** Engine members a remote page never has (views must feature-detect them): §4.5. */
export const ABSENT = Object.freeze(['getEqResponse', 'getSlotPlayRange', 'eqAudition', 'auditionNote',
  'slotAnalysers', 'reloadManifests', 'analyserL', 'analyserR', 'ctx', 'slotLevel']);

const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * @returns {EventTarget & {listInstruments:Function, setInstruments:Function, getRuntimeState:Function,
 *   wheelValues:Function, getParam:Function, drone:object, ready:boolean, remote:true}}
 */
export function createRemoteEngine() {
  const e = new EventTarget();
  let inst = [];
  Object.assign(e, {
    remote: true,
    ready: false,
    /** The Mac's instruments (snapshot `inst`), as the real engine lists them. */
    listInstruments: () => inst.slice(),
    /**
     * A snapshot's list: kept; 'ready' the first time, 'instruments' when it changed.
     * @param {Array} list
     */
    setInstruments(list) {
      const next = Array.isArray(list) ? list : [];
      const first = !e.ready;
      const changed = !same(next, inst);
      inst = next;
      e.ready = true;
      if (first) e.dispatchEvent(new Event('ready'));
      else if (changed) e.dispatchEvent(new Event('instruments'));
    },
    // the shapes of engine/audio.js getRuntimeState / wheelValues, at rest (the wheel readout is §3.2's ctl feed)
    getRuntimeState: () => ({ wheel: { mod: 1, expr: 1, vol: 1 }, modOwner: null, faded: false }),
    wheelValues: () => ({ mod: 1, expr: 1, vol: 1, owner: null, swelling: false }),
    pedal: false,
    getParam: () => null,
    drone: Object.freeze({ cfg: Object.freeze({ mode: null }) }),
  });
  return e;
}
