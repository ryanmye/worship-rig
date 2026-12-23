// SONGMAKE (plugin API 1.4): app/js/plugin-songs.js over a real store. A plugin's songs are made from the format, field
// by field; they are its own and never anyone else's; what the user changes is kept; Undo puts everything back. Also
// the store's side (the mark, putPluginSong, copies, export and import), the kind words and the sheet lines.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPluginSongs, removePluginSong, catalogOf, resolveWishes, parseSong, isEdited, songSig, formatShape,
  MAX_OWNED }
  from '../../../app/js/plugin-songs.js';
import { permissionLines, SONGS_WORDS, INSTRUMENTS_WORDS } from '../../../app/js/shared/plugin-sheet.js';
import { kindOf, INSTRUMENT_KINDS } from '../../../app/js/shared/instrument-names.js';
import { memoryStorage } from '../../../app/js/store.js';
import { captureScene } from '../../../app/js/shared/scenes.js';
import { makeStore } from '../../phase1/shell/helpers.mjs';

const read = (p) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
const VECTORS = JSON.parse(read('native/apple/tests/plugins/songs-vectors.json'));
const PL = { plugin: 'com.example.moods', name: 'Moods' };
const OTHER = { plugin: 'com.example.other', name: 'Other' };
const P = (key, min, max, def) => ({ key, min, max, default: def });
const LIST = [
  { ref: { type: 'sampler', id: 'salamander-piano' }, name: 'Grand Piano (Salamander)', group: 'Piano', params: [] },
  { ref: { type: 'synth', id: 'warm-pad' }, name: 'Warm Pad', group: 'Synth Pads',
    params: [P('cutoff', 100, 8000, 1200)] },
  { ref: { type: 'synth', id: 'glass-pad' }, name: 'Glass Pad', group: 'Synth Pads', params: [] },
  { ref: { type: 'organ', id: 'church' }, name: 'Church Organ', group: 'Organ', params: [] },
  { ref: { type: 'sampler', id: 'user:b-felt' }, name: 'Félt  Grand (GarageBand)', group: 'Test Lib / Pianos',
    params: [] },
  { ref: { type: 'sampler', id: 'user:a-felt' }, name: 'Felt Grand', group: 'My Samples', params: [] },
  { ref: { type: 'sampler', id: 'user:flute' }, name: 'Solo Flute', group: 'My Samples', params: [] },
];
const clone = (v) => JSON.parse(JSON.stringify(v));

function world(o = {}) {
  const store = makeStore(o.storage ? { storage: o.storage } : {});
  const toasts = [];
  const list = { now: o.list || LIST };
  // LAST28: each message far from the one before, unless `together`; a toast that is up can get other words (main.js)
  let clock = 0;
  const say = (text, kind, opts) => {
    const t = { text, kind, opts };
    toasts.push(t);
    return { update: (words) => !t.gone && !!(t.text = words) };
  };
  const ps = createPluginSongs({ store, toast: say, now: o.now || (() => { clock += 20000; return clock; }),
    instruments: () => list.now, packs: async () => new Map([['flute', 'winds-folder']]) });
  const go = (op, args, from = PL) => ps.call(from, { op, args });
  const make = (name, song, more = {}, from = PL) => go('make', { name, song, ...more }, from);
  return { store, toasts, list, go, make, undo: () => toasts.at(-1).opts.action.run() };
}
const pad = (more = {}) => ({ instrument: [{ id: 'synth:warm-pad' }], ...more });
const SONG = { key: 'D', tempo: 68, places: [pad({ level: 0.5 }), pad({ octave: -1 })], fx: { reverb: { size: 0.9 } } };
const lib = (store) => {
  const { songs, songOrder, setlists, setlistOrder, settings } = clone(store.get());
  return { songs, songOrder, setlists, setlistOrder, settings };
};
const song = (store, id) => store.get().songs[id];

test('the vectors: the page refuses what Swift refuses, with the same code', async () => {
  const OP = { 'songs.make': 'make', 'songs.list': 'list', 'songs.read': 'read', 'songs.remove': 'remove',
    'instruments.find': 'find' };
  assert.ok(VECTORS.length > 60);
  for (const v of VECTORS) {
    const w = world();
    const r = await w.go(OP[v.method], clone(v.args));
    if (v.code) assert.equal(r.error, v.code, `${v.why}: ${JSON.stringify(r)}`);
    else if (v.args.id) assert.match(r.message, /no such song/, v.why); // the shape is fine
    else assert.equal(r.ok, true, `${v.why}: ${JSON.stringify(r)}`);
  }
});

