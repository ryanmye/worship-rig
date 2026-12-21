// Sidebar module: Drone (D16 "Drone keeps today's key grid, Synth / My Pads and Keep across songs"; UI6-build-plan U3;
// mockup mock_v6.py drone()). Today's Key & drone card (views/perform.js) as a module: the same ON tile, Synth /
// My Pads, the key grid, Major / Minor, Level, Brightness, Movement, Follow chords, Continue across songs ("Keep
// across songs") and the pad-folder line, with the same writes (songs.<id>.drone.*, hearIn / playIn, minor) and the
// same Perform-lock rules (perform.js LOCK): the tile and Level stay live, the key grid and Major / Minor need a
// 600 ms hold, the sound, Brightness, Movement and the toggles are frozen. "Sustain" (a drone pedal hold) is not
// in the engine or the store yet: shown disabled, "coming".
// DRONEPICK (2.1.x, Ryan: "the three should really be 1 button … the same menu with everything in it, with perform
// view in the background"): the Sound row is one button naming the sound (Synth / Pad · <name> / My Pads · <keys>).
// It opens the Drone sound menu over the view it is in (a popover: Perform stays live behind it): Synth, My Pads and
// its folder line, every pad Edit › Drone's pad chooser lists (drone-sound.js isDronePad, grouped as chooser.js
// does) and the pad's Speed. A tap applies at once, as Synth / My Pads always did and as Edit's Use does for a pad
// (Edit has no audition for the drone); the menu stays open so Speed or another pad can follow. Edit › Drone keeps
// its controls; the menu's "More drone settings" goes there.
import { h, setText, disposer } from '../../components/util.js';
import { fader } from '../../components/fader.js';
import { toggle, segmented } from '../../components/buttons.js';
import { keyGrid } from '../../components/keys.js';
import { onTile } from '../../components/onTile.js';
import { say } from '../../components/voice.js';
import { keyName, transposeSemis, mod12 } from '../../../shared/music.js';
import { droneOnMode } from '../../../shared/song-diff.js';
import { holdGate, brightnessWord, movementWord } from '../perform-lib.js';
import { button, popover, icon } from '../lib.js';
import { chooserKinds } from '../edit/chooser.js';
import { browserEngine, isDronePad, padSpeedOf, speedWord, speedText, speedKeys } from '../drone-sound.js';

/** A shell that rescans a pad folder itself: Electron, and the native app since lane N4 (its rig.listPads). */
const shellPads = (rig) => !!(rig
  && (rig.isElectron || (rig.shell === 'native' && typeof rig.listPads === 'function')));

/** "C major", "F# minor" (perform.js renderDroneReadout's wording). */
export const droneKeyLabel = (pc, minor) => `${keyName(pc, minor).replace(/m$/, '')} ${minor ? 'minor' : 'major'}`;

// skeptic UI6-U3 F2: the Synth / My Pads the ON tile turned off is remembered per song for as long as the sidebar
// lives (keyed by its module ctx), not per mount: today's card is always mounted and keeps it until the song changes,
// while this module is unmounted by every tab switch or fold, which made "off, look at the setlist, on" come back as
// Synth instead of My Pads.
const lastSources = new WeakMap(); // module ctx → {id, source}

