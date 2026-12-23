// LEAN (D94): what the Ambient plugin plays, as timed bridge messages for native/core/tools/rig_replay.
//   node tools/lean/ambient-messages.mjs --plugin <Ambient folder> --mock <Ambient repository>/test/lib/mock-rig.mjs
//     --samples <Ambient sounds folder> --mood night [--seconds 600] [--seed 3] [--surround headphones] [--nature off]
//     [--half yes] [--reach 6] > night.jsonl
// It runs the plugin itself against its own tests' fake Rig and clock, makes the mood's song as Rig's songs.make does and
// writes what Rig's page would send the engine. No sound, no app, seconds of work. stderr: which samples were played.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildSong, catalogOf, parseSong } from '../../app/js/plugin-songs.js';
import { checkSpots } from '../../app/js/shared/plugin-play.js';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
const plugin = resolve(arg('plugin')), samples = resolve(arg('samples')), mood = arg('mood', 'night');
const seconds = Number(arg('seconds', 600)), seed = Number(arg('seed', 3)), surround = arg('surround', 'off');
const load = (p) => import(pathToFileURL(resolve(p)).href);
const { FakeTime, MockRig, MockSounds, settle } = await load(arg('mock'));
const { AmbientPlugin } = await load(join(plugin, 'lib/plugin.js'));
const { MOODS } = await load(join(plugin, 'lib/moods.js'));

const mine = JSON.parse(readFileSync(join(samples, 'manifest.json'), 'utf8')).instruments;
const rigs = JSON.parse(readFileSync(new URL('../../app/samples/manifest.json', import.meta.url), 'utf8')).instruments;
const list = [...(Array.isArray(rigs) ? rigs : Object.entries(rigs).map(([id, v]) => ({ id, ...v })))
  .map((i) => ({ ref: { type: 'sampler', id: i.id }, name: i.name, group: i.group || i.category || '' })),
...mine.map((i) => ({ ref: { type: 'sampler', id: `user:${i.id}` }, name: i.name, group: i.group || 'My Samples' }))];
const catalog = catalogOf(list);

const time = new FakeTime();
const rig = new MockRig(time, { v14: true, instruments: catalog.map(({ id, name, kind }) => ({ id, name, kind })),
  settings: { mood, moodSounds: true, evolve: 'off' }, song: { id: 's0', name: 'x', key: 'C', playKey: 'C', places: [] },
  library: [{ id: 's0', name: 'x', key: 'C', playKey: 'C', places: [] }] });
rig.surroundMode = surround;
const { SOUNDS } = await load(join(plugin, 'lib/nature-sounds.js'));
const files = SOUNDS.map((s) => s.id).filter((id) => existsSync(join(plugin, 'sounds', `${id}.m4a`)));
if (arg('nature', 'on') !== 'off') {
  rig.sounds = new MockSounds(time, files.map((id) => ({ id, label: id, loop: true, duration: 60 })));
  if (surround !== 'off') rig.sounds.surround = surround;
}
const p = new AmbientPlugin(rig, { seed, clock: time.clock, timers: time, api: '1.4' }).wire();
await p.begin(await rig.start());
await settle();
await p.start?.();
await time.advance(3);
if (!rig.session && rig.handlers.has('panel.input')) await rig.handlers.get('panel.input')({ id: 'start' });
if (!rig.session) await rig.invoke('toggle').catch(() => {});
await time.advance(seconds + 5);

