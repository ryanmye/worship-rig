// Lane PCO (SETLIST, plugin API 1.1): app/js/plugin-setlist.js over a real store: a plugin builds setlists from
// library songs and sets their keys, never edits anything else on a song, never touches a setlist it didn't make,
// and its Undo takes the build back (setlists and keys). Also the store's replaceSetlistSongs and the sheet line.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPluginSetlist, parseKey, keyFields } from '../../../app/js/plugin-setlist.js';
import { permissionLines, SETLIST_WORDS } from '../../../app/js/shared/plugin-sheet.js';
import { makeStore } from '../../phase1/shell/helpers.mjs';

const PL = { plugin: 'com.example.plan', name: 'Plan' };
const OTHER = { plugin: 'com.example.other', name: 'Other' };

/** A store with three songs (G major no transpose; D major, hands in C; E minor). */
function world() {
  const store = makeStore();
  const a = store.addSong({ name: 'Alpha' });
  const b = store.addSong({ name: 'Beta' });
  const c = store.addSong({ name: 'Gamma' });
  store.set(`songs.${a}.playIn`, 7);
  store.set(`songs.${a}.hearIn`, 7);
  store.set(`songs.${b}.playIn`, 0);
  store.set(`songs.${b}.hearIn`, 2);
  store.set(`songs.${c}.minor`, true);
  store.set(`songs.${c}.playIn`, 4);
  store.set(`songs.${c}.hearIn`, 4);
  const toasts = [];
  const ps = createPluginSetlist({ store, toast: (text, kind, opts) => toasts.push({ text, opts }) });
  return { store, ps, a, b, c, toasts };
}
const songsOf = (store) => JSON.parse(JSON.stringify(store.get().songs));
const set = (ps, args, from = PL) => ps.call(from, { op: 'set', args });

test('parseKey: Rig names and the other spelling; nothing else', () => {
  assert.deepEqual(parseKey('Eb'), { pc: 3, minor: false });
  assert.deepEqual(parseKey('D#'), { pc: 3, minor: false });
  assert.deepEqual(parseKey('F#m'), { pc: 6, minor: true });
  assert.deepEqual(parseKey('Cb'), { pc: 11, minor: false });
  for (const bad of ['H', 'g', 'Gmaj', 'G#mm', '', null, 7]) assert.equal(parseKey(bad), null, String(bad));
});

test('keyFields: follow = key grid (transpose kept), keep = Perform transpose (hands stay); relative for the mode', () => {
  const song = { playIn: 0, hearIn: 2, transposeOctave: 0, minor: false }; // hands C, hears D (+2)
  assert.deepEqual(keyFields(song, parseKey('A'), 'follow'), { hearIn: 9, playIn: 7, transposeOctave: 0 });
  assert.deepEqual(keyFields(song, parseKey('A'), 'keep'), { hearIn: 9, playIn: 0, transposeOctave: 0 });
  // a minor key for a major song is its relative major (same notes), and the reverse
  assert.equal(keyFields(song, parseKey('Em'), 'follow').hearIn, 7);
  assert.equal(keyFields({ playIn: 4, hearIn: 4, minor: true }, parseKey('G'), 'follow').hearIn, 4);
});

test('a build makes a plugin-owned setlist, sets only the key fields, never selects it', () => {
  const { store, ps, a, b, c, toasts } = world();
  const before = songsOf(store);
  const cur = store.get().settings.currentSetlistId;
  const r = set(ps, { name: 'Sunday 9am', items: [{ song: a, key: 'A' }, { song: b }, { song: c, key: 'F#m' }] });
  assert.equal(r.ok, true, JSON.stringify(r));
  const sl = store.get().setlists[r.ret.id];
  assert.equal(r.ret.created, true);
  assert.equal(r.ret.songs, 3);
  assert.equal(r.ret.keys, 2);
  assert.deepEqual(sl.songIds, [a, b, c]);
  assert.equal(sl.name, 'Sunday 9am');
  assert.equal(sl.plugin, PL.plugin);
  assert.equal(store.get().settings.currentSetlistId, cur, 'a plugin never selects a setlist');
  const after = songsOf(store);
  assert.equal(after[a].hearIn, 9);
  assert.equal(after[a].playIn, 9, 'follow: no transpose before, none after');
  assert.equal(after[c].hearIn, 6);
  // nothing else on any song changed
  for (const id of [a, b, c]) {
    const strip = (s) => ({ ...s, hearIn: 0, playIn: 0, transposeOctave: 0 });
    assert.deepEqual(strip(after[id]), strip(before[id]), `only key fields of ${id}`);
  }
  assert.deepEqual(after[b], before[b], 'a song without a key is untouched');
  assert.equal(Object.keys(after).length, Object.keys(before).length, 'no song added or removed');
  assert.match(toasts[0].text, /Plan built “Sunday 9am”/);
  assert.equal(toasts[0].opts.action.label, 'Undo');
});

test('building again replaces the same plugin setlist; a user setlist of that name is never touched', () => {
  const { store, ps, a, b, c } = world();
  const r1 = set(ps, { name: 'Sunday', items: [{ song: a }] });
  const r2 = set(ps, { name: 'Sunday', items: [{ song: b }, { song: c }, { song: b }] });
  assert.equal(r2.ok, true);
  assert.equal(r2.ret.id, r1.ret.id);
  assert.equal(r2.ret.created, false);
  assert.deepEqual(store.get().setlists[r1.ret.id].songIds, [b, c, b]);
  const mine = store.addSetlist('Mine', [a, b]);
  const before = JSON.stringify(store.get().setlists[mine]);
  const r3 = set(ps, { name: 'Mine', items: [{ song: c }] });
  assert.equal(r3.ok, false);
  assert.equal(r3.error, 'busy');
  assert.equal(JSON.stringify(store.get().setlists[mine]), before, 'the user setlist is unchanged');
  // another plugin's setlist of the same name is not this plugin's either
  assert.equal(set(ps, { name: 'Sunday', items: [] }, OTHER).error, 'busy');
});

