// LEVELS (Rig 2.13, D112): "Even out this set…" in the real app: not offered without a core that measures; the dialog, its
// words, Apply on one song, Apply all, Undo, stopped by playing, 44 px. The answers are the test's; the sums: shell even-out.

/** @param {object} x run.mjs: {T, page, ev, until, tid, assert} */
export async function evenOutTests({ T, page, ev, until, tid, assert }) {
  const text = (id) => page.textContent(tid(id));
  const vols = (ids) => ev((l) => l.map((id) => window.__rig.store.getSong(id).patch.fx.master.volume), ids);
  await T('LEVELS (D112): even out a set: offered only where it can be measured, nothing before Apply, one song, all, Undo', async () => {
    const w = await ev(() => {
      const { store, controller } = window.__rig;
      const was = { set: store.currentSetlist()?.id, song: store.currentSong().id };
      const ids = ['Even One', 'Even Two', 'Even Three'].map((name) => store.addSong(null, { name, setlistId: null }));
      const id = store.addSetlist('Even test', ids, { select: true });
      window.__rig.ctx.setView('perform');
      window.__rig.views.v6.sidebar.open('setlist');
      return controller.selectSong(ids[0], { index: 0 }).then(() => ({ was, ids, id }));
    });
    try {
      await page.click(tid('v6-sl-title'));
      await until(() => !!document.querySelector('[data-testid="v6-order-share"]'));
      assert.equal(await ev(() => !!document.querySelector('[data-testid="v6-order-even"]')), false);
      await page.keyboard.press('Escape');
      await ev((ids) => {
        const e = window.__rig.ctx.engine;
        const answers = [-18, -14, -23];
        window.__even = { hold: true, n: 0 };
        e.measuresLoudness = true;
        e.stopLoudness = () => {};
        e.songLoudness = async () => {
          const k = window.__even.n;
          window.__even.n += 1;
          while (window.__even.hold && k === 1) await new Promise((r) => setTimeout(r, 20));
          return { lufs: answers[k % ids.length], peak: -12 };
        };
      }, w.ids);
      const before = await vols(w.ids);
      await page.click(tid('v6-sl-title'));
      await page.click(tid('v6-order-even'));
      await until(() => /1 of 3/.test(document.querySelector('[data-testid="v6-even-say"]')?.textContent || ''));
      assert.equal(await page.isDisabled(tid('v6-even-all')), true);
      await ev(() => {
        window.__even.hold = false;
      });
      await until(() => /2 of 3 songs would change/.test(document.querySelector('[data-testid="v6-even-say"]').textContent));
      const said = await text('v6-even-songs');
      assert.match(said, /Even One\s*fine as it is/);
      assert.match(said, /4\.0 dB quieter/);
      assert.match(said, /5\.0 dB louder/);
      assert.deepEqual(await vols(w.ids), before, 'nothing before Apply');
      const small = await ev(() => [...document.querySelectorAll('[data-testid="v6-even"] button')]
        .filter((b) => b.offsetParent && b.getBoundingClientRect().height < 43.5).map((b) => b.textContent));
      assert.deepEqual(small, []);
      await page.click(tid(`v6-even-one-${w.ids[1]}`));
      await until(() => /quieter: done/.test(document.querySelector('[data-testid="v6-even-songs"]').textContent));
      const mid = await vols(w.ids);
      assert.ok(mid[1] < before[1] && mid[2] === before[2]);
      await page.click(tid('v6-even-all'));
      await until(() => !document.querySelector('.v6-even'));
      const after = await vols(w.ids);
      assert.ok(after[0] === before[0] && after[2] > before[2]);
      await page.click('#toasts .toast-action');
      await until(([ids, v]) => ids.every((id, k) => window.__rig.store.getSong(id).patch.fx.master.volume === v[k]), [w.ids, before]);

      // a key stops it; it goes on where it was
      await ev(() => {
        Object.assign(window.__even, { hold: true, n: 0 });
      });
      await page.click(tid('v6-sl-title'));
      await page.click(tid('v6-order-even'));
      await until(() => /1 of 3/.test(document.querySelector('[data-testid="v6-even-say"]')?.textContent || ''));
      await ev(() => window.__rig.ctx.engine.dispatchEvent(new CustomEvent('notes', { detail: { held: new Set([60]) } })));
      await until(() => /you are playing/.test(document.querySelector('[data-testid="v6-even-say"]').textContent));
      assert.equal(await page.isVisible(tid('v6-even-again')), true);
      await page.keyboard.press('Escape');
      await until(() => !document.querySelector('.v6-even'));
      assert.deepEqual(await vols(w.ids), before);
    } finally {
      await ev((x) => {
        const { store, controller, ctx } = window.__rig;
        for (const k of ['measuresLoudness', 'stopLoudness', 'songLoudness']) delete ctx.engine[k];
        window.__even = null;
        store.deleteSetlist(x.id);
        if (x.was.set) store.setCurrentSetlist(x.was.set);
        return controller.selectSong(x.was.song).then(() => x.ids.forEach((id) => store.deleteSong(id)));
      }, w);
    }
  });
}
