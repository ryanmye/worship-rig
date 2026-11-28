// TOUCH2 (D48): Settings › Keyboards & MIDI › Your keyboards › Touch…, the parts TOUCH2 added, run in the old
// layout (run.mjs, both modes) and in the v6 Settings (v6.mjs, with the colour-blind modes and a Day theme):
//   - Shape: a slider saves `adjust` next to the points, the graph draws the shaped curve over the dashed points,
//     the played note reaches the engine shaped, Reset shape undoes it;
//   - Fixed: on / value / off (the curve is kept underneath);
//   - Saved curves: save by name, the summary names it, copy as Pianoteq text, save pasted text, use on another
//     keyboard, delete; never in a library export;
//   - Key balance (a MIDI keyboard; a test port is added to the page's MIDI input list): black keys, pick a key by
//     playing it, arrows, Even out → Keep → Undo, the offset reaching the engine by the physical key.

/** The test keyboard's port id and name (injected notes come from it). */
const PORT = 't2kb';
const BOARD = 'Touch2 Test 88';

/**
 * @param {object} x {T, page, ev, until, cat, assert, mode, shot?: (name) => Promise<void>, look?: boolean}
 */
export async function touch2SettingsTests(x) {
  const { T, page, ev, until, cat, assert, mode, shot = async () => {}, look = false } = x;
  const kb = (name) => ev((n) => window.__rig.store.get().settings.keyboards?.[n] ?? null, name);
  const setRange = (sel, v) => ev(([s, val]) => {
    const inp = document.querySelector(s);
    inp.value = String(val);
    inp.dispatchEvent(new Event('input', { bubbles: true }));
    inp.dispatchEvent(new Event('change', { bubbles: true }));
  }, [sel, v]);
  /** Engine noteOn calls ([note, vel]) for on-screen notes [[note, vel], …] (each played and let go). */
  const heard = (notes) => ev((ns) => {
    const e = window.__rig.engine;
    const orig = e.noteOn;
    const got = [];
    e.noteOn = function (...args) {
      got.push([args[0], args[1]]);
      return orig.apply(this, args);
    };
    try {
      for (const [n, v] of ns) {
        window.__rig.controller.perform.noteOn(n, v);
        window.__rig.controller.perform.noteOff(n);
      }
    } finally {
      e.noteOn = orig;
    }
    return got;
  }, notes);

  await T(`TOUCH2 [${mode}]: Shape sliders, Fixed and Saved curves on the on-screen keys`, async () => {
    await cat('keyboards');
    const row = '.st-kbs [data-keyboard="@computer"]';
    await until((r) => !!document.querySelector(r), row);
    await page.click(`${row} .st-kb-touch`);
    await until((r) => !document.querySelector(`${r} .st-kb-edit`).hidden, row);
    assert.equal(await kb('@computer'), null, 'opening saves nothing');
    assert.equal(await ev((r) => getComputedStyle(document.querySelector(`${r} [data-testid="cal-baseline"]`)).display,
      row), 'none', 'no dashed line while nothing is shaped');
    // Heavier 25 %: saved next to the Linear points the editor showed; a note at 64 plays 48
    await setRange(`${row} [data-adjust="heavier"]`, 25);
    await until(() => window.__rig.store.get().settings.keyboards?.['@computer']?.adjust?.heavier === 25);
    assert.deepEqual((await kb('@computer')).velocity, { in: [0, 127], out: [0, 127] });
    assert.match(await page.textContent(`${row} [data-adjust-val="heavier"]`), /Heavier 25 %/);
    assert.notEqual(await ev((r) => getComputedStyle(document.querySelector(`${r} [data-testid="cal-baseline"]`))
      .display, row), 'none', 'the saved points dashed under the shaped curve');
    assert.equal(await ev((r) => document.querySelector(`${r} .st-kb-line`).dataset.shaped, row), 'true');
    assert.match(await page.textContent(`${row} .st-kb-sum`), /Own curve · Linear · shaped/);
    let got = await heard([[70, 64]]);
    assert.deepEqual(got, [[70, 48]]);
    // the other sliders
    await setRange(`${row} [data-adjust="silentBelow"]`, 20);
    await setRange(`${row} [data-adjust="loudest"]`, 110);
    await until(() => window.__rig.store.get().settings.keyboards['@computer'].adjust?.loudest === 110);
    got = await heard([[71, 19], [71, 127]]);
    assert.deepEqual(got, [[71, 110]], '19 is silent, 127 is capped');
    assert.match(await page.textContent(`${row} [data-testid="cal-readout"]`), /127 → plays 110/);
    // Saved curves: save this one by name; the summary names it; it never goes into a library export
    await page.fill(`${row} [data-testid="cal-lib-name"]`, 'Heavy stage');
    await page.click(`${row} .st-cal-libsave`);
    await until(() => window.__rig.store.get().settings.touchCurves?.[0]?.name === 'Heavy stage');
    assert.deepEqual(await ev(() => window.__rig.store.get().settings.touchCurves),
      [{ name: 'Heavy stage', velocity: { in: [0, 127], out: [0, 127] }, adjust: { heavier: 25, silentBelow: 20,
        loudest: 110 } }]);
    await until((r) => /“Heavy stage”/.test(document.querySelector(`${r} .st-kb-sum`).textContent), row);
    assert.match(await page.textContent(`${row} [data-testid="cal-lib"]`), /Heavy stage \(playing\)/);
    assert.equal(await ev(() => /Heavy stage|touchCurves/.test(window.__rig.store.exportJSON())), false,
      'device-local: not exported');
    // Copy as text: Pianoteq's format, ≤ 12 points, the cut-off kept
    await page.click(`${row} .st-cal-libcopy`);
    await until((r) => /Velocity = \[/.test(document.querySelector(`${r} [data-testid="cal-text"]`).value), row);
    const txt = await page.inputValue(`${row} [data-testid="cal-text"]`);
    const rows = txt.replace(/^Velocity = \[|\]$/g, '').split(';').map((s) => s.split(',').map(Number));
    assert.ok(rows[0].length <= 12 && rows[0].length === rows[1].length, txt);
    assert.equal(rows[1][rows[0].indexOf(19)], 0, `19 → 0 in ${txt}`);
    // Save the pasted text under another name
    await page.fill(`${row} [data-testid="cal-text"]`, 'Velocity = [0, 64, 127; 0, 90, 127]');
    await page.fill(`${row} [data-testid="cal-lib-name"]`, 'Soft room');
    await page.click(`${row} .st-cal-libadd`);
    await until(() => window.__rig.store.get().settings.touchCurves?.length === 2);
    // Reset shape: the points play again (the saved curve keeps its shape)
    await page.click(`${row} .st-cal-adjreset`);
    await until(() => !('adjust' in window.__rig.store.get().settings.keyboards['@computer']));
    got = await heard([[72, 64]]);
    assert.deepEqual(got, [[72, 64]]);
    // pick "Soft room": its points, no shape
    await page.selectOption(`${row} [data-testid="cal-lib"]`, 'Soft room');
    await page.click(`${row} .st-cal-libuse`);
    await until(() => window.__rig.store.get().settings.keyboards['@computer'].velocity?.out[1] === 90);
    // Fixed: on at 100 (the default), a value, off (the curve stays)
    await page.click(`${row} .st-cal-fixed`);
    await until(() => window.__rig.store.get().settings.keyboards['@computer'].fixed === 100);
    await page.fill(`${row} [data-testid="cal-fixed"]`, '45');
    await page.locator(`${row} [data-testid="cal-fixed"]`).dispatchEvent('change');
    await until(() => window.__rig.store.get().settings.keyboards['@computer'].fixed === 45);
    assert.match(await page.textContent(`${row} .st-kb-sum`), /Fixed 45/);
    got = await heard([[73, 5], [73, 127]]);
    assert.deepEqual(got, [[73, 45], [73, 45]]);
    await page.fill(`${row} [data-testid="cal-fixed"]`, '200');
    await page.locator(`${row} [data-testid="cal-fixed"]`).dispatchEvent('change');
    await until((r) => document.querySelector(`${r} [data-testid="cal-fixed"]`).getAttribute('aria-invalid') === 'true',
      row);
    assert.equal((await kb('@computer')).fixed, 45, 'refused, unchanged');
    await page.click(`${row} .st-cal-fixed`);
    await until(() => !('fixed' in window.__rig.store.get().settings.keyboards['@computer']));
    assert.equal((await kb('@computer')).velocity.out[1], 90, 'the curve was kept under Fixed');
    // the on-screen keys have no key balance
    assert.equal(await ev((r) => !!document.querySelector(`${r} [data-testid="key-balance"]`), row), false);
    await shot(`${mode}-touch2-onscreen`);
    // delete both saved curves, back to standard
    for (const n of ['Heavy stage', 'Soft room']) {
      await page.selectOption(`${row} [data-testid="cal-lib"]`, n);
      await page.click(`${row} .st-cal-libdel`);
    }
    await until(() => !('touchCurves' in window.__rig.store.get().settings));
    await page.click(`${row} .st-kb-std`);
    await until(() => !('keyboards' in window.__rig.store.get().settings));
    await page.click(`${row} .st-kb-touch`);
  });

  await T(`TOUCH2 [${mode}]: Key balance on a MIDI keyboard: black keys, a key, Even out → Keep → Undo`, async () => {
    // a MIDI input the page lists as connected (the controller maps its id to the name from the devices event)
    await ev(([id, name]) => {
      const m = window.__rig.midi;
      const real = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(m), 'inputs').get;
      Object.defineProperty(m, 'inputs', { configurable: true, get() {
        return [...real.call(m), { id, name, manufacturer: '', state: 'connected', kind: 'hardware', rank: 0,
          virtual: false, selected: true, remembered: false }];
      } });
      m._emitDevices();
    }, [PORT, BOARD]);
    try {
      await cat('keyboards');
      const row = `.st-kbs [data-keyboard="${BOARD}"]`;
      await until((r) => !!document.querySelector(r), row);
      await page.click(`${row} .st-kb-touch`);
      await until((r) => !document.querySelector(`${r} .st-kb-edit`).hidden, row);
      const bal = `${row} [data-testid="key-balance"]`;
      assert.equal(await ev((b) => document.querySelectorAll(`${b} .st-kbal-key`).length, bal), 88);
      const inject = (notes) => ev(([id, ns]) => {
        for (const [n, v] of ns) {
          window.__rig.midi._inject([0x90, n, v], 0, id);
          window.__rig.midi._inject([0x80, n, 0], 0, id);
        }
      }, [PORT, notes]);
      const play = (notes) => ev(([id, ns]) => {
        const e = window.__rig.engine;
        const orig = e.noteOn;
        const got = [];
        e.noteOn = function (...a) {
          got.push([a[0], a[1]]);
          return orig.apply(this, a);
        };
        try {
          for (const [n, v] of ns) {
            window.__rig.midi._inject([0x90, n, v], 0, id);
            window.__rig.midi._inject([0x80, n, 0], 0, id);
          }
        } finally {
          e.noteOn = orig;
        }
        return got;
      }, [PORT, notes]);
      // black keys −6
      await setRange(`${bal} [data-testid="kbal-black"]`, -6);
      await until((n) => window.__rig.store.get().settings.keyboards?.[n]?.balance?.black === -6, BOARD);
      // playing a key picks it; its own offset +10
      await inject([[64, 70]]);
      await until((b) => document.querySelector(`${b} .st-kbal-key.sel`)?.dataset.note === '64', bal);
      assert.match(await page.textContent(`${bal} .st-kbal-selname`), /E4 \(64\)/);
      await setRange(`${bal} [data-testid="kbal-key"]`, 10);
      await until((n) => window.__rig.store.get().settings.keyboards[n].balance.keys?.['64'] === 10, BOARD);
      // arrows on the strip: → picks F4, ↑ +1
      await page.locator(`${bal} .st-kbal-key[data-note="64"]`).focus();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('ArrowUp');
      await until((n) => window.__rig.store.get().settings.keyboards[n].balance.keys?.['65'] === 1, BOARD);
      // the engine gets the offsets by the key (standard touch after them): E4 +10, C#4 −6, D4 0
      assert.deepEqual(await play([[64, 50], [61, 50], [62, 50]]), [[64, 60], [61, 44], [62, 50]]);
      assert.match(await page.textContent(`${row} [data-testid="cal-readout"]`), /50 → plays 50/);
      // Even out: 24 keys, one 18 hot and one 30 soft; Keep; Undo
      await page.click(`${bal} .st-kbal-even`);
      const hits = [];
      for (let n = 48; n < 72; n++) hits.push([n, n === 55 ? 82 : n === 60 ? 34 : 64]);
      await inject(hits);
      await until((b) => /24 keys heard/.test(document.querySelector(`${b} [data-testid="kbal-even"]`).textContent),
        bal);
      await page.click(`${bal} .st-kbal-done`);
      await until((b) => document.querySelector(`${b} .st-kb-result`)?.dataset.result === 'ok', bal);
      const msg = await page.textContent(`${bal} [data-testid="kbal-even"]`);
      assert.match(msg, /24 keys came in from 34 to 82, median 64/);
      assert.match(msg, /C4 needs more than 20/);
      assert.ok(await ev((b) => document.querySelectorAll(`${b} .st-kbal-key.preview`).length, bal) === 24);
      const before = await kb(BOARD);
      await shot(`${mode}-touch2-even-out`);
      await page.click(`${bal} .st-kbal-keep`);
      await until((n) => window.__rig.store.get().settings.keyboards[n].balance.keys?.['55'] === -18, BOARD);
      const after = (await kb(BOARD)).balance;
      assert.equal(after.keys['60'], 20, 'clipped at +20');
      assert.equal(after.keys['49'], 6, 'a black key: its own +6 undoes the black keys’ −6 (it came in even)');
      assert.equal(after.keys['64'], undefined, 'E4 came in even: its +10 is replaced');
      assert.equal(after.keys['65'], undefined);
      assert.deepEqual(await play([[55, 82], [60, 34]]), [[55, 64], [60, 54]]);
      await page.click(`${bal} .st-kbal-undo`);
      await until((n) => window.__rig.store.get().settings.keyboards[n].balance.keys?.['64'] === 10, BOARD);
      assert.deepEqual((await kb(BOARD)).balance, before.balance);
      if (look) {
        // the strip in the colour-blind modes and on a Day theme: bars, the picked key's ring, preview outlines
        const styleOf = () => ev((b) => {
          const sel = getComputedStyle(document.querySelector(`${b} .st-kbal-key.sel`));
          const bar = getComputedStyle(document.querySelector(`${b} .st-kbal-key[data-note="64"] .st-kbal-bar`));
          const key = getComputedStyle(document.querySelector(`${b} .st-kbal-key[data-note="62"]`));
          return { ring: sel.boxShadow, bar: bar.backgroundColor, key: key.backgroundColor, h: bar.height };
        }, bal);
        const dark = await styleOf();
        assert.notEqual(dark.ring, 'none');
        assert.notEqual(dark.bar, dark.key, 'a bar shows on its key');
        for (const cvd of ['rg', 'by']) {
          await ev((c) => window.__rig.store.set('settings.cvd', c), cvd);
          await until((c) => document.documentElement.classList.contains(`cvd-${c}`), cvd);
          const s = await styleOf();
          assert.notEqual(s.ring, 'none', cvd);
          assert.notEqual(s.bar, s.key, cvd);
        }
        await ev(() => window.__rig.store.set('settings.cvd', null));
        await ev(() => window.__rig.store.set('settings.theme', 'daylight-day'));
        await until(() => document.documentElement.dataset.theme === 'daylight-day');
        const day = await styleOf();
        assert.notEqual(day.bar, day.key, 'Day: a bar shows on its key');
        assert.notEqual(day.ring, dark.ring, 'the ring follows the theme (--text)');
        await shot(`${mode}-touch2-balance-day`);
        await ev(() => window.__rig.store.set('settings.theme', 'sanctuary'));
        await until(() => document.documentElement.dataset.theme === 'sanctuary');
      }
      await page.click(`${bal} .st-kbal-clear`);
      await until((n) => !window.__rig.store.get().settings.keyboards?.[n]?.balance, BOARD);
      await page.click(`${row} .st-kb-touch`);
      await ev((n) => window.__rig.store.setKeyboard(n, null), BOARD);
    } finally {
      await ev(() => {
        const m = window.__rig.midi;
        delete m.inputs;
        m._emitDevices();
      });
    }
  });
}
