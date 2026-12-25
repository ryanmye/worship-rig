// SOUNDFX (2.11, D105): v6 Edit › instrument › Effects (slots.<i>.fx1, fx2 and their knobs). Run from run.mjs on its page,
// whose engine is the browser's own: without a core that plays them the category isn't there; the test says there is one.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled}
 */
export async function soundFxEditTests(x) {
  const { T, page, ev, until, tid, toEdit, assert, settled } = x;
  const text = (id) => page.textContent(tid(id));
  const press = (id, label) => page.click(`${tid(id)} button:text-is("${label}")`);
  const shown = (id) => ev((t) => !!document.querySelector(`[data-testid="${t}"]`)?.offsetParent, id);
  const slot = () => ev(() => {
    const s = window.__rig.store.currentSong().patch.slots[0];
    return { ...Object.fromEntries(Object.entries(s).filter(([k]) => k.startsWith('fx'))), own: s.params?.rotary };
  });
  const open = async () => {
    await ev(() => window.__rig.views.edit.editState.select('slot:0'));
    await page.click(tid('v6e-cat-fx'));
    await until(() => !!document.querySelector('[data-testid="v6e-sfx"]'));
  };

  await T('SOUNDFX (D105): Effects: hidden without a core; pick, second, order, knobs, remove; the organ’s own rotary; 44 px',
    async () => {
      await ev(() => {
        window.__rig.ctx.setView('perform');
        window.__rig.store.resetToFactory(window.__rig.store.currentSong().id);
      });
      await toEdit();
      await settled?.();
      await ev(() => window.__rig.views.edit.editState.select('slot:0'));
      assert.equal(await shown('v6e-cat-fx'), false, 'the browser’s own engine has none');
      await ev(() => {
        window.__rig.ctx.engine.soundFx = true;
        window.__rig.store.set('slots.0.instrument', { type: 'organ', id: 'gospel' });
      });
      try {
        await until(() => !!document.querySelector('[data-testid="v6e-cat-fx"]')?.offsetParent);
        await open();
        assert.match(await text('v6e-cat-fx'), /None/);
        assert.equal(await shown('v6e-sfx-rotary'), false, 'nothing but what there is to pick');
        assert.match(await text('v6e-sfx-starts'), /Warm rotary/);
        // this organ turns fast by itself: the Rotary speaker goes on at that speed in its place
        await page.click(tid('v6e-sfx-add-rotary'));
        await until(() => window.__rig.store.currentSong().patch.slots[0].fx1 === 'rotary');
        assert.deepEqual(await slot(), { fx1: 'rotary', fxRotarySpeed: 1, own: 'off' });
        assert.equal(await shown('v6e-sfx-pick'), false);
        await press('v6e-fxRotarySpeed', 'Slow');
        await until(() => !('fxRotarySpeed' in window.__rig.store.currentSong().patch.slots[0]));
        await page.click(tid('v6e-sfx-more'));
        assert.equal(await shown('v6e-sfx-add-rotary'), false, 'one of each');
        await page.click(tid('v6e-sfx-add-drive'));
        await until(() => window.__rig.store.currentSong().patch.slots[0].fx2 === 'drive');
        await page.click(tid('v6e-sfx-first-drive'));
        await until(() => /Drive › Rotary/.test(document.querySelector('[data-testid="v6e-cat-fx"]').textContent));
        await ev(() => {
          const i = document.querySelector('[data-testid="v6e-fxDriveAmount"] input');
          i.value = '750'; // three quarters of the way: 0.38 (D108)
          i.dispatchEvent(new Event('input', { bubbles: true }));
          i.dispatchEvent(new Event('change', { bubbles: true }));
        });
        assert.deepEqual(await slot(), { fx1: 'drive', fx2: 'rotary', fxDriveAmount: 0.38, own: 'off' });
        assert.match(await text('v6e-fxDriveAmount'), /75%/);
        assert.equal(await ev(() => document.querySelector('[data-testid="v6e-cat-fx"] .v6e-cd').hidden), false);
        for (const [w, hgt] of [[1280, 800], [1024, 700], [820, 1180]]) {
          await page.setViewportSize({ width: w, height: hgt });
          await page.waitForTimeout(150);
          const bad = await ev(() => {
            const pane = document.querySelector('[data-testid="v6e-sfx"]');
            const small = [...pane.querySelectorAll('button, input')].filter((b) => b.offsetParent
              && b.getBoundingClientRect().height < 43.5).map((b) => b.textContent || b.type);
            const cont = document.querySelector('[data-testid="v6e-ccont"]');
            return [...small, ...(cont.scrollWidth > cont.clientWidth + 1 ? ['sideways'] : [])];
          });
          assert.deepEqual(bad, [], `${w} x ${hgt}`);
        }
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.click(tid('v6e-sfx-remove-rotary'));
        await until(() => window.__rig.store.currentSong().patch.slots[0].params.rotary === 'slow');
        await page.click(tid('v6e-sfx-remove-drive'));
        await until(() => !('fx1' in window.__rig.store.currentSong().patch.slots[0]));
        assert.deepEqual(await slot(), { fxDriveAmount: 0.38, own: 'slow' }, 'an effect keeps its knobs for next time');
        // a tremolo in time says at what tempo
        await page.click(tid('v6e-sfx-add-tremolo'));
        await until(() => !!document.querySelector('[data-testid="v6e-fxTremRate"]')?.offsetParent);
        await page.selectOption(`${tid('v6e-fxTremSync')} select`, { label: '1/8' });
        await until(() => !document.querySelector('[data-testid="v6e-fxTremRate"]').offsetParent);
        assert.equal((await slot()).fxTremSync, '1/8');
      } finally {
        await ev(() => {
          delete window.__rig.ctx.engine.soundFx;
          window.__rig.ctx.setView('perform');
          window.__rig.store.resetToFactory(window.__rig.store.currentSong().id);
        });
        await toEdit();
        await settled?.();
      }
    });

  await T('SOUNDFX (D108): what is added starts right for the sound, written out; a named start is what it says; what a song has stays',
    async () => {
      const use = (type, id, more = {}) => ev(([t, d, m]) => {
        const st = window.__rig.store;
        st.resetToFactory(st.currentSong().id);
        window.__rig.ctx.engine.soundFx = true;
        st.set('slots.0.instrument', { type: t, id: d });
        for (const [k, v] of Object.entries(m)) st.set(`slots.0.${k}`, v);
      }, [type, id, more]);
      const add = async (kind) => {
        await page.click(tid(`v6e-sfx-add-${kind}`));
        await until((k) => window.__rig.store.currentSong().patch.slots[0].fx1 === k, kind);
        const { own: _own, ...fx } = await slot();
        return fx;
      };
      const name = async (label) => {
        await press('v6e-sfx-starts', label);
        await until(() => !!window.__rig.store.currentSong().patch.slots[0].fx1);
        const { own: _own, ...fx } = await slot();
        return fx;
      };
      await toEdit();
      try {
        await use('synth', 'strings');
        await open();
        assert.equal(await shown('v6e-sfx-starts'), false, 'nothing is suggested on strings');
        assert.deepEqual(await add('ensemble'), { fx1: 'ensemble' }, 'still there to pick, as in 2.11');
        await use('sampler', 'salamander-piano');
        await open();
        assert.deepEqual(await add('compress'), { fx1: 'compress', fxCompAmount: 0.35, fxCompFeel: 'gentle' });
        await press('v6e-fxCompFeel', 'Quick');
        await until(() => !('fxCompFeel' in window.__rig.store.currentSong().patch.slots[0]));
        // a song of 2.11 with a compressor: its own, and Edit says which
        await use('sampler', 'salamander-piano', { fx1: 'compress' });
        await open();
        assert.deepEqual(await slot(), { fx1: 'compress', own: undefined });
        assert.equal(await ev(() => document.querySelector('[data-testid="v6e-fxCompFeel"] [aria-checked="true"], '
          + '[data-testid="v6e-fxCompFeel"] [aria-pressed="true"]')?.textContent), 'Quick');
        // knobs from earlier don't leak into a named start
        await use('sampler', 'clean-guitar', { fxTremSync: '1/16', fxTremRate: 11 });
        await open();
        assert.deepEqual(await name('Tremolo amp'), { fx1: 'tremolo', fxTremPan: false, fxTremDepth: 0.35 });
        await page.click(tid('v6e-fxTremPan'));
        await until(() => !('fxTremPan' in window.__rig.store.currentSong().patch.slots[0]));
        assert.deepEqual(await slot(), { fx1: 'tremolo', own: undefined }, 'side to side has its own depth');
        await page.click(tid('v6e-fxTremPan'));
        await until(() => window.__rig.store.currentSong().patch.slots[0].fxTremDepth === 0.35);
        await use('organ', 'gospel', { 'params.rotary': 'slow' });
        await open();
        assert.deepEqual(await name('Warm rotary'), { fx1: 'drive', fx2: 'rotary', fxDriveAmount: 0.05, fxDriveTone: 0.4,
          fxDriveCabinet: false, fxRotaryStrength: 0.5 });
      } finally {
        await ev(() => {
          delete window.__rig.ctx.engine.soundFx;
          window.__rig.ctx.setView('perform');
          window.__rig.store.resetToFactory(window.__rig.store.currentSong().id);
        });
        await toEdit();
        await settled?.();
      }
    });
}
