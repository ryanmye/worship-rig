// Lane NITS (native/docs/reviews/nits-triage.md): D55 re-review nits in the History dialog and the store.
// R2-N5: History's Undo / Redo enable by the same rule the steps follow (historyTarget, review S6), not by position.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canStep } from '../../../app/js/views/chart/history.js';
import { makeStore } from './helpers.mjs';

const c = (text) => ({ text, format: 'chordpro' });

test('NITS R2-N5: Redo is off when nothing was made from the version shown, though a later version exists', () => {
  const store = makeStore();
  const id = store.currentSong().id;
  store.setChart(id, c('B')); // the song shows B (the history below is written over the one this records)
  // B shown; C, the next one, was made from A (B was restored or reached another way): Redo has nowhere to go
  store.set(`songs.${id}.chartHistory`, { pos: 1, list: [
    { chart: c('A'), by: null, t: 1, id: 'a' },
    { chart: c('B'), by: null, t: 2, id: 'b', from: 'a' },
    { chart: c('C'), by: null, t: 3, id: 'c', from: 'a' },
  ] });
  const song = store.getSong(id);
  assert.equal(song.chartHistory.pos, 1);
  assert.equal(canStep(song, 'redo'), false, 'by position (pos 1 of 3) it was on');
  assert.equal(store.chartHistory(id, 'redo', 'b').ok, false, 'and the step itself refuses');
  assert.equal(canStep(song, 'undo'), true);
  // after Undo to A, Redo goes to C (the newest made from A)
  assert.equal(store.chartHistory(id, 'undo', 'b').ok, true);
  const after = store.getSong(id);
  assert.equal(after.chart.text, 'A');
  assert.equal(canStep(after, 'undo'), false);
  assert.equal(canStep(after, 'redo'), true);
});

test('NITS R2-N5: a plain run of saves: Undo / Redo as before', () => {
  const store = makeStore();
  const id = store.currentSong().id;
  for (const t of ['A', 'B', 'C']) store.setChart(id, c(t));
  let s = store.getSong(id);
  assert.equal(canStep(s, 'undo'), true);
  assert.equal(canStep(s, 'redo'), false);
  const shown = s.chartHistory.list[s.chartHistory.pos].id;
  assert.equal(store.chartHistory(id, 'undo', shown).ok, true);
  s = store.getSong(id);
  assert.equal(canStep(s, 'redo'), true);
  assert.equal(canStep(null, 'undo'), false);
});
