// D55 (Ryan 2026-11-29): a song's chart and notes keep their last versions (song.chartHistory / song.notesHistory,
// optional, absent until the first edit). Undo / Redo move along them without a new version, a save after an Undo is
// appended (nothing lost), Restore appends a copy; caps by count and size; who (withAuthor, null = this Mac) and when;
// migrate() idempotent with unknown fields kept; persisted and in library exports; Revert leaves it alone.
// CONTRACT_CHANGES "Chart and notes history (D55)"; the review fixes (REVIEW-chart-history) are in
// chart-history-review.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  migrate, normalizeHistory, historyTarget, CHART_HISTORY_MAX, CHART_HISTORY_MAX_CHARS, NOTES_HISTORY_MAX,
  NOTES_MERGE_MS, memoryStorage, STORAGE_KEY,
} from '../../../app/js/store.js';
import { makeStore } from './helpers.mjs';

function clocked(o = {}) {
  let t = 1_000_000;
  const store = makeStore({ now: () => t, ...o });
  return { store, id: store.currentSong().id, advance: (ms) => { t += ms; }, now: () => t };
}
const texts = (store, id) => store.getSong(id).chartHistory.list.map((e) => (e.chart ? e.chart.text : null));
const pos = (store, id) => store.getSong(id).chartHistory.pos;
/** Review S2: a version's id by its place in the list. */
const vid = (store, id, i) => store.getSong(id).chartHistory.list.at(i).id;
const shown = (store, id) => vid(store, id, pos(store, id));

test('absent until the first edit; each chart write is a version (who, when); the chart from before is the first',
  () => {
    const { store, id, advance, now } = clocked();
    assert.equal('chartHistory' in store.getSong(id), false);
    assert.equal('notesHistory' in store.getSong(id), false, 'a fresh song has no notes history either');
    store.setChart(id, { text: 'one' });
    assert.deepEqual(texts(store, id), ['one'], 'no chart before: nothing older to keep');
    advance(1000);
    store.withAuthor('Sam’s iPhone', () => store.setChart(id, { text: 'two' }));
    store.set(`songs.${id}.chart`, { text: 'three' }); // a raw write (a remote's set) counts too
    const h = store.getSong(id).chartHistory;
    assert.deepEqual(texts(store, id), ['one', 'two', 'three']);
    assert.deepEqual(h.list.map((e) => e.by), [null, 'Sam’s iPhone', null], 'null = this Mac');
    assert.equal(new Set(h.list.map((e) => e.id)).size, 3, 'review S2: each version has its own id');
    assert.equal(h.list[1].t, now());
    assert.equal(h.pos, 2);
    store.setChart(id, null); // removing the chart is a version too
    assert.equal(texts(store, id).at(-1), null);
    assert.equal(store.getSong(id).chart, undefined);
  });

