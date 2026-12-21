// UIFIX (2.1.x): the 2.1.0 UI review's clear fixes on the v6 Edit (UI-n ids, CONTRACT_CHANGES "UIFIX"). Run from
// run.mjs on its page; UI6E_ONLY=UIFIX runs just these.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled}
 */
export async function uifixEditTests(x) {
  const { T, page, ev, until, toEdit, assert } = x;

  await T('UIFIX UI-16: Factory… / Library… float over the Edit view (the setlist keeps its rows); one “Backup & '
    + 'files”', async () => {
    await toEdit();
    const vp = page.viewportSize();
    await page.setViewportSize({ width: 1440, height: 900 });
    try {
      const L = '#view-edit .ev2-list';
      await until((s) => !!document.querySelector(`${s} [data-add="factory"]`), L);
      const listH = () => ev((s) => Math.round(document.querySelector(`${s} .ev2-list-songs`).getBoundingClientRect()
        .height), L);
      const h0 = await listH();
      for (const kind of ['factory', 'library']) {
        await page.click(`${L} [data-add="${kind}"]`);
        await until(({ s, k }) => !document.querySelector(`${s} [data-browser="${k}"]`).hidden, { s: L, k: kind });
        const r = await ev(({ s, k }) => {
          const box = document.querySelector(`${s} [data-browser="${k}"]`);
          const b = box.getBoundingClientRect();
          const col = document.querySelector(s).getBoundingClientRect();
          const add = document.querySelector(`${s} .ev2-list-add`).getBoundingClientRect();
          return { pos: getComputedStyle(box).position, wider: b.width > col.width, above: b.bottom <= add.top + 1,
            inside: b.top >= 0 && b.left >= 0 && b.right <= innerWidth };
        }, { s: L, k: kind });
        assert.deepEqual(r, { pos: 'fixed', wider: true, above: true, inside: true }, kind);
        assert.equal(await listH(), h0, `${kind}: the setlist is not squeezed`);
        // a tap outside closes it, as a popover
        await page.mouse.click(900, 450);
        await until(({ s, k }) => document.querySelector(`${s} [data-browser="${k}"]`).hidden, { s: L, k: kind });
      }
      assert.deepEqual(await ev((s) => {
        const d = document.querySelector(`${s} details[data-sec="list-file"]`);
        return [d.querySelector('.ev2-sec-title').textContent, d.querySelector('.ev2-sec-sum').textContent];
      }, L), ['Backup & files', '']);
    } finally {
      await page.setViewportSize(vp);
    }
  });
}
