// PREVIEW (issue #1 WALKTHROUGH item 2; CONTRACT_CHANGES "PREVIEW"): controller.previewInstrument / endPreview, the
// instrument chooser's live-only preview. The store is never written; the engine gets the song with that place's
// instrument swapped as the store's own write swaps it; Cancel re-prepares the store's song bit-for-bit; Use is
// today's write; a song switch, the lock and a slot move end or follow it; loading and failure are reported.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from './helpers.mjs';

async function setup(opts = {}) {
  const store = opts.store || makeStore();
  const engine = opts.engine || fakeEngine(opts.engineOpts);
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store, engine, midi, recorder: null, doc: fakeDoc(), nav: null, win: new EventTarget(),
    rig: null, timers: fakeTimers(), now: () => 0 });
  const warns = [];
  ctl.addEventListener('warn', (e) => warns.push(e.detail.message));
  const started = ctl.start();
  if (opts.engineOpts?.manual) {
    await tick();
    engine.pending.shift().resolve();
  }
  await started;
  await tick();
  return { store, engine, ctl, warns };
}
const clone = (v) => JSON.parse(JSON.stringify(v));
const settle = async (n = 4) => {
  for (let k = 0; k < n; k++) await tick();
};
const lastPrepared = (engine) => engine.of('prepare').at(-1)[2];
/** Give slot 0 its own sound settings (params, release, EQ, touch…) so a restore has something to get wrong. */
function dress(store) {
  store.set('song.patch.slots.0.instrument', { type: 'sampler', id: 'salamander-piano' });
  store.set('song.patch.slots.0.params.tone', 0.23);
  store.set('song.patch.slots.0.release', 1.7);
  store.set('song.patch.slots.0.pedalHold', 0.4);
  store.set('song.patch.slots.0.eq.low', 3);
  store.set('song.patch.slots.0.gain', 0.61);
  store.set('song.patch.slots.0.sends.reverb', 0.37);
  store.set('song.patch.slots.0.lowNote', 41);
  store.set('song.patch.slots.0.velocityCurve', 'soft');
}

test('preview: the engine plays the new sound at once (slot swapped as the store would), the store is untouched',
  async () => {
    const { store, engine, ctl } = await setup();
    dress(store);
    await settle();
    const before = store.get();
    const slot0 = clone(store.currentSong().patch.slots[0]);
    let writes = 0;
    const off = store.subscribe(() => {
      writes += 1;
    });
    engine.clear();
    const r = await ctl.previewInstrument(0, 'synth:warm-pad');
    await settle();
    assert.deepEqual(r, { ok: true, silent: false });
    assert.deepEqual(engine.names().slice(0, 2), ['prepare', 'commit']);
    const sent = lastPrepared(engine).slots[0];
    // exactly what store.set('slots.0.instrument', warm-pad) would hold: own params fresh, the rest kept
    assert.deepEqual(sent.instrument, { type: 'synth', id: 'warm-pad' });
    assert.deepEqual(sent.params, {});
    assert.deepEqual({ ...sent, instrument: null, params: null }, { ...slot0, instrument: null, params: null });
    assert.equal(store.get(), before, 'the store state is the same object: nothing written (no backup, no remote)');
    assert.equal(writes, 0);
    assert.deepEqual(ctl.previewing(), { songId: store.currentSong().id, slot: 0, value: 'synth:warm-pad',
      ready: true });
    off();
  });

test('preview: Cancel re-prepares the store’s own slot, deep-equal to before; several previews in a row too',
  async () => {
    const { store, engine, ctl } = await setup();
    dress(store);
    await settle();
    const slot0 = clone(store.currentSong().patch.slots[0]);
    const patch = clone(store.currentSong().patch);
    for (const v of ['synth:warm-pad', 'synth:sub-bass', 'sampler:ep-rhodes']) {
      const r = await ctl.previewInstrument(0, v);
      assert.equal(r.ok, true, v);
      assert.equal(`${lastPrepared(engine).slots[0].instrument.type}:${lastPrepared(engine).slots[0].instrument.id}`,
        v);
    }
    engine.clear();
    assert.equal(ctl.endPreview(), true);
    await settle();
    assert.deepEqual(engine.names().slice(0, 2), ['prepare', 'commit'], 'Cancel goes back through a re-prepare');
    assert.deepEqual(clone(lastPrepared(engine).slots[0]), slot0, 'the slot as it was, bit for bit');
    assert.deepEqual(clone(lastPrepared(engine)), patch, 'the whole patch as it was');
    assert.deepEqual(clone(store.currentSong().patch.slots[0]), slot0);
    assert.equal(ctl.previewing(), null);
    assert.equal(ctl.endPreview(), false, 'a second Cancel does nothing');
  });

