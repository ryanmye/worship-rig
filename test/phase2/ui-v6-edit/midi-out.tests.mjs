// MIDIOUT (2.11, D103): v6 Edit › a sound › Advanced › MIDI out. The page's engine is the browser's own: no row. With it
// marked as the core, and MIDI outputs there, the row writes slots.<i>.midiOut.

/** @param {object} x run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled} */
export async function midiOutEditTests({ T, page, ev, until, tid, toEdit, assert, settled }) {
  await T('MIDIOUT (D103): MIDI out of a sound: shown with an output only, port, channel, program, bank, only the synth; '
    + 'a synth that isn’t there keeps its place', async () => {
    const ports = (list) => ev((names) => {
      const { controller, engine } = window.__rig;
      Object.defineProperty(engine, 'midiOuts', { value: true, configurable: true });
      engine.setMidiOuts = (l) => (window.__moSent = window.__moSent || []).push(l);
      window.__moReal = window.__moReal || controller.midiOutRouting;
      controller.midiOutRouting = () => ({ available: true, ports: names });
      controller.dispatchEvent(new CustomEvent('midi-out-routing'));
    }, list);
    const shown = (id) => ev((s) => (document.querySelector(s)?.getClientRects().length || 0) > 0, tid(id));
    const out = () => ev(() => window.__rig.store.currentSong().patch.slots[0].midiOut);
    await toEdit();
    await settled?.();
    await ev(() => window.__rig.views.edit.editState.select('slot:0'));
    await page.click(tid('v6e-cat-adv'));
    assert.equal(await shown('v6e-midiout'), false, 'the browser');
    try {
      await ports([]);
      assert.equal(await shown('v6e-midiout'), false, 'no output, no row');
      await ports(['Juno', 'Stage']);
      await until((s) => document.querySelector(s)?.getClientRects().length > 0, tid('v6e-midiout'));
      const el = (k, t = 'select') => `${tid(`v6e-midiout-${k}`)} ${t}`;
      assert.deepEqual(await ev((s) => [...document.querySelector(s).options].map((o) => o.textContent), el('port')),
        ['Off', 'Juno', 'Stage']);
      assert.equal(await shown('v6e-midiout-channel'), false, 'the rest waits for a port');
      await page.selectOption(el('port'), 'Juno');
      assert.deepEqual(await out(), { port: 'Juno', channel: 1 });
      await page.selectOption(el('channel'), '3');
      assert.equal(await shown('v6e-midiout-bank'), false);
      await page.fill(el('program', 'input'), '12');
      await page.press(el('program', 'input'), 'Enter');
      await until((s) => document.querySelector(s)?.getClientRects().length > 0, tid('v6e-midiout-bank'));
      await page.fill(`${tid('v6e-midiout-bank')} input >> nth=0`, '5');
      await page.press(`${tid('v6e-midiout-bank')} input >> nth=0`, 'Enter');
      await page.click(tid('v6e-midiout-only'));
      assert.deepEqual(await out(), { port: 'Juno', channel: 3, program: 12, bank: 640, only: true });
      await page.screenshot({ path: '/Users/pengye/Documents/projects/tier2/lanes/midiout/mo.png' });
      await page.fill(el('program', 'input'), '900');
      await page.press(el('program', 'input'), 'Enter');
      assert.deepEqual(await out(), { port: 'Juno', channel: 3, only: true }, 'not a program: none, and no bank');
      assert.equal(await page.inputValue(el('program', 'input')), '');
      assert.match(await page.textContent(tid('v6e-cat-adv')), /Only MIDI Juno/);
      await until(() => window.__moSent?.at(-1)?.[0]?.only === true);
      for (const k of ['port', 'channel']) {
        assert.ok(await ev((s) => document.querySelector(s).getBoundingClientRect().height, el(k)) >= 44, k);
      }
      await ports(['Stage']);
      await until((s) => /“Juno” isn’t connected/.test(document.querySelector(s).textContent), tid('v6e-midiout'));
      assert.equal((await out()).port, 'Juno');
      await page.selectOption(el('port'), '');
      assert.equal(await out(), undefined, 'Off = absent');
    } finally {
      await ev(() => {
        const { controller, engine } = window.__rig;
        controller.midiOutRouting = window.__moReal;
        delete engine.midiOuts;
        delete engine.setMidiOuts;
        controller.dispatchEvent(new CustomEvent('midi-out-routing'));
      });
    }
  });
}
