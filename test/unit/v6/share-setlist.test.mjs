// SHARE (D110): a setlist as one file and into another library (shared/share-setlist.js, share-setlist.js), over real stores.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blankSong } from '../../../app/js/presets.js';
import { createStore, memoryStorage, skipOf } from '../../../app/js/store.js';
import { defaultSlot } from '../../../app/js/shared/params.js';
import { withPlaceKey, placeKeyOf, songAt } from '../../../app/js/shared/place-keys.js';
import { isSetlistFile, SETLIST_EXT, OLD_RIGS_REFUSE } from '../../../app/js/shared/share-setlist.js';
import { createShareSetlist, readSetlistFile } from '../../../app/js/share-setlist.js';

const G = { hearIn: 7, playIn: 0, transposeOctave: 0 };
const RIGS = [['sampler', 'salamander-piano', 'Grand Piano (Salamander)', 'Piano'], ['synth', 'warm-pad', 'Warm Pad', 'Synth Pads'],
  ['synth', 'strings', 'Strings', 'Synth Pads'], ['sampler', 'ep-rhodes', 'Rhodes', 'Electric Piano']]
  .map(([type, id, name, group]) => ({ ref: { type, id }, name, group }));
const MINE = [{ ref: { type: 'sampler', id: 'user:gb-big-grand' }, name: 'Big Grand', group: 'Piano' }];

function rig(more = []) {
  const store = createStore({ storage: memoryStorage(), warn: () => {}, seed: false });
  const instruments = [...RIGS, ...more];
  const share = createShareSetlist({ store, instruments: () => instruments, now: () => 0 });
  const song = (name, x = {}, inst = { type: 'sampler', id: 'salamander-piano' }) => {
    const s = blankSong({ name, ...x });
    s.patch.slots = [defaultSlot(0, inst), defaultSlot(1, { type: 'synth', id: 'warm-pad' })];
    return store.addSong(s, { setlistId: null });
  };
  return { store, share, song, instruments, names: () => store.get().songOrder.map((i) => store.getSong(i).name) };
}
/** Three songs, the first twice in two keys, one skipped, one with a sound of the sender's own. */
function sender() {
  const r = rig(MINE);
  const a = r.song('Way Maker', { notes: 'capo 2', tempo: 68, hearIn: 2 });
  const b = r.song('Lantern', {}, { type: 'sampler', id: 'user:gb-big-grand' });
  const c = r.song('Closer', { hearIn: 5 });
  const set = r.store.addSetlist('Sunday', [a, b, c, a], { select: true });
  r.store.set(`setlists.${set}.keys`, withPlaceKey(r.store.get().setlists[set], 3, G));
  r.store.setSkip(set, 2, true);
  r.store.set(`setlists.${set}.padFade`, 4);
  r.store.set(`songs.${a}.chart`, { text: '[Verse]\nD A', name: 'mine.txt' });
  return { ...r, a, b, c, set, file: (o) => r.share.file(set, o).text };
}
const add = (r, text, o) => {
  const l = r.share.look(text);
  assert.equal(l.ok, true, l.error);
  return { plan: l.plan, ...r.share.add(l.doc, o) };
};

test('songs, order, keys, skip, notes and charts arrive; the library stays as it was', () => {
  const s = sender();
  const r = rig();
  const own = r.song('Something of mine');
  const before = JSON.stringify(r.store.getSong(own));
  const x = add(r, s.file());
  const sl = r.store.get().setlists[x.setlistId];
  assert.equal(sl.name, 'Sunday');
  assert.deepEqual(sl.songIds.map((i) => r.store.getSong(i).name), ['Way Maker', 'Lantern', 'Closer', 'Way Maker']);
  assert.equal(sl.songIds[0], sl.songIds[3], 'one song, twice in the set');
  assert.deepEqual([0, 3].map((i) => songAt(r.store.get(), sl, i, sl.songIds[i]).hearIn), [2, 7]);
  assert.deepEqual(skipOf(sl), [2]);
  assert.equal(sl.padFade, 4);
  const w = r.store.getSong(sl.songIds[0]);
  assert.deepEqual([w.notes, w.chart.text, w.tempo], ['capo 2', '[Verse]\nD A', 68]);
  assert.equal(JSON.stringify(r.store.getSong(own)), before);
  assert.match(s.share.file(s.set).name, new RegExp(`^Sunday\\${SETLIST_EXT}$`));
});