test('preview: Use (store write, then endPreview keep) ends exactly as a pick made the old way', async () => {
  // the old way, on its own controller
  const old = await setup();
  dress(old.store);
  await settle();
  old.store.set('song.patch.slots.0.instrument', { type: 'synth', id: 'warm-pad' });
  await settle();
  const want = clone(lastPrepared(old.engine));
  const wantSlot = clone(old.store.currentSong().patch.slots[0]);
  // with a preview first
  const { store, engine, ctl } = await setup();
  dress(store);
  await settle();
  await ctl.previewInstrument(0, 'synth:sub-bass');
  await ctl.previewInstrument(0, 'synth:warm-pad');
  engine.clear();
  assert.equal(store.set('song.patch.slots.0.instrument', { type: 'synth', id: 'warm-pad' }), true);
  assert.equal(ctl.endPreview({ keep: true }), true);
  assert.deepEqual(engine.names(), [], 'keep: endPreview itself sends nothing (the store holds what plays)');
  await settle();
  assert.deepEqual(clone(store.currentSong().patch.slots[0]), wantSlot, 'the store slot as the old way writes it');
  assert.deepEqual(clone(lastPrepared(engine)), want, 'the engine gets the same patch as the old way');
  assert.equal(ctl.previewing(), null);
});

test('preview: Use whose write is refused goes back to the store’s sound', async () => {
  const { store, engine, ctl } = await setup();
  dress(store);
  await settle();
  const slot0 = clone(store.currentSong().patch.slots[0]);
  await ctl.previewInstrument(0, 'synth:warm-pad');
  engine.clear();
  assert.equal(ctl.endPreview({ keep: true }), true); // the write never happened
  await settle();
  assert.deepEqual(clone(lastPrepared(engine).slots[0]), slot0);
});

test('preview: a sampled sound loading — the promise waits for the commit; status.loading; then ready', async () => {
  const { store, engine, ctl } = await setup({ engineOpts: { manual: true } });
  await settle();
  engine.clear();
  let r = null;
  ctl.previewInstrument(1, 'sampler:ep-rhodes').then((x) => {
    r = x;
  });
  await settle();
  assert.equal(r, null, 'not before the samples are in');
  assert.equal(ctl.status.loading, true);
  assert.equal(ctl.previewing().ready, false);
  assert.deepEqual(engine.names(), ['prepare'], 'nothing committed: the old sound keeps playing');
  engine.pending.shift().resolve();
  await settle();
  assert.deepEqual(r, { ok: true, silent: false });
  assert.equal(ctl.previewing().ready, true);
  assert.equal(ctl.status.loading, false);
  assert.equal(store.currentSong().patch.slots[1].instrument.id !== 'ep-rhodes', true);
});

test('preview: quick clicks — only the last one commits; the earlier ones settle "superseded"', async () => {
  const { engine, ctl } = await setup({ engineOpts: { manual: true } });
  await settle();
  engine.clear();
  const a = ctl.previewInstrument(0, 'synth:warm-pad');
  const b = ctl.previewInstrument(0, 'synth:sub-bass');
  assert.deepEqual(await a, { ok: false, reason: 'superseded' });
  for (const p of engine.pending.splice(0)) p.resolve();
  assert.deepEqual(await b, { ok: true, silent: false });
  await settle();
  assert.equal(engine.of('commit').length, 1);
  assert.equal(engine.of('commit')[0][1], engine.of('prepare')[1][1], 'the second plan is the one committed');
});

test('preview: Cancel while still loading drops the plan and re-prepares the store’s song', async () => {
  const { store, engine, ctl } = await setup({ engineOpts: { manual: true } });
  await settle();
  const slot0 = clone(store.currentSong().patch.slots[0]);
  engine.clear();
  const a = ctl.previewInstrument(0, 'synth:warm-pad');
  ctl.endPreview();
  assert.deepEqual(await a, { ok: false, reason: 'ended' });
  for (const p of engine.pending.splice(0)) p.resolve();
  await settle();
  assert.equal(engine.of('commit').length, 1);
  assert.equal(engine.of('commit')[0][1], engine.of('prepare')[1][1]);
  assert.deepEqual(clone(engine.of('prepare')[1][2].slots[0]), slot0);
  assert.equal(ctl.status.loading, false);
});

