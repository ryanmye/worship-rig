// ARP (2.6, D76): v6 Edit › instrument › Chord & Arp (slots.<i>.chord, chordBass, arp, arpRate, arpOctaves, arpLength) and
// the sign on the strip. Run from run.mjs on its page, whose engine is the browser's own: Edit says it doesn't play there.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, toEdit, assert, settled}
 */
export async function noteFxEditTests(x) {
  const { T, page, ev, until, tid, toEdit, assert, settled } = x;
  const text = (id) => page.textContent(tid(id));
  const press = (id, label) => page.click(`${tid(id)} button:text-is("${label}")`);
  const slot = () => ev(() => {
    const s = window.__rig.store.currentSong().patch.slots[0];
    return Object.fromEntries(['chord', 'chordBass', 'arp', 'arpRate', 'arpOctaves', 'arpLength']
      .filter((k) => k in s).map((k) => [k, s[k]]));
  });
  const shown = (id) => ev((t) => !!document.querySelector(`[data-testid="${t}"]`)?.offsetParent, id);

  await T('ARP (D76): Chord & Arp: the switches write the song, off = absent, words, summary, sign, 44 px, no overflow',
    async () => {
      await ev(() => {
        window.__rig.ctx.setView('perform');
        window.__rig.store.resetToFactory(window.__rig.store.currentSong().id);
      });
      await toEdit();
      await settled?.();
      await ev(() => window.__rig.views.edit.editState.select('slot:0'));
      await page.click(tid('v6e-cat-notes'));
      await until(() => !!document.querySelector('[data-testid="v6e-notes"]'));
      assert.match(await text('v6e-cat-notes'), /Off/);
      assert.deepEqual([await shown('v6e-chord-bass'), await shown('v6e-arp-order')], [false, false], 'off is quiet');
      assert.equal(await ev(() => document.querySelector('[data-testid="v6e-stage"] .v6-nfx').hidden), true);

      await press('v6e-chord', 'Add9');
      await until(() => window.__rig.store.currentSong().patch.slots[0].chord === 'add9');
      await page.click(tid('v6e-chord-bass'));
      const key = await ev(() => {
        const s = window.__rig.store.currentSong();
        return [s.hearIn, !!s.minor];
      });
      assert.match(await text('v6e-chord-say'), new RegExp('One key plays a chord in \\S+\\. A key outside'), String(key));
      assert.match(await text('v6e-chord-say'), /In this browser.*Worship Rig app/);
      await page.click(tid('v6e-arp'));
      // every sound starts on Up, a piano too; Piano is one of the orders
      assert.equal(await ev(() => window.__rig.store.currentSong().patch.slots[0].instrument.id), 'salamander-piano');
      await until(() => window.__rig.store.currentSong().patch.slots[0].arp === 'up');
      await page.selectOption(`${tid('v6e-arp-order')} select`, { label: 'Piano' });
      await until(() => window.__rig.store.currentSong().patch.slots[0].arp === 'piano');
      assert.match(await text('v6e-arp-say'), /the piano plays around them/);
      await page.selectOption(`${tid('v6e-arp-order')} select`, { label: 'Down' });
      await press('v6e-arp-rate', '1/8 triplet');
      await press('v6e-arp-octaves', '2');
      await ev(() => {
        const i = document.querySelector('[data-testid="v6e-arp-length"] input');
        i.value = String(Number(i.min) + (Number(i.max) - Number(i.min)) * 0.5);
        i.dispatchEvent(new Event('input', { bubbles: true }));
        i.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const feel = (at) => ev((x) => {
        const i = document.querySelector('[data-testid="v6e-arp-feel"] input');
        i.value = String(Number(i.min) + (Number(i.max) - Number(i.min)) * x);
        i.dispatchEvent(new Event('input', { bubbles: true }));
        i.dispatchEvent(new Event('change', { bubbles: true }));
      }, at);
      assert.match(await text('v6e-arp-feel'), /Played/);
      await feel(0);
      await until(() => window.__rig.store.currentSong().patch.slots[0].arpFeel === 0);
      assert.match(await text('v6e-arp-feel'), /Exact/);
      await feel(0.5);
      await until(() => !('arpFeel' in window.__rig.store.currentSong().patch.slots[0]));
      assert.deepEqual(await slot(), { chord: 'add9', chordBass: true, arp: 'down', arpRate: '1/8t', arpOctaves: 2,
        arpLength: 0.55 });
      await until(() => /Chord Add9 · Arp Down 1\/8t/.test(document.querySelector('[data-testid="v6e-cat-notes"]')
        .textContent));
      assert.match(await text('v6e-arp-say'), /Hold a key: they play in turn at/);
      assert.equal(await ev(() => document.querySelector('[data-testid="v6e-cat-notes"] .v6e-cd').hidden), false);
      assert.equal(await ev(() => document.querySelector('[data-testid="v6e-stage"] .v6-nfx').textContent), 'Chord + Arp');
      for (const [w, hgt] of [[1280, 800], [1024, 700], [820, 1180]]) {
        await page.setViewportSize({ width: w, height: hgt });
        await page.waitForTimeout(150);
        const bad = await ev(() => {
          const pane = document.querySelector('[data-testid="v6e-notes"]');
          const small = [...pane.querySelectorAll('button, input')].filter((b) => b.offsetParent
            && b.getBoundingClientRect().height < 43.5).map((b) => b.textContent || b.type);
          const cont = document.querySelector('[data-testid="v6e-ccont"]');
          return [...small, ...(cont.scrollWidth > cont.clientWidth + 1 ? ['sideways'] : [])];
        });
        assert.deepEqual(bad, [], `${w} x ${hgt}`);
      }
      await page.setViewportSize({ width: 1280, height: 800 });
      // off and on again keeps the order; back at the defaults nothing is stored
      await page.click(tid('v6e-arp'));
      await until(() => !('arp' in window.__rig.store.currentSong().patch.slots[0]));
      await page.click(tid('v6e-arp'));
      await until(() => window.__rig.store.currentSong().patch.slots[0].arp === 'down');
      await page.click(tid('v6e-arp'));
      await press('v6e-chord', 'Off');
      await until(() => !('chord' in window.__rig.store.currentSong().patch.slots[0]));
      assert.equal(await ev(() => document.querySelector('[data-testid="v6e-stage"] .v6-nfx').hidden), true);
      await ev(() => {
        window.__rig.ctx.setView('perform');
        window.__rig.store.resetToFactory(window.__rig.store.currentSong().id);
      });
      await toEdit();
      await settled?.();
    });
}
