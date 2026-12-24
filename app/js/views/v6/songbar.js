// UI v6 song bar (D16; UI6-build-plan U1): song name, the song menu, ONE Key button, the Room picker, the folded
// snapshots chip, the chord readout (only while notes are held) and the song's tempo with Tap.
// 2.1.x UI review (DESIGN-P):
//   UI-5   one Key button: its popover holds the 12 keys (the key the band hears), − / + a semitone, Octave and Back to
//          the original key. The separate TRANSPOSE stepper is gone. One set of words everywhere: "Band hears / you
//          play" (Edit's header and Edit › Song say the same). Same store paths as before: controller.transposeBy /
//          transposeUp / transposeDown (hearIn + transposeOctave) and songs.<id>.transposeOctave.
//   UI-4   the reverb is "Room" (was "Space", which read as the spacebar's sustain).
//   UI-11  the Notes and Setlist buttons are gone: both only switched the sidebar to its Notes / Setlist tab, which sit
//          right beside them (the rail when it is folded). Notes are edited in the Notes module now.
//   UI-27  BPM + Tap here (Tap as the Click module's: songs.<id>.tempo, live under Lock as Quick › This song is); the
//          number opens the Click module (− / +, count-in). The chord shows only while notes are held: no lone "—".
// SETS (D102): what comes next and after that, with keys, whatever the sidebar shows; a tap opens the Setlist module.
// Under Perform lock the Key button needs a hold, as the key and transpose did (perform.js LOCK); in its popover the
// − / + need a hold too.
import { h, setText, disposer } from '../components/util.js';
import { holdButton } from '../components/holdButton.js';
import { keyGrid } from '../components/keys.js';
import { chordReadout } from '../components/readouts.js';
import { keyName } from '../../shared/music.js';
import { transposeSemisOf } from '../../store.js';
import { SPACE_PRESETS, matchPreset } from '../../shared/fx-presets.js';
import { singItInShift, songFxValue, SPACE_PATHS, roomSizeWord } from './perform-lib.js';
import { button, popover, icon, signed, HOLD_MS, MINUS } from './lib.js';
import { songMenu } from './song-menu.js';
import { songOn } from './sidebar/set-edits.js';
import { tapper } from './sidebar/metronome.js';

/** UI-5: the words for the two keys, the same in the song bar, Edit's header and Edit › Song. */
export const BAND_HEARS = 'Band hears';
export const YOU_PLAY = 'you play';
/** UI-4: the reverb's name on screen (the store keeps fx.reverb; testids keep "space"). */
export const ROOM = 'Room';

/**
 * @param {object} v  the v6 shell's view context
 * @param {HTMLElement} host  positioned ancestor for the popovers (the v6 root)
 * @param {HTMLElement} snapChip  the snapshots row's folded chip (snapshots.js), placed after Room
 * @returns {{el:HTMLElement, render(state:object):void, setChord(chord:object|null):void, closePops():void,
 *            destroy():void}}
 */