test('preview: a load that fails says so and the place’s own sound comes back (even after an earlier preview)',
  async () => {
    const { store, engine, ctl } = await setup({ engineOpts: { manual: true } });
    await settle();
    const slot0 = clone(store.currentSong().patch.slots[0]);
    const a = ctl.previewInstrument(0, 'synth:warm-pad');
    engine.pending.shift().resolve();
    assert.equal((await a).ok, true);
    engine.clear();
    const b = ctl.previewInstrument(0, 'sampler:ep-rhodes');
    engine.pending.shift().reject(new Error('decode failed'));
    assert.deepEqual(await b, { ok: false, reason: 'failed' });
    await settle();
    assert.equal(ctl.previewing(), null);
    assert.equal(engine.pending.length, 1, 'the earlier preview (warm pad, still playing) is taken back');
    engine.pending.shift().resolve();
    await settle();
    assert.deepEqual(clone(lastPrepared(engine).slots[0]), slot0);
    assert.equal(ctl.endPreview(), false);
  });

test('preview: a song switch ends it (never carried over); the store and the old song stay as they were', async () => {
  const { store, engine, ctl } = await setup();
  await settle();
  const ids = store.navIds();
  const first = clone(store.currentSong());
  const p = ctl.previewInstrument(0, 'synth:warm-pad');
  await settle();
  assert.equal((await p).ok, true);
  engine.clear();
  await ctl.selectSong(ids[1]);
  await settle();
  assert.equal(ctl.previewing(), null);
  assert.deepEqual(clone(lastPrepared(engine)), clone(store.getSong(ids[1]).patch));
  assert.equal(ctl.endPreview(), false, 'the chooser’s late Cancel does nothing');
  engine.clear();
  await ctl.selectSong(ids[0]);
  await settle();
  assert.deepEqual(clone(lastPrepared(engine)), first.patch, 'back on the first song: its own sound, no preview');
  assert.deepEqual(clone(store.getSong(ids[0])), first);
});

test('preview: Perform lock refuses it, and turning the lock on ends one', async () => {
  const { store, engine, ctl } = await setup();
  await settle();
  const slot0 = clone(store.currentSong().patch.slots[0]);
  await ctl.previewInstrument(0, 'synth:warm-pad');
  engine.clear();
  store.set('settings.performLock', true);
  await settle();
  assert.equal(ctl.previewing(), null);
  assert.deepEqual(clone(lastPrepared(engine).slots[0]), slot0);
  assert.deepEqual(await ctl.previewInstrument(0, 'synth:sub-bass'), { ok: false, reason: 'perform-locked' });
  store.set('settings.performLock', false);
});

test('preview: edits meanwhile — the previewed place’s own params never reach the new sound; its level does',
  async () => {
    const { store, engine, ctl } = await setup();
    dress(store);
    await settle();
    await ctl.previewInstrument(0, 'synth:warm-pad');
    await settle();
    engine.clear();
    store.set('song.patch.slots.0.params.tone', 0.9); // the piano's param (MIDI Learn, the remote)
    store.set('song.patch.slots.0.gain', 0.5);
    store.set('song.patch.slots.1.gain', 0.45);
    await settle();
    const sp = engine.of('setParam').map((c) => [c[1], c[2]]);
    assert.deepEqual(sp, [['slots.0.gain', 0.5], ['slots.1.gain', 0.45]]);
    assert.equal(ctl.previewing().value, 'synth:warm-pad');
  });

test('preview: an empty place plays the usual settings for the sound; Cancel leaves it empty', async () => {
  const { store, engine, ctl } = await setup();
  const id = store.currentSong().id;
  store.set(`songs.${id}.patch.slots.3`, null);
  await settle();
  const r = await ctl.previewInstrument(3, 'synth:glass-pad');
  assert.equal(r.ok, true);
  const sent = lastPrepared(engine).slots[3];
  assert.equal(sent.instrument.id, 'glass-pad');
  store.set(`songs.${id}.patch.slots.3`, { instrument: { type: 'synth', id: 'glass-pad' } });
  const filled = clone(store.currentSong().patch.slots[3]);
  store.set(`songs.${id}.patch.slots.3`, null);
  await settle();
  assert.deepEqual(clone(sent), filled, 'the same slot the store makes for a new sound there');
  engine.clear();
  // (the two writes above re-prepared with the preview on top; Cancel now)
  ctl.endPreview();
  await settle();
  assert.equal(lastPrepared(engine).slots[3], null);
  assert.equal(store.currentSong().patch.slots[3], null);
});

