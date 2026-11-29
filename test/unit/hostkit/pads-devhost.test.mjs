// Lane N4, end to end on the NATIVE core: the real app in Chromium against rig-devhost --pads, with the native shell's
// REAL 00-core.js + 55-pads.js injected at document start (as RigShellScripts does) over a rigShell whose two methods
// are the dev host's RigPads stand-ins: /__devhost/pads/list (rig_hostkit_list_pads, what RigPads answers) and
// /__devhost/pads/choose (rig_set_paths, then {path, name}). So: hostkit's listing, the controller's gates and
// attach, the bridge's {name, path} files, the core's <pads_dir>/<path> join and decode, all real. A pad folder with
// spaces and non-ASCII in its path is made at test time, with GENERATED WAVs named by key (no audio is committed):
//   launch: the controller listed the folder (RigPads.restore: RIG_PADS_DIR) and attached 3 of 4 (Ambience has no
//   key); a link out of the folder is not listed; Settings › My Pads: Choose pad folder… through the shell;
//   drone files mode: C (a loud sine) sounds, D (a silent pad) is quiet where the synth drone in D sounds, so the
//   files really play (a core that could not open them would be silent in C or fall back to the synth in D);
//   zero console errors, no HTTP >= 400.
// Opt-in, as the other devhost tests: RIG_DEVHOST=1 (or a rig-devhost path) after building native/devhost.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startDevhost, devhostBinary } from '../engine-bridge/devhost-proc.mjs';
import { MIDI_PERMISSIONS, waitRigReady, pinTheme } from '../../integration/lib.mjs';
import { SHELL_DIR, SEPARATOR } from '../native-shell/fake-shell.mjs';

const enabled = !!process.env.RIG_DEVHOST && !!devhostBinary();
const skip = enabled ? false : 'opt-in: set RIG_DEVHOST=1 (or a rig-devhost path) after building native/devhost';

let host;
let browser;
let page;
let dir;
let pads;
const errors = [];

/** A 16-bit mono 48 kHz WAV: a sine at `amp` (0 = digital silence). */
function wav(hz, amp, sec = 2) {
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
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(amp * 32767 * Math.sin((2 * Math.PI * hz * i) / rate)), 44 + i * 2);
  return b;
}
const put = (f, data) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, data);
};

/** The document-start script with only the core and the pads files (the dev host answers nothing else). */
function shellScript() {
  const parts = ['window.__rigShellConfig = {"platform":"macos","menuOwnsShortcuts":false,"keepsAwake":false};'];
  for (const n of ['00-core.js', '55-pads.js']) parts.push(`// ${n}\n${fs.readFileSync(path.join(SHELL_DIR, n), 'utf8')}`);
  return parts.join(SEPARATOR);
}

/** The page's rigShell: RigPads' two methods over the dev host; anything else answers as RigShellRouter would. */
function rigShellOverDevhost() {
  window.__padCalls = [];
  window.webkit = { messageHandlers: { rigShell: { postMessage: (b) => {
    window.__padCalls.push(b.m);
    if (b.m === 'listPads') return fetch('/__devhost/pads/list').then((r) => r.text()).then((json) => ({ json }));
    if (b.m === 'choosePadFolder') return fetch('/__devhost/pads/choose').then((r) => r.json());
    return Promise.resolve({ error: `unknown method ${b.m}` });
  } } } };
}

const ev = (fn, arg) => page.evaluate(fn, arg);
const until = (fn, arg, timeout = 20000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });

/** The meter's peak over `ms` (the first read subscribes the meters). */
const peak = (ms) => ev(async (t) => {
  const { engine } = window.__rig;
  const buf = new Float32Array(32);
  let p = 0;
  const end = Date.now() + t;
  while (Date.now() < end) {
    engine.analyserL.getFloatTimeDomainData(buf);
    p = Math.max(p, Math.abs(buf[0]));
    await new Promise((ok) => setTimeout(ok, 30));
  }
  return p;
}, ms);

/** The current song's drone in `mode` and key `pc` (major), every slot silent; then the level once it has settled. */
async function droneLevel(mode, pc) {
  await ev(([m, k]) => {
    const { store } = window.__rig;
    const song = store.currentSong();
    song.patch.slots.forEach((sl, i) => { if (sl) store.set(`songs.${song.id}.patch.slots.${i}.gain`, 0); });
    store.set(`songs.${song.id}.hearIn`, k);
    store.set(`songs.${song.id}.minor`, false);
    store.set(`songs.${song.id}.drone.fade`, 1); // the shortest key fade (the default is 4 s)
    store.set(`songs.${song.id}.drone.mode`, m);
  }, [mode, pc]);
  await peak(3000); // the drone's crossfade into the new key / sound
  return peak(800);
}