export function songBar(v, host, snapChip) {
  const { store, controller } = v;
  const d = disposer();
  const comps = [];
  const use = (c) => (comps.push(c), c);
  const lockedHold = () => v.isLocked();

  const songName = h('b.v6-song', { 'data-testid': 'v6-song-name', text: '—', 'aria-live': 'polite' });
  // U7c: the song menu (song-menu.js: Rename…, Duplicate, Add to setlist, Export, Reset to as saved, Delete)
  const menu = songMenu(v);
  const menuBtn = button(d, '.v6-songmenu-btn', '⋯', { 'aria-haspopup': 'true', 'aria-expanded': 'false',
    'aria-label': 'Song menu', title: 'Song: Rename, Duplicate, Add to setlist, Export, Reset, Delete',
    'data-testid': 'v6-songmenu-btn' });
  d.listen(menuBtn, 'click', () => menu.open(menuBtn));
  const keyText = h('b.v6-key-t', { text: '' });
  const keyBtn = use(holdButton({
    content: [keyText, icon('down', 16)], ms: HOLD_MS, requireHold: lockedHold, className: 'v6-keybtn',
    title: 'Key: the band hears one key, your hands play another. Tap for the keys, a semitone up or down, the octave',
    ariaLabel: 'Key', testid: 'v6-key', onActivate: () => toggleKeyPop(),
  }));
  keyBtn.el.setAttribute('aria-haspopup', 'true');
  keyBtn.el.setAttribute('aria-expanded', 'false');
  const playIn = h('span.v6-playin', { hidden: true, 'data-testid': 'v6-playin' });
  const spaceText = h('b.v6-space-t', { text: '' });
  const spaceBtn = button(d, '.v6-spc', [h('span.v6-cap', { text: ROOM }), spaceText, icon('down', 14)], {
    'aria-haspopup': 'true', 'aria-expanded': 'false', 'data-testid': 'v6-space',
    title: 'The room (reverb) every sound plays in',
  });
  const chord = use(chordReadout({ label: 'Chord' }));
  chord.el.classList.add('v6-chord');
  chord.el.hidden = true; // UI-27: only while notes are held
  // UI-27: the tempo (the number opens the Click module: − / +, count-in) and Tap
  const bpmVal = h('b.v6-bpm-v', { text: '—' });
  const bpmBtn = button(d, '.v6-bpm', [bpmVal, h('span.v6-cap', { text: 'BPM' })], {
    'data-testid': 'v6-bpm', title: 'The song’s tempo: open Click for − / + and the count-in',
  });
  d.listen(bpmBtn, 'click', () => v.openSidebar?.('metronome'));
  const tapBtn = button(d, '.v6-bpm-tap', 'Tap', { 'data-testid': 'v6-bpm-tap', title: 'Tap along 4 times' });
  const taps = tapper((bpm) => {
    const s = store.currentSong();
    if (s) store.set(`songs.${s.id}.tempo`, bpm);
  });
  d.listen(tapBtn, 'click', () => {
    taps.tap();
    tapBtn.classList.remove('flash');
    void tapBtn.offsetWidth; // restart the flash
    tapBtn.classList.add('flash');
  });
  const tempo = h('div.v6-tempo', { role: 'group', 'aria-label': 'Tempo', 'data-testid': 'v6-tempo' }, bpmBtn, tapBtn);
  // SETS (D102): Next and the one after it
  const upCap = h('span.v6-cap', { text: 'Next' });
  const upName = h('b', { text: '' });
  const upKey = h('span.k', { text: '' }); // never cut
  const upThen = h('small', { text: '' });
  const upNext = button(d, '.v6-upnext', [upCap, upName, upKey, upThen], { 'data-testid': 'v6-upnext' });
  d.listen(upNext, 'click', () => v.openSidebar?.('setlist'));
  let upSig = '';
  function renderNext() {
    const t = store.currentSong() ? controller.goTarget?.() : null;
    const s = t ? songOn(store, t.id, t.index) : null;
    const n = s && t.index >= 0 ? store.step?.(t.index, 1) : null;
    const s2 = n ? songOn(store, n.id, n.index) : null;
    const next = [s ? s.name : '', s ? keyName(s.hearIn, s.minor) : '',
      s2 ? `then ${s2.name} · ${keyName(s2.hearIn, s2.minor)}` : ''];
    const sig = JSON.stringify([next, !!t?.cued]);
    if (sig === upSig) return;
    upSig = sig;
    upNext.hidden = !s;
    setText(upCap, t?.cued ? 'Cued' : 'Next');
    setText(upName, next[0]);
    setText(upKey, next[1]);
    setText(upThen, next[2]);
    if (s) {
      upNext.setAttribute('aria-label', `${t.cued ? 'Cued' : 'Next'}: ${next.filter(Boolean).join(', ')}. Open the setlist`);
    }
  }
  if (typeof controller.onStatus === 'function') d.add(controller.onStatus(renderNext));
  const el = h('section.v6-songbar', { 'data-testid': 'v6-songbar', 'aria-label': 'Current song' },
    songName, menuBtn,
    h('span.v6-cap', { text: 'Key' }), keyBtn.el, playIn,
    spaceBtn, snapChip, upNext, h('span.v6-gap'), chord.el, tempo);

  // ---- UI-5: the Key popover. Two key rows, as Edit › Song's two selects: "Band hears" (hearIn; a tap keeps the
  // hands and the octave) and "You play" (playIn; Ryan: Perform sets it too). Under Lock a key needs a hold, as − / +.
  let keyPop = null;
  let keyPopLocked = false; // the lock as the popover opened (a hold opened it): Lock coming on closes it
  /** The song as it was selected (the Revert snapshot), if it is this song. */
  const savedOf = (s) => {
    const snap = v.snap();
    return snap && s && snap.id === s.id ? snap.song : null;
  };
  function bandHears(pc) {
    const s = store.currentSong();
    if (!s) return;
    // the tapped key at the octave the popover shows (a tap never jumps an octave)
    const delta = singItInShift(s.playIn, pc) + 12 * (Number(s.transposeOctave) || 0) - transposeSemisOf(s);
    if (delta) controller.transposeBy(delta);
  }
  /** You play: the key the hands play in (songs.<id>.playIn, the path Edit › Song's "You play" writes). */
  function youPlay(pc) {
    const s = store.currentSong();
    if (s && s.playIn !== pc) store.set(`songs.${s.id}.playIn`, pc);
  }
  /**
   * A key grid for the popover: a tap picks a key; under Perform lock a tap does nothing and a hold (HOLD_MS) picks
   * it, as the − / + holdButtons beside it (keyGrid has no hold of its own).
   * @param {object} pd  the popover's disposer
   * @param {string} label
   * @param {string} testid
   * @param {(pc:number) => void} pick
   */
  function lockedKeyGrid(pd, label, testid, pick) {
    const grid = keyGrid({ label, onSelect: (pc) => !lockedHold() && pick(pc) });
    grid.el.dataset.testid = testid;
    pd.add(() => grid.destroy());
    let held = null; // {btn, timer} while a key is pressed under Lock
    const letGo = () => {
      if (!held) return;
      clearTimeout(held.timer);
      held.btn.classList.remove('v6-holding');
      held = null;
    };
    pd.listen(grid.el, 'pointerdown', (e) => {
      const btn = e.target.closest?.('.key-btn');
      if (!btn || !lockedHold() || e.button > 0) return;
      letGo();
      btn.classList.add('v6-holding');
      held = { btn, timer: setTimeout(() => {
        letGo();
        pick(Number(btn.dataset.pc));
      }, HOLD_MS) };
    });
    for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) pd.listen(grid.el, ev, letGo);
    pd.add(letGo);
    return grid;
  }
  function setOctave(o) {
    const s = store.currentSong();
    if (s && (Number(s.transposeOctave) || 0) !== o) store.set(`songs.${s.id}.transposeOctave`, o);
  }
  /** The key fields as the song was selected (both keys and the octave), or null without a Revert snapshot. */
  const originalKeys = (s) => {
    const b = savedOf(s);
    return b ? { hearIn: b.hearIn, playIn: b.playIn, transposeOctave: Number(b.transposeOctave) || 0 } : null;
  };
  const atOriginal = (s) => {
    const o = originalKeys(s);
    if (!o) return transposeSemisOf(s) === 0;
    return s.hearIn === o.hearIn && s.playIn === o.playIn && (Number(s.transposeOctave) || 0) === o.transposeOctave;
  };
  function backToOriginal() {
    const s = store.currentSong();
    if (!s) return;
    const o = originalKeys(s);
    if (!o) {
      const delta = -transposeSemisOf(s);
      if (delta) controller.transposeBy(delta);
      return;
    }
    // both keys and the octave as selected (You play may have moved too)
    for (const k of ['playIn', 'hearIn', 'transposeOctave']) {
      if ((Number(s[k]) || 0) !== o[k]) store.set(`songs.${s.id}.${k}`, o[k]);
    }
  }
  function toggleKeyPop() {
    if (keyPop) return keyPop.close();
    if (!store.currentSong()) return;
    keyBtn.el.setAttribute('aria-expanded', 'true');
    keyPopLocked = v.isLocked();
    keyPop = popover({
      host, anchor: keyBtn.el, label: 'Key', className: 'v6-keypop', testid: 'v6-sing',
      build: (body, pd) => {
        const grid = lockedKeyGrid(pd, 'The key the band hears', 'v6-key-hears-grid', (pc) => bandHears(pc));
        const playGrid = lockedKeyGrid(pd, 'The key you play', 'v6-key-plays-grid', (pc) => youPlay(pc));
        const hint = h('p.v6-pop-p');
        // − / + a semitone (as the stepper they replace: a hold under Lock)
        const tDown = holdButton({
          label: MINUS, ms: HOLD_MS, requireHold: lockedHold, className: 'v6-sq', ariaLabel: 'Down a semitone',
          testid: 'v6-transpose-down', onActivate: () => controller.transposeDown(),
        });
        const tUp = holdButton({
          label: '+', ms: HOLD_MS, requireHold: lockedHold, className: 'v6-sq', ariaLabel: 'Up a semitone',
          testid: 'v6-transpose-up', onActivate: () => controller.transposeUp(),
        });
        pd.add(() => tDown.destroy());
        pd.add(() => tUp.destroy());
        const tVal = h('b.v6-tval', { 'data-testid': 'v6-transpose-val', text: '0' });
        const octs = [-1, 0, 1].map((o) => {
          const b = button(pd, '.v6-oct', o === 0 ? '0' : signed(o), {
            'data-testid': `v6-oct-${o < 0 ? 'down' : o > 0 ? 'up' : '0'}`, 'aria-pressed': 'false',
            'aria-label': o === 0 ? 'Octave: as written' : `Octave ${o > 0 ? 'up' : 'down'}`,
          });
          pd.listen(b, 'click', () => setOctave(o));
          return b;
        });
        const hears = h('b', { 'data-testid': 'v6-key-hears' });
        const plays = h('b', { 'data-testid': 'v6-key-plays' });
        const back = button(pd, '.v6-sing-back', '', { 'data-testid': 'v6-sing-back' });
        pd.listen(back, 'click', () => backToOriginal());
        const keyRow = (cap, g) => h('div.v6-key-row', { role: 'group', 'aria-label': cap },
          h('span.v6-cap', { text: cap }), g.el);
        body.append(h('div.v6-pop-h', { text: 'Key' }), hint,
          keyRow('Band hears', grid), keyRow('You play', playGrid),
          h('div.v6-key-steps', {},
            h('div.v6-key-step', { role: 'group', 'aria-label': 'Semitone' },
              h('span.v6-cap', { text: 'Semitone' }), tDown.el, tVal, tUp.el),
            h('div.v6-key-step', { role: 'group', 'aria-label': 'Octave' },
              h('span.v6-cap', { text: 'Octave' }), h('span.v6-octs', {}, ...octs))),
          h('div.v6-pop-foot', {}, h('span.v6-key-words', {}, `${BAND_HEARS} `, hears, ` · ${YOU_PLAY} `, plays),
            back));
        return () => {
          const s = store.currentSong();
          if (!s) return;
          const semis = transposeSemisOf(s);
          grid.set({ pc: s.hearIn, minor: s.minor });
          playGrid.set({ pc: s.playIn, minor: s.minor });
          const here = store.get().settings.libraryKey?.id === s.id; // SETS (D102)
          setText(hint, lockedHold() ? 'Perform lock is on: hold a key (or − / +) to change it.'
            : here ? 'This key is only for this place in the set. The song keeps its own.'
            : 'Band hears: the key the band plays in. You play: the key under your hands.');
          setText(hears, keyName(s.hearIn, s.minor));
          setText(plays, keyName(s.playIn, s.minor));
          setText(tVal, signed(semis));
          tVal.classList.toggle('shift', semis !== 0);
          for (const b of [tDown, tUp]) b.refresh();
          const oct = Number(s.transposeOctave) || 0;
          octs.forEach((b, k) => {
            const on = k - 1 === oct;
            b.classList.toggle('on', on);
            b.setAttribute('aria-pressed', String(on));
          });
          const base = savedOf(s);
          setText(back, `Back to the original key (${keyName(base ? base.hearIn : s.playIn, s.minor)})`);
          back.disabled = atOriginal(s);
        };
      },
      onClose: () => {
        keyPop = null;
        keyBtn.el.setAttribute('aria-expanded', 'false');
      },
    });
    keyPop.render();
  }

  // ---- Room picker: a tap applies an fx-presets.js room to this song (as perform.js pickFx)
  let spacePop = null;
  d.listen(spaceBtn, 'click', () => {
    if (spacePop) return spacePop.close();
    if (!store.currentSong()) return;
    spacePop = popover({
      host, anchor: spaceBtn, label: ROOM, className: 'v6-spacepop', testid: 'v6-space-pop',
      build: (body, pd, close) => {
        // UI-6: first, the room as the song was saved, so a tap on Hall can be undone without Revert
        const ownSub = h('small');
        const own = button(pd, '.v6-room.v6-room-own', [h('b', { text: 'Song’s own' }), ownSub], {
          'data-testid': 'v6-room-own', 'aria-pressed': 'false',
        });
        pd.listen(own, 'click', () => {
          if (v.restoreSpace?.()) close();
        });
        const rows = SPACE_PRESETS.map((p) => {
          const b = button(pd, '.v6-room', [h('b', { text: p.name }), h('small', { text: p.blurb })], {
            'data-id': p.id, 'data-testid': `v6-room-${p.id}`, 'aria-pressed': 'false',
          });
          pd.listen(b, 'click', () => {
            v.applySpace(p.id);
            close();
          });
          return b;
        });
        body.append(h('div.v6-pop-h', { text: ROOM }), h('div.v6-rooms', {}, own, ...rows));
        return () => {
          const cur = currentRoom(store.currentSong());
          const o = ownRoom(store.currentSong());
          setText(ownSub, o.saved ? `as saved (${o.word})` : 'as saved');
          own.disabled = !o.saved;
          own.classList.toggle('on', o.on);
          own.setAttribute('aria-pressed', String(o.on));
          for (const b of rows) {
            b.classList.toggle('on', b.dataset.id === cur?.id);
            b.setAttribute('aria-pressed', String(b.dataset.id === cur?.id));
          }
        };
      },
      onClose: () => {
        spacePop = null;
      },
    });
    spacePop.render();
  });
  /**
   * UI-6: the song's own room, as saved (the Revert snapshot): {saved, word: its preset name or size word, on: the
   * room playing now is that one}.
   */
  const ownRoom = (song) => {
    const base = savedOf(song);
    if (!base) return { saved: false, word: '', on: false };
    const heard = v.liveOf ? v.liveOf(song) : song;
    const near = (a, b) => (typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) < 1e-6 : a === b);
    const on = SPACE_PATHS.every((p) => near(songFxValue(heard, p), songFxValue(base, p)));
    const preset = matchPreset(SPACE_PRESETS, (p) => songFxValue(base, p));
    return { saved: true, on, word: preset ? preset.name : roomSizeWord(songFxValue(base, 'fx.reverb.size')) };
  };
  // D26.1: the room as it plays (a snapshot may hold it; v.liveOf = controller.scenes.view)
  const currentRoom = (song) => {
    const heard = song && v.liveOf ? v.liveOf(song) : song;
    return heard ? matchPreset(SPACE_PRESETS, (p) => songFxValue(heard, p)) : null;
  };

  let tapSong = null;
  function render(state) {
    const song = state.songs[state.settings.currentSongId] || null;
    const nameText = song ? song.name : 'No song';
    if (songName.textContent !== nameText) setText(songName, nameText);
    songName.title = nameText;
    if ((song?.id || null) !== tapSong) {
      tapSong = song?.id || null;
      taps.reset(); // a tap run never carries into the next song
    }
    if (song) {
      setText(keyText, keyName(song.hearIn, song.minor));
      const semis = transposeSemisOf(song);
      playIn.hidden = semis === 0;
      const oct = song.transposeOctave ? ` · oct ${signed(song.transposeOctave)}` : '';
      setText(playIn, `${YOU_PLAY} ${keyName(song.playIn, song.minor)}${oct}`);
      keyBtn.el.setAttribute('aria-label', `Key: ${BAND_HEARS.toLowerCase()} ${keyName(song.hearIn, song.minor)}, `
        + `${YOU_PLAY} ${keyName(song.playIn, song.minor)}${oct}`);
      const room = currentRoom(song);
      setText(spaceText, room ? room.name : 'Song’s own'); // a room that is no preset (perform.js SPACE_OWN)
      const t = Number(song.tempo) || 0;
      setText(bpmVal, t ? String(Math.round(t)) : '—');
      bpmBtn.setAttribute('aria-label', t ? `Tempo ${Math.round(t)} BPM. Open Click` : 'No tempo yet. Open Click');
    } else {
      setText(keyText, '');
      playIn.hidden = true;
      setText(spaceText, '—');
      setText(bpmVal, '—');
    }
    menuBtn.disabled = !song;
    keyBtn.setDisabled(!song);
    keyBtn.refresh();
    spaceBtn.disabled = !song;
    bpmBtn.disabled = !song;
    tapBtn.disabled = !song;
    renderNext();
    if (keyPop && v.isLocked() && !keyPopLocked) keyPop.close();
    keyPop?.render();
    spacePop?.render();
  }

  return {
    el,
    render,
    /** UI-27: the chord shows only while notes are held (perform.js passes null otherwise). */
    setChord(c) {
      const live = !!(c && c.name);
      if (live) chord.set(c);
      if (chord.el.hidden === live) chord.el.hidden = !live;
    },
    chordEl: chord.el,
    closePops() {
      for (const p of [keyPop, spacePop]) p?.close();
      menu.close();
    },
    /** U7c: the song menu (tests). */
    menu,
    destroy() {
      for (const p of [keyPop, spacePop]) p?.close();
      menu.destroy();
      d.dispose();
      for (const c of comps.splice(0)) c.destroy();
      el.remove();
    },
  };
}
