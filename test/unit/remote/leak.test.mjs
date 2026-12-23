// busv2-review B1 (from the review's leak.test.mjs PoC): nothing device-local reaches a paired device. A real controller
// and store hold a fixture of device-local values (MIDI port names, the MIDI clock output, Mac paths in warnings and
// actions; the allowlist test adds the newer-library offer and pack errors); every frame remote-host publishes
// (snapshot, patch, ctl, ev) or replies (acks, get answers) is scanned for them, at both tiers. Fails if a path-like
// string or a device name leaks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRemoteHost, remoteStatus, remoteEvent, packsView } from '../../../app/js/remote-host.js';
import { createController } from '../../../app/js/controller.js';
import { MidiInput } from '../../../app/js/midi.js';
import { makeStore, fakeEngine, fakeTimers, fakeDoc, tick } from '../../phase1/shell/helpers.mjs';

const KAWAI = "Ryan's Kawai ES920";
const NANO = 'nanoKONTROL2';
const CLOCK = 'IAC Driver Bus 1';
const HOME = '/Users/ryan';
const DEVICE_NAMES = [KAWAI, NANO, CLOCK];
/** Absolute paths (macOS, Linux, Windows, home-relative) anywhere in a frame. */
const PATH_LIKE = /(?:^|[\s"'(=:])(?:~\/|\/(?:Users|Volumes|home|private|var|tmp)\/|[A-Za-z]:\\\\)/;
/** Fields that only the Mac may have (the status / event keys that carried them before the fix). */
const MAC_KEYS = ['"midi"', '"inputs"', '"midiClock"', '"midiClockConnected"', '"otherLibrary"', '"persistError"',
  '"readOnlyReason"', '"memory"', '"instanceMessage"', '"hint"', '"path"', '"dir"', '"file"', '"errors"',
  '"audioConfig"', '"message"'];

function leaks(frame) {
  const found = [];
  for (const n of DEVICE_NAMES) if (frame.includes(n)) found.push(n);
  if (PATH_LIKE.test(frame)) found.push(`path in ${frame.slice(0, 120)}`);
  for (const k of MAC_KEYS) if (frame.includes(k)) found.push(k);
  return found;
}
const settle = async () => {
  for (let i = 0; i < 6; i++) await tick();
};

async function macWithSecrets(o = {}) {
  const store = makeStore();
  const midi = new MidiInput({ nav: null, warn: () => {} });
  midi.access = {};
  const ctl = createController({ store, engine: fakeEngine(), midi, recorder: null, doc: fakeDoc(), nav: null,
    win: new EventTarget(), rig: null, timers: fakeTimers(), now: o.now || (() => 0) });
  await ctl.start();
  await settle();
  const frames = [];
  const host = createRemoteHost({ store, controller: ctl, publish: (j) => frames.push(j),
    reply: (_d, j) => frames.push(j), tierOf: () => 'trusted' });
  // the Mac's MIDI layer reports its keyboards; the clock goes to a named output (a DEVICE_LOCAL_SETTINGS key)
  midi.dispatchEvent(new CustomEvent('devices', { detail: { available: true, activeName: KAWAI,
    inputs: [{ id: 'in-1', name: KAWAI, selected: true }, { id: 'in-2', name: NANO }] } }));
  store.set('settings.midiClockOut', CLOCK);
  // warnings and actions that quote paths and device names (controller.js 1729, 2432, 3346, 3646)
  ctl.dispatchEvent(new CustomEvent('warn', { detail: { message: `Now using ${NANO}` } }));
  ctl.dispatchEvent(new CustomEvent('warn', { detail: { message: 'Your saved library could not be read; the '
    + `original was saved to ${HOME}/Library/Application Support/Worship Rig/broken-123.json.` } }));
  ctl.dispatchEvent(new CustomEvent('action', { detail: { type: 'importBackup', path: `${HOME}/Desktop/b.json`,
    songs: 3 } }));
  ctl.dispatchEvent(new CustomEvent('action', { detail: { type: 'deviceSettings', applied: ['midiInputName'],
    skipped: [] } }));
  await settle();
  return { store, ctl, host, frames, midi };
}

test('a real controller with MIDI names, a clock output and Mac paths: no published or replied frame carries them',
  async () => {
    const { store, ctl, host, frames } = await macWithSecrets();
    // the fixture really is in the controller (else this test proves nothing)
    let raw = null;
    const off = ctl.onStatus((x) => {
      raw = x;
    });
    if (typeof off === 'function') off();
    const st = JSON.stringify(raw);
    assert.ok(st.includes(KAWAI) && st.includes(NANO), 'the status carries the MIDI names');
    assert.ok(st.includes(CLOCK), 'and the clock output');
    host.flush();
    frames.push(JSON.stringify(host.snapshot()));
    await host.receive({ device: null }, { t: 'need', what: 'snapshot' });
    store.set(`songs.${store.currentSong().id}.name`, 'Renamed on the Mac');
    await settle();
    host.flush();
    const control = { device: 'd2', tier: 'control', name: 'iPad' };
    const trusted = { device: 'd1', tier: 'trusted', name: "Ryan's iPhone" };
    for (const from of [control, trusted]) {
      await host.receive(from, { t: 'get', id: `p-${from.device}`, what: 'packs' });
      await host.receive(from, { t: 'get', id: `b-${from.device}`, what: 'bankSong', arg: 'x:y.json' });
      await host.receive(from, { t: 'cmd', id: `c-${from.device}`, cmd: 'nextSong' });
      await host.receive(from, { t: 'act', id: `a-${from.device}`, fn: 'tryBankSong', args: ['x:y.json'] });
    }
    await settle();
    host.flush();
    assert.ok(frames.some((f) => f.includes('"t":"snap"')) && frames.some((f) => f.includes('"t":"ctl"')));
    for (const f of frames) assert.deepEqual(leaks(f), [], f.slice(0, 300));
    host.dispose();
    ctl.dispose();
  });

test('PANIC2 R2-N4: with a drone stopped by a double PANIC, ctl.droneStopped is the song id (and null after); '
  + 'no frame leaks', async () => {
  const clock = { t: 1000 };
  const { store, ctl, host, frames } = await macWithSecrets({ now: () => clock.t });
  const id = store.currentSong().id;
  ctl.panic();
  clock.t += 400;
  ctl.panic();
  await settle();
  frames.length = 0;
  host.flush();
  const snap = host.snapshot();
  frames.push(JSON.stringify(snap));
  const ctlKeys = Object.keys(snap.ctl);
  assert.equal(snap.ctl.droneStopped, id, 'the stopped song, by id');
  assert.equal(typeof snap.ctl.droneStopped, 'string');
  const control = { device: 'd2', tier: 'control', name: 'iPad' };
  await host.receive(control, { t: 'get', id: 'g1', what: 'snapshot' });
  // the stop and the frames every tier gets: the same field, the same keys, no device-local value
  const published = frames.map((f) => JSON.parse(f)).filter((m) => m.t === 'snap' || m.t === 'ctl');
  assert.ok(published.length >= 2);
  for (const m of published) {
    const c = m.t === 'snap' ? m.ctl : m;
    assert.equal(c.droneStopped, id);
  }
  for (const f of frames) assert.deepEqual(leaks(f), [], f.slice(0, 300));
  // back on (a phone's droneOn): null again, and no other key comes or goes
  await host.receive(control, { t: 'cmd', id: 'c1', cmd: 'droneOn' });
  await settle();
  const after = host.snapshot();
  assert.equal(after.ctl.droneStopped, null);
  assert.deepEqual(Object.keys(after.ctl), ctlKeys);
  host.dispose();
  ctl.dispose();
});

test('the allowlists themselves: status, events and the packs answer keep only remote-safe fields', () => {
  const s = remoteStatus({
    audio: 'running', loading: false, ready: true, recording: true, songId: 'song_a', cue: { id: 'b', index: 2 },
    go: { id: 'c', index: 3, waiting: true, extra: HOME }, back: { id: 'a', index: 1, baseline: HOME }, wakeLock: true,
    midi: { name: KAWAI, inputs: [{ id: 'in-2', name: NANO }], hint: 'x' },
    click: { on: true, counting: false, available: true, output: 'aux', midiClock: CLOCK, midiClockConnected: true },
    library: { readOnly: true, readOnlyReason: 'backup-failed', persistError: `${HOME}/x` },
    otherLibrary: { path: `${HOME}/b.json` }, memory: { decodedMB: 10 }, instanceMessage: 'x', lowResource: true,
    audioConfig: { native: true },
  });
  assert.deepEqual(s, { audio: 'running', loading: false, ready: true, recording: true, songId: 'song_a',
    cue: { id: 'b', index: 2 }, go: { id: 'c', index: 3, waiting: true }, back: { id: 'a', index: 1 },
    click: { on: true, counting: false, available: true }, lowResource: true, library: { readOnly: true } });
  assert.equal(remoteStatus({ audio: `${HOME}/x` }).audio, null, 'audio is a state word only');
  assert.equal(remoteEvent('warn', { message: 'x' }), null);
  assert.equal(remoteEvent('action', { type: 'importBackup', path: HOME }), null);
  assert.equal(remoteEvent('action', { type: 'restoreLibrary', key: 'k' }), null);
  assert.deepEqual(remoteEvent('action', { type: 'panic', by: HOME }), { t: 'ev', type: 'action',
    detail: { type: 'panic' } });
  assert.deepEqual(remoteEvent('action', { type: 'swell', active: 1 }).detail, { type: 'swell', active: true });
  const p = packsView({ enabled: true, songs: 2, packs: 1, bankSongs: 1, entries: [{ file: 'a.json' }],
    packList: [{ slug: 'gb', dir: `${HOME}/Music/Worship Rig/Samples/gb` }],
    errors: [`${HOME}/Music/Worship Rig/Samples/gb: is a link to a folder outside My Samples (/Volumes/P/L)`],
    bank: [{ packId: 'gb:a.json', pack: 'gb', title: 'A', artist: 'B', bpm: 72, tags: ['x'], inLibrary: null,
      file: 'a.json', dir: HOME }] });
  assert.deepEqual(p, { enabled: true, songs: 2, packs: 1, bankSongs: 1, problems: 1, bank: [{ packId: 'gb:a.json',
    pack: 'gb', title: 'A', artist: 'B', bpm: 72, tags: ['x'], inLibrary: null }] });
  for (const f of [JSON.stringify(s), JSON.stringify(p)]) assert.deepEqual(leaks(f), [], f);
});

test('round 2 N2-2: action and helper returns have fixed shapes: a path or free text never comes back', async () => {
  const { store, ctl, host, frames } = await macWithSecrets();
  const T = { device: 'd1', tier: 'trusted', name: 'x' };
  ctl.addFromBank = () => ({ ok: false, error: `${HOME}/Music/Worship Rig/Samples/gb/songs/a.json: unreadable` });
  let r = await host.receive(T, { t: 'act', id: 'a1', fn: 'addFromBank', args: ['gb:a.json'] });
  assert.deepEqual(r.ret, { ok: false, error: 'failed' });
  // the reviewer's record() spellings (scrub.test.mjs): none survives, whatever the path looks like
  for (const [i, p] of [`${HOME}/Music/x.wav`, 'file:///Users/ryan/x.wav', '[/users/ryan/x.wav]',
    '/Network/Servers/nas/x.wav', 'Saved to /Users/ryan/a, b/c.wav', '%2FUsers%2Fryan%2Fx.wav',
    '\\\\NAS\\share\\x.wav'].entries()) {
    ctl.record = async () => ({ ok: true, sink: 'native', filename: 'x.wav', path: p, note: `Saved to ${p}` });
    // one device each: a record costs SERIAL_MIN_MS of a device's budget (round 3 S3-3)
    r = await host.receive({ ...T, device: `r${i}` }, { t: 'act', id: `r${i}`, fn: 'record' });
    assert.deepEqual(r.ret, { ok: true });
  }
  ctl.record = async () => ({ ok: false, error: 'busy (recording)' });
  assert.deepEqual((await host.receive({ ...T, device: 'r9' }, { t: 'act', id: 'r9', fn: 'record' })).ret,
    { ok: false, error: 'failed' });
  ctl.keepTrial = async () => ({ ok: false, error: 'perform-locked' });
  assert.deepEqual((await host.receive(T, { t: 'act', id: 'k1', fn: 'keepTrial' })).ret,
    { ok: false, error: 'perform-locked' }, 'an error code passes');
  for (const f of frames) assert.deepEqual(leaks(f), [], f.slice(0, 300));
  host.dispose();
  ctl.dispose();
  assert.ok(store);
});
