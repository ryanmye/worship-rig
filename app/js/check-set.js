// CHECK (Rig 2.13, D111): the facts for shared/check-set.js, read when somebody asks and never by itself: the store, the
// controller's status, the engine's lists, and what the Mac or iPad says about itself (rig.readiness). Changes nothing.
import { checkSet, forPhone } from './shared/check-set.js';
import { stageName, humanizeId } from './shared/instrument-names.js';
import { songAt } from './shared/place-keys.js';
import { audioLamp, midiLamp, readyLamp } from './lamps.js';

const refKey = (ref) => `${ref.type}:${ref.id}`;

/**
 * @param {object} o
 * @param {object} o.store
 * @param {object} o.controller  status, songReady, midiOutRouting, audioUnits
 * @param {object|null} o.engine
 * @param {EventTarget|null} o.midi
 * @param {object|null} o.rig
 * @param {object|null} o.nav  navigator
 */
export function createCheckSet({ store, controller, engine, midi, rig, nav }) {
  /** Since the start: was a key heard, a sustain pedal seen? */
  const heard = { key: false, pedal: false };
  const cbs = new Set();
  const hear = (k) => {
    if (heard[k]) return;
    heard[k] = true;
    for (const fn of [...cbs]) fn({ ...heard });
  };
  midi?.addEventListener?.('noteon', (e) => e.detail?.velocity !== 0 && hear('key'));
  midi?.addEventListener?.('cc', (e) => e.detail?.cc === 64 && hear('pedal'));

  function songs() {
    const st = store.get();
    const sl = store.currentSetlist();
    const set = sl && sl.songIds.length ? sl : null;
    const seen = new Set();
    // a place's own key counts for the pads; a skipped place isn't played
    return store.navIds().map((id, i) => ({ id, i })).filter(({ id, i }) => !(set?.skip || []).includes(i) && !seen.has(id) && seen.add(id))
      .map(({ id, i }) => songAt(st, set, i, id)).filter(Boolean);
  }
  function broken(refs) {
    const cache = engine?.cache;
    const samplers = engine?.registry?.samplers;
    if (!cache?.failed?.has || !samplers) return [];
    return refs.filter((ref) => ref.type === 'sampler' && (samplers.get(ref.id)?.layers || [])
      .some((L) => (L.samples || []).some((s) => cache.failed.has(s.url)))).map(refKey);
  }
  /** A promise's value, or undefined when it fails or takes too long (a scan, a shell that is gone). */
  const soon = (p, ms = 3000) => Promise.race([Promise.resolve(p).catch(() => undefined), new Promise((r) => setTimeout(r, ms))]);

  async function facts() {
    const s = controller.status;
    const st = store.get();
    const list = songs();
    const inst = engine?.listInstruments?.() || [];
    const byKey = new Map(inst.filter((x) => x?.ref).map((x) => [refKey(x.ref), x]));
    const refs = list.flatMap((x) => x.patch.slots.filter(Boolean).map((sl) => sl.instrument));
    const f = { songs: list, nameOf: (ref) => {
      const e = byKey.get(refKey(ref));
      return e ? stageName(e.name, ref) : ref.name || humanizeId(String(ref.id).replace(/^user:/, ''));
    } };
    if (byKey.size) f.instruments = [...byKey.keys()];
    f.broken = broken(refs);
    if (refs.some((r) => r.type === 'au')) {
      const au = controller.audioUnits;
      if (!au?.here) f.web = true;
      else if (!au.on) f.unitsOff = true;
      else f.units = (await soon(au.load(), 8000))?.map((x) => refKey(x.ref));
    }
    // what the three lamps in the top bar say, by their own rule
    f.lamps = { midi: midiLamp(s.midi), audio: audioLamp(s, engine?.ctx?.state), ready: readyLamp(s) };
    f.latency = Math.round(Number(s.latencyMs) || 0);
    f.closed = engine?.ctx?.state === 'closed' && rig?.shell === 'native';
    f.window = s.instance === 'secondary';
    f.unsaved = !!(s.library?.readOnly || s.library?.persistError);
    f.midi = { inputs: (s.midi?.inputs || []).filter((i) => i && i.selected && i.state !== 'disconnected').map((i) => i.name) };
    const outs = controller.midiOutRouting?.();
    if (outs?.available) f.ports = outs.ports;
    const files = engine?.drone?.files;
    if (files) {
      // the drone's own rule: the relative key's pad does as well
      f.pads = { count: files.size, has: (pc, minor) => files.has(`${pc}|${!!minor}`)
        || files.has(minor ? `${(pc + 3) % 12}|false` : `${(pc + 9) % 12}|true`) };
    }
    f.charts = st.settings.chartView !== false;
    // as the lamp has it: a set too big to keep whole is ready without every song loaded
    f.loading = !s.ready ? list.map((x) => x.id).filter((id) => controller.songReady(id) === false) : [];
    const out = st.settings.outputDeviceId;
    if (rig?.shell !== 'native' && out && out !== 'default' && nav?.mediaDevices?.enumerateDevices) {
      const devs = await soon(nav.mediaDevices.enumerateDevices());
      const outsNow = (devs || []).filter((d) => d.kind === 'audiooutput');
      if (outsNow.length) f.outputAway = !outsNow.some((d) => d.deviceId === out);
    }
    const m = typeof rig?.readiness === 'function' ? await soon(rig.readiness()) : null;
    if (m && !m.error) {
      f.muted = m.muted === true;
      if (m.outputAway === true) f.outputAway = true;
      if (m.battery && Number.isFinite(m.battery.percent)) f.battery = { percent: m.battery.percent };
      f.lowPower = m.lowPower === true;
      if (Number.isFinite(m.freeBytes)) f.freeBytes = m.freeBytes;
    }
    return f;
  }

  return {
    /** @returns {Promise<{ok:boolean, list:object[], songs:number, heard:{key:boolean, pedal:boolean}}>} ok: nothing to say */
    async check() {
      const f = await facts();
      const list = checkSet(f);
      return { ok: !list.length, list, songs: f.songs.length, heard: { ...heard } };
    },
    /** The same for a phone (remote-ops.js 'checkSet'). */
    async phone() {
      const r = await this.check();
      return { ...r, list: forPhone(r.list) };
    },
    heard: () => ({ ...heard }),
    onHeard(fn) {
      cbs.add(fn);
      return () => cbs.delete(fn);
    },
  };
}
