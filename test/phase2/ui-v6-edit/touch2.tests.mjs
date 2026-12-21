// TOUCH2 (D48): v6 Edit › Touch › Fixed's own value ("Plays at", views/edit/layer-input.js layerFixed). Run from
// run.mjs on its page (the v6 Edit is on). The row exists only while the layer's Touch is Fixed; it writes
// slots.<i>.fixedVelocity (100 = absent), the controller sends the layer as the flat 'custom' curve, the Touch
// category's summary shows the value and its changed dot counts it.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled}
 */
export async function touch2EditTests(x) {
  const { T, page, ev, until, tid, toEdit, assert, settled } = x;
  const choose = async (cat) => {
    await page.click(tid(`v6e-cat-${cat}`));
    await until((c) => document.querySelector('[data-testid="v6e-ccont"]')?.dataset.cat === c, cat);
  };
  await T('TOUCH2 (D48): Touch › Fixed shows Plays at; it writes fixedVelocity and the engine gets the flat curve',
    async () => {
      await toEdit();
      await settled?.();
      const k = await ev(() => window.__rig.store.currentSong().patch.slots.findIndex(Boolean));
      await ev((b) => window.__rig.views.edit.editState.select(b), `slot:${k}`);
      await until(() => !!document.querySelector('[data-testid="v6e-inst"]'));
      await choose('touch');
      const was = await ev((i) => window.__rig.store.currentSong().patch.slots[i].velocityCurve || 'normal', k);
      const sel = `[data-testid="fixed-velocity-${k}"]`;
      if (was === 'fixed') {
        await page.click('[data-testid="v6e-ccont"] .segmented button[data-value="normal"]'); // UI-9: Follow keyboard
      }
      await until((s) => !document.querySelector(s), sel);
      assert.equal(await ev(() => document.querySelectorAll('.layer-fixed').length), 0, 'none unless Fixed');
      const sent = [];
      await ev(() => {
        const e = window.__rig.engine;
        window.__t2orig = e.setParam;
        window.__t2sent = [];
        e.setParam = function (...a) {
          window.__t2sent.push([a[0], a[1]]);
          return window.__t2orig.apply(this, a);
        };
      });
      try {
        await page.click('[data-testid="v6e-ccont"] .segmented button >> text=Fixed');
        await until((s) => !!document.querySelector(s), sel);
        // under the Touch choices, at 100 (the default)
        assert.match(await page.textContent('.v6e-touch .layer-fixed'), /Plays at.*100 of 127/s);
        await ev((s) => {
          const inp = document.querySelector(s);
          // wordSlider positions: 1..127 maps onto its track; set by value through the slider's own scale
          inp.value = String(Math.round(((70 - 1) / 126) * Number(inp.max)));
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.dispatchEvent(new Event('change', { bubbles: true }));
        }, sel);
        await until((i) => Number.isInteger(window.__rig.store.currentSong().patch.slots[i].fixedVelocity), k);
        const fv = await ev((i) => window.__rig.store.currentSong().patch.slots[i].fixedVelocity, k);
        assert.ok(fv >= 68 && fv <= 72, `about 70: ${fv}`);
        assert.match(await page.textContent(tid('v6e-cat-touch')), new RegExp(`Fixed · ${fv}`));
        await until(() => document.querySelector('[data-testid="v6e-cat-touch"] .v6e-cd')?.hidden === false);
        sent.push(...await ev(() => window.__t2sent));
        const mine = sent.filter(([p]) => p.startsWith(`slots.${k}.`));
        const val = Object.fromEntries(mine);
        assert.equal(val[`slots.${k}.velocityCurve`], 'custom', JSON.stringify(mine));
        assert.ok(Math.abs(val[`slots.${k}.touch.min`] - fv / 127) < 1e-12);
        assert.ok(Math.abs(val[`slots.${k}.touch.max`] - fv / 127) < 1e-12);
        // double click = back to 100: stored as absent, the engine's own 'fixed' again
        await page.dblclick(sel);
        await until((i) => !('fixedVelocity' in window.__rig.store.currentSong().patch.slots[i]), k);
        await until((i) => window.__t2sent.some(([p, v]) => p === `slots.${i}.velocityCurve` && v === 'fixed'), k);
        // leaving Fixed removes the row
        await page.click('[data-testid="v6e-ccont"] .segmented button[data-value="normal"]'); // UI-9: Follow keyboard
        await until((s) => !document.querySelector(s), sel);
      } finally {
        await ev(() => {
          window.__rig.engine.setParam = window.__t2orig;
        });
      }
      if (was !== 'normal') {
        const id = await ev(() => window.__rig.store.currentSong().id);
        await ev(([s, i, v]) => window.__rig.store.set(`songs.${s}.patch.slots.${i}.velocityCurve`, v), [id, k, was]);
      }
    });
}
