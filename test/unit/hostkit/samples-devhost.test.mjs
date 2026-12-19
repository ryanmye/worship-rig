// Lane N2, end to end on the NATIVE core: the real app (UI v6) in Chromium against rig-devhost --user-samples, i.e.
// the scan, manifest and rig_set_paths the Mac / iPad shell does (rig_hostkit), the real store and controller, the
// native engine on the null audio backend. A My Samples folder with spaces and non-ASCII in its path is made at test
// time, with GENERATED WAVs (a sine; no sample audio is ever committed):
//   launch: the pack already there is in engine.listInstruments() (group "My Samples") and in the pickers' grouping;
//   Settings › My Samples counts it; a second pack + Rescan: listed live (no Reload button), the count follows;
//   a note on each new sampler sounds on the null backend's meter (over the floor measured before it);
//   a bank song from a patch pack whose slot is `user:` plays it (Try it), and its pack has no "will not sound" error;
//   zero console errors, no HTTP >= 400.
// Opt-in, as test/unit/engine-bridge/devhost.test.mjs: RIG_DEVHOST=1 (or a rig-devhost path) after building
// native/devhost; skipped otherwise.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startDevhost, devhostBinary } from '../engine-bridge/devhost-proc.mjs';
import { MIDI_PERMISSIONS, waitRigReady, pinTheme } from '../../integration/lib.mjs';
import { blankSong } from '../../../app/js/presets.js';
import { defaultSlot } from '../../../app/js/shared/params.js';

const enabled = !!process.env.RIG_DEVHOST && !!devhostBinary();
const skip = enabled ? false : 'opt-in: set RIG_DEVHOST=1 (or a rig-devhost path) after building native/devhost';
const tid = (id) => `[data-testid="${id}"]`;

let host;
let browser;
let page;
let dir;
let samples;
const errors = [];
const reqs = [];

/** A 16-bit mono 48 kHz sine WAV. */
function wav(hz, sec = 0.8) {
  const rate = 48000;
  const n = Math.round(rate * sec);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0, 'latin1');
  b.writeUInt32LE(36 + n * 2, 4);
  b.write('WAVEfmt ', 8, 'latin1');
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36, 'latin1');
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(16000 * Math.sin((2 * Math.PI * hz * i) / rate)), 44 + i * 2);
  return b;
}
const put = (f, data) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 2));
};
function pack(slug, id, name, folder, note = 'C4', hz = 261.63) {
  put(path.join(samples, slug, folder, `${note}.wav`), wav(hz));
  put(path.join(samples, slug, 'manifest.json'), { instruments: [{ id, name, ext: 'wav',
    layers: [{ dir: folder, notes: [note] }] }] });
}
function bankSong() {
  const s = blankSong({ name: 'Sampled Hymn', playIn: 0, hearIn: 0, tempo: 70 });
  s.patch.slots = [defaultSlot(0, { type: 'sampler', id: 'user:n2-keys' })];
  put(path.join(samples, 'Hymn Bank', 'pack.json'), { mode: 'bank', name: 'Hymn bank' });
  put(path.join(samples, 'Hymn Bank', 'songs', 'sampled hymn.json'), { app: 'worship-rig', kind: 'song', schema: 2,
    song: s, bank: { title: 'Sampled Hymn', originalKey: 'C', bpm: 70 } });
}

const ev = (fn, arg) => page.evaluate(fn, arg);
const until = (fn, arg, timeout = 20000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
const settled = () => until(() => {
  const { controller, store } = window.__rig;
  return controller.status.songId === store.get().settings.currentSongId && !controller.status.loading;
}, null, 30000);

/**
 * The meter's peak while note 60 sounds, over the floor just before it, with only slot 0 audible (the others at
 * gain 0) after slot 0 of the current song took `ref` (undefined: keep the song's own slot 0).
 */
async function notePeak(ref) {
  return ev(async (r) => {
    const { store, engine, controller } = window.__rig;
    const song = store.currentSong();
    const base = `songs.${song.id}.patch.slots`;
    if (r) store.set(`${base}.0.instrument`, r);
    song.patch.slots.forEach((sl, i) => { if (i > 0 && sl) store.set(`${base}.${i}.gain`, 0); });
    const id = (r || store.currentSong().patch.slots[0].instrument).id;
    const def = engine.registry.samplers.get(id);
    const url = def.layers[0].samples[0].url;
    const t0 = Date.now();
    while ((controller.status.loading || !engine.cache.has(url)) && Date.now() - t0 < 15000) {
      await new Promise((ok) => setTimeout(ok, 50));
    }
    const buf = new Float32Array(32);
    const peakFor = async (ms) => {
      let p = 0;
      const end = Date.now() + ms;
      while (Date.now() < end) {
        engine.analyserL.getFloatTimeDomainData(buf); // the first read subscribes the meters (30 Hz ticks)
        p = Math.max(p, Math.abs(buf[0]));
        await new Promise((ok) => setTimeout(ok, 30));
      }
      return p;
    };
    await peakFor(600);
    const floor = await peakFor(300);
    engine.noteOn(60, 110);
    const peak = await peakFor(500);
    engine.noteOff(60);
    return { floor, peak, decoded: engine.cache.has(url), waited: Date.now() - t0 };
  }, ref);
}

before(async () => {
  if (!enabled) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig n2 Ä-'));
  samples = path.join(dir, 'Music', 'Worship Rig', 'Samples 漢');
  pack('Keys Ü', 'n2-keys', 'N2 Keys Ü', 'piano soft');
  host = await startDevhost({ extra: ['--user-samples', samples, '--recordings', path.join(dir, 'rec'), '--seed', '7'] });
  const { chromium } = await import('playwright');
  browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await pinTheme(context, 'sanctuary');
  await context.grantPermissions([...MIDI_PERMISSIONS], { origin: host.base });
  page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url || '?'}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('request', (r) => reqs.push(new URL(r.url()).pathname));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
  });
});

