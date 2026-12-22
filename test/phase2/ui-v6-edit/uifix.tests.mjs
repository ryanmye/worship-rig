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

  await T('UIFIX UI-17: the light themes’ word-slider thumbs have a dark rim (Sanctuary Day, Daylight Day)',
    async () => {
      await toEdit();
      await ev(() => window.__rig.views.edit.editState.select('slot:0'));
      await page.click('[data-testid="v6e-cat-sound"]');
      await until(() => !!document.querySelector('#view-edit [data-testid="v6e-ccont"] .ev2-ws-input'));
      const theme0 = await ev(() => window.__rig.store.get().settings.theme);
      /**
       * The darkest pixel on a row through the middle of the second word slider's thumb (Warmth), right of its centre,
       * against the unfilled track's own luminance a little right of the thumb.
       */
      const rimContrast = async () => {
        const g = await ev(() => {
          const i = document.querySelectorAll('#view-edit [data-testid="v6e-ccont"] .ev2-ws-input')[1];
          const r = i.getBoundingClientRect();
          const p = (Number(i.value) - Number(i.min)) / ((Number(i.max) - Number(i.min)) || 1);
          const cx = r.left + 12 + p * (r.width - 24);
          return { x: Math.round(cx - 24), y: Math.round(r.top + r.height / 2), w: 48 };
        });
        const png = await page.screenshot({ clip: { x: g.x, y: g.y, width: g.w, height: 1 } });
        return ev(async (b64) => {
          const img = new Image();
          img.src = `data:image/png;base64,${b64}`;
          await img.decode();
          const c = document.createElement('canvas');
          c.width = img.width;
          c.height = img.height;
          const cx = c.getContext('2d');
          cx.drawImage(img, 0, 0);
          const d = cx.getImageData(0, 0, img.width, 1).data;
          const lum = [];
          for (let k = 0; k < d.length; k += 4) lum.push((0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]) / 255);
          // the right half: thumb → its right edge → the unfilled track (the left of it may be the coloured fill)
          return { track: lum[lum.length - 1], min: Math.min(...lum.slice(lum.length / 2, -2)) };
        }, png.toString('base64'));
      };
      try {
        for (const theme of ['sanctuary-day', 'daylight-day']) {
          await ev((t) => window.__rig.store.set('settings.theme', t), theme);
          await until((t) => document.documentElement.dataset.theme === t, theme);
          await page.waitForTimeout(150);
          const r = await rimContrast();
          // a rim: some pixel well under the pale track (no rim: the shadow only, about 0.9 of it)
          assert.ok(r.min < r.track * 0.75, `${theme}: ${JSON.stringify(r)}`);
        }
      } finally {
        await ev((t) => window.__rig.store.set('settings.theme', t), theme0);
      }
    });

  // DESIGN-E UI-8: Wheels & pedal moved to Edit › Song (its scroll cue: design-e.tests.mjs); Master › Tape is the
  // pane that goes on below at 1440 × 900 now
  await T('UIFIX UI-18: a pane that goes on below fades at its foot (Master › Tape), not when scrolled to '
    + 'the end', async () => {
    await toEdit();
    const vp = page.viewportSize();
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await ev(() => window.__rig.views.edit.editState.select('master'));
      await until(() => !!document.querySelector('[data-testid="v6e-master-cat-tape"]'));
      await page.click('[data-testid="v6e-master-cat-tape"]');
      const C = '[data-testid="v6e-master-ccont"]';
      await until((c) => document.querySelector(c)?.dataset.cat === 'tape', C);
      await page.waitForTimeout(100);
      const st = await ev((c) => {
        const e = document.querySelector(c);
        return { over: e.scrollHeight > e.clientHeight + 2, more: e.hasAttribute('data-more'),
          mask: getComputedStyle(e).maskImage || getComputedStyle(e).webkitMaskImage };
      }, C);
      assert.equal(st.over, true, 'the pane overflows at 1440×900');
      assert.equal(st.more, true);
      assert.match(st.mask, /gradient/);
      await ev((c) => {
        const e = document.querySelector(c);
        e.scrollTop = e.scrollHeight;
        e.dispatchEvent(new Event('scroll'));
      }, C);
      await until((c) => !document.querySelector(c).hasAttribute('data-more'), C);
    } finally {
      await page.setViewportSize(vp);
    }
  });

  await T('UIFIX UI-24: Edit’s Range says “lowest C” / “top G” (and reads them back), Advanced has no “In Sound: '
    + 'Release (τ) …” line', async () => {
    await toEdit();
    await ev(() => {
      const { store } = window.__rig;
      const id = store.currentSong().id;
      store.set(`songs.${id}.patch.slots.0.lowNote`, 0);
      store.set(`songs.${id}.patch.slots.0.highNote`, 127);
      window.__rig.views.edit.editState.select('slot:0');
    });
    const choose = async (cat) => {
      await page.click(`[data-testid="v6e-cat-${cat}"]`);
      await until((c) => document.querySelector('[data-testid="v6e-ccont"]')?.dataset.cat === c, cat);
    };
    await choose('range');
    const fields = () => ev(() => ['lowNote', 'highNote'].map((f) => {
      const i = document.querySelector(`[data-testid="v6e-${f}"]`);
      return { v: i.value, cut: i.scrollWidth > i.clientWidth + 1 };
    }));
    assert.deepEqual(await fields(), [{ v: 'lowest C', cut: false }, { v: 'top G', cut: false }]);
    const typeIn = async (f, text) => {
      await page.fill(`[data-testid="v6e-${f}"]`, text);
      await page.press(`[data-testid="v6e-${f}"]`, 'Enter');
    };
    await typeIn('lowNote', 'C3');
    await until(() => window.__rig.store.currentSong().patch.slots[0].lowNote === 48);
    await typeIn('lowNote', 'lowest c');
    await until(() => window.__rig.store.currentSong().patch.slots[0].lowNote === 0);
    assert.equal((await fields())[0].v, 'lowest C');
    await choose('adv');
    const text = await ev(() => document.querySelector('[data-testid="v6e-ccont"]').textContent);
    assert.doesNotMatch(text, /In Sound:|τ/);
  });

  await T('2.3: every drop-down list draws its own closed box (WebKit’s menu button ignores min-height: 22 px in the '
    + 'Mac app), with its arrow, in a theme that repaints fields too', async () => {
    await toEdit();
    const was = await ev(() => window.__rig.store.get().settings.theme);
    try {
      for (const theme of [was, 'daylight']) {
        await ev((t) => window.__rig.store.set('settings.theme', t), theme);
        await ev(() => window.__rig.views.edit.editState.select('song'));
        await until(() => !!document.querySelector('.v6-edit select'));
        const bad = await ev(() => [...document.querySelectorAll(':is(.v6, .v6-st) select')]
          .filter((s) => !s.closest('.eqk') && s.getClientRects().length)
          .map((s) => {
            const c = getComputedStyle(s);
            return { id: s.dataset.testid || s.className, look: c.appearance, h: Math.round(s.offsetHeight),
              arrow: s.matches('.ev2-list-select') || c.backgroundImage.includes('gradient') };
          })
          .filter((x) => x.look !== 'none' || x.h < 34 || !x.arrow));
        assert.deepEqual(bad, [], String(theme));
      }
    } finally {
      await ev((t) => window.__rig.store.set('settings.theme', t), was);
    }
  });
}