test('refusals change nothing (all-or-nothing): unknown song, bad key, two keys for one song, lock, read-only', () => {
  const { store, ps, a, b } = world();
  const snap = JSON.stringify(store.get());
  const cases = [
    [{ name: 'X', items: [{ song: a, key: 'A' }, { song: 'nope' }] }, 'invalid'],
    [{ name: 'X', items: [{ song: a, key: 'H' }] }, 'invalid'],
    [{ name: 'X', items: [{ song: a, key: 'A' }, { song: a, key: 'B' }] }, 'invalid'],
    [{ name: '', items: [] }, 'invalid'],
    [{ name: 'X', items: [{ song: a, sounds: 'x' }] }, 'invalid'],
    [{ name: 'X', items: [], hands: 'both' }, 'invalid'],
    [{ name: 'X', items: Array.from({ length: 101 }, () => ({ song: b })) }, 'too-large'],
  ];
  for (const [args, code] of cases) assert.equal(set(ps, args).error, code, JSON.stringify(args).slice(0, 80));
  assert.equal(JSON.stringify(store.get()), snap);
  store.set('settings.performLock', true);
  assert.equal(set(ps, { name: 'X', items: [{ song: a, key: 'A' }] }).error, 'locked');
  store.set('settings.performLock', false);
  assert.equal(JSON.stringify(store.get()), snap);
});

test('at most 20 setlists per plugin', () => {
  const { ps, a } = world();
  for (let i = 0; i < 20; i++) assert.equal(set(ps, { name: `S${i}`, items: [{ song: a }] }).ok, true);
  assert.equal(set(ps, { name: 'S20', items: [{ song: a }] }).error, 'too-large');
  assert.equal(set(ps, { name: 'S3', items: [] }).ok, true, 'replacing one of its own is fine');
});

test('a build followed by an undo leaves every song and setlist exactly as it was', () => {
  for (const hands of ['follow', 'keep']) {
    const { store, ps, a, b, c } = world();
    const songs0 = songsOf(store);
    const lists0 = JSON.stringify([store.get().setlists, store.get().setlistOrder, store.get().settings]);
    const r = set(ps, { name: 'Plan', hands, items: [{ song: a, key: 'Bb' }, { song: b, key: 'E' }, { song: c, key: 'Am' }] });
    assert.equal(r.ok, true);
    assert.equal(r.ret.keys, 3);
    assert.notDeepEqual(songsOf(store), songs0);
    assert.deepEqual(ps.call(PL, { op: 'undo' }), { ok: true, ret: { undone: true } });
    assert.deepEqual(songsOf(store), songs0, `${hands}: songs back exactly`);
    assert.equal(JSON.stringify([store.get().setlists, store.get().setlistOrder, store.get().settings]), lists0);
    assert.deepEqual(ps.call(PL, { op: 'undo' }).ret, { undone: false }, 'one level');
  }
});

test('undo of a replace restores the earlier songs and keys; what the user changed since stays theirs', () => {
  const { store, ps, a, b, c, toasts } = world();
  const r1 = set(ps, { name: 'Plan', items: [{ song: a }, { song: b }] });
  const songs1 = songsOf(store);
  set(ps, { name: 'Plan', items: [{ song: c, key: 'Dm' }, { song: a, key: 'C' }] });
  store.set(`songs.${a}.hearIn`, 11); // the user transposes Alpha after the build
  toasts.at(-1).opts.action.run(); // the toast's Undo
  assert.deepEqual(store.get().setlists[r1.ret.id].songIds, [a, b]);
  assert.equal(store.get().songs[a].hearIn, 11, "the user's later key is kept");
  assert.deepEqual(songsOf(store)[c], songs1[c], "Gamma's key is back");
});

test('undo never removes a setlist the user edited since; another plugin cannot undo it', () => {
  const { store, ps, a, b } = world();
  const r = set(ps, { name: 'Plan', items: [{ song: a }] });
  assert.equal(ps.call(OTHER, { op: 'undo' }).ret.undone, false);
  store.addToSetlist(r.ret.id, b);
  ps.call(PL, { op: 'undo' });
  assert.ok(store.get().setlists[r.ret.id], 'kept: the user added a song to it');
});

test('replaceSetlistSongs keeps Perform on the current entry', () => {
  const { store, a, b, c } = world();
  const id = store.addSetlist('L', [a, b, c], { select: true });
  store.set('settings.currentSongId', b);
  store.set('settings.setlistIndex', 1);
  assert.equal(store.replaceSetlistSongs(id, [c, a, b]), true);
  assert.equal(store.get().settings.setlistIndex, 2, 'follows Beta to its new place');
  assert.equal(store.replaceSetlistSongs(id, [c, a]), true);
  assert.equal(store.get().settings.setlistGap, true, 'Beta gone: a gap where it was');
  assert.equal(store.replaceSetlistSongs(id, [c, a]), false, 'no change');
  assert.equal(store.replaceSetlistSongs('nope', [a]), false);
});

test('the permission sheet words setlist plainly (SETLIST.md)', () => {
  const lines = permissionLines({ setlist: true, read: ['library.index'] }, 'integration');
  const l = lines.find((x) => x.key === 'setlist');
  assert.equal(l.text, SETLIST_WORDS);
  assert.equal(SETLIST_WORDS,
    "Build setlists from your library and set those songs' keys (never deletes songs or changes their sounds)");
  assert.equal(permissionLines({ setlist: false }, 'integration').some((x) => x.key === 'setlist'), false);
});