test('songs.make: a whole song, the plugin\'s own, never selected, in no setlist, nothing else changed', async () => {
  const w = world();
  const before = lib(w.store);
  const args = VECTORS[0].args;
  const r = await w.go('make', clone(args));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.ret.created, true);
  assert.deepEqual(r.ret.missing, [{ place: 1, wanted: { name: 'Some Flute' },
    used: { id: 'sampler:user:flute', name: 'Solo Flute', kind: 'wind', by: 'kind' } }]);
  const s = song(w.store, r.ret.id);
  assert.equal(s.plugin, PL.plugin);
  assert.equal(s.pluginMade.name, 'Moods');
  assert.deepEqual([s.hearIn, s.playIn, s.minor, s.tempo, s.notes], [2, 2, false, 68, args.song.notes]);
  const [a, b] = s.patch.slots;
  assert.deepEqual(a.instrument, { type: 'synth', id: 'warm-pad' });
  assert.deepEqual([a.gain, a.pan, a.width, a.octave, a.lowNote, a.highNote, a.velocityCurve, a.attack, a.release],
    [0.5, -0.2, 1.2, -1, 36, 84, 'soft', 1.5, 3]);
  assert.deepEqual(a.sends, { reverb: 0.6, delay: 0.1, chorus: 0 });
  assert.deepEqual(a.eq, { cutHz: 80, b2: { on: true, type: 'peak', hz: 400, db: -3, q: 1 } });
  assert.deepEqual(a.params, { cutoff: 900 });
  assert.deepEqual([b.muted, b.gain, b.gainBeforeMute, b.mono, b.fixedVelocity], [true, 0, 0.8, 'highest', 80]);
  assert.equal(s.patch.fx.reverb.lowCut, 200);
  assert.equal(s.patch.fx.master.volume, 0.6);
  assert.equal(s.patch.fx.comp.amount, 0.3);
  const after = lib(w.store);
  assert.deepEqual(after.songOrder, [...before.songOrder, r.ret.id]);
  delete after.songs[r.ret.id];
  assert.deepEqual({ ...after, songOrder: before.songOrder }, before, 'no other song, setlist or setting');
  assert.match(w.toasts[0].text, /^Moods added “Cavern” to your library$/);
});

test('ranges are Rig\'s; places left out of the format get plain defaults, not their role\'s', async () => {
  const w = world();
  const r = await w.make('Wide', { places: [pad({ level: 99, pan: -5, octave: 1.6 }), pad(), pad(), pad()],
    fx: { reverb: { size: 7, lowCut: 20 } } });
  const { slots, fx } = song(w.store, r.ret.id).patch;
  assert.deepEqual([slots[0].gain, slots[0].pan, slots[0].octave], [2, -1, 2]);
  for (const s of slots.slice(1)) {
    assert.deepEqual([s.gain, s.mono, s.lowNote, s.highNote, s.sustain, s.sends], [0.8, 'off', 0, 127, true,
      { reverb: 0, delay: 0, chorus: 0 }]);
    assert.ok(!('width' in s) && !('attack' in s) && !('release' in s));
  }
  assert.equal(fx.reverb.size, 1);
  assert.ok(!('lowCut' in fx.reverb), 'off is an absent field');
});

