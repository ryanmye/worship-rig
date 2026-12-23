// TOUCH3 (D51): starter touch curves for keyboard models (shared/keyboard-models.js) and the "Shape is on" line, run
// in the old layout (run.mjs: app + fixture modes) and the v6 Settings (v6.mjs, with the colour-blind modes and a Day
// theme):
//   - the offer on a keyboard's first connection (app and v6: main.js), once per device, Use its curve → Undo; none
//     for a generic or a family name;
//   - Settings › Your keyboards › Touch…: "Start from a keyboard model" (the guess from the port name, the source
//     and caveat, Start from it writes the points only, Undo), the family hint, the summary;
//   - "Shape is on" next to Calibrate while a Shape slider is off its middle.
// Test MIDI ports are added to the page's input list (as touch2.mjs does).

/**
 * @param {object} x {T, page, ev, until, cat, assert, mode, shot?: (name) => Promise<void>, look?: boolean}
 */
export async function touch3SettingsTests(x) {
  const { T, page, ev, until, cat, assert, mode, shot = async () => {}, look = false } = x;
  const kb = (name) => ev((n) => window.__rig.store.get().settings.keyboards?.[n] ?? null, name);
  /** Make the page's MIDI input list the real one plus `ports` ([id, name, manufacturer]), and say so. */
  const setPorts = (ports) => ev((ps) => {
    const m = window.__rig.midi;
    if (!window.__t3real) window.__t3real = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(m), 'inputs').get;
    const real = window.__t3real;
    Object.defineProperty(m, 'inputs', { configurable: true, get() {
      return [...real.call(m), ...ps.map(([id, name, manufacturer]) => ({ id, name, manufacturer, state: 'connected',
        kind: 'hardware', rank: 0, virtual: false, selected: true, remembered: false }))];
    } });
    m._emitDevices();
  }, ports);
  const dropPorts = () => ev(() => {
    const m = window.__rig.midi;
    delete m.inputs;
    m._emitDevices();
  });
  const toasts = () => ev(() => [...document.querySelectorAll('.toast:not(.leaving) .toast-msg')]
    .map((e) => e.textContent));
  /** Remembered once the offer has been up for two seconds. */
  const spent = (name) => until((n) => JSON.stringify(window.__rig.store.get().settings.keyboards?.[n])
    === '{"modelOffered":true}', name);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const P45 = [[0, 18, 108, 127], [0, 0, 127, 127]];
  const FP10 = { in: [0, 15, 30, 50, 70, 90, 127], out: [0, 27, 47, 62, 75, 90, 127] };

  if (mode !== 'fixture') {
    await T(`TOUCH3 [${mode}]: one offer on a keyboard's first connection, Use its curve → Undo; none for generic `
      + 'names', async () => {
      try {
        await setPorts([['t3-usb', 'USB MIDI', ''], ['t3-rdp', 'Roland Digital Piano', 'Roland']]);
        await sleep(400);
        assert.deepEqual((await toasts()).filter((t) => /looks like/.test(t)), [], 'no offer for generic / family');
        assert.equal(await kb('USB MIDI'), null, 'nothing saved for them');
        assert.equal(await kb('Roland Digital Piano'), null);
        await setPorts([['t3-usb', 'USB MIDI', ''], ['t3-rdp', 'Roland Digital Piano', 'Roland'],
          ['t3-p45', 'P-45', 'Yamaha Corporation']]);
        await until(() => [...document.querySelectorAll('.toast .toast-msg')]
          .some((e) => e.textContent === 'This looks like a Yamaha P-45: start from its touch curve?'));
        await spent('P-45');
        await page.locator('.toast', { hasText: 'Yamaha P-45: start' }).locator('.toast-action').click();
        await until(() => window.__rig.store.get().settings.keyboards?.['P-45']?.velocity?.in?.length === 4);
        assert.deepEqual((await kb('P-45')).velocity, { in: P45[0], out: P45[1] });
        await until(() => [...document.querySelectorAll('.toast .toast-msg')]
          .some((e) => /P-45 starts from the Yamaha P-45 curve\. A starting point, not checked on real hardware/
            .test(e.textContent)));
        // the engine gets the starter curve (velocity 18 is silent on it, 63 plays 64)
        const got = await ev(() => {
          const e = window.__rig.engine;
          const orig = e.noteOn;
          const out = [];
          e.noteOn = function (...a) {
            out.push([a[0], a[1]]);
            return orig.apply(this, a);
          };
          try {
            for (const v of [18, 63]) {
              window.__rig.midi._inject([0x90, 60, v], 0, 't3-p45');
              window.__rig.midi._inject([0x80, 60, 0], 0, 't3-p45');
            }
          } finally {
            e.noteOn = orig;
          }
          return out;
        });
        assert.deepEqual(got, [[60, 64]]);
        await page.locator('.toast', { hasText: 'starts from the Yamaha P-45' }).locator('.toast-action').click();
        await until(() => !window.__rig.store.get().settings.keyboards?.['P-45']?.velocity);
        assert.deepEqual(await kb('P-45'), { modelOffered: true }, 'Undo: back to the standard touch');
        // the same device again (unplugged, plugged back): no second offer
        await setPorts([]);
        await setPorts([['t3-p45', 'P-45', 'Yamaha Corporation']]);
        await sleep(400);
        assert.deepEqual((await toasts()).filter((t) => /looks like/.test(t)), []);
        assert.equal(await ev(() => /modelOffered|P-45/.test(window.__rig.store.exportJSON())), false,
          'device-local: never in an export');
      } finally {
        await dropPorts();
        await ev(() => ['P-45', 'USB MIDI', 'Roland Digital Piano']
          .forEach((n) => window.__rig.store.setKeyboard(n, null)));
      }
    });
  }

  // TOUCH3B (D60, touch3-skeptic Q1): no offer while the Perform view shows (classic and v6); it waits for Settings
  // to open or for a connection outside Perform, and a suppressed offer doesn't spend `modelOffered`.
  if (mode !== 'fixture') {
    const offers = async () => (await toasts()).filter((t) => /looks like/.test(t));
    // fresh model names in each test: main.js remembers the offers it showed in this page (modelOffersShown), so a
    // name offered earlier (the P-45 above) would stay quiet on Perform for that reason alone
    const offerOf = (m) => `This looks like ${m}: start from its touch curve?`;
    const OFFER_ES7 = offerOf('a Kawai ES7');
    const OFFER_PXS3000 = offerOf('a Casio PX-S3000');
    const OFFER_MP11 = offerOf('a Kawai MP11SE');
    const OFFER_ES100 = offerOf('a Kawai ES100');
    /** Perform showing: Settings closed, Perform the view (in the layout of this run). */
    const toPerform = async () => {
      await ev(() => {
        window.__rig.ctx.closeSettings();
        window.__rig.ctx.setView('perform');
      });
      await until(() => document.getElementById('view-settings').hidden
        && !document.getElementById('view-perform').hidden && document.body.dataset.view === 'perform');
    };
    const openSt = async () => {
      await ev(() => window.__rig.ctx.openSettings());
      await until(() => !document.getElementById('view-settings').hidden && window.__rig.views.settings.isOpen);
    };
    /** Each test starts with Settings open over Perform and ends that way (the tests after it expect Settings). */
    const restore = async (names) => {
      await dropPorts();
      await ev((ns) => ns.forEach((n) => window.__rig.store.setKeyboard(n, null)), names);
      await ev(() => window.__rig.ctx.setView('perform'));
      await openSt();
    };

    await T(`TOUCH3B [${mode}]: no offer while Perform shows, and modelOffered is not spent`, async () => {
      try {
        assert.equal(await ev(() => !!window.__rig.views.v6), true, 'the v6 Perform (D64: the only one)');
        await toPerform();
        await setPorts([['t3b-p515', 'P-515', 'Yamaha Corporation']]);
        await sleep(400);
        assert.deepEqual(await offers(), [], 'no toast over Perform');
        assert.equal(await kb('P-515'), null, 'modelOffered not saved by a suppressed offer');
        // unplugged and plugged back, still on Perform: still nothing, still unspent
        await setPorts([]);
        await setPorts([['t3b-p515', 'P-515', 'Yamaha Corporation']]);
        await sleep(400);
        assert.deepEqual(await offers(), []);
        assert.equal(await kb('P-515'), null);
      } finally {
        await restore(['P-515']);
      }
    });

    await T(`TOUCH3B [${mode}]: the waiting offer comes when Settings opens, once; Perform takes it down`, async () => {
      try {
        await toPerform();
        await setPorts([['t3b-es7', 'Kawai ES7', 'Kawai']]);
        await sleep(400);
        assert.deepEqual(await offers(), []);
        await openSt();
        await until((t) => [...document.querySelectorAll('.toast:not(.leaving) .toast-msg')]
          .some((e) => e.textContent === t), OFFER_ES7);
        await spent('Kawai ES7');
        // back to Perform with the toast still up: it goes (its button would change the touch mid-song)
        await toPerform();
        await until(() => ![...document.querySelectorAll('.toast:not(.leaving) .toast-msg')]
          .some((e) => /looks like/.test(e.textContent)));
        // shown once is once: Settings again offers nothing
        await openSt();
        await sleep(400);
        assert.deepEqual(await offers(), []);
        await spent('Kawai ES7');
        // and the answer still works from Settings: Use its curve on a fresh waiting offer writes the points
        await toPerform();
        await setPorts([['t3b-es7', 'Kawai ES7', 'Kawai'], ['t3b-pxs3000', 'Casio PX-S3000', 'Casio']]);
        await sleep(400);
        assert.deepEqual(await offers(), []);
        assert.equal(await kb('Casio PX-S3000'), null);
        await openSt();
        await until((t) => [...document.querySelectorAll('.toast:not(.leaving) .toast-msg')]
          .some((e) => e.textContent === t), OFFER_PXS3000);
        await page.locator('.toast', { hasText: 'Casio PX-S3000: start' }).locator('.toast-action').click();
        await until(() => window.__rig.store.get().settings.keyboards?.['Casio PX-S3000']?.velocity?.in?.length === 5);
      } finally {
        await restore(['Kawai ES7', 'Casio PX-S3000']);
      }
    });

    await T(`TOUCH3B [${mode}]: an offer that only flashed by isn't spent: it comes again (N2)`, async () => {
      try {
        await toPerform();
        await setPorts([['t3b-es110', 'Kawai ES110', 'Kawai']]);
        await openSt();
        await until(() => [...document.querySelectorAll('.toast:not(.leaving) .toast-msg')]
          .some((e) => /Kawai ES110: start/.test(e.textContent)));
        await toPerform();
        await sleep(2300);
        assert.deepEqual(await offers(), []);
        assert.equal(await kb('Kawai ES110'), null, 'nobody can have read it');
        await openSt();
        await until(() => [...document.querySelectorAll('.toast:not(.leaving) .toast-msg')]
          .some((e) => /Kawai ES110: start/.test(e.textContent)));
        await spent('Kawai ES110');
      } finally {
        await restore(['Kawai ES110']);
      }
    });

    await T(`TOUCH3B [${mode}]: outside Perform (Edit) a connection offers as before, the waiting one included`,
      async () => {
        try {
          // connected on Perform: waits, unspent; switching to Edit alone doesn't bring it (no new connection)
          await toPerform();
          await setPorts([['t3b-mp11', 'MP11SE', 'Kawai']]);
          await sleep(400);
          assert.deepEqual(await offers(), []);
          await ev(() => window.__rig.ctx.setView('edit'));
          await until(() => document.body.dataset.view === 'edit');
          await sleep(400);
          assert.deepEqual(await offers(), []);
          assert.equal(await kb('MP11SE'), null);
          // the next connection, on Edit: the offer comes, as it did before TOUCH3B
          await setPorts([]);
          await setPorts([['t3b-mp11', 'MP11SE', 'Kawai']]);
          await until((t) => [...document.querySelectorAll('.toast:not(.leaving) .toast-msg')]
            .some((e) => e.textContent === t), OFFER_MP11);
          await spent('MP11SE');
          // a new keyboard on Edit: offered at once, as before
          await setPorts([['t3b-mp11', 'MP11SE', 'Kawai'], ['t3b-es100', 'ES100', 'Kawai']]);
          await until((t) => [...document.querySelectorAll('.toast:not(.leaving) .toast-msg')]
            .some((e) => e.textContent === t), OFFER_ES100);
          await spent('ES100');
        } finally {
          await restore(['MP11SE', 'ES100']);
        }
      });
  }

  await T(`TOUCH3 [${mode}]: Start from a keyboard model (guess, source, points only, Undo) and "Shape is on"`,
    async () => {
      try {
        // an FP-10 that was offered before (no toast), with a key balance of its own
        await ev(() => window.__rig.store.setKeyboard('FP-10', { modelOffered: true, balance: { black: -3 } }));
        await setPorts([['t3-fp10', 'FP-10', 'Roland'], ['t3-rdp', 'Roland Digital Piano', 'Roland']]);
        await cat('keyboards');
        const row = '.st-kbs [data-keyboard="FP-10"]';
        await until((r) => !!document.querySelector(r), row);
        await page.click(`${row} .st-kb-touch`);
        await until((r) => !document.querySelector(`${r} .st-kb-edit`).hidden, row);
        assert.equal(await page.textContent(`${row} [data-testid="cal-model-guess"]`),
          'This looks like a Roland FP-10.');
        assert.equal(await page.inputValue(`${row} [data-testid="cal-model"]`), 'roland-fp10');
        const note = await page.textContent(`${row} [data-testid="cal-model-note"]`);
        assert.match(note, /Key Touch Medium/);
        assert.match(note, /From YvesTh on the Pianoteq forum, 2021-07-15\. A starting point, not checked on real/);
        assert.match(note, /forum\.modartt\.com\/viewtopic\.php\?id=6745/);
        assert.equal(await ev((r) => document.querySelector(`${r} [data-testid="cal-shape-on"]`).hidden, row), true,
          'no "Shape is on" while the sliders are in the middle');
        // a Shape slider: the line shows next to Calibrate
        await ev((r) => {
          const inp = document.querySelector(`${r} [data-adjust="heavier"]`);
          inp.value = '10';
          inp.dispatchEvent(new Event('input', { bubbles: true }));
          inp.dispatchEvent(new Event('change', { bubbles: true }));
        }, row);
        await until(() => window.__rig.store.get().settings.keyboards?.['FP-10']?.adjust?.heavier === 10);
        assert.equal(await ev((r) => {
          const e = document.querySelector(`${r} [data-testid="cal-shape-on"]`);
          const cal = document.querySelector(`${r} .st-cal-start`);
          return !e.hidden && e.offsetParent !== null && e.parentElement.contains(cal);
        }, row), true, '"Shape is on" in the row of Calibrate…');
        assert.match(await page.textContent(`${row} [data-testid="cal-shape-on"]`), /Shape is on/);
        const before = await kb('FP-10'); // the Linear points the slider saved, its shape, the balance
        assert.equal(await ev((r) => document.querySelector(`${r} .st-cal-modelundo`).hidden, row), true);
        await page.click(`${row} .st-cal-modeluse`);
        await until(() => window.__rig.store.get().settings.keyboards['FP-10'].velocity?.in?.length === 7);
        const after = await kb('FP-10');
        assert.deepEqual(after.velocity, FP10, 'the table points');
        assert.deepEqual(after.adjust, before.adjust, 'Shape untouched');
        assert.deepEqual(after.balance, before.balance, 'Key balance untouched');
        assert.match(await page.textContent(`${row} .st-kb-sum`),
          /Own curve · from Roland FP-10 · shaped · key balance/);
        assert.match(await page.textContent(`${row} [data-testid="cal-status"]`), /Starts from the Roland FP-10 curve/);
        assert.equal(await page.inputValue(`${row} [data-testid="cal-text"]`),
          'Velocity = [0, 15, 30, 50, 70, 90, 127; 0, 27, 47, 62, 75, 90, 127]');
        assert.equal(await ev((r) => document.querySelector(`${r} .st-cal-modelundo`).hidden, row), false);
        assert.equal(await ev((r) => document.querySelector(`${r} [data-testid="cal-shape-on"]`).hidden, row), false);
        if (look) {
          // the line reads by its words and dashed border in both colour-blind modes and on a Day theme
          const styleOf = () => ev((r) => {
            const s = getComputedStyle(document.querySelector(`${r} [data-testid="cal-shape-on"]`));
            return { color: s.color, border: s.borderTopStyle, weight: s.fontWeight };
          }, row);
          const dark = await styleOf();
          assert.equal(dark.border, 'dashed');
          for (const cvd of ['rg', 'by']) {
            await ev((c) => window.__rig.store.set('settings.cvd', c), cvd);
            await until((c) => document.documentElement.classList.contains(`cvd-${c}`), cvd);
            assert.equal((await styleOf()).border, 'dashed', cvd);
          }
          await ev(() => window.__rig.store.set('settings.cvd', null));
          await ev(() => window.__rig.store.set('settings.theme', 'daylight-day'));
          await until(() => document.documentElement.dataset.theme === 'daylight-day');
          const day = await styleOf();
          assert.notEqual(day.color, dark.color, 'the text follows the theme (--text)');
          await shot(`${mode}-touch3-model-day`);
          await ev(() => window.__rig.store.set('settings.theme', 'sanctuary'));
          await until(() => document.documentElement.dataset.theme === 'sanctuary');
        } else await shot(`${mode}-touch3-model`);
        // Undo: the curve before (the Linear points), shape and balance as they are
        await page.click(`${row} .st-cal-modelundo`);
        await until(() => window.__rig.store.get().settings.keyboards['FP-10'].velocity?.in?.length === 2);
        assert.deepEqual(await kb('FP-10'), before);
        assert.equal(await ev((r) => document.querySelector(`${r} .st-cal-modelundo`).hidden, row), true);
        // the second FP-10 curve from the menu; an edit after it hides Undo (it would throw the edit away)
        await page.selectOption(`${row} [data-testid="cal-model"]`, 'roland-fp10-b');
        assert.match(await page.textContent(`${row} [data-testid="cal-model-note"]`), /doesn’t say.*Canon_D/s);
        await page.click(`${row} .st-cal-modeluse`);
        await until(() => window.__rig.store.get().settings.keyboards['FP-10'].velocity?.out?.[2] === 30);
        await page.click(`${row} [data-preset="linear"]`);
        await until(() => window.__rig.store.get().settings.keyboards['FP-10'].velocity?.in?.length === 2);
        assert.equal(await ev((r) => document.querySelector(`${r} .st-cal-modelundo`).hidden, row), true);
        // Reset shape: the line goes
        await page.click(`${row} .st-cal-adjreset`);
        await until(() => !('adjust' in window.__rig.store.get().settings.keyboards['FP-10']));
        assert.equal(await ev((r) => document.querySelector(`${r} [data-testid="cal-shape-on"]`).hidden, row), true);
        await page.click(`${row} .st-kb-touch`);
        // a family name: a hint, no guess, nothing to start from until a model is picked
        const fam = '.st-kbs [data-keyboard="Roland Digital Piano"]';
        await page.click(`${fam} .st-kb-touch`);
        await until((r) => !document.querySelector(`${r} .st-kb-edit`).hidden, fam);
        assert.match(await page.textContent(`${fam} [data-testid="cal-model-guess"]`),
          /Several Roland models send the name “Roland Digital Piano”: pick yours\./);
        assert.equal(await page.inputValue(`${fam} [data-testid="cal-model"]`), '');
        assert.equal(await ev((r) => document.querySelector(`${r} .st-cal-modeluse`).disabled, fam), true);
        assert.equal(await kb('Roland Digital Piano'), null, 'opening saves nothing');
        await page.click(`${fam} .st-kb-touch`);
        // the on-screen keys are no model
        const pc = '.st-kbs [data-keyboard="@computer"]';
        assert.equal(await ev((r) => !!document.querySelector(`${r} [data-testid="cal-models"]`), pc), false);
        // touch3-skeptic S6: unplugged, an entry that only says the offer was shown is not listed; one with more is
        await ev(() => {
          window.__rig.store.setKeyboard('T3 Offered', { modelOffered: true });
          window.__rig.store.setKeyboard('T3 Kept', { modelOffered: true, remember: true });
        });
        await until(() => !!document.querySelector('.st-kbs [data-keyboard="T3 Kept"]'));
        assert.equal(await ev(() => !!document.querySelector('.st-kbs [data-keyboard="T3 Offered"]')), false);
      } finally {
        await dropPorts();
        await ev(() => ['FP-10', 'Roland Digital Piano', 'T3 Offered', 'T3 Kept']
          .forEach((n) => window.__rig.store.setKeyboard(n, null)));
      }
    });
}
