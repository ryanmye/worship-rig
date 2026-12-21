// DRONEPAD (D62): v6 Edit › Drone › My Pads' sound choice (app/js/views/v6/edit/drone.js): Synth / My Pads / Pad
// instrument. Pad instrument opens the Change instrument chooser (chooser.js, its existing API + the pads-only
// `filter`, `place` and `keepText` options); Cancel writes nothing and the choice shows the sound as it was; Use
// writes song.drone.instrument ({type, id}) with the mode synth. This suite runs the web engine, which has no pad
// drone: the panel says so (the synth drone plays; the pad plays in the app). Synth removes the instrument.
// DRONESPEED (D63): the pad's Speed row (song.drone.padSpeed), shown only while the pad instrument is the sound.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled}
 */
export async function dronePadEditTests(x) {
  const { T, page, ev, until, tid, toEdit, assert, settled } = x;
  const src = '[data-testid="v6e-drone-source"]';
  const drone = () => ev(() => {
    const d = window.__rig.store.currentSong().drone;
    return { mode: d.mode, instrument: d.instrument || null };
  });
  const checked = () => ev((s) => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value || null, src);
  await T('DRONEPAD (D62): Drone › My Pads › Pad instrument picks a pad (pads only); Cancel keeps; a browser note',
    async () => {
      await toEdit();
      await settled?.();
      await ev(() => window.__rig.views.edit.editState.select('drone'));
      await until(() => !!document.querySelector('.v6e-host[data-panel="drone"] [data-testid="v6e-drone"]'));
      await page.click(tid('v6e-drone-cat-pads'));
      await until((s) => !!document.querySelector(s), src);
      const id = await ev(() => window.__rig.store.currentSong().id);
      await ev((i) => window.__rig.store.set(`songs.${i}.drone.mode`, 'synth'), id);
      await until((s) => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value === 'synth', src);
      assert.equal(await ev(() => document.querySelector('[data-testid="v6e-drone-padrow"]').hidden), true);
      // Pad instrument → the chooser, pads only
      await page.click(`${src} button[data-value="pad"]`);
      await until(() => !!document.querySelector('[data-testid="v6e-chooser"]'));
      const sub = await ev(() => document.querySelector('.v6e-ch-sub').textContent);
      assert.match(sub, /for the drone/);
      const values = await ev(() => [...document.querySelectorAll('.v6e-ch-tile[data-value]')]
        .map((t) => t.dataset.value));
      const pads = await ev(() => window.__rig.engine.listInstruments()
        .filter((it) => /\bpads?\b/i.test(`${it.group || ''} ${it.name || ''}`) && it.ref.id !== 'drone-osc')
        .map((it) => `${it.ref.type}:${it.ref.id}`));
      assert.ok(values.length > 0, 'some pads');
      for (const v of values) assert.ok(pads.includes(v), `${v} is a pad`);
      assert.ok(!values.some((v) => /piano|organ/i.test(v)), JSON.stringify(values));
      // Cancel: nothing written, the choice is Synth again
      await page.click(tid('v6e-ch-cancel'));
      await until(() => !document.querySelector('[data-testid="v6e-chooser"]'));
      assert.deepEqual(await drone(), { mode: 'synth', instrument: null });
      await until((s) => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value === 'synth', src);
      // Use a pad
      await page.click(`${src} button[data-value="pad"]`);
      await until(() => !!document.querySelector('[data-testid="v6e-chooser"]'));
      const pick = values.includes('synth:warm-pad') ? 'synth:warm-pad' : values[0];
      await page.click(`.v6e-ch-tile[data-value="${pick}"]`);
      await page.click(tid('v6e-ch-use'));
      await until(() => !document.querySelector('[data-testid="v6e-chooser"]'));
      const k = pick.indexOf(':');
      assert.deepEqual(await drone(), { mode: 'synth', instrument: { type: pick.slice(0, k), id: pick.slice(k + 1) } });
      assert.equal(await checked(), 'pad');
      assert.equal(await ev(() => document.querySelector('[data-testid="v6e-drone-padrow"]').hidden), false);
      // skeptic S2: the built-in synth pads are pads in the app too (ruling 1); the row names the sound, not its id
      const name = await ev((v) => window.__rig.engine.listInstruments()
        .find((it) => `${it.ref.type}:${it.ref.id}` === v)?.name, pick);
      assert.ok(name && !name.includes(':'), name);
      assert.equal(await ev(() => document.querySelector('[data-testid="v6e-drone-padname"]').textContent),
        `Pad: ${name}`);
      // the web engine: the note, and the synth drone keeps playing (the engine ignores the field, never throws)
      const note = await ev(() => {
        const n = document.querySelector('[data-testid="v6e-drone-padnote"]');
        return { hidden: n.hidden, text: n.textContent };
      });
      assert.equal(note.hidden, false);
      assert.match(note.text, /In this browser the drone plays the built-in synth drone/);
      assert.equal(await ev(() => window.__rig.engine.drone.cfg.mode), 'synth');
      // Synth: the pad goes, the note too
      await page.click(`${src} button[data-value="synth"]`);
      await until(() => !window.__rig.store.currentSong().drone.instrument);
      assert.deepEqual(await drone(), { mode: 'synth', instrument: null });
      assert.equal(await ev(() => document.querySelector('[data-testid="v6e-drone-padnote"]').hidden), true);
    });
  await T('DRONEPAD (skeptic S1 / S4): Esc (search, then Cancel) and a click outside close the pad chooser; the pad '
    + 'row shows only while the pad plays', async () => {
    const id = await ev(() => window.__rig.store.currentSong().id);
    const open = async () => {
      await page.click(`${src} button[data-value="pad"]`);
      await until(() => !!document.querySelector('[data-testid="v6e-chooser"]'));
    };
    const isOpen = () => ev(() => !!document.querySelector('[data-testid="v6e-chooser"]'));
    await ev((i) => window.__rig.store.set(`songs.${i}.drone.mode`, 'synth'), id);
    await until((s) => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value === 'synth', src);
    // S1: the first Esc empties the search box, the second is Cancel (nothing written, the choice back to Synth)
    await open();
    await page.fill(tid('v6e-ch-search'), 'pad');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
    assert.equal(await isOpen(), true, 'the first Esc empties the search box');
    assert.equal(await ev(() => document.querySelector('[data-testid="v6e-ch-search"]').value), '');
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6e-chooser"]'));
    assert.deepEqual(await drone(), { mode: 'synth', instrument: null });
    await until((s) => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value === 'synth', src);
    // a later Esc is not the closed chooser's (its handler went with it): the panel stays as it is
    assert.equal(await ev(() => window.__rig.store.currentSong().drone.mode), 'synth');
    // S1: a click outside the dialog (the top bar) is Cancel too
    await open();
    const p = await ev(() => {
      const back = document.querySelector('[data-testid="v6e-chooser-back"]');
      for (let y = 4; y < 80; y += 6) {
        for (let px = 300; px < 1000; px += 40) {
          const el = document.elementFromPoint(px, y);
          if (el && !back.contains(el) && !el.closest('.ev2-bottom, [data-note], #toasts, button, input, a')) {
            return { x: px, y };
          }
        }
      }
      return null;
    });
    assert.ok(p, 'a spot outside the chooser');
    await page.mouse.click(p.x, p.y);
    await until(() => !document.querySelector('[data-testid="v6e-chooser"]'));
    assert.deepEqual(await drone(), { mode: 'synth', instrument: null });
    // S4: a pad kept with My Pads or Off chosen: no pad row, no browser note
    await ev((i) => {
      window.__rig.store.set(`songs.${i}.drone.instrument`, { type: 'sampler', id: 'user:test-pad' });
      window.__rig.store.set(`songs.${i}.drone.mode`, 'files');
    }, id);
    await until((s) => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value === 'files', src);
    const shows = () => ev(() => ({
      row: !document.querySelector('[data-testid="v6e-drone-padrow"]').hidden,
      note: !document.querySelector('[data-testid="v6e-drone-padnote"]').hidden,
    }));
    assert.deepEqual(await shows(), { row: false, note: false }, 'My Pads');
    await ev((i) => window.__rig.store.set(`songs.${i}.drone.mode`, 'off'), id);
    await page.waitForTimeout(100);
    assert.deepEqual(await shows(), { row: false, note: false }, 'Off');
    await ev((i) => window.__rig.store.set(`songs.${i}.drone.mode`, 'synth'), id);
    await until((s) => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value === 'pad', src);
    assert.deepEqual(await shows(), { row: true, note: true }, 'the pad plays (in the app; the note in a browser)');
    await ev((i) => window.__rig.store.set(`songs.${i}.drone.instrument`, null), id);
    await until(() => document.querySelector('[data-testid="v6e-drone-padrow"]').hidden);
  });
  await T('DRONESPEED (D63): the Speed row shows only while a pad instrument is the sound; the slider writes '
    + 'song.drone.padSpeed (log 0.5x..2x), a key press steps 0.05, double-click and 1x put it back to absent',
  async () => {
    const id = await ev(() => window.__rig.store.currentSong().id);
    const speedOf = () => ev(() => {
      const d = window.__rig.store.currentSong().drone;
      return 'padSpeed' in d ? d.padSpeed : 'absent';
    });
    const rowShown = () => ev(() => ({
      row: !document.querySelector('[data-testid="v6e-drone-speedrow"]').hidden,
      hint: !document.querySelector('[data-testid="v6e-drone-speedhint"]').hidden,
    }));
    const slider = '[data-testid="v6e-drone-speed"] input[type="range"]';
    const slide = (pos) => ev(({ sel, p }) => {
      const el = document.querySelector(sel);
      el.value = String(p);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, { sel: slider, p: pos });
    const text = () => ev((sel) => document.querySelector(sel).getAttribute('aria-valuetext'), slider);
    // Synth (no instrument), My Pads and Off: no Speed row
    await ev((i) => {
      window.__rig.store.set(`songs.${i}.drone.instrument`, null);
      window.__rig.store.set(`songs.${i}.drone.mode`, 'synth');
    }, id);
    await until((s) => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value === 'synth', src);
    assert.deepEqual(await rowShown(), { row: false, hint: false }, 'Synth');
    await ev((i) => {
      window.__rig.store.set(`songs.${i}.drone.instrument`, { type: 'sampler', id: 'user:test-pad' });
      window.__rig.store.set(`songs.${i}.drone.mode`, 'files');
    }, id);
    await until((s) => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value === 'files', src);
    assert.deepEqual(await rowShown(), { row: false, hint: false }, 'My Pads (a pad kept unshown)');
    await ev((i) => window.__rig.store.set(`songs.${i}.drone.mode`, 'off'), id);
    await page.waitForTimeout(100);
    assert.deepEqual(await rowShown(), { row: false, hint: false }, 'Off');
    // the pad instrument plays: the row, at 1x, its reset disabled
    await ev((i) => window.__rig.store.set(`songs.${i}.drone.mode`, 'synth'), id);
    await until((s) => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value === 'pad', src);
    assert.deepEqual(await rowShown(), { row: true, hint: true }, 'Pad instrument');
    assert.equal(await speedOf(), 'absent');
    assert.match(await text(), /As recorded 1×/);
    assert.equal(await ev(() => document.querySelector('[data-testid="v6e-drone-speedreset"]').disabled), true);
    // the slider writes the store: its ends are 0.5x and 2x, the middle of the (log) track is 1x
    await slide(1000);
    await until(() => window.__rig.store.currentSong().drone.padSpeed === 2);
    assert.match(await text(), /Faster 2×/);
    await slide(0);
    await until(() => window.__rig.store.currentSong().drone.padSpeed === 0.5);
    assert.match(await text(), /Slower 0.5×/);
    await slide(500);
    await until(() => !('padSpeed' in window.__rig.store.currentSong().drone));
    await slide(750);
    await until(() => window.__rig.store.currentSong().drone.padSpeed > 1);
    const mid = await speedOf();
    assert.ok(Math.abs(mid - Math.SQRT2) < 0.03, `three quarters of the track is about 1.41x: ${mid}`);
    // the web engine ignores it: its synth drone keeps playing
    assert.equal(await ev(() => window.__rig.engine.drone.cfg.mode), 'synth');
    // double-click: back to 1x (absent). Dispatched: a real one lands mid-track, which is 1x already
    await ev((sel) => document.querySelector(sel).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), slider);
    await until(() => !('padSpeed' in window.__rig.store.currentSong().drone));
    // an outside write shows; the 1x button removes it
    await ev((i) => window.__rig.store.set(`songs.${i}.drone.padSpeed`, 1.5), id);
    await until((sel) => /1.5×/.test(document.querySelector(sel).getAttribute('aria-valuetext')), slider);
    assert.equal(await ev(() => document.querySelector('[data-testid="v6e-drone-speedreset"]').disabled), false);
    await page.click(tid('v6e-drone-speedreset'));
    await until(() => !('padSpeed' in window.__rig.store.currentSong().drone));
    assert.match(await text(), /As recorded 1×/);
    // skeptic N1: the keyboard: one press is one 0.05 step (Page Up / Down five, Home / End the ends), announced
    const key = async (k, want, words) => {
      await page.keyboard.press(k);
      await until((w) => {
        const d = window.__rig.store.currentSong().drone;
        return Math.abs(('padSpeed' in d ? d.padSpeed : 1) - w) < 1e-9;
      }, want);
      assert.match(await text(), words, `${k} to ${want}`);
    };
    await page.focus(slider);
    await key('ArrowRight', 1.05, /Faster 1.05×/);
    await key('ArrowUp', 1.1, /Faster 1.1×/);
    await key('ArrowLeft', 1.05, /Faster 1.05×/);
    await key('ArrowDown', 1, /As recorded 1×/);
    assert.equal(await speedOf(), 'absent');
    await key('ArrowLeft', 0.95, /Slower 0.95×/);
    await key('PageDown', 0.7, /Slower 0.7×/);
    await key('Home', 0.5, /Slower 0.5×/);
    await key('ArrowLeft', 0.5, /Slower 0.5×/);
    await key('End', 2, /Faster 2×/);
    await key('ArrowRight', 2, /Faster 2×/);
    await key('PageUp', 2, /Faster 2×/);
    // skeptic R2-N3: a modifier held changes nothing (the native one-position step never runs)
    await key('Alt+ArrowLeft', 1.95, /Faster 1.95×/);
    await key('Control+ArrowLeft', 1.9, /Faster 1.9×/);
    await key('Meta+ArrowLeft', 1.85, /Faster 1.85×/);
    await key('Shift+ArrowRight', 1.9, /Faster 1.9×/);
    await key('Alt+End', 2, /Faster 2×/);
    await ev((i) => window.__rig.store.set(`songs.${i}.drone.padSpeed`, 1.37), id);  // between two steps
    await until((sel) => /1.37×/.test(document.querySelector(sel).getAttribute('aria-valuetext')), slider);
    await key('ArrowLeft', 1.35, /Faster 1.35×/);
    await ev((i) => window.__rig.store.set(`songs.${i}.drone.padSpeed`, 1.37), id);
    await until((sel) => /1.37×/.test(document.querySelector(sel).getAttribute('aria-valuetext')), slider);
    await key('ArrowRight', 1.4, /Faster 1.4×/);
    await page.click(tid('v6e-drone-speedreset'));
    await until(() => !('padSpeed' in window.__rig.store.currentSong().drone));
    // a speed kept with Synth chosen: the row goes (the native core ignores it without a pad)
    await ev((i) => window.__rig.store.set(`songs.${i}.drone.padSpeed`, 0.75), id);
    await page.click(`${src} button[data-value="synth"]`);
    await until(() => !window.__rig.store.currentSong().drone.instrument);
    assert.deepEqual(await rowShown(), { row: false, hint: false }, 'Synth again');
    await ev((i) => window.__rig.store.set(`songs.${i}.drone.padSpeed`, null), id);
  });
  // DRONEPICK (2.1.x) replaced DRONEPAD-SB (2.0.1): the sidebar's Pad no longer leaves Perform for Edit's chooser;
  // DRONECHOOSE (2.1.2): the Sound button opens the full-screen Drone sound chooser over Perform (no popover menu),
  // with Edit's pad chooser's pads in it
  await T('DRONECHOOSE: Perform sidebar › Drone › the Sound button opens the Drone sound chooser over Perform (no trip '
    + 'to Edit); its pads are Edit’s pad chooser’s; Use applies a pad; Synth drops it; Edit’s own choice still works',
  async () => {
    const id = await ev(() => window.__rig.store.currentSong().id);
    // the pads Edit's chooser lists (every kind of its pads-only list)
    await toEdit();
    await ev(() => window.__rig.views.edit.editState.select('drone'));
    await until(() => !!document.querySelector('.v6e-host[data-panel="drone"] [data-testid="v6e-drone"]'));
    await page.click(tid('v6e-drone-cat-pads'));
    await until((s) => !!document.querySelector(s), src);
    await ev((i) => {
      window.__rig.store.set(`songs.${i}.drone.instrument`, null);
      window.__rig.store.set(`songs.${i}.drone.mode`, 'synth');
    }, id);
    await page.click(`${src} button[data-value="pad"]`);
    await until(() => !!document.querySelector('[data-testid="v6e-chooser"]'));
    const chooserPads = new Set();
    const kinds = await ev(() => [...document
      .querySelectorAll('[data-testid="v6e-ch-cats"] [data-kind]:not([disabled])')].map((b) => b.dataset.kind));
    for (const kd of kinds.length ? kinds : [null]) {
      if (kd !== null) await page.click(`[data-testid="v6e-ch-cats"] [data-kind="${kd}"]`);
      for (const v of await ev(() => [...document.querySelectorAll('.v6e-ch-tile[data-value]')]
        .map((t) => t.dataset.value))) chooserPads.add(v);
    }
    assert.equal(await page.textContent('.v6e-ch-title'), 'Drone sound', 'the shared wording (drone-chooser.js)');
    await page.click(tid('v6e-ch-cancel'));
    await until(() => !document.querySelector('[data-testid="v6e-chooser"]'));
    assert.ok(chooserPads.size > 0);
    // Perform: the button opens the chooser over Perform, Perform stays
    await ev(() => window.__rig.ctx.setView('perform'));
    await until(() => document.body.dataset.view === 'perform');
    await page.click(tid('v6-sb-tab-drone'));
    await until(() => document.querySelector('[data-testid="v6-drone-sound"]')?.dataset.sound === 'synth');
    await page.click(tid('v6-drone-sound'));
    const DC = '[data-testid="v6-dchoose"]';
    await until((dc) => !!document.querySelector(`${dc} [data-testid="v6e-chooser"]`), DC);
    assert.equal(await ev(() => document.body.dataset.view), 'perform', 'no trip to Edit');
    const pkinds = await ev((dc) => [...document.querySelectorAll(`${dc} .v6e-ch-cat[data-kind]`)]
      .map((b) => b.dataset.kind), DC);
    const menuPads = new Set();
    const showKind = (kd) => ev(({ dc, kd }) => [...document.querySelectorAll(`${dc} .v6e-ch-cat[data-kind]`)]
      .find((b) => b.dataset.kind === kd).click(), { dc: DC, kd });
    for (const kd of pkinds) {
      await showKind(kd);
      for (const v of await ev((dc) => [...document.querySelectorAll(`${dc} .v6e-ch-tile`)]
        .map((t) => t.dataset.value), DC)) if (!v.startsWith('drone:')) menuPads.add(v);
    }
    assert.deepEqual([...menuPads].sort(), [...chooserPads].sort(), 'the same pads as Edit’s chooser');
    const pick = menuPads.has('synth:warm-pad') ? 'synth:warm-pad' : [...menuPads][0];
    for (const kd of pkinds) {
      await showKind(kd);
      if (await page.$(`${DC} .v6e-ch-tile[data-value="${pick}"]`)) break;
    }
    await page.click(`${DC} .v6e-ch-tile[data-value="${pick}"]`);
    await page.click(`${DC} [data-testid="v6e-ch-use"]`);
    await until((dc) => !document.querySelector(dc), DC);
    const k = pick.indexOf(':');
    await until(() => !!window.__rig.store.currentSong().drone.instrument);
    assert.deepEqual(await drone(), { mode: 'synth', instrument: { type: pick.slice(0, k), id: pick.slice(k + 1) } });
    await until(() => document.querySelector('[data-testid="v6-drone-sound"]').dataset.sound === 'pad');
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-drone-follow"]').hidden), true,
      'no Follow chords while a pad plays');
    assert.equal(await ev(() => document.body.dataset.view), 'perform');
    // Edit's My Pads shows the same choice (the Speed row and the pad's name)
    await toEdit();
    await ev(() => window.__rig.views.edit.editState.select('drone'));
    await page.click(tid('v6e-drone-cat-pads'));
    await until((s) => document.querySelector(`${s} [aria-checked="true"]`)?.dataset.value === 'pad', src);
    assert.equal(await page.isVisible(tid('v6e-drone-speedrow')), true);
    // Synth from the sidebar's chooser: the pad goes
    await ev(() => window.__rig.ctx.setView('perform'));
    await until(() => document.body.dataset.view === 'perform');
    await page.click(tid('v6-sb-tab-drone'));
    await page.click(tid('v6-drone-sound'));
    await until((dc) => !!document.querySelector(dc), DC);
    await showKind('src');
    await page.click(`${DC} .v6e-ch-tile[data-value="drone:synth"]`);
    await page.click(`${DC} [data-testid="v6e-ch-use"]`);
    await until(() => !window.__rig.store.currentSong().drone.instrument);
    assert.deepEqual(await drone(), { mode: 'synth', instrument: null });
    await until((dc) => !document.querySelector(dc), DC);
  });
}
