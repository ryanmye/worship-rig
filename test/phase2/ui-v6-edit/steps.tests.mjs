// SEQ (D106): v6 Edit › instrument › Chord & Arp › Step pattern (slots.<i>.steps, arpSwing, arp 'steps') and Voices › Key
// note (keyNote). Run from run.mjs on its page, whose engine is the browser's own: marked as the 2.0 core here, as the
// row isn't there without it.
import path from 'node:path';

/** @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled, SHOTS} */
export async function stepEditTests({ T, page, ev, until, tid, toEdit, assert, settled, SHOTS }) {
  const slot = () => ev(() => {
    const s = window.__rig.store.currentSong().patch.slots[0];
    return Object.fromEntries(['arp', 'arpRate', 'steps', 'arpSwing', 'mono', 'keyNote'].filter((k) => k in s)
      .map((k) => [k, s[k]]));
  });
  const words = async () => ((await slot()).steps || '').match(/.{4}/g) || [];
  const shown = (id) => ev((t) => !!document.querySelector(`[data-testid="${t}"]`)?.offsetParent, id);
  const press = (id, label) => page.click(`${tid(id)} button:text-is("${label}")`);
  const cell = (i) => ev((n) => {
    const c = document.querySelector(`[data-testid="v6e-steps"] [data-step="${n}"]`);
    c.scrollIntoView({ block: 'nearest' });
    const r = c.firstElementChild.getBoundingClientRect();
    return { x: r.left + r.width / 2, top: r.top, bottom: r.bottom, h: r.height };
  }, i);
  const open = async (cat) => {
    await ev(() => window.__rig.views.edit.editState.select('drone'));
    await ev(() => window.__rig.views.edit.editState.select('slot:0'));
    await page.click(tid(`v6e-cat-${cat}`));
  };
  const reset = () => ev(() => {
    window.__rig.ctx.setView('perform');
    window.__rig.store.resetToFactory(window.__rig.store.currentSong().id);
  });

  await T('SEQ (D106): Step pattern: only with the core that plays it; drawn, picked, started from; words, 44 px; Key note',
    async () => {
      await reset();
      await toEdit();
      await settled?.();
      await open('notes');
      assert.equal(await shown('v6e-steps-on'), false, 'the browser’s engine has none');
      await open('adv');
      assert.equal(await ev(() => document.querySelectorAll('[data-testid="v6e-voices"] button').length), 3);
      await ev(() => Object.defineProperty(window.__rig.engine, 'stepPatterns', { value: true, configurable: true }));
      try {
        await open('notes');
        assert.equal(await shown('v6e-steps-on'), true);
        assert.equal(await shown('v6e-steps'), false, 'off is quiet');
        await page.click(tid('v6e-steps-on'));
        await until(() => window.__rig.store.currentSong().patch.slots[0].arp === 'steps');
        assert.deepEqual([await shown('v6e-steps'), await shown('v6e-arp-order'), await shown('v6e-arp-octaves'),
          await shown('v6e-arp-length')], [true, false, false, false]);
        assert.deepEqual(await slot(), { arp: 'steps', mono: 'off' }, 'steady eighths = the default = absent');
        assert.equal(await ev(() => document.querySelector('[data-testid="v6e-stage"] .v6-nfx').textContent), 'Steps');
        assert.match(await page.textContent(tid('v6e-cat-notes')), /Steps 1\/8/);
        assert.match(await page.textContent(tid('v6e-arp-say')), /the steps play its notes at/);

        // a finger drawn across: heights are strengths, every step on the way gets one, down to the floor rests
        const [a, d] = [await cell(0), await cell(3)];
        await page.mouse.move(a.x, a.bottom - a.h * 0.9);
        await page.mouse.down();
        await page.mouse.move(a.x, a.bottom - a.h * 0.5, { steps: 4 });
        await page.mouse.move(d.x, d.bottom - d.h * 0.5, { steps: 2 });
        await page.mouse.move(d.x, d.bottom - 1, { steps: 4 });
        await page.mouse.up();
        const drawn = await words();
        for (const i of [0, 1, 2]) assert.ok(Math.abs(Number(drawn[i].slice(1, 3)) - 50) <= 2, drawn[i]);
        assert.equal(drawn[3][0], '.');
        assert.equal(drawn[4], 'a807', 'no other step moved');
        // up again it plays what is beside it
        await page.mouse.move(d.x, d.bottom - 4);
        await page.mouse.down();
        await page.mouse.move(d.x, d.bottom - d.h * 0.7, { steps: 5 });
        await page.mouse.up();
        assert.match((await words())[3], /^a(6[89]|7[012])/);

        // a tap picks a step; what it plays and how long
        const e = await cell(5);
        await page.mouse.click(e.x, e.bottom - 10);
        assert.match(await page.textContent(tid('v6e-step-plays')), /Step 6 plays/);
        await press('v6e-step-plays', 'High');
        await press('v6e-step-length', 'Short');
        assert.equal((await words())[5], 'h603');
        await page.focus(`${tid('v6e-steps')} [data-step="5"]`);
        await page.keyboard.press('ArrowUp');
        await page.keyboard.press('ArrowRight');
        await press('v6e-step-plays', 'Hold');
        assert.deepEqual((await words()).slice(5, 7), ['h653', '-727']);
        assert.equal(await ev(() => document.querySelector('[data-step="6"]').getAttribute('aria-valuetext')), 'goes on');

        await press('v6e-steps-start', 'Dotted pulse');
        assert.equal((await slot()).arpRate, '1/16');
        assert.equal((await words()).length, 16);
        await press('v6e-steps-count', '32');
        assert.equal((await words()).length, 32);
        await press('v6e-steps-start', 'Two-bar line');
        assert.equal(await shown('v6e-steps-swing'), true);
        // a meter that a bar of steps doesn't fill says so
        await ev(() => window.__rig.store.set('song.timeSig', '3/4'));
        await until(() => /In 3\/4 the first 12 steps play/.test(
          document.querySelector('[data-testid="v6e-steps-say"]').textContent));
        assert.equal(await ev(() => document.querySelectorAll('.v6e-step.unused').length), 4);
        await ev(() => window.__rig.store.set('song.timeSig', '4/4'));

        for (const [w, hgt] of [[1280, 800], [1024, 700], [820, 1180]]) {
          await page.setViewportSize({ width: w, height: hgt });
          await page.waitForTimeout(150);
          if (process.env.UI6E_SHOTS) await page.screenshot({ path: path.join(SHOTS, `steps-${w}.png`) });
          const bad = await ev(() => {
            const pane = document.querySelector('[data-testid="v6e-notes"]');
            const small = [...pane.querySelectorAll('button, input, .v6e-step')].filter((b) => b.offsetParent)
              .filter((b) => b.getBoundingClientRect().height < 43.5
                || (b.matches('.v6e-step') && b.getBoundingClientRect().width < 43.5))
              .map((b) => b.textContent || b.type);
            const cont = document.querySelector('[data-testid="v6e-ccont"]');
            return [...small, ...(cont.scrollWidth > cont.clientWidth + 1 ? ['sideways'] : [])];
          });
          assert.deepEqual(bad, [], `${w} x ${hgt}`);
        }
        await page.setViewportSize({ width: 1280, height: 800 });
        // the arpeggiator and the pattern are one or the other
        await page.click(tid('v6e-arp'));
        await until(() => window.__rig.store.currentSong().patch.slots[0].arp === 'up');
        assert.equal(await shown('v6e-steps'), false);
        await page.click(tid('v6e-arp'));

        await open('adv');
        await press('v6e-voices', 'Key note');
        let s = await slot();
        assert.deepEqual([s.mono, s.keyNote], ['lowest', true]);
        assert.match(await page.textContent(tid('v6e-cat-adv')), /Key note/);
        await press('v6e-voices', 'Chords');
        s = await slot();
        assert.deepEqual([s.mono, 'keyNote' in s], ['off', false]);
      } finally {
        await page.setViewportSize({ width: 1280, height: 800 });
        await ev(() => delete window.__rig.engine.stepPatterns);
        await reset();
        await toEdit();
        await settled?.();
      }
    });
}