test('preview: a muted place says so (silent), and a place this engine does not play is refused', async () => {
  const { store, ctl } = await setup();
  assert.equal(store.set('song.patch.slots.1.muted', true), true);
  await settle();
  assert.deepEqual(await ctl.previewInstrument(1, 'synth:sub-bass'), { ok: true, silent: true });
  ctl.endPreview();
  const id = store.currentSong().id;
  store.addSlot(id);
  await settle();
  assert.deepEqual(await ctl.previewInstrument(4, 'synth:warm-pad'), { ok: false, reason: 'not-played' });
  assert.deepEqual(await ctl.previewInstrument(0, 'nonsense'), { ok: false, reason: 'bad-slot' });
});

test('preview: a slot move takes the previewed place with it; removing it ends the preview', async () => {
  const { store, engine, ctl } = await setup();
  await settle();
  const id = store.currentSong().id;
  await ctl.previewInstrument(1, 'synth:warm-pad');
  assert.equal(typeof store.moveSlot, 'function');
  store.moveSlot(id, 1, 0);
  await settle();
  assert.equal(ctl.previewing().slot, 0);
  assert.equal(lastPrepared(engine).slots[0].instrument.id, 'warm-pad');
  engine.clear();
  store.removeSlot(id, 0);
  await settle();
  assert.equal(ctl.previewing(), null);
  assert.ok(lastPrepared(engine).slots.every((s) => !s || s.instrument.id !== 'warm-pad'));
});

// ---- preview skeptic round 1 (native/docs/reviews/preview-skeptic.md)
/** The patch slot `i` of the plan the engine last committed. */
const committedSlot = (engine, i = 0) => {
  const c = engine.of('commit').at(-1)[1];
  return engine.of('prepare').find((p) => p[1] === c)[2].slots[i];
};
/** Resolve every pending prepare, letting each settle (a resolve can queue another prepare). */
async function drain(engine) {
  for (let n = 0; engine.pending.length && n < 8; n++) {
    engine.pending.shift().resolve();
    await settle(6);
  }
}

test('P1 (probe A): a song switch whose load fails after a committed preview puts the stored sound back',
  async () => {
    const { store, engine, ctl } = await setup({ engineOpts: { manual: true } });
    await settle();
    const slot0 = clone(store.currentSong().patch.slots[0]);
    const ids = store.navIds();
    const p = ctl.previewInstrument(0, 'synth:warm-pad');
    engine.pending.shift().resolve();
    assert.equal((await p).ok, true);
    const sw = ctl.selectSong(ids[1]);
    await settle(6);
    engine.pending.shift().reject(new Error('decode failed'));
    assert.equal(await sw, false);
    await settle(6);
    await drain(engine);
    assert.equal(store.get().settings.currentSongId, ids[0], 'back on the first song');
    assert.equal(ctl.previewing(), null);
    assert.deepEqual(clone(committedSlot(engine)), slot0, 'the engine plays the stored sound again');
  });

test('P1: a song switch the engine refuses twice after a committed preview puts the stored sound back', async () => {
  const { store, engine, ctl } = await setup({ engineOpts: { manual: true } });
  await settle();
  const slot0 = clone(store.currentSong().patch.slots[0]);
  const ids = store.navIds();
  const p = ctl.previewInstrument(0, 'synth:warm-pad');
  engine.pending.shift().resolve();
  assert.equal((await p).ok, true);
  const commit = engine.commit;
  let refuse = 2;
  engine.commit = (...a) => {
    commit(...a);
    if (refuse > 0) {
      refuse -= 1;
      return false;
    }
    return undefined;
  };
  const sw = ctl.selectSong(ids[1]);
  await settle(6);
  engine.pending.shift().resolve(); // refused
  await settle(6);
  engine.pending.shift().resolve(); // the retry, refused too
  assert.equal(await sw, false);
  await settle(6);
  await drain(engine);
  assert.equal(store.get().settings.currentSongId, ids[0]);
  const last = engine.of('commit').at(-1)[1];
  assert.deepEqual(clone(engine.of('prepare').find((q) => q[1] === last)[2].slots[0]), slot0);
});