test('LEAN (D94): halfMemory and reach are kept with the song, read back, and absent unless asked for', async () => {
  const w = world();
  const r = await w.make('Small', { halfMemory: true, places: [pad({ reach: [36, 84] }), pad({ reach: [80, 40] }), pad()] });
  const s = song(w.store, r.ret.id);
  assert.equal(s.patch.halfMemory, true);
  assert.deepEqual(s.patch.slots.slice(0, 2).map((x) => x.reach), [[36, 84], [40, 80]]);
  assert.ok(!('reach' in s.patch.slots[2]));
  assert.deepEqual([s.patch.slots[0].lowNote, s.patch.slots[0].highNote], [0, 127], 'every key still plays');
  const back = (await w.go('read', { id: r.ret.id })).ret.song;
  assert.deepEqual([back.halfMemory, back.places[0].reach], [true, [36, 84]]);
  const plain = song(w.store, (await w.make('Plain', { halfMemory: false, places: [pad()] })).ret.id);
  assert.ok(!('halfMemory' in plain.patch) && !('reach' in plain.patch.slots[0]));
  for (const bad of [{ halfMemory: 1 }, { places: [pad({ reach: [1] })] }, { places: [pad({ reach: [0, 128] })] }]) {
    assert.equal((await w.make('Bad', { places: [pad()], ...bad })).error, 'invalid', JSON.stringify(bad));
  }
  // a hand-made file's nonsense goes, a good one stays (patch packs, backups)
  const id = w.store.addSong({ name: 'File', patch: { halfMemory: 'yes', slots: [
    { instrument: { type: 'sampler', id: 'user:flute' }, reach: ['a', 2] },
    { instrument: { type: 'sampler', id: 'user:flute' }, reach: [50, 70] }, null, null] } });
  const p = song(w.store, typeof id === 'string' ? id : id.id).patch;
  assert.ok(!('halfMemory' in p) && !('reach' in p.slots[0]));
  assert.deepEqual(p.slots[1].reach, [50, 70]);
});

test('the store keeps nothing of a call that the format does not have', async () => {
  const w = world();
  const evil = JSON.parse('{"places":[{"instrument":[{"id":"synth:warm-pad"}],'
    + '"params":{"__proto__":1,"file":2,"cutoff":1e9}}]}');
  const r = await w.make('Evil', evil);
  assert.deepEqual(clone(song(w.store, r.ret.id).patch.slots[0].params), { cutoff: 8000 });
  assert.equal(({}).file, undefined);
  for (const k of ['__proto__', 'constructor', 'id', 'plugin', 'drone', 'scenes', 'chart', 'patch', 'padFile']) {
    const x = JSON.parse(`{"places":[{"instrument":[{"kind":"pad"}]}],"${k}":{}}`);
    assert.equal((await w.make('Evil 2', x)).error, 'invalid', k);
  }
});

test('wishes: id, then name (case, accents, tags), then kind, then the next wish; Rig\'s own first', () => {
  const cat = catalogOf(LIST);
  const get = (...wishes) => {
    const r = resolveWishes(wishes, cat);
    return r && [r.it.id, r.by, r.wish];
  };
  assert.deepEqual(get({ id: 'organ:church', name: 'Warm Pad' }), ['organ:church', 'id', 0]);
  assert.deepEqual(get({ id: 'organ:gone', name: 'wArm  pád' }), ['synth:warm-pad', 'name', 0]);
  assert.deepEqual(get({ name: 'Grand Piano' }), ['sampler:salamander-piano', 'name', 0]);
  assert.deepEqual(get({ name: 'grand piano (salamander)' }), ['sampler:salamander-piano', 'name', 0]);
  assert.deepEqual(get({ name: 'FELT GRAND' }), ['sampler:user:a-felt', 'name', 0], 'the same name twice: by id');
  assert.deepEqual(get({ name: 'Félt Grand (GarageBand)' }), ['sampler:user:b-felt', 'name', 0]);
  assert.deepEqual(get({ kind: 'piano' }), ['sampler:salamander-piano', 'kind', 0], 'Rig\'s own before the user\'s');
  assert.deepEqual(get({ name: 'Nope' }, { id: 'nope:x' }, { kind: 'pad' }), ['synth:warm-pad', 'kind', 2]);
  assert.equal(get({ name: 'Nope' }, { kind: 'choir' }), null);
  assert.equal(get({ name: 'Warm' }), null, 'part of a name is no match');
  // the same whatever order My Samples were listed in
  const other = catalogOf([...LIST].reverse());
  assert.equal(resolveWishes([{ name: 'felt grand' }], other).it.id, 'sampler:user:a-felt');
});

