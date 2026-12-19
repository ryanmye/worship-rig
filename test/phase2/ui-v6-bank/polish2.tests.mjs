// UI v6 polish batch 2 (native/docs/lanes/UI6-build-plan.md "Queued small tasks"; reviews UI6-polish1 O2, UI6-U8a
// O1). Run from run.mjs on its page (the v6 Perform with the bank packs), after polish1.tests.mjs and before the
// flag-off test (the last check empties this page's library).
//   O2 the Back-into-the-gap rule is controller.backFromTrial's: a flag flip mid-trial (the v6 Perform's destroy goes
//      Back) lands in the gap too, as the banner's Back does;
//   U8a O1 Back from a trial begun in an empty library ends it: the banner goes, the empty library card is back.
//   UI6-er O1 the empty library is silent: deleting the last song, and Back from a trial there, turn the drone off
//      (the web engine's drone, not just the controller's calls); with nothing held the master is not faded (UI6-fu O1
//      (b)), so the next song starts at full level; PANIC stays quiet.

import { clearToastsInPage } from '../../integration/lib.mjs';

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, settled, assert, closeBank, QUIET}
 */
export async function polish2BankTests(x) {
  const { T, page, ev, until, tid, settled, assert, closeBank, QUIET } = x;

  await T('polish2 O2: an unmount mid-trial (the v6 Perform goes Back as it unmounts) lands in the gap too',
    async () => {
      await closeBank();
      const set = await ev(async () => {
        const { store, controller } = window.__rig;
        const [a, b, c] = store.get().songOrder.filter((id) => store.getSong(id));
        const prevList = store.get().settings.currentSetlistId ?? null;
        const sl = store.addSetlist('Polish2 reprise', [a, b, c, b]);
        store.setCurrentSetlist(sl);
        await controller.selectSong(b, { index: 1 });
        return { a, b, c, sl, prevList };
      });
      try {
        await settled();
        await ev((pid) => window.__rig.controller.tryBankSong(pid), QUIET);
        await until(() => window.__rig.controller.trial()?.playing === true);
        await settled();
        assert.equal(await ev((s) => window.__rig.store.removeFromSetlist(s.sl, 1), set), true);
        await ev(() => window.__rig.unmountViews()); // D64: was the flag flip (__rig.setUiV6(false))
        await until(() => !window.__rig.controller.trial() && !window.__rig.views.v6);
        await settled();
        const r = await ev(() => {
          const { store } = window.__rig;
          const st = store.get().settings;
          const n = store.neighbors();
          return { cur: st.currentSongId, gap: st.setlistGap === true, at: st.setlistIndex, prev: n.prev?.id ?? null,
            next: n.next?.id ?? null };
        });
        assert.deepEqual(r, { cur: set.b, gap: true, at: 1, prev: set.a, next: set.c });
      } finally {
        await ev(() => window.__rig.mountViews());
        await until(() => !!window.__rig.views.v6);
        await ev(async (s) => {
          const { store } = window.__rig;
          store.setCurrentSetlist(s.prevList);
          store.deleteSetlist(s.sl);
        }, set);
        await settled();
      }
    });

  await T('polish2 U8a O1: Back from a trial begun in an empty library ends it; the empty library card is back',
    async () => {
      await closeBank();
      // UI6-er O1: the song that plays has its drone on; deleting the last song silences the drone and the voices
      await ev(() => {
        const { store } = window.__rig;
        store.set(`songs.${store.currentSong().id}.drone.mode`, 'synth');
      });
      await until(() => window.__rig.engine.drone.sounding === true);
      const heard = () => ev(() => {
        const { engine } = window.__rig;
        return { drone: engine.drone.cfg.mode, sounding: engine.drone.sounding,
          faded: engine.getRuntimeState().faded };
      });
      await ev(() => {
        const { store } = window.__rig;
        for (const id of [...store.get().songOrder]) store.deleteSong(id);
      });
      await until(() => !!document.querySelector('[data-testid="v6-empty"]:not([hidden])'));
      // UI6-fu O1 (b): nothing held, so the drone off alone: the master is not left faded for the next song
      assert.deepEqual(await heard(), { drone: 'off', sounding: false, faded: false }, 'the last song deleted');
      await ev(clearToastsInPage);
      await ev((pid) => window.__rig.controller.tryBankSong(pid), QUIET);
      await until(() => window.__rig.controller.trial()?.playing === true);
      await ev(() => {
        const { store } = window.__rig;
        store.set(`songs.${store.currentSong().id}.drone.mode`, 'synth'); // the player turns the trial's drone on
      });
      await until(() => window.__rig.engine.drone.sounding === true);
      await until(() => !document.querySelector('[data-testid="v6-trybar"]').hidden);
      assert.equal(await page.textContent(tid('v6-try-back')), 'Back');
      await page.click(tid('v6-try-back'));
      await until(() => !window.__rig.controller.trial());
      await until(() => !!document.querySelector('[data-testid="v6-empty"]:not([hidden])'));
      const r = await ev(() => ({
        banner: document.querySelector('[data-testid="v6-trybar"]').hidden,
        cur: window.__rig.store.get().settings.currentSongId,
        songs: Object.keys(window.__rig.store.get().songs).length,
        toasts: [...document.querySelectorAll('#toasts > *')].map((t) => t.textContent),
      }));
      assert.deepEqual(r, { banner: true, cur: null, songs: 0, toasts: [] });
      assert.deepEqual(await heard(), { drone: 'off', sounding: false, faded: false }, 'Back from the trial');
      // PANIC (the on-screen tap) in the empty library: nothing to stop, no error
      await page.click(tid('v6-panic'));
      assert.deepEqual(await heard(), { drone: 'off', sounding: false, faded: false });
    });
}
