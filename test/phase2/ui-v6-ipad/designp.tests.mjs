// DESIGN-P (2.1.x): Ryan's UI review picks at iPad sizes (UI-n ids, CONTRACT_CHANGES "DESIGN-P"), in this suite's
// iPad context (hasTouch / isMobile, Chromium: not WebKit, not a device). U8A_ONLY=DESIGNP runs just these.
//   UI-15  one Quick: the left column's. Upright with the chart on the stage that column is gone, so the top bar's
//          Quick is the way to the sheet there (and only there).
//   UI-27  the song bar's BPM + Tap fit the upright song bar; the chord readout is not on screen at rest.
//   UI-5   the Key popover (Band hears and You play key rows) fits both ways without a scroll, 44 px keys.

/**
 * @param {object} x  run.mjs's helpers: {T, open, boot, close, tid, assert, PORTRAIT, LANDSCAPE}
 */
export async function designpIpadTests(x) {
  const { T, open, boot, close, tid, assert, PORTRAIT, LANDSCAPE } = x;
  const shown = (page, sel) => page.evaluate((s) => !!document.querySelector(s)?.getClientRects().length, sel);

  await T('DESIGNP UI-15: one Quick on iPad: the left column’s; upright with the chart on the stage, the top bar’s',
    async () => {
      for (const vp of [LANDSCAPE, PORTRAIT]) {
        const { context, page } = await open({ viewport: vp });
        try {
          await boot(page);
          const tag = `${vp.width}×${vp.height}`;
          assert.equal(await shown(page, '#btn-quick'), false, `${tag}: no top-bar Quick`);
          assert.equal(await shown(page, tid('v6-quick')), true, `${tag}: the left column's Quick`);
          await page.tap(tid('v6-quick'));
          await page.waitForFunction(() => window.__rig.views.v6.quickOpen === true);
          await page.tap(tid('v6-quick'));
          await page.waitForFunction(() => window.__rig.views.v6.quickOpen === false);
          if (vp === PORTRAIT) {
            // the chart up on the stage: the wheel column gives way, the top bar's Quick comes back and opens it
            // (the chart's view loads on first use: the Chart module)
            await page.evaluate(() => window.__rig.views.v6.sidebar.open('chart'));
            await page.waitForFunction(() => !!window.__rig.views.chart, null, { timeout: 20000 });
            await page.evaluate(() => window.__rig.views.chart.setPlacement('stage'));
            await page.waitForSelector('.v6-board.v6-chart-on');
            assert.equal(await shown(page, tid('v6-quick')), false, 'the column is gone');
            assert.equal(await shown(page, '#btn-quick'), true, 'the top bar’s Quick is back');
            await page.tap('#btn-quick');
            await page.waitForFunction(() => window.__rig.views.v6.quickOpen === true);
            assert.equal(await page.evaluate(() => document.querySelector('.qs').classList.contains('from-top')), true);
            await page.tap('#btn-quick');
            await page.waitForFunction(() => window.__rig.views.v6.quickOpen === false);
            // openQuick() (the keyboard's Quick) anchors to the button on screen
            await page.evaluate(() => window.__rig.views.v6.openQuick());
            await page.waitForFunction(() => window.__rig.views.v6.quickOpen === true);
            assert.equal(await page.evaluate(() => document.querySelector('.qs').classList.contains('from-top')), true);
            await page.evaluate(() => window.__rig.views.v6.closeQuick());
            await page.evaluate(() => window.__rig.views.chart.closeStage());
            await page.waitForSelector('.v6-board:not(.v6-chart-on)');
            assert.equal(await shown(page, '#btn-quick'), false, 'off the stage: hidden again');
          }
        } finally {
          await close(context);
        }
      }
    });

  await T('DESIGNP UI-27: upright, BPM + Tap sit in the song bar and fit; no chord readout at rest', async () => {
    const { context, page } = await open({ viewport: PORTRAIT });
    try {
      await boot(page);
      const r = await page.evaluate(() => {
        const q = (s) => document.querySelector(s)?.getBoundingClientRect();
        const bar = q('[data-testid="v6-songbar"]');
        const t = q('[data-testid="v6-tempo"]');
        const tap = q('[data-testid="v6-bpm-tap"]');
        return {
          inBar: t.top >= bar.top - 1 && t.bottom <= bar.bottom + 1,
          fits: t.right <= document.documentElement.clientWidth,
          tapSize: tap.width >= 43.5 && tap.height >= 43.5,
          chord: !!document.querySelector('.v6-songbar .v6-chord')?.getClientRects().length,
        };
      });
      assert.deepEqual(r, { inBar: true, fits: true, tapSize: true, chord: false });
    } finally {
      await close(context);
    }
  });

  await T('DESIGNP UI-5: the Key popover (Band hears, You play) fits upright and turned, no scroll, 44 px keys',
    async () => {
      for (const vp of [PORTRAIT, LANDSCAPE]) {
        const { context, page } = await open({ viewport: vp });
        try {
          await boot(page);
          await page.tap(tid('v6-key'));
          await page.waitForSelector(tid('v6-sing'));
          const r = await page.evaluate(() => {
            const p = document.querySelector('[data-testid="v6-sing"]');
            const b = p.getBoundingClientRect();
            const keys = [...p.querySelectorAll('.key-btn')].map((k) => k.getBoundingClientRect());
            return { rows: p.querySelectorAll('.v6-key-row .key-grid').length, keys: keys.length,
              inside: b.top >= 0 && b.left >= 0 && b.bottom <= innerHeight && b.right <= innerWidth,
              scroll: p.scrollHeight > p.clientHeight + 1,
              small: keys.filter((k) => k.width < 43.5 || k.height < 43.5).length };
          });
          assert.deepEqual(r, { rows: 2, keys: 24, inside: true, scroll: false, small: 0 }, `${vp.width}×${vp.height}`);
        } finally {
          await close(context);
        }
      }
    });
}