const made = rig.library.find((s) => s.song);
if (!made) throw new Error(`no song for ${mood} (${rig.logs.slice(-3).join(' | ')})`);
const { song } = buildSong(made.name, parseSong(made.song), catalog);
if (arg('half') === 'yes') song.patch.halfMemory = true;
if (arg('reach')) { // each place's keys, as this run plays them, so many semitones wider both ways
  const by = Number(arg('reach'));
  song.patch.slots.forEach((s, i) => {
    const n = rig.allNotes.filter((x) => x.place === i).map((x) => x.note);
    if (s?.instrument.type === 'sampler') {
      s.reach = n.length ? [Math.max(0, Math.min(...n) - by), Math.min(127, Math.max(...n) + by)] : [60, 60];
    }
  });
}
const zero = Math.min(...rig.allNotes.map((n) => n.abs));
const at = (t) => Math.max(0, Math.round((t - zero + 0.5) * 1e6) / 1e6);
const out = [];
const put = (t, m) => out.push({ t, m: { v: 1, ...m } });
put(0, { op: 'config', surround });
put(0, { op: 'prepare', id: 1, patch: song.patch });
put(0, { op: 'commit', token: 1, when: 0 });
const spots = new Map();
const spotOf = (id) => { if (!spots.has(id)) spots.set(id, spots.size); return spots.get(id); };
for (const c of rig.calls) {
  const t = at(c.t);
  if (c.method === 'play.level') {
    put(t, { op: 'play', e: 'level', level: c.args.level, seconds: c.args.secs, cut: c.args.cut });
  } else if (c.method === 'play.spots' && surround !== 'off') {
    const chk = checkSpots(c.args);
    for (const s of chk.spots) put(t, { op: 'play', e: 'spot', spot: spotOf(s.id), pos: s.pos, seconds: chk.secs || 0 });
  }
}
for (const n of rig.allNotes) {
  const from = { port: `@plugin:ambient#${n.place ?? ''}`, ...(n.place === undefined ? {} : { slot: n.place }) };
  const on = at(n.abs), off = at(Math.min(n.abs + n.dur, n.cut ?? Infinity));
  put(on, { op: 'play', e: 'on', n: n.note, vel: n.vel, when: on, from, ...(n.fade ? { fade: n.fade } : {}),
    ...(n.spot && surround !== 'off' ? { spot: spotOf(n.spot) } : {}) });
  put(off, { op: 'play', e: 'off', n: n.note, when: off, from });
}
for (const id of rig.sounds ? files : []) {
  put(0, { op: 'sound', action: 'file', owner: 'ambient', ref: id, path: join(plugin, 'sounds', `${id}.m4a`) });
}
for (const c of rig.sounds?.calls || []) {
  if (!['play', 'set', 'stop'].includes(c.m)) continue;
  const m = { op: 'sound', action: c.m, owner: 'ambient' };
  for (const k of ['gain', 'room', 'fade', 'loop']) if (c[k] !== undefined) m[k] = c[k];
  if (c.pos !== undefined && surround !== 'off') {
    m.pos = typeof c.pos === 'string' ? c.pos : checkSpots({ spots: [{ id: 'x', ...c.pos }] }).spots[0].pos;
    if (c.secs) m.secs = c.secs;
  }
  put(at(c.at), { ...m, ref: c.id });
}
const order = out.map((x, i) => [x, i]).sort((a, b) => a[0].t - b[0].t || a[1] - b[1]);
process.stdout.write(`${order.map(([x]) => JSON.stringify(x)).join('\n')}\n`);

// which samples the notes used
const by = new Map(mine.map((i) => [`user:${i.id}`, i]));
const midi = (s) => { const m = /^([A-Ga-g])([#b]?)(-?\d+)$/.exec(s);
  return m ? { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[m[1].toUpperCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0)
    + 12 * (Number(m[3]) + 1) : Number(s); };
const used = {};
song.patch.slots.forEach((s, place) => {
  const d = s && by.get(s.instrument.id);
  if (!d) return;
  const u = used[d.id] ||= { samples: d.layers.reduce((n, l) => n + l.notes.length, 0), played: new Set(), lo: 127, hi: 0,
    storage: d.storage || 'float32' };
  for (const n of rig.allNotes.filter((x) => x.place === place)) {
    const note = n.note + 12 * s.octave + (s.transpose || 0);
    const v = d.layers.findIndex((l) => n.vel >= l.vel[0] && n.vel <= l.vel[1]), l = d.layers[Math.max(0, v)];
    const near = l.notes.map(midi).reduce((a, b) => (Math.abs(b - note) < Math.abs(a - note) ? b : a));
    u.played.add(`${Math.max(0, v)}:${near}`);
    u.lo = Math.min(u.lo, note); u.hi = Math.max(u.hi, note);
  }
});
process.stderr.write(`${JSON.stringify({ mood: MOODS[mood]?.label, places: song.patch.slots.filter(Boolean).length,
  notes: rig.allNotes.length, refused: rig.refused.length, sounds: rig.sounds?.calls.filter((c) => c.m === 'play').length,
  used: Object.fromEntries(Object.entries(used).map(([k, u]) => [k, { ...u, played: [...u.played].join(' ') }])) })}\n`);
p.close?.();
process.exit(0);
