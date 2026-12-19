// D52 page (Charts & notes level): app/remote/full/remote-store.js for a 'charts' device. It may write
// songs.<id>.chart and songs.<id>.notes and run setChart and the history steps, nothing else (D55: under the Mac's
// Locks too). D56: a chart write to the song on the Mac's screen asks "Update it live?" first (o.confirmLive) and goes
// with `live: true`; Cancel sends nothing; the Mac's `need-confirm` (the song came on screen meanwhile) asks then.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteStore, TEXT_MS, CHART_REFUSED } from '../../../app/remote/full/remote-store.js';
import { mirrorState } from '../../../app/js/remote-host.js';
import { createStore, memoryStorage } from '../../../app/js/store.js';
import { fakeClock, fakeStorage } from './full-fakes.mjs';

const quiet = { requestIdle: null, warn: () => {}, autoFlush: false, debounceMs: 0 };
const macStore = () => createStore({ storage: memoryStorage(), ...quiet });
const tick = () => new Promise((r) => setImmediate(r));
const snapOf = (mac, seq = 5) => ({ t: 'snap', seq, lib: JSON.parse(JSON.stringify(mirrorState(mac.get()))) });
const CHART = { v: 1, text: '{title: Mac}\n[G]From the Mac' };

function remote(o = {}) {
  const clock = fakeClock();
  const sent = [];
  const refusals = [];
  const asked = []; // D56: the songs "Update it live?" was asked for
  let answerLive = o.answerLive ?? true;
  let onScreen = o.showing ?? null; // D56: the song on the Mac's screen (null: none)
  let tier = o.tier || 'charts';
  let ctlLocked = null; // null: no ctl yet (the mirror's performLock decides)
  const store = createRemoteStore({
    request: (msg) => new Promise((resolve) => sent.push({ msg, resolve })),
    tier: () => tier,
    onRefuse: (e, w, detail) => refusals.push(detail === undefined ? [e, w] : [e, w, detail]),
    showing: (id) => id === onScreen,
    confirmLive: (id) => {
      asked.push(id);
      return Promise.resolve(answerLive);
    },
    macLocked: () => ctlLocked,
    localStorage: fakeStorage(), timers: clock.timers, now: clock.now,
  });
  store.setTier(tier);
  return {
    store, clock, sent, refusals, asked,
    setShowing(id) {
      onScreen = id;
    },
    setAnswer(v) {
      answerLive = v;
    },
    setTier(t) {
      tier = t;
      store.setTier(t);
    },
    lockCtl(v) {
      ctlLocked = v;
    },
    answer: async (i, ack) => {
      sent[i].resolve({ t: 'ack', id: `c${i}`, ...ack });
      await tick();
    },
  };
}

function withChart() {
  const mac = macStore();
  const id = mac.get().settings.currentSongId;
  mac.setChart(id, CHART);
  return { mac, id };
}

test('Charts & notes: chart and notes paths and setChart only; anything else is refused here, nothing sent', () => {
  const { mac, id } = withChart();
  const r = remote();
  r.store.applySnap(snapOf(mac));
  assert.equal(r.store.loadInfo.readOnly, false, 'the mirror takes its writes');
  const g0 = r.store.getSong(id).patch.slots[0].gain;
  assert.equal(r.store.set('slots.0.gain', 0.3), false);
  assert.deepEqual(r.refusals.at(-1), ['not-trusted', `songs.${id}.patch.slots.0.gain`]);
  assert.equal(r.store.getSong(id).patch.slots[0].gain, g0);
  assert.equal(r.store.set(`songs.${id}.name`, 'Renamed'), false);
  assert.equal(r.store.addSong(null, { name: 'no' }), null);
  assert.deepEqual(r.refusals.at(-1), ['not-trusted', 'addSong']);
  assert.equal(r.sent.length, 0);
  // notes: the 300 ms text rule, sent as a set
  assert.equal(r.store.set(`songs.${id}.notes`, 'Capo 3'), true);
  assert.equal(r.store.getSong(id).notes, 'Capo 3');
  r.clock.advance(TEXT_MS);
  assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'set', path: `songs.${id}.notes`, value: 'Capo 3' });
  // the chart: the helper (the editor's Done)
  r.store.setChart(id, { v: 1, text: '[G]Guest' });
  assert.equal(r.sent.at(-1).msg.op, 'setChart');
  assert.equal(r.store.getSong(id).chart.text, '[G]Guest', 'optimistic until the ack');
});

