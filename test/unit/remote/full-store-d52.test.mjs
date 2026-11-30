// D52 page (Charts & notes level, held charts): app/remote/full/remote-store.js for a 'charts' device. It may write
// songs.<id>.chart and songs.<id>.notes and run setChart, nothing else, and nothing under either of the Mac's Locks
// (PANIC only). A chart write the Mac holds (ack ret.pending) puts the Mac's chart back in the mirror and tells the
// shell; two writes in a row keep the chart from before the first.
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
  const heldFor = [];
  let tier = o.tier || 'charts';
  let ctlLocked = null; // null: no ctl yet (the mirror's performLock decides)
  const store = createRemoteStore({
    request: (msg) => new Promise((resolve) => sent.push({ msg, resolve })),
    tier: () => tier,
    onRefuse: (e, w, detail) => refusals.push(detail === undefined ? [e, w] : [e, w, detail]),
    onChartHeld: (id) => heldFor.push(id),
    macLocked: () => ctlLocked,
    localStorage: fakeStorage(), timers: clock.timers, now: clock.now,
  });
  store.setTier(tier);
  return {
    store, clock, sent, refusals, heldFor,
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

test('a chart write the Mac holds: the mirror shows the Mac’s chart again and the shell is told; an applied one '
  + 'stays; two Dones in a row go back to the chart from before the first', async () => {
  const { mac, id } = withChart();
  const r = remote();
  r.store.applySnap(snapOf(mac));
  r.store.setChart(id, { v: 1, text: '[G]One' });
  await r.answer(0, { ok: true, ret: { pending: true } });
  assert.equal(r.store.getSong(id).chart.text, CHART.text, 'held: the Mac keeps its chart');
  assert.deepEqual(r.heldFor, [id]);
  r.store.setChart(id, { v: 1, text: '[G]Two' });
  await r.answer(1, { ok: true });
  assert.equal(r.store.getSong(id).chart.text, '[G]Two', 'not held (another song is playing): it stays');
  assert.deepEqual(r.heldFor, [id]);
  // two in a row (helpers go one at a time: the second leaves after the first's ack)
  r.store.setChart(id, { v: 1, text: '[G]Three' });
  r.store.setChart(id, { v: 1, text: '[G]Four' });
  assert.equal(r.store.getSong(id).chart.text, '[G]Four');
  await r.answer(2, { ok: true, ret: { pending: true } });
  assert.equal(r.store.getSong(id).chart.text, '[G]Four', 'one still out: nothing taken back yet');
  await r.answer(3, { ok: true, ret: { pending: true } });
  assert.equal(r.store.getSong(id).chart.text, '[G]Two', 'the chart from before the first of the two');
  assert.deepEqual(r.heldFor, [id, id]);
  // a set of the chart path (the views' raw write) is held the same way; a song without a chart loses it again
  const other = Object.keys(r.store.get().songs).find((k) => k !== id && !r.store.getSong(k).chart);
  assert.ok(other);
  assert.equal(r.store.set(`songs.${other}.chart`, { v: 1, text: '[C]New' }), true);
  r.store.flushOut();
  const k = r.sent.length - 1;
  assert.equal(r.sent[k].msg.path, `songs.${other}.chart`);
  await r.answer(k, { ok: true, ret: { pending: true } });
  assert.equal(r.store.getSong(other).chart, undefined, 'absent again, as on the Mac');
  assert.deepEqual(r.heldFor, [id, id, other]);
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
  + 'notes level may send them, under Lock too; a held one tells the shell; a refusal says why', async () => {
  const { mac, id } = withChart();
  mac.setChart(id, { v: 1, text: 'two' });
  mac.set('settings.performLock', true);
  const r = remote();
  r.store.applySnap(snapOf(mac));
  const before = JSON.stringify(r.store.getSong(id));
  const shown = r.store.getSong(id).chartHistory.list.at(-1).id; // review S2: the version shown, by id
  assert.deepEqual(r.store.chartHistory(id, 'undo', shown), { ok: true, changed: false, sent: true });
  assert.equal(JSON.stringify(r.store.getSong(id)), before, 'the mirror waits for the Mac’s patch');
  assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'chartHistory', args: [id, 'undo', shown] });
  await r.answer(r.sent.length - 1, { ok: true, ret: { pending: true } });
  assert.deepEqual(r.heldFor, [id], 'held: the shell says it goes after this song');
  r.store.notesHistory(id, 'restore', 'v0');
  assert.deepEqual(r.sent.at(-1).msg, { t: 'op', op: 'notesHistory', args: [id, 'restore', 'v0'] });
  await r.answer(r.sent.length - 1, { ok: false, error: 'invalid' });
  assert.deepEqual(r.refusals.at(-1), ['invalid', 'notesHistory']);
  r.store.chartHistory(id, 'undo', shown);
  await r.answer(r.sent.length - 1, { ok: false, error: 'stale' });
  assert.deepEqual(r.refusals.at(-1), ['stale', 'chartHistory'], 'review S2: a stale step is refused, said why');
  const n = r.sent.length;
  r.store.chartHistory(id, 'sideways', shown);
  assert.equal(r.sent.length, n + 1, 'the op word is the Mac’s to check (str)');
  assert.equal(r.store.chartHistory(id, 'undo'), null, 'review S2: a step names its version');
  assert.equal(r.sent.length, n + 1);
  r.setTier('control');
  assert.equal(r.store.chartHistory(id, 'undo', shown), null);
  assert.deepEqual(r.refusals.at(-1), ['not-trusted', 'chartHistory']);
});

