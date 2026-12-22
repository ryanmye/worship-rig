// ATTACK (2.4, D72): v6 Edit › instrument › Advanced › Fade in (slots.<i>.attack) and Edit › Effects › Room › Low cut /
// High cut (fx.reverb.lowCut / highCut). Run from run.mjs on its page, whose engine is the browser's own: it never gets
// the rows and Edit says so; with the engine marked as the 2.0 core (maxSlots) they are sent.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled}
 */
export async function attackEditTests(x) {
  const { T, page, ev, until, tid, toEdit, assert, settled } = x;
  const slide = (id, pos) => ev(([t, p]) => {
    const inp = document.querySelector(`[data-testid="${t}"] input`);
    inp.value = String(p);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }, [id, pos]);
  const text = (id) => page.textContent(tid(id));
  const spy = () => ev(() => {
    const e = window.__rig.engine;
    window.__atOrig = e.setParam;
    window.__atSent = [];
    e.setParam = function (...a) {
      window.__atSent.push([a[0], a[1]]);
      if (/attack$|Cut$/.test(a[0])) return true; // never into the web engine itself
      return window.__atOrig.apply(this, a);
    };
  });
  const sent = () => ev(() => window.__atSent.filter(([p]) => /attack$|reverb\..*Cut$/.test(p)));
  const unspy = () => ev(() => {
    window.__rig.engine.setParam = window.__atOrig;
    delete window.__rig.engine.maxSlots;
  });
  const rebase = async () => { // a fresh Revert snapshot
    await ev(() => {
      window.__rig.ctx.setView('perform');
      window.__rig.store.resetToFactory(window.__rig.store.currentSong().id);
    });
    await toEdit();
    await settled?.();
  };

  await T('ATTACK (D72): Advanced › Fade in: writes seconds, off = absent, summary, dot, 44 px; not for a synth',
    async () => {
      await toEdit();
      await rebase();
      const k = await ev(() => window.__rig.store.currentSong().patch.slots
        .findIndex((s) => s && s.instrument.type === 'sampler'));
      assert.ok(k >= 0, 'a sampled place');
      const attack = () => ev((i) => window.__rig.store.currentSong().patch.slots[i].attack, k);
      await ev((b) => window.__rig.views.edit.editState.select(b), `slot:${k}`);
      await page.click(tid('v6e-cat-adv'));
      await until(() => !!document.querySelector('[data-testid="v6e-fadein"]'));
      assert.match(await text('v6e-fadein'), /Fade in.*Off/s);
      assert.match(await text('v6e-fadein-say'), /own attack/);
      const h = await ev(() => document.querySelector('[data-testid="v6e-fadein"] input').getBoundingClientRect().height);
      assert.ok(h >= 44, `the slider is ${h} px tall`);
      assert.equal(await ev(() => document.querySelector('[data-testid="v6e-cat-adv"] .v6e-cd')?.hidden), true);
      await spy();
      try {
        await slide('v6e-fadein', 500); // half way = a quarter of 8 s
        await until((i) => window.__rig.store.currentSong().patch.slots[i].attack === 2, k);
        assert.match(await text('v6e-fadein'), /Slow.*2\.0 s/s);
        assert.match(await text('v6e-cat-adv'), /Fade in 2\.0 s/);
        await until(() => document.querySelector('[data-testid="v6e-cat-adv"] .v6e-cd')?.hidden === false);
        assert.match(await text('v6e-fadein-say'), /In this browser.*Worship Rig app/s);
        assert.deepEqual(await sent(), [], 'the web engine is never sent it');
        // the 2.0 core is; and the remote's engine (the Mac plays it) shows no browser note
        await ev(() => {
          window.__rig.engine.maxSlots = 16;
          window.__rig.engine.remote = true;
        });
        await slide('v6e-fadein', 1000);
        await until((i) => window.__rig.store.currentSong().patch.slots[i].attack === 8, k);
        assert.match(await text('v6e-fadein-say'), /Each note takes 8\.0 s/);
        await page.dblclick(`${tid('v6e-fadein')} input`);
        await until((i) => !('attack' in window.__rig.store.currentSong().patch.slots[i]), k);
        await until(() => window.__atSent.some(([p, v]) => /attack$/.test(p) && v === 0));
        const got = await sent(); // (the double click's own presses move the thumb on the way)
        assert.deepEqual([got[0], got.at(-1)], [[`slots.${k}.attack`, 8], [`slots.${k}.attack`, 0]]);
      } finally {
        await unspy();
        await ev(() => delete window.__rig.engine.remote);
      }
      await until(() => document.querySelector('[data-testid="v6e-cat-adv"] .v6e-cd')?.hidden === true);
      assert.equal(await attack(), undefined);
      // a synth keeps its own attack: no slider, and it says where to look
      await ev((i) => {
        const { store } = window.__rig;
        store.set(`songs.${store.currentSong().id}.patch.slots.${i}.instrument`, { type: 'synth', id: 'warm-pad' });
      }, k);
      await until(() => !document.querySelector('[data-testid="v6e-fadein"]')
        && /Fade-in is under Sound/.test(document.querySelector('[data-testid="v6e-fadein-say"]')?.textContent || ''));
      await rebase();
    });

  await T('ATTACK (D72): Room › Low cut / High cut: Hz with an Off end, dot, a named room takes them off, Song’s own back',
    async () => {
      const room = () => ev(() => {
        const r = window.__rig.store.currentSong().patch.fx.reverb;
        return [r.lowCut, r.highCut];
      });
      await ev(() => window.__rig.views.edit.editState.select('effects'));
      await page.click(tid('v6e-effects-cat-space'));
      await until(() => !!document.querySelector('[data-testid="v6e-fx-lowcut"]'));
      for (const id of ['v6e-fx-lowcut', 'v6e-fx-highcut']) {
        assert.match(await text(id), /Off/, id);
        const h = await ev((t) => document.querySelector(`[data-testid="${t}"] input`).getBoundingClientRect().height, id);
        assert.ok(h >= 44, `${id} is ${h} px tall`);
      }
      const dot = () => ev(() => document.querySelector('[data-testid="v6e-effects-cat-space"] .v6e-cd')?.hidden);
      const named = () => ev(() => document.querySelector('[data-preset="Space"] [aria-pressed="true"]')?.dataset.id);
      const was = await named();
      assert.equal(await dot(), true);
      assert.deepEqual(await room(), [undefined, undefined]);
      await spy();
      try {
        await slide('v6e-fx-lowcut', 600);
        await slide('v6e-fx-highcut', 500);
        await until(() => window.__rig.store.currentSong().patch.fx.reverb.highCut);
        const [lo, hi] = await room();
        assert.ok(lo > 150 && lo < 300 && hi > 2500 && hi < 4000, `${lo} ${hi}`);
        assert.match(await text('v6e-fx-lowcut'), new RegExp(`${lo} Hz`));
        assert.match(await text('v6e-fx-highcut'), /3\.\d kHz/);
        await until(() => document.querySelector('[data-testid="v6e-effects-cat-space"] .v6e-cd')?.hidden === false);
        assert.notEqual(await named(), was, 'a cut room is no named one');
        assert.match(await text('v6e-fx-cutsay'), /In this browser.*Worship Rig app/s);
        // near the end is off
        await slide('v6e-fx-lowcut', 10);
        await until(() => !('lowCut' in window.__rig.store.currentSong().patch.fx.reverb));
        assert.match(await text('v6e-fx-lowcut'), /Off/);
        assert.deepEqual(await sent(), [], 'the web engine is never sent them');
        await ev(() => { window.__rig.engine.maxSlots = 16; });
        await page.click(tid('v6e-fx-space-hall'));
        await until(() => !('highCut' in window.__rig.store.currentSong().patch.fx.reverb));
        assert.equal(await named(), 'hall');
        await until(() => window.__atSent.some(([p, v]) => p === 'fx.reverb.highCut' && v === 20000));
      } finally {
        await unspy();
      }
      await rebase();
    });
}
