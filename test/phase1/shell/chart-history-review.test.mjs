// D55 review fixes (scratch REVIEW-chart-history.md, FIX-FIRST): one test per finding, each failing without its fix.
// B1 the library-wide history budget and the restore cap; S1 a mirror records nothing; S2 version ids and stale
// steps; S3 a notes Restore never merges; S4 the device id, and "this Mac" reserved; S5 the Mac's newest version is
// pinned; S6 Undo after Undo-then-save; S7 song exports, copies and merges carry no history; S8 a chart the history
// doesn't hold is recorded before a step; N1 unknown fields capped; N2 Undo at the cap; N6 a long list in one pass;
// N8 the version from before is nobody's. CONTRACT_CHANGES "Chart and notes history (D55)", "D55 review fixes".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createStore, memoryStorage, normalizeHistory, historiesChars, HISTORY_BUDGET_CHARS, LIBRARY_MAX_CHARS,
  LIBRARY_RESTORE_MAX_CHARS, CHART_HISTORY_MAX, NOTES_HISTORY_MAX, STORAGE_KEY, authorName,
} from '../../../app/js/store.js';
import { whoOf, labelOf } from '../../../app/js/views/chart/history.js';
import { makeStore } from './helpers.mjs';

function clocked(o = {}) {
  let t = 1_000_000;
  const store = makeStore({ now: () => t, ...o });
  return { store, id: store.currentSong().id, advance: (ms) => { t += ms; } };
}
const hist = (store, id) => store.getSong(id).chartHistory;
const texts = (store, id) => hist(store, id).list.map((e) => (e.chart ? e.chart.text : null));
const shownId = (store, id) => hist(store, id).list[hist(store, id).pos].id;
/** A library with `n` more songs (blank). */
function withSongs(store, n) {
  const ids = [];
  for (let i = 0; i < n; i++) ids.push(store.addSong(null, { name: `S${i}`, setlistId: null }));
  return ids;
}

test('B1: the histories together stay under HISTORY_BUDGET_CHARS; the oldest versions across songs go first', () => {
  assert.equal(HISTORY_BUDGET_CHARS, LIBRARY_RESTORE_MAX_CHARS - LIBRARY_MAX_CHARS, 'a 2 MB library still restores');
  const { store, advance } = clocked();
  const ids = withSongs(store, 30);
  const chart = (i, v) => ({ text: `${i}:${v}:${'x'.repeat(3000)}` });
  for (let v = 0; v < 12; v++) {
    for (const [i, id] of ids.entries()) {
      advance(1000);
      store.setChart(id, chart(i, v));
    }
  }
  const total = historiesChars(store.get().songs);
  assert.ok(total <= HISTORY_BUDGET_CHARS, `${total} ≤ ${HISTORY_BUDGET_CHARS}`);
  // the oldest go first: the first song's first versions are gone, the last song's newest is there
  assert.ok(!texts(store, ids[0]).some((x) => x && x.startsWith('0:0:')), 'the oldest version went');
  assert.ok(texts(store, ids.at(-1)).at(-1).startsWith('29:11:'), 'the newest stays');
  for (const id of ids) assert.equal(store.getSong(id).chart.text, texts(store, id)[hist(store, id).pos]);
});

/** Notes on `n` new songs, each written 3 times over time (each a notes version): ~9 KB of notes per song. */
function notesLibrary(n) {
  const c = clocked();
  const ids = withSongs(c.store, n);
  for (let v = 0; v < 3; v++) {
    for (const id of ids) {
      c.advance(61000);
      c.store.set(`songs.${id}.notes`, `${v}`.repeat(9000) + id);
    }
  }
  return { ...c, ids };
}

