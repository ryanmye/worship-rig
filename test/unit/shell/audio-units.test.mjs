// AUHOST (2.7, D90): what a song keeps about an Audio Unit, its sentence, the controller's half with a fake shell and
// core, and that its settings never go to a remote.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  auRef, auEntries, auSentence, withoutAuState, keepAuState, AU_STATE_MAX,
} from '../../../app/js/shared/audio-units.js';
import { createAudioUnits } from '../../../app/js/audio-units.js';
import { normalizeSlot, isInstrumentRef } from '../../../app/js/store.js';
import { defaultSlot } from '../../../app/js/shared/params.js';
import { auSilentNote } from '../../../app/js/views/v6/audio-unit.js';

const ID = '646c7320-6170706c';
const ref = (x = {}) => ({ type: 'au', id: ID, name: 'DLS', maker: 'Apple', ...x });

test('a reference is cleaned: id, a name, no settings that are too long or not ours', () => {
  assert.equal(auRef({ type: 'au', id: 'dls appl' }), null);
  assert.equal(auRef({ type: 'sampler', id: ID }), null);
  assert.deepEqual(auRef({ type: 'au', id: ID, name: ' A\nB ', junk: 1 }), { type: 'au', id: ID, name: 'A B' });
  assert.equal(auRef(ref({ state: 'z1:QUJD' })).state, 'z1:QUJD');
  assert.equal(auRef(ref({ state: `z1:${'A'.repeat(AU_STATE_MAX)}` })).state, undefined);
  assert.equal(auRef(ref({ state: '<script>' })).state, undefined);
  assert.equal(isInstrumentRef({ type: 'au', id: 'x' }), false);
});

test('a slot keeps name and settings through the store, and bends by default', () => {
  const s = normalizeSlot(defaultSlot(5, ref({ state: 'z1:QUJD' })), 5);
  assert.deepEqual(s.instrument, ref({ state: 'z1:QUJD' }));
  assert.equal(s.bendEnabled, true);
});

test('entries: by maker, then name, doubles and bad ids left out', () => {
  const l = auEntries([{ id: ID, name: 'b', maker: 'Zeta' }, { id: ID, name: 'b', maker: 'Zeta' }, { id: 'no', name: 'c' },
    { id: '00000001-00000002', name: 'a' }]);
  assert.deepEqual(l.map((x) => [x.maker, x.name]), [['Other makers', 'a'], ['Zeta', 'b']]);
});

test('every state has one plain sentence and the right button', () => {
  const at = (x) => auSentence(ref(), { here: true, on: true, ...x });
  assert.match(auSentence(ref(), { here: false, on: false }).text, /plays in Worship Rig on the Mac/);
  assert.equal(auSentence(ref(), { here: true, on: false }).settings, true);
  assert.equal(at({ state: 'ready' }).window, true);
  assert.match(at({ state: 'ready', tooBigKB: 90 }).text, /90 KB; the most is 64 KB/);
  assert.equal(at({ state: 'loading' }).tone, 'wait');
  for (const reason of ['missing', 'failed', 'crashed', 'hung']) {
    const s = at({ state: 'failed', reason });
    assert.equal(s.retry, true, reason);
    assert.match(s.text, /^DLS .*silent/, reason);
  }
});

test('a remote gets no settings, and what it writes keeps the Mac’s', () => {
  const song = { id: 's', patch: { slots: [{ instrument: ref({ state: 'z1:QQ==' }), gain: 1 }, null] } };
  assert.equal(JSON.stringify(withoutAuState(song)).includes('z1:'), false);
  assert.equal(song.patch.slots[0].instrument.state, 'z1:QQ==');
  const plain = { id: 's', patch: { slots: [{ instrument: { type: 'synth', id: 'x' } }] } };
  assert.equal(withoutAuState(plain), plain);
  const cur = song.patch.slots[0];
  assert.equal(keepAuState({ instrument: ref({ state: 'z1:EVIL' }) }, cur).instrument.state, 'z1:QQ==');
  assert.equal(keepAuState({ instrument: ref({ state: 'z1:EVIL' }) }, null).instrument.state, undefined);
  assert.equal(keepAuState({ instrument: ref() }, null, [cur]).instrument.state, 'z1:QQ=='); // moved to this place
});

