#!/usr/bin/env node
// Opt-in measurement (not a test, not in run-all): how fast and how clean "Next" is, with the real store and controller
// on the real core (rig-devhost, null audio at real-time pace, nothing is heard).
//   node test/unit/engine-bridge/next-song-bench.mjs --bin <rig-devhost> --work <scratch dir> [--songs 12]
//        [--scenario cold,warm,walk,small,back,soak] [--switches 300] [--seed 1] [--json out.json]
// The large songs are COPIES of the bundled pianos under names of their own (made in --work, never committed), so every
// song has files of its own to decode, as a set of different sampled sounds has.
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { BridgeEngine } from '../../../app/js/engine-bridge/bridge-engine.js';
import { websocketTransport } from '../../../app/js/engine-bridge/ws-transport.js';
import { createController } from '../../../app/js/controller.js';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { MidiInput } from '../../../app/js/midi.js';
import { blankSong } from '../../../app/js/presets.js';
import { defaultSlot } from '../../../app/js/shared/params.js';
import { startDevhost, REPO } from './devhost-proc.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => (args.includes(n) ? args[args.indexOf(n) + 1] : d);
const WORK = path.resolve(opt('--work', path.join(REPO, 'native/core/build-t09/next-bench')));
const N = Number(opt('--songs', 12));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const r1 = (x) => Math.round(x * 10) / 10;

/** One pack per song: `sounds` = bundled ids copied under it. */
function makePacks(sounds) {
  const root = path.join(WORK, 'packs');
  const rows = JSON.parse(fs.readFileSync(path.join(REPO, 'app/samples/manifest.json'), 'utf8')).instruments;
  for (let i = 0; i < N; i++) {
    const dir = path.join(root, `set${i + 1}`);
    const man = path.join(dir, 'manifest.json');
    const instruments = sounds.map((id) => {
      const row = rows.find((x) => x.id === id);
      return { ...row, id: `s${i + 1}-${id}`, name: `Song ${i + 1} ${row.name}` };
    });
    if (!fs.existsSync(man)) {
      for (const id of sounds) fs.cpSync(path.join(REPO, 'app/samples', id), path.join(dir, id), { recursive: true });
    }
    fs.writeFileSync(man, JSON.stringify({ instruments }));
  }
  return root;
}

const SOUNDS = { mid: ['salamander-piano'], large: ['salamander-piano', 'upright-piano'] };

function songsOf(kind) {
  return Array.from({ length: N }, (_, i) => {
    const s = blankSong({ name: `${kind} ${i + 1}`, playIn: (i * 5) % 12, hearIn: (i * 5) % 12, tempo: 66 + i * 3 });
    if (kind === 'small') {
      const ids = ['warm-pad', 'glass-pad', 'juno-pad', 'strings'];
      s.patch.slots = [defaultSlot(0, { type: 'sampler', id: ['ep-rhodes', 'bright-piano', 'harp', 'vibes'][i % 4] }),
        defaultSlot(1, { type: 'synth', id: ids[i % 4] })];
    } else {
      s.patch.slots = [...SOUNDS[kind].map((id, k) => defaultSlot(k, { type: 'sampler', id: `user:s${i + 1}-${id}` })),
        defaultSlot(1, { type: 'synth', id: 'warm-pad' })];
    }
    return s;
  });
}

/** Boot a rig: devhost + store with one set of N songs + controller. */
export async function boot({ kind, bin, extra = [] }) {
  const root = makePacks(SOUNDS.large);
  const host = await startDevhost({ bin, extra: ['--song-memory', '1638', '--user-samples', root, '--recordings', path.join(WORK, 'rec'), ...extra] });
  const engine = new BridgeEngine({ transport: websocketTransport({ url: host.wsUrl }), app: 'next-song-bench' });
  await engine._hello;
  const store = createStore({ storage: memoryStorage(), requestIdle: null, warn: () => {}, autoFlush: false });
  const ids = songsOf(kind).map((s) => store.addSong(s, { toSetlist: false }));
  store.addSetlist('Bench', ids, { select: true });
  store.selectSongId(ids[0], 0);
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const doc = Object.assign(new EventTarget(), { body: {}, documentElement: {}, activeElement: null, visibilityState: 'visible' });
  const warns = [];
  const ctl = createController({ store, engine, midi, recorder: null, doc, nav: null, win: new EventTarget(), rig: null });
  ctl.addEventListener('warn', (e) => warns.push(e.detail.message));
  const selected = [];
  ctl.addEventListener('songSelected', (e) => selected.push({ id: e.detail.id, t: performance.now() }));
  return {
    host, engine, store, ctl, ids, warns, selected,
    stats: async () => (await engine._req('get', { what: 'stats' })) || engine._debugStats(),
    async stop() {
      engine._dispose();
      await host.stop();
    },
  };
}

/** Press Next (or Prev) and wait for the new song: ms until it plays, and what is still missing then. */
async function press(r, dir = 1) {
  const n = r.selected.length;
  const t0 = performance.now();
  const p = dir > 0 ? r.ctl.nextSong() : r.ctl.prevSong();
  let waiting = 0;
  const iv = setInterval(() => {
    if (r.ctl.status.go?.waiting || r.ctl.status.loading) waiting = performance.now() - t0;
  }, 5);
  await p;
  clearInterval(iv);
  const t1 = (r.selected[n] || { t: performance.now() }).t;
  const st = await r.stats();
  return { ms: r1(t1 - t0), shownMs: r1(waiting), lacking: st.samplesLacking ?? null, decodedMB: st.decodedMB,
    pinnedMB: st.pinnedMB, referencedMB: st.referencedMB };
}

const settled = async (r, max = 180000) => {
  const t0 = performance.now();
  await wait(50);
  while (!r.ctl.status.ready && performance.now() - t0 < max) await wait(20);
  return r1(performance.now() - t0);
};

const scenarios = {
  /** Next at once after launch, then again and again as soon as each has landed: nothing is loaded ahead. */
  async cold(kind, o) {
    const r = await boot({ kind, ...o });
    const t0 = performance.now();
    await r.ctl.start();
    const first = r1(performance.now() - t0);
    const out = [];
    for (let i = 0; i < 4; i++) out.push(await press(r));
    await r.stop();
    return { first, presses: out };
  },
  /** Every song played for 6 s before Next: what the background loading gives. */
  async warm(kind, o) {
    const r = await boot({ kind, ...o });
    await r.ctl.start();
    const ready = await settled(r);
    const mem = { ...r.ctl.status.memory };
    const out = [];
    for (let i = 0; i < Math.min(4, N - 1); i++) {
      await wait(3000);
      out.push(await press(r));
    }
    out.push({ back: await press(r, -1) });
    await r.stop();
    return { ready, mem, presses: out };
  },
};

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const res = {};
  const o = { bin: opt('--bin') };
  for (const sc of opt('--scenario', 'cold,warm').split(',')) {
    for (const kind of opt('--kinds', 'small,mid,large').split(',')) {
      res[`${sc} ${kind}`] = await scenarios[sc](kind, o);
      console.log(sc, kind, JSON.stringify(res[`${sc} ${kind}`]));
    }
  }
  if (opt('--json')) fs.writeFileSync(opt('--json'), JSON.stringify(res, null, 1));
  process.exit(0);
}