test('B1: notes history counts; a library past 2 MB of notes still restores its own backup (the history goes)', () => {
  const { store } = notesLibrary(200); // 2.1 MB of songs and notes, and 3.6 MB of notes versions without B1
  assert.ok(historiesChars(store.get().songs) <= HISTORY_BUDGET_CHARS, 'notes history in the budget');
  const lib = store.exportJSON({ pretty: false });
  assert.ok(lib.length <= LIBRARY_RESTORE_MAX_CHARS, `${lib.length}`);
  assert.equal(makeStore().importJSON(lib, { replace: true }).ok, true, 'its own backup restores');
  // persistNow: the same (the saved library is what the backups copy)
  const storage = memoryStorage();
  const c = createStore({ storage, requestIdle: null, warn: () => {}, autoFlush: false, debounceMs: 0 });
  assert.equal(c.importJSON(lib, { replace: true }).ok, true);
  const big = store.getSong(store.get().songOrder.at(-1)).notesHistory;
  for (const id of c.get().songOrder.slice(0, 20)) c.set(`songs.${id}.notesHistory`, big);
  c.persistNow();
  assert.ok(storage.getItem(STORAGE_KEY).length <= LIBRARY_RESTORE_MAX_CHARS, 'saved within the restore cap');
});

test('B1: a chart save is never refused while history could go; once none is left the refusal says so', () => {
  const { store, ids } = notesLibrary(200);
  assert.ok(JSON.stringify(store.get()).length > LIBRARY_RESTORE_MAX_CHARS - 2 * 62000, 'near the cap');
  const before = historiesChars(store.get().songs);
  const r = store.setChart(ids[0], { text: 'C'.repeat(60000) });
  assert.equal(r.ok, true, r.error);
  assert.ok(historiesChars(store.get().songs) < before, 'the history went first');
  // fill the rest of the room with what no trim can free: then a refusal, and it says the history is gone already
  const rest = () => JSON.stringify(store.get()).length - historiesChars(store.get().songs);
  let i = 0;
  while (rest() < LIBRARY_RESTORE_MAX_CHARS - 39000) store.set(`songs.${ids[++i]}.filler`, 'f'.repeat(9000));
  const r2 = store.setChart(ids[1], { text: 'D'.repeat(60000) });
  assert.equal(r2.ok, false);
  assert.equal(r2.code, 'too-large');
  assert.match(r2.error, /were already let go to make room/);
  assert.ok(JSON.stringify(store.get()).length <= LIBRARY_RESTORE_MAX_CHARS);
});

test('B1: a whole library past the restore cap because of its history is trimmed on import, not refused', () => {
  const { store } = notesLibrary(200);
  const doc = JSON.parse(store.exportJSON({ pretty: false }));
  const keys = Object.keys(doc.songs);
  const list = Array.from({ length: 3 }, (_, k) => ({ notes: `${k}`.repeat(9000), by: null, t: 10 + k }));
  for (const k of keys.slice(0, 40)) doc.songs[k].notesHistory = { pos: 2, list };
  const text = JSON.stringify(doc);
  assert.ok(text.length > LIBRARY_RESTORE_MAX_CHARS, `${text.length}`);
  const b = makeStore();
  const r = b.importJSON(text, { replace: true });
  assert.equal(r.ok, true, r.error);
  assert.ok(JSON.stringify(b.get()).length <= LIBRARY_RESTORE_MAX_CHARS);
});

test('S1: a mirror (the full remote’s) records no version: the Mac’s patch brings its history', () => {
  const m = createStore({ storage: memoryStorage(), seed: true, mirror: true, requestIdle: null, warn: () => {},
    autoFlush: false });
  const id = m.currentSong().id;
  m.setChart(id, { text: 'phone edit' });
  m.set(`songs.${id}.notes`, 'phone notes');
  assert.equal(m.getSong(id).chart.text, 'phone edit');
  assert.ok(!('chartHistory' in m.getSong(id)) && !('notesHistory' in m.getSong(id)), 'no phantom version');
});