test('missing: what was used, an empty place kept in its number, params only for the wished one', async () => {
  const w = world();
  const r = await w.make('Gaps', { places: [
    { instrument: [{ name: 'Gone Choir', kind: 'choir' }] },
    { instrument: [{ name: 'Gone Pad', kind: 'pad' }], params: { cutoff: 300 } },
    { instrument: [{ kind: 'organ' }] },
  ] });
  assert.deepEqual(r.ret.missing, [
    { place: 0, wanted: { name: 'Gone Choir', kind: 'choir' } },
    { place: 1, wanted: { name: 'Gone Pad', kind: 'pad' },
      used: { id: 'synth:warm-pad', name: 'Warm Pad', kind: 'pad', by: 'kind' } }]);
  const { slots } = song(w.store, r.ret.id).patch;
  assert.equal(slots[0], null);
  assert.deepEqual(clone(slots[1].params), {});
  assert.equal(slots[2].instrument.id, 'church');
  const before = lib(w.store);
  const none = await w.make('Nothing', { places: [{ instrument: [{ name: 'Gone' }] }] });
  assert.deepEqual(none.ret, { id: null, created: false, missing: [{ place: 0, wanted: { name: 'Gone' } }] });
  assert.deepEqual(lib(w.store), before);
  w.list.now = [];
  assert.equal((await w.make('Too soon', SONG)).error, 'failed', 'no list yet is not "missing"');
});

test('a replace keeps the id and the setlists; the same song again writes and says nothing', async () => {
  const w = world();
  const id = (await w.make('Cavern', SONG)).ret.id;
  const sl = w.store.addSetlist('Mine', [id]);
  const same = await w.make('Cavern', SONG);
  assert.deepEqual(same.ret, { id, created: false, missing: [] });
  assert.equal(w.toasts.length, 1);
  const r = await w.make('Cavern', { ...SONG, places: [pad({ level: 0.3 })] });
  assert.deepEqual([r.ret.id, r.ret.created], [id, false]);
  assert.equal(song(w.store, id).patch.slots.length, 1);
  assert.deepEqual(w.store.get().setlists[sl].songIds, [id]);
  assert.equal(w.toasts.at(-1).text, 'Moods updated “Cavern”');
});

test('never a song that isn\'t the plugin\'s: busy by name, invalid by id, and it stays as it was', async () => {
  const w = world();
  const user = w.store.addSong({ name: 'Cavern' });
  const theirs = (await w.make('Depths', SONG, {}, OTHER)).ret.id;
  const before = lib(w.store);
  assert.equal((await w.make('Cavern', SONG)).error, 'busy');
  assert.equal((await w.make('Depths', SONG)).error, 'busy');
  assert.equal((await w.make('Cavern', SONG, { force: true })).error, 'busy', 'force is no key to other songs');
  for (const id of [user, theirs, 'nope', '__proto__']) {
    assert.equal((await w.go('read', { id })).error, 'invalid');
    assert.equal((await w.go('remove', { id })).error, 'invalid');
  }
  assert.deepEqual((await w.go('list', {})).ret, { songs: [], max: MAX_OWNED });
  assert.deepEqual(lib(w.store), before);
});

test('the user\'s edits are kept: edited, until force; playing alone is no edit', async () => {
  const EDITS = {
    level: (s, id) => s.set(`songs.${id}.patch.slots.0.gain`, 0.7),
    mute: (s, id) => s.set(`songs.${id}.patch.slots.0.muted`, true),
    instrument: (s, id) => s.set(`songs.${id}.patch.slots.0.instrument`, { type: 'synth', id: 'glass-pad' }),
    effect: (s, id) => s.set(`songs.${id}.patch.fx.reverb.size`, 0.1),
    notes: (s, id) => s.set(`songs.${id}.notes`, 'mine'),
    scene: (s, id) => s.set(`songs.${id}.scenes`, [captureScene(s.get().songs[id])]),
    output: (s, id) => s.set(`songs.${id}.patch.slots.0.output`, 2),
  };
  for (const [what, edit] of Object.entries(EDITS)) {
    const w = world();
    const id = (await w.make('Cavern', SONG)).ret.id;
    assert.equal(isEdited(song(w.store, id)), false);
    assert.equal(edit(w.store, id), true, what);
    const mine = clone(song(w.store, id));
    assert.equal((await w.go('list', {})).ret.songs[0].edited, true, what);
    assert.equal((await w.make('Cavern', { ...SONG, tempo: 90 })).error, 'edited', what);
    assert.equal((await w.go('remove', { id })).error, 'edited', what);
    assert.deepEqual(clone(song(w.store, id)), mine, what);
    const r = await w.make('Cavern', { ...SONG, tempo: 90 }, { force: true });
    assert.equal(r.ok, true, what);
    assert.equal(isEdited(song(w.store, id)), false);
    assert.equal(song(w.store, id).tempo, 90);
    w.undo();
    assert.deepEqual(clone(song(w.store, id)), mine, `${what}: Undo brings the edited song back exactly`);
  }
});