test('Undo / Redo move without a new version; a save after Undo is appended (the undone ones stay); Restore is a new '
  + 'version', () => {
  const { store, id } = clocked();
  for (const t of ['a', 'b', 'c']) store.setChart(id, { text: t });
  assert.deepEqual(store.chartHistory(id, 'undo'), { ok: true, changed: true, pos: 1, id: vid(store, id, 1) });
  assert.equal(store.getSong(id).chart.text, 'b');
  store.chartHistory(id, 'undo');
  assert.equal(store.getSong(id).chart.text, 'a');
  assert.equal(store.chartHistory(id, 'undo').ok, false, 'nothing earlier');
  store.chartHistory(id, 'redo');
  assert.equal(store.getSong(id).chart.text, 'b');
  assert.deepEqual(texts(store, id), ['a', 'b', 'c'], 'no version added by Undo / Redo');
  store.setChart(id, { text: 'd' });
  assert.deepEqual(texts(store, id), ['a', 'b', 'c', 'd'], 'appended: c is still there');
  assert.equal(pos(store, id), 3);
  assert.equal(store.chartHistory(id, 'redo').ok, false, 'nothing later');
  const r = store.withAuthor('Ryan’s phone', () => store.chartHistory(id, 'restore', vid(store, id, 2)));
  assert.equal(r.ok, true);
  assert.equal(store.getSong(id).chart.text, 'c');
  assert.deepEqual(texts(store, id), ['a', 'b', 'c', 'd', 'c'], 'a restore is a new version');
  assert.equal(store.getSong(id).chartHistory.list.at(-1).by, 'Ryan’s phone');
  assert.equal(store.getSong(id).chartHistory.list.at(-1).kind, 'restore');
  assert.equal(store.chartHistory(id, 'restore', vid(store, id, 4)).ok, false, 'the version shown: nothing to do');
  assert.equal(store.chartHistory(id, 'restore', 'nope').ok, false);
  assert.equal(store.chartHistory(id, 'restore', 2).ok, false, 'S2: an index is no version id');
  assert.equal(store.chartHistory(id, 'sideways').code, 'invalid');
  assert.equal(store.chartHistory('nope', 'undo').code, 'no-song');
  // undo back to "no chart": the chart field goes, and Redo brings it back
  const s2 = clocked();
  s2.store.setChart(s2.id, { text: 'x' });
  s2.store.setChart(s2.id, null);
  s2.store.setChart(s2.id, { text: 'y' });
  s2.store.chartHistory(s2.id, 'undo');
  assert.equal(s2.store.getSong(s2.id).chart, undefined);
  s2.store.chartHistory(s2.id, 'redo');
  assert.equal(s2.store.getSong(s2.id).chart.text, 'y');
});

test('caps: CHART_HISTORY_MAX versions, CHART_HISTORY_MAX_CHARS of JSON per song (the oldest go; the newest stays)',
  () => {
    const { store, id } = clocked();
    for (let i = 0; i < CHART_HISTORY_MAX + 5; i++) store.setChart(id, { text: `v${i}` });
    const h = store.getSong(id).chartHistory;
    assert.equal(h.list.length, CHART_HISTORY_MAX);
    assert.equal(h.list[0].chart.text, 'v5');
    assert.equal(h.pos, CHART_HISTORY_MAX - 1);
    // big charts: the size cap bites first
    const big = (c) => ({ text: c.repeat(30000) });
    for (const c of 'abcdefg') store.setChart(id, big(c));
    const h2 = store.getSong(id).chartHistory;
    assert.ok(JSON.stringify(h2.list).length <= CHART_HISTORY_MAX_CHARS, `${JSON.stringify(h2.list).length}`);
    assert.equal(h2.list.at(-1).chart.text[0], 'g');
    assert.equal(h2.pos, h2.list.length - 1);
    // one chart over the cap on its own is still kept (the newest always stays)
    store.setChart(id, { text: 'z'.repeat(65000) });
    store.setChart(id, { text: 'y'.repeat(65000) });
    assert.equal(store.getSong(id).chartHistory.list.at(-1).chart.text[0], 'y');
  });

test('notes: their own history (NOTES_HISTORY_MAX); one author’s edits within NOTES_MERGE_MS are one version', () => {
  const { store, id, advance } = clocked();
  const p = `songs.${id}.notes`;
  const before = store.getSong(id).notes;
  store.set(p, 'C');
  store.set(p, 'Ca');
  store.set(p, 'Capo');
  let h = store.getSong(id).notesHistory;
  assert.deepEqual(h.list.map((e) => e.notes), [before, 'Capo'].filter((x) => x !== ''), 'typing merges');
  advance(NOTES_MERGE_MS + 1);
  store.set(p, 'Capo 3');
  store.withAuthor('Sam', () => store.set(p, 'Capo 3, slow'));
  h = store.getSong(id).notesHistory;
  assert.deepEqual(h.list.slice(-3).map((e) => e.notes), ['Capo', 'Capo 3', 'Capo 3, slow'], 'time or author splits');
  assert.equal(store.notesHistory(id, 'undo').ok, true);
  assert.equal(store.getSong(id).notes, 'Capo 3');
  for (let i = 0; i < NOTES_HISTORY_MAX + 4; i++) {
    advance(NOTES_MERGE_MS + 1);
    store.set(p, `n${i}`);
  }
  assert.equal(store.getSong(id).notesHistory.list.length, NOTES_HISTORY_MAX);
  assert.ok(!('chartHistory' in store.getSong(id)), 'separate from the chart’s');
});