test('S2: Restore names a version by id (a cap shifting the list restores the same one); a stale Undo / Redo is '
  + 'refused, not applied twice', () => {
  const { store, id, advance } = clocked();
  for (let i = 0; i < CHART_HISTORY_MAX; i++) {
    advance(1000);
    store.setChart(id, { text: `v${i}` });
  }
  const pick = hist(store, id).list[3]; // "v3"
  advance(1000);
  store.withAuthor({ name: 'Phone', device: 'd2' }, () => store.setChart(id, { text: 'phone' })); // evicts v0
  assert.equal(hist(store, id).list[3].chart.text, 'v4', 'the indices moved');
  assert.equal(store.chartHistory(id, 'restore', pick.id).ok, true);
  assert.equal(store.getSong(id).chart.text, 'v3', 'the version picked, not the one now at its index');
  // two devices each tap Undo once from the same version: the second is stale (probe P8: C → A before)
  const s2 = clocked();
  for (const x of ['A', 'B', 'C']) s2.store.setChart(s2.id, { text: x });
  const from = shownId(s2.store, s2.id);
  assert.equal(s2.store.withAuthor('Phone 1', () => s2.store.chartHistory(s2.id, 'undo', from)).ok, true);
  const r = s2.store.withAuthor('Phone 2', () => s2.store.chartHistory(s2.id, 'undo', from));
  assert.equal(r.code, 'stale');
  assert.equal(s2.store.getSong(s2.id).chart.text, 'B', 'one step, not two');
  assert.equal(s2.store.chartHistory(s2.id, 'redo', 'zzz').code, 'stale');
});

test('S3: a notes Restore within 60 s of the same author’s typing appends; it never merges the typed text away', () => {
  const { store, id, advance } = clocked();
  const p = `songs.${id}.notes`;
  store.set(p, 'v1');
  advance(120000);
  store.set(p, 'v2 typed');
  advance(5000);
  store.set(p, 'v2 typed more');
  advance(5000);
  const list = () => store.getSong(id).notesHistory.list;
  const v1 = list().find((e) => e.notes === 'v1');
  assert.equal(store.notesHistory(id, 'restore', v1.id).ok, true);
  assert.equal(store.getSong(id).notes, 'v1');
  assert.ok(list().some((e) => e.notes === 'v2 typed more'), 'the typed text is still a version (probe P1)');
  assert.equal(list().at(-1).kind, 'restore');
  advance(1000);
  store.set(p, 'v1 again');
  assert.equal(list().at(-1).notes, 'v1 again', 'typing after a restore is a version of its own');
  assert.equal(list().at(-2).notes, 'v1', 'the restore stays');
});

test('S4: a version keeps the device id; a remote named “this Mac” shows as remote; notes merge by device', () => {
  assert.equal(authorName('this Mac'), 'this Mac (remote)');
  assert.equal(authorName('  MAC '), 'MAC (remote)');
  assert.equal(authorName('Sam’s Mac mini'), 'Sam’s Mac mini');
  const { store, id, advance } = clocked();
  store.withAuthor({ name: 'this Mac', device: 'd7' }, () => store.setChart(id, { text: 'x' }));
  const e = hist(store, id).list.at(-1);
  assert.equal(e.by, 'this Mac (remote)');
  assert.equal(e.dev, 'd7');
  assert.equal(whoOf(e), 'this Mac (remote)');
  assert.equal(whoOf({ by: 'this mac', t: 1 }), 'this mac (remote)', 'the dialog never shows it as the Mac’s');
  assert.equal(whoOf({ by: null }), 'this Mac');
  // a forgotten device's name taken by a new one: two devices, one name, a version each
  const p = `songs.${id}.notes`;
  store.withAuthor({ name: 'iPhone', device: 'd1' }, () => store.set(p, 'one'));
  advance(1000);
  store.withAuthor({ name: 'iPhone', device: 'd9' }, () => store.set(p, 'two'));
  const n = store.getSong(id).notesHistory.list;
  assert.deepEqual(n.slice(-2).map((x) => [x.notes, x.dev]), [['one', 'd1'], ['two', 'd9']], 'not merged');
  assert.deepEqual(normalizeHistory({ list: [{ chart: null, by: 'this Mac', dev: 'd3', t: 1 }] }, 'chart').list[0].by,
    'this Mac (remote)', 'a file can’t make a remote the Mac either');
});

