// OWNER: song agent (views/edit/CONTRACT.md §6). The song header (region 'head'; H-v2 concept §3,
// edit.html .shead):
// ☰ Songs (≤ 1250 px) · LIVE · inline song name · KEY chip · BPM chip + Tap · Notes chip · Loading… · live hint ·
// "⋯ Song" menu. UI-22: the same list, words and hold confirms as Perform's ⋯ (views/song-menu-items.js SONG_MENU):
// Rename…, Duplicate, Add to setlist ▸, Export this song…, Undo changes since it loaded (hold), Reset to factory
// (hold; factory songs), Delete (hold). They were Duplicate, Rename, Export song, Reset to factory…, Delete song…
// behind a confirm dialog.
//
// The menu (and its Add to setlist list) is a fixed-position popover inside this region: `.ev2-head` clips its
// overflow (shell CSS), and a fixed box escapes that without touching the shell. It follows CONTRACT §5 (role=menu,
// ctx.onEscape, ctx.markDialog, outside click, focus return).
import { keyName } from '../../../shared/music.js';
import { h, setText, icon, createBinder, changedDot, download, safeName, TRIAL_EXPORT_MESSAGE } from '../lib.js';
import { isTrialId } from '../../../store.js';
import { scenesOf } from '../../../shared/scenes.js';
import { say } from '../../components/voice.js';
import { KEY_RELS, octaveWord, createTapper, flashTap } from './song.js';
import { songMenuItems, madeByLine, revertToBase, SAVED_FIELDS, deleteSongBackedUp, hasBackups, deleteSmall }
  from '../../song-menu-items.js';
import { holdButton } from '../../components/holdButton.js';

const LIVE_HINT = 'The song that’s playing. Changes are heard now and saved with it.';
/** UI-22: the hold time of the menu's hold items (Perform's, views/v6/lib.js HOLD_MS) */
const HOLD_MS = 600;

/** First line of the notes for the Notes chip tooltip. */
const firstLine = (t) => {
  const l = String(t || '').trim().split('\n')[0] || '';
  return l.length > 60 ? `${l.slice(0, 58)}…` : l;
};

