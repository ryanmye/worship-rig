// UIFIX (2.1.x): the 2.1.0 UI review's clear fixes at iPad sizes (UI-n ids, CONTRACT_CHANGES "UIFIX"), in this
// suite's iPad context (hasTouch / isMobile, Chromium: not WebKit, not a device). U8A_ONLY=UIFIX runs just these.

/**
 * @param {object} x  run.mjs's helpers: {T, open, boot, close, tid, assert, PORTRAIT, LANDSCAPE}
 */
export async function uifixIpadTests(x) {
  const { T, open, boot, close, assert, PORTRAIT, LANDSCAPE } = x;

  await T('UIFIX UI-19: iPad turned, five sidebar tabs (Chart on) share one row; upright, the Setlist shows whole rows',
    async () => {
      const fails = [];
      // landscape: the boot width with Chart on, the Drone (and its live dot) shown
      {
        const { context, page } = await open({ viewport: LANDSCAPE });
        try {
          await boot(page);
          await page.evaluate(() => {
            const { store, setChartView, views } = window.__rig;
            setChartView(true);
            store.set(`songs.${store.currentSong().id}.drone.on`, true);
            views.v6.sidebar.open('drone');
          });
          await page.waitForFunction(() => document.querySelectorAll('.v6-sb-tab').length === 5);
          await page.waitForTimeout(300);
          const r = await page.evaluate(() => [...document.querySelectorAll('.v6-sb-tab')].map((b) => {
            const q = b.getBoundingClientRect();
            const s = b.querySelector('span');
            return { id: b.dataset.id, top: Math.round(q.top), w: q.width, h: q.height,
              cut: s.scrollWidth > s.clientWidth + 0.5 };
          }));
          if (new Set(r.map((t) => t.top)).size !== 1) fails.push(`tabs on ${new Set(r.map((t) => t.top)).size} rows`);
          for (const t of r) {
            if (t.w < 43.5 || t.h < 43.5) fails.push(`${t.id} ${t.w}×${t.h}`);
            if (t.cut) fails.push(`${t.id}: its label is cut`);
          }
        } finally {
          await close(context);
        }
      }
      // portrait: 820 × 1180 with and without the Start here card (fresh), 768 × 1024 (short portrait)
      for (const [vp, fresh] of [[PORTRAIT, true], [PORTRAIT, false], [{ width: 768, height: 1024 }, false]]) {
        const { context, page } = await open({ viewport: vp, fresh });
        try {
          await boot(page);
          await page.evaluate(() => window.__rig.views.v6.sidebar.open('setlist'));
          await page.waitForSelector('.v6-side [data-testid="v6-slist"] .v6-sl');
          await page.waitForTimeout(300);
          const r = await page.evaluate(() => {
            const l = document.querySelector('.v6-side [data-testid="v6-slist"]');
            const b = l.getBoundingClientRect();
            const seen = [...l.children].map((c) => c.getBoundingClientRect())
              .filter((q) => q.top < b.bottom - 0.5 && q.bottom > b.top + 0.5);
            return { start: !!document.querySelector('.v6-start:not([hidden])'), h: Math.round(b.height),
              full: seen.filter((q) => q.bottom <= b.bottom + 0.5).length,
              cut: seen.filter((q) => q.bottom > b.bottom + 0.5).length,
              rows: new Set(seen.map((q) => Math.round(q.top))).size, snap: getComputedStyle(l).scrollSnapType };
          });
          const what = `${vp.width}×${vp.height}${r.start ? ' Start here' : ''}`;
          if (r.cut) fails.push(`${what}: ${r.cut} songs cut by the list's foot (${JSON.stringify(r)})`);
          if (vp === PORTRAIT && r.rows < 2) fails.push(`${what}: ${r.rows} row(s) shown (${JSON.stringify(r)})`);
          if (!/y/.test(r.snap) || !/mandatory/.test(r.snap)) fails.push(`${what}: scroll-snap ${r.snap}`);
        } finally {
          await close(context);
        }
      }
      assert.deepEqual(fails, []);
    });

  await T('UIFIX UI-20: a tap on the top bar\u2019s narrow master opens a large master slider (touch only); it sets the '
    + 'volume, Done / a tap outside close it', async () => {
    const fails = [];
    for (const [vp, ipad] of [[PORTRAIT, true], [LANDSCAPE, true], [LANDSCAPE, false]]) {
      const { context, page } = await open({ viewport: vp, ipad });
      const what = `${vp.width}×${vp.height}${ipad ? '' : ' mouse'}`;
      try {
        await boot(page);
        const small = await page.evaluate(() => document.querySelector('[data-testid="master-fader"] input')
          .getBoundingClientRect().toJSON());
        const at = { x: small.x + small.width / 2, y: small.y + small.height / 2 };
        if (ipad) await page.touchscreen.tap(at.x, at.y);
        else await page.mouse.click(at.x, at.y);
        await page.waitForTimeout(250);
        const pop = await page.evaluate(() => {
          const p = document.querySelector('[data-testid="master-pop"]');
          if (!p) return null;
          const t = p.querySelector('input').getBoundingClientRect();
          const b = p.getBoundingClientRect();
          return { w: t.width, h: t.height, inside: b.left >= 0 && b.right <= innerWidth && b.bottom <= innerHeight,
            role: p.getAttribute('role'), name: p.getAttribute('aria-label') };
        });
        if (!ipad) {
          if (pop) fails.push(`${what}: the popover opened with a mouse`);
          continue;
        }
        if (!pop) {
          fails.push(`${what}: no popover (small track ${small.width} px)`);
          continue;
        }
        if (pop.w < 200 || pop.h < 43.5 || !pop.inside || pop.role !== 'dialog' || pop.name !== 'Master volume') {
          fails.push(`${what}: ${JSON.stringify(pop)}`);
        }
        // a drag on the large slider moves the volume (relative: 100 px of its track), the small one follows
        const before = await page.evaluate(() => window.__rig.store.currentSong().patch.fx.master.volume);
        const big = await page.evaluate(() => document.querySelector('[data-testid="master-pop"] input')
          .getBoundingClientRect().toJSON());
        const cdp = await context.newCDPSession(page);
        const y = big.y + big.height / 2;
        const x0 = big.x + big.width / 2;
        const touch = (type, x) => cdp.send('Input.dispatchTouchEvent', {
          type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
        await touch('touchStart', x0);
        for (let k = 1; k <= 10; k += 1) await touch('touchMove', x0 - k * 10);
        await touch('touchEnd', x0 - 100);
        await page.waitForTimeout(150);
        const after = await page.evaluate(() => ({
          v: window.__rig.store.currentSong().patch.fx.master.volume,
          small: document.querySelector('[data-testid="master-fader"] input').value,
          big: document.querySelector('[data-testid="master-pop"] input')?.value,
        }));
        if (!(after.v < before - 1e-3)) fails.push(`${what}: volume ${before} → ${after.v}`);
        if (after.small !== after.big) fails.push(`${what}: small ${after.small} vs large ${after.big}`);
        await page.tap('[data-testid="master-pop-done"]');
        await page.waitForTimeout(150);
        if (await page.$('[data-testid="master-pop"]')) fails.push(`${what}: Done left it open`);
        await page.touchscreen.tap(at.x, at.y);
        await page.waitForSelector('[data-testid="master-pop"]');
        await page.touchscreen.tap(vp.width / 2, vp.height / 2);
        await page.waitForTimeout(150);
        if (await page.$('[data-testid="master-pop"]')) fails.push(`${what}: a tap outside left it open`);
      } finally {
        await close(context);
      }
    }
    assert.deepEqual(fails, []);
  });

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