test('S5: a run of remote saves never pushes out the newest version this Mac made', () => {
  const { store, id, advance } = clocked();
  store.setChart(id, { text: 'Ryan’s chart' });
  for (let i = 0; i < CHART_HISTORY_MAX + 10; i++) {
    advance(100);
    store.withAuthor({ name: 'Guest', device: 'd5' }, () => store.setChart(id, { text: `junk ${i}` }));
  }
  const h = hist(store, id);
  assert.equal(h.list.length, CHART_HISTORY_MAX);
  assert.ok(h.list.some((e) => e.chart && e.chart.text === 'Ryan’s chart' && !e.dev), 'pinned');
  const ryan = h.list.find((e) => e.chart && e.chart.text === 'Ryan’s chart');
  assert.equal(store.chartHistory(id, 'restore', ryan.id).ok, true);
  assert.equal(store.getSong(id).chart.text, 'Ryan’s chart');
  // notes: the same
  const p = `songs.${id}.notes`;
  store.set(p, 'Mac notes');
  for (let i = 0; i < NOTES_HISTORY_MAX + 5; i++) {
    advance(61000);
    store.withAuthor({ name: 'Guest', device: 'd5' }, () => store.set(p, `junk ${i}`));
  }
  assert.ok(store.getSong(id).notesHistory.list.some((e) => e.notes === 'Mac notes'));
});

test('S6: Undo after Undo-then-save goes back to the version the save was made from (the undone one stays undone)',
  () => {
    const { store, id } = clocked();
    for (const x of ['A', 'B', 'C']) store.setChart(id, { text: x });
    store.chartHistory(id, 'undo', shownId(store, id)); // B
    store.setChart(id, { text: 'D' }); // a typo fix on B
    assert.equal(store.chartHistory(id, 'undo', shownId(store, id)).ok, true);
    assert.equal(store.getSong(id).chart.text, 'B', 'not the helper’s C');
    assert.equal(store.chartHistory(id, 'redo', shownId(store, id)).ok, true);
    assert.equal(store.getSong(id).chart.text, 'D', 'Redo comes back to D');
    store.chartHistory(id, 'undo', shownId(store, id));
    store.chartHistory(id, 'undo', shownId(store, id));
    assert.equal(store.getSong(id).chart.text, 'A');
    assert.deepEqual(texts(store, id), ['A', 'B', 'C', 'D'], 'C stays in the list (Restore reaches it)');
  });

test('S7: a song export, a copy, Duplicate, a merge import and a pack song carry no history; a backup does', () => {
  const { store, id } = clocked();
  store.setChart(id, { text: 'one' });
  store.setChart(id, { text: 'two' });
  store.set(`songs.${id}.notes`, 'deleted text');
  store.set(`songs.${id}.notes`, '');
  const file = JSON.parse(store.exportSong(id));
  assert.ok(!('chartHistory' in file.song) && !('notesHistory' in file.song), 'share a sound: no history');
  assert.ok(!store.exportSong(id).includes('deleted text'));
  const dup = store.duplicateSong(id);
  assert.ok(!('chartHistory' in store.getSong(dup)), 'Duplicate');
  const copy = store.addSong(store.getSong(id), { name: 'copy' });
  assert.ok(!('chartHistory' in store.getSong(copy)), 'addSong(from)');
  const b = makeStore();
  const lib = store.exportJSON();
  assert.match(lib, /chartHistory/, 'a library export (backup) keeps it');
  const r = b.importJSON(lib);
  for (const sid of r.songIds) assert.ok(!('chartHistory' in b.getSong(sid)), 'a merge brings none');
  const withHist = JSON.stringify({ app: 'worship-rig', kind: 'song', schema: 2,
    song: { ...store.getSong(id), id: 'x' } });
  const r2 = b.importJSON(withHist);
  assert.ok(!('chartHistory' in b.getSong(r2.songIds[0])), 'an old song file’s history is left out');
  const packs = b.topUpPacks([{ packId: 'pk:song.json', hash: 'h1', mode: 'auto',
    song: { ...store.getSong(id), id: 'x' } }]);
  assert.equal(packs.added.length, 1);
  assert.ok(!('chartHistory' in b.getSong(packs.added[0])), 'a pack song');
});