test('D55 review S1: the phone records no phantom version: a held or refused chart leaves the mirror’s history the '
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
  await r.answer(r.sent.length - 1, { ok: true, ret: { pending: true } });
  assert.equal(r.store.getSong(id).chart.text, 'two', 'held: the Mac’s chart back');
  assert.equal(JSON.stringify(r.store.getSong(id).chartHistory), macHist, 'and its history (probe P7)');
  r.store.set(`songs.${id}.notes`, 'phone notes');
  assert.equal(r.store.getSong(id).notesHistory, undefined, 'notes neither');
});

test('a refused chart (REVIEW-7 N7-3): the store here refuses first, nothing sent; the Mac’s {ok:false} result or '
  + 'error ack (held-by-other) puts the Mac’s chart back (no resync: it would replay song changes) and says why',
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
  await r.answer(1, { ok: false, error: 'held-by-other' });
  assert.deepEqual(r.refusals.at(-1), ['held-by-other', 'setChart']);
  assert.equal(r.store.getSong(id).chart.text, CHART.text);
  assert.equal(r.sent.length, 2, 'no snapshot asked for');
  assert.deepEqual(r.heldFor, [], 'not held for this device');
  // an answer lost on the way (timeout) can't say what the Mac did: the whole library again
  r.store.setChart(id, { v: 1, text: '[G]Three' });
  await r.answer(2, { ok: false, error: 'timeout' });
  assert.deepEqual(r.sent.at(-1).msg, { t: 'get', what: 'snapshot' });
  assert.deepEqual(r.refusals.at(-1), ['not-saved', 'setChart']);
});

test('d4f66dc: setChart’s result carries wait (the chart dialog stays open until the Mac answers): ret {ok:true} '
  + 'is saved, {pending:true} held, an error ack (invalid / too-large / failed / held-by-other) says why', async () => {
  const { mac, id } = withChart();
  const r = remote({ tier: 'trusted' });
  r.store.applySnap(snapOf(mac));
  const cases = [
    [{ ok: true, ret: { ok: true } }, { ok: true, held: false }],
    [{ ok: true, ret: { pending: true } }, { ok: true, held: true }],
    [{ ok: false, error: 'invalid' }, { ok: false, code: 'invalid', error: CHART_REFUSED.invalid }],
    [{ ok: false, error: 'too-large' }, { ok: false, code: 'too-large', error: CHART_REFUSED['too-large'] }],
    [{ ok: false, error: 'failed' }, { ok: false, code: 'failed', error: CHART_REFUSED.failed }],
    [{ ok: false, error: 'held-by-other' },
      { ok: false, code: 'held-by-other', error: CHART_REFUSED['held-by-other'] }],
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
  assert.match(CHART_REFUSED['held-by-other'], /someone with more access already has a change waiting/);
});
