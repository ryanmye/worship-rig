// KBD (D42): v6 Edit › Range › Played from (views/edit/layer-input.js). Run from run.mjs on its page (the v6 Edit is
// on, the web engine: Chrome). In Chrome there is no row at all; with an engine that routes by source
// (`engine.noteSources`, the 2.0 core) the row appears under the octave and writes slots.<i>.keyboard / channel.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled}
 */
export async function kbdEditTests(x) {
  const { T, page, ev, until, tid, toEdit, assert, settled } = x;
  const choose = async (cat) => {
    await page.click(tid(`v6e-cat-${cat}`));
    await until((c) => document.querySelector('[data-testid="v6e-ccont"]')?.dataset.cat === c, cat);
  };
  await T('KBD (D42): Range › Played from: none in Chrome; with noteSources Keyboard / Channel write the slot',
    async () => {
      await toEdit();
      await settled?.();
      // an instrument's page (an earlier test may have left the drone or effects on screen)
      const k = await ev(() => window.__rig.store.currentSong().patch.slots.findIndex(Boolean));
      await ev((b) => window.__rig.views.edit.editState.select(b), `slot:${k}`);
      await until(() => !!document.querySelector('[data-testid="v6e-inst"]'));
      await choose('range');
      assert.equal(await ev(() => document.querySelectorAll('[data-testid^="v6e-from-"]').length), 0, 'Chrome: none');
      try {
        await ev(() => {
          window.__rig.engine.noteSources = true;
        });
        await until(() => !!document.querySelector('[data-testid^="v6e-from-"]'), null, 8000);
        const row = await ev(() => document.querySelector('[data-testid^="v6e-from-"]').dataset.testid);
        const slot = Number(row.replace('v6e-from-', ''));
        assert.ok(Number.isInteger(slot) && slot >= 0, `row for slot ${slot}`);
        // under the octave row of the Range pane
        assert.ok(await ev((r) => document.querySelector(`[data-testid="${r}"]`).previousElementSibling
          ?.classList.contains('v6e-oct'), row));
        const sel = (f) => `[data-testid="${row}"] [data-kbd-field="${f}"]`;
        await page.selectOption(sel('channel'), '9');
        await until((k) => window.__rig.store.currentSong().patch.slots[k]?.channel === 9, slot);
        const id = await ev(() => window.__rig.store.currentSong().id);
        await ev(([s, k]) => window.__rig.store.set(`songs.${s}.patch.slots.${k}.keyboard`, 'Imaginary Keys'),
          [id, slot]);
        await until((r) => document.querySelector(`[data-testid="${r}"]`).classList.contains('warn'), row);
        assert.match(await page.textContent(`[data-testid="${row}"] .v6e-from-note`), /isn’t connected/);
        // the Range row's changed dot counts Played from
        await until(() => document.querySelector('[data-testid="v6e-cat-range"] .v6e-cd')?.hidden === false);
        await page.selectOption(sel('keyboard'), '');
        await page.selectOption(sel('channel'), '');
        await until((k) => {
          const sl = window.__rig.store.currentSong().patch.slots[k];
          return sl && !('keyboard' in sl) && !('channel' in sl);
        }, slot);
      } finally {
        await ev(() => {
          delete window.__rig.engine.noteSources;
        });
      }
    });
}
