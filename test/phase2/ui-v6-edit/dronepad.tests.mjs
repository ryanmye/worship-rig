// DRONEPAD (D62): v6 Edit › Drone › My Pads' sound choice (app/js/views/v6/edit/drone.js): Synth / My Pads / Pad
// instrument. Pad instrument opens the Change instrument chooser (chooser.js, its existing API + the pads-only
// `filter`, `place` and `keepText` options); Cancel writes nothing and the choice shows the sound as it was; Use
// writes song.drone.instrument ({type, id}) with the mode synth. This suite runs the web engine, which has no pad
// drone: the panel says so (the synth drone plays; the pad plays in the app). Synth removes the instrument.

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
}
