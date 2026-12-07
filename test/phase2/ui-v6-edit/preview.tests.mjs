// PREVIEW (issue #1 WALKTHROUGH item 2; CONTRACT_CHANGES "PREVIEW"; native/docs/lanes/PREVIEW-LANE.md): the v6 Edit
// instrument chooser plays a clicked tile at once (live only, controller.previewInstrument). Run from run.mjs on its
// page (the v6 Edit is on), with the real web engine:
//   - a click plays it in the engine at once, the store untouched; several clicks; Cancel puts the slot back
//     deep-equal, in the store and in the engine;
//   - Use keeps it, ending exactly as a pick made the old way (store slot and engine slot);
//   - Esc, the backdrop and a click outside the dialog cancel; PANIC under it does not;
//   - an unloaded sampled sound says "loading…" on its tile and in the footer until it can play (its samples held
//     back with page.route), while the place's own sound is still marked as playing;
//   - a song switch while it is open ends the preview, the song left as it was;
//   - held keys and the pedal through a preview and its Cancel leave no stuck note;
//   - without controller.previewInstrument (the full remote) the chooser is today's: a click only selects.

import { clearToastsInPage } from '../../integration/lib.mjs';

/**
 * @param {object} x  run.mjs's helpers: {T, page, ev, until, tid, song, settled, setSlots, toEdit, writesOf, assert,
 *   chooserPick}
 */
