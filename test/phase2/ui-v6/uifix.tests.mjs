// UIFIX (2.1.x): the 2.1.0 UI review's clear fixes on the v6 Perform (UI-n ids, CONTRACT_CHANGES "UIFIX"). Run from
// run.mjs on its page; UI6_ONLY=UIFIX runs just these.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, song, settled, setSlots, assert, armPanics}
 */
export async function uifixTests(x) {
  const { T, page, ev, until, tid, setSlots, assert } = x;
  const toPerform = async () => {
    await ev(() => window.__rig.ctx.closeSettings?.());
    await ev(() => window.__rig.ctx.setView('perform'));
    await until(() => document.body.dataset.view === 'perform' && !document.body.classList.contains('settings-open'));
  };
  const openLearn = async () => {
    await ev(() => window.__rig.ctx.openSettings({ section: 'midilearn' }));
    await until(() => document.body.classList.contains('settings-open')
      && !!document.querySelector('#view-settings tr[data-control="nextScene"]'));
  };
  const learnRow = (id) => ev((k) => document.querySelector(`#view-settings tr[data-control="${k}"] th`)
    ?.textContent || null, id);

  await T('UIFIX UI-3: one name, “snapshot”: Quick sheet, Edit › Song, MIDI Learn, the unnamed chip', async () => {
    await toPerform();
    await setSlots(2);
    // the Quick sheet's This song row
    await ev(() => window.__rig.views.v6.openQuick());
    await until(() => window.__rig.views.v6.quickOpen && !document.querySelector('[data-testid="quick-scenes"]')
      ?.hidden);
    const cap = await ev(() => document.querySelector('[data-testid="quick-scenes"] .qs-scenes-cap').textContent);
    assert.equal(cap, 'Save as snapshot');
    const titles = await ev(() => [...document.querySelectorAll('[data-testid="quick-scenes"] button')]
      .map((b) => b.title).join(' | '));
    assert.ok(/snapshot 1/.test(titles) && !/scene/i.test(titles), titles);
    await ev(() => window.__rig.views.v6.closeQuick());
    // Edit › Song: the section is "Snapshots", "No snapshots yet."
    await ev(() => window.__rig.ctx.setView('edit', { block: 'song' }));
    await until(() => !!document.querySelector('#view-edit [data-sec="song-scenes"]'));
    const sec = await ev(() => document.querySelector('#view-edit [data-sec="song-scenes"]').textContent);
    assert.match(sec, /^Snapshots/);
    assert.ok(!/scene/i.test(sec), sec);
    await toPerform();
    // Settings › MIDI Learn rows
    await openLearn();
    assert.deepEqual([await learnRow('nextScene'), await learnRow('prevScene')],
      ['Next snapshot', 'Previous snapshot']);
    await toPerform();
  });

  await T('UIFIX UI-10: MIDI Learn names the levels by place and the song’s instrument, never Keys / Pad / Extra / '
    + 'Bass', async () => {
    await toPerform();
    await setSlots(3);
    const names = await ev(() => [0, 1, 2].map((i) => document.querySelector(`[data-testid="v6-name-${i}"]`)
      .textContent));
    await openLearn();
    const rows = await ev(() => [...document.querySelectorAll(
      '#view-settings .st-learn-table tr[data-control^="slots."]')].map((tr) => tr.querySelector('th').textContent));
    assert.equal(rows[0], `Instrument 1 level (now ${names[0]})`);
    assert.equal(rows[1], `Instrument 2 level (now ${names[1]})`);
    assert.ok(rows.every((r) => !/^(Keys|Pad|Extra|Bass) level/.test(r)), rows.join());
    assert.equal(await ev(() => document.querySelector('#view-settings tr[data-control="slots.1.gain"] .st-learn')
      .getAttribute('aria-label')), `Learn Instrument 2 level (now ${names[1]})`);
    // the row follows a change of instrument at that place
    await ev(() => {
      const { store } = window.__rig;
      store.set(`songs.${store.currentSong().id}.patch.slots.1.instrument`, { type: 'organ', id: 'church' });
    });
    await until(() => /^Instrument 2 level \(now (?!.*Pad)/.test(document.querySelector(
      '#view-settings tr[data-control="slots.1.gain"] th').textContent));
    await toPerform();
    await setSlots(3);
  });

  await T('UIFIX UI-6: the Space picker’s first row is “Song’s own · as saved”, lit while it plays, and puts the '
    + 'saved room back', async () => {
    await toPerform();
    const room = () => ev(() => {
      const fx = window.__rig.store.currentSong().patch.fx.reverb;
      return { size: fx.size, damp: fx.damp, predelay: fx.predelay, returnGain: fx.returnGain };
    });
    const saved = await ev(() => {
      const b = window.__rig.ctx.getBaseline().patch.fx.reverb;
      return { size: b.size, damp: b.damp, predelay: b.predelay, returnGain: b.returnGain };
    });
    const openPop = async () => {
      await page.click('.v6-spc');
      await until(() => !!document.querySelector('[data-testid="v6-space-pop"] [data-testid="v6-room-own"]'));
    };
    await openPop();
    const first = await ev(() => document.querySelector('[data-testid="v6-space-pop"] .v6-rooms').firstElementChild
      .dataset.testid);
    assert.equal(first, 'v6-room-own', 'the first row');
    const own0 = await ev(() => {
      const b = document.querySelector('[data-testid="v6-room-own"]');
      return { on: b.getAttribute('aria-pressed'), text: b.textContent };
    });
    assert.equal(own0.on, 'true', 'lit: the song plays its own room');
    assert.match(own0.text,
      /^Song’s ownas saved \((Small|Medium|Large|Huge|Dry|Room|Stage|Hall|Cathedral|Ambient Wash)\)$/);
    // Hall: Song's own goes dark, Hall lights
    const target = saved.size > 0.6 && saved.size < 0.7 ? 'room' : 'hall';
    await page.click(`[data-testid="v6-room-${target}"]`);
    await until(() => !document.querySelector('[data-testid="v6-space-pop"]'));
    assert.notDeepEqual(await room(), saved);
    await openPop();
    assert.deepEqual(await ev((t) => [
      document.querySelector('[data-testid="v6-room-own"]').getAttribute('aria-pressed'),
      document.querySelector(`[data-testid="v6-room-${t}"]`).getAttribute('aria-pressed'),
    ], target), ['false', 'true']);
    // Song's own: the saved room is back, lit again
    await page.click('[data-testid="v6-room-own"]');
    await until(() => !document.querySelector('[data-testid="v6-space-pop"]'));
    assert.deepEqual(await room(), saved);
    await openPop();
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-room-own"]').getAttribute('aria-pressed')),
      'true');
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6-space-pop"]'));
  });

  await T('UIFIX UI-8: the wheel caption opens a small picker over Perform (mod wheel, expression, swell time); '
    + 'Lock freezes it', async () => {
    await toPerform();
    await setSlots(3);
    const sid = await ev(() => window.__rig.store.currentSong().id);
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-wheel-target"]')?.tagName), 'BUTTON');
    await page.click('[data-testid="v6-wheel-target"]');
    await until(() => !!document.querySelector('#view-perform [data-testid="v6-wheel-pop"]'));
    assert.equal(await ev(() => document.body.dataset.view), 'perform');
    // inside the window
    const r = await ev(() => {
      const b = document.querySelector('[data-testid="v6-wheel-pop"]').getBoundingClientRect();
      return { top: b.top, bottom: b.bottom, h: innerHeight };
    });
    assert.ok(r.top >= 0 && r.bottom <= r.h, JSON.stringify(r));
    // the options name the song's instruments (D15); picking one writes the song's wheel target
    const opts = await ev(() => [...document.querySelectorAll('[data-testid="v6-wheel-modWheel"] option')]
      .map((o) => [o.value, o.textContent]));
    const name1 = await ev(() => document.querySelector('[data-testid="v6-name-1"]').textContent);
    assert.deepEqual(opts.find(([v]) => v === 'slots.1.gain'), ['slots.1.gain', `${name1} level`]);
    await page.selectOption('[data-testid="v6-wheel-modWheel"]', 'drone.gain');
    await until((id) => window.__rig.store.getSong(id).patch.modWheel.target === 'drone.gain', sid);
    await until(() => /Drone/.test(document.querySelector('[data-testid="v6-wheel"] .wheel-target').textContent));
    await page.selectOption('[data-testid="v6-wheel-expression"]', 'slots.1.gain');
    await until((id) => window.__rig.store.getSong(id).patch.expression.target === 'slots.1.gain', sid);
    // swell time
    await ev(() => {
      const s = document.querySelector('[data-testid="v6-wheel-swell"]');
      s.value = '1000';
      s.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await until((id) => window.__rig.store.getSong(id).patch.swell.seconds === 60, sid);
    // Esc closes it (no panic), still Perform
    await x.armPanics();
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6-wheel-pop"]'));
    assert.deepEqual(await ev(() => [document.body.dataset.view, window.__panics]), ['perform', 0]);
    // Lock: the caption is frozen, as Edit is
    await ev(() => window.__rig.store.set('settings.performLock', true));
    await until(() => document.querySelector('[data-testid="v6-wheel-target"]').disabled);
    await ev(() => window.__rig.store.set('settings.performLock', false));
    await until(() => !document.querySelector('[data-testid="v6-wheel-target"]').disabled);
    // put the song back
    await ev(() => window.__rig.views.v6.revert());
  });

  await T('UIFIX UI-12: the Click module sets Count-in and Level itself; no tempo reads “No tempo yet”, '
    + 'not struck through', async () => {
    await toPerform();
    const id = await ev(() => window.__rig.store.currentSong().id);
    const tempo0 = await ev(() => window.__rig.store.currentSong().tempo);
    const click0 = await ev(() => JSON.parse(JSON.stringify(window.__rig.store.get().settings.click || null)));
    await ev(() => window.__rig.views.v6.sidebar.open('metronome'));
    await until(() => !!document.querySelector('[data-testid="v6-click-countin-1"]'));
    // count-in
    await page.click('[data-testid="v6-click-countin-2"]');
    await until(() => window.__rig.store.get().settings.click?.countIn === 2);
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-click-countin-2"]')
      .getAttribute('aria-pressed')), 'true');
    await page.click('[data-testid="v6-click-countin-0"]');
    await until(() => !(window.__rig.store.get().settings.click?.countIn > 0));
    // level
    await ev(() => {
      const r = document.querySelector('[data-testid="v6-click-level"]');
      r.value = '300';
      r.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await until(() => window.__rig.store.get().settings.click?.level === 0.3);
    assert.match(await ev(() => document.querySelector('.v6-mt-lvv').textContent), /^30%$/);
    assert.equal(await ev(() => document.body.dataset.view), 'perform', 'no trip to Edit');
    // Lock: this Mac's click settings are frozen (as Quick › This Mac)
    await ev(() => window.__rig.store.set('settings.performLock', true));
    await until(() => document.querySelector('[data-testid="v6-click-level"]').disabled
      && document.querySelector('[data-testid="v6-click-countin-1"]').disabled);
    await ev(() => window.__rig.store.set('settings.performLock', false));
    // no tempo: plain words, no strikethrough
    await ev((sid) => window.__rig.store.set(`songs.${sid}.tempo`, null), id);
    await until(() => document.querySelector('[data-testid="v6-click-bpm"]').textContent === '—');
    const t = await ev(() => {
      const tile = document.querySelector('[data-testid="v6-click-on"]');
      const sub = tile.querySelector('.ot-sub');
      return { sub: sub.textContent, deco: [tile.querySelector('.ot-name'), sub]
        .map((e) => getComputedStyle(e).textDecorationLine) };
    });
    assert.deepEqual(t, { sub: 'No tempo yet', deco: ['none', 'none'] });
    await ev(({ sid, t0, c0 }) => {
      const { store } = window.__rig;
      store.set(`songs.${sid}.tempo`, t0);
      store.set('settings.click', c0 || {});
    }, { sid: id, t0: tempo0, c0: click0 });
  });

  await T('UIFIX UI-13: toasts sit over the keyboard, never over the Setlist’s GO / Up next, the sidebar tabs, PANIC '
    + 'or Lock (Mac, iPad landscape and portrait sizes)', async () => {
    await toPerform();
    const vp = page.viewportSize();
    try {
      for (const [w, hgt] of [[1440, 900], [1180, 820], [820, 1180]]) {
        await page.setViewportSize({ width: w, height: hgt });
        await ev(() => window.__rig.views.v6.sidebar.open('setlist'));
        await until(() => !!document.querySelector('[data-testid="v6-go"]'));
        await ev(() => {
          const t = window.__rig.ui.toast;
          t('UIFIX toast one, a message long enough to wrap onto a second line here', 'warn', { ms: 20000 });
          t('UIFIX toast two', 'info', { ms: 20000 });
        });
        await page.waitForTimeout(250);
        const r = await ev(() => {
          const box = (el) => {
            const b = el.getBoundingClientRect();
            return { l: b.left, t: b.top, r: b.right, b: b.bottom };
          };
          const hit = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
          const toasts = [...document.querySelectorAll('#toasts .toast:not(.leaving)')].map(box);
          const keep = ['[data-testid="v6-go"]', '[data-testid="v6-panic"]', '.v6-bottom .hold-btn',
            '[data-testid="v6-sb-tab-setlist"]', '[data-testid="v6-sb-tab-drone"]']
            .flatMap((s) => [...document.querySelectorAll(`#view-perform ${s}`)])
            .filter((e) => e.getClientRects().length).map((e) => [e.dataset.testid || e.className, box(e)]);
          const keys = box(document.querySelector('#view-perform .v6-bottom .v6-keys'));
          return {
            n: toasts.length,
            covers: keep.filter(([, b]) => toasts.some((t) => hit(t, b))).map(([n]) => n),
            overKeys: toasts.every((t) => t.l >= keys.l && t.r <= keys.r) && toasts.at(-1).b <= keys.b,
          };
        });
        assert.deepEqual(r, { n: 2, covers: [], overKeys: true }, `${w}×${hgt}`);
        await ev(x.clearToasts);
      }
    } finally {
      await page.setViewportSize(vp);
    }
  });

  await T('UIFIX UI-18: the chart editor’s placeholder fits its box; Studio’s “ready” words fit the 1440 px top bar',
    async () => {
      await toPerform();
      const vp = page.viewportSize();
      const theme0 = await ev(() => window.__rig.store.get().settings.theme);
      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        const chart0 = await ev(() => !!window.__rig.views.chart);
        await ev(() => window.__rig.setChartView(true));
        await until(() => !!window.__rig.views.chart);
        await ev(() => window.__rig.views.chart.openEdit());
        await until(() => !!document.querySelector('[data-testid="v6-ce-text"]'));
        const fit = await ev(() => {
          const t = document.querySelector('[data-testid="v6-ce-text"]');
          const cs = getComputedStyle(t);
          const c = document.createElement('canvas').getContext('2d');
          c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
          const room = t.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
          const widest = Math.max(...t.placeholder.split('\n').map((l) => c.measureText(l).width));
          return { widest: Math.round(widest), room: Math.round(room) };
        });
        assert.ok(fit.widest <= fit.room, JSON.stringify(fit));
        await page.keyboard.press('Escape');
        await until(() => !document.querySelector('[data-testid="v6-ce-text"]'));
        if (!chart0) await ev(() => window.__rig.setChartView(false));
        // Studio's top bar: the ready lamp's words are not cut (they read "All sounds …")
        await ev(() => window.__rig.store.set('settings.theme', 'studio'));
        await until(() => document.documentElement.dataset.theme === 'studio');
        await until(() => window.__rig.controller.status && document.getElementById('ready-status')
          .classList.contains('on'), null, 30000);
        await page.waitForTimeout(200);
        const r = await ev(() => {
          const t = document.getElementById('ready-text');
          return { text: t.textContent, sw: t.scrollWidth, cw: t.clientWidth };
        });
        assert.ok(r.sw <= r.cw, JSON.stringify(r));
      } finally {
        await ev((t) => window.__rig.store.set('settings.theme', t), theme0);
        await page.setViewportSize(vp);
      }
    });

  await T('UIFIX UI-22: Perform’s ⋯ and Edit’s ⋯ Song are one list: the same items, order and words; Undo changes, '
    + 'Reset to factory and Delete are holds in both', async () => {
    await toPerform();
    const s = await ev(() => window.__rig.store.currentSong());
    await page.click(tid('v6-songmenu-btn'));
    await until(() => !!document.querySelector('[data-testid="v6-songmenu"]'));
    const perf = await ev(() => [...document.querySelectorAll('[data-testid="v6-songmenu"] [role="menuitem"]')]
      .map((b) => ({ w: b.querySelector('b').textContent, hold: b.classList.contains('hold-btn') })));
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6-songmenu"]'));
    await ev(() => window.__rig.ctx.setView('edit'));
    await until(() => document.body.dataset.view === 'edit'
      && !!document.querySelector('#view-edit .ev2-song-menubtn'));
    try {
      await page.click('#view-edit .ev2-song-menubtn');
      await until(() => !document.querySelector('#view-edit .ev2-song-pop').hidden);
      const edit = await ev(() => [...document.querySelectorAll('#view-edit .ev2-song-pop [role="menuitem"]')]
        .map((b) => ({ w: (b.querySelector('b') || b).textContent, hold: b.classList.contains('hold-btn') })));
      await page.keyboard.press('Escape');
      const want = ['Rename…', 'Duplicate', 'Add to setlist ▸', 'Export this song…',
        'Undo changes since it loaded (hold)', ...(s.factoryId ? ['Reset to factory (hold)'] : []), 'Delete (hold)'];
      assert.deepEqual(perf.map((x) => x.w), want, 'Perform');
      assert.deepEqual(edit, perf, 'Edit = Perform');
      assert.deepEqual(perf.filter((x) => x.hold).map((x) => x.w), want.filter((w) => /\(hold\)$/.test(w)));
    } finally {
      await toPerform();
    }
  });

  await T('UIFIX UI-25: Quick › Sustain pedal: the pedal is a lamp and a word (no button box), Reversed is a switch '
    + 'as in Settings', async () => {
    await toPerform();
    const inject = (bytes) => ev((b) => window.__rig.midi._inject(b), bytes);
    await page.click(tid('v6-quick'));
    await until(() => !!document.querySelector('.qs .qs-pedalrow .qs-pedal'));
    try {
      const look = () => ev(() => {
        const p = document.querySelector('.qs .qs-pedal');
        const cs = getComputedStyle(p);
        const led = document.querySelector('.qs .qs-pedalrow .toggle .toggle-led').getBoundingClientRect();
        return { text: p.textContent, on: p.classList.contains('on'), border: cs.borderTopWidth,
          bg: cs.backgroundColor, switchLed: [Math.round(led.width), Math.round(led.height)],
          sw: document.querySelector('.qs .qs-pedalrow .toggle').classList.contains('qs-switch') };
      });
      const up = await look();
      assert.deepEqual({ ...up, bg: /rgba\(0, 0, 0, 0\)|transparent/.test(up.bg) }, { text: 'Pedal up', on: false,
        border: '0px', bg: true, switchLed: [40, 24], sw: true });
      await inject([0xb0, 64, 127]);
      await until(() => document.querySelector('.qs .qs-pedal').classList.contains('on'), null, 3000);
      assert.equal((await look()).text, 'Pedal down');
      await inject([0xb0, 64, 0]);
      await until(() => !document.querySelector('.qs .qs-pedal').classList.contains('on'), null, 3000);
    } finally {
      await page.keyboard.press('Escape');
    }
  });

  await T('UIFIX TOPBAR: the master slider has a length to move in at every width, and the lamps keep their words', async () => {
    await toPerform();
    const size = page.viewportSize();
    try {
      for (const w of [820, 1024, 1180, 1250, 1251, 1280, 1366, 1440, 1600]) {
        await page.setViewportSize({ width: w, height: 800 });
        await page.waitForTimeout(100);
        const m = await ev(() => {
          const r = (e) => e.getBoundingClientRect();
          const box = r(document.querySelector('.tb-status'));
          const seen = [...document.querySelectorAll('.tb-status .tb-item > *')].map(r).filter((x) => x.width > 0);
          return { track: r(document.querySelector('#master-mount .fader-track')).width,
            value: r(document.querySelector('#master-mount .fader-value')).right <= innerWidth,
            lamps: Math.min(...seen.map((x) => x.left)) >= box.left - 1 && Math.max(...seen.map((x) => x.right)) <= box.right + 1 };
        });
        assert.ok(m.track >= 90, `${w}: ${Math.round(m.track)} px of slider`); // it was 37 to 83, its knob is 28
        assert.ok(m.value && m.lamps, `${w}: ${JSON.stringify(m)}`);
      }
    } finally {
      await page.setViewportSize(size);
    }
  });
}