export default {
  id: 'drone',
  label: 'Drone',
  blurb: 'key, level, sound',
  icon: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.2"/>',
  /**
   * Tab dot + rail key while the drone is on.
   * @param {object} state  store state
   * @returns {{live:boolean, text:string, title:string}|null}
   */
  badge(state) {
    const s = state.songs[state.settings.currentSongId];
    if (!s) return null;
    const on = s.drone.mode !== 'off';
    return {
      live: on, text: on ? keyName(s.hearIn, s.minor) : '',
      title: on ? `drone on, ${droneKeyLabel(s.hearIn, s.minor)}` : 'drone off',
    };
  },
  /**
   * @param {HTMLElement} el
   * @param {object} m  sidebar module ctx (the v6 view context + size)
   * @returns {{destroy():void}}
   */
  mount(el, m) {
    const { store, controller, engine } = m;
    const d = disposer();
    const comps = [];
    const use = (c) => (comps.push(c), c);
    let shownId = null;
    // Synth / My Pads before the tile turned the drone off (perform.js round-3 fix 5), per song (F2 above)
    if (!lastSources.has(m)) lastSources.set(m, { id: null, source: null });
    const last = lastSources.get(m);
    const lastSourceOf = (s) => (s && last.id === s.id ? last.source : null);
    let padsInfo = null;
    let menu = null; // DRONEPICK: the open Drone sound menu {el, close(), render()}
    const song = () => store.currentSong();
    // D26.1: the drone as it plays (a snapshot may hold its ON / sound / key); a field the playing snapshot holds goes
    // on top of it (controller.scenes.take / adjust: heard, transient, kept by Save), never into the song
    const heard = (s = song()) => (s ? m.liveOf(s) : s);
    const setSong = (field, value) => {
      const s = song();
      if (!s) return false;
      return !!controller.scenes?.take?.(`songs.${s.id}.${field}`, value) || store.set(`songs.${s.id}.${field}`, value);
    };
    const setMinor = (minor) => {
      const h0 = heard();
      if (h0 && controller.scenes?.adjust?.('drone.key', { pc: h0.hearIn, minor: !!minor })) return true;
      return setSong('minor', !!minor);
    };

    const tile = use(onTile({
      label: 'Drone', color: 'var(--drone)', testid: 'v6-drone-on', title: 'Tap to turn the drone on or off',
      onToggle: (on) => setOn(on),
    }));
    // DRONEPICK: one button for the sound (it replaced 2.0.1's Synth | Pad | My Pads, whose Pad went to Edit's
    // chooser); its words are set in render()
    const soundKind = h('b.v6-dsb-k');
    const soundName = h('span.v6-dsb-n');
    const soundBtn = button(d, '.v6-dsb', [soundKind, soundName, icon('down', 16)], {
      'data-testid': 'v6-drone-sound', 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    });
    d.listen(soundBtn, 'click', (e) => {
      if (menu) return menu.close();
      if (m.isLocked() || !song()) return render(); // frozen under lock, as the three buttons were
      openMenu(e.detail === 0); // detail 0: Enter / Space on the focused button (a pointer click counts 1+)
      return undefined;
    });
    const grid = use(keyGrid({
      label: 'Song key',
      onSelect: (pc) => {
        if (m.isLocked()) {
          if (!gridGate.justHeld()) hint();
          return render();
        }
        setKey(pc);
      },
    }));
    grid.el.dataset.testid = 'v6-drone-keys';
    const quality = use(segmented({
      label: 'Major or minor',
      options: [{ value: false, label: 'Major' }, { value: true, label: 'Minor' }],
      onChange: (val) => {
        if (m.isLocked()) {
          if (!qualityGate.justHeld()) hint();
          return render();
        }
        setMinor(!!val);
      },
    }));
    quality.el.dataset.testid = 'v6-drone-quality';
    const gridGate = holdGate(grid.el, {
      selector: '.key-btn', enabled: m.isLocked, run: (b) => setKey(Number(b.dataset.pc)), onHint: () => hint(), d,
    });
    const qualityGate = holdGate(quality.el, {
      selector: '.seg', enabled: m.isLocked, run: (b) => setMinor(b.dataset.value === 'true'),
      onHint: () => hint(), d,
    });
    const common = { compact: true, color: 'var(--drone)', relative: true, resetOnDoubleClick: false };
    // while a scene plays, the level is a live move on top of it (perform.js sceneLevel, v11-scenes)
    const level = use(fader({
      ...common, path: 'drone.gain', label: 'Level',
      onChange: (x) => m.sceneLevel('drone.gain', x) || setSong('drone.gain', x),
    }));
    level.el.dataset.testid = 'v6-drone-level';
    // D24.6: the word and a percentage, as today's Key & drone card (views/perform.js "Soft · 48%")
    const pct = (word) => (x) => `${word(x)} · ${Math.round(x * 100)}%`;
    const bright = use(fader({
      ...common, path: 'drone.brightness', label: 'Bright', format: pct(brightnessWord),
      onChange: (x) => setSong('drone.brightness', x),
    }));
    bright.el.dataset.testid = 'v6-drone-bright';
    const move = use(fader({
      ...common, path: 'drone.movement', label: 'Move', format: pct(movementWord),
      onChange: (x) => setSong('drone.movement', x),
    }));
    move.el.dataset.testid = 'v6-drone-move';
    const sustain = button(d, '.v6-qb.v6-drone-sus', [h('b', { text: 'Sustain' }), h('small', { text: 'coming' })], {
      disabled: true, 'data-testid': 'v6-drone-sustain',
      title: 'A pedal hold for the drone is not in Worship Rig yet',
    });
    sustain.hidden = true; // 2.0.1 (Ryan): no placeholder for an unbuilt control on the stage
    const keep = use(toggle({
      label: 'Keep across songs', className: 'v6-drone-keep',
      title: 'Keep the drone playing when you switch songs (it glides to the new key)',
      onChange: (on) => setSong('drone.continueAcrossSongs', on),
    }));
    keep.el.dataset.testid = 'v6-drone-keep';
    const follow = use(toggle({
      label: 'Follow chords', className: 'v6-drone-follow',
      title: 'The synth drone follows the chords you hold below middle C (experimental)',
      onChange: (on) => setSong('drone.chordFollow', on),
    }));
    follow.el.dataset.testid = 'v6-drone-follow';
    const lockLine = h('div.v6-drone-lockline', {}, h('span.hold-tag', { text: 'HOLD' }),
      h('span', { text: 'a key or Major / Minor to change it while locked' }));
    const padText = h('span.v6-pad-t', { text: '' });
    const padBtn = button(d, '.v6-pad-btn', 'Choose folder…', { 'data-testid': 'v6-drone-pads' });
    d.listen(padBtn, 'click', () => folderAction());
    const pads = h('div.v6-pads', {}, padText, padBtn);

    // DRONEPICK (UI review of 2.1.0, item 1): a short column (1440 × 900 with the Start here card, iPad landscape)
    // scrolls the module, and with overlay scrollbars nothing showed that "Keep across songs" was below the fold. A
    // "More ▾" fade sticks to the column's bottom while there is more below; a tap scrolls it. Pointer only (it is
    // out of the tab order: the keyboard scrolls the column by moving the focus).
    const moreBtn = button(d, '.ghost.v6-d-more-b', [icon('down', 14), 'More'], {
      tabindex: '-1', 'aria-hidden': 'true', 'data-testid': 'v6-drone-more', title: 'More drone controls below',
    });
    const more = h('div.v6-d-more', { hidden: true }, moreBtn);
    d.listen(moreBtn, 'click', () => el.scrollBy({ top: Math.max(60, el.clientHeight * 0.7), behavior: 'smooth' }));
    const root = h('div.v6-drone.drone-block', { 'data-testid': 'v6-drone', 'aria-label': 'Drone' },
      h('div.v6-d-sound', {}, h('span.v6-cap', { text: 'Sound' }), soundBtn),
      h('div.v6-d-on', {}, tile.el, quality.el),
      h('div.v6-d-keys', {}, grid.el),
      h('div.v6-d-sl', {}, level.el, bright.el, move.el),
      h('div.v6-d-tg', {}, sustain, keep.el, follow.el),
      lockLine,
      pads,
      more);
    el.append(root);
    /** The More fade: shown while the column (the sidebar body, `el`) has more of the module below its fold. */
    const paintMore = () => {
      const below = el.scrollHeight - el.clientHeight - el.scrollTop > 4;
      if (more.hidden === below) more.hidden = !below;
    };
    d.listen(el, 'scroll', paintMore, { passive: true });
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => paintMore());
      ro.observe(el);
      ro.observe(root);
      d.add(() => ro.disconnect());
    }
    requestAnimationFrame(() => paintMore());

    let hintTimer = 0;
    function hint() {
      lockLine.classList.remove('hint');
      void lockLine.offsetWidth;
      lockLine.classList.add('hint');
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => lockLine.classList.remove('hint'), 1600);
    }
    d.add(() => clearTimeout(hintTimer));

    /** ON tile: off ↔ the last source (this song), else the Revert snapshot's source, else Synth (perform.js). */
    function setOn(on) {
      const s = heard();
      if (!s) return;
      if (!on) {
        if (s.drone.mode !== 'off') Object.assign(last, { id: s.id, source: s.drone.mode });
        setSong('drone.mode', 'off');
      } else if (s.drone.mode === 'off') {
        const snap = m.snap();
        setSong('drone.mode', lastSourceOf(s) || droneOnMode(snap && snap.id === s.id ? snap.song : s));
      }
      render();
    }
    /** Key grid: the key the band hears; the transpose amount stays (Play-In moves with it), as perform.js. */
    function setKey(pc) {
      const s = song();
      if (!s || heard(s).hearIn === mod12(pc)) return;
      if (controller.scenes?.adjust?.('drone.key', { pc: mod12(pc) })) return; // D26.1: the playing snapshot's key
      const semis = transposeSemis(s.playIn, s.hearIn);
      store.set(`songs.${s.id}.hearIn`, mod12(pc));
      store.set(`songs.${s.id}.playIn`, mod12(pc - semis));
    }

    /** A pad instrument's name from the engine's list, else its id. */
    function padName(ref) {
      try {
        const it = (engine?.listInstruments?.() || []).find((x) => x.ref && x.ref.type === ref.type
          && x.ref.id === ref.id);
        if (it) return it.name;
      } catch { /* the list is optional here */ }
      return String(ref.id);
    }
    function padCount() {
      if (padsInfo) return padsInfo;
      try {
        // mounted after the controller's one 'pads' event (the sidebar opens later): the engine's matched files
        const n = engine?.drone?.files?.size;
        return Number.isFinite(n) && n > 0 ? { count: n, total: n } : null;
      } catch {
        return null;
      }
    }
    function renderPads(st, s) {
      const p = padCount();
      const md = s?.drone.mode;
      if (p && p.total > 0) {
        setText(padText, `My Pads: ${p.count} key${p.count === 1 ? '' : 's'}`);
        setText(padBtn, shellPads(m.ctx.rig) && st.settings.padFolder ? 'Rescan' : 'Change…');
      } else if (st.settings.padFolder) {
        setText(padText, md === 'files' ? 'Pad folder not connected: using the synth' : 'Pad folder chosen');
        setText(padBtn, 'Pad folder…');
      } else {
        setText(padText, md === 'files' ? 'No pad folder: using the synth' : say('padsNone'));
        setText(padBtn, 'Choose folder…');
      }
      pads.classList.toggle('attention', md === 'files' && !(p && p.count > 0));
      // the column is short: the pad-folder line shows while My Pads is the sound (where it matters; tap My Pads to
      // reach "Choose folder…"), and always in the wide panel
      pads.hidden = md !== 'files' && m.size !== 'wide';
      padBtn.disabled = !!st.settings.performLock && !(shellPads(m.ctx.rig) && p && p.total > 0);
    }

    /**
     * DRONEPICK: the sound the button names and the menu marks: the drone's as it plays, or (off) the one the ON tile
     * brings back. A pad instrument is the mode synth + song.drone.instrument (DRONEPAD D62).
     */
    function soundOf(s, src) {
      if (src === 'files') return { kind: 'files' };
      return s.drone.instrument ? { kind: 'pad', ref: s.drone.instrument } : { kind: 'synth' };
    }
    /** My Pads in a few words (the folder state Edit › Drone › My Pads shows). */
    function padsShort(st, files) {
      const p = padCount();
      if (p && p.total > 0) return `${p.count} key${p.count === 1 ? '' : 's'}`;
      if (st.settings.padFolder) return files ? 'not connected' : 'folder chosen';
      return 'no folder yet';
    }
    function renderSound(st, cur) {
      const kind = cur.kind === 'pad' ? 'Pad' : cur.kind === 'files' ? 'My Pads' : 'Synth';
      const name = cur.kind === 'pad' ? padName(cur.ref) : cur.kind === 'files' ? padsShort(st, true) : '';
      setText(soundKind, kind);
      setText(soundName, name);
      // the column is narrow: a long pad name ellipsizes, so the whole name is in the title and the accessible name
      const full = name ? `${kind}, ${name}` : kind;
      soundBtn.title = `Drone sound: ${full}. Tap to change it.`;
      soundBtn.setAttribute('aria-label', `Drone sound: ${full}`);
      soundBtn.dataset.sound = cur.kind;
    }
    /** DRONEPICK: a choice from the menu, applied now (as Synth / My Pads always were, and Edit's Use for a pad). */
    function pickSound(val) {
      const s = song();
      if (!s || m.isLocked()) return;
      if (val === 'synth') {
        if (s.drone.instrument) setSong('drone.instrument', null);
        setSong('drone.mode', 'synth');
      } else if (val === 'files') {
        setSong('drone.mode', 'files');
      } else {
        const k = val.indexOf(':');
        setSong('drone.instrument', { type: val.slice(0, k), id: val.slice(k + 1) });
        if (heard(song())?.drone.mode !== 'synth') setSong('drone.mode', 'synth');
      }
    }
    /** The pad Speed, as Edit's (absent = 1×, kept to 1/1000). */
    const writeSpeed = (v) => setSong('drone.padSpeed', Math.abs(v - 1) < 1e-6 ? null : Math.round(v * 1000) / 1000);
    function folderAction(close) {
      const st = store.get().settings;
      if (padsInfo && padsInfo.total > 0 && shellPads(m.ctx.rig) && typeof controller.reloadPads === 'function'
        && st.padFolder) {
        controller.reloadPads().then((r) => {
          if (r && !r.error) m.toast(`Pad folder rescanned: ${r.count} key${r.count === 1 ? '' : 's'} found.`, 'ok');
        });
      } else {
        close?.(); // Settings opens over the view; the menu would sit under it
        m.ctx.openSettings?.({ section: 'pads' });
      }
    }

    /**
     * DRONEPICK: the Drone sound menu. A popover over the view (lib.js popover: Esc / a tap outside close it, Perform
     * stays playable behind it), a menu of menuitemradio rows (↑ / ↓ / Home / End move between them).
     * @param {boolean} kbd  opened from the keyboard: the focus goes to the chosen row, and comes back to the button
     */
    function openMenu(kbd) {
      let keysUsed = kbd;
      let listEl = null;
      menu = popover({
        host: m.host, anchor: soundBtn, label: 'Drone sound', className: 'v6-dmenu', testid: 'v6-drone-menu',
        align: 'end',
        build: (body, pd, close) => {
          const list = h('div.v6-dm-list', { role: 'menu', 'aria-label': 'Drone sound', 'data-testid': 'v6-dm-list' });
          listEl = list;
          const row = (value, title, sub, testid) => {
            const small = h('small', { text: sub || '' });
            const b = button(pd, '.ghost.v6-dm-it', [h('span.v6-dm-dot', { 'aria-hidden': 'true' }),
              h('span.v6-dm-tx', {}, h('b', { text: title }), small)], {
              role: 'menuitemradio', 'aria-checked': 'false', 'data-value': value, 'data-testid': testid, title,
            });
            pd.listen(b, 'click', () => pickSound(value));
            return { b, small };
          };
          const synth = row('synth', 'Synth', 'The built-in synth drone', 'v6-dm-synth');
          const files = row('files', 'My Pads', '', 'v6-dm-files');
          const pads = h('div.v6-dm-pads', { 'data-testid': 'v6-dm-pads' });
          list.append(synth.b, files.b, pads);
          // the pads: Edit's chooser list (isDronePad) in its kinds (chooserKinds), rebuilt when the engine's list
          // changes (the engine starting, a My Samples rescan)
          let sig = null;
          let padRows = [];
          const buildPads = () => {
            let all = [];
            try {
              all = (engine?.listInstruments?.() || []).filter(isDronePad);
            } catch { /* the list is optional here */ }
            const next = all.map((it) => `${it.ref.type}:${it.ref.id}:${it.group}:${it.name}`).join('\u0001');
            if (next === sig) return;
            sig = next;
            padRows = [];
            pads.replaceChildren();
            if (!all.length) {
              pads.append(h('p.v6-dm-empty', { text: 'No pad sounds yet: they show once the sounds have loaded.' }));
              return;
            }
            for (const kind of chooserKinds(all)) {
              const g = h('div.v6-dm-g', { role: 'group', 'aria-label': kind.label },
                h('div.v6-dm-gh', { 'aria-hidden': 'true', text: kind.label }));
              for (const it of kind.items) {
                const r = row(`${it.ref.type}:${it.ref.id}`, it.name, '', 'v6-dm-pad');
                r.small.remove();
                padRows.push(r.b);
                g.append(r.b);
              }
              pads.append(g);
            }
          };
          buildPads();
          for (const [t, ev] of [[engine, 'ready'], [engine, 'instruments'], [controller, 'instruments'],
            [controller, 'user-samples']]) {
            if (t && typeof t.addEventListener === 'function') pd.listen(t, ev, () => menu?.render());
          }

          // the pad's Speed (DRONESPEED D63), only while a pad instrument is the sound (as Edit's row)
          const speed = fader({
            compact: true, color: 'var(--drone)', relative: true, resetOnDoubleClick: false, label: 'Speed',
            min: 0.5, max: 2, curve: 'log', step: 0.05, default: 1,
            format: (v) => `${speedWord(v)} · ${speedText(v)}`, onChange: (v) => writeSpeed(v),
          });
          pd.add(() => speed.destroy());
          speed.el.dataset.testid = 'v6-dm-speed';
          speedKeys(speed, writeSpeed, { capture: true });
          const speedReset = button(pd, '.v6-dm-1x', '1×', { title: 'Back to the recorded speed',
            'data-testid': 'v6-dm-speedreset' });
          pd.listen(speedReset, 'click', () => setSong('drone.padSpeed', null));
          const speedRow = h('div.v6-dm-speed', { 'data-testid': 'v6-dm-speedrow' }, speed.el, speedReset);
          // (Edit's note, shorter: the menu is short of room)
          const webNote = h('p.v6-pop-p.v6-dm-note', { 'data-testid': 'v6-dm-webnote',
            text: 'In this browser the synth drone plays; the pad plays in the Worship Rig app.' });
          // My Pads' folder line (the sidebar's own, and Edit's): Rescan in the Mac app, else Settings › My Pads
          const folderText = h('span.v6-dm-ft');
          const folderBtn = button(pd, '.v6-dm-folder', '', { 'data-testid': 'v6-dm-folder' });
          pd.listen(folderBtn, 'click', () => folderAction(close));
          const folderRow = h('div.v6-dm-fold', { 'data-testid': 'v6-dm-foldrow' }, folderText, folderBtn);
          const more = button(pd, '.ghost.v6-dm-more', 'More drone settings…', { 'data-testid': 'v6-dm-more',
            title: 'Edit › Drone: My Pads, Speed, key fade and the rest' });
          pd.listen(more, 'click', () => {
            close();
            m.ctx.setView?.('edit', { block: 'drone', focus: 'pads' });
          });
          const done = button(pd, '.v6-dm-done', 'Done', { 'data-testid': 'v6-dm-done' });
          pd.listen(done, 'click', () => close());
          body.append(h('div.v6-pop-h', { text: 'Drone sound' }), list, speedRow, webNote, folderRow,
            h('div.v6-dm-foot', {}, more, done));

          // ↑ / ↓ / Home / End between the rows (a menu's keys); they never reach the controller's wheel nudge
          pd.listen(body, 'keydown', (e) => {
            if (e.key !== 'Escape') keysUsed = true;
            const rows = [...list.querySelectorAll('.v6-dm-it')];
            const i = rows.indexOf(document.activeElement);
            if (i < 0) return;
            const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 }[e.key];
            if (to === undefined) return;
            e.preventDefault();
            e.stopPropagation();
            rows[(to + rows.length) % rows.length].focus();
          });

          return () => {
            const st = store.get();
            const s = st.songs[st.settings.currentSongId] || null;
            if (!s) return;
            buildPads();
            const hs = heard(s);
            const on = hs.drone.mode !== 'off';
            const snap = m.snap();
            const cur = soundOf(s, on ? hs.drone.mode : lastSourceOf(s)
              || droneOnMode(snap && snap.id === s.id ? snap.song : s));
            const curVal = cur.kind === 'pad' ? `${cur.ref.type}:${cur.ref.id}` : cur.kind;
            setText(files.small, padsShort(st, cur.kind === 'files'));
            for (const b of list.querySelectorAll('.v6-dm-it')) {
              const yes = b.dataset.value === curVal;
              b.setAttribute('aria-checked', String(yes));
              b.classList.toggle('on', yes);
              b.tabIndex = yes ? 0 : -1;
            }
            // a pad the engine does not list (a My Samples pack that is gone): say so, as Edit's "(not available)"
            if (cur.kind === 'pad' && !padRows.some((b) => b.dataset.value === curVal)) {
              let miss = pads.querySelector('.v6-dm-miss');
              if (miss && miss.dataset.value !== curVal) miss = (miss.remove(), null);
              if (!miss) {
                miss = row(curVal, `${cur.ref.id} (not available)`, '', 'v6-dm-pad').b;
                miss.classList.add('v6-dm-miss');
                pads.prepend(miss);
              }
              miss.setAttribute('aria-checked', 'true');
              miss.classList.add('on');
              miss.tabIndex = 0;
            } else pads.querySelector('.v6-dm-miss')?.remove();
            if (!list.querySelector('.v6-dm-it[tabindex="0"]')) synth.b.tabIndex = 0;
            const pad = cur.kind === 'pad';
            speedRow.hidden = !pad;
            if (pad) speed.set(padSpeedOf(s.drone));
            speedReset.disabled = padSpeedOf(s.drone) === 1;
            webNote.hidden = !(pad && browserEngine(engine));
            folderRow.hidden = cur.kind !== 'files';
            const p = padCount();
            const files0 = cur.kind === 'files';
            let t;
            if (p && p.total > 0) t = `Your pad folder has a pad for ${p.count} key${p.count === 1 ? '' : 's'}.`;
            else if (st.settings.padFolder) {
              t = files0 ? 'The pad folder is not connected: the synth drone plays.' : 'A pad folder is chosen.';
            } else t = 'No pad folder yet: the synth drone plays.';
            setText(folderText, t);
            setText(folderBtn, p && p.total > 0 && shellPads(m.ctx.rig) && st.settings.padFolder ? 'Rescan'
              : st.settings.padFolder ? 'Pad folder…' : 'Choose folder…');
            more.hidden = st.settings.view === 'edit'; // in Edit, Drone's own categories are right there
          };
        },
        onClose: (reason) => {
          menu = null;
          // the focus comes back to the button when the menu was used from the keyboard; after pointer use nothing
          // keeps it (Space stays the sustain pedal, SPEC §10), nor after a tap elsewhere took it
          if (keysUsed && reason !== 'outside' && soundBtn.isConnected && !soundBtn.disabled) {
            soundBtn.focus();
          }
        },
      });
      const paint = menu.render;
      const el = menu.el;
      /**
       * Keep it inside the view: under the button, else above it (the iPad portrait band sits low on the screen),
       * else on the side with more room, its list scrolling.
       */
      const MIN_LIST = 140;
      const fit = () => {
        const hostH = m.host.clientHeight;
        const hr = m.host.getBoundingClientRect();
        const ar = soundBtn.getBoundingClientRect();
        const scroll = listEl.scrollTop;
        listEl.style.maxHeight = '';
        const natural = el.offsetHeight;
        const fixed = natural - listEl.offsetHeight;
        const below = ar.bottom - hr.top + 8;
        const roomBelow = hostH - 8 - below;
        const roomAbove = ar.top - hr.top - 16;
        let top = below;
        let maxList = 0;
        if (natural <= roomBelow) top = below;
        else if (natural <= roomAbove) top = roomAbove + 8 - natural;
        else if (roomBelow >= roomAbove) maxList = Math.max(MIN_LIST, roomBelow - fixed);
        else {
          maxList = Math.max(MIN_LIST, roomAbove - fixed);
          top = Math.max(8, roomAbove + 8 - fixed - maxList);
        }
        // never past the view's bottom (a window too short for even MIN_LIST: the top edge wins)
        if (maxList) top = Math.max(8, Math.min(top, hostH - 8 - fixed - maxList));
        if (maxList) listEl.style.maxHeight = `${Math.floor(maxList)}px`;
        el.style.top = `${Math.round(top)}px`;
        listEl.scrollTop = scroll;
      };
      menu.render = () => {
        paint();
        fit();
      };
      menu.render();
      if (kbd) (el.querySelector('.v6-dm-it[tabindex="0"]') || el.querySelector('.v6-dm-it'))?.focus();
    }

    /**
     * DRONEPICK (UI review item 4): the grid is the song's key (a tap moves it, Play-In with it) unless the playing
     * snapshot holds a key of its own (D26.1a, the Save snapshot dialog's "Its key"). Then the grid shows the
     * snapshot's key and the song's key gets a dashed ring, and the grid's title says which is which.
     */
    function markSongKey(s, hs) {
      const held = hs.hearIn !== s.hearIn || !!hs.minor !== !!s.minor;
      for (const b of grid.el.querySelectorAll('.key-btn')) {
        b.classList.toggle('v6-songkey', held && Number(b.dataset.pc) === mod12(s.hearIn));
      }
      grid.el.title = held
        ? `This snapshot holds the drone in ${droneKeyLabel(hs.hearIn, hs.minor)}; the song is in `
          + `${droneKeyLabel(s.hearIn, s.minor)} (dashed)`
        : `The song’s key, ${droneKeyLabel(s.hearIn, s.minor)}: the drone follows it`;
      grid.el.dataset.held = String(held);
    }

    function render() {
      const st = store.get();
      const s = st.songs[st.settings.currentSongId] || null;
      const locked = !!st.settings.performLock;
      if ((s ? s.id : null) !== shownId) {
        // round2-ui #2: a drag must not carry into the next song
        for (const f of [level, bright, move]) f.cancelDrag?.();
        if (s && last.id !== s.id) Object.assign(last, { id: null, source: null }); // another song: forget it
        shownId = s ? s.id : null;
      }
      if (s) {
        const hs = heard(s); // D26.1: the ON tile, sound and key as they play
        const dr = hs.drone;
        const on = dr.mode !== 'off';
        const snap = m.snap();
        tile.set(on);
        tile.setSub(droneKeyLabel(hs.hearIn, hs.minor));
        const src = on ? dr.mode : lastSourceOf(s) || droneOnMode(snap && snap.id === s.id ? snap.song : s);
        renderSound(st, soundOf(s, src));
        grid.set({ pc: hs.hearIn, minor: hs.minor });
        markSongKey(s, hs);
        quality.set(!!hs.minor);
        level.set(dr.gain);
        bright.set(Number.isFinite(dr.brightness) ? dr.brightness : 0.5);
        move.set(Number.isFinite(dr.movement) ? dr.movement : 0.3);
        follow.set(dr.chordFollow);
        follow.el.hidden = dr.mode !== 'synth' || !!s.drone.instrument;
        keep.set(dr.continueAcrossSongs);
        root.classList.toggle('off', !on);
      }
      tile.setDisabled(!s);
      soundBtn.disabled = locked || !s;
      if (menu && (locked || !s)) menu.close(); // Perform lock freezes the sound: an open menu goes with it
      else menu?.render();
      grid.setDisabled(!s);
      quality.setDisabled(!s);
      level.setDisabled(!s);
      bright.setDisabled(locked || !s);
      move.setDisabled(locked || !s);
      follow.setDisabled(locked || !s);
      keep.setDisabled(locked || !s);
      root.classList.toggle('locked', locked);
      renderPads(st, s && heard(s));
    }

    d.add(store.subscribe(() => render()));
    d.listen(controller, 'scene', () => render());
    // PANIC2 N5: a double PANIC stopped the drone: the ON tile brings back that sound (as when the tile turned it off)
    d.listen(controller, 'action', (e) => {
      const det = (e && e.detail) || {};
      if (det.type === 'panic' && det.drone === 'stopped' && typeof det.id === 'string' && det.mode) {
        Object.assign(last, { id: det.id, source: det.mode });
      }
    });
    d.listen(controller, 'pads', (e) => {
      padsInfo = e.detail || null;
      render();
    });
    render();

    return {
      destroy() {
        d.dispose();
        for (const c of comps.splice(0)) c.destroy();
        root.remove();
      },
    };
  },
};
