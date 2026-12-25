// SHARE (Rig 2.13, D110): Share setlist… and a received one, in the real app: the dialogs, the file, the share sheet's call,
// a drop, Add / Add and open, Undo, Perform lock. What is in the file and what is done with it: test/unit/v6/share-setlist.

/** @param {object} x run.mjs: {T, page, ev, until, tid, assert} */
export async function shareTests({ T, page, ev, until, tid, assert }) {
  const names = () => ev(() => window.__rig.store.songsInOrder().map((s) => s.name));
  const drop = (text, name = 'Sunday.rigset') => ev(({ text: t, name: n }) => {
    const dt = new DataTransfer();
    dt.items.add(new File([t], n));
    const e = new DragEvent('drop', { dataTransfer: dt, cancelable: true, bubbles: true });
    document.body.dispatchEvent(e);
    return e.defaultPrevented;
  }, { text, name });
  const shown = (id) => page.waitForSelector(tid(id), { timeout: 8000 });

  await T('SHARE (D110): a set out as one file and in again: what it brings, stand-ins, beside yours, Undo, PANIC on top, Lock', async () => {
    const w = await ev(() => {
      const { store, controller } = window.__rig;
      const was = { set: store.currentSetlist().id, song: store.currentSong().id, at: store.currentIndex() };
      const [a, b] = ['Share One', 'Share Two'].map((name) => store.addSong(null, { name, setlistId: null }));
      store.set(`songs.${b}.patch.slots.0.instrument`, { type: 'sampler', id: 'user:nowhere-piano' });
      store.set(`songs.${a}.notes`, 'only the pad');
      const id = store.addSetlist('Share test', [a, b], { select: true });
      window.__rig.views.v6.sidebar.open('setlist');
      return controller.selectSong(a, { index: 0 }).then(() => ({ was, a, b, id }));
    });
    try {
      await page.click(tid('v6-sl-title'));
      await page.click(tid('v6-order-share'));
      await shown('v6-share');
      assert.match(await page.textContent(tid('v6-share-behind')), /Nowhere Piano/);
      assert.equal(await ev(() => {
        const r = document.querySelector('[data-testid="v6-panic"]').getBoundingClientRect();
        return document.elementFromPoint(r.x + 9, r.y + 9).closest('button').dataset.testid;
      }), 'v6-panic', 'PANIC can be pressed');
      const dl = page.waitForEvent('download');
      await page.click(tid('v6-share-save'));
      const f = await dl;
      assert.equal(f.suggestedFilename(), 'Share test.rigset');
      const fs = await import('node:fs');
      const text = fs.readFileSync(await f.path(), 'utf8');
      await until(() => !document.querySelector('.v6-share'));

      // here already
      await drop(text);
      await shown('v6-receive');
      assert.match(await page.textContent(tid('v6-receive-say')), /already have this setlist/);
      await page.keyboard.press('Escape');
      await until(() => !document.querySelector('.v6-share'));

      // yours differs now, and the other song is gone
      await ev(({ a, b }) => {
        const { store } = window.__rig;
        store.set(`songs.${a}.tempo`, 61);
        store.deleteSong(b);
      }, w);
      const before = await names();
      assert.equal(await drop(text), true, 'the file isn’t loaded as a page');
      await shown('v6-receive');
      assert.deepEqual(await ev(() => [...document.querySelectorAll('[data-testid="v6-receive-songs"] li')].map((x) => x.dataset.how)),
        ['beside', 'new']);
      assert.match(await page.textContent(tid('v6-receive-missing')), /Nowhere Piano 1 song.*Grand Piano plays instead/);
      assert.deepEqual(await names(), before, 'nothing before Add');
      await page.click(tid('v6-receive-open'));
      await until(() => window.__rig.store.currentSetlist().name === 'Share test 2');
      assert.deepEqual((await names()).slice(-2), ['Share One (Share test)', 'Share Two']);
      await page.click('#toasts .toast-action');
      await until((id) => window.__rig.store.currentSetlist().id === id, w.id);
      assert.deepEqual(await names(), before);

      await ev(() => window.__rig.store.set('settings.performLock', true));
      await drop(text);
      await until(() => /Unlock to add a setlist/.test(document.getElementById('toasts').textContent));
      assert.equal(await ev(() => !!document.querySelector('.v6-share')), false);
    } finally {
      await ev(async (x) => {
        const { store, controller } = window.__rig;
        store.set('settings.performLock', false);
        document.querySelectorAll('.v6-share').forEach((e) => e.remove());
        store.setCurrentSetlist(x.was.set);
        await controller.selectSong(x.was.song, { index: x.was.at });
        store.deleteSetlist(x.id);
        store.deleteSong(x.a);
        store.deleteSong(x.b);
      }, w);
      await ev(() => document.querySelectorAll('#toasts .toast').forEach((e) => e.remove()));
    }
  });
}