after(async () => {
  if (browser) await browser.close();
  if (host) await host.stop();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test('My Samples on the native core (rig-devhost): launch list, Settings count, Rescan live, notes sound, bank song',
  { skip, timeout: 300000 }, async () => {
    await page.goto(`${host.base}/?ui6=1`);
    await waitRigReady(page, { timeout: 60000 });
    const overlay = await page.$('#overlay-start:not([hidden])');
    if (overlay) await overlay.click();
    await settled();
    assert.equal(await ev(() => window.__rig.engine.constructor.name), 'BridgeEngine', 'the native engine');

    // launch: the core read the manifest the dev host wrote before the page asked for instruments
    const users = () => ev(() => window.__rig.engine.listInstruments()
      .filter((x) => x.ref.id.startsWith('user:')).map((x) => [x.ref.id, x.name, x.group]));
    assert.deepEqual(await users(), [['user:n2-keys', 'N2 Keys Ü', 'My Samples']]);
    const grouped = await ev(async () => {
      const { groupInstruments } = await import('/js/views/components/instrument-groups.js');
      const g = groupInstruments(window.__rig.engine.listInstruments());
      return { last: g[g.length - 1].group, mine: (g.find((x) => x.group === 'My Samples') || { items: [] }).items
        .map((x) => x.name) };
    });
    assert.deepEqual(grouped, { last: 'My Samples', mine: ['N2 Keys Ü'] }, 'the pickers show it under "My Samples"');

    // Settings › My Samples: the folder and the count
    await ev(() => window.__rig.ctx.openSettings({ section: 'samples' }));
    await until((p) => document.querySelector('.st-samples-path')?.textContent === `Folder: ${p}`, samples);
    await until(() => document.querySelector('.st-samples-status')?.textContent
      === '1 sample instrument in the instrument picker under “My Samples”.');

    // a second pack and Rescan: listed live (engine.reloadManifests → get instruments {reload}), no Reload button
    pack('Late Pads', 'n2-late', 'N2 Late', 'c', 'A4', 440);
    const manifests = reqs.filter((x) => x === '/api/user-samples/manifest.json').length;
    await page.click('.st-samples-rescan');
    await until(() => document.querySelector('.st-samples-status')?.textContent
      === '2 sample instruments in the instrument picker under “My Samples”.');
    assert.ok(reqs.filter((x) => x === '/api/user-samples/manifest.json').length > manifests, 'Rescan rescanned');
    assert.equal(await page.isVisible('.st-samples-reload'), false, 'no Reload: the bridge reloads live');
    assert.deepEqual((await users()).map((u) => u[0]), ['user:n2-keys', 'user:n2-late']);
    await ev(() => window.__rig.ctx.closeSettings());

    // notes: each new sampler decodes its generated WAV from the absolute path and sounds
    for (const id of ['user:n2-late', 'user:n2-keys']) {
      const r = await notePeak({ type: 'sampler', id });
      console.log(`${id}: peak ${r.peak.toFixed(3)} over a floor of ${r.floor.toFixed(3)} (decoded ${r.decoded}, `
        + `${r.waited} ms)`);
      assert.ok(r.decoded, `${id} decoded`);
      assert.ok(r.peak > 0.01 && r.peak > r.floor * 2, `${id}: peak ${r.peak} vs floor ${r.floor}`);
    }

    // a bank song whose slot is the `user:` sampler: no "will not sound" warning, and Try it plays it
    bankSong();
    const p = await ev(async () => {
      const x = await window.__rig.controller.rescanPatchPacks();
      return { bank: x.bankSongs, errors: x.errors };
    });
    assert.deepEqual(p, { bank: 1, errors: [] });
    await page.click(tid('v6-sb-tab-setlist'));
    await page.click(tid('v6-sl-add'));
    await until(() => !!document.querySelector('[data-testid="v6-addsong"]'));
    await page.click(tid('v6-add-bank'));
    await until(() => window.__rig.views.v6.bank?.isOpen === true);
    await ev(() => window.__rig.views.v6.bank.select('Hymn Bank:sampled hymn.json'));
    await page.click(tid('v6-bank-try'));
    await until(() => window.__rig.controller.trial()?.playing === true);
    await settled();
    assert.equal(await ev(() => window.__rig.store.currentSong().patch.slots[0].instrument.id), 'user:n2-keys');
    const t = await notePeak();
    console.log(`bank song: peak ${t.peak.toFixed(3)} over ${t.floor.toFixed(3)}`);
    assert.ok(t.decoded && t.peak > 0.01 && t.peak > t.floor * 2, `bank song peak ${t.peak} vs ${t.floor}`);
    await page.waitForTimeout(500);
    assert.deepEqual(errors, []);
  });
