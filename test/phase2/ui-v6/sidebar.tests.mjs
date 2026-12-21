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
  /** DRONEPICK: choose a drone sound from the Drone sound menu (its one button), then close the menu. */
  async function pickDroneSound(value) {
    if (!await page.$(tid('v6-drone-menu'))) await page.click(tid('v6-drone-sound'));
    await page.click(`${tid('v6-drone-menu')} .v6-dm-it[data-value="${value}"]`);
    await page.click(tid('v6-dm-done'));
    await until(() => !document.querySelector('[data-testid="v6-drone-menu"]'));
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
    await pickDroneSound('files');
    await until(() => window.__rig.store.currentSong().drone.mode === 'files');
    await pickDroneSound('synth');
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
    await page.click(tid('v6-add-library'));
    await page.click(tid(`v6-add-lib-${libId}`));
    await until((n) => window.__rig.store.currentSetlist().songIds.length === n + 1, n0);
    assert.equal(await ev(() => window.__rig.store.currentSetlist().songIds.at(-1)), libId);
    await until((id) => !document.querySelector(`[data-testid="v6-add-lib-${id}"]`), libId);
    await page.click(tid('v6-add-back'));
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
    // DRONEPICK: and so does the Drone sound menu
    await page.click(tid('v6-drone-sound'));
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-drone-menu"] [aria-checked="true"]')
      ?.dataset.value), 'files', 'the menu marks the sound the tile brings back');
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6-drone-menu"]'));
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

  // ---------------------------------------------------------------- DRONEPICK (2.1.x): one button, one menu
  await T('DRONEPICK: the Sound row is one button naming the sound; it opens the Drone sound menu over Perform '
    + '(Synth, My Pads + folder line, the pads, Speed); a tap applies at once; Esc / outside / Done close it',
  async () => {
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
        popup: b.getAttribute('aria-haspopup'), expanded: b.getAttribute('aria-expanded') };
    });
    await ev((sid) => {
      const { store } = window.__rig;
      store.set(`songs.${sid}.drone.instrument`, null);
      store.set(`songs.${sid}.drone.mode`, 'synth');
      store.set(`songs.${sid}.drone.padSpeed`, null);
    }, id);
    // the three buttons are gone; one names the sound
    assert.equal(await page.locator('[data-testid="v6-drone-mode"]').count(), 0, 'no Synth | Pad | My Pads row');
    await until(() => document.querySelector('[data-testid="v6-drone-sound"]')?.dataset.sound === 'synth');
    assert.deepEqual(await btn(), { text: 'Synth', sound: 'synth', label: 'Drone sound: Synth', popup: 'dialog',
      expanded: 'false' });
    // opens over Perform: the view stays, the strips stay on screen behind it
    await page.click(tid('v6-drone-sound'));
    await until(() => !!document.querySelector('[data-testid="v6-drone-menu"]'));
    const o = await ev(() => {
      const menu = document.querySelector('[data-testid="v6-drone-menu"]');
      const r = menu.getBoundingClientRect();
      return {
        view: document.body.dataset.view, inPerform: !!menu.closest('[data-testid="v6-perform"]'),
        role: menu.getAttribute('role'), list: menu.querySelector('[role="menu"]')?.getAttribute('aria-label'),
        strips: document.querySelectorAll('.v6-strip:not([hidden])').length > 0,
        inView: r.top >= 0 && r.left >= 0 && r.bottom <= innerHeight && r.right <= innerWidth,
        rows: [...menu.querySelectorAll('.v6-dm-it')].map((b) => [b.dataset.value, b.getAttribute('role'),
          b.getAttribute('aria-checked')]),
        speed: !menu.querySelector('[data-testid="v6-dm-speedrow"]').hidden,
        folder: !menu.querySelector('[data-testid="v6-dm-foldrow"]').hidden,
        expanded: document.querySelector('[data-testid="v6-drone-sound"]').getAttribute('aria-expanded'),
      };
    });
    assert.equal(o.view, 'perform');
    assert.deepEqual([o.inPerform, o.role, o.list, o.strips, o.inView, o.expanded],
      [true, 'dialog', 'Drone sound', true, true, 'true']);
    assert.deepEqual(o.rows.slice(0, 2), [['synth', 'menuitemradio', 'true'], ['files', 'menuitemradio', 'false']]);
    // the pads are Edit's pad chooser's (drone-sound.js isDronePad over the engine's list)
    const pads = o.rows.slice(2).map((r) => r[0]);
    const expected = await ev(async () => {
      const { isDronePad } = await import('/js/views/v6/drone-sound.js');
      return window.__rig.engine.listInstruments().filter(isDronePad).map((it) => `${it.ref.type}:${it.ref.id}`);
    });
    assert.ok(pads.length > 0, 'pads listed');
    assert.deepEqual([...pads].sort(), [...expected].sort());
    assert.deepEqual([o.speed, o.folder], [false, false], 'Synth: no Speed, no folder line');
    // a pad: applied at once, the menu stays (Speed shows), the button names it
    const pick = pads.includes('synth:warm-pad') ? 'synth:warm-pad' : pads[0];
    const k = pick.indexOf(':');
    await page.click(`${tid('v6-drone-menu')} .v6-dm-it[data-value="${pick}"]`);
    await until(() => !!window.__rig.store.currentSong().drone.instrument);
    assert.deepEqual(await drone(), { mode: 'synth', instrument: { type: pick.slice(0, k), id: pick.slice(k + 1) },
      padSpeed: null });
    const padName = await ev((v) => document.querySelector(`[data-testid="v6-drone-menu"] [data-value="${v}"]`)
      .textContent, pick);
    await until((v) => document.querySelector(`[data-testid="v6-drone-menu"] [data-value="${v}"]`)
      .getAttribute('aria-checked') === 'true', pick);
    const b1 = await btn();
    assert.deepEqual([b1.sound, b1.text, b1.label], ['pad', `Pad${padName}`, `Drone sound: Pad, ${padName}`]);
    assert.equal(await page.isVisible(tid('v6-dm-speedrow')), true, 'a pad: its Speed');
    assert.equal(await page.isVisible(tid('v6-drone-menu')), true, 'the menu stays open after a choice');
    // Speed: one 0.05 step a key press (as Edit's), from the end too; 1× clears it
    await page.focus(`${tid('v6-dm-speed')} input`);
    await page.keyboard.press('ArrowRight');
    await until(() => window.__rig.store.currentSong().drone.padSpeed === 1.05);
    await page.keyboard.press('Home');
    await until(() => window.__rig.store.currentSong().drone.padSpeed === 0.5);
    await page.keyboard.press('ArrowRight');
    await until(() => window.__rig.store.currentSong().drone.padSpeed === 0.55);
    assert.match(await page.textContent(`${tid('v6-dm-speed')} .fader-value`), /Slower · 0\.55×/);
    await page.click(tid('v6-dm-speedreset'));
    await until(() => !('padSpeed' in window.__rig.store.currentSong().drone));
    // My Pads: the folder line (no folder in this browser: Choose folder…), the button says so
    await page.click(`${tid('v6-drone-menu')} .v6-dm-it[data-value="files"]`);
    await until(() => window.__rig.store.currentSong().drone.mode === 'files');
    assert.equal(await page.isVisible(tid('v6-dm-foldrow')), true);
    assert.equal(await page.isVisible(tid('v6-dm-speedrow')), false);
    assert.match(await page.textContent(tid('v6-dm-folder')), /folder/i);
    assert.equal((await btn()).sound, 'files');
    assert.match((await btn()).text, /^My Pads/);
    // Synth: the pad goes (as the old Synth did)
    await page.click(`${tid('v6-drone-menu')} .v6-dm-it[data-value="synth"]`);
    await until(() => window.__rig.store.currentSong().drone.mode === 'synth');
    assert.deepEqual(await drone(), { mode: 'synth', instrument: null, padSpeed: null });
    // Done, Esc, a tap outside and the button again all close it
    await page.click(tid('v6-dm-done'));
    await until(() => !document.querySelector('[data-testid="v6-drone-menu"]'));
    assert.equal((await btn()).expanded, 'false');
    for (const how of ['escape', 'outside', 'button']) {
      await page.click(tid('v6-drone-sound'));
      await until(() => !!document.querySelector('[data-testid="v6-drone-menu"]'));
      if (how === 'escape') await page.keyboard.press('Escape');
      else if (how === 'outside') await page.click('[data-testid="v6-snaps"] > .v6-cap'); // a plain caption
      else await page.click(tid('v6-drone-sound'));
      await until(() => !document.querySelector('[data-testid="v6-drone-menu"]'));
    }
    assert.equal(await ev(() => document.body.dataset.view), 'perform');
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
    // the menu shows a pad the engine does not list as chosen, "(not available)" (as Edit's pad line)
    await page.click(tid('v6-drone-sound'));
    await until(() => !!document.querySelector('[data-testid="v6-drone-menu"] .v6-dm-miss'));
    assert.equal(await ev(() => document.querySelector('[data-testid="v6-drone-menu"] .v6-dm-miss')
      .getAttribute('aria-checked')), 'true');
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6-drone-menu"]'));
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

  await T('DRONEPICK: the menu from the keyboard (focus on the chosen row, ↑ / ↓ stay in it, Esc gives the focus '
    + 'back); Perform lock freezes the button and closes an open menu; More drone settings… opens Edit › Drone',
  async () => {
    await page.click(tid('v6-sb-tab-drone'));
    const id = (await song()).id;
    const mode0 = (await song()).drone.mode;
    await ev((sid) => window.__rig.store.set(`songs.${sid}.drone.mode`, 'files'), id);
    const act = () => ev(() => {
      const a = document.activeElement;
      return a?.dataset.testid === 'v6-dm-pad' ? a.dataset.value : a?.dataset.testid || a?.tagName;
    });
    await ev(() => {
      window.__dpArrows = 0;
      window.__dpArrow = (e) => { if (/^Arrow/.test(e.key)) window.__dpArrows += 1; };
      document.addEventListener('keydown', window.__dpArrow);
    });
    const song0 = await ev(() => window.__rig.store.get().settings.currentSongId);
    await page.focus(tid('v6-drone-sound'));
    await page.keyboard.press('Enter');
    await until(() => !!document.querySelector('[data-testid="v6-drone-menu"]'));
    assert.equal(await act(), 'v6-dm-files', 'the focus starts on the chosen row');
    await page.keyboard.press('ArrowUp');
    assert.equal(await act(), 'v6-dm-synth');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    const third = await act();
    assert.ok(/:/.test(third), `the first pad has the focus (${third})`);
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowDown');
    assert.equal(await act(), 'v6-dm-synth', '↓ from the last row wraps');
    assert.equal(await ev(() => window.__dpArrows), 0, 'the arrows never reached the controller');
    assert.equal(await ev(() => window.__rig.store.get().settings.currentSongId), song0);
    assert.equal((await song()).drone.mode, 'files', 'moving the focus chooses nothing');
    await page.keyboard.press('Escape');
    await until(() => !document.querySelector('[data-testid="v6-drone-menu"]'));
    assert.equal(await act(), 'v6-drone-sound', 'Esc gives the focus back to the button');
    await ev(() => document.removeEventListener('keydown', window.__dpArrow));
    await ev(() => document.activeElement?.blur());
    // Lock: the button is frozen (as the three buttons were); locking closes an open menu
    await page.click(tid('v6-drone-sound'));
    await until(() => !!document.querySelector('[data-testid="v6-drone-menu"]'));
    await ev(() => window.__rig.store.set('settings.performLock', true));
    await until(() => !document.querySelector('[data-testid="v6-drone-menu"]'));
    assert.equal(await page.isDisabled(tid('v6-drone-sound')), true);
    await ev(() => window.__rig.store.set('settings.performLock', false));
    await until(() => !document.querySelector('[data-testid="v6-drone-sound"]').disabled);
    // More drone settings… → Edit › Drone (My Pads); Edit is still the full editor
    await page.click(tid('v6-drone-sound'));
    await page.click(tid('v6-dm-more'));
    await until(() => document.body.dataset.view === 'edit');
    await until(() => !!document.querySelector('[data-testid="v6e-drone-source"]'));
    assert.equal(await page.locator(tid('v6-drone-menu')).count(), 0);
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