before(async () => {
  if (!enabled) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig n4 Ä-'));
  pads = path.join(dir, 'Music', 'My Pads 漢');
  put(path.join(pads, 'C pad.wav'), wav(330, 0.7));
  put(path.join(pads, 'D pad.wav'), wav(330, 0)); // silence: in files mode the key of D must be quiet
  put(path.join(pads, 'Minor Ü', 'Am pad Ü.wav'), wav(220, 0.7));
  put(path.join(pads, 'Ambience.wav'), wav(110, 0.7)); // no key in the name: listed, not matched
  put(path.join(pads, 'notes.txt'), 'not a pad');
  put(path.join(dir, 'elsewhere', 'G pad.wav'), wav(392, 0.7));
  fs.symlinkSync(path.join(dir, 'elsewhere', 'G pad.wav'), path.join(pads, 'G pad.wav')); // leaves the folder
  host = await startDevhost({ extra: ['--pads', pads, '--recordings', path.join(dir, 'rec'), '--seed', '7'] });
  const { chromium } = await import('playwright');
  browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await pinTheme(context, 'classic');
  await context.grantPermissions([...MIDI_PERMISSIONS], { origin: host.base });
  await context.addInitScript(() => { delete Navigator.prototype.requestMIDIAccess; }); // WKWebView has none
  await context.addInitScript(rigShellOverDevhost);
  await context.addInitScript({ content: shellScript() });
  page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url || '?'}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
  });
});

after(async () => {
  if (browser) await browser.close();
  if (host) await host.stop();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});

test('My Pads on the native core (rig-devhost --pads): launch listing, Choose, drone files mode plays the files',
  { skip, timeout: 300000 }, async () => {
    await page.goto(`${host.base}/`);
    await waitRigReady(page, { timeout: 60000 });
    const overlay = await page.$('#overlay-start:not([hidden])');
    if (overlay) await overlay.click();
    assert.equal(await ev(() => window.__rig.engine.constructor.name), 'BridgeEngine', 'the native engine');
    assert.equal(await ev(() => window.rig.shell), 'native');

    // launch: the controller listed the folder through the shell and attached the keyed files
    const files = () => ev(() => [...window.__rig.engine.drone.files.values()].map((f) => f.name).sort());
    await until(() => window.__rig.engine.drone.files.size === 3);
    assert.deepEqual(await files(), ['Am pad Ü.wav', 'C pad.wav', 'D pad.wav']);
    const listed = await ev(() => window.rig.listPads());
    assert.deepEqual(listed.map((x) => x.path), ['Ambience.wav', 'C pad.wav', 'D pad.wav', 'Minor Ü/Am pad Ü.wav'],
      'hostkit\'s walk: no link out of the folder, no .txt');

    // Settings › My Pads: Choose pad folder… goes to the shell (the dev host's panel answers the --pads folder)
    await ev(() => window.__rig.ctx.openSettings({ section: 'pads' }));
    await page.click('.st-pads-choose');
    await until(() => !!window.__rig.store.get().settings.padFolder); // (the launch attach already wrote the status)
    await until(() => /^3 of 4 pad files matched to a key; not recognised: Ambience\.wav\.$/
      .test(document.querySelector('.st-pad-status')?.textContent || ''));
    assert.deepEqual(await ev(() => window.__rig.store.get().settings.padFolder),
      { kind: 'electron', path: pads, name: 'My Pads 漢' });
    await ev(() => window.__rig.ctx.closeSettings());

    // the files play: C sounds, the silent D pad is quiet, while the synth drone in D sounds
    const synthD = await droneLevel('synth', 2);
    const filesD = await droneLevel('files', 2);
    const filesC = await droneLevel('files', 0);
    console.log(`drone level: synth in D ${synthD.toFixed(4)}, files in C ${filesC.toFixed(4)}, files in D `
      + `${filesD.toFixed(4)}`);
    assert.ok(synthD > 0.005, `the synth drone sounds (${synthD})`);
    assert.ok(filesC > 0.05, `the C pad file sounds (${filesC})`);
    assert.ok(filesD < Math.min(synthD, filesC) / 10, `the silent D pad plays, not the synth (${filesD})`);

    await page.waitForTimeout(300);
    assert.deepEqual(errors, []);
  });
