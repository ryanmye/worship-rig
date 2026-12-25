// KNOB (2.13, D109): the one knob on Perform's strips and beside the name in Edit: drag, tap for the big one, its two buttons
// and "As saved", the keyboard, 44 px, nothing over the fader or off the screen, Learn mode. Run from run.mjs on its page.

/** @param {object} x run.mjs's helpers: {T, page, ev, until, tid, settled, assert} */
export async function knobTests(x) {
  const { T, page, ev, until, tid, settled, assert } = x;
  const knob = () => ev(() => window.__rig.store.currentSong().patch.slots[0].knob);
  const box = async (id) => page.locator(tid(id)).boundingBox();

  await T('KNOB (D109): Perform: drag, tap, the big one, As saved, the keyboard; it fits beside the fader; Edit has it too', async () => {
    await ev(() => {
      const st = window.__rig.store;
      st.resetToFactory(st.currentSong().id);
      window.__rig.ctx.setView('perform');
      st.set('slots.0.instrument', { type: 'sampler', id: 'salamander-piano' });
    });
    await settled?.();
    assert.equal(await knob(), undefined);
    assert.equal(await page.getAttribute(tid('v6-knob-0'), 'aria-valuetext'), 'As saved');
    await page.waitForTimeout(400); // the strips take their height once the hints above them have gone
    const b = await box('v6-knob-0');
    const at = [b.x + b.width / 2, b.y + b.height / 2];
    await page.mouse.move(...at);
    await page.mouse.down();
    await page.mouse.move(at[0] - 30, at[1] + 25, { steps: 4 });
    await page.mouse.up();
    await until(() => window.__rig.store.currentSong().patch.slots[0].knob === -0.5);
    assert.equal(await ev(() => !!document.querySelector('[data-testid="v6-knob-0-pop"]')), false, 'a drag is no tap');
    assert.equal(await page.getAttribute(tid('v6-knob-0'), 'aria-valuetext'), 'Darker');
    // nothing by accident: no focus stays on it (a page turner's arrows would turn it), a right-click or Ctrl-click neither starts
    // MIDI Learn nor turns it, and a release nobody saw ends the drag
    assert.equal(await ev(() => document.activeElement?.closest('.v6-kn') || null), null, 'the focus stays free for the pedal');
    const learning = () => ev(() => document.body.classList.contains('v6-learning'));
    await page.mouse.click(...at, { button: 'right' });
    assert.equal(await learning(), false);
    await page.keyboard.down('Control');
    await page.mouse.down();
    await page.mouse.move(at[0] + 40, at[1], { steps: 3 });
    await page.mouse.up();
    await page.keyboard.up('Control');
    assert.deepEqual([await learning(), await knob()], [false, -0.5]);
    await ev(() => {
      const el = document.querySelector('[data-testid="v6-knob-0"]');
      const r = el.getBoundingClientRect();
      const e = (n, dx, buttons) => el.dispatchEvent(new PointerEvent(n, { pointerId: 1, pointerType: 'mouse', bubbles: true, cancelable: true,
        button: 0, buttons, clientX: r.x + 22 + dx, clientY: r.y + 22 }));
      e('pointerdown', 0, 1);
      e('pointermove', 40, 0);
      e('pointermove', 60, 0);
    });
    assert.equal(await knob(), -0.5);
    // the strip's own fader and sends still show what is saved
    const was = await ev(() => window.__rig.store.currentSong().patch.slots[0].sends.reverb);
    assert.match(await page.textContent(tid('v6-space-0')), new RegExp(`${Math.round(was * 100)}%`));

    await page.mouse.click(...at);
    await until(() => !!document.querySelector('[data-testid="v6-knob-0-pop"]'));
    await page.click(tid('v6-knob-0-more'));
    await until(() => window.__rig.store.currentSong().patch.slots[0].knob === -0.4);
    await page.click(tid('v6-knob-0-back'));
    await until(() => !('knob' in window.__rig.store.currentSong().patch.slots[0]));
    assert.equal(await page.textContent(tid('v6-knob-0-state')), 'As saved');
    assert.equal(await page.isDisabled(tid('v6-knob-0-back')), true);
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6-knob-0-pop"]'));

    // a finger, and anybody under Lock, opens the big one but never turns it on the strip
    const press = (type) => ev(({ t, pt }) => {
      const el = document.querySelector('[data-testid="v6-knob-0"]');
      const r = el.getBoundingClientRect();
      const e = (n, dy) => el.dispatchEvent(new PointerEvent(n, { pointerId: 7, pointerType: pt, bubbles: true, cancelable: true,
        clientX: r.x + 22, clientY: r.y + 22 + dy }));
      e('pointerdown', 0);
      if (t === 'drag') for (const dy of [-10, -30, -60]) e('pointermove', dy);
      e('pointerup', t === 'drag' ? -60 : 0);
      const early = !!document.querySelector('[data-testid="v6-knob-0-pop"]');
      el.click();
      return early;
    }, { t: type, pt: 'touch' });
    await press('drag');
    assert.deepEqual([await knob(), await ev(() => !!document.querySelector('[data-testid="v6-knob-0-pop"]'))], [undefined, false]);
    assert.equal(await press('tap'), false, 'not before the click, which would press what opened under the finger');
    await until(() => !!document.querySelector('[data-testid="v6-knob-0-pop"]'));
    await page.keyboard.press('Escape');
    await ev(() => window.__rig.store.set('settings.performLock', true));
    await page.mouse.move(...at);
    await page.mouse.down();
    await page.mouse.move(at[0], at[1] - 40, { steps: 4 });
    await page.mouse.up();
    assert.equal(await knob(), undefined, 'Lock');
    await page.mouse.click(...at);
    await until(() => !!document.querySelector('[data-testid="v6-knob-0-pop"]'));
    await page.click(tid('v6-knob-0-more'));
    await until(() => window.__rig.store.currentSong().patch.slots[0].knob === 0.1);
    await page.click(tid('v6-knob-0-back'));
    await page.keyboard.press('Escape');
    await ev(() => window.__rig.store.set('settings.performLock', false));

    // sixteen sounds: the dial is a few pixels from the fader's thumb, and a drag that misses the thumb moves nothing
    await ev(() => {
      const st = window.__rig.store;
      const id = st.currentSong().id;
      while (st.currentSong().patch.slots.length < 16) st.addSlot(id);
      for (let i = 0; i < 16; i++) if (!st.currentSong().patch.slots[i]) st.set(`songs.${id}.patch.slots.${i}`, { instrument: { type: 'synth', id: 'warm-pad' } });
    });
    await until(() => document.querySelectorAll('.v6-strip:not([hidden])').length === 16);
    await page.waitForTimeout(300);
    const near = await ev(() => {
      const k = document.querySelector('[data-testid="v6-knob-0"]').getBoundingClientRect();
      const f = document.querySelector('[data-testid="v6-fader-0"] input').getBoundingClientRect();
      return { x: k.x + k.width - 4, y: k.y + k.height / 2, gap: f.x + f.width / 2 - 20 - k.right };
    });
    assert.ok(near.gap >= 0 && near.gap < 12, `the case this is about: ${near.gap}`);
    await page.mouse.move(near.x, near.y);
    await page.mouse.down();
    await page.mouse.move(near.x, near.y - 50, { steps: 4 });
    await page.mouse.up();
    assert.deepEqual([await knob(), await ev(() => !!document.querySelector('[data-testid="v6-knob-0-pop"]'))], [undefined, false]);
    await ev(() => {
      const st = window.__rig.store;
      st.resetToFactory(st.currentSong().id);
      st.set('slots.0.instrument', { type: 'sampler', id: 'salamander-piano' });
    });
    await until(() => document.querySelectorAll('.v6-strip:not([hidden])').length < 8);
    await settled?.();

    const songBefore = await ev(() => window.__rig.store.currentSong().id);
    await page.focus(tid('v6-knob-0'));
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await until(() => window.__rig.store.currentSong().patch.slots[0].knob === 0.1);
    assert.equal(await ev(() => window.__rig.store.currentSong().id), songBefore, 'the arrows turn it, not the song');

    for (const [w, h] of [[1280, 800], [1024, 700], [820, 1180]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(150);
      const k = await box('v6-knob-0');
      assert.ok(k.width >= 44 && k.height >= 44, `${w}: ${k.width}`);
      // the fader's thumb is 40 px wide: all of it stays the fader's, down the whole knob
      const taken = await ev(([y0, y1]) => {
        const f = document.querySelector('[data-testid="v6-fader-0"] input').getBoundingClientRect();
        const mid = f.x + f.width / 2;
        return [y0, (y0 + y1) / 2, y1].some((y) => [-19, 0, 19].some((dx) => document.elementFromPoint(mid + dx, y)
          ?.closest('[data-testid="v6-knob-0"]')));
      }, [k.y + 2, k.y + k.height - 2]);
      assert.equal(taken, false, `${w}: over the fader`);
      await page.click(tid('v6-knob-0'));
      await until(() => !!document.querySelector('[data-testid="v6-knob-0-pop"]'));
      const p = await box('v6-knob-0-pop');
      assert.ok(p.x >= 0 && p.y >= 0 && p.x + p.width <= w && p.y + p.height <= h, `${w}: the big one is on the screen`);
      const small = await ev(() => [...document.querySelectorAll('[data-testid="v6-knob-0-pop"] button')]
        .filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.textContent));
      assert.deepEqual(small, []);
      await page.keyboard.press('Escape');
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    await ev(() => window.__rig.ctx.setView('edit'));
    await until(() => !!window.__rig.views.edit?.editState);
    await ev(() => window.__rig.views.edit.editState.select('slot:0'));
    await until(() => !!document.querySelector('[data-testid="v6e-knob"]')?.offsetParent);
    assert.equal(await page.getAttribute(tid('v6e-knob'), 'aria-valuenow'), '10', 'the same knob');
    assert.equal(await ev(() => document.querySelector('[data-testid="v6e-knob"]').closest('[data-bind]').dataset.bind), 'slots.0.knob');
    await page.focus(tid('v6e-knob'));
    await page.keyboard.press('End');
    await until(() => window.__rig.store.currentSong().patch.slots[0].knob === 1);
    await ev(() => {
      window.__rig.ctx.setView('perform');
      window.__rig.store.resetToFactory(window.__rig.store.currentSong().id);
    });
    await settled?.();
  });
}
