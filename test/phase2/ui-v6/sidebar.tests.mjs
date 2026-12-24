// UI v6 U3: the right sidebar (app/js/views/v6/sidebar/; native/docs/lanes/UI6-build-plan.md U3; mockup
// native/docs/design/mockups/perform-v6.html "Sidebar …" tabs). Run from run.mjs on its page (the v6 Perform is on):
// tabs, the rail, resize clamps + fold (pointer and keys), customize (hide / reorder / Starts), per-device persistence
// across a reload (localStorage, never the library), the Drone module's writes (the same store paths as today's Key &
// drone card), Lock, the Setlist module (+ Add song), Notes, iPad portrait in its own context, screenshots.
import path from 'node:path';
import { MIDI_PERMISSIONS, waitRigReady, pinTheme, clearToastsInPage } from '../../integration/lib.mjs';

const KEY = 'worship-rig.v6.sidebar';

/**
 * @param {object} x  run.mjs's helpers: {T, page, browser, origin, ev, until, tid, song, settled, hold, setSlots,
 *   SHOTS, assert}
 */
export async function sidebarTests(x) {
  const { T, page, browser, origin, ev, until, tid, song, settled, hold, setSlots, SHOTS, assert } = x;
  const prefs = () => ev(() => window.__rig.views.v6.sidebar.prefs);
  const mounted = () => ev(() => window.__rig.views.v6.sidebar.mounted);
  const isRail = () => ev(() => document.querySelector('.v6-side').classList.contains('rail'));
  const tabIds = () => ev(() => [...document.querySelectorAll('.v6-sb-tab')].map((b) => b.dataset.id));
  const sideW = () => ev(() => document.querySelector('.v6-side').getBoundingClientRect().width);
  const boardW = () => ev(() => document.querySelector('.v6-board').clientWidth);
  const clearToasts = () => ev(clearToastsInPage);
  /** Forget this device's sidebar layout and remount the v6 Perform (it reads the layout when it mounts). */
  async function resetSidebar() {
    await ev(async () => {
      localStorage.removeItem('worship-rig.v6.sidebar');
      window.__rig.unmountViews(); // D64: a remount rereads the layout
      await window.__rig.mountViews();
    });
    await until(() => !!document.querySelector('[data-testid="v6-perform"] .v6-side'));
  }
  const rect = (sel) => ev((s) => {
    const r = document.querySelector(s).getBoundingClientRect();
    return { l: r.left, r: r.right, t: r.top, b: r.bottom, w: r.width, h: r.height, cx: r.left + r.width / 2,
      cy: r.top + r.height / 2 };
  }, sel);
  /** Drag the grip by dx px (negative = wider); mid() runs while the button is still down. */
  async function dragGrip(dx, mid) {
    const g = await rect(tid('v6-sb-grip'));
    await page.mouse.move(g.cx, g.cy);
    await page.mouse.down();
    await page.mouse.move(g.cx + dx, g.cy, { steps: 8 });
    if (mid) await mid();
    await page.mouse.up();
  }
  const near = (a, b, tol = 1.5) => Math.abs(a - b) <= tol;
  const DC = tid('v6-dchoose');
  const dcOpen = () => ev(() => !!document.querySelector('[data-testid="v6-dchoose"]'));
  /** DRONECHOOSE: show the kind holding `value` in the open Drone sound chooser (a kind at a time). */
  async function showTile(value) {
    const kinds = await ev(() => [...document.querySelectorAll('[data-testid="v6-dchoose"] .v6e-ch-cat[data-kind]')]
      .map((b) => b.dataset.kind));
    for (const k of kinds) {
      await ev((kk) => [...document.querySelectorAll('[data-testid="v6-dchoose"] .v6e-ch-cat[data-kind]')]
        .find((b) => b.dataset.kind === kk).click(), k);
      if (await page.$(`${DC} .v6e-ch-tile[data-value="${value}"]`)) return;
    }
    throw new Error(`no ${value} tile in the Drone sound chooser`);
  }
  /** DRONECHOOSE: choose a drone sound in the Drone sound chooser (its one button opens it), then Use. */
  async function pickDroneSound(value) {
    if (!await dcOpen()) await page.click(tid('v6-drone-sound'));
    await until(() => !!document.querySelector('[data-testid="v6-dchoose"]'));
    await showTile(value);
    await page.click(`${DC} .v6e-ch-tile[data-value="${value}"]`);
    await page.click(`${DC} ${tid('v6e-ch-use')}`);
    await until(() => !document.querySelector('[data-testid="v6-dchoose"]'));
  }
  let keyBefore = null; // the song's key and drone before the Drone / Lock tests, put back after them

  await T('U3 sidebar: one module at a time as tabs; the song bar’s Notes / Setlist open it there', async () => {
    await ev(() => window.__rig.ctx.setView('perform'));
    await resetSidebar();
    const r = await ev(() => ({
      tabs: [...document.querySelectorAll('.v6-sb-tab')].map((b) => [b.dataset.id, b.getAttribute('aria-selected')]),
      drone: !!document.querySelector('[data-testid="v6-sb-body"] [data-testid="v6-drone"]'),
      placeholder: !!document.querySelector('.v6-right.v6-slot-ph'),
      body: document.querySelector('[data-testid="v6-sb-body"]').childElementCount,
    }));
    assert.deepEqual(r, {
      tabs: [['drone', 'true'], ['setlist', 'false'], ['notes', 'false'], ['metronome', 'false']], drone: true,
      placeholder: false, body: 1,
    });
    for (const id of ['setlist', 'notes', 'metronome', 'drone']) {
      await page.click(tid(`v6-sb-tab-${id}`));
      assert.equal(await mounted(), id);
      assert.equal(await ev(() => document.querySelector('[data-testid="v6-sb-body"]').childElementCount), 1);
    }
    // ← / → on the tablist (and they never reach the controller)
    await page.focus(tid('v6-sb-tab-drone'));
    await page.keyboard.press('ArrowRight');
    assert.equal(await mounted(), 'setlist');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await mounted(), 'drone');
    // UI-11: the song bar's Notes / Setlist buttons (they only switched these tabs) are gone; the tabs do it
    assert.equal(await ev(() => !!document.querySelector('[data-testid="v6-notes"], [data-testid="v6-setlist"]')),
      false);
    await page.click(tid('v6-sb-tab-notes'));
    assert.equal(await mounted(), 'notes');
    await page.click(tid('v6-sb-tab-setlist'));
    assert.equal(await mounted(), 'setlist');
    assert.equal((await prefs()).tab, 'setlist');
  });

  await T('U3 sidebar: ⟩ folds it to the icon rail (drone dot + key); ⟨ / an icon opens it there', async () => {
    const id = (await song()).id;
    await ev((sid) => window.__rig.store.set(`songs.${sid}.drone.mode`, 'synth'), id);
    const before = await ev(() => document.querySelector('.v6-stripsarea').getBoundingClientRect().width);
    await page.click(tid('v6-sb-collapse'));
    assert.equal(await isRail(), true);
    assert.equal(await mounted(), null, 'nothing is mounted while folded');
    const r = await ev(() => ({
      rail: [...document.querySelectorAll('.v6-rb[data-id]')].map((b) => b.dataset.id),
      live: document.querySelector('[data-testid="v6-rb-drone"]').classList.contains('live'),
      key: document.querySelector('[data-testid="v6-rb-drone"] .v6-rb-k').textContent,
      w: document.querySelector('.v6-side').getBoundingClientRect().width,
      strips: document.querySelector('.v6-stripsarea').getBoundingClientRect().width,
    }));
    const s = await song();
    const keyName = await ev((sg) => document.querySelector('.v6-key-t').textContent, s);
    assert.deepEqual({ ...r, strips: r.strips > before }, {
      rail: ['drone', 'setlist', 'notes', 'metronome'], live: true, key: keyName, w: 64, strips: true,
    });
    // the drone off: no dot, no key
    await ev((sid) => window.__rig.store.set(`songs.${sid}.drone.mode`, 'off'), id);
    await until(() => !document.querySelector('[data-testid="v6-rb-drone"]').classList.contains('live'));
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-rb-drone"] .v6-rb-k').hidden), true);
    await ev((sid) => window.__rig.store.set(`songs.${sid}.drone.mode`, 'synth'), id);
    // an icon opens on its module; ⟨ opens on the last one
    await page.click(tid('v6-rb-notes'));
    assert.deepEqual([await isRail(), await mounted()], [false, 'notes']);
    await page.click(tid('v6-sb-collapse'));
    await page.click(tid('v6-sb-open'));
    assert.deepEqual([await isRail(), await mounted()], [false, 'notes']);
    // the tab's live dot follows the drone too
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-sb-tab-drone"] .v6-live').hidden), false);
  });

  await T('U3 sidebar: drag the left edge (200 px … 62 % of the board), a drag below 200 folds; ←/→ too', async () => {
    await setSlots(5);
    await until(() => document.querySelectorAll('.v6-strip:not([hidden])').length === 5);
    await page.click(tid('v6-sb-tab-drone'));
    const w0 = await sideW();
    assert.ok(near(w0, 280), `default 280 px at 1280 (${w0})`);
    await dragGrip(-120);
    assert.ok(near(await sideW(), w0 + 120), `${await sideW()}`);
    assert.ok(near((await prefs()).width, w0 + 120, 1), 'saved on release');
    // as wide as it goes: 62 % of the board; strips keep ≥ 150 px and the row scrolls with its pills
    await dragGrip(-1500);
    const bw = await boardW();
    assert.ok(near(await sideW(), Math.floor(bw * 0.62)), `${await sideW()} vs ${bw * 0.62}`);
    await page.waitForTimeout(150);
    const st = await ev(() => ({
      min: Math.min(...[...document.querySelectorAll('.v6-strip:not([hidden])')].map((s) => s.offsetWidth)),
      overflow: document.querySelector('.v6-stripsarea').classList.contains('overflow'),
      pills: !document.querySelector('[data-testid="v6-pills"]').hidden,
      scrolls: (() => {
        const r = document.querySelector('[data-testid="v6-strips"]');
        return r.scrollWidth > r.clientWidth;
      })(),
    }));
    assert.deepEqual({ ...st, min: st.min >= 149.5 }, { min: true, overflow: true, pills: true, scrolls: true },
      `narrowest strip ${st.min}`);
    // narrow: stops at 200 while dragging; past it the sidebar dims (will fold) and folds on release
    await dragGrip(2000, async () => {
      assert.ok(near(await sideW(), 200), `${await sideW()}`);
      assert.equal(await ev(() => document.querySelector('.v6-side').classList.contains('will-fold')), true);
    });
    assert.equal(await isRail(), true);
    assert.ok(near((await prefs()).width, Math.floor(bw * 0.62), 1), 'the width before the fold is kept');
    await page.click(tid('v6-sb-open'));
    assert.ok(near(await sideW(), Math.floor(bw * 0.62)), 'and comes back with ⟨');
    // keys on the focused grip: Home = 200, ← wider 16 (Shift 64), → narrower; → at 200 folds
    await page.focus(tid('v6-sb-grip'));
    await page.keyboard.press('Home');
    assert.ok(near(await sideW(), 200));
    await page.keyboard.press('ArrowLeft');
    assert.ok(near(await sideW(), 216));
    await page.keyboard.press('Shift+ArrowLeft');
    assert.ok(near(await sideW(), 280));
    assert.equal(await page.getAttribute(tid('v6-sb-grip'), 'aria-valuenow'), '280');
    await page.keyboard.press('ArrowRight');
    assert.ok(near(await sideW(), 264));
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    assert.equal(await isRail(), true);
    assert.equal(await ev(() => document.activeElement?.dataset.testid), 'v6-sb-open');
    await page.click(tid('v6-sb-open'));
    assert.ok(near(await sideW(), 200));
    // a narrow sidebar still gives every tab a 44 px target (the header wraps)
    const small = await ev(() => [...document.querySelectorAll('.v6-side button')].filter((b) => b.offsetParent)
      .map((b) => [b.dataset.testid || b.textContent.trim(), b.getBoundingClientRect()])
      .filter(([, r]) => r.width < 43.5 || r.height < 43.5).map(([n, r]) => `${n} ${r.width}x${r.height}`));
    assert.deepEqual(small, []);
    await page.keyboard.press('End');
    await page.focus(tid('v6-sb-grip'));
    await page.keyboard.press('Home');
    for (let k = 0; k < 5; k++) await page.keyboard.press('ArrowLeft'); // 280
    assert.ok(near(await sideW(), 280));
  });

  await T('U3 sidebar: ⋯ customize hides / shows, reorders (↑ ↓ and drag), Starts; the last module stays', async () => {
    await page.click(tid('v6-sb-tab-notes'));
    await page.click(tid('v6-sb-customize'));
    await until(() => !!document.querySelector('[data-testid="v6-sb-cz"]'));
    const rows = () => ev(() => [...document.querySelectorAll('.v6-cz')].map((r) => r.dataset.id));
    assert.deepEqual(await rows(), ['drone', 'setlist', 'notes', 'metronome']);
    // hide Notes (the shown tab): its tab and rail icon go, the sidebar shows the first module
    await page.click(tid('v6-cz-show-notes'));
    assert.deepEqual(await tabIds(), ['drone', 'setlist', 'metronome']);
    assert.equal(await mounted(), 'drone');
    await page.click(tid('v6-cz-show-setlist'));
    await page.click(tid('v6-cz-show-metronome'));
    assert.deepEqual(await tabIds(), ['drone']);
    assert.equal(await page.isDisabled(tid('v6-cz-show-drone')), true, 'the last shown module stays');
    await page.click(tid('v6-cz-show-setlist'));
    await page.click(tid('v6-cz-show-notes'));
    await page.click(tid('v6-cz-show-metronome'));
    assert.deepEqual(await tabIds(), ['drone', 'setlist', 'notes', 'metronome']);
    // ↓ / ↑
    await page.click(tid('v6-cz-dn-drone'));
    assert.deepEqual(await rows(), ['setlist', 'drone', 'notes', 'metronome']);
    assert.deepEqual(await tabIds(), ['setlist', 'drone', 'notes', 'metronome']);
    assert.equal(await page.isDisabled(tid('v6-cz-up-setlist')), true);
    assert.equal(await page.isDisabled(tid('v6-cz-dn-metronome')), true);
    await page.click(tid('v6-cz-up-drone'));
    assert.deepEqual(await tabIds(), ['drone', 'setlist', 'notes', 'metronome']);
    // drag Notes' ⠿ above Drone
    const g = await rect(`${tid('v6-cz-notes')} .v6-cz-grip`);
    const top = await rect(tid('v6-cz-drone'));
    await page.mouse.move(g.cx, g.cy);
    await page.mouse.down();
    await page.mouse.move(g.cx, top.t + 4, { steps: 8 });
    await page.mouse.up();
    assert.deepEqual(await rows(), ['notes', 'drone', 'setlist', 'metronome']);
    assert.deepEqual(await tabIds(), ['notes', 'drone', 'setlist', 'metronome']);
    assert.deepEqual((await prefs()).order, ['notes', 'drone', 'setlist', 'metronome']);
    // Starts
    await page.click(tid('v6-sb-starts-collapsed'));
    assert.equal((await prefs()).starts, 'collapsed');
    assert.equal(await page.getAttribute(tid('v6-sb-starts-collapsed'), 'aria-pressed'), 'true');
    // Esc closes it and does not panic
    await ev(() => {
      window.__u3panics = 0;
      window.__rig.controller.addEventListener('action', (e) => {
        if (e.detail?.type === 'panic') window.__u3panics += 1;
      });
    });
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6-sb-cz"]'));
    assert.equal(await ev(() => window.__u3panics), 0);
  });

  await T('U3 sidebar: the layout is per device (localStorage), kept across a reload; Starts applies at start',
    async () => {
      await page.click(tid('v6-sb-tab-setlist'));
      await page.click(tid('v6-sb-customize'));
      await page.click(tid('v6-cz-show-notes'));
      await page.keyboard.press('Escape');
      const saved = await ev((k) => JSON.parse(localStorage.getItem(k)), KEY);
      assert.deepEqual(saved, {
        open: true, starts: 'collapsed', width: 280, tab: 'setlist',
        order: ['notes', 'drone', 'setlist', 'metronome'], hidden: ['notes'],
      });
      // never in the library or its export
      const lib = await ev(() => window.__rig.store.exportJSON());
      assert.ok(!/v6\.sidebar|"starts"|"hidden":\["notes"\]/.test(lib), 'not in the library export');
      assert.ok(!Object.keys(await ev(() => window.__rig.store.get().settings)).some((k) => /sidebar/i.test(k)));
      await page.reload();
      await waitRigReady(page, { timeout: 40000 });
      await until(() => !!document.querySelector('[data-testid="v6-perform"] .v6-side'), null, 20000);
      await settled();
      // Starts: Collapsed → the app starts on the rail, the rest as left
      assert.equal(await isRail(), true);
      assert.deepEqual(await ev(() => [...document.querySelectorAll('.v6-rb[data-id]')].map((b) => b.dataset.id)),
        ['drone', 'setlist', 'metronome']);
      await page.click(tid('v6-sb-open'));
      assert.equal(await mounted(), 'setlist');
      assert.ok(near(await sideW(), 280));
      assert.deepEqual(await tabIds(), ['drone', 'setlist', 'metronome']);
      // Starts: Open
      await page.click(tid('v6-sb-customize'));
      await page.click(tid('v6-sb-starts-open'));
      await page.click(tid('v6-sb-collapse'));
      await page.reload();
      await waitRigReady(page, { timeout: 40000 });
      await until(() => !!document.querySelector('[data-testid="v6-perform"] .v6-side'), null, 20000);
      await settled();
      assert.equal(await isRail(), false);
      // a garbled value falls back to the defaults
      await ev((k) => localStorage.setItem(k,
        '{"order":["zzz"],"hidden":["drone","setlist","notes","metronome"],"width":5}'), KEY);
      await ev(async () => {
        window.__rig.unmountViews(); // D64: a remount rereads the layout
        await window.__rig.mountViews();
      });
      await until(() => !!document.querySelector('[data-testid="v6-perform"] .v6-side'));
      const p = await prefs();
      assert.deepEqual({ order: p.order, hidden: p.hidden, width: p.width, tab: p.tab },
        { order: ['drone', 'setlist', 'notes', 'metronome'], hidden: [], width: null, tab: 'drone' });
      await resetSidebar();
    });

  await T('U3 Drone: today’s controls, the same store writes as today’s Key & drone card', async () => {
    await ev(() => window.__rig.controller.scenes?.go(null));
    await page.click(tid('v6-sb-tab-drone'));
    const id = (await song()).id;
    const was = await song();
    keyBefore = { id, f: { hearIn: was.hearIn, playIn: was.playIn, minor: was.minor, drone: was.drone } };
    await ev((sid) => {
      const { store } = window.__rig;
      store.set(`songs.${sid}.drone.mode`, 'synth');
      store.set(`songs.${sid}.minor`, false);
      // a song transposed by +2 (Play-In D, Hear-In E): the key grid keeps the transpose
      store.set(`songs.${sid}.playIn`, 2);
      store.set(`songs.${sid}.hearIn`, 4);
      if (!store.__u3set) {
        const set = store.set;
        store.__u3set = set;
        store.set = function (p, v) {
          window.__u3sets?.push(p);
          return set.call(this, p, v);
        };
      }
      window.__u3sets = [];
    }, id);
    // this song's writes (the controller may write settings meanwhile)
    const sets = async () => (await ev(() => window.__u3sets.splice(0))).filter((p) => p.startsWith(`songs.${id}.`))
      .map((p) => p.slice(`songs.${id}.`.length));
    const input = (t, delta) => ev(({ t, delta }) => {
      const inp = document.querySelector(`[data-testid="${t}"] input`);
      inp.value = String(Math.max(0, Math.min(Number(inp.max), Number(inp.value) + delta)));
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    }, { t, delta });
    const s0 = await song();
    await page.click(tid('v6-drone-on'));
    await until(() => window.__rig.store.currentSong().drone.mode === 'off');
    await page.click(tid('v6-drone-on'));
    await until(() => window.__rig.store.currentSong().drone.mode === 'synth');
    await pickDroneSound('drone:files');
    await until(() => window.__rig.store.currentSong().drone.mode === 'files');
    await pickDroneSound('drone:synth');
    await page.click(`${tid('v6-drone-keys')} .key-btn[data-pc="7"]`);
    await until(() => window.__rig.store.currentSong().hearIn === 7);
    assert.equal((await song()).playIn, 5, 'the transpose (+2) is kept');
    await page.click(`${tid('v6-drone-quality')} [data-value="true"]`);
    await until(() => window.__rig.store.currentSong().minor === true);
    await page.click(`${tid('v6-drone-quality')} [data-value="false"]`);
    await input('v6-drone-level', -120);
    await until((g) => window.__rig.store.currentSong().drone.gain !== g, s0.drone.gain);
    await input('v6-drone-bright', 150);
    await until((g) => window.__rig.store.currentSong().drone.brightness !== g, s0.drone.brightness);
    await input('v6-drone-move', 150);
    await until((g) => window.__rig.store.currentSong().drone.movement !== g, s0.drone.movement);
    await page.click(tid('v6-drone-keep'));
    await until((k) => window.__rig.store.currentSong().drone.continueAcrossSongs !== k, s0.drone.continueAcrossSongs);
    await page.click(tid('v6-drone-follow'));
    await until((k) => window.__rig.store.currentSong().drone.chordFollow !== k, s0.drone.chordFollow);
    const written = [...new Set(await sets())];
    // today's perform.js Key & drone writes: setDroneOn / droneMode → drone.mode; setSongKey → hearIn + playIn;
    // quality → minor; droneGain / brightness / movement; cont / follow
    assert.deepEqual(written, ['drone.mode', 'hearIn', 'playIn', 'minor', 'drone.gain', 'drone.brightness',
      'drone.movement', 'drone.continueAcrossSongs', 'drone.chordFollow']);
    assert.equal(await page.isHidden(tid('v6-drone-sustain')), true, 'Sustain: not shown until it is built (2.0.1)');
    // Follow chords is the synth's only
    await ev((sid) => window.__rig.store.set(`songs.${sid}.drone.mode`, 'files'), id);
    await until(() => document.querySelector('[data-testid="v6-drone-follow"]').hidden);
    assert.equal(await page.isVisible(tid('v6-drone-pads')), true, 'the pad-folder line shows for My Pads');
    // a playing scene takes the level as a live move (perform.js sceneLevel), not a song write
    await ev((sid) => window.__rig.store.set(`songs.${sid}.drone.mode`, 'synth'), id);
    await ev(() => window.__rig.store.set = window.__rig.store.__u3set);
  });

  await T('U3 Lock: tile + Level live, keys / Major-Minor need a hold, the rest frozen; no + Add song', async () => {
    await hold(tid('v6-lock'));
    await until(() => window.__rig.store.get().settings.performLock === true);
    await page.click(tid('v6-sb-tab-drone'));
    const r = await ev(() => {
      const q = (t) => document.querySelector(`[data-testid="${t}"]`);
      return {
        tile: q('v6-drone-on').disabled,
        level: q('v6-drone-level').querySelector('input').disabled,
        mode: q('v6-drone-sound').disabled, // DRONEPICK: the sound's one button, frozen as the three were
        bright: q('v6-drone-bright').querySelector('input').disabled,
        move: q('v6-drone-move').querySelector('input').disabled,
        keep: q('v6-drone-keep').disabled,
        keys: [...q('v6-drone-keys').querySelectorAll('button')].some((b) => b.disabled),
        line: getComputedStyle(document.querySelector('.v6-drone-lockline')).display !== 'none',
      };
    });
    assert.deepEqual(r, { tile: false, level: false, mode: true, bright: true, move: true, keep: true, keys: false,
      line: true });
    const k0 = (await song()).hearIn;
    const pc = (k0 + 2) % 12;
    await page.click(`${tid('v6-drone-keys')} .key-btn[data-pc="${pc}"]`);
    await page.waitForTimeout(200);
    assert.equal((await song()).hearIn, k0, 'a tap does not change the key while locked');
    await hold(`${tid('v6-drone-keys')} .key-btn[data-pc="${pc}"]`);
    await until((p) => window.__rig.store.currentSong().hearIn === p, pc);
    const m0 = (await song()).minor;
    await page.click(`${tid('v6-drone-quality')} [data-value="${!m0}"]`);
    await page.waitForTimeout(200);
    assert.equal((await song()).minor, m0);
    // the tile stays live
    await page.click(tid('v6-drone-on'));
    await until(() => window.__rig.store.currentSong().drone.mode === 'off');
    await page.click(tid('v6-drone-on'));
    await until(() => window.__rig.store.currentSong().drone.mode !== 'off');
    // setlist: cueing stays live, adding is frozen
    await page.click(tid('v6-sb-tab-setlist'));
    assert.equal(await page.isDisabled(tid('v6-sl-add')), true);
    const cur = await ev(() => window.__rig.store.currentIndex());
    await page.click(tid(`v6-sl-${cur + 1}`));
    await until(() => !!window.__rig.controller.status.cue);
    await ev(() => window.__rig.controller.clearCue());
    await hold(tid('v6-lock'));
    await until(() => !window.__rig.store.get().settings.performLock);
    assert.equal(await page.isDisabled(tid('v6-sl-add')), false);
    if (keyBefore) {
      await ev(({ id, f }) => {
        for (const [k, val] of Object.entries(f)) window.__rig.store.set(`songs.${id}.${k}`, val);
      }, keyBefore);
    }
  });

  await T('NEXTSONG Setlist: key and tempo, the playing song on top, the sign on Next, the order, Skip, Back', async () => {
    await page.click(tid('v6-sb-tab-setlist'));
    const was = await ev(() => {
      const { store, controller } = window.__rig;
      const sl = store.currentSetlist();
      const out = { id: sl.id, songIds: [...sl.songIds], at: store.currentIndex() };
      store.set(`songs.${sl.songIds[3]}.tempo`, 74);
      return controller.selectSong(sl.songIds[2], { index: 2 }).then(() => out);
    });
    const at = (i) => until((k) => window.__rig.store.currentIndex() === k
      && !window.__rig.controller.status.loading, i, 30000);
    const row = (i) => ev((k) => document.querySelector(`[data-testid="v6-sl-${k}"]`).textContent, i);
    const goText = () => ev(() => document.querySelector('[data-testid="v6-go"]').textContent);
    const name = (i) => ev((k) => window.__rig.store.getSong(window.__rig.store.navIds()[k]).name, i);
    await at(2);
    assert.match(await row(3), /· 74$/);
    assert.match(await goText(), /· 74$/);
    const top = await ev(() => {
      const l = document.querySelector('.v6-slist');
      const n = l.querySelector('.now').getBoundingClientRect();
      const b = l.getBoundingClientRect();
      return { off: Math.round(n.top - b.top), end: l.scrollTop + l.clientHeight >= l.scrollHeight - 2,
        shown: [...l.children].filter((c) => c.getBoundingClientRect().bottom <= b.bottom + 1
          && c.getBoundingClientRect().top >= n.top - 1).length };
    });
    assert.ok(top.off <= 4 || top.end, `the playing song on top (${JSON.stringify(top)})`);
    assert.ok(top.shown >= 3, `it and the next two are seen (${JSON.stringify(top)})`);
    await until(() => ['ready', 'cold', 'loading'].includes(document.querySelector('[data-testid="v6-go-dot"]').dataset.load));
    // the order: the 4th song goes one down, the new 4th is skipped
    const [n3, n4] = [await name(3), await name(4)];
    await page.click(tid('v6-sl-title'));
    await page.focus(`${tid('v6-order-3')} .v6-order-grip`);
    await page.keyboard.press('ArrowDown');
    await until((n) => window.__rig.store.getSong(window.__rig.store.navIds()[4]).name === n, n3);
    await page.click(`${tid('v6-order-3')} .v6-order-pick`);
    await page.click(tid('v6-order-skip'));
    await until((n) => document.querySelector('[data-testid="v6-go"]').textContent.includes(n), n3);
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-sl-3"]').classList.contains('skipped')), true);
    await page.selectOption(`${tid('v6-padfade')} select`, '4');
    assert.equal(await ev(() => window.__rig.store.currentSetlist().padFade), 4);
    const small = await ev(() => [...document.querySelectorAll('[data-testid="v6-order"] .btn')].map((b) => b.getBoundingClientRect())
      .filter((b) => b.width < 44 || b.height < 44).length);
    assert.equal(small, 0, 'every button is 44 px');
    assert.equal(await ev(() => {
      const r = document.querySelector('[data-testid="v6-order"]').getBoundingClientRect();
      return r.top >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth;
    }), true, 'the whole list is on the screen');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/nextsong-order.png` });
    await page.keyboard.press('Escape');
    assert.equal(await ev(() => !!document.querySelector('[data-testid="v6-order"]')), false);
    // a double tap is one step, past the skipped song; Prev is Back
    await page.dblclick(tid('v6-go'));
    await at(4);
    await page.waitForTimeout(300);
    assert.equal(await ev(() => window.__rig.store.currentIndex()), 4);
    await until(() => document.querySelector('[data-testid="v6-prev"]').textContent === '◀ Back');
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/nextsong-setlist.png` });
    await page.click(tid('v6-prev'));
    await at(2);
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-prev"]').textContent), '◀ Prev');
    assert.ok(n4);
    await ev((w) => {
      const { store, controller } = window.__rig;
      store.replaceSetlistSongs(w.id, w.songIds);
      store.setSkip(w.id, 3, false);
      store.set(`setlists.${w.id}.padFade`, null);
      return controller.selectSong(w.songIds[w.at], { index: w.at });
    }, was);
    await at(was.at);
  });

  await T('SETS (D102): next and after with keys in the song bar; the set: drag, a key for one place, play again, '
    + 'remove, Undo; a song from outside by two letters goes in next', async () => {
    await page.click(tid('v6-sb-tab-setlist'));
    const w = await ev(() => {
      const { store, controller } = window.__rig;
      const was = { set: store.currentSetlist().id, song: store.currentSong().id, at: store.currentIndex() };
      const mk = (name) => store.addSong(null, { name, setlistId: null });
      const ids = ['Sets One', 'Sets Two', 'Sets Three', 'Sets Four'].map(mk);
      const out = mk('Zebra Outside');
      const id = store.addSetlist('Sets test', ids, { select: true });
      return controller.selectSong(ids[0], { index: 0 }).then(() => ({ was, ids: [...ids, out], id }));
    });
    const names = () => ev(() => window.__rig.store.currentSetlist().songIds
      .map((x) => window.__rig.store.getSong(x).name.split(' ')[1]).join(' '));
    const isOrder = (o) => until((x) => window.__rig.store.currentSetlist().songIds
      .map((y) => window.__rig.store.getSong(y).name.split(' ')[1]).join(' ') === x, o, 5000);
    const up = () => page.textContent(tid('v6-upnext'));
    try {
      await until(() => /Sets Two/.test(document.querySelector('[data-testid="v6-upnext"]').textContent), null, 20000);
      assert.match(await up(), /^NextSets Two · Cthen Sets Three C$/);
      await page.click(tid('v6-sl-title'));
      // off PANIC, which plays on under an open list
      assert.equal(await ev(() => {
        const a = document.querySelector('[data-testid="v6-order"]').getBoundingClientRect();
        const b = document.querySelector('[data-testid="v6-panic"]').getBoundingClientRect();
        return a.bottom <= b.top || a.right <= b.left;
      }), true, 'PANIC is not covered');
      // the 4th is dragged onto the 2nd's upper half
      const g = await page.locator(`${tid('v6-order-3')} .v6-order-grip`).boundingBox();
      const t = await page.locator(tid('v6-order-1')).boundingBox();
      const foot = () => ev(() => document.querySelector('[data-testid="v6-order-skip"]').getBoundingClientRect().top);
      const y0 = await foot();
      await page.mouse.move(g.x + 20, g.y + 20);
      await page.mouse.down();
      await page.mouse.move(g.x + 20, t.y + 60, { steps: 5 });
      await page.mouse.move(g.x + 20, t.y + 8, { steps: 5 });
      assert.equal(await names(), 'One Two Three Four', 'written on release');
      await page.mouse.up();
      await isOrder('One Four Two Three');
      // the picked one (it was dragged): a key at this place only
      await page.click(tid('v6-order-key'));
      await page.click(`${tid('v6-order-keys')} [data-pc="7"]`);
      await until(() => /Four · G/.test(document.querySelector('[data-testid="v6-upnext"]').textContent));
      assert.equal(await ev((id) => window.__rig.store.getSong(id).hearIn, w.ids[3]), 0, 'the library’s song keeps its key');
      await page.click(tid('v6-order-key')); // Done
      // the playing song once more, and out again; the buttons never move
      await page.click(`${tid('v6-order-0')} .v6-order-pick`);
      assert.equal(await page.textContent(tid('v6-order-next')), 'Play again');
      assert.equal(await page.isDisabled(tid('v6-order-remove')), true, 'not the playing one');
      await page.click(tid('v6-order-next'));
      await isOrder('One One Four Two Three');
      await page.dblclick(tid('v6-order-remove'));
      await isOrder('One Four Two Three');
      assert.equal(await foot(), y0, 'the buttons stay where they are');
      for (const o of ['One One Four Two Three', 'One Four Two Three', 'One Four Two Three', 'One Two Three Four']) {
        await page.click(tid('v6-order-undo'));
        await isOrder(o);
      }
      assert.equal(await page.isDisabled(tid('v6-order-undo')), true);
      await page.keyboard.press('Escape');
      // the leader calls for a song that isn't in the set
      await page.click(tid('v6-sl-add'));
      await page.fill(tid('v6-add-find'), 'ze');
      await page.press(tid('v6-add-find'), 'Enter');
      await isOrder('One Outside Two Three Four');
      assert.equal(await ev(() => !!document.querySelector('[data-testid="v6-addsong"]')), false);
      assert.match(await up(), /^NextZebra Outside · Cthen Sets Two C$/);
      assert.equal((await song()).name, 'Sets One', 'nothing switched');
      await page.click('#toasts .toast-action');
      await isOrder('One Two Three Four');
    } finally {
      await page.keyboard.press('Escape');
      await ev(async (x) => {
        const { store, controller } = window.__rig;
        store.setCurrentSetlist(x.was.set);
        await controller.selectSong(x.was.song, { index: x.was.at });
        store.deleteSetlist(x.id);
        for (const id of x.ids) store.deleteSong(id);
      }, w);
      await clearToasts();
    }
  });

  await T('U3 Setlist: list now / cued, GO names the cue; + Add song: library, Song bank, New song', async () => {
    await page.click(tid('v6-sb-tab-setlist'));
    const cur = await ev(() => window.__rig.store.currentIndex());
    assert.match(await ev((i) => document.querySelector(`[data-testid="v6-sl-${i}"]`).className, cur), /\bnow\b/);
    await page.click(tid(`v6-sl-${cur + 1}`));
    await until((i) => /cued/.test(document.querySelector(`[data-testid="v6-sl-${i}"]`)?.className || ''), cur + 1);
    const nm = await ev((i) => window.__rig.store.getSong(window.__rig.store.navIds()[i]).name, cur + 1);
    await until((n) => document.querySelector('[data-testid="v6-go"]').textContent.includes(n)
      && /^GO/.test(document.querySelector('[data-testid="v6-go"] small').textContent), nm);
    await page.click(tid(`v6-sl-${cur + 1}`)); // a tap on the cued one clears it
    await until(() => !window.__rig.controller.status.cue);
    // From my library: a library song that is not in the set
    const sid0 = (await song()).id;
    const libId = await ev(() => window.__rig.store.addSong(null, { name: 'U3 Library Only', setlistId: null }));
    const n0 = await ev(() => window.__rig.store.currentSetlist().songIds.length);
    await page.click(tid('v6-sl-add'));
    await until(() => !!document.querySelector('[data-testid="v6-addsong"]'));
    assert.equal(await page.isDisabled(tid('v6-add-bank')), true, 'no Song bank packs here');
    await page.click(tid(`v6-add-end-${libId}`));
    await until((n) => window.__rig.store.currentSetlist().songIds.length === n + 1, n0);
    assert.equal(await ev(() => window.__rig.store.currentSetlist().songIds.at(-1)), libId);
    await until((id) => /in the set/.test(document.querySelector(`.v6-add-row[data-id="${id}"]`).textContent), libId);
    // New song: at the end, not selected (the playing sound never changes from here)
    await page.click(tid('v6-add-new'));
    await until((n) => window.__rig.store.currentSetlist().songIds.length === n + 2, n0);
    const last = await ev(() => window.__rig.store.getSong(window.__rig.store.currentSetlist().songIds.at(-1)).name);
    assert.equal(last, 'New Song');
    assert.equal((await song()).id, sid0);
    assert.equal(await ev(() => !!document.querySelector('[data-testid="v6-addsong"]')), false);
    await until((n) => !!document.querySelector(`[data-testid="v6-sl-${n + 1}"]`), n0);
    // From the Song bank (U7a, D17): the browser over the stage, also for openSettings({section: 'bank'}); Settings
    // stays closed (the browser itself is test/phase2/ui-v6-bank)
    await ev(() => window.__rig.ctx.openSettings({ section: 'bank' }));
    await until(() => window.__rig.views.v6.bank?.isOpen === true);
    assert.equal(await ev(() => document.getElementById('view-settings').hidden), true);
    await ev(() => window.__rig.views.v6.bank.close());
    await clearToasts();
    // tidy: the two songs go again
    await ev(({ a }) => {
      const { store } = window.__rig;
      const ids = store.currentSetlist().songIds;
      store.deleteSong(ids.at(-1));
      store.deleteSong(a);
    }, { a: libId });
  });

  await T('TAPGO Setlist: with “Play it at once” a tap switches at once (no cue, GO = next); the New song toast '
    + 'says so; back to Cue, a tap cues', async () => {
    await page.click(tid('v6-sb-tab-setlist'));
    const cur0 = await ev(() => window.__rig.store.currentIndex());
    const ids = await ev(() => window.__rig.store.navIds());
    const t1 = cur0 + 2 < ids.length ? cur0 + 2 : cur0 - 2;
    await page.click(tid(`v6-sl-${cur0 + 1 < ids.length ? cur0 + 1 : cur0 - 1}`));
    await until(() => !!window.__rig.controller.status.cue);
    await ev(() => window.__rig.store.set('settings.songTapAction', 'switch'));
    try {
      await until(() => !window.__rig.controller.status.cue);
      await until(() => !document.querySelector('.v6-slist .cued'));
      await page.click(tid(`v6-sl-${t1}`));
      await until((i) => window.__rig.store.currentIndex() === i, t1, 20000);
      await settled();
      assert.equal(await ev(() => window.__rig.controller.status.cue), null, 'no cue');
      assert.match(await ev((i) => document.querySelector(`[data-testid="v6-sl-${i}"]`).className, t1), /\bnow\b/);
      const nx = await ev(() => window.__rig.controller.goTarget());
      assert.equal(nx && nx.cued, false, 'GO: the next song');
      await clearToasts();
      await page.click(tid('v6-sl-add'));
      await until(() => !!document.querySelector('[data-testid="v6-addsong"]'));
      await page.click(tid('v6-add-new'));
      await until(() => /Tap it to play it\./.test(document.getElementById('toasts')?.textContent || ''));
      const added = await ev(() => window.__rig.store.currentSetlist().songIds.at(-1));
      await ev((id) => window.__rig.store.deleteSong(id), added);
      await clearToasts();
    } finally {
      await ev(() => window.__rig.store.set('settings.songTapAction', null));
    }
    const back = await ev(() => window.__rig.store.currentIndex());
    await page.click(tid(`v6-sl-${back === 0 ? 1 : 0}`));
    await until(() => !!window.__rig.controller.status.cue);
    assert.equal(await ev(() => window.__rig.store.currentIndex()), back, 'cue mode: nothing switches');
    await ev(() => window.__rig.controller.clearCue());
  });

  await T('U3 Notes: the song’s notes, read until tapped (UI-11); arrow keys scroll them, out of the controller',
    async () => {
      await page.click(tid('v6-sb-tab-notes'));
      const id = (await song()).id;
      const n0 = (await song()).notes || '';
      const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}: verse, chorus, bridge.`).join('\n');
      await ev(({ id, long }) => window.__rig.store.set(`songs.${id}.notes`, long), { id, long });
      await until((t) => document.querySelector('[data-testid="v6-notes-text"]').textContent === t, long);
      assert.equal(await ev(() => [...document.querySelector('[data-testid="v6-notes-mod"]')
        .querySelectorAll('input, textarea, [contenteditable="true"]')].filter((e) => !e.hidden).length), 0,
      'read until tapped (UI-11: the text box shows only while editing)');
      await page.focus(tid('v6-notes-text'));
      const prevented = await ev(() => {
        const el = document.querySelector('[data-testid="v6-notes-text"]');
        const e = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true });
        el.dispatchEvent(e);
        return { prevented: e.defaultPrevented, top: el.scrollTop };
      });
      assert.deepEqual({ ...prevented, top: prevented.top > 0 }, { prevented: true, top: true });
      await ev(({ id }) => window.__rig.store.set(`songs.${id}.notes`, ''), { id });
      await until(() => document.querySelector('[data-testid="v6-notes-text"]').classList.contains('empty'));
      // C-SHIP (D33): no "Chart · coming in 2.1"; the Chart button shows while chord charts are on (the D24.7 Esc
      // test before this one turned them off, so it is hidden here; run.mjs "C-SHIP (D33)" checks it on)
      assert.equal(await ev(() => {
        const b = document.querySelector('.v6-notes-chart');
        return b.hidden === (window.__rig.store.get().settings.chartView === false) && !/2\.1/.test(b.textContent);
      }), true, 'Chart: shown with charts on, hidden off; no 2.1');
      await ev(({ id, n0 }) => window.__rig.store.set(`songs.${id}.notes`, n0), { id, n0 });
    });

  await T('U3 skeptic F1: ⟩ / ⟨ / a rail icon pressed from the keyboard keep the focus in the sidebar', async () => {
    // a keyboard press on a button that hides itself moved the focus to the page
    await resetSidebar();
    const act = () => ev(() => (document.activeElement === document.body ? 'body'
      : document.activeElement?.dataset.testid || document.activeElement?.tagName));
    await page.focus(tid('v6-sb-collapse'));
    await page.keyboard.press('Enter');
    assert.equal(await isRail(), true);
    assert.equal(await act(), 'v6-sb-open', '⟩ (Enter) → ⟨');
    await page.keyboard.press('Enter');
    assert.equal(await isRail(), false);
    assert.equal(await act(), 'v6-sb-tab-drone', '⟨ (Enter) → the open tab');
    await page.focus(tid('v6-sb-collapse'));
    await page.keyboard.press('Space');
    await page.focus(tid('v6-rb-notes'));
    await page.keyboard.press('Enter');
    assert.deepEqual([await mounted(), await act()], ['notes', 'v6-sb-tab-notes'], 'a rail icon (Enter) → its tab');
    // a pointer click does not put the focus on ⟨ (Space stays the pedal on the page)
    await page.click(tid('v6-sb-collapse'));
    await page.waitForTimeout(100);
    assert.notEqual(await act(), 'v6-sb-open');
    await page.click(tid('v6-sb-open'));
  });

  await T('U3 skeptic F2: the drone remembers My Pads across a tab switch (per song, as today’s card)', async () => {
    // My Pads → tile off → another tab and back → tile on: My Pads again (as today's card), shown while off too
    await page.click(tid('v6-sb-tab-drone'));
    const id = (await song()).id;
    const mode0 = (await song()).drone.mode;
    await ev((sid) => window.__rig.store.set(`songs.${sid}.drone.mode`, 'files'), id);
    await page.click(tid('v6-drone-on'));
    await until(() => window.__rig.store.currentSong().drone.mode === 'off');
    await page.click(tid('v6-sb-tab-setlist'));
    await page.click(tid('v6-sb-tab-drone'));
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-drone-sound"]').dataset.sound), 'files',
      'the off drone shows the sound it will come back with');
    // DRONEPICK / DRONECHOOSE: and so does the Drone sound chooser
    await page.click(tid('v6-drone-sound'));
    await until(() => !!document.querySelector('[data-testid="v6-dchoose"]'));
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-dchoose"] .v6e-ch-tile.cur')
      ?.dataset.value), 'drone:files', 'the chooser marks the sound the tile brings back');
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6-dchoose"]'));
    await page.click(tid('v6-drone-on'));
    await until(() => window.__rig.store.currentSong().drone.mode !== 'off');
    assert.equal((await song()).drone.mode, 'files');
    // it is this song's: another song's tile does not bring back My Pads (per song, as today)
    await page.click(tid('v6-drone-on'));
    await until(() => window.__rig.store.currentSong().drone.mode === 'off');
    await page.click(tid('v6-sb-tab-notes'));
    const other = await ev(() => {
      const { store } = window.__rig;
      const o = store.navIds().find((x) => x !== store.currentSong().id);
      const was = store.getSong(o).drone.mode;
      store.set(`songs.${o}.drone.mode`, 'synth'); // its Revert snapshot (taken when selected) says Synth
      return { o, was };
    });
    await ev((o) => window.__rig.controller.selectSong(o), other.o);
    await settled();
    await page.click(tid('v6-sb-tab-drone'));
    await ev((o) => window.__rig.store.set(`songs.${o}.drone.mode`, 'off'), other.o);
    await page.click(tid('v6-drone-on'));
    await until(() => window.__rig.store.currentSong().drone.mode !== 'off');
    assert.equal((await song()).drone.mode, 'synth', 'another song: its own Revert snapshot’s source');
    await ev(({ o, was }) => window.__rig.store.set(`songs.${o}.drone.mode`, was), other);
    await ev((sid) => window.__rig.controller.selectSong(sid), id);
    await settled();
    await ev(({ sid, m }) => window.__rig.store.set(`songs.${sid}.drone.mode`, m), { sid: id, m: mode0 });
  });

  // ---------------------------------------------------------------- DRONECHOOSE (2.1.2): the full-screen chooser
  await T('DRONECHOOSE: the Sound button opens the full-screen Drone sound chooser over Perform (Synth & My Pads, '
    + 'then every pad); nothing is written until Use; Use / Cancel / Esc / outside leave you in Perform; Speed is in '
    + 'the module', async () => {
    await ev(() => window.__rig.controller.scenes?.go(null));
    await ev(() => window.__rig.ctx.setView('perform'));
    await page.click(tid('v6-sb-tab-drone'));
    const id = (await song()).id;
    const was = (await song()).drone;
    const drone = () => ev(() => {
      const d = window.__rig.store.currentSong().drone;
      return { mode: d.mode, instrument: d.instrument || null, padSpeed: d.padSpeed ?? null };
    });
    const btn = () => ev(() => {
      const b = document.querySelector('[data-testid="v6-drone-sound"]');
      return { text: b.textContent, sound: b.dataset.sound, label: b.getAttribute('aria-label'),
        popup: b.getAttribute('aria-haspopup') };
    });
    await ev((sid) => {
      const { store } = window.__rig;
      store.set(`songs.${sid}.drone.instrument`, null);
      store.set(`songs.${sid}.drone.mode`, 'synth');
      store.set(`songs.${sid}.drone.padSpeed`, null);
    }, id);
    assert.equal(await page.locator('[data-testid="v6-drone-mode"]').count(), 0, 'no Synth | Pad | My Pads row');
    await until(() => document.querySelector('[data-testid="v6-drone-sound"]')?.dataset.sound === 'synth');
    assert.deepEqual(await btn(), { text: 'Synth', sound: 'synth', label: 'Drone sound: Synth', popup: 'dialog' });
    assert.equal(await page.isVisible(tid('v6-drone-speedrow')), false, 'Synth: no Speed in the module');
    // the full-screen chooser over the Perform view (not a popover menu); Perform stays the view
    await page.click(tid('v6-drone-sound'));
    await until(() => !!document.querySelector('[data-testid="v6-dchoose"] [data-testid="v6e-chooser"]'));
    const o = await ev(() => {
      const host = document.querySelector('[data-testid="v6-dchoose"]');
      const perf = document.querySelector('[data-testid="v6-perform"]').getBoundingClientRect();
      const r = host.querySelector('[data-testid="v6e-chooser-back"]').getBoundingClientRect();
      const dlg = host.querySelector('[data-testid="v6e-chooser"]');
      return {
        view: document.body.dataset.view, inPerform: !!host.closest('[data-testid="v6-perform"]'),
        menu: !!document.querySelector('[data-testid="v6-drone-menu"]'),
        covers: Math.abs(r.width - perf.width) < 2 && Math.abs(r.height - perf.height) < 2,
        role: dlg.getAttribute('role'), modal: dlg.getAttribute('aria-modal'),
        title: dlg.querySelector('.v6e-ch-title').textContent, sub: dlg.querySelector('.v6e-ch-sub').textContent,
        kinds: [...dlg.querySelectorAll('.v6e-ch-cat[data-kind]')].map((b) => b.dataset.kind),
        first: dlg.querySelector('.v6e-ch-cat').textContent,
        tiles: [...dlg.querySelectorAll('.v6e-ch-tile')].map((b) => [b.dataset.value, b.classList.contains('cur')]),
        stars: dlg.querySelectorAll('.v6e-ch-tile ~ .v6e-ch-star').length,
        search: !!dlg.querySelector('[data-testid="v6e-ch-search"]'),
        more: !!dlg.querySelector('[data-testid="v6-dc-more"]'),
        fold: !!dlg.querySelector('[data-testid="v6-dc-foldrow"]'),
      };
    });
    assert.deepEqual([o.view, o.inPerform, o.menu, o.covers, o.role, o.modal, o.title, o.search, o.more],
      ['perform', true, false, true, 'dialog', 'true', 'Drone sound', true, true]);
    assert.match(o.sub, /for the drone, now Synth/);
    assert.equal(o.kinds[0], 'src', 'Synth & My Pads is the first kind');
    assert.match(o.first, /^Synth & My Pads2$/);
    assert.deepEqual(o.tiles, [['drone:synth', true], ['drone:files', false]], 'it opens on the sound now');
    assert.equal(o.stars, 0, 'Synth / My Pads are not instruments: no star');
    assert.equal(o.fold, true, 'My Pads’ folder line under them');
    assert.match(await page.textContent(tid('v6-dc-foldrow')), /No pad folder yet/);
    assert.equal(await page.textContent(tid('v6-dc-folder')), 'Choose folder…');
    // every pad Edit's pad chooser lists (drone-sound.js isDronePad), a kind at a time
    const listed = new Set();
    for (const k of o.kinds) {
      await ev((kk) => [...document.querySelectorAll('[data-testid="v6-dchoose"] .v6e-ch-cat[data-kind]')]
        .find((b) => b.dataset.kind === kk).click(), k);
      for (const v of await ev(() => [...document.querySelectorAll('[data-testid="v6-dchoose"] .v6e-ch-tile')]
        .map((b) => b.dataset.value))) listed.add(v);
    }
    const expected = await ev(async () => {
      const { isDronePad } = await import('/js/views/v6/drone-sound.js');
      return window.__rig.engine.listInstruments().filter(isDronePad).map((it) => `${it.ref.type}:${it.ref.id}`);
    });
    assert.ok(expected.length > 0, 'pads listed');
    assert.deepEqual([...listed].sort(), ['drone:files', 'drone:synth', ...expected].sort());
    // the search finds Synth / My Pads (the best match first) as it finds the pads
    await page.fill(`${DC} ${tid('v6e-ch-search')}`, 'my pads');
    await until(() => document.querySelector('[data-testid="v6-dchoose"] .v6e-ch-tile')?.dataset.value
      === 'drone:files');
    await page.fill(`${DC} ${tid('v6e-ch-search')}`, '');
    // a pad: chosen (nothing written yet), then Use: applied, the chooser goes, Perform stays
    const pick = expected.includes('synth:warm-pad') ? 'synth:warm-pad' : expected[0];
    const k = pick.indexOf(':');
    await showTile(pick);
    await page.click(`${DC} .v6e-ch-tile[data-value="${pick}"]`);
    await page.waitForTimeout(150);
    assert.deepEqual(await drone(), { mode: 'synth', instrument: null, padSpeed: null }, 'nothing before Use');
    const padName = await ev((v) => document.querySelector(`[data-testid="v6-dchoose"] [data-value="${v}"] b`)
      .textContent, pick);
    assert.equal(await page.textContent(`${DC} ${tid('v6e-ch-use')}`), `Use ${padName}`);
    await page.click(`${DC} ${tid('v6e-ch-use')}`);
    await until(() => !document.querySelector('[data-testid="v6-dchoose"]'));
    assert.deepEqual(await drone(), { mode: 'synth', instrument: { type: pick.slice(0, k), id: pick.slice(k + 1) },
      padSpeed: null });
    assert.equal(await ev(() => document.body.dataset.view), 'perform', 'Use leaves you in Perform');
    await until(() => document.querySelector('[data-testid="v6-drone-sound"]').dataset.sound === 'pad');
    const b1 = await btn();
    assert.deepEqual([b1.sound, b1.label], ['pad', `Drone sound: Pad, ${padName}`]);
    // the pad's Speed is in the module now: one 0.05 step a key press (as Edit's), from the end too; 1× clears it
    assert.equal(await page.isVisible(tid('v6-drone-speedrow')), true, 'a pad: its Speed in the module');
    await page.focus(`${tid('v6-drone-speed')} input`);
    await page.keyboard.press('ArrowRight');
    await until(() => window.__rig.store.currentSong().drone.padSpeed === 1.05);
    await page.keyboard.press('Home');
    await until(() => window.__rig.store.currentSong().drone.padSpeed === 0.5);
    await page.keyboard.press('ArrowRight');
    await until(() => window.__rig.store.currentSong().drone.padSpeed === 0.55);
    assert.match(await page.textContent(`${tid('v6-drone-speed')} .fader-value`), /Slower · 0\.55×/);
    await page.click(tid('v6-drone-speedreset'));
    await until(() => !('padSpeed' in window.__rig.store.currentSong().drone));
    await ev(() => document.activeElement?.blur());
    // reopened: it opens on the pad's kind, the pad marked as the sound now
    await page.click(tid('v6-drone-sound'));
    await until(() => !!document.querySelector('[data-testid="v6-dchoose"] .v6e-ch-tile.cur'));
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-dchoose"] .v6e-ch-tile.cur').dataset.value),
      pick);
    // Cancel, Esc and a tap outside the dialog write nothing and leave you in Perform
    for (const how of ['cancel', 'escape', 'outside']) {
      if (!await dcOpen()) await page.click(tid('v6-drone-sound'));
      await until(() => !!document.querySelector('[data-testid="v6-dchoose"]'));
      await showTile('drone:files');
      await page.click(`${DC} .v6e-ch-tile[data-value="drone:files"]`);
      if (how === 'cancel') await page.click(`${DC} ${tid('v6e-ch-cancel')}`);
      else if (how === 'escape') await page.keyboard.press('Escape');
      else await page.mouse.click(4, 120); // the backdrop's edge (the song bar under it)
      await until(() => !document.querySelector('[data-testid="v6-dchoose"]'));
      assert.equal((await drone()).mode, 'synth', `${how}: nothing written`);
      assert.equal(await ev(() => document.body.dataset.view), 'perform');
    }
    // My Pads: Use; the button says so; Speed goes; the module's folder line shows
    await pickDroneSound('drone:files');
    await until(() => window.__rig.store.currentSong().drone.mode === 'files');
    assert.equal((await btn()).sound, 'files');
    assert.match((await btn()).text, /^My Pads/);
    assert.equal(await page.isVisible(tid('v6-drone-speedrow')), false);
    // Synth: the pad goes (as the old Synth did)
    await pickDroneSound('drone:synth');
    await until(() => window.__rig.store.currentSong().drone.mode === 'synth');
    assert.deepEqual(await drone(), { mode: 'synth', instrument: null, padSpeed: null });
    // a long name ellipsizes in the narrow column; the whole name is in the title and the accessible name
    const long = 'user:dronepick-a-very-long-pad-name-that-never-fits-the-column';
    await ev(({ sid, long }) => {
      window.__rig.store.set(`songs.${sid}.drone.instrument`, { type: 'sampler', id: long });
    }, { sid: id, long });
    await until(() => document.querySelector('[data-testid="v6-drone-sound"]').dataset.sound === 'pad');
    const fit = await ev(() => {
      const b = document.querySelector('[data-testid="v6-drone-sound"]');
      const n = b.querySelector('.v6-dsb-n');
      const side = document.querySelector('.v6-side').getBoundingClientRect();
      const r = b.getBoundingClientRect();
      return { clipped: n.scrollWidth > n.clientWidth, inside: r.right <= side.right + 0.5 && r.left >= side.left,
        title: b.title, label: b.getAttribute('aria-label'), ov: getComputedStyle(n).textOverflow };
    });
    assert.deepEqual([fit.clipped, fit.inside, fit.ov], [true, true, 'ellipsis']);
    assert.ok(fit.title.includes(long) && fit.label.includes(long), fit.title);
    // a pad the engine does not list: the chooser says "(not available)" (as Edit's)
    await page.click(tid('v6-drone-sound'));
    await until(() => !!document.querySelector('[data-testid="v6-dchoose"] [data-testid="v6e-ch-missing"]'));
    assert.equal(await page.isVisible(`${DC} ${tid('v6e-ch-missing')}`), true);
    assert.match(await page.textContent(`${DC} ${tid('v6e-ch-missing')}`), /not available/);
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6-dchoose"]'));
    await ev(({ sid, d }) => {
      const { store } = window.__rig;
      store.set(`songs.${sid}.drone.instrument`, d.instrument || null);
      store.set(`songs.${sid}.drone.mode`, d.mode);
      store.set(`songs.${sid}.drone.padSpeed`, d.padSpeed ?? null);
    }, { sid: id, d: was });
  });

  await T('DRONEPICK (UI review item 1): a column too short for the module shows a More fade at its fold; scrolled to '
    + 'the end it goes', async () => {
    await page.click(tid('v6-sb-tab-drone'));
    const st = () => ev(() => {
      const body = document.querySelector('[data-testid="v6-sb-body"]');
      const more = document.querySelector('.v6-drone .v6-d-more');
      const r = more.querySelector('button').getBoundingClientRect();
      const b = body.getBoundingClientRect();
      return { over: body.scrollHeight - body.clientHeight - body.scrollTop > 4, shown: !more.hidden,
        atFold: !more.hidden && Math.abs(r.bottom - (b.bottom - parseFloat(getComputedStyle(body).paddingBottom || 0)))
          < 12 };
    });
    // a short column (as 1440 × 900 with the Start here card): the body held short here, so no window-size rule
    // (the small-window snapshot fold) changes anything else for the tests after this one
    const shorten = (px) => ev((h) => {
      document.querySelector('[data-testid="v6-sb-body"]').style.maxHeight = h ? `${h}px` : '';
    }, px);
    await shorten(300);
    await page.waitForTimeout(200);
    let r = await st();
    assert.deepEqual(r, { over: true, shown: true, atFold: true }, 'short: More at the fold');
    await page.click(tid('v6-drone-more'));
    await until(() => {
      const body = document.querySelector('[data-testid="v6-sb-body"]');
      return body.scrollTop > 0;
    });
    await ev(() => {
      const body = document.querySelector('[data-testid="v6-sb-body"]');
      body.scrollTop = body.scrollHeight;
    });
    await until(() => document.querySelector('.v6-drone .v6-d-more').hidden);
    assert.equal(await page.isVisible(tid('v6-drone-keep')), true, 'Keep across songs reached');
    await shorten(0);
    await page.waitForTimeout(200);
    r = await st();
    assert.equal(r.shown, r.over, 'tall enough: no More unless the module still overflows');
  });

  await T('DRONECHOOSE: from the keyboard (Enter opens it on the sound now, arrows stay in it, Esc empties the '
    + 'search then closes, the focus back on the button); Perform lock freezes the button and closes it, so does a '
    + 'song change; More drone settings… opens Edit › Drone', async () => {
    await page.click(tid('v6-sb-tab-drone'));
    const id = (await song()).id;
    const mode0 = (await song()).drone.mode;
    await ev((sid) => window.__rig.store.set(`songs.${sid}.drone.mode`, 'files'), id);
    const act = () => ev(() => {
      const a = document.activeElement;
      return a?.classList.contains('v6e-ch-tile') ? a.dataset.value : a?.dataset.testid || a?.tagName;
    });
    const song0 = await ev(() => window.__rig.store.get().settings.currentSongId);
    await page.focus(tid('v6-drone-sound'));
    await page.keyboard.press('Enter');
    await until(() => !!document.querySelector('[data-testid="v6-dchoose"]'));
    assert.equal(await act(), 'drone:files', 'the focus starts on the sound now');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await act(), 'drone:synth');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    assert.equal(await ev(() => window.__rig.store.get().settings.currentSongId), song0, 'arrows: no song change');
    assert.equal((await song()).drone.mode, 'files', 'moving the focus chooses nothing');
    await page.keyboard.type('pad');
    assert.equal(await page.inputValue(`${DC} ${tid('v6e-ch-search')}`), 'pad', 'typing goes to the search');
    await page.keyboard.press('Escape');
    assert.equal(await dcOpen(), true, 'the first Esc empties the search');
    assert.equal(await page.inputValue(`${DC} ${tid('v6e-ch-search')}`), '');
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6-dchoose"]'));
    assert.equal(await act(), 'v6-drone-sound', 'Esc gives the focus back to the button');
    assert.equal(await ev(() => document.body.dataset.dialogOpen || ''), '', 'no dialog marked open');
    await ev(() => document.activeElement?.blur());
    // Lock: the button is frozen (as the three buttons were); locking closes an open chooser
    await page.click(tid('v6-drone-sound'));
    await until(() => !!document.querySelector('[data-testid="v6-dchoose"]'));
    await ev(() => window.__rig.store.set('settings.performLock', true));
    await until(() => !document.querySelector('[data-testid="v6-dchoose"]'));
    assert.equal(await page.isDisabled(tid('v6-drone-sound')), true);
    await ev(() => window.__rig.store.set('settings.performLock', false));
    await until(() => !document.querySelector('[data-testid="v6-drone-sound"]').disabled);
    // a song change closes it (its Use would have written to the other song)
    await page.click(tid('v6-drone-sound'));
    await until(() => !!document.querySelector('[data-testid="v6-dchoose"]'));
    const other = await ev(() => window.__rig.store.navIds().find((x) => x !== window.__rig.store.currentSong().id));
    await ev((o) => window.__rig.controller.selectSong(o), other);
    await until(() => !document.querySelector('[data-testid="v6-dchoose"]'));
    await ev((sid) => window.__rig.controller.selectSong(sid), id);
    await settled();
    // More drone settings… → Edit › Drone (My Pads); Edit is still the full editor
    await page.click(tid('v6-drone-sound'));
    await page.click(tid('v6-dc-more'));
    await until(() => document.body.dataset.view === 'edit');
    await until(() => !!document.querySelector('[data-testid="v6e-drone-source"]'));
    assert.equal(await page.locator(DC).count(), 0);
    await ev(() => window.__rig.ctx.setView('perform'));
    await until(() => document.body.dataset.view === 'perform');
    await ev(({ sid, m }) => window.__rig.store.set(`songs.${sid}.drone.mode`, m), { sid: id, m: mode0 });
  });

  // ---------------------------------------------------------------- U-METRO (D23.3): Click module + load state
  const clickOn = () => ev(() => !!window.__rig.engine.clickState?.()?.running);
  const tempo = async () => (await song()).tempo;
  await T('U-METRO Click: today’s chip (toggleClick, count-in / on); tempo − / + (held repeats) / Tap write '
    + 'songs.<id>.tempo; live under Lock, Count-in & level… opens Edit › Song', async () => {
    await resetSidebar();
    await ev(() => window.__rig.controller.scenes?.go(null));
    const id = (await song()).id;
    const tempo0 = await tempo();
    await page.click(tid('v6-sb-tab-metronome'));
    assert.equal(await mounted(), 'metronome');
    // no tempo: the tile and − / + wait for one; Tap sets it
    await ev((sid) => window.__rig.store.set(`songs.${sid}.tempo`, null), id);
    await until(() => document.querySelector('[data-testid="v6-click-bpm"]').textContent === '—');
    assert.deepEqual(await ev(() => ['v6-click-on', 'v6-click-down', 'v6-click-up', 'v6-click-tap']
      .map((t) => document.querySelector(`[data-testid="${t}"]`).disabled)), [true, true, true, false]);
    // Tap: 4 taps 500 ms apart (the Quick sheet's rule: mean of the last ≤ 4 intervals, rounded; timing on this
    // loaded box is loose, so a band)
    await ev(async () => {
      const b = document.querySelector('[data-testid="v6-click-tap"]');
      for (let k = 0; k < 4; k++) {
        b.click();
        if (k < 3) await new Promise((r) => setTimeout(r, 500));
      }
    });
    const tapped = await tempo();
    assert.ok(Number.isInteger(tapped) && tapped >= 95 && tapped <= 125, `tapped ${tapped}`);
    await until((t) => document.querySelector('[data-testid="v6-click-bpm"]').textContent === String(t), tapped);
    // − / +: one press = 1 BPM; Enter on a focused + = 1 BPM; held, it repeats
    await page.click(tid('v6-click-down'));
    assert.equal(await tempo(), tapped - 1);
    await page.click(tid('v6-click-up'));
    await page.click(tid('v6-click-up'));
    assert.equal(await tempo(), tapped + 1);
    await page.focus(tid('v6-click-up'));
    await page.keyboard.press('Enter');
    assert.equal(await tempo(), tapped + 2);
    await page.locator(tid('v6-click-up')).hover();
    await page.mouse.down();
    await page.waitForTimeout(900);
    await page.mouse.up();
    const held = await tempo();
    assert.ok(held >= tapped + 5, `held + repeats (${tapped + 2} → ${held})`);
    await page.waitForTimeout(300);
    assert.equal(await tempo(), held, 'the repeat stops on release');
    // skeptic UI6-small F2: the window losing focus mid-hold (⌘-Tab: no pointerup) stops the repeat; a press slid
    // off the button doesn't swallow the next keyboard step
    await page.mouse.down();
    await page.waitForTimeout(700);
    await ev(() => window.dispatchEvent(new Event('blur')));
    const blurred = await tempo();
    assert.ok(blurred > held, `the hold repeats (${held} → ${blurred})`);
    await page.waitForTimeout(600);
    assert.equal(await tempo(), blurred, 'the repeat stops on window blur');
    await page.mouse.move(5, 5, { steps: 3 });
    await page.mouse.up();
    const ub = await page.locator(tid('v6-click-up')).boundingBox();
    await page.mouse.move(ub.x + ub.width / 2, ub.y + ub.height / 2);
    await page.mouse.down();
    await page.mouse.move(ub.x + ub.width / 2, ub.y - 120, { steps: 4 });
    await page.mouse.up();
    const slid = await tempo();
    assert.equal(slid, blurred + 1, 'a press steps once, slid off it stops');
    await page.focus(tid('v6-click-up'));
    await page.keyboard.press('Enter');
    assert.equal(await tempo(), slid + 1, 'Enter after a slid-off press steps');
    await ev(({ sid }) => window.__rig.store.set(`songs.${sid}.tempo`, 300), { sid: id });
    await until(() => document.querySelector('[data-testid="v6-click-up"]').disabled);
    await ev(({ sid }) => window.__rig.store.set(`songs.${sid}.tempo`, 96), { sid: id });
    // the tile = today's chip: controller.toggleClick() (start with the count-in, stop)
    await page.click(tid('v6-click-on'));
    await until(() => window.__rig.controller.status.click.on === true);
    assert.equal(await clickOn(), true);
    await until(() => document.querySelector('[data-testid="v6-click-on"]').getAttribute('aria-pressed') === 'true');
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-sb-tab-metronome"] .v6-live').hidden), false,
      'the tab dot while the click runs');
    await page.click(tid('v6-click-on'));
    await until(() => window.__rig.controller.status.click.on === false);
    assert.equal(await clickOn(), false);
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-sb-tab-metronome"] .v6-live').hidden), true);
    // Lock: the click, − / + and Tap stay live (today's chip and Quick › This song); Edit is frozen
    await ev(() => window.__rig.store.set('settings.performLock', true));
    await until(() => document.querySelector('[data-testid="v6-click-edit"]').disabled);
    await page.click(tid('v6-click-up'));
    assert.equal(await tempo(), 97);
    assert.equal(await page.isDisabled(tid('v6-click-tap')), false);
    await page.click(tid('v6-click-on'));
    await until(() => window.__rig.controller.status.click.on === true);
    await page.click(tid('v6-click-on'));
    await until(() => window.__rig.controller.status.click.on === false);
    await ev(() => window.__rig.store.set('settings.performLock', false));
    await until(() => !document.querySelector('[data-testid="v6-click-edit"]').disabled);
    assert.match(await page.textContent(tid('v6-click-setup')), /4\/4 · count-in (none|\d bars?)/);
    await page.click(tid('v6-click-edit'));
    await until(() => document.body.dataset.view === 'edit');
    assert.equal(await ev(() => window.__rig.views.edit.editState.selected), 'song');
    // back to Edit's first tab: the song panel mounts other listeners than slot:0's (the on / off cycles check
    // compares the store's listener count with boot's)
    await ev(() => window.__rig.views.edit.editState.select('slot:0'));
    await ev(() => window.__rig.ctx.setView('perform'));
    await until(() => document.body.dataset.view === 'perform');
    await ev(({ sid, t }) => window.__rig.store.set(`songs.${sid}.tempo`, t), { sid: id, t: tempo0 });
  });

  await T('U-METRO load state: “Loading…” / “Preparing n of m” at the top of the sidebar, a spinner on the rail',
    async () => {
      const fake = (patch) => ev((p) => {
        const c = window.__rig.controller;
        c.dispatchEvent(new CustomEvent('status', { detail: { ...c.status, ...p } }));
      }, patch);
      const line = () => ev(() => {
        const l = document.querySelector('[data-testid="v6-sb-load"]');
        const r = document.querySelector('[data-testid="v6-rail-load"]');
        return { line: l.hidden ? null : l.textContent, lineShown: !!l.offsetParent, rail: !r.hidden,
          railShown: !!r.offsetParent };
      });
      assert.deepEqual(await line(), { line: null, lineShown: false, rail: false, railShown: false }, 'idle: nothing');
      const h0 = await ev(() => document.querySelector('[data-testid="v6-sb-body"]').getBoundingClientRect().top);
      await fake({ loading: true });
      assert.deepEqual(await line(), { line: 'Loading…', lineShown: true, rail: true, railShown: false });
      // at the default width the line sits beside ⋯ ⟩ (the tabs have their own row): the module does not move
      const h1 = await ev(() => document.querySelector('[data-testid="v6-sb-body"]').getBoundingClientRect().top);
      assert.ok(Math.abs(h1 - h0) < 0.5, `the module stays put (${h0} → ${h1})`);
      await clearToasts();
      await page.screenshot({ path: path.join(SHOTS, 'umetro-loading-1280.png') });
      await page.click(tid('v6-sb-collapse'));
      assert.deepEqual(await line(), { line: 'Loading…', lineShown: false, rail: true, railShown: true });
      await page.screenshot({ path: path.join(SHOTS, 'umetro-rail-loading-1280.png') });
      await fake({ loading: false, ready: false });
      await page.click(tid('v6-sb-open'));
      const r = await line();
      assert.match(r.line || '', /^Preparing \d+ of \d+$/);
      await fake({ loading: false, ready: true });
      assert.deepEqual(await line(), { line: null, lineShown: false, rail: false, railShown: false });
      // skeptic UI6-small F3: at 1024 × 700 (a 220 px sidebar) "Preparing n of m" sits beside ⋯ ⟩ too (it wrapped ⟩
      // onto a third row and pushed the module down 50 px), and at 240–270 px
      const vp = page.viewportSize();
      try {
        for (const [w, h, side] of [[1024, 700, null], [1280, 800, 250]]) {
          await page.setViewportSize({ width: w, height: h });
          if (side) await ev((px) => { document.querySelector('.v6-side').style.width = `${px}px`; }, side);
          await page.waitForTimeout(300);
          const geo = () => ev(() => {
            const r = (s) => document.querySelector(s).getBoundingClientRect();
            return { body: Math.round(r('[data-testid="v6-sb-body"]').top),
              x: Math.round(r('[data-testid="v6-sb-collapse"]').top),
              c: Math.round(r('[data-testid="v6-sb-customize"]').top), w: Math.round(r('.v6-side').width) };
          });
          const g0 = await geo();
          await fake({ loading: false, ready: false });
          await until(() => !document.querySelector('[data-testid="v6-sb-load"]').hidden);
          const g1 = await geo();
          const t = await ev(() => document.querySelector('[data-testid="v6-sb-load"]').textContent);
          assert.match(t, /^Preparing/);
          assert.equal(g1.body, g0.body, `${w}×${h} (${g0.w} px sidebar): the module stays put `
            + JSON.stringify([g0, g1]));
          assert.equal(g1.x, g1.c, `${w}×${h}: ⋯ and ⟩ share a row ${JSON.stringify(g1)}`);
          await fake({ loading: false, ready: true });
          if (side) await ev(() => { document.querySelector('.v6-side').style.width = ''; });
        }
      } finally {
        await page.setViewportSize(vp);
        await page.waitForTimeout(300);
      }
    });

  await T('U-METRO: a layout saved before Click gets it appended and shown; ⋯ customize lists it', async () => {
    await ev((k) => localStorage.setItem(k, JSON.stringify({ open: true, starts: 'open', width: null, tab: 'notes',
      order: ['notes', 'drone', 'setlist'], hidden: [] })), KEY);
    await ev(async () => {
      window.__rig.unmountViews(); // D64: a remount rereads the layout
      await window.__rig.mountViews();
    });
    await until(() => !!document.querySelector('[data-testid="v6-perform"] .v6-side'));
    assert.deepEqual(await tabIds(), ['notes', 'drone', 'setlist', 'metronome']);
    assert.equal(await mounted(), 'notes');
    await page.click(tid('v6-sb-customize'));
    assert.equal(await page.getAttribute(tid('v6-cz-show-metronome'), 'aria-checked'), 'true');
    await page.keyboard.press('Escape');
    // four tabs fit (44 px each) without overflowing the header
    const fit = await ev(() => {
      const t = document.querySelector('.v6-sb-tabs');
      return { over: t.scrollWidth - t.clientWidth,
        min: Math.min(...[...t.children].map((b) => b.getBoundingClientRect().width)) };
    });
    assert.ok(fit.over <= 0 && fit.min >= 43.5, JSON.stringify(fit));
    await page.click(tid('v6-sb-tab-metronome'));
    await clearToasts();
    await ev(() => document.activeElement?.blur?.());
    await page.mouse.move(5, 5);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS, 'umetro-click-1280.png') });
    await resetSidebar();
  });

  await T('U3 screenshots: 1280×800 Sanctuary, sidebar open / collapsed / wide', async () => {
    await resetSidebar();
    await ev(() => {
      const { store, controller } = window.__rig;
      controller.scenes.go(null);
      store.resetToFactory(store.currentSong().id);
    });
    await setSlots(5);
    await until(() => document.querySelectorAll('.v6-strip:not([hidden])').length === 5);
    const shoot = async (name) => {
      await clearToasts();
      await ev(() => document.activeElement?.blur?.());
      await page.mouse.move(5, 5);
      await page.waitForTimeout(400);
      await page.screenshot({ path: path.join(SHOTS, name) });
    };
    await shoot('u3-open-1280.png');
    await page.click(tid('v6-sb-tab-setlist'));
    await shoot('u3-setlist-1280.png');
    await page.click(tid('v6-sb-customize'));
    await shoot('u3-customize-1280.png');
    await page.keyboard.press('Escape');
    await page.click(tid('v6-sb-collapse'));
    await shoot('u3-collapsed-1280.png');
    await page.click(tid('v6-rb-drone'));
    await dragGrip(-1500);
    await shoot('u3-wide-1280.png');
    await resetSidebar();
  });

  await T('U3 iPad portrait 820×1180: a wide panel under the strips, no grip; folds to a row', async () => {
    const c = await browser.newContext({ viewport: { width: 820, height: 1180 } });
    const errs = [];
    try {
      await pinTheme(c, 'sanctuary');
      await c.grantPermissions([...MIDI_PERMISSIONS], { origin });
      const p = await c.newPage();
      p.on('console', (m) => {
        if (m.type() === 'error') errs.push(m.text());
      });
      p.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
      p.on('response', (r) => {
        if (r.status() >= 400) errs.push(`HTTP ${r.status()} ${r.url()}`);
      });
      await p.goto(`${origin}/`);
      await waitRigReady(p, { timeout: 40000 });
      await p.waitForFunction(() => !!window.__rig.views.v6, null, { timeout: 20000 });
      await p.waitForTimeout(800);
      const r = await p.evaluate(() => {
        const q = (s) => document.querySelector(s).getBoundingClientRect();
        const side = q('.v6-side');
        const strips = q('.v6-stripsarea');
        const left = q('.v6-left');
        const board = document.querySelector('.v6-board');
        const bs = board.getBoundingClientRect();
        return {
          portrait: window.__rig.views.v6.sidebar.portrait,
          below: side.top >= strips.bottom - 0.5,
          spans: Math.abs(side.left - left.left) < 1 && Math.abs(side.right - bs.right) < 1,
          grip: !!document.querySelector('[data-testid="v6-sb-grip"]')?.offsetParent,
          inBoard: side.bottom <= bs.bottom + 0.5,
          wide: document.querySelector('.v6-side').classList.contains('wide'),
          droneGrid: getComputedStyle(document.querySelector('.v6-drone')).display,
        };
      });
      assert.deepEqual(r, { portrait: true, below: true, spans: true, grip: false, inBoard: true, wide: true,
        droneGrid: 'grid' });
      await p.evaluate(clearToastsInPage);
      await p.waitForTimeout(300);
      await p.screenshot({ path: path.join(SHOTS, 'u3-ipad-portrait-820.png') });
      await p.click('[data-testid="v6-sb-collapse"]');
      const rail = await p.evaluate(() => document.querySelector('.v6-side').getBoundingClientRect().height);
      assert.ok(rail < 80, `the folded panel is one row (${rail} px)`);
      await p.click('[data-testid="v6-rb-setlist"]');
      assert.equal(await p.evaluate(() => window.__rig.views.v6.sidebar.mounted), 'setlist');
      assert.deepEqual(errs, []);
    } finally {
      await c.close();
    }
  });
}