test('key, tempo, volume and drone move while playing: no edit, and a replace leaves them where they are', async () => {
  const w = world();
  const id = (await w.make('Cavern', SONG)).ret.id;
  w.store.set(`songs.${id}.hearIn`, 4);
  w.store.set(`songs.${id}.playIn`, 0);
  w.store.set(`songs.${id}.tempo`, 72);
  w.store.set(`songs.${id}.patch.fx.master.volume`, 0.9);
  w.store.set(`songs.${id}.drone.mode`, 'synth');
  assert.equal(isEdited(song(w.store, id)), false);
  await w.make('Cavern', { ...SONG, key: 'A', tempo: 100, volume: 1, places: [pad()] });
  const s = song(w.store, id);
  assert.equal(s.patch.slots.length, 1, 'replaced');
  assert.deepEqual([s.hearIn, s.playIn, s.tempo, s.patch.fx.master.volume, s.drone.mode], [4, 0, 72, 0.9, 'synth']);
  // untouched ones follow the plugin
  const b = (await w.make('Fresh', SONG)).ret.id;
  await w.make('Fresh', { ...SONG, key: 'Am', tempo: 100 });
  assert.deepEqual([song(w.store, b).hearIn, song(w.store, b).minor, song(w.store, b).tempo], [9, true, 100]);
  // force puts the plugin's back, the drone stays the user's
  await w.make('Cavern', { ...SONG, key: 'A', tempo: 100 }, { force: true });
  const f = song(w.store, id);
  assert.deepEqual([f.hearIn, f.playIn, f.tempo, f.drone.mode], [9, 9, 100, 'synth']);
});

test('Undo: a new song goes, a replaced one is back exactly, one changed since stays', async () => {
  const w = world();
  const before = lib(w.store);
  const id = (await w.make('Cavern', SONG)).ret.id;
  w.undo();
  assert.deepEqual(lib(w.store), before);
  const id2 = (await w.make('Cavern', SONG)).ret.id;
  const first = lib(w.store);
  await w.make('Cavern', { ...SONG, notes: 'two', places: [pad()] });
  w.undo();
  assert.deepEqual(lib(w.store), first);
  await w.make('Cavern', { ...SONG, places: [pad()] });
  w.store.set(`songs.${id2}.patch.slots.0.gain`, 1.1);
  const mine = lib(w.store);
  w.undo();
  assert.deepEqual(lib(w.store), mine);
  assert.match(w.toasts.at(-1).text, /^Not undone/);
  assert.notEqual(id, id2);
});

test('LAST28: what one plugin does within 10 s is one message, with one Undo for all of it', async () => {
  let t = 0;
  const w = world({ now: () => t });
  const names = Array.from({ length: 18 }, (_, i) => `Mood ${i + 1}`);
  const ids = [];
  for (const n of names) ids.push((await w.make(n, SONG)).ret.id);
  assert.deepEqual(w.toasts.map((x) => x.text), ['Moods added 18 songs']);
  t += 10001;
  const before = lib(w.store);
  const first = clone(song(w.store, ids[0]));
  const NEW = { ...SONG, places: [pad({ level: 0.3 })] };
  for (const n of names) {
    t += 500;
    assert.equal((await w.make(n, NEW)).ok, true);
  }
  assert.deepEqual(w.toasts.map((x) => x.text), ['Moods added 18 songs', 'Moods updated 18 songs']);
  w.undo();
  assert.deepEqual(lib(w.store), before, 'all of them, exactly');
  assert.equal(w.toasts.length, 2, 'nothing more to say');
  // some changed by the user since: those stay, the rest is undone, and it says which
  for (const n of names) await w.make(n, NEW);
  w.store.set(`songs.${ids[2]}.patch.slots.0.gain`, 0.9);
  w.store.deleteSong(ids[4]);
  const mine = clone(song(w.store, ids[2]));
  w.undo();
  assert.equal(w.toasts.at(-1).text, 'Undone, but not for “Mood 3” and “Mood 5”: changed since.');
  assert.deepEqual(clone(song(w.store, ids[2])), mine);
  assert.equal(song(w.store, ids[4]), undefined);
  assert.deepEqual(clone(song(w.store, ids[0])), first);
  assert.equal(song(w.store, ids[17]).patch.slots.length, SONG.places.length);
});