test('normalizeHistory / migrate: idempotent, unknown fields kept, bad entries dropped, pos clamped; a raw write of '
  + 'the field is cleaned', () => {
  const raw = { pos: 9, extra: 1, list: [{ chart: { text: 'a' }, by: '  Sam ', t: 5, note: 'kept' }, { chart: 'bad' },
    'junk', { chart: null, by: '', t: 'x' }] };
  const h = normalizeHistory(raw, 'chart');
  assert.deepEqual(h, { pos: 1, extra: 1, list: [{ chart: { text: 'a' }, by: 'Sam', t: 5, note: 'kept', id: '5' },
    { chart: null, by: null, t: null, id: '0' }] }, 'review S2: an id for each');
  assert.deepEqual(normalizeHistory(h, 'chart'), h, 'idempotent');
  assert.equal(normalizeHistory({ list: [] }, 'chart'), null);
  assert.equal(normalizeHistory({ list: [{ notes: 3 }] }, 'notes'), null);
  const { store, id } = clocked();
  store.setChart(id, { text: 'x' });
  const lib = JSON.parse(store.exportJSON());
  const once = migrate(JSON.parse(JSON.stringify(lib)));
  assert.deepEqual(migrate(JSON.parse(JSON.stringify(once))), once, 'migrate idempotent');
  const song = once.songs[id];
  assert.deepEqual(song.chartHistory.list.map((e) => e.chart.text), ['x']);
  lib.songs[id].chartHistory = { pos: 0, list: [{ chart: 'nope' }] };
  assert.ok(!('chartHistory' in migrate(lib).songs[id]), 'unusable: dropped');
  assert.equal(store.set(`songs.${id}.chartHistory`, { pos: 0, list: [] }), false, 'a raw write is cleaned/refused');
  assert.equal(store.set(`songs.${id}.chartHistory`, null), true, 'and may remove it');
});

test('persisted, in library exports and restores; historyTarget (remote-host’s held rule) is pure', () => {
  const storage = memoryStorage();
  const a = makeStore({ storage, debounceMs: 0 });
  const id = a.currentSong().id;
  a.setChart(id, { text: 'old' });
  a.setChart(id, { text: 'new' });
  a.persistNow();
  assert.match(storage.getItem(STORAGE_KEY), /chartHistory/);
  const b = makeStore({ storage });
  assert.deepEqual(b.getSong(id).chartHistory.list.map((e) => e.chart.text), ['old', 'new']);
  const c = makeStore();
  assert.equal(c.importJSON(a.exportJSON(), { replace: true }).ok, true);
  assert.deepEqual(c.getSong(id).chartHistory.list.map((e) => e.chart.text), ['old', 'new'], 'a restore keeps it');
  const song = a.getSong(id);
  assert.deepEqual(historyTarget(song, 'chart', 'undo'),
    { value: { text: 'old' }, pos: 0, id: song.chartHistory.list[0].id });
  assert.equal(historyTarget(song, 'chart', 'redo'), undefined);
  assert.equal(historyTarget(song, 'notes', 'undo'), undefined);
  assert.deepEqual(a.getSong(id), song, 'nothing written');
});

test('Perform’s Revert (controller.revertSong’s fields) leaves the chart and its history alone', () => {
  const { store, id } = clocked();
  store.setChart(id, { text: 'kept' });
  const before = JSON.stringify([store.getSong(id).chart, store.getSong(id).chartHistory]);
  for (const k of ['patch', 'drone', 'tempo', 'playIn', 'hearIn', 'transposeOctave', 'minor']) {
    store.set(`songs.${id}.${k}`, store.getSong(id)[k]);
  }
  assert.equal(JSON.stringify([store.getSong(id).chart, store.getSong(id).chartHistory]), before);
});