export default {
  id: 'song-header',
  region: 'head',
  /**
   * @param {HTMLElement} el
   * @param {object} ctx  the panel ctx
   * @param {{v6?:boolean}} [opts]  v6: mounted by the v6 Edit (views/v6/edit/edit.js): its words ("snapshot", names)
   */
  mount(el, ctx, opts = {}) {
    const { store, editState, controller } = ctx;
    const binder = createBinder(ctx);
    const song = () => ctx.song();

    // ---- ☰ Songs (the setlist drawer at ≤ 1250 px; the shell ignores pointerdowns on [data-drawer-toggle])
    const songsBtn = h('button.ev2-btn.sm.ev2-song-songsbtn', {
      type: 'button', 'aria-label': 'Songs and setlists', 'aria-expanded': String(!!editState.drawer),
      dataset: { drawerToggle: '1' },
    }, h('span', { 'aria-hidden': 'true', text: '☰' }), 'Songs');
    songsBtn.addEventListener('click', () => editState.setDrawer(!editState.drawer));
    ctx.listen(editState, 'drawer', (e) => songsBtn.setAttribute('aria-expanded', String(!!e.detail.open)));

    const live = h('span.ev2-song-live', { title: LIVE_HINT }, // the hint text itself hides < 1341 px (polish-2B)
      h('i', { 'aria-hidden': 'true' }), 'LIVE');

    // ---- song name: inline input, song-bound (round2-ui #3); Enter blurs (commits), empty reverts, Esc cancels
    const nameInput = h('input.ev2-song-name', {
      type: 'text', maxlength: 120, 'aria-label': 'Song name', spellcheck: 'false', autocomplete: 'off',
      dataset: { ownEscape: '1' },
    });
    // field-sizing:content sizes the box to the text but Chromium counts the caret too, so a name that fits
    // overflowed by 1 px and lost its last letters to the ellipsis ("Sunday Pad + Pi…" at 1440; integrator). The
    // ellipsis is on only when the name is really wider than its max-width.
    const fitName = () => nameInput.classList.toggle('long', nameInput.scrollWidth > nameInput.clientWidth + 2);
    binder.ctl('song.name', () => ({
      el: nameInput,
      set: (v) => {
        nameInput.value = v ?? '';
        requestAnimationFrame(fitName);
      },
    }), { text: 'dirty' }); // polish-1: follows a rename from elsewhere until the user types here
    nameInput.addEventListener('input', fitName);
    // onboarding O12: the name is an input with no visible affordance; a pencil after it (and the tooltip) says
    // "click to rename"
    nameInput.title = 'Song name: click to rename';
    const pencil = h('button.ev2-song-pencil', { type: 'button', 'aria-label': 'Rename song', title: 'Rename song',
      tabindex: -1 }, icon('edit', 16));
    pencil.addEventListener('click', () => {
      nameInput.focus();
      nameInput.select();
    });
    ctx.listen(window, 'resize', fitName);
    const commitName = ctx.songField(nameInput, 'name');
    const fieldName = () => store.getSong?.(ctx.fieldSongId(nameInput))?.name ?? song()?.name ?? '';
    nameInput.addEventListener('change', () => {
      const v = nameInput.value.trim();
      if (v) commitName(v);
      else if (ctx.fieldSongId(nameInput) === ctx.songId()) nameInput.value = song()?.name ?? '';
    });
    nameInput.addEventListener('keydown', (e) => {
      // round4-edit-lib m2: Enter / Esc inside an IME composition confirm / cancel the candidate (macOS Chrome sends
      // keydown isComposing, keyCode 229); acting on them committed half-converted text and blurred mid-edit
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        nameInput.blur();
      } else if (e.key === 'Escape') {
        // data-own-escape: the shell leaves this Esc to us; restoring the value first means blur commits nothing
        e.preventDefault();
        e.stopPropagation();
        nameInput.value = fieldName();
        nameInput.blur();
      }
    });

    // ---- KEY chip → the Song panel's Easy Transpose
    const keyDot = changedDot('The key changed since the song was loaded');
    const keyVal = h('b.ev2-song-keyval');
    const keyPlay = h('span.ev2-song-muted');
    const keyChip = h('button.ev2-song-chip.ev2-song-keychip', {
      type: 'button', dataset: { chip: 'key' }, title: 'Key: the band hears one key, your hands play another',
    }, h('span.ev2-song-chipcap', { text: 'Key' }), keyDot, keyVal, keyPlay, icon('down', 14));
    keyChip.addEventListener('click', () => ctx.select('song', { focus: 'key' }));
    binder.fn(KEY_RELS, (s) => {
      const hear = keyName(s.hearIn, s.minor);
      const play = keyName(s.playIn, s.minor);
      const oct = octaveWord(s);
      setText(keyVal, hear);
      // Skeptic FU2 F1: in the v6 Edit the words and the key are spans of their own, so where the header is tight
      // (≤ 1100 px, styles-v6-edit.css) the words give way before the key (today's Edit: one text, as before)
      if (opts.v6) {
        keyPlay.replaceChildren(h('span.ev2-song-playw', { text: '· you play ' }),
          h('span.ev2-song-playk', { text: `${play}${oct}` }));
      } else setText(keyPlay, `· you play ${play}${oct}`);
      // UI-5: Perform's Key button's words ("Band hears / you play")
      keyChip.setAttribute('aria-label', `Key: band hears ${hear}, you play ${play}${oct}. Open the key settings`);
    });

    // ---- BPM chip: the number opens the tempo field; Tap sets it
    const bpmDot = changedDot('The tempo changed since the song was loaded');
    const bpmVal = h('b.ev2-song-bpmval');
    const bpmNum = h('button.ev2-song-bpmnum', { type: 'button', title: 'Tempo' },
      icon('tempo', 16), bpmDot, bpmVal, h('span.ev2-song-muted', { text: 'BPM' }));
    bpmNum.addEventListener('click', () => ctx.select('song', { focus: 'tempo' }));
    const tapBtn = h('button.ev2-song-tap', {
      type: 'button', title: 'Tap 2–4 times in time', dataset: { tap: 'head' }, text: 'Tap',
    });
    const tapper = createTapper((bpm) => ctx.set('song.tempo', bpm));
    tapBtn.addEventListener('click', () => {
      tapper.tap();
      flashTap(tapBtn);
    });
    ctx.onLeaveSong(() => tapper.reset());
    const bpmChip = h('span.ev2-song-chip.ev2-song-bpmchip', {
      role: 'group', 'aria-label': 'Tempo', dataset: { chip: 'bpm' },
    }, bpmNum, tapBtn);
    binder.fn(['tempo'], (s) => {
      const t = s.tempo === null || s.tempo === undefined ? null : Math.round(s.tempo);
      setText(bpmVal, t === null ? '—' : String(t));
      bpmNum.setAttribute('aria-label',
        t === null ? 'No tempo set. Open the tempo field' : `Tempo ${t} BPM. Open the tempo field`);
    });

    // ---- Notes chip
    const notesChip = h('button.ev2-song-chip.ev2-song-noteschip', { type: 'button', dataset: { chip: 'notes' } },
      icon('notes', 16), 'Notes');
    notesChip.addEventListener('click', () => ctx.select('song', { focus: 'notes' }));
    binder.fn(['notes'], (s) => {
      const l = firstLine(s.notes);
      notesChip.classList.toggle('has', !!l);
      notesChip.title = l ? `Notes: ${l}` : 'No notes yet: add some';
    });

    // ---- changed dots (song-diff; name and notes are never watched)
    const renderDots = () => {
      const k = editState.isChanged(KEY_RELS);
      const t = editState.isChanged('tempo');
      keyDot.hidden = !k;
      bpmDot.hidden = !t;
      keyChip.dataset.changed = String(k);
      bpmChip.dataset.changed = String(t);
    };
    ctx.listen(editState, 'changes', renderDots);
    renderDots();

    // ---- Loading… (controller status)
    const loading = h('span.ev2-song-loading', { hidden: true, role: 'status', text: 'Loading…' });
    if (typeof ctx.controller?.onStatus === 'function') {
      ctx.cleanup(ctx.controller.onStatus((st) => {
        loading.hidden = !(st && st.loading);
      }));
    }

    // ---- ⋯ Song menu (UI-22: views/song-menu-items.js, as Perform's)
    const menuBtn = h('button.ev2-btn.sm.ghost.ev2-song-menubtn', {
      type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Song menu',
      title: 'Song menu: Rename, Duplicate, Add to setlist, Export, Undo changes, Reset to factory, Delete (hold)',
    }, icon('dots', 18), h('span.ev2-song-menutext', { text: 'Song' }));
    const pop = h('div.ev2-song-pop', { hidden: true });
    let mode = null; // null | 'menu' | 'sets'
    let viaKeys = false; // return focus to the ⋯ button only for keyboard use (pointer clicks blur, CONTRACT §5)
    let holds = []; // the open menu's hold buttons (destroyed with it)
    const notDeleted = new Map(); // song-menu-items.js deleteSongBackedUp: id → its "was not deleted" toast
    const isLocked = () => !!store.get().settings.performLock;

    const place = () => {
      const r = menuBtn.getBoundingClientRect();
      pop.style.top = `${Math.round(r.bottom + 6)}px`;
      pop.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
    };
    const clearPop = () => {
      for (const hb of holds) hb.destroy();
      holds = [];
      pop.replaceChildren();
    };
    const close = (focusBack) => {
      if (!mode) return false;
      const was = mode;
      mode = null;
      pop.hidden = true;
      clearPop();
      pop.removeAttribute('role');
      pop.removeAttribute('aria-label');
      delete pop.dataset.kind;
      menuBtn.setAttribute('aria-expanded', 'false');
      ctx.markDialog(false, `song-${was}`);
      if (focusBack) menuBtn.focus();
      return true;
    };

    const items = () => [...pop.querySelectorAll('[role="menuitem"]')];
    const menuItem = (act, text, fn, cls = '', small = '') => {
      const b = h('button.ev2-song-mi', {
        type: 'button', role: 'menuitem', tabindex: '-1', dataset: { act }, class: `${cls}${small ? ' two' : ''}`,
      }, ...(small ? [h('b', { text }), h('small', { text: small })] : [text]));
      b.addEventListener('click', (e) => {
        viaKeys = e.detail === 0;
        fn();
      });
      return b;
    };
    /** A hold item (Perform's song menu: a 0.6 s press; Enter / Space held too). */
    const holdItem = (act, text, small, fn, cls = '') => {
      const hb = holdButton({
        content: [h('b', { text }), h('small', { text: small || '' })], ms: HOLD_MS, requireHold: true,
        className: `ev2-song-mi ev2-song-hold ${cls}`.trim(), onActivate: fn,
      });
      hb.el.setAttribute('role', 'menuitem');
      hb.el.tabIndex = -1;
      hb.el.dataset.act = act;
      holds.push(hb);
      return hb;
    };
    /** Nothing differs from the Revert snapshot (Perform's isSaved), so Undo changes has nothing to do. */
    const unchanged = (s) => {
      const base = editState.baseline;
      return !base || base.id !== s.id || SAVED_FIELDS.every((k) => JSON.stringify(s[k]) === JSON.stringify(base[k]));
    };
    const showPop = (kind, label) => {
      mode = kind;
      pop.setAttribute('role', 'menu');
      pop.setAttribute('aria-label', label);
      pop.dataset.kind = kind;
      pop.hidden = false;
      place();
      menuBtn.setAttribute('aria-expanded', 'true');
      ctx.markDialog(true, `song-${kind}`);
      items()[0]?.focus();
    };
    function openMenu(keys) {
      const s = song();
      if (!s) return;
      close(false);
      viaKeys = keys;
      const trial = isTrialId(s.id);
      const run = {
        rename: (x) => menuItem('rename', x.title, () => {
          close(false);
          nameInput.focus();
          nameInput.select();
        }),
        duplicate: (x) => menuItem('duplicate', x.title, () => {
          close(viaKeys);
          const id = store.duplicateSong(s.id);
          if (id) ctx.toast(`Duplicated “${s.name}”`);
        }, '', x.small),
        setlist: (x) => menuItem('setlist', x.title, () => openSets(s)),
        export: (x) => menuItem('export', x.title, () => {
          close(viaKeys);
          // UI6-U7a O3: a Song bank trial song is not in the library (nothing saved): no file with its `trial:` id
          if (isTrialId(s.id)) {
            ctx.toast(TRIAL_EXPORT_MESSAGE, 'warn');
            return;
          }
          const text = store.exportSong(s.id);
          if (text) download(`${safeName(s.name)}.rig-song.json`, text);
        }, '', x.small),
        revert: (x) => {
          const hb = holdItem('revert', x.title, x.small, () => {
            close(viaKeys);
            if (revertToBase(store, controller, s.id, editState.baseline)) {
              ctx.toast(`“${s.name}” is back to how it was when you selected it.`, 'ok', { ms: 3000 });
            }
          });
          if (unchanged(s)) {
            hb.setDisabled(true);
            hb.el.title = 'Nothing changed since it loaded';
          }
          return hb.el;
        },
        reset: (x) => holdItem('reset', x.title, x.small, () => {
          close(viaKeys);
          if (store.resetToFactory(s.id)) ctx.toast(`“${s.name}” is back to its factory sound.`);
          else ctx.toast('Already the factory sound');
        }).el,
        delete: (x) => {
          const rig = ctx.app?.rig || null;
          const hb = holdItem('delete', x.title, deleteSmall(hasBackups({ rig, controller })), () => {
            close(viaKeys);
            deleteSongBackedUp({ store, controller, rig, toast: ctx.toast, isLocked, notDeleted }, s.id);
          }, 'danger');
          if (trial) {
            hb.setDisabled(true);
            hb.el.title = 'Trying a Song bank song: nothing to delete (Back ends the trial)';
          }
          return hb.el;
        },
      };
      const list = songMenuItems(s);
      clearPop();
      pop.append(...list.flatMap((x, k) => (x.hold && !list[k - 1]?.hold
        ? [h('hr.ev2-song-sep', { role: 'separator' }), run[x.act](x)] : [run[x.act](x)])));
      const made = madeByLine(s); // SONGMAKE (2.5)
      if (made) pop.append(h('p.ev2-song-q.ev2-song-made', { 'data-testid': 'song-made-by', text: made }));
      showPop('menu', `Song: ${s.name}`);
    }
    /** Add to setlist ▸: the setlists, in the same popover (Perform's opens the Song bank's setlist picker). */
    function openSets(s) {
      const keys = viaKeys;
      close(false);
      viaKeys = keys;
      const st = store.get();
      const sets = st.setlistOrder.map((k) => st.setlists[k]).filter(Boolean);
      clearPop();
      pop.append(h('div.ev2-song-poph', { text: 'Add to setlist' }), ...sets.map((sl) => menuItem(`set:${sl.id}`,
        `${sl.name}${sl.songIds.includes(s.id) ? ' (in it)' : ''}`, () => {
          close(viaKeys);
          if (store.addToSetlist(sl.id, s.id)) ctx.toast(`Added “${s.name}” to ${sl.name}.`);
          else ctx.toast(`Could not add “${s.name}” to ${sl.name}.`, 'error');
        })));
      if (!sets.length) pop.append(h('p.ev2-song-q', { text: 'No setlists yet: make one in the list on the left.' }));
      showPop('sets', `Add “${s.name}” to a setlist`);
    }
    menuBtn.addEventListener('click', (e) => {
      if (mode === 'menu') close(e.detail === 0);
      else openMenu(e.detail === 0);
    });
    menuBtn.addEventListener('keydown', (e) => {
      if (mode || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
      e.preventDefault(); // ↑/↓ nudge the mod wheel elsewhere
      e.stopPropagation();
      openMenu(true);
    });
    pop.addEventListener('keydown', (e) => {
      if (mode) {
        const list = items();
        const k = list.indexOf(document.activeElement);
        let n = -1;
        if (e.key === 'ArrowDown') n = (k + 1) % list.length;
        else if (e.key === 'ArrowUp') n = (k - 1 + list.length) % list.length;
        else if (e.key === 'Home') n = 0;
        else if (e.key === 'End') n = list.length - 1;
        else if (e.key === 'Tab') {
          close(false);
          return;
        }
        if (n < 0) return;
        e.preventDefault();
        e.stopPropagation(); // arrows are Prev/Next song and the mod wheel outside
        list[n].focus();
      }
    });
    ctx.onEscape(() => close(true)); // Esc closes the menu; never panics (shell)
    ctx.cleanup(() => clearPop()); // the open menu's hold buttons
    ctx.listen(document, 'pointerdown', (e) => {
      if (!mode || pop.contains(e.target) || menuBtn.contains(e.target)) return;
      close(false); // outside click: nothing changes
    }, true);
    ctx.listen(window, 'resize', () => close(false));
    ctx.onLeaveSong(() => close(false)); // the menu and its question belong to the song they were opened on

    const liveHint = h('span.ev2-song-livehint', { text: LIVE_HINT });
    const head = h('div.ev2-song-head', {},
      songsBtn, live, nameInput, pencil, keyChip, bpmChip, notesChip, loading,
      h('span.ev2-sp'),
      liveHint,
      menuBtn, pop,
    );
    el.replaceChildren(head);

    // ---- UI6-snap O1: while a snapshot plays, Edit's Space / Echo / sends / drone controls change it (heard, for now:
    // the next snapshot change drops it), not the song. One line says so, with the snapshot row's Update (save over
    // it, its name kept; Lock never blocks it, D24.1) and As saved (UI-28; back to the song as saved: then Edit edits
    // the song). Made the first time a snapshot plays, so the header at rest is unchanged (flag-off purity).
    const scenes = ctx.controller?.scenes;
    const v6 = !!opts.v6;
    let snap = null; // {el, sig}
    const playingScene = () => {
      const s = song();
      const st = scenes?.state?.();
      if (!s || !st || st.id !== s.id || st.n === null) return null;
      const sc = scenesOf(s)[st.n];
      // D25: the v6 Edit names it; today's UI still says "Scene n"
      return sc ? { n: st.n, name: (v6 && sc.name) || say('sceneLabel', { n: st.n + 1 }) } : null;
    };
    const noun = v6 ? 'snapshot' : 'scene';
    const doUpdate = () => {
      const st = scenes.state();
      if (!st || st.n === null || !scenes.save(st.n)) return;
      const sn = scenesOf(store.currentSong())[st.n];
      ctx.toast(`“${(v6 && sn?.name) || say('sceneLabel', { n: st.n + 1 })}” updated.`, 'ok', { ms: 2500 });
    };
    const doOwn = () => scenes.go(null);
    const buildSnap = (text) => {
      // the words come from shared/voice.js: the two [..] are the buttons, Update first, then As saved.
      // UI6-fu O2: one line whatever the name (its height is reserved while the song has snapshots, so a longer
      // name must not wrap): the words before the first button give way (ellipsis), the rest keeps its width.
      const acts = [['update', doUpdate, say('sceneEditUpdateTitle', { noun })],
        ['own', doOwn, say('sceneEditOwnTitle', { noun })]];
      const parts = [];
      let k = 0;
      for (const [i, piece] of text.split(/\[([^\]]+)\]/).entries()) {
        if (i % 2 === 0) {
          if (piece) parts.push(h(i === 0 ? 'span.ev2-song-snaplead' : 'span.ev2-song-snaptxt', {}, piece));
          continue;
        }
        const [act, fn, title] = acts[k++] || [];
        if (!act) {
          parts.push(piece);
          continue;
        }
        const b = h('button.ev2-song-snapbtn', { type: 'button', title, dataset: { act: `snap-${act}` },
          'data-testid': `edit-snap-${act}` }, piece);
        b.addEventListener('click', fn);
        parts.push(b);
      }
      return parts;
    };
    // UI6-fu O2: while the shown song has a snapshot, the header keeps the line's room (`.ev2-snapres`; with none
    // playing the line is `.ev2-snapidle`: laid out with its first snapshot's words, visibility hidden, so neither
    // focusable nor read), so a footswitch snapshot change moves nothing: a tap aimed at the rig lands where it was
    // aimed (the line pushed it 37–50 px on touch). A song without snapshots keeps today's header (the line
    // `[hidden]`, or no element until a song has them: flag-off purity).
    const firstScene = () => {
      const list = scenesOf(song());
      const n = list.findIndex(Boolean);
      return n < 0 ? null : { n, name: (v6 && list[n].name) || say('sceneLabel', { n: n + 1 }) };
    };
    const renderSnap = () => {
      const p = scenes ? playingScene() : null;
      const shape = p || (scenes ? firstScene() : null);
      if (!shape && !snap) return;
      if (!snap) {
        snap = { el: h('span.ev2-song-snap', { role: 'status', 'data-testid': 'edit-snapline' }), sig: '' };
        el.append(snap.el); // a line of its own under the chips row (song-header.css .ev2-snapres)
      }
      snap.el.hidden = !shape;
      snap.el.classList.toggle('ev2-snapidle', !p);
      el.classList.toggle('ev2-snapping', !!p);
      el.classList.toggle('ev2-snapres', !!shape);
      liveHint.hidden = !!p; // "Changes are … saved with it" is not true of these controls meanwhile
      if (!shape) return;
      const text = say('sceneEditLine', { noun, name: shape.name });
      // the idle words are a stand-in: a snapshot starting always writes its line afresh (role=status speaks it)
      const sig = p ? text : `idle:${text}`;
      if (sig !== snap.sig) {
        snap.sig = sig;
        snap.el.replaceChildren(...buildSnap(text));
        snap.el.title = p ? text.replace(/\[([^\]]+)\]/g, '$1') : ''; // the whole line, when the name gives way
      }
    };
    if (scenes) {
      ctx.listen(ctx.controller, 'scene', renderSnap);
      ctx.listen(ctx.controller, 'song', renderSnap);
      binder.fn(['scenes'], renderSnap); // the song shown changed, or its scenes (renamed, removed)
    }

    return {
      destroy() {
        close(false);
        binder.destroy();
        snap?.el.remove(); // the region host outlives this panel
        el.classList.remove('ev2-snapping', 'ev2-snapres');
      },
    };
  },
};