test('D56: a chart edit of the song on the Mac’s screen asks first: Update runs it and sends it live, Cancel sends '
  + 'nothing and leaves the mirror as it was; another song never asks', async () => {
  const { mac, id } = withChart();
  const r = remote({ showing: null });
  r.store.applySnap(snapOf(mac));
  r.setShowing(id);
  const res = r.store.setChart(id, { v: 1, text: '[G]One' });
  assert.equal(res.ok, true);
  assert.equal(r.sent.length, 0, 'nothing sent before the answer');
  assert.equal(r.store.getSong(id).chart.text, CHART.text, 'nor written here');
  await tick();
  assert.deepEqual(r.asked, [id]);
  assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'setChart', args: [id, { v: 1, text: '[G]One' }], live: true });
  assert.equal(r.store.getSong(id).chart.text, '[G]One', 'Update: optimistic as any save');
  await r.answer(r.sent.length - 1, { ok: true, ret: { ok: true } });
  assert.deepEqual(await res.wait, { ok: true });
  // Cancel: nothing sent, nothing changed here, the editor told (it keeps its text)
  r.setAnswer(false);
  const n = r.sent.length;
  const c = r.store.setChart(id, { v: 1, text: '[G]Two' });
  assert.deepEqual(await c.wait, { ok: false, cancelled: true, code: 'cancelled', error: '' });
  assert.equal(r.sent.length, n, 'nothing sent');
  assert.equal(r.store.getSong(id).chart.text, '[G]One');
  assert.deepEqual(r.refusals, [], 'a Cancel is no refusal');
  // a bad chart is said at once (no question first)
  const bad = r.store.setChart(id, { v: 1, text: '' });
  assert.equal(bad.ok, false);
  assert.equal(r.asked.length, 2);
  // the views' raw write of the chart path: the same question
  r.setAnswer(true);
  assert.equal(r.store.set(`songs.${id}.chart`, { v: 1, text: '[C]Raw' }), false, 'not yet');
  await tick();
  assert.equal(r.store.getSong(id).chart.text, '[C]Raw');
  r.store.flushOut();
  assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'set', path: `songs.${id}.chart`,
    value: { v: 1, text: '[C]Raw' }, live: true });
  // notes never ask; another song never asks
  r.store.set(`songs.${id}.notes`, 'n');
  const other = Object.keys(r.store.get().songs).find((k) => k !== id);
  r.store.setChart(other, { v: 1, text: '[G]Other' });
  assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'setChart', args: [other, { v: 1, text: '[G]Other' }] });
  assert.equal(r.asked.length, 3);
});

test('D56 race: the song came on the Mac’s screen after the page checked: the Mac’s need-confirm asks now; Update '
  + 'sends it again live, Cancel takes the Mac’s chart back (the editor keeps its text)', async () => {
  const { mac, id } = withChart();
  const r = remote();
  r.store.applySnap(snapOf(mac));
  const res = r.store.setChart(id, { v: 1, text: '[G]Race' });
  assert.equal(r.sent.at(-1).msg.live, undefined, 'not on screen as far as this page knew');
  await r.answer(0, { ok: false, error: 'need-confirm', ret: { needConfirm: true, songId: id } });
  assert.deepEqual(r.asked, [id]);
  assert.deepEqual(r.sent[1].msg, { t: 'op', op: 'setChart', args: [id, { v: 1, text: '[G]Race' }], live: true });
  await r.answer(1, { ok: true, ret: { ok: true } });
  assert.deepEqual(await res.wait, { ok: true });
  assert.equal(r.store.getSong(id).chart.text, '[G]Race');
  r.setAnswer(false);
  const res2 = r.store.setChart(id, { v: 1, text: '[G]No' });
  await r.answer(2, { ok: false, error: 'need-confirm', ret: { needConfirm: true, songId: id } });
  assert.deepEqual(await res2.wait, { ok: false, cancelled: true, code: 'cancelled', error: '' });
  assert.equal(r.sent.length, 3, 'nothing sent again');
  assert.equal(r.store.getSong(id).chart.text, '[G]Race', 'the Mac’s chart back here');
  assert.deepEqual(r.refusals, []);
  // the raw set's race: the same
  r.setAnswer(true);
  r.store.set(`songs.${id}.chart`, { v: 1, text: '[C]Raw race' });
  r.store.flushOut();
  await r.answer(3, { ok: false, error: 'need-confirm', ret: { needConfirm: true, songId: id } });
  r.store.flushOut();
  assert.equal(r.sent.at(-1).msg.live, true);
  assert.equal(r.sent.at(-1).msg.path, `songs.${id}.chart`);
});