/** A store with one song, a fake shell and engine. */
function setup({ on = true, externals = true } = {}) {
  const song = { id: 's1', patch: { slots: [{ instrument: ref() }, { instrument: { type: 'synth', id: 'x' } }] } };
  const calls = [];
  const events = [];
  let cb = null;
  const store = {
    get: () => ({ settings: { audioUnits: on } }),
    getSong: (id) => (id === 's1' ? song : null),
    set: (p, v) => { calls.push(['set', p, v]); return true; },
  };
  const rig = { audioUnits: {
    enable: (v) => calls.push(['enable', v]), list: async () => { calls.push(['list']); return [{ id: ID, name: 'DLS', maker: 'Apple' }]; },
    openWindow: async (s, t) => { calls.push(['open', s, t]); return { ok: true }; },
    keepWindows: (l) => calls.push(['keep', l]), on: (f) => { cb = f; },
  } };
  const au = createAudioUnits({ store, engine: { externals }, rig, emit: (t) => events.push(t),
    warn: (m) => calls.push(['warn', m]), songId: () => 's1', reload: (id) => calls.push(['reload', id]) });
  return { au, calls, events, song, shell: (e) => cb(e) };
}

test('nothing is scanned until the picker asks, and only once', async () => {
  const { au, calls } = setup();
  assert.equal(au.list(), null);
  assert.equal(calls.length, 0);
  await Promise.all([au.load(), au.load()]);
  await au.load();
  assert.equal(calls.filter((c) => c[0] === 'list').length, 1);
  assert.equal(au.list()[0].name, 'DLS');
  assert.deepEqual(au.ref(`au:${ID}`), ref());
  assert.ok(calls.findIndex((c) => c[0] === 'enable') < calls.findIndex((c) => c[0] === 'list'));
  const off = setup({ on: false });
  assert.deepEqual(await off.au.load(), []);
  assert.equal(off.calls.length, 0);
});

test('events: status, a crash is said once, other windows close with the song', async () => {
  const { au, calls, shell } = setup();
  assert.equal(await au.openWindow(0, 'DLS'), false); // still loading
  au.onExt({ slot: 0, source: 7, state: 'ready' });
  assert.equal(au.status(0).state, 'ready');
  assert.equal(await au.openWindow(0, 'DLS'), true);
  assert.deepEqual(calls.at(-1), ['open', 7, 'DLS']);
  shell({ type: 'tooBig', source: 7, kb: 90 });
  assert.equal(au.status(0).tooBigKB, 90);
  au.onExt({ slot: 0, source: 7, state: 'failed', reason: 'crashed' });
  assert.match(calls.at(-1)[1], /DLS stopped working\. Your other sounds play on/);
  au.onExt({ live: [9] });
  assert.deepEqual(calls.at(-1), ['keep', [9]]);
  assert.equal(au.status(0).state, 'loading');
  au.retry();
  assert.deepEqual(calls.at(-1), ['reload', 's1']);
});

test('settings changed in its window go into the song and load nothing; Undo of them does', () => {
  const { au, calls, song } = setup();
  au.onExt({ slot: 0, source: 7, instrument: ID, song: 's1', saved: 'z1:TkVX' });
  assert.deepEqual(calls.at(-1), ['set', 'songs.s1.patch.slots.0.instrument.state', 'z1:TkVX']);
  const with_ = (state) => ({ slots: [{ instrument: ref(state ? { state } : {}) }] });
  assert.equal(au.stateChanged(song.patch, with_('z1:TkVX')), false);
  assert.equal(au.stateChanged(with_('z1:TkVX'), with_('')), true);
  assert.equal(au.stateChanged(with_('z1:TkVX'), with_('z1:T0xE')), true);
  au.committed();
  const n = calls.length;
  au.onExt({ slot: 1, source: 7, instrument: ID, song: 's1', saved: 'z1:TkVX' }); // another sound sits there now
  assert.equal(calls.length, n);
});

test('a strip is only dimmed where the player can know it is silent', () => {
  const slot = { instrument: ref() };
  const c = (st) => ({ audioUnits: { status: () => st } });
  assert.equal(auSilentNote({}, slot, 0), ''); // a phone: the Mac plays it
  assert.equal(auSilentNote(c({ here: true, on: true, state: 'ready' }), slot, 0), '');
  assert.equal(auSilentNote(c({ here: true, on: true, state: 'loading' }), slot, 0), '');
  assert.match(auSilentNote(c({ here: true, on: true, state: 'failed', reason: 'crashed' }), slot, 0), /stopped working/);
  assert.match(auSilentNote(c({ here: false, on: false }), slot, 0), /on the Mac/); // Chrome: it plays nothing here
});