test('nothing personal is in the file', () => {
  const s = sender();
  const id = s.a;
  const set = (p, v) => assert.equal(s.store.set(`songs.${id}.${p}`, v), true, p);
  set('patch.slots.0.keyboard', 'SECRET keyboard');
  set('patch.slots.0.midiOut', { port: 'SECRET synth', channel: 3 });
  set('patch.slots.0.output', 3);
  set('drone.output', 2);
  set('patch.slots.1.instrument', { type: 'au', id: '00000001-00000002', name: 'Some Synth', maker: 'Maker', state: 'z1:U0VDUkVU' });
  set('someField', 'SECRET field of a later version');
  set('patch.slots.0.file', '/Users/somebody/SECRET.wav');
  set('notes', 'first SECRET version');
  set('notes', 'capo 2');
  s.store.set('settings.outputNames', { SECRETdev: { 2: 'SECRET pair' } });
  const text = s.file();
  const doc = JSON.parse(text).shared;
  assert.doesNotMatch(text, /SECRET|U0VDUkVU|\/Users\//);
  assert.doesNotMatch(text, new RegExp(`${id}|${s.set}|mine\\.txt`), 'no ids of the library, no file names');
  assert.deepEqual(Object.keys(doc).sort(), ['schema', 'setlistOrder', 'setlists', 'songOrder', 'songs', 'sounds']);
  const au = doc.songs.s1.patch.slots[1].instrument;
  assert.deepEqual(au, { type: 'au', id: '00000001-00000002', name: 'Some Synth', maker: 'Maker' });
  assert.equal(doc.sounds['sampler:user:gb-big-grand'].name, 'Big Grand');
  const bare = JSON.parse(s.file({ words: false })).shared.songs.s1;
  assert.deepEqual([bare.notes, bare.chart], ['', undefined]);
  assert.deepEqual(s.share.behind(s.set).sounds.map((x) => x.name).sort(), ['Big Grand', 'Some Synth']);
});

test('the same song is used, one that differs goes in beside it by name, and a second time adds nothing', () => {
  const s = sender();
  const r = rig(MINE);
  const same = r.song('Way Maker', { tempo: 68, notes: 'capo 2', hearIn: 4 }); // only its key is another one
  r.store.set(`songs.${same}.chart`, { text: '[Verse]\nD A' });
  const other = r.song('Closer', { tempo: 90 });
  const x = add(r, s.file());
  assert.deepEqual(x.plan.songs.map((p) => p.how), ['yours', 'new', 'beside']);
  assert.equal(x.added, 2);
  const sl = r.store.get().setlists[x.setlistId];
  assert.equal(sl.songIds[0], same);
  assert.equal(r.store.getSong(same).hearIn, 4, 'your key stays the song’s');
  assert.deepEqual([0, 3].map((i) => placeKeyOf(sl, i).hearIn), [2, 7], 'the set has theirs');
  assert.equal(r.store.getSong(sl.songIds[2]).name, 'Closer (Sunday)');
  assert.equal(r.store.getSong(other).tempo, 90);
  const again = r.share.look(s.file());
  assert.equal(again.plan.already, x.setlistId);
  assert.deepEqual(again.plan.songs.map((p) => p.how), ['yours', 'yours', 'yours']);
  // changed here since: it isn't the same any more
  r.store.set(`songs.${sl.songIds[1]}.tempo`, 50);
  assert.equal(r.share.look(s.file()).plan.already, null);
});

test('a sound that isn’t there: Rig’s own of the same kind plays, and the wanted one comes back when it is', () => {
  const s = sender();
  const r = rig();
  const x = add(r, s.file());
  assert.deepEqual(x.plan.missing.map((m) => [m.name, m.kind, m.by.name, m.songs]), [['Big Grand', 'piano', 'Grand Piano', 1]]);
  const id = r.store.get().setlists[x.setlistId].songIds[1];
  const at = () => r.store.getSong(id).patch.slots[0];
  assert.equal(at().instrument.id, 'salamander-piano');
  assert.equal(r.share.restore(), 0, 'still not here');
  // passed on meanwhile, the file asks for the real one again
  assert.equal(JSON.parse(r.share.file(x.setlistId).text).shared.songs.s2.patch.slots[0].instrument.id, 'user:gb-big-grand');
  r.instruments.push(...MINE);
  assert.equal(r.share.restore(), 1);
  assert.equal(at().instrument.id, 'user:gb-big-grand');
  assert.equal('wanted' in at(), false);
  assert.equal(r.share.restore(), 0);
});

test('a sound no list knows (an Audio Unit, a pack since removed): its name says what stands in', () => {
  const s = rig(); // the sender has no list entry either
  const mk = (id, x) => s.song(id, {}, { type: 'sampler', id: `user:${id}`, ...x });
  const set = s.store.addSetlist('S', [mk('old-felt-piano'), mk('live-strings'), mk('whatever'),
    mk('x', { type: 'au', id: '00000001-00000002', name: 'Vintage E Piano' })]);
  const { plan } = rig().share.look(s.share.file(set).text);
  assert.deepEqual(plan.missing.map((m) => [m.name, m.by.name]), [['Old Felt Piano', 'Grand Piano'], ['Live Strings', 'Strings'],
    ['Whatever', 'Warm Pad'], ['Vintage E Piano', 'Rhodes']]);
});

test('a place given another sound since keeps it', () => {
  const s = sender();
  const r = rig();
  const x = add(r, s.file());
  const id = r.store.get().setlists[x.setlistId].songIds[1];
  r.store.set(`songs.${id}.patch.slots.0.instrument`, { type: 'synth', id: 'strings' });
  r.instruments.push(...MINE);
  assert.equal(r.share.restore(), 0);
  assert.equal(r.store.getSong(id).patch.slots[0].instrument.id, 'strings');
});

test('Undo: the set and its new songs go, yours and a changed one stay, and you are back where you were', () => {
  const s = sender();
  const r = rig();
  const own = r.song('Mine');
  const set = r.store.addSetlist('Mine', [own], { select: true });
  r.store.selectSongId(own, 0);
  const lib = () => JSON.stringify([r.names(), r.store.get().setlistOrder, r.store.get().settings.currentSetlistId, r.store.currentSong().name]);
  const before = lib();
  const x = add(r, s.file(), { open: true });
  assert.equal(r.store.get().settings.currentSetlistId, x.setlistId);
  assert.equal(r.store.currentSong().name, 'Way Maker');
  assert.equal(r.share.undo(), true);
  assert.equal(lib(), before);
  assert.equal(r.store.get().settings.currentSetlistId, set);
  assert.equal(r.share.undo(), false, 'once');
  const y = add(r, s.file());
  r.store.set(`songs.${r.store.get().setlists[y.setlistId].songIds[1]}.tempo`, 99);
  r.share.undo();
  assert.deepEqual(r.names(), ['Mine', 'Lantern'], 'a song worked on since is kept');
});

test('Perform lock, a broken file, another file and a newer one change nothing', () => {
  const s = sender();
  const r = rig();
  const { doc } = r.share.look(s.file());
  r.store.set('settings.performLock', true);
  assert.equal(r.share.add(doc).ok, false);
  assert.deepEqual(r.names(), []);
  const text = s.file();
  const inside = (t, x) => JSON.stringify({ ...JSON.parse(t), shared: { ...JSON.parse(t).shared, ...x } });
  for (const [bad, why] of [['{', /not a Worship Rig setlist/], [s.store.exportJSON(), /not a Worship Rig setlist/],
    [inside(text, { schema: 99 }), /newer/], [inside(text, { setlists: {} }), /no songs/]]) {
    assert.match(readSetlistFile(bad).error, why);
  }
  assert.deepEqual([isSetlistFile(text), isSetlistFile(s.store.exportJSON()), isSetlistFile('')], [true, false, false]);
});

test('it never takes a library’s place, also through the ways a backup comes in', () => {
  const s = sender();
  const r = rig();
  r.song('Mine');
  assert.equal(r.store.importJSON(s.file(), { replace: true, dryRun: true }).ok, false);
  assert.equal(r.store.importJSON(s.file(), { replace: true }).ok, false);
  assert.deepEqual(r.names(), ['Mine']);
  const seed = createStore({ storage: memoryStorage(), warn: () => {} });
  seed.seedFactory();
  assert.equal(seed.pristine, true);
  assert.equal(seed.importJSON(s.file(), { replacePristine: true }).ok, false);
  // Rig 1.0 to 2.12 read the outside only: a library from the future, with nothing in it
  const { kind, ...old } = JSON.parse(s.file());
  assert.deepEqual([kind, old.songs, old.schema], ['setlist', {}, OLD_RIGS_REFUSE]);
  assert.match(r.store.importJSON(JSON.stringify(old), { replace: true }).error, /newer version/);
});

test('a file written by hand is cleaned as well', () => {
  const file = JSON.parse(sender().file());
  const doc = file.shared;
  doc.songs.s1.patch.slots[0].midiOut = { port: 'X', channel: 1, only: true };
  doc.songs.s1.plugin = 'com.example.x';
  doc.songs.s1.patch.slots[0].wanted = { instrument: { type: 'sampler', id: 'user:zzz' } };
  const { doc: d } = readSetlistFile(JSON.stringify(file));
  const s1 = d.songs[d.set.songIds[0]];
  assert.deepEqual([s1.plugin, s1.patch.slots[0].midiOut, s1.patch.slots[0].wanted], [undefined, undefined, undefined]);
});