test('P1 (probe D): a Cancel whose re-prepare fails is tried once more', async () => {
  const { store, engine, ctl } = await setup({ engineOpts: { manual: true } });
  await settle();
  const slot0 = clone(store.currentSong().patch.slots[0]);
  const p = ctl.previewInstrument(0, 'synth:warm-pad');
  engine.pending.shift().resolve();
  assert.equal((await p).ok, true);
  ctl.endPreview();
  await settle();
  engine.pending.shift().reject(new Error('io'));
  await settle(6);
  assert.equal(engine.pending.length, 1, 'a second try');
  await drain(engine);
  assert.deepEqual(clone(committedSlot(engine)), slot0);
});

test('P1: a Cancel that fails twice is owed: the next edit re-prepares the stored song', async () => {
  const { store, engine, ctl } = await setup({ engineOpts: { manual: true } });
  await settle();
  const p = ctl.previewInstrument(0, 'synth:warm-pad');
  engine.pending.shift().resolve();
  assert.equal((await p).ok, true);
  ctl.endPreview();
  await settle();
  engine.pending.shift().reject(new Error('io'));
  await settle(6);
  engine.pending.shift().reject(new Error('io'));
  await settle(6);
  assert.equal(engine.pending.length, 0, 'no loop');
  assert.equal(committedSlot(engine).instrument.id, 'warm-pad', '(still the preview: nothing could load)');
  store.set('song.patch.slots.1.gain', 0.3); // any later edit
  await settle(6);
  assert.equal(engine.pending.length, 1, 'the edit brings the owed re-prepare');
  await drain(engine);
  assert.deepEqual(clone(committedSlot(engine)), clone(store.currentSong().patch.slots[0]));
});

/** P2: give the fake engine the cache / registry facade both engines expose (controller songReady reads it). */
function sampleFacade(engine, id, urls) {
  const loaded = new Set();
  const failed = new Set();
  engine.cache = { entries: new Map(), failed, has: (u) => loaded.has(u) };
  engine.registry = { samplers: new Map([[id, { id, layers: [{ samples: urls.map((url) => ({ url })) }] }]]) };
  return { loaded, failed };
}

test('P2: a previewed sampler whose samples failed says so ({missing: all | some}); a whole one says nothing',
  async () => {
    const { engine, ctl } = await setup();
    await settle();
    const f = sampleFacade(engine, 'kalimba', ['k/a.mp3', 'k/b.mp3']);
    f.failed.add('k/a.mp3');
    f.failed.add('k/b.mp3');
    assert.deepEqual(await ctl.previewInstrument(0, 'sampler:kalimba'), { ok: true, silent: false, missing: 'all' });
    f.failed.delete('k/b.mp3');
    f.loaded.add('k/b.mp3');
    assert.deepEqual(await ctl.previewInstrument(1, 'sampler:kalimba'), { ok: true, silent: false, missing: 'some' });
    f.failed.clear();
    f.loaded.add('k/a.mp3');
    assert.deepEqual(await ctl.previewInstrument(0, 'sampler:kalimba'), { ok: true, silent: false });
    // a state not known yet (neither decoded nor failed, e.g. native's answer still on its way) claims nothing
    f.loaded.clear();
    assert.deepEqual(await ctl.previewInstrument(1, 'sampler:kalimba'), { ok: true, silent: false });
    ctl.endPreview();
  });

// ---- preview skeptic round 2 (native/docs/reviews/preview-skeptic.md "Round 2")
/**
 * The fake engine's commit refuses the next `n` tokens (it still records the call). `accepted` lists the tokens it
 * took, so slotOf() reads what the engine really plays (a refused commit plays nothing new).
 */
function refuseCommits(engine, n) {
  const commit = engine.commit;
  const accepted = [];
  const ctl = { left: n, accepted };
  engine.commit = (...a) => {
    commit(...a);
    if (ctl.left > 0) {
      ctl.left -= 1;
      return false;
    }
    accepted.push(a[0]);
    return undefined;
  };
  ctl.slotOf = (i = 0) => {
    const t = accepted.at(-1);
    return t === undefined ? undefined : engine.of('prepare').find((p) => p[1] === t)[2].slots[i];
  };
  return ctl;
}

