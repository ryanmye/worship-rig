// DESIGN-P (2.1.x): Ryan's picks from the 2.1.0 UI review on the v6 Perform (UI-n ids, CONTRACT_CHANGES "DESIGN-P").
// Run from run.mjs on its page; UI6_ONLY=DESIGNP runs just these.
//   UI-2   empty places are hidden (strips, pills); + Add fills the first hidden empty place after the last instrument;
//          ◀ / ▶ skip hidden places; a new song has its two instruments only.
//   UI-4   the reverb is "Room" (song bar, strip chips, picker with "Small room", Start here card says "spacebar").
//   UI-5   one Key button; its popover: 12 keys, − / + a semitone, Octave, Back to the original key; Lock: holds.
//   UI-11  no Notes / Setlist buttons in the song bar; the Notes module edits the notes (not under Lock).
//   UI-15  no top-bar Quick on screen; the left column's Quick (and openQuick()) open the sheet beside it.
//   UI-27  BPM + Tap in the song bar; the chord readout only while notes are held.

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, song, settled, hold, setSlots, assert, armPanics}
 */
export async function designpTests(x) {
  const { T, page, ev, until, tid, song, settled, hold, setSlots, assert } = x;
  const toPerform = async () => {
    await ev(() => window.__rig.ctx.closeSettings?.());
    await ev(() => window.__rig.ctx.setView('perform'));
    await until(() => document.body.dataset.view === 'perform' && !document.body.classList.contains('settings-open'));
  };
  /** Select a factory song as shipped (reset to its factory state; not locked). */
  const factory = async (slug) => {
    // library songs carry their own ids; the factory song is the one whose factoryId is factory:<slug>
    const id = await ev((s) => {
      const { store, controller } = window.__rig;
      if (store.get().settings.performLock) store.set('settings.performLock', false);
      const k = Object.keys(store.get().songs).find((i) => store.get().songs[i].factoryId === `factory:${s}`);
      store.resetToFactory(k);
      controller.selectSong(k);
      return k;
    }, slug);
    assert.ok(id, `a library song from factory:${slug}`);
    await until((k) => window.__rig.store.currentSong()?.id === k, id);
    await settled();
  };
  const shownStrips = () => ev(() => [...document.querySelectorAll('.v6-strip')]
    .filter((s) => s.getClientRects().length).map((s) => Number(s.dataset.slot)));
  const visibleText = (re) => ev((src) => [...document.querySelectorAll('[data-testid="v6-perform"] *')]
    .some((e) => e.children.length === 0 && e.getClientRects().length && new RegExp(src).test(e.textContent)), re);

  await T('DESIGNP UI-2: empty places are hidden; + Add fills the hidden place after the last instrument', async () => {
    await toPerform();
    await factory('sunday-pad-piano');
    const s0 = await song();
    assert.equal(s0.patch.slots.length, 4, 'the stored factory song keeps its 4 places');
    assert.deepEqual(s0.patch.slots.map(Boolean), [true, true, false, false]);
    assert.deepEqual(await shownStrips(), [0, 1], 'two strips: the instruments it uses');
    assert.equal(await visibleText('^(Empty|Choose)$'), false, 'no "Empty" strip, no "Choose"');
    assert.equal(await page.isVisible(tid('v6-add')), true, 'the dashed + is there');
    // + Add: the first hidden empty place after the last instrument (2), the chooser over Perform; Cancel → no growth
    await page.click(tid('v6-add'));
    await until(() => window.__rig.views.v6.chooser?.slot === 2);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await until(() => !window.__rig.views.v6.chooser);
    assert.equal((await song()).patch.slots.length, 4, 'a Cancel leaves no extra place');
    assert.deepEqual(await shownStrips(), [0, 1]);
    // fill it: it shows as the third strip
    await ev(() => {
      const { store } = window.__rig;
      store.set(`songs.${store.currentSong().id}.patch.slots.2`, { instrument: { type: 'synth', id: 'strings' } });
    });
    await until(() => document.querySelector('[data-testid="v6-strip-2"]')?.getClientRects().length > 0);
    assert.deepEqual(await shownStrips(), [0, 1, 2]);
    // Prayer Wash: its first place is empty (the wheel names the pad by its index, slots.1.gain): the pad alone shows
    await factory('prayer-wash');
    assert.deepEqual(await shownStrips(), [1]);
    assert.equal(await ev(() => window.__rig.views.v6.strips.length), 4, 'the places are all still there');
    // + Add goes after the pad (place 2), never before it
    await page.click(tid('v6-add'));
    await until(() => window.__rig.views.v6.chooser?.slot === 2);
    await ev(() => window.__rig.views.v6.chooser.close('api'));
    await until(() => !window.__rig.views.v6.chooser);
    await ev(() => {
      const { store } = window.__rig;
      store.set(`songs.${store.currentSong().id}.patch.slots.2`,
        { instrument: { type: 'sampler', id: 'salamander-piano' } });
    });
    await until(() => document.querySelector('[data-testid="v6-strip-2"]')?.getClientRects().length > 0);
    // ◀ Earlier on the piano: past the pad (place 1), not into the hidden place 0; then Earlier is off
    await page.click(tid('v6-more-2'));
    assert.equal(await page.isDisabled(tid('v6-earlier-2')), false);
    assert.equal(await page.isDisabled(tid('v6-later-2')), true, 'nothing on show after it (place 3 is empty)');
    await page.click(tid('v6-earlier-2'));
    await until(() => window.__rig.store.currentSong().patch.slots[1]?.instrument.id === 'salamander-piano');
    assert.deepEqual((await song()).patch.slots.map((sl) => sl?.instrument.id || null),
      [null, 'salamander-piano', 'warm-pad', null]);
    await page.click(tid('v6-more-1'));
    assert.equal(await page.isDisabled(tid('v6-earlier-1')), true, 'the first strip on show: no Earlier');
    await page.keyboard.press('Escape');
    await factory('prayer-wash');
    // a new song: its two instruments, no empty places
    const id = await ev(() => window.__rig.store.addSong());
    assert.deepEqual(await ev((k) => window.__rig.store.get().songs[k].patch.slots.map(Boolean), id), [true, true]);
    await ev((k) => window.__rig.store.deleteSong(k), id);
    await factory('sunday-pad-piano');
  });

  await T('DESIGNP UI-4: the reverb is "Room": song bar, strip chips, picker ("Small room"), Start here card',
    async () => {
      await toPerform();
      await factory('sunday-pad-piano');
      assert.equal(await page.textContent(`${tid('v6-space')} .v6-cap`), 'Room');
      assert.match(await page.textContent(tid('v6-space-0')), /^Room/);
      await page.click(tid('v6-space'));
      await until(() => !!document.querySelector('[data-testid="v6-space-pop"]'));
      assert.equal(await page.textContent(`${tid('v6-space-pop')} .v6-pop-h`), 'Room');
      assert.equal(await page.textContent(`${tid('v6-room-room')} b`), 'Small room');
      await page.click(tid('v6-room-room'));
      await until(() => document.querySelector('[data-testid="v6-space"] .v6-space-t').textContent === 'Small room');
      await page.click(tid('v6-space'));
      await page.click(tid('v6-room-own'));
      await until(() => document.querySelector('[data-testid="v6-space"] .v6-space-t').textContent !== 'Small room');
      // the Start here card: the key is "spacebar", the reverb "Room"
      await ev(() => window.__rig.views.v6.start.card?.reset?.());
      const card = await ev(() => document.querySelector('[data-testid="start-card"]')?.textContent || '');
      if (card) {
        assert.match(card, /spacebar/);
        assert.match(card, /Room in the song bar picks the reverb/);
        assert.doesNotMatch(card, /\bSpace\b/);
      }
      assert.equal(await visibleText('^Space$'), false, 'no "Space" label on Perform');
    });

  await T('DESIGNP UI-5: one Key button: keys, − / + a semitone, Octave, Back to the original key; Lock holds',
    async () => {
      await toPerform();
      await factory('sunday-pad-piano');
      const bar = await ev(() => ({
        trn: !!document.querySelector('[data-testid="v6-songbar"] [data-testid^="v6-transpose"]'),
        txt: document.querySelector('[data-testid="v6-songbar"]').textContent,
      }));
      assert.equal(bar.trn, false, 'no Transpose stepper in the song bar');
      assert.doesNotMatch(bar.txt, /transpose/i);
      const h0 = (await song()).hearIn;
      await page.click(tid('v6-key'));
      await until(() => !!document.querySelector('[data-testid="v6-sing"]'));
      const HG = `${tid('v6-sing')} ${tid('v6-key-hears-grid')}`;
      const PG = `${tid('v6-sing')} ${tid('v6-key-plays-grid')}`;
      assert.equal(await ev((s) => document.querySelectorAll(`${s} .key-btn`).length, HG), 12, 'Band hears: 12 keys');
      assert.equal(await ev((s) => document.querySelectorAll(`${s} .key-btn`).length, PG), 12, 'You play: 12 keys');
      assert.deepEqual(await ev(() => [...document.querySelectorAll('[data-testid="v6-sing"] .v6-key-row > .v6-cap')]
        .map((e) => e.textContent)), ['Band hears', 'You play']);
      // + a semitone
      await page.click(tid('v6-transpose-up'));
      await until((h) => window.__rig.store.currentSong().hearIn === (h + 1) % 12, h0);
      assert.equal((await page.textContent(tid('v6-transpose-val'))).trim(), '+1');
      assert.equal(await page.isVisible(tid('v6-playin')), true);
      assert.match(await page.textContent(tid('v6-playin')), /^you play /);
      assert.match(await page.textContent(`${tid('v6-sing')} .v6-key-words`), /^Band hears \S+ · you play \S+$/);
      // Octave up / back
      await page.click(tid('v6-oct-up'));
      await until(() => window.__rig.store.currentSong().transposeOctave === 1);
      assert.equal(await page.getAttribute(tid('v6-oct-up'), 'aria-pressed'), 'true');
      // a key: the band hears it, at the octave shown
      await page.click(`${HG} .key-btn[data-pc="7"]`);
      await until(() => window.__rig.store.currentSong().hearIn === 7);
      assert.equal((await song()).transposeOctave, 1, 'a key tap keeps the octave');
      // Back to the original key: as the song was selected
      assert.match(await page.textContent(tid('v6-sing-back')), /^Back to the original key \(\S+\)$/);
      await page.click(tid('v6-sing-back'));
      await until((h) => {
        const s = window.__rig.store.currentSong();
        return s.hearIn === h && s.transposeOctave === 0;
      }, h0);
      assert.equal(await page.isDisabled(tid('v6-sing-back')), true);
      // You play (Ryan): the hands' key from Perform, as Edit › Song's "You play"; the band keeps its key
      const p0 = (await song()).playIn;
      const pc = (p0 + 5) % 12;
      await page.click(`${PG} .key-btn[data-pc="${pc}"]`);
      await until((k) => window.__rig.store.currentSong().playIn === k, pc);
      assert.equal((await song()).hearIn, h0, 'the band hears the same key');
      const minor = await ev(() => !!window.__rig.store.currentSong().minor);
      const name = await ev(({ k, m }) => import('/js/shared/music.js').then((mu) => mu.keyName(k, m)),
        { k: pc, m: minor });
      assert.equal(await page.textContent(tid('v6-key-plays')), name, 'the popover’s "you play" follows');
      assert.equal(await page.textContent(tid('v6-playin')), `you play ${name}`, 'the song bar says it too');
      assert.equal(await page.getAttribute(`${PG} .key-btn[data-pc="${pc}"]`, 'aria-checked'), 'true');
      // Back: both keys as the song was selected
      await page.click(tid('v6-sing-back'));
      await until((k) => window.__rig.store.currentSong().playIn === k, p0);
      assert.equal(await page.isDisabled(tid('v6-sing-back')), true);
      await page.keyboard.press('Escape');
      await until(() => !document.querySelector('[data-testid="v6-sing"]'));
      // Lock: a tap on Key does nothing, a hold opens it; − / + need a hold inside
      await ev(() => window.__rig.store.set('settings.performLock', true));
      await page.click(tid('v6-key'));
      await page.waitForTimeout(200);
      assert.equal(await ev(() => !!document.querySelector('[data-testid="v6-sing"]')), false);
      await hold(tid('v6-key'));
      await until(() => !!document.querySelector('[data-testid="v6-sing"]'));
      const h1 = (await song()).hearIn;
      await page.click(tid('v6-transpose-up'));
      await page.waitForTimeout(200);
      assert.equal((await song()).hearIn, h1, 'a tap on + under Lock does nothing');
      await hold(tid('v6-transpose-up'));
      await until((h) => window.__rig.store.currentSong().hearIn !== h, h1);
      await hold(tid('v6-transpose-down'));
      // a key under Lock: a tap does nothing, a hold picks it
      const p1 = (await song()).playIn;
      const k1 = (p1 + 2) % 12;
      await page.click(`${PG} .key-btn[data-pc="${k1}"]`);
      await page.waitForTimeout(200);
      assert.equal((await song()).playIn, p1, 'a tap on a key under Lock does nothing');
      await hold(`${PG} .key-btn[data-pc="${k1}"]`);
      await until((k) => window.__rig.store.currentSong().playIn === k, k1);
      await page.keyboard.press('Escape');
      await ev(() => window.__rig.store.set('settings.performLock', false));
      await ev((k) => window.__rig.store.set(`songs.${window.__rig.store.currentSong().id}.playIn`, k), p1);
    });

  await T('DESIGNP UI-11: no Notes / Setlist in the song bar; the Notes module edits the notes (not under Lock)',
    async () => {
      await toPerform();
      await factory('sunday-pad-piano');
      assert.equal(await ev(() => !!document.querySelector(
        '[data-testid="v6-songbar"] :is([data-testid="v6-notes"], [data-testid="v6-setlist"])')), false);
      await ev(() => window.__rig.views.v6.sidebar.open('notes'));
      await until(() => !!document.querySelector('[data-testid="v6-notes-text"]'));
      const id = (await song()).id;
      // a tap on the text edits nothing (UI6-U7b O1: Space stays the pedal while playing); Edit does
      await page.click(tid('v6-notes-text'));
      await page.waitForTimeout(100);
      assert.equal(await page.isVisible(tid('v6-notes-area')), false, 'a tap on the text does not edit');
      await page.click(tid('v6-notes-edit'));
      await until(() => document.activeElement?.dataset?.testid === 'v6-notes-area');
      await page.keyboard.press('End');
      await page.keyboard.type(' Capo 2.');
      await until((k) => /Capo 2\.$/.test(window.__rig.store.get().songs[k].notes), id, 3000);
      // a key typed here plays nothing and Esc does not panic: it ends the edit
      await x.armPanics();
      await page.keyboard.press('Escape');
      await until(() => !document.querySelector('[data-testid="v6-notes-area"]:not([hidden])'));
      assert.equal(await ev(() => window.__panics), 0);
      assert.match(await page.textContent(tid('v6-notes-text')), /Capo 2\.$/);
      // a song switch mid-edit: the text belongs to the song the edit began on
      await page.click(tid('v6-notes-edit'));
      await until(() => document.activeElement?.dataset?.testid === 'v6-notes-area');
      await page.keyboard.type(' Skip the bridge.');
      await ev(() => window.__rig.controller.nextSong());
      await until((k) => window.__rig.store.currentSong().id !== k, id);
      await until((k) => /Skip the bridge\.$/.test(window.__rig.store.get().songs[k].notes), id, 3000);
      assert.doesNotMatch((await song()).notes || '', /Skip the bridge/);
      await settled();
      // Lock: Edit is off
      await ev(() => window.__rig.store.set('settings.performLock', true));
      await until(() => document.querySelector('[data-testid="v6-notes-edit"]').disabled);
      await page.click(tid('v6-notes-text'));
      await page.waitForTimeout(200);
      assert.equal(await page.isVisible(tid('v6-notes-area')), false);
      await ev(() => window.__rig.store.set('settings.performLock', false));
      await factory('sunday-pad-piano');
    });

  await T('DESIGNP UI-15: one Quick (the left column’s); the top bar has none on screen; openQuick() anchors left',
    async () => {
      await toPerform();
      assert.equal(await page.isVisible('#btn-quick'), false, 'no top-bar Quick');
      assert.equal(await page.isVisible(tid('v6-quick')), true);
      await ev(() => window.__rig.views.v6.openQuick());
      await until(() => window.__rig.views.v6.quickOpen);
      assert.equal(await ev(() => document.querySelector('.qs').classList.contains('from-left')), true);
      await ev(() => window.__rig.views.v6.closeQuick());
      await page.click(tid('v6-quick'));
      await until(() => window.__rig.views.v6.quickOpen);
      await page.click(tid('v6-quick'));
      await until(() => !window.__rig.views.v6.quickOpen);
    });

  await T('DESIGNP UI-27: BPM + Tap in the song bar (live under Lock); the chord only while notes are held',
    async () => {
      await toPerform();
      await factory('sunday-pad-piano');
      assert.equal((await page.textContent(`${tid('v6-bpm')} .v6-bpm-v`)).trim(), '—', 'no tempo yet');
      await ev(() => window.__rig.store.set('settings.performLock', true));
      for (let k = 0; k < 4; k++) {
        await page.click(tid('v6-bpm-tap'));
        await page.waitForTimeout(500);
      }
      await until(() => Number(window.__rig.store.currentSong().tempo) > 100);
      const t = (await song()).tempo;
      assert.ok(t >= 105 && t <= 135, `about 120 BPM: ${t}`);
      assert.equal((await page.textContent(`${tid('v6-bpm')} .v6-bpm-v`)).trim(), String(t));
      await ev(() => window.__rig.store.set('settings.performLock', false));
      // the number opens the Click module
      await page.click(tid('v6-bpm'));
      await until(() => !!document.querySelector('[data-testid="v6-click-tap"]'));
      // the chord: hidden at rest, shown while ≥ 2 keys are held, hidden again after
      const chordShown = () => ev(() => document.querySelector('.v6-songbar .v6-chord').getClientRects().length > 0);
      assert.equal(await chordShown(), false, 'no lone "—"');
      await ev(() => {
        const c = window.__rig.controller;
        c.dispatchEvent(new CustomEvent('notes', { detail: { held: new Set([60, 64, 67]) } }));
        c.dispatchEvent(new CustomEvent('chord', { detail: { chord: { name: 'C' } } }));
      });
      await until(() => document.querySelector('.v6-songbar .v6-chord').getClientRects().length > 0);
      assert.equal((await page.textContent('.v6-songbar .v6-chord .chord-name')).trim(), 'C');
      await ev(() => {
        const c = window.__rig.controller;
        c.dispatchEvent(new CustomEvent('notes', { detail: { held: new Set() } }));
      });
      await until(() => document.querySelector('.v6-songbar .v6-chord').getClientRects().length === 0);
      await ev(() => window.__rig.store.set(`songs.${window.__rig.store.currentSong().id}.tempo`, null));
    });
}
