// SHIMMER (2.6, D77): v6 Edit › Effects › Room › Shimmer and its fifth (fx.reverb.shimmer / shimmerFifth). Run from
// run.mjs on its page, whose engine is the browser's own: it never gets the rows and Edit says so.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled}
 */
export async function shimmerEditTests({ T, page, ev, until, tid, toEdit, assert, settled }) {
  const slide = (id, pos) => ev(([t, p]) => {
    const inp = document.querySelector(`[data-testid="${t}"] input`);
    inp.value = String(p);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }, [id, pos]);
  const text = (id) => page.textContent(tid(id));
  const room = () => ev(() => ({ ...window.__rig.store.currentSong().patch.fx.reverb }));
  const named = () => ev(() => document.querySelector('[data-preset="Space"] [aria-pressed="true"]')?.dataset.id);
  const box = (sel) => ev((s) => {
    const r = document.querySelector(s)?.getBoundingClientRect();
    return r ? { w: r.width, h: r.height } : null;
  }, sel);
  const rebase = async () => { // a fresh Revert snapshot
    await ev(() => {
      window.__rig.ctx.setView('perform');
      window.__rig.store.resetToFactory(window.__rig.store.currentSong().id);
    });
    await toEdit();
    await settled?.();
  };

  await T('SHIMMER (D77): Room › Shimmer: off = absent, the fifth only with it, the browser’s note, a named room',
    async () => {
      await toEdit();
      await rebase();
      await ev(() => window.__rig.views.edit.editState.select('effects'));
      await page.click(tid('v6e-effects-cat-space'));
      await until(() => !!document.querySelector('[data-testid="v6e-fx-shimmer"]'));
      assert.match(await text('v6e-fx-shimmer'), /Shimmer.*Off/s);
      assert.match(await text('v6e-fx-shimmersay'), /octave up/);
      assert.equal('shimmer' in await room(), false);
      assert.equal((await box(tid('v6e-fx-shimmerfifth')))?.h || 0, 0, 'no fifth without shimmer');
      assert.ok((await box(`${tid('v6e-fx-shimmer')} input`)).h >= 44);
      await ev(() => {
        const e = window.__rig.engine;
        window.__shOrig = e.setParam;
        window.__shSent = [];
        e.setParam = function (...a) {
          if (!/shimmer/.test(a[0])) return window.__shOrig.apply(this, a);
          window.__shSent.push([a[0], a[1]]);
          return true;
        };
      });
      try {
        await slide('v6e-fx-shimmer', 500);
        await until(() => window.__rig.store.currentSong().patch.fx.reverb.shimmer === 0.5);
        assert.match(await text('v6e-fx-shimmer'), /Clear.*50/s);
        assert.match(await text('v6e-fx-shimmersay'), /In this browser.*Worship Rig app/s);
        assert.equal(await named(), undefined, 'a room with shimmer is the song’s own');
        assert.ok((await box(tid('v6e-fx-shimmerfifth'))).h >= 44);
        await page.click(tid('v6e-fx-shimmerfifth'));
        await until(() => window.__rig.store.currentSong().patch.fx.reverb.shimmerFifth === 1);
        assert.equal(await page.getAttribute(tid('v6e-fx-shimmerfifth'), 'aria-pressed'), 'true');
        assert.deepEqual(await ev(() => window.__shSent), [], 'the web engine is never sent them');
        await ev(() => { window.__rig.engine.maxSlots = 16; });
        await page.click(tid('v6e-fx-space-hall'));
        await until(() => !('shimmer' in window.__rig.store.currentSong().patch.fx.reverb));
        const r = await room();
        assert.equal('shimmerFifth' in r, false);
        assert.equal(await named(), 'hall');
        await until(() => window.__shSent.some(([p, v]) => p === 'fx.reverb.shimmer' && v === 0));
        await page.click(tid('v6e-fx-space-shimmer'));
        await until(() => window.__rig.store.currentSong().patch.fx.reverb.shimmer === 0.7);
        assert.equal(await named(), 'shimmer');
        assert.match(await text('v6e-effects-cat-space'), /Shimmer · octave glow/);
      } finally {
        await ev(() => {
          window.__rig.engine.setParam = window.__shOrig;
          delete window.__rig.engine.maxSlots;
        });
      }
      await rebase();
    });

  await T('SHIMMER (D77): Perform’s Room list (ten now) fits its window, the last room included', async () => {
    const size = page.viewportSize();
    try {
      for (const [width, height] of [[1024, 700], [820, 1180]]) {
        await page.setViewportSize({ width, height });
        await ev(() => window.__rig.ctx.setView('perform'));
        await page.click(tid('v6-space'));
        await until(() => !!document.querySelector('[data-testid="v6-space-pop"]'));
        const r = await ev(() => [...document.querySelectorAll('[data-testid="v6-space-pop"], .v6-spacepop .v6-room')]
          .map((e) => e.getBoundingClientRect()).map((b) => [b.left, b.top, b.right, b.bottom]));
        assert.equal(r.length, 11);
        for (const [l, t, rt, b] of r) {
          assert.ok(l >= 0 && t >= 0 && rt <= width && b <= height, `${width}x${height}: ${[l, t, rt, b]}`);
        }
        await page.keyboard.press('Escape');
        await until(() => !document.querySelector('[data-testid="v6-space-pop"]'));
      }
    } finally {
      await page.setViewportSize(size);
      await toEdit();
    }
  });
}