test('LAST28: the same song twice, other plugins, a forced one, a message that has gone, and Perform Lock', async () => {
  let t = 0;
  const w = world({ now: () => t });
  const before = lib(w.store);
  const id = (await w.make('Cavern', SONG)).ret.id;
  await w.make('Cavern', { ...SONG, notes: 'two' });
  assert.deepEqual(w.toasts.map((x) => x.text), ['Moods added “Cavern” to your library'], 'one song, added');
  await w.make('Other', SONG, {}, { plugin: 'org.example.other', name: 'Other one' });
  assert.equal(w.toasts.length, 2, 'another plugin, another message');
  await w.make('Second', SONG);
  assert.equal((await w.go('remove', { id })).ok, true);
  assert.equal(w.toasts[0].text, 'Moods added 1 song and removed 1');
  // the toast went (time, or another one): the next one carries the whole count
  w.toasts[0].gone = true;
  await w.make('Third', SONG);
  assert.equal(w.toasts.at(-1).text, 'Moods added 2 songs and removed 1');
  // under the lock nothing is undone, and it can be pressed again after
  w.store.set('settings.performLock', true);
  const locked = lib(w.store);
  w.undo();
  assert.deepEqual(lib(w.store), locked);
  w.toasts.pop();
  w.store.set('settings.performLock', false);
  w.toasts[1].opts.action.run();
  w.undo();
  assert.deepEqual(lib(w.store), before, 'everything back, in reverse');
  // what the user pressed for has a message and an Undo of its own
  const a = (await w.make('A', SONG)).ret.id;
  w.store.set(`songs.${a}.patch.slots.0.gain`, 0.9);
  const edited = clone(song(w.store, a));
  await w.make('A', SONG, { force: true });
  assert.equal(w.toasts.at(-1).text, 'Moods updated “A”');
  w.undo();
  assert.deepEqual(clone(song(w.store, a)), edited);
});

test('remove: only an unedited one off the stage; Undo puts it back in its place and its setlists', async () => {
  const w = world();
  const id = (await w.make('Cavern', SONG)).ret.id;
  await w.make('After', SONG);
  const own = w.store.addSetlist('Plan', [id]);
  const user = w.store.addSetlist('Sunday', [w.store.get().songOrder[0], id, id]);
  assert.equal((await w.go('remove', { id })).error, 'busy', 'in the user\'s setlist');
  w.store.set(`setlists.${user}.songIds`, []);
  w.store.set(`setlists.${own}.plugin`, PL.plugin);
  w.store.set('settings.currentSongId', id);
  assert.equal((await w.go('remove', { id })).error, 'busy', 'on Perform');
  w.store.set('settings.currentSongId', w.store.get().songOrder[0]);
  const before = lib(w.store);
  assert.deepEqual(await w.go('remove', { id }), { ok: true, ret: null });
  assert.equal(song(w.store, id), undefined);
  assert.deepEqual(w.store.get().setlists[own].songIds, []);
  w.undo();
  assert.deepEqual(lib(w.store), before);
  // Settings' own Remove takes an edited one too, and Undo brings it back with its edits
  w.store.set(`songs.${id}.patch.slots.0.gain`, 0.1);
  const edited = lib(w.store);
  assert.equal(removePluginSong({ store: w.store, toast: (t, k, o) => w.toasts.push({ text: t, opts: o }) }, id), true);
  assert.equal(song(w.store, id), undefined);
  w.undo();
  assert.deepEqual(lib(w.store), edited);
  const plain = w.store.addSong({ name: 'Mine' });
  assert.equal(removePluginSong({ store: w.store }, plain), false, 'never a song without a mark');
});

