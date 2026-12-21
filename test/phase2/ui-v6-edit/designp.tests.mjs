// DESIGN-P (2.1.x): Ryan's picks from the 2.1.0 UI review on the v6 Edit (UI-n ids, CONTRACT_CHANGES "DESIGN-P").
// Run from run.mjs on its page; UI6E_ONLY=DESIGNP runs just these.
//   UI-2  no "Empty · choose a sound" tabs: an empty place has no tab unless it is the one selected (+ Add); + Add
//         fills the hidden place after the last instrument; a song switch moves off an empty place.
//   UI-4  Effects' reverb category and choices say "Room" ("Small room" for the old Room preset).

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled}
 */
export async function designpEditTests(x) {
  const { T, page, ev, until, tid, toEdit, assert, settled } = x;
  /** Select the library song made from factory:<slug>, reset to its factory sound. */
  const factory = async (slug) => {
    const id = await ev((s) => {
      const { store, controller } = window.__rig;
      const k = Object.keys(store.get().songs).find((i) => store.get().songs[i].factoryId === `factory:${s}`);
      store.resetToFactory(k);
      controller.selectSong(k);
      return k;
    }, slug);
    assert.ok(id, `a library song from factory:${slug}`);
    await until((k) => window.__rig.store.currentSong()?.id === k, id);
    await settled();
    return id;
  };
  const shownTabs = () => ev(() => [...document.querySelectorAll('[data-testid="v6e-rtablist"] .v6e-rt')]
    .filter((t) => t.getClientRects().length).map((t) => t.dataset.block));
  const selected = () => ev(() => window.__rig.views.edit.editState.selected);

  await T('DESIGNP UI-2: no "Empty · choose a sound" tabs; + Add fills the hidden place; a switch leaves an empty one',
    async () => {
      const id = await factory('sunday-pad-piano');
      await toEdit();
      await ev(() => window.__rig.views.edit.editState.select('slot:0'));
      await until(() => document.querySelector('[data-testid="v6e-tab-slot-0"]')?.getAttribute('aria-selected')
        === 'true');
      assert.deepEqual(await shownTabs(), ['slot:0', 'slot:1', 'drone', 'effects', 'master']);
      assert.doesNotMatch(await ev(() => document.querySelector('[data-testid="v6e-rtablist"]').innerText),
        /Empty|choose a sound/);
      // + Add: place 2 (hidden until now) is selected and shows as the new tab; no place is added
      await page.click(tid('v6e-add'));
      await until(() => window.__rig.views.edit.editState.selected === 'slot:2');
      assert.deepEqual(await shownTabs(), ['slot:0', 'slot:1', 'slot:2', 'drone', 'effects', 'master']);
      assert.equal(await ev((k) => window.__rig.store.get().songs[k].patch.slots.length, id), 4, 'no 5th place');
      // (+ Add opens the sound chooser on it; leave it without choosing)
      if (await page.isVisible(tid('v6e-ch-cancel'))) await page.click(tid('v6e-ch-cancel'));
      // leaving it unfilled: its tab goes again
      await page.click(tid('v6e-tab-slot-0'));
      await until(() => !document.querySelector('[data-testid="v6e-tab-slot-2"]').getClientRects().length);
      // Prayer Wash's first place is empty: arriving on slot:0 moves to its pad (slot:1)
      await factory('prayer-wash');
      await until(() => window.__rig.views.edit.editState.selected === 'slot:1');
      assert.deepEqual(await shownTabs(), ['slot:1', 'drone', 'effects', 'master']);
      await factory('sunday-pad-piano');
      assert.equal(await selected(), 'slot:1', 'a filled place stays selected across songs');
    });

  await T('DESIGNP UI-4: Edit › Effects names the reverb "Room" (the old Room preset is "Small room")', async () => {
    await factory('sunday-pad-piano');
    await toEdit();
    await ev(() => window.__rig.views.edit.editState.select('effects'));
    await page.waitForSelector(tid('v6e-effects-cat-space'), { timeout: 10000 });
    assert.match(await page.textContent(tid('v6e-effects-cat-space')), /^Room/);
    await page.click(tid('v6e-effects-cat-space'));
    await until(() => document.querySelector('[data-testid="v6e-effects-ccont"]')?.dataset.cat === 'space');
    assert.equal(await page.textContent(`${tid('v6e-fx-space-room')} b`), 'Small room');
    assert.equal(await page.getAttribute('[data-preset="Space"]', 'aria-label'), 'Room choices');
    const words = await ev(() => document.querySelector('[data-testid="v6e-panel"]').innerText);
    assert.doesNotMatch(words, /\bSpace\b/, 'no "Space" left in Effects');
  });
}
