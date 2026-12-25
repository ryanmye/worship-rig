// CHECK (Rig 2.13, D111): "Ready for Sunday?" in the real app: from the lamps and the set's list, a wrong song named, its button
// leads there, one green line when all is well, reading only under Lock. What it finds: test/unit/v6/check-set.test.mjs.

/** @param {object} x run.mjs: {T, page, ev, until, tid, assert} */
export async function checkTests({ T, page, ev, until, tid, assert }) {
  const list = () => ev(() => [...document.querySelectorAll('[data-testid="v6-check-list"] li')].map((e) => e.dataset.id));
  await T('CHECK (D111): what is wrong and where, its button leads there, all well is one line, Lock only reads', async () => {
    const w = await ev(() => {
      const { store, controller } = window.__rig;
      // this browser has no MIDI: a keyboard is there as far as the check goes
      window.__status = Object.getOwnPropertyDescriptor(controller, 'status');
      Object.defineProperty(controller, 'status', { configurable: true, get: () => ({ ...window.__status.get(), audio: 'running',
        midi: { available: true, connected: true, keyboard: true, name: 'Keys', inputs: [] }, latencyMs: 10, ...window.__say }) });
      // the lamps draw the same (a real change in between would redraw them)
      window.__lamps = (say = {}) => {
        window.__say = say;
        controller.dispatchEvent(new CustomEvent('status', { detail: { ...controller.status } }));
        return ['midi-led', 'audio-led', 'ready-led'].map((id) => ['ok', 'warn', 'bad'].find((c) => document.getElementById(id).classList.contains(c)) || '');
      };
      const was = { set: store.currentSetlist().id, song: store.currentSong().id, at: store.currentIndex() };
      const ids = ['Check One', 'Check Two'].map((name) => store.addSong(null, { name, setlistId: null }));
      const set = store.addSetlist('Check test', ids, { select: true });
      store.set(`songs.${ids[1]}.patch.fx.master.volume`, 0);
      return controller.selectSong(ids[0], { index: 0 }).then(() => ({ was, ids, set }));
    }).catch((e) => ({ error: String(e) }));
    assert.equal(w.error, undefined);
    try {
      await until(() => window.__rig.controller.status.ready && !window.__rig.controller.status.loading, null, 20000);
      await page.click('#ready-status');
      await until(() => document.querySelectorAll('[data-testid="v6-check-list"] li').length === 1, null, 12000);
      assert.deepEqual(await list(), ['master']);
      assert.match(await page.textContent(tid('v6-check-list')), /volume is all the way down.*Check Two/i);
      const heard = await ev(() => window.__rig.controller.heardSoFar().key); // the tests before this one play too
      assert.match(await page.textContent(tid('v6-check-key')), heard ? /Keyboard heard/ : /Play any key/);
      const small = await ev(() => [...document.querySelectorAll('[data-testid="v6-check"] button')]
        .filter((b) => b.getBoundingClientRect().height < 43.5).length);
      assert.equal(small, 0);
      assert.equal(await ev(() => !!document.querySelector('[data-testid="start-card"] [data-testid="start-check"]')), true, 'on the Start here card too');

      await ev(() => window.__rig.store.set('settings.performLock', true));
      await until(() => !document.querySelector('[data-testid="v6-check"] [data-fix]'), null, 6000);
      assert.deepEqual(await list(), ['master'], 'read under Lock');
      await ev(() => window.__rig.store.set('settings.performLock', false));
      await until(() => !!document.querySelector('[data-testid="v6-check"] [data-fix]'), null, 6000);
      await page.click('[data-testid="v6-check"] [data-fix="song"]');
      await until((id) => window.__rig.store.currentSong().id === id && !document.querySelector('[data-testid="v6-check"]'), w.ids[1]);

      await ev((id) => window.__rig.store.set(`songs.${id}.patch.fx.master.volume`, 0.8), w.ids[1]);
      await ev(() => window.__rig.views.v6.sidebar.open('setlist'));
      await page.click(tid('v6-sl-title'));
      await page.click(tid('v6-order-check'));
      await until(() => document.querySelector('[data-testid="v6-check-ok"]')?.hidden === false, null, 12000);
      assert.deepEqual([await page.textContent(tid('v6-check-ok')), await page.isVisible(tid('v6-check-list'))], ['Ready for Sunday.', false]);
      assert.deepEqual(await ev(() => window.__lamps()), ['ok', 'ok', 'ok']);
      // a lamp that isn't green, and the green line goes with it
      const midi = (reason) => ({ midi: { available: false, connected: false, keyboard: false, reason, inputs: [] } });
      for (const [say, at, id] of [[midi('denied'), 0, 'midi-blocked'], [{ audio: 'suspended' }, 1, 'paused'], [{ latencyMs: 60 }, 1, 'delay'], [{ ready: false }, 2, 'loading']]) {
        assert.notEqual((await ev((x) => window.__lamps(x), say))[at], 'ok', id);
        await until((x) => document.querySelector('[data-testid="v6-check-ok"]').hidden
          && !!document.querySelector(`[data-testid="v6-check-list"] [data-id="${x}"]`), id, 1500);
        await ev(() => window.__lamps());
        await until(() => !document.querySelector('[data-testid="v6-check-ok"]').hidden, null, 1500);
      }
      await page.keyboard.press('Escape');
      await until(() => !document.querySelector('.v6-share'));
    } finally {
      await ev(async (x) => {
        const { store, controller } = window.__rig;
        Object.defineProperty(controller, 'status', window.__status);
        store.set('settings.performLock', false);
        document.querySelectorAll('.v6-share').forEach((e) => e.remove());
        store.setCurrentSetlist(x.was.set);
        await controller.selectSong(x.was.song, { index: x.was.at });
        store.deleteSetlist(x.set);
        for (const id of x.ids) store.deleteSong(id);
      }, w);
    }
  });
}