test('Perform Lock and a read-only library refuse every write, Undo too; reading goes on', async () => {
  const w = world();
  const id = (await w.make('Cavern', SONG)).ret.id;
  w.store.set('settings.performLock', true);
  const before = lib(w.store);
  assert.equal((await w.make('Other', SONG)).error, 'locked');
  assert.equal((await w.go('remove', { id })).error, 'locked');
  w.toasts[0].opts.action.run();
  assert.deepEqual(lib(w.store), before);
  assert.equal((await w.go('read', { id })).ok, true);
  assert.equal((await w.go('list', {})).ok, true);
  assert.equal((await w.go('find', {})).ok, true);
  w.store.set('settings.performLock', false);
  w.store.setReadOnly(true);
  for (const r of [await w.make('Other', SONG), await w.go('remove', { id })]) {
    assert.deepEqual([r.error, r.message], ['failed', 'the library is read-only']);
  }
  assert.deepEqual(w.store.putPluginSong(clone(song(w.store, id))), { ok: false, error: 'read-only' });
});

test('at most 64 songs a plugin; a replace of one of them still works', async () => {
  const w = world();
  for (let i = 0; i < MAX_OWNED; i++) assert.equal((await w.make(`S${i}`, SONG)).ok, true);
  assert.equal((await w.make('One more', SONG)).error, 'too-large');
  assert.equal((await w.make('S3', { ...SONG, tempo: 99 })).ok, true);
  assert.equal((await w.make('One more', SONG, {}, OTHER)).ok, true);
});

test('songs.read: the levels as the user left them; sent back, it is the same song', async () => {
  const w = world();
  const args = clone(VECTORS[0].args);
  args.song.places.push({ instrument: [{ kind: 'other' }], empty: true });
  const id = (await w.go('make', args)).ret.id;
  w.store.set(`songs.${id}.patch.slots.0.gain`, 0.33);
  const r = (await w.go('read', { id })).ret;
  assert.deepEqual([r.id, r.name, r.edited], [id, 'Cavern', true]);
  assert.equal(r.song.places[0].level, 0.33);
  assert.deepEqual(r.song.places[0].instrument, [{ id: 'synth:warm-pad', name: 'Warm Pad', kind: 'pad' }]);
  assert.deepEqual([r.song.places[1].muted, r.song.places[1].level], [true, 0.8]);
  assert.deepEqual([r.song.key, r.song.tempo, r.song.notes], ['D', 68, args.song.notes]);
  parseSong(r.song); // in the format
  const copy = (await w.make('Copy', r.song)).ret;
  assert.deepEqual(copy.missing, []);
  const strip = ({ id: _i, name: _n, plugin: _p, pluginMade: _m, ...s }) => clone(s);
  assert.deepEqual(strip(song(w.store, copy.id)), strip(song(w.store, id)));
});

test('the mark: kept by save, backup and import; not by a copy; a bad one is dropped', async () => {
  const storage = memoryStorage();
  const w = world({ storage });
  const id = (await w.make('Cavern', SONG)).ret.id;
  w.store.persistNow();
  const again = makeStore({ storage });
  assert.equal(isEdited(again.get().songs[id]), false, 'after a restart');
  const file = w.store.exportSong(id);
  const other = world();
  const [imp] = other.store.importJSON(file).songIds;
  assert.equal(song(other.store, imp).plugin, PL.plugin);
  assert.equal(isEdited(song(other.store, imp)), false);
  assert.equal((await other.make('Cavern', { ...SONG, tempo: 80 })).ret.id, imp, 'the plugin there knows it');
  other.store.importJSON(w.store.exportJSON(), { replace: true });
  assert.equal(isEdited(song(other.store, id)), false);
  const dup = w.store.duplicateSong(id);
  assert.ok(!('plugin' in song(w.store, dup)) && !('pluginMade' in song(w.store, dup)), 'a duplicate is the user\'s');
  const added = w.store.addSong(song(w.store, id));
  assert.ok(!('plugin' in song(w.store, added)));
  // nothing but putPluginSong writes a mark; anyone may take it off
  assert.equal(w.store.set(`songs.${dup}.plugin`, PL.plugin), false);
  assert.equal(w.store.set(`songs.${id}.pluginMade.sig`, 'x'), false);
  assert.equal(w.store.set(`songs.${id}.plugin`, null), true);
  const doc = JSON.parse(file);
  for (const plugin of ['<b>x</b>', '../x', 7, 'x'.repeat(80)]) {
    const [b] = other.store.importJSON(JSON.stringify({ ...doc, song: { ...doc.song, plugin } })).songIds;
    assert.ok(!('plugin' in song(other.store, b)), String(plugin));
  }
  const [c] = other.store.importJSON(JSON.stringify({ ...doc, song: { ...doc.song, pluginMade: { sig: 1 } } })).songIds;
  assert.equal(isEdited(song(other.store, c)), true, 'no usable record: never written over unasked');
});