test('P11: a reload of the current song the engine refuses twice after a committed preview puts the stored '
  + 'sound back', async () => {
  const { store, engine, ctl } = await setup({ engineOpts: { manual: true } });
  await settle();
  const slot0 = clone(store.currentSong().patch.slots[0]);
  const id = store.currentSong().id;
  const p = ctl.previewInstrument(0, 'synth:warm-pad');
  engine.pending.shift().resolve();
  assert.equal((await p).ok, true);
  const r = refuseCommits(engine, 2);
  const sw = ctl.selectSong(id); // the same song again (a reload)
  await settle(6);
  engine.pending.shift().resolve(); // refused
  await settle(6);
  engine.pending.shift().resolve(); // the retry, refused too
  assert.equal(await sw, false);
  await settle(6);
  assert.equal(ctl.previewing(), null);
  assert.equal(engine.pending.length, 1, 'the stored song is re-prepared');
  await drain(engine);
  assert.deepEqual(clone(r.slotOf()), slot0, 'the engine plays the stored sound again');
});

test('P10: a Cancel whose re-prepare the engine refuses (and its own retry too) is tried once more', async () => {
  const { store, engine, ctl } = await setup({ engineOpts: { manual: true } });
  await settle();
  const slot0 = clone(store.currentSong().patch.slots[0]);
  const p = ctl.previewInstrument(0, 'synth:warm-pad');
  engine.pending.shift().resolve();
  assert.equal((await p).ok, true);
  const r = refuseCommits(engine, 2);
  ctl.endPreview();
  await settle();
  engine.pending.shift().resolve(); // refused
  await settle(6);
  engine.pending.shift().resolve(); // reprepare's own retry (engine-core #18), refused too
  await settle(6);
  assert.equal(engine.pending.length, 1, 'the take-back is tried once more');
  await drain(engine);
  assert.deepEqual(clone(r.slotOf()), slot0);
  assert.equal(r.accepted.length, 1);
});

test('P10: a take-back that came back on its retry resets the retry, so the next failed Cancel retries too',
  async () => {
    const { store, engine, ctl } = await setup({ engineOpts: { manual: true } });
    await settle();
    const slot0 = clone(store.currentSong().patch.slots[0]);
    for (const round of [1, 2]) {
      const p = ctl.previewInstrument(0, 'synth:warm-pad');
      engine.pending.shift().resolve();
      assert.equal((await p).ok, true);
      ctl.endPreview();
      await settle();
      engine.pending.shift().reject(new Error('io'));
      await settle(6);
      assert.equal(engine.pending.length, 1, `round ${round}: a second try`);
      engine.pending.shift().resolve();
      await settle(6);
      assert.deepEqual(clone(committedSlot(engine)), slot0, `round ${round}: back to the stored sound`);
    }
  });

test('P10: the take-back sets overlayLive before catchUp, so an edit caught up there is not taken for an owed '
  + 're-prepare', async () => {
  const { store, engine, ctl } = await setup({ engineOpts: { manual: true } });
  await settle();
  // a Cancel that failed twice: owed
  let p = ctl.previewInstrument(0, 'synth:warm-pad');
  engine.pending.shift().resolve();
  assert.equal((await p).ok, true);
  ctl.endPreview();
  await settle();
  engine.pending.shift().reject(new Error('io'));
  await settle(6);
  engine.pending.shift().reject(new Error('io'));
  await settle(6);
  assert.equal(engine.pending.length, 0);
  // another preview, cancelled while it loads: that Cancel's re-prepare takes the overlay back
  p = ctl.previewInstrument(0, 'synth:warm-pad');
  await settle();
  ctl.endPreview();
  await settle();
  assert.equal((await p).ok, false);
  assert.equal(engine.pending.length, 2);
  engine.pending.shift().resolve(); // the preview's plan, superseded
  await settle(6);
  // an edit lands as the take-back commits (its store notification comes after the commit's catchUp)
  const commit = engine.commit;
  engine.commit = (...a) => {
    engine.commit = commit;
    store.set('song.patch.slots.1.gain', 0.3);
    return commit(...a);
  };
  engine.clear();
  const back = engine.pending.shift();
  back.resolve();
  await settle(6);
  assert.equal(back.patch.slots[0].instrument.id, 'salamander-piano', 'the take-back plays the stored sound');
  assert.deepEqual(engine.names().filter((n) => n === 'prepare' || n === 'commit'), ['commit'],
    'the edit goes as a parameter, not as another re-prepare');
  assert.ok(engine.of('setParam').some((c) => c[1] === 'slots.1.gain' && c[2] === 0.3));
  assert.equal(engine.pending.length, 0);
});
