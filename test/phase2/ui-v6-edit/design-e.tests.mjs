// DESIGN-E (2.1.x): four design calls from the 2.1.0 UI review on the v6 Edit (CONTRACT_CHANGES "DESIGN-E"):
//   UI-8   Wheels & pedal is in Edit › Song (not Master); its last line is never cut; {focus:'wheels'} lands there;
//   UI-9   each instrument's Touch: Follow keyboard / Softer / Harder / Fixed (+ Custom only when set or asked for),
//          "Your keyboard: Normal · change in Settings"; the stored values keep their meaning;
//   UI-26  choices of ≤ 5 are segmented buttons (Timing, Voices, pedal curve, pitch-bend wheel), longer lists stay
//          dropdowns; they fit (wrap) in narrow panes; "off" is dimmed + an OFF tag, never struck through.
// Run from run.mjs on its page; UI6E_ONLY=DESIGN-E runs just these.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled, writesOf}
 */
export async function designEEditTests(x) {
  const { T, page, ev, until, tid, toEdit, assert, writesOf } = x;
  const select = (b, o) => ev(([id, opts]) => window.__rig.views.edit.editState.select(id, opts || {}), [b, o]);
  const setSong = (pairs) => ev((p) => {
    const { store } = window.__rig;
    const id = store.currentSong().id;
    for (const [k, v] of p) store.set(`songs.${id}.${k}`, v);
  }, pairs);
  const freshBaseline = async () => {
    await ev(() => window.__rig.ctx.setView('perform'));
    await until(() => document.body.dataset.view === 'perform');
    await toEdit();
  };
  const W = '[data-testid="v6e-song-wheels"]';
  const atSize = async (w, hgt, fn) => {
    const vp = page.viewportSize();
    await page.setViewportSize({ width: w, height: hgt });
    try {
      await fn();
    } finally {
      await page.setViewportSize(vp);
    }
  };

  await T('DESIGN-E UI-8: Wheels & pedal is in Edit › Song, not Master; an old {master, focus:wheels} lands there',
    async () => {
      await toEdit();
      await select('master');
      await until(() => !!document.querySelector('[data-testid="v6e-master-cnav"]'));
      const cats = await ev(() => [...document.querySelectorAll('[data-testid="v6e-master-cnav"] .v6e-cn')]
        .map((b) => b.dataset.cat));
      assert.deepEqual(cats.includes('wheels'), false, cats.join());
      assert.equal(await ev(() => !!document.querySelector('[data-route="modWheel"]')), false);
      await atSize(1440, 900, async () => {
        await select('master', { focus: 'wheels' });
        await until(() => window.__rig.views.edit.editState.selected === 'song'
          && !!document.querySelector('[data-testid="v6e-song-wheels"]'));
        // in sight and focused (scrolled to it inside the Song panel's body)
        await until((w) => {
          const s = document.querySelector(w);
          const b = s.closest('.ev2-body').getBoundingClientRect();
          return s.getBoundingClientRect().top >= b.top - 1 && s.getBoundingClientRect().top < b.bottom
            && s.contains(document.activeElement);
        }, W);
      });
      const binds = await ev((w) => [...document.querySelectorAll(`${w} [data-bind]`)].map((e) => e.dataset.bind)
        .sort(), W);
      for (const b of ['song.patch.modWheel.target', 'song.patch.expression.target', 'song.patch.volume.target',
        'song.patch.bend.mode', 'song.patch.swell.seconds', 'song.patch.expression.curve']) {
        assert.ok(binds.includes(b), `${b} in ${binds.join()}`);
      }
      // real writes through the panel ctx
      const w1 = await writesOf(() => page.selectOption(`${tid('v6e-wheels-modWheel-target')} select`, 'drone.gain'));
      assert.deepEqual(w1, ['song.patch.modWheel.target']);
      const w2 = await writesOf(() => page.click(`${tid('v6e-wheels-curve')} .seg[data-value="log"]`));
      assert.deepEqual(w2, ['song.patch.expression.curve']);
    });

  await T('DESIGN-E UI-8: Wheels & pedal has its own dot (Master’s tab no longer counts the wheels); the target '
    + 'lists follow the instruments', async () => {
    await toEdit();
    await freshBaseline();
    await select('song', { focus: 'wheels' });
    await until((w) => !!document.querySelector(w), W);
    assert.equal(await ev((w) => document.querySelector(`${w} .ev2-cap .ev2-cdi`).hidden, W), true);
    await setSong([['patch.swell.seconds', 30]]);
    await until((w) => document.querySelector(`${w} .ev2-cap .ev2-cdi`).hidden === false, W);
    assert.equal(await ev(() => document.querySelector('.v6e-rt[data-block="master"] .v6e-rt-cd').hidden), true,
      'the Master tab does not dot for a wheels change');
    // an instrument change renames its target option (UIA: by instrument)
    const before = await ev(() => document.querySelector('[data-testid="v6e-wheels-modWheel-target"] option')
      .textContent);
    await ev(() => {
      const { store } = window.__rig;
      const id = store.currentSong().id;
      store.set(`songs.${id}.patch.slots.0.instrument`, { type: 'synth', id: 'sub-bass' });
    });
    await until((b) => document.querySelector('[data-testid="v6e-wheels-modWheel-target"] option').textContent !== b,
      before);
    assert.match(await ev(() => document.querySelector('[data-testid="v6e-wheels-modWheel-target"] option')
      .textContent), / level$/);
  });

  await T('2.4: the Wheels & pedal dot goes when Perform takes a fresh baseline, though nothing else in the song '
    + 'changed', async () => {
    await toEdit();
    await freshBaseline();
    await select('song', { focus: 'wheels' });
    const hidden = () => ev((w) => document.querySelector(`${w} .ev2-cap .ev2-cdi`).hidden, W);
    await until((w) => document.querySelector(`${w} .ev2-cap .ev2-cdi`)?.hidden === true, W);
    // a path outside shared/song-diff.js DIFF_WATCH: `changes` says nothing about it
    const to = await ev(() => (window.__rig.store.currentSong().patch.bend?.range === 5 ? 7 : 5));
    await setSong([['patch.bend.range', to]]);
    await until((w) => document.querySelector(`${w} .ev2-cap .ev2-cdi`).hidden === false, W);
    await freshBaseline();
    await until((w) => document.querySelector(`${w} .ev2-cap .ev2-cdi`).hidden === true, W, 3000);
    assert.equal(await hidden(), true);
  });

  await T('DESIGN-E UI-8: the Song panel scrolls to Wheels & pedal with a foot fade, and its last line is never cut '
    + '(1440×900, 1024×700, iPad portrait)', async () => {
    await toEdit();
    for (const [w, hgt] of [[1440, 900], [1024, 700], [820, 1180]]) {
      await atSize(w, hgt, async () => {
        await select('song');
        await until(() => !!document.querySelector('.v6e-song .ev2-body'));
        await page.waitForTimeout(150);
        const r = await ev(() => {
          const b = document.querySelector('.v6e-song .ev2-body');
          b.scrollTop = 0;
          b.dispatchEvent(new Event('scroll'));
          return { over: b.scrollHeight > b.clientHeight + 2, more: b.hasAttribute('data-more') };
        });
        if (r.over) assert.equal(r.more, true, `${w}: data-more while it goes on below`);
        const end = await ev(async () => {
          const b = document.querySelector('.v6e-song .ev2-body');
          b.scrollTop = b.scrollHeight;
          b.dispatchEvent(new Event('scroll'));
          await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
          const foot = document.querySelector('.v6e-wheels-foot').getBoundingClientRect();
          const box = b.getBoundingClientRect();
          return { more: b.hasAttribute('data-more'), cut: foot.bottom > box.bottom + 0.5, sideways:
            b.scrollWidth > b.clientWidth + 1 };
        });
        assert.deepEqual(end, { more: false, cut: false, sideways: false }, `${w}×${hgt}`);
      });
    }
  });

  await T('DESIGN-E UI-9: Touch is Follow keyboard / Softer / Harder / Fixed over the same stored values; Custom only '
    + 'when set or asked for', async () => {
    await toEdit();
    await setSong([['patch.slots.0.velocityCurve', 'normal']]);
    await select('slot:0');
    await until(() => !!document.querySelector('[data-testid="v6e-cat-touch"]'));
    await page.click(tid('v6e-cat-touch'));
    await until(() => document.querySelector('[data-testid="v6e-ccont"]')?.dataset.cat === 'touch');
    const segs = () => ev(() => [...document.querySelectorAll('.v6e-touch .segmented .seg')]
      .map((b) => [b.dataset.value, b.textContent, b.getAttribute('aria-checked')]));
    assert.deepEqual(await segs(), [['normal', 'Follow keyboard', 'true'], ['soft', 'Softer', 'false'],
      ['hard', 'Harder', 'false'], ['fixed', 'Fixed', 'false']]);
    assert.equal(await page.textContent('[data-testid="v6e-cat-touch"] small'), 'Follow keyboard');
    for (const [v, word] of [['soft', 'Softer'], ['hard', 'Harder'], ['fixed', 'Fixed'], ['normal',
      'Follow keyboard']]) {
      const w = await writesOf(() => page.click(`.v6e-touch .segmented .seg[data-value="${v}"]`));
      assert.deepEqual(w, ['slots.0.velocityCurve']);
      assert.equal(await ev(() => window.__rig.store.currentSong().patch.slots[0].velocityCurve), v);
      await until((wd) => document.querySelector('[data-testid="v6e-cat-touch"] small').textContent.startsWith(wd),
        word);
    }
    // Custom curve… → 'custom' (the old "Own"): a fifth button, pressed, and its sliders
    assert.equal(await ev(() => document.querySelector('[data-testid="v6e-touch-custom"]').hidden), false);
    await page.click(tid('v6e-touch-custom'));
    await until(() => window.__rig.store.currentSong().patch.slots[0].velocityCurve === 'custom');
    await until(() => document.querySelectorAll('.v6e-touch .segmented .seg').length === 5);
    assert.deepEqual((await segs())[4], ['custom', 'Custom', 'true']);
    assert.equal(await ev(() => document.querySelector('.v6e-own').hidden), false);
    assert.equal(await ev(() => document.querySelector('[data-testid="v6e-touch-custom"]').hidden), true);
    await page.click('.v6e-touch .segmented .seg[data-value="normal"]');
    await until(() => document.querySelectorAll('.v6e-touch .segmented .seg').length === 4);
  });

  await T('DESIGN-E UI-9: “Your keyboard: Normal · change in Settings” follows the device’s Touch and opens '
    + 'Settings › Keyboards & MIDI', async () => {
    await toEdit();
    await select('slot:0');
    await until(() => !!document.querySelector('[data-testid="v6e-cat-touch"]'));
    await page.click(tid('v6e-cat-touch'));
    await until(() => !!document.querySelector('[data-testid="v6e-touch-kb"]'));
    const sens0 = await ev(() => window.__rig.store.get().settings.velocitySens);
    try {
      await ev(() => window.__rig.store.set('settings.velocitySens', 'normal'));
      await until(() => document.querySelector('[data-testid="v6e-touch-kbword"]').textContent === 'Normal');
      assert.match(await page.textContent(tid('v6e-touch-kb')), /^Your keyboard: Normal · change in Settings$/);
      await ev(() => window.__rig.store.set('settings.velocitySens', 'hard'));
      await until(() => document.querySelector('[data-testid="v6e-touch-kbword"]').textContent === 'Heavy');
      await page.click(tid('v6e-touch-settings'));
      await until(() => document.body.classList.contains('settings-open'));
      await until(() => {
        const sec = document.querySelector('#view-settings [data-section="midi"]');
        return !!sec && sec.getClientRects().length > 0;
      });
    } finally {
      await ev(() => window.__rig.ctx.closeSettings?.());
      await ev((v) => window.__rig.store.set('settings.velocitySens', v), sens0);
      await until(() => !document.body.classList.contains('settings-open'));
    }
  });

  await T('DESIGN-E UI-26: ≤ 5 options are segmented buttons (Timing, Voices, pedal curve, pitch-bend), longer lists '
    + 'stay dropdowns; they write the same addresses', async () => {
    await toEdit();
    await select('effects');
    await until(() => !!document.querySelector('[data-testid="v6e-effects-cat-echo"]'));
    await page.click(tid('v6e-effects-cat-echo'));
    await until(() => !!document.querySelector('[data-testid="v6e-fx-sync"]'));
    assert.equal(await ev(() => document.querySelector('[data-testid="v6e-fx-sync"] select')), null);
    assert.deepEqual(await ev(() => [...document.querySelectorAll('[data-testid="v6e-fx-sync"] .seg')]
      .map((b) => b.dataset.value)), ['off', '1/4', '1/8d', '1/8']);
    const w1 = await writesOf(() => page.click('[data-testid="v6e-fx-sync"] .seg[data-value="1/8"]'));
    assert.deepEqual(w1, ['fx.delay.sync']);
    await page.click('[data-testid="v6e-fx-sync"] .seg[data-value="off"]');
    await select('slot:0');
    await until(() => !!document.querySelector('[data-testid="v6e-cat-adv"]'));
    await page.click(tid('v6e-cat-adv'));
    await until(() => !!document.querySelector('[data-testid="v6e-voices"]'));
    assert.equal(await ev(() => document.querySelector('[data-testid="v6e-voices"] select')), null);
    const w2 = await writesOf(() => page.click('[data-testid="v6e-voices"] .seg[data-value="lowest"]'));
    assert.deepEqual(w2, ['slots.0.mono']);
    await page.click('[data-testid="v6e-voices"] .seg[data-value="off"]');
    // no small native dropdown is left in the instrument panel (an instrument's own ≤ 5 choice included); keyboards and
    // outputs have names of the player's own, any length
    const small = await ev(() => [...document.querySelectorAll('[data-testid="v6e-inst"] select')]
      .filter((s) => s.options.length <= 5 && !s.closest('.v6e-from, .v6e-out')).map((s) => s.getAttribute('aria-label')));
    assert.deepEqual(small, []);
    await select('song', { focus: 'wheels' });
    await until((w) => !!document.querySelector(`${w} [data-testid="v6e-wheels-bend"] .seg`), W);
    const kinds = await ev((w) => Object.fromEntries([...document.querySelectorAll(`${w} .v6e-choice`)]
      .map((c) => [c.dataset.testid, c.querySelector('select') ? 'select' : 'seg'])), W);
    assert.deepEqual(kinds, { 'v6e-wheels-modWheel-target': 'select', 'v6e-wheels-expression-target': 'select',
      'v6e-wheels-curve': 'seg', 'v6e-wheels-volume-target': 'select', 'v6e-wheels-bend': 'seg' });
  });

  await T('DESIGN-E UI-26: segmented buttons fit (wrap) at 1440×900, 1024×700, iPad portrait and a 700 px window; '
    + '44 px tall', async () => {
    await toEdit();
    const views = [['song', null, 'wheels'], ['effects', 'echo'], ['slot:0', 'adv']];
    for (const [w, hgt] of [[1440, 900], [1024, 700], [820, 1180], [700, 900]]) {
      await atSize(w, hgt, async () => {
        for (const [b, c, focus] of views) {
          await select(b, focus ? { focus } : {});
          if (c) {
            const id = b === 'effects' ? `v6e-effects-cat-${c}` : `v6e-cat-${c}`;
            await until((t) => !!document.querySelector(`[data-testid="${t}"]`), id);
            await page.click(tid(id));
          }
          await until(() => document.querySelectorAll('.v6e-seg').length > 0);
          await page.waitForTimeout(120);
          const bad = await ev(() => {
            const out = [];
            for (const s of document.querySelectorAll('.v6e-seg')) {
              const box = s.closest('.v6e-choice').parentElement.getBoundingClientRect();
              const r = s.getBoundingClientRect();
              if (r.right > box.right + 1 || r.left < box.left - 1) out.push(`out ${s.getAttribute('aria-label')}`);
              for (const btn of s.querySelectorAll('.seg')) {
                const q = btn.getBoundingClientRect();
                if (q.height < 44) out.push(`short ${btn.textContent} ${q.height}`);
                if (btn.scrollWidth > btn.clientWidth + 1) out.push(`cut ${btn.textContent}`);
              }
            }
            return out;
          });
          assert.deepEqual(bad, [], `${b} at ${w}×${hgt}`);
        }
      });
    }
  });

  await T('DESIGN-E UI-26: an off tab is dimmed with an OFF tag, never struck through (Drone, a muted instrument)',
    async () => {
      await toEdit();
      const mode0 = await ev(() => window.__rig.store.currentSong().drone.mode);
      try {
        await setSong([['drone.mode', 'off'], ['patch.slots.1.muted', true]]);
        await until(() => document.querySelector('.v6e-rt[data-block="drone"]').classList.contains('off')
          && document.querySelector('.v6e-rt[data-block="slot:1"]').classList.contains('off'));
        const r = await ev(() => ['drone', 'slot:1'].map((id) => {
          const t = document.querySelector(`.v6e-rt[data-block="${id}"]`);
          return { deco: getComputedStyle(t.querySelector('.v6e-rt-name')).textDecorationLine,
            tag: t.querySelector('.v6e-rt-sub .v6e-rt-off')?.textContent || null,
            sub: t.querySelector('.v6e-rt-sub').textContent };
        }));
        for (const x of r) {
          assert.equal(x.deco, 'none');
          assert.equal(x.tag, 'OFF');
          assert.doesNotMatch(x.sub, /off$/, 'the word is the tag, not said twice');
        }
        await setSong([['patch.slots.1.muted', false]]);
        await until(() => !document.querySelector('.v6e-rt[data-block="slot:1"] .v6e-rt-off'));
      } finally {
        await setSong([['drone.mode', mode0]]);
      }
    });
}