test('instruments.find: exact first, then the start, every word, kind, pack and the limit', async () => {
  const w = world();
  const find = async (a) => (await w.go('find', a)).ret;
  assert.deepEqual((await find({ name: 'grand' })).instruments.map((x) => x.name),
    ['Grand Piano', 'Felt Grand', 'Félt Grand']);
  assert.deepEqual(await find({ name: 'FELT GRAND', limit: 1 }), { more: true, instruments: [
    { id: 'sampler:user:a-felt', name: 'Felt Grand', kind: 'other', pack: 'My Samples' }] });
  assert.deepEqual((await find({ kind: 'wind' })).instruments, [
    { id: 'sampler:user:flute', name: 'Solo Flute', kind: 'wind', pack: 'winds-folder' }]);
  assert.equal((await find({ kind: 'piano' })).instruments[0].pack, 'Worship Rig');
  assert.deepEqual(await find({ name: 'piano flute' }), { instruments: [], more: false });
  assert.equal((await find({})).instruments.length, LIST.length);
});

test('kinds: My Samples by their category, and wind, plucked, percussion by name where nothing fits better', () => {
  const u = (name, group) => kindOf({ ref: { id: 'user:x' }, name, group });
  const CASES = {
    wind: [['Flute', 'My Samples'], ['Bass Clarinet', 'x'], ['Tenor Sax', 'Lib / Woodwinds'], ['Solo', 'Lib / Winds'],
      ['Pan Flute', 'World'], ['Tin Whistle', '']],
    plucked: [['Concert Harp', 'Guitar'], ['Harp', 'Guitar'], ['Dulcimer', 'Guitar'], ['Koto', 'World'], ['Zither', ''],
      ['Harp', 'Lib / Strings'], ['x', 'Lib / Plucks']],
    percussion: [['Bass Drum', 'x'], ['Timpani', 'Orchestra'], ['Shaker', 'My Samples'], ['x', 'Lib / Percussion']],
    // these have a fitting word already, or their name says two things
    guitar: [['Nylon Guitar', 'Guitar'], ['Mandolin', 'Guitar']],
    bells: [['Music Box', 'Mallets & Bells'], ['Kalimba', 'Mallets & Bells'], ['Steel Drums', 'Mallets & Bells']],
    pad: [['Flute Pad', 'Lib / Pads'], ['Harp Pad', 'Synth Pads']], organ: [['Flute 8', 'Organ']],
    strings: [['Harp & Strings', 'Lib / Strings'], ['Violins', 'Lib / Strings']], choir: [['Aah', 'Lib / Vocals']],
    keys: [['Rhodes', 'Lib / Keys']], piano: [['Upright', 'Lib / Pianos']], lead: [['Flute Lead', 'Brass & Leads']],
    other: [['Harpsichord', ''], ['Wind Chimes', 'x'], ['Flute Pad', ''], ['Steel Drums', ''], ['Tape Recorder', 'x'],
      ['x', 'constructor'], ['Windy Night', 'x'], ['Mouth Harp', 'x']],
  };
  for (const [kind, list] of Object.entries(CASES)) {
    assert.ok(INSTRUMENT_KINDS.includes(kind));
    for (const [name, group] of list) assert.equal(u(name, group), kind, `${name} (${group})`);
  }
});

test('the sheet says both things the permission gives', () => {
  assert.deepEqual(permissionLines({ songs: true }, 'integration'), [{ key: 'songs', text: SONGS_WORDS },
    { key: 'songs', text: INSTRUMENTS_WORDS }]);
  assert.equal(SONGS_WORDS, 'Add its own songs to your library (never changes yours)');
  assert.equal(INSTRUMENTS_WORDS, 'See which instruments you have');
});

test('Swift\'s copy of the format is this one', () => {
  const swift = read('native/apple/Sources/Shared/RigPluginSongPolicy.swift');
  const json = /static let formatJSON = #"""\n([\s\S]*?)\n\s*"""#/.exec(swift);
  assert.ok(json, 'formatJSON');
  assert.deepEqual(JSON.parse(json[1]), clone(formatShape()));
  assert.equal(songSig(clone({ ...world().store.currentSong() })).length, 14);
});