test('S8: a chart the history does not hold (a whole-song write, an older build) is a version before any step', () => {
  const { store, id } = clocked();
  store.setChart(id, { text: 'A' });
  store.setChart(id, { text: 'B' });
  const song = JSON.parse(JSON.stringify(store.getSong(id)));
  song.chart = { text: 'C (whole-song write)' };
  assert.equal(store.set(`songs.${id}`, song), true);
  assert.equal(texts(store, id).at(-1), 'C (whole-song write)', 'a whole-song write is recorded');
  // an older build wrote the chart and kept the field it doesn't know
  const s = clocked();
  s.store.setChart(s.id, { text: 'A' });
  s.store.setChart(s.id, { text: 'B' });
  const h = hist(s.store, s.id);
  const lib = JSON.parse(s.store.exportJSON());
  lib.songs[s.id].chart = { text: 'C (old build)' };
  lib.songs[s.id].chartHistory = h;
  const t = makeStore();
  t.importJSON(JSON.stringify(lib), { replace: true });
  assert.equal(t.chartHistory(s.id, 'undo', shownId(t, s.id)).ok, true);
  assert.equal(t.getSong(s.id).chart.text, 'B');
  assert.ok(texts(t, s.id).includes('C (old build)'), 'kept as a version (probe P2: lost before)');
  assert.equal(hist(t, s.id).list.find((e) => e.chart && e.chart.text === 'C (old build)').kind, 'found');
  t.chartHistory(t.getSong(s.id).id, 'redo', shownId(t, s.id));
  assert.equal(t.getSong(s.id).chart.text, 'C (old build)', 'and Redo brings it back');
});

test('N1: unknown fields are capped (top level, an oversized entry); N6: a long list is cleaned in one pass', () => {
  const huge = 'y'.repeat(3_000_000);
  const h = normalizeHistory({ pos: 0, junk: huge, list: [{ chart: { text: 'a' }, extra: huge }] }, 'chart');
  assert.ok(JSON.stringify(h).length < 1000, `${JSON.stringify(h).length}`);
  assert.equal(normalizeHistory({ pos: 0, small: 1, list: [{ chart: { text: 'a' } }] }, 'chart').small, 1, 'kept');
  const list = Array.from({ length: 20000 }, (_, i) => ({ chart: { text: `v${i}` }, by: null, t: i }));
  const t0 = Date.now();
  const n = normalizeHistory({ pos: 19999, list }, 'chart');
  assert.ok(Date.now() - t0 < 1500, 'fast');
  assert.equal(n.list.length, CHART_HISTORY_MAX);
  assert.equal(n.list.at(-1).chart.text, 'v19999');
  assert.equal(n.pos, CHART_HISTORY_MAX - 1);
  const { store, id } = clocked();
  store.set(`songs.${id}.chartHistory`, { pos: 0, list: [{ chart: { text: 'a' }, extra: huge }] });
  assert.ok(JSON.stringify(store.get()).length < 1_000_000, 'a raw write is capped too');
});

test('N2: Undo / Redo add no version, so they are not refused for size where a save would be', () => {
  const { store, id } = clocked();
  store.setChart(id, { text: 'b'.repeat(60000) });
  store.setChart(id, { text: 'small' });
  const [pad] = withSongs(store, 1);
  // fill the library to 90 000 under the restore cap with what no trim can free: the Undo needs 60 000 more, a
  // save of the same chart (a new version) 120 000
  let k = 0;
  while (JSON.stringify(store.get()).length < LIBRARY_RESTORE_MAX_CHARS - 99000) {
    store.set(`songs.${pad}.filler${k++}`, 'f'.repeat(9000));
  }
  const gap = LIBRARY_RESTORE_MAX_CHARS - 90000 - JSON.stringify(store.get()).length;
  store.set(`songs.${pad}.fillerEnd`, 'f'.repeat(gap));
  const r = store.chartHistory(id, 'undo', shownId(store, id));
  assert.equal(r.ok, true, r.error);
  assert.equal(store.getSong(id).chart.text[0], 'b');
});

test('N8: the version from before the history began is nobody’s', () => {
  const { store, id } = clocked();
  store.set(`songs.${id}.chart`, { text: 'written before' });
  store.set(`songs.${id}.chartHistory`, null);
  store.withAuthor({ name: 'Sam', device: 'd2' }, () => store.setChart(id, { text: 'Sam’s' }));
  const first = hist(store, id).list[0];
  assert.equal(first.kind, 'before');
  assert.equal(labelOf(first), 'Before the history began');
  assert.match(labelOf(hist(store, id).list[1]), /^Sam · /);
});