test('D55 (Ryan 2026-11-29): under either of the Mac’s Locks the Charts & notes level still writes charts and notes '
  + '(its views see no Lock; the Mac’s gate decides); everything else stays refused; control writes nothing',
  () => {
    const { mac, id } = withChart();
    mac.set('settings.performLock', true);
    const r = remote();
    r.store.applySnap(snapOf(mac));
    assert.equal(r.store.macLocked(), true, 'no ctl yet: the mirror’s performLock (the header’s badge)');
    assert.equal(r.store.get().settings.performLock, false, 'the views see no Lock: the chart editor stays on');
    assert.equal(r.store.set(`songs.${id}.notes`, 'x'), true);
    assert.equal(r.store.setChart(id, { v: 1, text: 'x' }).ok, true);
    assert.equal(r.sent.at(-1).msg.op, 'setChart');
    r.lockCtl(true); // the screen Lock (ctl screenLocked) alike
    assert.equal(r.store.set(`songs.${id}.notes`, 'y'), true);
    assert.equal(r.store.set('slots.0.gain', 0.3), false);
    assert.equal(r.refusals.at(-1)[0], 'not-trusted', 'everything else still refused');
    r.setTier('trusted');
    assert.equal(r.store.get().settings.performLock, false, 'trusted works under Lock (D49)');
    assert.equal(r.store.set(`songs.${id}.notes`, 'trusted'), true);
    r.setTier('control');
    assert.equal(r.store.get().settings.performLock, true, 'control: the Lock look');
    assert.equal(r.store.set(`songs.${id}.notes`, 'control'), false);
    assert.equal(r.refusals.at(-1)[0], 'not-trusted');
  });

test('D55: chartHistory / notesHistory from a remote go to the Mac as they are (no run on the mirror); the Charts & '
  + 'notes level may send them, under Lock too; D56: a chart step of the song on screen asks first, notes never; a '
  + 'refusal says why', async () => {
  const { mac, id } = withChart();
  mac.setChart(id, { v: 1, text: 'two' });
  mac.set('settings.performLock', true);
  const r = remote();
  r.store.applySnap(snapOf(mac));
  const before = JSON.stringify(r.store.getSong(id));
  const shown = r.store.getSong(id).chartHistory.list.at(-1).id; // review S2: the version shown, by id
  const st = r.store.chartHistory(id, 'undo', shown);
  assert.deepEqual([st.ok, st.changed, st.sent], [true, false, true]);
  assert.equal(JSON.stringify(r.store.getSong(id)), before, 'the mirror waits for the Mac’s patch');
  assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'chartHistory', args: [id, 'undo', shown] });
  await r.answer(r.sent.length - 1, { ok: true, ret: { ok: true } });
  assert.deepEqual(await st.wait, { ok: true });
  r.store.notesHistory(id, 'restore', 'v0');
  assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'notesHistory', args: [id, 'restore', 'v0'] });
  await r.answer(r.sent.length - 1, { ok: false, error: 'invalid' });
  assert.deepEqual(r.refusals.at(-1), ['invalid', 'notesHistory']);
  r.store.chartHistory(id, 'undo', shown);
  await r.answer(r.sent.length - 1, { ok: false, error: 'stale' });
  assert.deepEqual(r.refusals.at(-1), ['stale', 'chartHistory'], 'review S2: a stale step is refused, said why');
  // D56: on screen: asked first, then sent live; the Mac's need-confirm asks too; notes steps never ask
  r.setShowing(id);
  const live = r.store.chartHistory(id, 'redo', shown);
  assert.equal(live.sent, false, 'not before the answer');
  await tick();
  assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'chartHistory', args: [id, 'redo', shown], live: true });
  await r.answer(r.sent.length - 1, { ok: true });
  assert.deepEqual(await live.wait, { ok: true });
  r.store.notesHistory(id, 'undo', 'v1');
  assert.equal(r.sent.at(-1).msg.live, undefined);
  assert.equal(r.asked.length, 1, 'notes: no question');
  await r.answer(r.sent.length - 1, { ok: true });
  r.setShowing(null);
  r.setAnswer(false);
  const race = r.store.chartHistory(id, 'undo', shown);
  await r.answer(r.sent.length - 1, { ok: false, error: 'need-confirm', ret: { needConfirm: true, songId: id } });
  assert.deepEqual(await race.wait, { ok: false, cancelled: true, code: 'cancelled', error: '' });
  const n = r.sent.length;
  r.store.chartHistory(id, 'sideways', shown);
  assert.equal(r.sent.length, n + 1, 'the op word is the Mac’s to check (str)');
  assert.equal(r.store.chartHistory(id, 'undo'), null, 'review S2: a step names its version');
  assert.equal(r.sent.length, n + 1);
  r.setTier('control');
  assert.equal(r.store.chartHistory(id, 'undo', shown), null);
  assert.deepEqual(r.refusals.at(-1), ['not-trusted', 'chartHistory']);
});

