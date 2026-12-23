// OUT (D42), back in 2.10 (D101): v6 Edit › a sound › Advanced › Output and Edit › Drone › Behaviour › Output. The page's
// engine is the browser's own, which has one output: there is no row. With it marked as the 2.0 core on an interface
// the row is there, and the choice reaches setOutputs.

/** @param {object} x run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled} */
export async function outputEditTests({ T, page, ev, until, tid, toEdit, assert, settled }) {
  await T('OUT (D42): Output of a sound and of the drone: with an interface only, stored, said, sent, Main = absent',
    async () => {
      const pairs = (n) => ev((k) => {
        const e = window.__rig.engine;
        window.__outPairs = k;
        window.__outSent = window.__outSent || [];
        Object.defineProperty(e, 'outputsAvailable', { value: true, configurable: true });
        e.outputPairs = () => ({ available: true, channels: 2 * window.__outPairs, pairs: window.__outPairs,
          deviceId: 'desk' });
        e.setOutputs = (o) => window.__outSent.push(o);
        e.dispatchEvent(new CustomEvent('statechange', { detail: { state: 'running' } }));
      }, n);
      const shown = (id) => ev((s) => {
        const el = document.querySelector(s);
        return !!el && el.getClientRects().length > 0;
      }, tid(id));
      const slot = () => ev(() => window.__rig.store.currentSong().patch.slots[0]);
      await toEdit();
      await settled?.();
      await ev(() => window.__rig.views.edit.editState.select('slot:0'));
      await page.click(tid('v6e-cat-adv'));
      assert.equal(await shown('v6e-output'), false, 'the browser has one output');
      try {
        await pairs(1);
        assert.equal(await shown('v6e-output'), false, 'a headphone jack has nothing to choose');
        await pairs(3);
        await until((s) => document.querySelector(s)?.getClientRects().length > 0, tid('v6e-output'));
        const sel = `${tid('v6e-output')} select`;
        assert.deepEqual(await ev((s) => [...document.querySelector(s).options].map((o) => o.textContent), sel),
          ['Main', 'Out 3–4', 'Out 5–6']);
        assert.ok(await ev((s) => document.querySelector(s).getBoundingClientRect().height, sel) >= 44);
        await page.selectOption(sel, '2');
        assert.equal((await slot()).output, 2);
        assert.match(await page.textContent(tid('v6e-output')), /This sound plays on Out 3–4, with its own effects/);
        assert.match(await page.textContent(tid('v6e-cat-adv')), /Out 3–4/);
        await until(() => window.__outSent.at(-1)?.slots[0] === 2);
        await until(() => document.querySelector('[data-testid="v6e-cat-adv"] .v6e-cd')?.hidden === false);
        // another output, without that pair: kept, and said
        await pairs(1);
        await until((s) => /has no Out 3–4: this sound plays on Main/.test(document.querySelector(s).textContent),
          tid('v6e-output'));
        await page.selectOption(sel, '1');
        assert.equal('output' in (await slot()), false, 'Main = absent');
        await until(() => window.__outSent.at(-1)?.slots[0] === null);

        await pairs(3);
        await ev(() => window.__rig.views.edit.editState.select('drone'));
        await page.click(tid('v6e-drone-cat-behave'));
        await page.selectOption(`${tid('v6e-drone-output')} select`, '3');
        assert.equal(await ev(() => window.__rig.store.currentSong().drone.output), 3);
        await until(() => window.__outSent.at(-1)?.drone === 3);
        assert.match(await page.textContent(tid('v6e-drone-output')), /The drone plays on Out 5–6/);
        await page.selectOption(`${tid('v6e-drone-output')} select`, '1');
        assert.equal(await ev(() => 'output' in window.__rig.store.currentSong().drone), false);
      } finally {
        await ev(() => {
          const e = window.__rig.engine;
          for (const k of ['outputsAvailable', 'outputPairs', 'setOutputs']) delete e[k];
          e.dispatchEvent(new CustomEvent('statechange', { detail: { state: 'running' } }));
        });
      }
    });
}
