// DESIGN-E (2.1.x): the UI review's design calls on the v6 Perform (CONTRACT_CHANGES "DESIGN-E"): UI-26 an OFF strip
// is dimmed with its OFF tag, never struck through; UI-9 Quick's Touch says it is this device's keyboard, which
// sounds follow; UI-8 the wheel picker points at Edit › Song. (UI-14, Save snapshot's fold: dialogs.tests.mjs.)
// Run from run.mjs on its page; UI6_ONLY=DESIGN-E runs just these.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, setSlots, assert}
 */
export async function designETests(x) {
  const { T, page, ev, until, tid, setSlots, assert } = x;
  const toPerform = async () => {
    await ev(() => window.__rig.ctx.closeSettings?.());
    await ev(() => window.__rig.ctx.setView('perform'));
    await until(() => document.body.dataset.view === 'perform');
  };

  await T('DESIGN-E UI-26: an OFF strip’s tile and level are dimmed with the OFF tag, never struck through',
    async () => {
      await toPerform();
      await setSlots(3);
      const sid = await ev(() => window.__rig.store.currentSong().id);
      try {
        await ev((id) => window.__rig.store.set(`songs.${id}.patch.slots.1.muted`, true), sid);
        await until(() => document.querySelector('[data-testid="v6-on-1"]')?.classList.contains('off'));
        const r = await ev(() => {
          const t = document.querySelector('[data-testid="v6-on-1"]');
          const deco = (e) => (e ? getComputedStyle(e).textDecorationLine : 'none');
          const fv = document.querySelector('[data-testid="v6-strip-1"] .fader-value');
          return { state: t.querySelector('.ot-state').textContent, name: deco(t.querySelector('.ot-name')),
            sub: deco(t.querySelector('.ot-sub')), level: deco(fv) };
        });
        assert.deepEqual(r, { state: 'OFF', name: 'none', sub: 'none', level: 'none' });
      } finally {
        await ev((id) => window.__rig.store.set(`songs.${id}.patch.slots.1.muted`, false), sid);
      }
    });

  await T('DESIGN-E UI-9: Quick’s Touch says it is your keyboard’s, which the sounds follow', async () => {
    await toPerform();
    await page.click(tid('v6-quick'));
    await until(() => !!document.querySelector('[data-testid="quick-touch-scope"]'));
    assert.equal(await page.textContent(tid('quick-touch-scope')), 'your keyboard · sounds follow it');
    assert.match(await ev(() => document.querySelector('[data-testid="quick-touch-scope"]').closest('.qs-lbl').title),
      /Follow keyboard/);
    await page.keyboard.press('Escape');
    await until(() => document.querySelector('[data-testid="v6-quick"]').getAttribute('aria-expanded') === 'false');
  });

  await T('DESIGN-E UI-8: the wheel picker says the rest is in Edit › Song', async () => {
    await toPerform();
    await page.click(tid('v6-wheel-target'));
    await until(() => !!document.querySelector('[data-testid="v6-wheel-pop"]'));
    assert.match(await ev(() => document.querySelector('[data-testid="v6-wheel-pop"] .v6-whint').textContent),
      /Edit › Song › Wheels & pedal/);
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6-wheel-pop"]'));
  });
}