test('D55 review S1: the phone records no phantom version: a refused chart leaves the mirror’s history the '
  + 'Mac’s (the same versions, the same ids)', async () => {
  const { mac, id } = withChart();
  mac.setChart(id, { v: 1, text: 'two' });
  const r = remote();
  r.store.applySnap(snapOf(mac));
  const macHist = JSON.stringify(mac.getSong(id).chartHistory);
  assert.equal(JSON.stringify(r.store.getSong(id).chartHistory), macHist);
  r.store.setChart(id, { v: 1, text: 'phone edit' });
  assert.equal(r.store.getSong(id).chart.text, 'phone edit', 'optimistic chart');
  assert.equal(JSON.stringify(r.store.getSong(id).chartHistory), macHist, 'no version recorded on the phone');
  await r.answer(r.sent.length - 1, { ok: false, error: 'invalid' });
  assert.equal(r.store.getSong(id).chart.text, 'two', 'refused: the Mac’s chart back');
  assert.equal(JSON.stringify(r.store.getSong(id)?.chartHistory), macHist, 'and its history (probe P7)');
  r.store.set(`songs.${id}.notes`, 'phone notes');
  assert.equal(r.store.getSong(id).notesHistory, undefined, 'notes neither');
});

test('a refused chart (REVIEW-7 N7-3): the store here refuses first, nothing sent; the Mac’s {ok:false} result or '
  + 'error ack (too-large) puts the Mac’s chart back (no resync: it would replay song changes) and says why',
async () => {
  const { mac, id } = withChart();
  const r = remote();
  r.store.applySnap(snapOf(mac));
  const local = r.store.setChart('no-such-song', { v: 1, text: '[G]x' });
  assert.equal(local.ok, false, 'the real store’s answer');
  assert.equal(r.sent.length, 0, 'not sent');
  r.store.setChart(id, { v: 1, text: '[G]One' });
  await r.answer(0, { ok: true, ret: { ok: false, error: 'The library is full.' } });
  assert.deepEqual(r.refusals.at(-1), ['failed', 'setChart', 'The library is full.']);
  assert.equal(r.store.getSong(id).chart.text, CHART.text, 'the Mac’s chart again');
  r.store.setChart(id, { v: 1, text: '[G]Two' });
  await r.answer(1, { ok: false, error: 'too-large' });
  assert.deepEqual(r.refusals.at(-1), ['too-large', 'setChart']);
  assert.equal(r.store.getSong(id).chart.text, CHART.text);
  assert.equal(r.sent.length, 2, 'no snapshot asked for');
  // an answer lost on the way (timeout) can't say what the Mac did: the whole library again
  r.store.setChart(id, { v: 1, text: '[G]Three' });
  await r.answer(2, { ok: false, error: 'timeout' });
  assert.deepEqual(r.sent.at(-1).msg, { t: 'get', what: 'snapshot' });
  assert.deepEqual(r.refusals.at(-1), ['not-saved', 'setChart']);
});

test('d4f66dc: setChart’s result carries wait (the chart dialog stays open until the Mac answers): ret {ok:true} '
  + 'is saved, an error ack (invalid / too-large / failed) says why', async () => {
  const { mac, id } = withChart();
  const r = remote({ tier: 'trusted' });
  r.store.applySnap(snapOf(mac));
  const cases = [
    [{ ok: true, ret: { ok: true } }, { ok: true }],
    [{ ok: false, error: 'invalid' }, { ok: false, code: 'invalid', error: CHART_REFUSED.invalid }],
    [{ ok: false, error: 'too-large' }, { ok: false, code: 'too-large', error: CHART_REFUSED['too-large'] }],
    [{ ok: false, error: 'failed' }, { ok: false, code: 'failed', error: CHART_REFUSED.failed }],
  ];
  for (const [ack, want] of cases) {
    const was = r.store.getSong(id).chart.text;
    const res = r.store.setChart(id, { v: 1, text: `[G]${ack.error || 'ok'}` });
    assert.equal(res.ok, true, 'optimistic here');
    assert.equal(typeof res.wait.then, 'function');
    const k = r.sent.findLastIndex((x) => x.msg.op === 'setChart');
    await r.answer(k, ack);
    assert.deepEqual(await res.wait, want, JSON.stringify(ack));
    if (!ack.ok) {
      assert.deepEqual(r.refusals.at(-1), [ack.error, 'setChart']);
      assert.equal(r.store.getSong(id).chart.text, was, 'the chart from before it, back');
    }
  }
  assert.equal(CHART_REFUSED['held-by-other'], undefined, 'D56: nothing waits, so nothing waits for another');
});
