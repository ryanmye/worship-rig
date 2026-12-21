// UIFIX (2.1.x): the 2.1.0 UI review's clear fixes at iPad sizes (UI-n ids, CONTRACT_CHANGES "UIFIX"), in this
// suite's iPad context (hasTouch / isMobile, Chromium: not WebKit, not a device). U8A_ONLY=UIFIX runs just these.

/**
 * @param {object} x  run.mjs's helpers: {T, open, boot, close, tid, assert, PORTRAIT, LANDSCAPE}
 */
export async function uifixIpadTests(x) {
  const { T, open, boot, close, assert, PORTRAIT } = x;

  await T('UIFIX UI-18: iPad portrait Edit: the BPM pill holds its Tap (44 px, inside the pill)', async () => {
    const { context, page } = await open({ viewport: PORTRAIT });
    try {
      await boot(page);
      await page.evaluate(() => window.__rig.ctx.setView('edit'));
      await page.waitForFunction(() => !!document.querySelector('#view-edit .ev2-song-bpmchip .ev2-song-tap'));
      const r = await page.evaluate(() => {
        const t = document.querySelector('#view-edit .ev2-song-bpmchip .ev2-song-tap').getBoundingClientRect();
        const c = document.querySelector('#view-edit .ev2-song-bpmchip').getBoundingClientRect();
        return { h: Math.round(t.height), inside: t.top >= c.top - 0.5 && t.bottom <= c.bottom + 0.5 };
      });
      assert.deepEqual(r, { h: 44, inside: true });
    } finally {
      await close(context);
    }
  });
}
