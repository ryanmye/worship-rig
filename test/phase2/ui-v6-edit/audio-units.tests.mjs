// AUHOST (2.7, D90): Audio Units on Edit and in Settings, on a page of its own with a stand-in for the Mac app
// (window.rig.audioUnits) and for the core's `ext` events: the switch, the picker's kind by maker (scanned when it is
// opened), "Open its window", every silent state's sentence, and nothing of it without the Mac app.

const DLS = '646c7320-6170706c';
const LIST = [{ id: DLS, name: 'DLSMusicDevice', maker: 'Apple' }, { id: '73616d70-6170706c', name: 'AUSampler', maker: 'Apple' },
  { id: '6b657973-61636d65', name: 'Stage Keys', maker: 'Acme' }];

/** @param {object} x run.mjs's {T, browser, origin, assert, MIDI_PERMISSIONS, waitRigReady, pinTheme, errors} */
export async function audioUnitEditTests({ T, browser, origin, assert, MIDI_PERMISSIONS, waitRigReady, pinTheme, errors }) {
  await T('AUHOST (D90): the switch, the picker, the window button, a missing one, the Mac only', async () => {
    const context = await browser.newContext({ viewport: { width: 1180, height: 820 } });
    try {
      await pinTheme(context, 'sanctuary');
      await context.grantPermissions([...MIDI_PERMISSIONS], { origin });
      await context.addInitScript((list) => {
        const calls = window.__auCalls = [];
        window.rig = { isElectron: false, audioUnits: {
          enable: async (on) => { calls.push(['enable', on]); return { on }; },
          list: async () => { calls.push(['list']); return list; },
          openWindow: async (s, t) => { calls.push(['open', s, t]); return { ok: true }; },
          keepWindows: async () => {}, status: async () => ({}), on: (cb) => { window.__auShell = cb; },
        } };
      }, LIST);
      const page = await context.newPage();
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      await page.goto(`${origin}/index.html`);
      await waitRigReady(page);
      const ev = (fn, a) => page.evaluate(fn, a);
      const until = (fn, a) => page.waitForFunction(fn, a, { timeout: 15000, polling: 50 });
      const tid = (id) => `[data-testid="${id}"]`;
      // the browser's engine plays none: it stands in for a core that does, and drops them before it prepares
      await ev(() => {
        const e = window.__rig.engine;
        const prepare = e.prepare.bind(e);
        window.__auPrepared = [];
        e.prepare = (p) => {
          window.__auPrepared.push(p.slots.map((s) => s && s.instrument));
          return prepare({ ...p, slots: p.slots.map((s) => (s && s.instrument.type === 'au' ? null : s)) });
        };
        Object.defineProperty(e, 'externals', { value: true, configurable: true });
        window.__ext = (d) => e.dispatchEvent(new CustomEvent('ext', { detail: d }));
        window.__rig.ctx.setView('edit');
      });
      await until(() => document.body.dataset.view === 'edit');

      // off: no kind in the picker, no scan
      await page.click(tid('v6e-change'));
      await page.waitForSelector(tid('v6e-ch-cats'));
      assert.equal(await page.locator('[data-lib="Audio Units"]').count(), 0);
      await page.click(tid('v6e-ch-cancel'));

      // Settings: the switch, reachable by its deep link
      await ev(() => window.__rig.ctx.openSettings({ section: 'audio-units' }));
      const sw = tid('setting-audio-units');
      await page.waitForSelector(sw, { state: 'visible' });
      await page.click(sw);
      await until(() => window.__rig.store.get().settings.audioUnits === true);
      await ev(() => window.__rig.ctx.closeSettings?.());
      await page.keyboard.press('Escape');
      assert.deepEqual((await ev(() => window.__auCalls)).at(-1), ['enable', true]);

      // the picker: one row, scanned when opened, then by maker
      await page.click(tid('v6e-change'));
      const row = page.locator('[data-lib="Audio Units"]');
      await row.waitFor();
      assert.equal((await ev(() => window.__auCalls)).some((c) => c[0] === 'list'), false, 'not scanned before');
      await row.click();
      await page.waitForSelector('.v6e-ch-tile[data-value^="au:"]');
      assert.deepEqual(await page.locator('.v6e-ch-cat.sub').allTextContents(), ['Acme1', 'Apple2']);
      await page.locator('.v6e-ch-cat.sub', { hasText: 'Apple' }).click();
      await page.click(`.v6e-ch-tile[data-value="au:${DLS}"]`);
      await page.click(tid('v6e-ch-use'));
      await until((id) => window.__rig.store.currentSong().patch.slots[0].instrument.id === id, DLS);
      assert.deepEqual(await ev(() => window.__rig.store.currentSong().patch.slots[0].instrument),
        { type: 'au', id: DLS, name: 'DLSMusicDevice', maker: 'Apple' });
      await until((id) => window.__auPrepared.at(-1)?.[0]?.id === id, DLS);
      assert.equal(await ev(() => window.__auPrepared.at(-1)[0].song === window.__rig.store.currentSong().id), true);

      // its place: loading, ready with the button, too big, crashed
      await page.click(tid('v6e-cat-sound'));
      const say = () => page.textContent(tid('v6e-au-say'));
      assert.match(await say(), /^Loading DLSMusicDevice/);
      assert.equal(await page.isVisible(tid('v6e-au-open')), false);
      await ev(() => window.__ext({ slot: 0, source: 5, state: 'ready' }));
      assert.match(await say(), /its own window\. The song keeps/);
      const box = await page.locator(tid('v6e-au-open')).boundingBox();
      assert.ok(box.height >= 44);
      await page.screenshot({ path: `${process.env.UI6E_SHOTS || '/tmp'}/au-ready.png` });
      await page.click(tid('v6e-au-open'));
      assert.deepEqual((await ev(() => window.__auCalls)).at(-1), ['open', 5, 'DLSMusicDevice']);
      const n = await ev(() => window.__auPrepared.length);
      await ev((id) => window.__ext({ slot: 0, source: 5, instrument: id, song: window.__rig.store.currentSong().id,
        saved: 'z1:QUJD' }), DLS);
      assert.equal(await ev(() => window.__rig.store.currentSong().patch.slots[0].instrument.state), 'z1:QUJD');
      assert.equal(await ev(() => window.__auPrepared.length), n, 'its own change loads nothing');
      await ev(() => window.__ext({ slot: 0, source: 5, state: 'failed', reason: 'missing' }));
      assert.match(await say(), /DLSMusicDevice isn’t on this Mac, so this place is silent/);
      assert.equal(await page.isVisible(tid('v6e-au-retry')), true);
      await page.screenshot({ path: `${process.env.UI6E_SHOTS || '/tmp'}/au-missing.png` });
      await page.click(tid('v6e-au-retry'));
      await until((k) => window.__auPrepared.length > k, n);

      // Perform: the strip has its name, and says why it is silent
      await ev(() => window.__rig.ctx.setView('perform'));
      await ev(() => window.__ext({ slot: 0, source: 5, state: 'failed', reason: 'hung' }));
      await until(() => /doesn’t answer/.test(document.querySelector('.v6-strip.silent')?.title || ''));

      // somewhere else than in the Mac app
      await ev(() => { Object.defineProperty(window.__rig.engine, 'externals', { value: false, configurable: true });
        window.__rig.ctx.setView('edit'); window.__ext({ live: [] }); });
      await until(() => /plays in Worship Rig on the Mac/.test(document.querySelector('[data-testid="v6e-au-say"]')?.textContent));
      assert.equal(await page.isVisible(tid('v6e-au-open')), false);
    } finally {
      await context.close();
    }
  });
}