export async function previewTests(x) {
  const { T, page, ev, until, tid, song, settled, setSlots, toEdit, writesOf, assert, chooserPick } = x;
  const select = async (b) => {
    await ev((id) => window.__rig.views.edit.editState.select(id), b);
    await until(() => !!document.querySelector('[data-testid="v6e-inst"]'));
  };
  const setStore = (pairs) => ev((p) => {
    const { store } = window.__rig;
    const id = store.currentSong().id;
    for (const [k, v] of p) store.set(`songs.${id}.${k}`, v);
  }, pairs);
  const clearToasts = () => ev(clearToastsInPage);
  const open = async () => {
    await page.click(tid('v6e-change'));
    await until(() => !!document.querySelector('[data-testid="v6e-chooser"]'));
  };
  const closed = () => until(() => !document.querySelector('[data-testid="v6e-chooser"]'));
  /** After a failed check: no chooser left open for the next test. */
  const shut = async () => {
    if (await ev(() => !!document.querySelector('[data-testid="v6e-chooser"]'))) {
      await page.click(tid('v6e-ch-cancel'));
      await closed();
    }
    await quiet();
  };
  /** What the engine has committed in place `i` (the web engine's own patch) and whether it is still loading. */
  const engineSlot = (i = 0) => ev((k) => JSON.parse(JSON.stringify(window.__rig.engine.getState().patch.slots[k])),
    i);
  const engineId = async (i = 0) => (await engineSlot(i))?.instrument?.id;
  const quiet = () => until(() => !window.__rig.controller.status.loading && !window.__rig.controller.previewing?.(),
    null, 30000);
  const ready = (v) => until((val) => {
    const p = window.__rig.controller.previewing?.();
    return !!p && p.value === val && p.ready && !window.__rig.controller.status.loading;
  }, v, 30000);
  const tileState = (v) => ev((val) => {
    const t = document.querySelector(`[data-testid="v6e-chooser"] .v6e-ch-tile[data-value="${val}"]`);
    return t ? { preview: t.dataset.preview || '', mark: t.querySelector('.v6e-ch-now')?.textContent || '',
      busy: t.getAttribute('aria-busy') } : null;
  }, v);
  const status = () => page.textContent(tid('v6e-ch-keep'));
  /** A click on the top bar: outside the backdrop (Edit's body) and the bottom row. */
  const clickOutside = async () => {
    const p = await ev(() => {
      const back = document.querySelector('[data-testid="v6e-chooser-back"]');
      for (let y = 4; y < 80; y += 6) {
        for (let px = 300; px < 1000; px += 40) {
          const el = document.elementFromPoint(px, y);
          if (el && !back.contains(el) && !el.closest('.ev2-bottom, [data-note], #toasts, button, input, a')) {
            return { x: px, y, what: el.className || el.tagName };
          }
        }
      }
      return null;
    });
    assert.ok(p, 'a spot outside the chooser');
    console.log(`      outside click on ${p.what} at ${p.x},${p.y}`);
    await page.mouse.click(p.x, p.y);
  };
  const isOpen = () => ev(() => !!document.querySelector('[data-testid="v6e-chooser"]'));
  /** Hold back the sample files of `ids` (page.route) until release(). */
  const holdSamples = async (ids) => {
    let release = null;
    const gate = new Promise((r) => {
      release = r;
    });
    const re = new RegExp(`/samples/(${ids.join('|')})/`);
    const asked = new Set();
    const fn = async (route) => {
      asked.add(re.exec(route.request().url())?.[1]);
      await gate;
      await route.continue().catch(() => {});
    };
    await page.route(re, fn);
    return { asked, release: async () => {
      release();
      await page.unroute(re, fn);
    } };
  };
  /** Slot 0 with its own sound settings, so a restore has something to get wrong; committed by a re-prepare. */
  const dress = async () => {
    await setStore([['patch.slots.0.instrument', { type: 'sampler', id: 'ep-rhodes' }]]);
    await quiet();
    await setStore([['patch.slots.0.instrument', { type: 'sampler', id: 'salamander-piano' }],
      ['patch.slots.0.gain', 0.61], ['patch.slots.0.sends.reverb', 0.37], ['patch.slots.0.lowNote', 38],
      ['patch.slots.0.release', 1.7], ['patch.slots.0.pedalHold', 0.4], ['patch.slots.0.eq.low', 3],
      ['patch.slots.0.velocityCurve', 'soft']]);
    // the piano's own params (the instrument's catalogue entry), set after its re-prepare like an Edit move
    await quiet();
    const keys = await ev(() => (window.__rig.engine.listInstruments()
      .find((it) => it.ref.id === 'salamander-piano')?.params || []).filter((p) => typeof p.default === 'number')
      .map((p) => [p.key, p.min ?? 0, p.max ?? 1]));
    if (keys.length) {
      const [k, lo, hi] = keys[0];
      await setStore([[`patch.slots.0.params.${k}`, lo + (hi - lo) * 0.3]]);
    }
    await quiet();
    await page.waitForTimeout(100);
  };

  await setSlots(3);
  await toEdit();
  await select('slot:0');
  await dress();

  await T('PREVIEW: a tile click plays it at once (store untouched); several clicks; Cancel puts the slot back '
    + 'deep-equal in the store and the engine', async () => {
    await shut();
    const before = { store: (await song()).patch.slots[0], engine: await engineSlot(0) };
    console.log(`      slot 0: ${JSON.stringify(before.store)}`);
    assert.equal(before.engine.instrument.id, 'salamander-piano');
    await ev(() => {
      window.__s0 = window.__rig.store.get();
    });
    const w = await writesOf(async () => {
      await open();
      assert.equal((await tileState('sampler:salamander-piano')).mark, 'playing now');
      // a piano beside it: the marks follow what you hear
      assert.equal(await chooserPick('sampler:upright-piano'), 'sampler:upright-piano');
      await ready('sampler:upright-piano');
      assert.equal(await engineId(0), 'upright-piano', 'the engine plays it at once');
      assert.deepEqual(await tileState('sampler:upright-piano'), { preview: 'ready', mark: 'playing now',
        busy: null });
      assert.equal((await tileState('sampler:salamander-piano')).mark, 'was playing');
      assert.equal(await chooserPick('synth:warm-pad'), 'synth:warm-pad');
      await ready('synth:warm-pad');
      assert.equal(await engineId(0), 'warm-pad');
      assert.deepEqual(await tileState('synth:warm-pad'), { preview: 'ready', mark: 'playing now', busy: null });
      assert.match(await status(), /^Playing Warm Pad: try it\. Use keeps it; Cancel goes back to /);
      assert.equal(await page.textContent(tid('v6e-ch-use')), 'Use Warm Pad');
      // a second and a third click: each one plays
      await chooserPick('synth:sub-bass');
      await ready('synth:sub-bass');
      assert.equal(await engineId(0), 'sub-bass');
      await chooserPick('sampler:ep-rhodes');
      await ready('sampler:ep-rhodes');
      assert.equal(await engineId(0), 'ep-rhodes');
      assert.deepEqual(await ev(() => [...document.querySelectorAll('.v6e-ch-tile')]
        .filter((t) => t.querySelector('.v6e-ch-now')?.textContent === 'playing now').map((t) => t.dataset.value)),
      ['sampler:ep-rhodes'], 'only the sound you hear is marked as playing');
      await page.click(tid('v6e-ch-cancel'));
      await closed();
      await quiet();
    });
    assert.deepEqual(w, [], 'nothing written to the store');
    assert.equal(await ev(() => window.__rig.store.get() === window.__s0), true, 'the store state is the same object');
    assert.deepEqual((await song()).patch.slots[0], before.store, 'the slot, bit for bit');
    assert.deepEqual(await engineSlot(0), before.engine, 'the engine plays the slot as it was');
  });

  await T('PREVIEW: Use keeps the previewed sound, ending exactly as a pick made the old way', async () => {
    await shut();
    const orig = (await song()).patch.slots[0];
    // the old way: the store write alone
    await setStore([['patch.slots.0.instrument', { type: 'synth', id: 'warm-pad' }]]);
    await quiet();
    const want = { store: (await song()).patch.slots[0], engine: await engineSlot(0) };
    await setStore([['patch.slots.0', orig]]);
    await quiet();
    assert.deepEqual((await song()).patch.slots[0], orig);
    await clearToasts();
    const w = await writesOf(async () => {
      await open();
      await chooserPick('synth:sub-bass');
      await ready('synth:sub-bass');
      await chooserPick('synth:warm-pad');
      await ready('synth:warm-pad');
      await page.click(tid('v6e-ch-use'));
      await closed();
      await quiet();
    });
    assert.deepEqual(w, ['slots.0.instrument'], 'today’s one write');
    assert.deepEqual((await song()).patch.slots[0], want.store);
    assert.deepEqual(await engineSlot(0), want.engine);
    await until(() => [...document.querySelectorAll('#toasts button')].some((b) => /undo/i.test(b.textContent)));
    await clearToasts();
    await setStore([['patch.slots.0', orig]]);
    await quiet();
  });

  await T('PREVIEW: Esc, the backdrop and a click outside the dialog cancel; PANIC under it does not', async () => {
    await shut();
    const orig = (await song()).patch.slots[0];
    const ways = {
      escape: () => page.keyboard.press('Escape'),
      backdrop: async () => {
        const p = await ev(() => {
          const r = document.querySelector('[data-testid="v6e-chooser-back"]').getBoundingClientRect();
          return { x: r.left + 4, y: r.top + r.height / 2 };
        });
        await page.mouse.click(p.x, p.y);
      },
      outside: clickOutside,
    };
    for (const [name, how] of Object.entries(ways)) {
      await open();
      await chooserPick('synth:warm-pad');
      await ready('synth:warm-pad');
      if (name === 'escape') { // PANIC on the bottom row (live under the chooser) keeps the chooser and the preview
        await page.click(tid('v6e-panic'));
        await page.waitForTimeout(150);
        assert.equal(await ev(() => !!document.querySelector('[data-testid="v6e-chooser"]')), true, 'PANIC');
        assert.equal(await engineId(0), 'warm-pad');
      }
      await how();
      await closed();
      await quiet();
      assert.equal(await engineId(0), 'salamander-piano', name);
      assert.deepEqual((await song()).patch.slots[0], orig, name);
    }
  });

  await T('PREVIEW: an unloaded sampled sound says “loading…” until it can play; the old sound is still marked',
    async () => {
      await shut();
      let release = null;
      const gate = new Promise((r) => {
        release = r;
      });
      let held = 0;
      const hold = async (route) => {
        held += 1;
        await gate;
        await route.continue().catch(() => {});
      };
      await page.route(/\/samples\/honky-tonk\//, hold);
      try {
        await open();
        await chooserPick('sampler:honky-tonk');
        await until(() => document.querySelector('.v6e-ch-tile[data-value="sampler:honky-tonk"]')?.dataset.preview
          === 'loading');
        await page.waitForTimeout(400);
        assert.ok(held > 0, 'its samples were asked for');
        assert.deepEqual(await tileState('sampler:honky-tonk'), { preview: 'loading', mark: 'loading…',
          busy: 'true' });
        assert.equal((await tileState('sampler:salamander-piano')).mark, 'playing now');
        const name = await ev(() => window.__rig.engine.listInstruments()
          .find((it) => it.ref.id === 'honky-tonk').name);
        assert.ok((await status()).startsWith(`Loading ${name}… you hear `), await status());
        assert.ok((await status()).endsWith(' until it is ready.'), await status());
        assert.equal(await ev(() => document.querySelector('[data-testid="v6e-chooser"]').dataset.preview), 'loading');
        assert.equal(await engineId(0), 'salamander-piano', 'nothing silent meanwhile: the old sound still plays');
        release();
        await ready('sampler:honky-tonk');
        await until(() => document.querySelector('.v6e-ch-tile[data-value="sampler:honky-tonk"]')?.dataset.preview
          === 'ready');
        assert.deepEqual(await tileState('sampler:honky-tonk'), { preview: 'ready', mark: 'playing now',
          busy: null });
        assert.equal(await engineId(0), 'honky-tonk');
        await page.click(tid('v6e-ch-cancel'));
        await closed();
        await quiet();
        assert.equal(await engineId(0), 'salamander-piano');
      } finally {
        release();
        await page.unroute(/\/samples\/honky-tonk\//, hold);
        await shut();
      }
    });

  await T('PREVIEW: a song switch while the chooser is open ends the preview; the song is left as it was', async () => {
    await shut();
    const id0 = await ev(() => window.__rig.store.currentSong().id);
    const before = await song();
    const w = await writesOf(async () => {
      await open();
      await chooserPick('synth:warm-pad');
      await ready('synth:warm-pad');
      await ev(() => window.__rig.controller.nextSong());
      await closed();
      await settled();
    });
    assert.ok(w.every((p) => /^settings\./.test(p)), `only the selection: ${w.join()}`);
    assert.equal(await ev(() => window.__rig.controller.previewing?.()), null);
    const other = await song();
    assert.notEqual(other.id, id0);
    assert.equal((await engineSlot(0))?.instrument?.id, other.patch.slots[0]?.instrument?.id);
    await ev(() => window.__rig.controller.prevSong());
    await settled();
    await quiet();
    assert.deepEqual(await song(), before);
    assert.equal(await engineId(0), 'salamander-piano');
  });

  await T('PREVIEW: held keys and the sustain pedal through a preview and its Cancel leave no stuck note', async () => {
    await shut();
    await select('slot:0');
    await ev(() => {
      const p = window.__rig.controller.perform;
      p.sustain(true);
      p.noteOn(60, 90);
      p.noteOn(64, 90);
    });
    await open();
    await chooserPick('synth:warm-pad');
    await ready('synth:warm-pad');
    await ev(() => {
      const p = window.__rig.controller.perform;
      p.noteOn(67, 90); // on the previewed sound
      p.noteOff(60);
      p.noteOff(64);
    });
    await page.click(tid('v6e-ch-cancel'));
    await closed();
    await quiet();
    await ev(() => {
      const p = window.__rig.controller.perform;
      p.noteOff(67);
      p.sustain(false);
    });
    await until(() => {
      const s = window.__rig.engine._debugStats();
      return s.sounding === 0 && s.pedaled === 0;
    }, null, 5000);
    // the instruments' voices (the song's drone has its own, and keeps them): none left, retired channels included
    await until(() => {
      const e = window.__rig.engine;
      return [...e.slots, ...e.retiring].reduce((n, sc) => n + (sc?.inst.liveVoiceCount?.() || 0), 0) === 0;
    }, null, 20000);
  });

  await T('PREVIEW: without controller.previewInstrument (the full remote) the chooser is today’s: a click only '
    + 'selects', async () => {
    await shut();
    const saved = await ev(() => {
      const c = window.__rig.controller;
      window.__pv = c.previewInstrument;
      delete c.previewInstrument;
      return typeof c.previewInstrument;
    });
    assert.equal(saved, 'undefined');
    try {
      await open();
      await chooserPick('synth:warm-pad');
      await page.waitForTimeout(300);
      assert.equal(await engineId(0), 'salamander-piano');
      assert.equal(await ev(() => window.__rig.controller.status.loading), false);
      assert.deepEqual(await tileState('synth:warm-pad'), { preview: '', mark: '', busy: null });
      assert.match(await status(), /^Keeps its level, Space and Echo/);
      assert.equal(await ev(() => document.querySelector('[data-testid="v6e-ch-keep"]').getAttribute('role')), null);
      // preview-skeptic P5: without a preview, a click outside stays as it was (the chooser stays open)
      await clickOutside();
      await page.waitForTimeout(150);
      assert.equal(await isOpen(), true, 'a click outside leaves the remote’s chooser open');
      await page.keyboard.press('Escape');
      await closed();
    } finally {
      await ev(() => {
        window.__rig.controller.previewInstrument = window.__pv;
      });
    }
  });

  // ---------------------------------------------------------------- preview skeptic round 1
  await T('PREVIEW P4: click A, then B before A loads, then Cancel: the engine is back on the place’s own sound',
    async () => {
      await shut();
      const before = await engineSlot(0);
      const h = await holdSamples(['bright-piano', 'electric-grand']);
      try {
        await open();
        await chooserPick('sampler:bright-piano');
        await until(() => document.querySelector('.v6e-ch-tile[data-value="sampler:bright-piano"]')?.dataset.preview
          === 'loading');
        await chooserPick('sampler:electric-grand');
        await until(() => document.querySelector('.v6e-ch-tile[data-value="sampler:electric-grand"]')?.dataset
          .preview === 'loading');
        await page.waitForTimeout(300); // A's 'superseded' has settled by now
        assert.ok(h.asked.has('electric-grand'), 'B is loading');
        await page.click(tid('v6e-ch-cancel'));
        await closed();
      } finally {
        await h.release();
      }
      await quiet();
      await page.waitForTimeout(300);
      assert.equal(await ev(() => window.__rig.controller.previewing?.()), null);
      assert.deepEqual(await engineSlot(0), before, 'not B: the place’s own sound');
    });

  await T('PREVIEW P2: a sampled sound whose files cannot be read says “could not load”, not “playing now”',
    async () => {
      await shut();
      const re = /\/samples\/dulcimer\//;
      const bad = (route) => route.fulfill({ status: 200, contentType: 'audio/mpeg', body: 'not audio' });
      await page.route(re, bad);
      try {
        await open();
        await chooserPick('sampler:dulcimer');
        await ready('sampler:dulcimer');
        await until(() => document.querySelector('.v6e-ch-tile[data-value="sampler:dulcimer"]')?.dataset.preview
          === 'broken');
        assert.deepEqual(await tileState('sampler:dulcimer'), { preview: 'broken', mark: 'could not load',
          busy: null });
        assert.match(await status(), /could not be loaded, so it makes no sound here\. Cancel goes back to /);
        await page.click(tid('v6e-ch-cancel'));
        await closed();
        await quiet();
        assert.equal(await engineId(0), 'salamander-piano');
      } finally {
        await page.unroute(re, bad);
      }
    });

  await T('PREVIEW P3: the controller ending a preview on its own (Perform lock from the iPad) resets the marks',
    async () => {
      await shut();
      await open();
      await chooserPick('sampler:upright-piano');
      await ready('sampler:upright-piano');
      assert.equal((await tileState('sampler:salamander-piano')).mark, 'was playing');
      try {
        await ev(() => window.__rig.store.set('settings.performLock', true)); // as the remote's Lock writes it
        await until(() => !window.__rig.controller.previewing?.() && !window.__rig.controller.status.loading);
        assert.equal(await isOpen(), true, 'the chooser stays open under the lock (main.js leaves Edit as is)');
        await until(() => document.querySelector('.v6e-ch-tile[data-value="sampler:salamander-piano"] .v6e-ch-now')
          ?.textContent === 'playing now');
        assert.deepEqual(await tileState('sampler:upright-piano'), { preview: '', mark: '', busy: null });
        assert.match(await status(), /^Keeps its level, Space and Echo/);
        assert.equal(await engineId(0), 'salamander-piano');
      } finally {
        await ev(() => window.__rig.store.set('settings.performLock', false));
      }
      await shut();
    });
}
