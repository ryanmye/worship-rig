// Settings suite, "bridge" mode (2.0, native DECISIONS D1, D2, D4): Settings › Sound's Voices per sound, Buffer size
// and Total voice limit against the 2.0 engine. The settings fixture boots BridgeEngine over MockNative
// (?engine=bridge-mock, engine-bridge/boot-mock.js) instead of the Web Audio engine; the loopback transport's log
// (globalThis.__bridgeLog.toNative) shows exactly what the controller sent: config {polyphony}, config {voiceLimit}
// ('off' → 0) and audio {bufferFrames} on start / restart. Called by run.mjs; results go into its table.
// UIB (UI wave items 4-6): Freeze drone to save CPU → config {droneFreeze}; the Range slider → config {dynamicRange};
// a buffer pick during a slow restart is not dropped (Settings review item 1); the granted-size line is shown from
// mock-native's own bufferFrames (item 3) and the engine's sampleRate (item 4).
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { MIDI_PERMISSIONS, waitRigReady, pinTheme } from '../../integration/lib.mjs';

/**
 * @param {{browser: import('playwright').Browser, createServer: Function, ROOT: string, SHOTS: string,
 *   results: object[]}} o
 */
export async function runBridge({ browser, createServer, ROOT, SHOTS, results }) {
  const mode = 'bridge';
  const server = createServer({ appDir: ROOT, port: 0 });
  const info = await server.listen();
  const origin = `http://127.0.0.1:${info.port}`;
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await pinTheme(context, 'classic');
  await context.grantPermissions([...MIDI_PERMISSIONS], { origin });
  // boot-mock.js fetches the contract from /__bridge/engine-api.json (boot-smoke's server serves it; server.js not)
  const api = fs.readFileSync(path.join(ROOT, 'native/contract/engine-api.json'));
  await context.route('**/__bridge/engine-api.json', (r) => r.fulfill({ status: 200, body: api,
    contentType: 'application/json' }));
  const page = await context.newPage();
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`${m.text()} @ ${m.location()?.url || '?'}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  const notes = [];
  const T = async (name, fn) => {
    if (process.env.RIG_ONLY && !new RegExp(process.env.RIG_ONLY).test(name)) return;
    const t0 = Date.now();
    try {
      await fn();
      results.push({ mode, name, ok: true });
      console.log(`  ✓ [${mode}] ${name} (${Date.now() - t0} ms)`);
    } catch (err) {
      results.push({ mode, name, ok: false, err });
      console.log(`  ✗ [${mode}] ${name}\n      ${String(err && err.stack ? err.stack : err).split('\n').slice(0, 6)
        .join('\n      ')}`);
    }
  };
  const ev = (fn, arg) => page.evaluate(fn, arg);
  const until = (fn, arg, timeout = 15000) => page.waitForFunction(fn, arg, { timeout, polling: 50 });
  /** The 2.0 Sound messages the page sent so far (config polyphony / voiceLimit, audio start / restart). */
  const sent = () => ev(() => globalThis.__bridgeLog.toNative
    .filter((m) => (m.op === 'config' && ('polyphony' in m || 'voiceLimit' in m)) || m.op === 'audio')
    .map(({ v, id, ...m }) => m));
  const mark = () => ev(() => globalThis.__bridgeLog.toNative.length);
  const sentSince = (n) => ev((k) => globalThis.__bridgeLog.toNative.slice(k)
    .filter((m) => (m.op === 'config' && ('polyphony' in m || 'voiceLimit' in m)) || m.op === 'audio')
    .map(({ v, id, ...m }) => m), n);
  const openSound = async () => {
    await ev(() => window.__rig.ctx.openSettings({ section: 'voices' }));
    await until(() => window.__rig.views.settings.isOpen && window.__rig.views.settings.category === 'sound');
  };
  const close = async () => {
    await page.click('.st-close');
    await until(() => document.getElementById('view-settings').hidden);
  };

  console.log(`\n[${mode}] ${origin} (BridgeEngine over MockNative)`);
  try {
    await T('boot: the fixture on the 2.0 bridge engine (mock native); the start-up sends the stored Sound settings',
      async () => {
        await page.goto(`${origin}/test/phase2/settings/fixture.html?engine=bridge-mock`);
        await until(() => !!(window.__rig && window.__rig.views && window.__rig.views.settings), null, 20000);
        await waitRigReady(page, { timeout: 30000, what: `[${mode}] window.__rig.ready` });
        assert.equal(await ev(() => !!globalThis.__bridgeMock && typeof window.__rig.engine.setPolyphony), 'function');
        await until(() => window.__rig.controller.status.audioConfig.native === true);
        // defaults (nothing stored): buffer 128 rides on audio start, then polyphony 64 and voice limit Auto
        await until(() => globalThis.__bridgeLog.toNative.some((m) => m.op === 'config' && 'voiceLimit' in m));
        const s = await sent();
        const start = s.find((m) => m.op === 'audio' && m.action === 'start');
        assert.equal(start && start.bufferFrames, 128, `audio start asks for 128 frames (${JSON.stringify(s)})`);
        assert.deepEqual(s.filter((m) => m.op === 'config'), [{ op: 'config', polyphony: 64 },
          { op: 'config', voiceLimit: 'auto' }]);
      });

    await T('Settings › Sound on the 2.0 engine: no "2.0 only" note; Voices per sound → config {polyphony}',
      async () => {
        await openSound();
        assert.equal(await page.isVisible('[data-testid="settings-engine-note"]'), false);
        const n = await mark();
        await page.click('[data-testid="setting-polyphony"] button[data-value="128"]');
        await until(() => window.__rig.controller.status.audioConfig.polyphony === 128);
        assert.deepEqual(await sentSince(n), [{ op: 'config', polyphony: 128 }]);
        assert.equal(await ev(() => window.__rig.store.get().settings.polyphony), 128);
        await page.click('[data-testid="setting-polyphony"] button[data-value="32"]');
        await until(() => window.__rig.controller.status.audioConfig.polyphony === 32);
      });

    await T('Buffer size → audio restart {bufferFrames} through controller.restartAudio (song re-applied); the '
      + 'granted size and its latency show when the engine reports them', async () => {
      const n = await mark();
      const songId = await ev(() => window.__rig.controller.status.songId);
      await page.click('[data-testid="setting-buffer-frames"] button[data-value="512"]');
      await until(() => window.__rig.controller.status.audio === 'running'
        && globalThis.__bridgeLog.toNative.some((m) => m.op === 'audio' && m.action === 'restart'
          && m.bufferFrames === 512));
      const s = await sentSince(n);
      assert.equal(s.filter((m) => m.op === 'audio').length, 1, `one restart (${JSON.stringify(s)})`);
      assert.equal(await ev(() => window.__rig.controller.status.audioConfig.bufferRequested), 512);
      assert.equal(await ev(() => window.__rig.controller.status.songId), songId, 'same song after the restart');
      // Settings review item 3: mock-native reports the grant like the core (audio reply + state event); item 4:
      // the ms come from the sample rate the engine reported (status.audioConfig.sampleRate), not engine.ctx
      await until(() => window.__rig.controller.status.audioConfig.bufferFrames === 512);
      assert.equal(await ev(() => window.__rig.controller.status.audioConfig.sampleRate), 48000);
      await until(() => /^10\.7 ms per buffer/.test(document.querySelector('[data-testid="setting-buffer-granted"]')
        .textContent));
      // a granted size other than the request (the iPad rounds it) is said plainly; pushed as a state event
      await ev(() => globalThis.__bridgeMock._emit('state', globalThis.__bridgeMock._state({ bufferFrames: 256 })));
      await until(() => window.__rig.controller.status.audioConfig.bufferFrames === 256);
      await until(() => /^Device gave 256\. 5\.3 ms per buffer/.test(
        document.querySelector('[data-testid="setting-buffer-granted"]').textContent));
      // a 44.1 kHz device: the line follows the rate the engine reports
      await ev(() => globalThis.__bridgeMock._emit('state', globalThis.__bridgeMock._state({ bufferFrames: 256,
        sampleRate: 44100 })));
      await until(() => /^Device gave 256\. 5\.8 ms per buffer/.test(
        document.querySelector('[data-testid="setting-buffer-granted"]').textContent));
      await ev(() => globalThis.__bridgeMock._emit('state', globalThis.__bridgeMock._state({})));
      await page.click('[data-testid="setting-buffer-frames"] button[data-value="128"]');
      await until(() => globalThis.__bridgeLog.toNative.some((m) => m.op === 'audio' && m.action === 'restart'
        && m.bufferFrames === 128) && window.__rig.controller.status.audio === 'running');
    });

    await T('Settings review item 1: a buffer pick made while a (slow) restart runs is not dropped: one more '
      + 'restart follows and the engine ends on the stored size', async () => {
      // the mock answers restarts after 400 ms, as a real device reopen may take
      await ev(() => {
        const m = globalThis.__bridgeMock;
        m.__opAudio = m.__opAudio || m.op_audio;
        m.op_audio = function slow(msg) {
          if (msg.action !== 'restart') return m.__opAudio.call(m, msg);
          setTimeout(() => {
            m.__opAudio.call(m, msg);
            m._flush();
          }, 400);
          return undefined;
        };
      });
      const n = await mark();
      await page.click('[data-testid="setting-buffer-frames"] button[data-value="256"]');
      await until(() => window.__rig.controller.status.audio === 'restarting');
      await page.waitForTimeout(60);
      await page.click('[data-testid="setting-buffer-frames"] button[data-value="512"]'); // during the restart
      // UIB skeptic: a request made during the restart ("Restart audio", the menu) is queued with the pick and
      // resolves with the follow-up run's result (true), not false at once ("Audio restart failed")
      const queued = await ev(() => {
        const ctl = window.__rig.controller;
        if (ctl.status.audio !== 'restarting') return 'not restarting';
        return ctl.restartAudio();
      });
      assert.equal(queued, true, 'a restart asked for during a restart resolves true once the follow-up ran');
      await until(() => globalThis.__bridgeLog.toNative.filter((m) => m.op === 'audio' && m.action === 'restart')
        .length >= 2 && window.__rig.controller.status.audio === 'running'
        && window.__rig.controller.status.audioConfig.bufferFrames === 512, null, 10000);
      const restarts = (await sentSince(n)).filter((m) => m.op === 'audio');
      assert.deepEqual(restarts.map((m) => m.bufferFrames), [256, 512], JSON.stringify(restarts));
      assert.equal(await ev(() => globalThis.__bridgeMock.bufferFrames), 512, 'the engine runs the stored size');
      assert.equal(await ev(() => window.__rig.store.get().settings.bufferFrames), 512);
      await ev(() => {
        const m = globalThis.__bridgeMock;
        m.op_audio = m.__opAudio;
      });
      await page.click('[data-testid="setting-buffer-frames"] button[data-value="128"]');
      await until(() => window.__rig.controller.status.audioConfig.bufferFrames === 128
        && window.__rig.controller.status.audio === 'running');
    });

    await T('Total voice limit (Advanced) → config {voiceLimit}: Off = 0, a number, Auto; Auto shows the engine\'s '
      + 'number when reported', async () => {
      const d = '[data-testid="settings-advanced-sound"]';
      if ((await page.getAttribute(d, 'open')) === null) await page.click(`${d} > summary`);
      const n = await mark();
      await page.click('[data-testid="setting-voice-limit"] button[data-value="off"]');
      await until(() => window.__rig.controller.status.audioConfig.voiceLimit === 'off');
      await page.click('[data-testid="setting-voice-limit"] button[data-value="256"]');
      await until(() => window.__rig.controller.status.audioConfig.voiceLimit === 256);
      await page.click('[data-testid="setting-voice-limit"] button[data-value="auto"]');
      await until(() => window.__rig.controller.status.audioConfig.voiceLimit === 'auto');
      assert.deepEqual(await sentSince(n), [{ op: 'config', voiceLimit: 0 }, { op: 'config', voiceLimit: 256 },
        { op: 'config', voiceLimit: 'auto' }]);
      assert.equal(await ev(() => window.__rig.store.get().settings.voiceLimit), 'auto');
      const eff = await ev(() => window.__rig.controller.status.audioConfig.voiceLimitEffective);
      if (Number.isFinite(eff) && eff > 0) {
        await until((e) => document.querySelector('[data-testid="setting-voice-limit-effective"]').textContent
          === `Auto: ${e} voices on this device`, eff);
      } else notes.push(`mock-native's voiceLimit reply has no Auto number (voiceLimitEffective ${eff})`);
      // the engine's number from a state event / reply reaches the line (what T00c's core sends with get state)
      await ev(() => globalThis.__bridgeMock._emit('state', globalThis.__bridgeMock._state({ voiceLimit: 'auto',
        voiceLimitEffective: 384 })));
      await until(() => document.querySelector('[data-testid="setting-voice-limit-effective"]').textContent
        === 'Auto: 384 voices on this device');
      await page.locator('[data-testid="settings-panel-sound"]')
        .screenshot({ path: path.join(SHOTS, 'bridge-sound.png') });
    });

    await T('Freeze drone to save CPU (D5, Advanced) → config {droneFreeze}; on by default, nothing sent at boot; '
      + 'no "2.0 engine" note on the 2.0 engine', async () => {
      const cfg = (k) => ev((key) => globalThis.__bridgeLog.toNative
        .filter((m) => m.op === 'config' && key in m).map(({ v, id, ...m }) => m), k);
      assert.deepEqual(await cfg('droneFreeze'), [], 'absent = on = the core default: nothing sent at start-up');
      const tog = '[data-testid="setting-drone-freeze"]';
      assert.equal(await ev((t) => {
        const b = document.querySelector(t);
        return b.getAttribute('aria-pressed') ?? b.getAttribute('aria-checked');
      }, tog), 'true');
      assert.equal(await page.isVisible('[data-testid="setting-drone-freeze-note"]'), false);
      await page.click(tog);
      await until(() => globalThis.__bridgeMock.droneFreeze === false);
      assert.equal(await ev(() => window.__rig.store.get().settings.droneFreeze), false);
      await page.click(tog);
      await until(() => globalThis.__bridgeMock.droneFreeze === true);
      assert.deepEqual(await cfg('droneFreeze'), [{ op: 'config', droneFreeze: false },
        { op: 'config', droneFreeze: true }]);
      await page.locator('[data-testid="settings-advanced-sound"]')
        .screenshot({ path: path.join(SHOTS, 'bridge-sound-advanced.png') });
      await close();
      for (const k of ['polyphony', 'bufferFrames', 'voiceLimit', 'droneFreeze']) {
        await ev((key) => window.__rig.store.set(`settings.${key}`, null), k);
      }
    });

    await T('Range (settings.dynamicRange, Keyboards & MIDI) → config {dynamicRange}; the mock answers the range in '
      + 'force like the core', async () => {
      const cfg = () => ev(() => globalThis.__bridgeLog.toNative
        .filter((m) => m.op === 'config' && 'dynamicRange' in m).map((m) => m.dynamicRange));
      assert.deepEqual(await cfg(), [], 'absent = 1 = the core default: nothing sent at start-up');
      await ev(() => window.__rig.ctx.openSettings({ section: 'keyboards' }));
      await until(() => window.__rig.views.settings.category === 'keyboards');
      // TOUCH (D43): the slider is in dB (10 dB per 1×): 20 dB → 2; 60 dB → 6, the new cap, which the mock keeps
      await page.locator('[data-testid="setting-dynamic-range"]').fill('20'); // the slider's input event
      await until(() => globalThis.__bridgeMock.dynamicRange === 2);
      await page.locator('[data-testid="setting-dynamic-range"]').fill('60');
      await until(() => globalThis.__bridgeMock.dynamicRange === 6);
      await ev(() => window.__rig.store.set('settings.dynamicRange', null)); // back to today's sound
      await until(() => globalThis.__bridgeMock.dynamicRange === 1);
      assert.deepEqual(await cfg(), [2, 6, 1]);
      await close();
    });

    await T('boot with Freeze off and a Range stored: the start-up sends config {droneFreeze:false} and '
      + '{dynamicRange}', async () => {
      await ev(() => {
        window.__rig.store.set('settings.droneFreeze', false);
        window.__rig.store.set('settings.dynamicRange', 2.5);
      });
      await until(() => /"droneFreeze":false/.test(localStorage.getItem('rig.v1') || ''), null, 5000);
      await page.reload();
      await until(() => !!(window.__rig && window.__rig.views && window.__rig.views.settings), null, 20000);
      await waitRigReady(page, { timeout: 30000, what: `[${mode}] window.__rig.ready after reload` });
      await until(() => globalThis.__bridgeMock.droneFreeze === false && globalThis.__bridgeMock.dynamicRange === 2.5);
      await ev(() => {
        window.__rig.store.set('settings.droneFreeze', null);
        window.__rig.store.set('settings.dynamicRange', null);
      });
      await until(() => globalThis.__bridgeMock.droneFreeze === true && globalThis.__bridgeMock.dynamicRange === 1);
    });

    await T('OUT (D42): an 8-channel interface → Click output lists its pairs (click config {output: n}), Output '
      + 'names per interface (settings.outputNames); 2 channels → the 2-way switch again', async () => {
      const toInterface = (channels, deviceId) => ev(([c, d]) => {
        const m = globalThis.__bridgeMock;
        m.channels = c;
        m._emit('state', { state: 'running', sleep: 'awake', latencyMs: 10, sampleRate: m.sampleRate, deviceId: d,
          channels: c });
      }, [channels, deviceId]);
      await ev(() => window.__rig.ctx.openSettings({ section: 'click' }));
      await until(() => window.__rig.views.settings.isOpen);
      const pairSel = page.locator('[data-testid="setting-click-pair"]');
      assert.equal(await pairSel.isHidden(), false, 'the core has outputs: the pair list replaces the switch');
      await toInterface(8, 'mock-8');
      await until(() => document.querySelectorAll('[data-testid="setting-output-names"] input').length === 3);
      const labels = await ev(() => [...document.querySelector('[data-testid="setting-click-pair"]').options]
        .map((o) => o.textContent));
      assert.deepEqual(labels, ['With the music', 'Out 3–4', 'Out 5–6', 'Out 7–8']);
      const n0 = await mark();
      await pairSel.selectOption('3');
      await until(() => window.__rig.store.get().settings.click?.output === 3);
      await until((k) => globalThis.__bridgeLog.toNative.slice(k).some((m) => m.op === 'click' && m.output === 3),
        n0);
      // names: one row per extra pair of this interface, kept under its device id
      const first = page.locator('[data-testid="setting-output-names"] input').first();
      await first.fill('Pads to FOH');
      await first.dispatchEvent('change');
      await until(() => window.__rig.store.get().settings.outputNames?.['mock-8']?.['2'] === 'Pads to FOH');
      await until(() => [...document.querySelector('[data-testid="setting-click-pair"]').options]
        .some((o) => o.textContent === 'Out 3–4: Pads to FOH'));
      await page.screenshot({ path: path.join(SHOTS, 'settings-outputs-bridge.png') });
      // OUTCOMP (D101): Glue per pair: on, off reaches the core and this interface's setting, and comes back
      const glue = '[data-testid="setting-output-glue-3"]';
      const glueOn = () => ev((s) => document.querySelector(s).getAttribute('aria-pressed')
        || document.querySelector(s).getAttribute('aria-checked'), glue);
      assert.equal(await page.locator('[data-testid^="setting-output-glue-"]').count(), 3);
      assert.equal(await glueOn(), 'true');
      await page.click(glue);
      await until(() => JSON.stringify(globalThis.__bridgeMock.compOff) === '[3]');
      assert.deepEqual(await ev(() => window.__rig.store.get().settings.outputComp), { 'mock-8': [3] });
      assert.equal(await glueOn(), 'false');
      await page.screenshot({ path: path.join(SHOTS, 'settings-outputs-glue.png') });
      await page.click(glue);
      await until(() => JSON.stringify(globalThis.__bridgeMock.compOff) === '[]');
      assert.equal(await ev(() => window.__rig.store.get().settings.outputComp), undefined);
      // back on a 2-channel output: no name rows; the click's Out 5–6 is kept and said to be missing
      await toInterface(2, 'default');
      await until(() => document.querySelector('[data-testid="setting-output-names"]').closest('.st-row').hidden);
      assert.match(await page.textContent('[data-testid="setting-click-output-hint"]'), /no Out 5–6/);
      await ev(() => {
        window.__rig.store.setClick({ output: null });
        window.__rig.store.set('settings.outputNames', null);
      });
      await close();
    });

    await T('STEMS (D78): Each part in its own file: off by default (one file, as 2.5 sends it); on, a take starts '
      + 'with parts and names and is over when the files are closed; hidden where the core has none', async () => {
      const rec = (k) => ev((n) => globalThis.__bridgeLog.toNative.slice(n).filter((m) => m.op === 'rec')
        .map(({ v, id, ...m }) => m), k);
      const take = () => ev(async () => {
        const c = window.__rig.controller;
        await c.record();
        return c.record();
      });
      const sec = '.st-section[data-section="recording"]';
      const tog = '[data-testid="setting-record-parts"]';
      let n = await mark();
      await take();
      assert.deepEqual(await rec(n), [{ op: 'rec', action: 'start' }, { op: 'rec', action: 'stop' }]);
      await ev(() => window.__rig.ctx.openSettings({ section: 'recording' }));
      await until(() => window.__rig.views.settings.isOpen && window.__rig.views.settings.category === 'sound');
      assert.equal(await page.isVisible(sec), true);
      assert.ok((await page.locator(tog).boundingBox()).height >= 44);
      await page.click(tog);
      assert.equal(await ev(() => window.__rig.store.get().settings.recordParts), true);
      n = await mark();
      const r = await take();
      const [start, stop] = await rec(n);
      assert.equal(start.parts, true);
      const song = await ev(() => window.__rig.store.currentSong());
      assert.equal(start.names.song, song.name);
      assert.equal(start.names.slots.length, song.patch.slots.length);
      assert.equal(start.names.slots[0].part, 'Keys');
      assert.ok(start.names.slots[0].name.length > 2);
      assert.deepEqual(stop, { op: 'rec', action: 'stop' });
      assert.equal(r.path, '/tmp/mock Song', 'the name the core gave the finished folder');
      assert.equal(r.files, 3);
      await page.locator(sec).screenshot({ path: path.join(SHOTS, 'bridge-recording.png') });
      await page.click(tog);
      assert.equal(await ev(() => 'recordParts' in window.__rig.store.get().settings), false);
      await ev(() => {
        const e = window.__rig.engine;
        e._info.caps = e._info.caps.filter((c) => c !== 'recParts');
        window.__rig.controller.dispatchEvent(new CustomEvent('status', { detail: window.__rig.controller.status }));
      });
      assert.equal(await page.isVisible(sec), false);
      await close();
    });

    await T('MIDIMON (D79): the MIDI monitor says each message in plain words, a moving knob keeps one line, 100 '
      + 'lines at most; Pause, Clear; nothing listens once it is closed', async () => {
      const inject = (...msgs) => ev((ms) => ms.forEach((m) => window.__rig.midi._inject(m)), msgs);
      const lines = () => ev(() => [...document.querySelectorAll('.st-mon-text')].map((x) => x.textContent));
      const first = (t) => until((x) => document.querySelector('.st-mon-text')?.textContent === x, t);
      await ev(() => {
        const m = window.__rig.midi;
        globalThis.__on = 0;
        for (const [k, d] of [['addEventListener', 1], ['removeEventListener', -1]]) {
          const real = m[k];
          m[k] = function count(...a) {
            globalThis.__on += d;
            return real.apply(this, a);
          };
        }
        window.__rig.ctx.openSettings({ section: 'midi' });
      });
      const open = '[data-testid="settings-midi-monitor"]';
      await page.click(open);
      assert.equal(await ev(() => globalThis.__on), 5);
      assert.equal(await page.isVisible('[data-testid="midi-monitor-empty"]'), true);
      await inject([0x90, 60, 87], [0x80, 60, 0], [0xb0, 64, 127], [0xb0, 64, 0], [0xc0, 4], [0xb0, 21, 10], [0xb0, 21, 40],
        [0xb0, 21, 64]);
      await first('Knob 21 at 64');
      assert.deepEqual(await lines(), ['Knob 21 at 64', 'Program 5', 'Pedal up', 'Pedal down', 'Key C4 up',
        'Key C4, how hard 87']);
      await page.locator('[data-testid="settings-subpage-keyboards"]')
        .screenshot({ path: path.join(SHOTS, 'bridge-midi-monitor.png') });
      for (const id of ['pause', 'clear']) {
        const b = await page.locator(`[data-testid="midi-monitor-${id}"]`).boundingBox();
        assert.ok(b.height >= 44 && b.width >= 44);
      }
      await page.click('[data-testid="midi-monitor-pause"]');
      await inject([0x90, 62, 50], [0x80, 62, 0]);
      await page.waitForTimeout(60);
      assert.equal((await lines()).length, 6);
      await page.click('[data-testid="midi-monitor-pause"]');
      await ev(() => {
        for (let i = 0; i < 300; i += 1) window.__rig.midi._inject([i % 2 ? 0x80 : 0x90, 60 + (i % 12), 70]);
      });
      await until(() => document.querySelectorAll('.st-mon-line').length === 100);
      await page.click('[data-testid="midi-monitor-clear"]');
      await until(() => !document.querySelector('.st-mon-line'));
      await page.click('[data-testid="settings-subpage-back"]');
      assert.equal(await ev(() => globalThis.__on), 0, 'it stopped listening');
      await page.click(open);
      await close();
      assert.equal(await ev(() => globalThis.__on), 0, 'closing Settings stops it too');
    });

    await T('SURROUND (D75): Off / Headphones / Speakers under Output, kept per output; another output is Off; low-'
      + 'resource mode changes nothing; a press turns Mono output off; hidden where the core has none', async () => {
      const toDevice = (deviceId) => ev((d) => {
        const m = globalThis.__bridgeMock;
        m._emit('state', { state: 'running', sleep: 'awake', latencyMs: 10, sampleRate: m.sampleRate, deviceId: d,
          channels: 2 });
      }, deviceId);
      const row = '.st-surround-host .st-row';
      const seg = (v) => `${row} [data-testid="surround"] button[data-value="${v}"]`;
      const line = () => page.textContent(`${row} [data-testid="surround-line"]`);
      const plays = (mode) => until((m) => globalThis.__bridgeMock.surround === m, mode);
      await ev(() => window.__rig.ctx.openSettings({ section: 'surround' }));
      await until(() => window.__rig.views.settings.isOpen && window.__rig.views.settings.category === 'sound');
      await toDevice('phones.usb');
      assert.equal(await page.isVisible(row), true);
      assert.equal(await line(), 'As the song is mixed');
      for (const v of ['off', 'headphones', 'speakers']) {
        const b = await page.locator(seg(v)).boundingBox();
        assert.ok(b.height >= 44 && b.width >= 44, `${v}: ${b.width} x ${b.height}`);
      }
      await page.click(seg('headphones'));
      await plays('headphones');
      assert.equal(await line(), 'Sounds all around you');
      assert.deepEqual(await ev(() => window.__rig.store.get().settings.surround), { 'phones.usb': 'headphones' });
      const on = () => ev((r) => [...document.querySelectorAll(`${r} [data-testid="surround"] button`)]
        .filter((b) => b.classList.contains('on') && b.getAttribute('aria-checked') === 'true')
        .map((b) => b.dataset.value), row);
      assert.deepEqual(await on(), ['headphones']);
      await page.waitForTimeout(300); // the buttons' own colour change
      await page.screenshot({ path: path.join(SHOTS, 'settings-surround.png') });
      // a PA nobody chose anything for: Off at once, and its own choice from here on
      await toDevice('pa');
      await plays('off');
      assert.deepEqual(await on(), ['off']);
      assert.equal(await line(), 'As the song is mixed');
      await page.click(seg('speakers'));
      await plays('speakers');
      assert.equal(await line(), 'Wide and deep');
      await toDevice('phones.usb');
      await plays('headphones');
      // low-resource mode: pressed in it, Headphones is on and plays
      await page.click(seg('off'));
      await ev(() => window.__rig.controller.setLowResource(true));
      await page.click(seg('headphones'));
      await plays('headphones');
      assert.deepEqual([await on(), await line()], [['headphones'], 'Sounds all around you']);
      assert.equal(await ev(() => window.__rig.controller.surroundState().mode), 'headphones');
      await ev(() => window.__rig.controller.setLowResource(false));
      // Mono output: off is what plays, and the line says what a press does; the kept choice can be pressed too
      const mono = () => ev(() => window.__rig.store.get().settings.monoOutput);
      for (const v of ['headphones', 'speakers']) {
        await ev(() => window.__rig.store.set('settings.monoOutput', true));
        await until((r) => document.querySelector(`${r} [data-value="off"]`).classList.contains('on'), row);
        assert.equal(await line(), 'Mono output is on. Headphones or Speakers turns it off.');
        await page.locator(row).screenshot({ path: path.join(SHOTS, 'settings-surround-mono.png') });
        await page.click(seg(v));
        await plays(v);
        assert.deepEqual([await mono(), await on()], [false, [v]]);
      }
      // a core without it (the iPad's): no row, and a choice goes nowhere
      const got = await ev(() => {
        const { engine, controller, store } = window.__rig;
        const info = engine._info;
        engine._info = { ...info, caps: info.caps.filter((c) => c !== 'surround') };
        controller.dispatchEvent(new CustomEvent('surround', { detail: controller.surroundState() }));
        const r = [document.querySelector('.st-surround-host').hidden, controller.setSurround('off')];
        engine._info = info;
        controller.dispatchEvent(new CustomEvent('surround', { detail: controller.surroundState() }));
        store.set('settings.surround', null);
        return r;
      });
      assert.deepEqual(got, [true, false]);
      await plays('off');
      await toDevice('default');
      await close();
    });
  } finally {
    await T('zero console.error', async () => {
      assert.deepEqual(errors, []);
    });
    for (const x of notes) console.log(`    NOTE [${mode}] ${x}`);
    await context.close();
    await server.close();
  }
}
