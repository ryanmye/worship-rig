// UI v6 strips row (D16; UI6-build-plan U1): one strip per instrument plus "+ Add instrument". Up to five share the
// row; with more, the strips keep the five-across width and the row scrolls sideways, and a row of name pills above it
// shows every instrument (lit = fully on screen) and scrolls to one on a tap. D23.2: a strip's ⠿ grip drags it to
// another place (a drop line shows where; the row scrolls at its edges); the drop is one store.moveSlot.
// UI-2 (2.1.x UI review): empty places are not shown. A song's stored empty slots stay where they are (indices, scene
// entries, wheel targets and MIDI Learn's "Instrument n" numbering keep working); only the instruments get strips, and
// the dashed + adds one (perform.js addSlot fills the first empty place after the last instrument, else appends).
import { h, setText, disposer, rafCoalesce } from '../components/util.js';
import { openOverlay } from '../components/overlay.js';
import { MAX_SLOTS } from '../../shared/params.js';
import { createStrip } from './strip.js';
import { slotColor, button, icon, STRIPS_ACROSS } from './lib.js';

/** From this many instruments the Add tile is the slim one (UI6-U3 review O1: 4 strips fit 1024 × 700; U1 had 5). */
export const ADD_SLIM_FROM = 4;
/** Pointer travel (px) before a press on a grip becomes a reorder drag. */
const REORDER_SLOP = 6;
/** Auto-scroll: within this many px of the row's edge the row scrolls, up to REORDER_SPEED px a frame. */
const REORDER_EDGE = 48;
const REORDER_SPEED = 18;

/**
 * UI-2: where "+ Add instrument" puts the new instrument: the first empty place after the song's last instrument (a
 * stored empty slot, hidden), else a new place at the end; -1 when the song is full (MAX_SLOTS, none empty there).
 * Empty places before an instrument stay put: a new instrument never lands left of the ones on show.
 * @param {object} song
 * @returns {{index:number, append:boolean}|-1}
 */
export function addPlace(song) {
  const slots = song?.patch?.slots || [];
  let last = -1;
  for (let i = 0; i < slots.length; i++) if (slots[i]) last = i;
  for (let i = last + 1; i < slots.length; i++) if (!slots[i]) return { index: i, append: false };
  return slots.length < MAX_SLOTS ? { index: slots.length, append: true } : -1;
}

/**
 * @param {object} v  the v6 shell's view context
 * @returns {{el:HTMLElement, render(x:object):void, setWheel(fs:Array<number|null>):void, cancelDrags():void,
 *            closePanels():void, readonly strips:object[], destroy():void}}
 */
export function stripsRow(v) {
  const d = disposer();
  const strips = [];
  const pills = [];
  const addLabel = [h('span.v6-add-plus', {}, icon('plus', 22)), h('span.v6-add-t', { text: 'Add instrument' })];
  const addBtn = button(d, '.v6-add', addLabel, {
    'data-testid': 'v6-add', 'aria-label': 'Add instrument',
  });
  d.listen(addBtn, 'click', () => v.addSlot());
  const dropLine = h('div.v6-dropline', { hidden: true, 'aria-hidden': 'true', 'data-testid': 'v6-dropline' });
  const row = h('div.v6-strips', { 'data-testid': 'v6-strips', role: 'group', 'aria-label': 'Instruments' }, addBtn);
  const pillsEl = h('div.v6-pills', { hidden: true, 'data-testid': 'v6-pills', role: 'group',
    'aria-label': 'All instruments; tap one to scroll to it' });
  const pillsHint = h('span.v6-pills-h', { text: '' });
  pillsEl.append(pillsHint);
  const sfade = h('div.v6-sfade', {}, row, dropLine);
  const el = h('div.v6-stripsarea', {}, pillsEl, sfade);
  let n = 0;
  /** UI-2: the indices that have an instrument (the strips on show), in order. */
  let shown = [];
  let shownFor = null;
  let slotsSig = '';
  let picked = null; // U2: the strip whose range is being changed (pick mode)
  let coarse = false;
  let locked = false;

  // ------------------------------------------------------------------ D23.2: drag a strip to another place
  /** {from, pid, x0, x, scroll0, started, to, grip, closeEsc, raf} while a grip is pressed. */
  let re = null;
  /**
   * Where strip `from` lands (index 0..n-1) for a pointer at clientX `x`: past the middle of each other strip on show.
   * UI-2: the hidden empty places count as the slots they are (the index is the song's), but never as a target: the
   * strip lands right after the last strip it passed (or first, before them all).
   */
  function targetAt(from, x) {
    let to = 0;
    let k = 0; // index in the slots without `from`
    for (let j = 0; j < n; j++) {
      if (j === from) continue;
      k += 1;
      if (!shown.includes(j)) continue;
      const r = strips[j].el.getBoundingClientRect();
      if (x > r.left + r.width / 2) to = k;
    }
    return to;
  }
  /** The drop line in the gap where the strip would land (placed from the strips' rects on every move / scroll). */
  function placeLine(from, to) {
    // the shown strips other than `from`, with their index in the slots without it (targetAt's `to` numbering)
    const others = [];
    let k = 0;
    for (let j = 0; j < n; j++) {
      if (j === from) continue;
      k += 1;
      if (shown.includes(j)) others.push({ k, r: strips[j].el.getBoundingClientRect() });
    }
    const gap = parseFloat(getComputedStyle(row).columnGap) || 10;
    // the first shown strip at or after the landing place; none: past the last one
    const next = others.find((o) => o.k > to);
    const last = others[others.length - 1]?.r || strips[from].el.getBoundingClientRect();
    const x = next ? next.r.left - gap / 2 : last.right + gap / 2;
    const box = sfade.getBoundingClientRect();
    dropLine.style.left = `${Math.round(Math.max(0, Math.min(box.width - 4, x - box.left - 2)))}px`;
    dropLine.hidden = false;
    dropLine.classList.toggle('same', to === from);
    dropLine.dataset.to = String(to);
  }
  function reorderFrame() {
    if (!re || !re.started) return;
    re.raf = 0;
    const r = row.getBoundingClientRect();
    const into = (k) => REORDER_SPEED * Math.min(1, k / REORDER_EDGE); // faster nearer the edge
    let dx = 0;
    if (re.x < r.left + REORDER_EDGE) dx = -into(r.left + REORDER_EDGE - re.x);
    else if (re.x > r.right - REORDER_EDGE) dx = into(re.x - r.right + REORDER_EDGE);
    if (dx) row.scrollLeft += dx;
    paintReorder();
    if (dx) re.raf = requestAnimationFrame(reorderFrame);
  }
  function paintReorder() {
    const S = strips[re.from];
    // the strip follows the pointer, also while the row scrolls under it
    S.el.style.transform = `translateX(${Math.round(re.x - re.x0 + row.scrollLeft - re.scroll0)}px)`;
    re.to = targetAt(re.from, re.x);
    placeLine(re.from, re.to);
  }
  function startReorder() {
    re.started = true;
    strips[re.from].el.classList.add('reorder-src');
    el.classList.add('reordering');
    // Esc drops the drag (an overlay, like the range pick: the Esc does not panic); outside presses don't
    re.closeEsc = openOverlay({
      el: strips[re.from].el, anchors: [], closeOnOutside: false, group: 'v6-reorder',
      onClose: (reason) => {
        if (re) re.closeEsc = null;
        if (reason !== 'api') endReorder(false);
      },
    });
    paintReorder();
  }
  /**
   * End a reorder drag: commit → one store.moveSlot through the shell (v.moveSlot, refused under Lock); else nothing
   * is written. Every other way out (pointercancel, a lost capture, Esc, a song switch, the view hidden, Lock, any
   * slot change) lands here with commit false.
   */
  function endReorder(commit) {
    const g = re;
    if (!g) return;
    re = null;
    if (g.raf) cancelAnimationFrame(g.raf);
    if (g.closeEsc) g.closeEsc('api');
    const S = strips[g.from];
    if (S) {
      S.el.classList.remove('reorder-src');
      S.el.style.transform = '';
    }
    el.classList.remove('reordering');
    dropLine.hidden = true;
    try {
      if (g.grip.hasPointerCapture?.(g.pid)) g.grip.releasePointerCapture(g.pid);
    } catch {
      /* already released */
    }
    if (commit && g.started && g.to !== g.from && !locked) v.moveSlot?.(g.from, g.to);
  }
  d.listen(row, 'pointerdown', (ev) => {
    const grip = ev.target?.closest?.('.v6-grip, .v6-arr-grip'); // U7c: Arrange's big handle is a grip too
    if (!grip || re || locked || shown.length < 2 || (ev.pointerType === 'mouse' && ev.button !== 0)) return;
    const from = Number(grip.dataset.slot);
    if (!Number.isInteger(from) || from >= n) return;
    ev.preventDefault(); // no text selection, no row scroll (the grip is touch-action: none)
    ev.stopPropagation();
    try {
      grip.setPointerCapture(ev.pointerId);
    } catch {
      /* synthetic pointers */
    }
    re = { from, pid: ev.pointerId, x0: ev.clientX, x: ev.clientX, started: false, to: from, grip, closeEsc: null,
      raf: 0, scroll0: row.scrollLeft };
  });
  d.listen(row, 'pointermove', (ev) => {
    if (!re || ev.pointerId !== re.pid) return;
    re.x = ev.clientX;
    if (!re.started) {
      if (Math.abs(ev.clientX - re.x0) < REORDER_SLOP) return;
      startReorder();
    } else paintReorder();
    if (!re.raf) re.raf = requestAnimationFrame(reorderFrame);
  });
  d.listen(row, 'pointerup', (ev) => {
    if (re && ev.pointerId === re.pid) endReorder(true);
  });
  d.listen(row, 'pointercancel', (ev) => {
    if (re && ev.pointerId === re.pid) endReorder(false);
  });
  d.listen(row, 'lostpointercapture', (ev) => {
    if (re && ev.pointerId === re.pid) endReorder(false);
  });

  function ensure(k) {
    while (strips.length < Math.min(MAX_SLOTS, k)) {
      const i = strips.length;
      const s = createStrip(v, i);
      strips.push(s);
      s.setCoarse(coarse);
      s.setPicked(picked === i);
      row.insertBefore(s.el, addBtn);
      // a 44 px button around the 28 px pill (DESIGN_PHILOSOPHY: targets ≥ 44 px)
      const p = h('button.v6-pill', { type: 'button', 'data-testid': `v6-pill-${i}`, style: { '--c': slotColor(i) } },
        h('span.v6-pill-t'));
      d.listen(p, 'click', () => scrollTo(i));
      pills.push(p);
      pillsEl.insertBefore(p, pillsHint);
    }
  }
  function scrollTo(i) {
    const s = strips[i];
    if (!s) return;
    const left = s.el.offsetLeft - row.offsetLeft - (i ? 10 : 0);
    row.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
  }
  // which strips are fully on screen (pills lit), and whether the row can still scroll right (the soft edge)
  const visible = rafCoalesce(() => {
    const a = row.scrollLeft;
    const b = a + row.clientWidth;
    for (let i = 0; i < n; i++) {
      if (!shown.includes(i)) continue; // UI-2: an empty place has no strip (its pill is hidden too)
      const s = strips[i].el;
      const x = s.offsetLeft - row.offsetLeft;
      const on = x >= a - 4 && x + s.offsetWidth <= b + 4;
      if (pills[i].classList.contains('vis') !== on) pills[i].classList.toggle('vis', on);
      pills[i].setAttribute('aria-pressed', String(on));
    }
    el.classList.toggle('atend', b >= row.scrollWidth - 4);
    // U3: a wide sidebar can leave less room than the strips' 150 px minimum with ≤ 5 instruments too; the row then
    // scrolls, so it gets the same soft edge and name pills as the > 5 case
    const over = shown.length > 0 && row.scrollWidth > row.clientWidth + 4;
    if (el.classList.contains('overflow') !== over) el.classList.toggle('overflow', over);
    // lane PORTRAIT (skeptic F1, R2-3): the soft edge follows the row's scroll width (+ Add past the edge still gets
    // it), but only an instrument past the edge puts up the name pills. At 744 px upright four strips fit and only
    // the slim + Add tile ran 54 px over, which put up the pills (~36 px the faders need there)
    const last = shown.length ? strips[shown[shown.length - 1]].el : null;
    const stripOver = !!last && last.offsetLeft - row.offsetLeft + last.offsetWidth > row.clientWidth + 4;
    const hide = !(shown.length > STRIPS_ACROSS || stripOver);
    if (pillsEl.hidden !== hide) pillsEl.hidden = hide;
  });
  d.add(() => visible.cancel());
  d.listen(row, 'scroll', () => {
    visible.push();
    if (re && re.started) paintReorder(); // a wheel / trackpad scroll mid-drag moves the strips under the pointer
  }, { passive: true });
  if (typeof ResizeObserver === 'function') {
    const ro = new ResizeObserver(() => visible.push());
    ro.observe(row);
    d.add(() => ro.disconnect());
  }

  /**
   * @param {{song:object|null, base:object|null, changed:Set<string>, locked:boolean, names:object,
   *          playable:number, wheel:(i:number) => number|null}} x
   */
  function render(x) {
    const song = x.song;
    n = song ? Math.min(MAX_SLOTS, song.patch.slots.length) : 0;
    // skeptic UI6-U1 F2: an Add / Remove / Duplicate (here, in Edit, or by any store write) moves which instrument
    // sits at each position. A ⋯ menu or step panel opened on the old one would act on its neighbour (or on a hidden
    // strip), so they close whenever the song's slot count changes.
    const sig = song ? `${song.id}:${n}` : '';
    if (sig !== slotsSig) {
      if (slotsSig) for (const S of strips) S.closePanels();
      slotsSig = sig;
      endReorder(false); // a song switch or a count change mid-drag: the indices it holds mean other instruments now
    }
    locked = !!x.locked;
    if (locked) endReorder(false);
    ensure(n);
    shown = [];
    for (let i = 0; i < n; i++) if (song.patch.slots[i]) shown.push(i);
    const count = shown.length;
    const scroll = count > STRIPS_ACROSS;
    el.classList.toggle('scroll', scroll);
    el.classList.toggle('few', count < 4);
    el.dataset.n = String(count);
    pillsEl.hidden = !(scroll || el.classList.contains('overflow'));
    for (let i = 0; i < strips.length; i++) {
      const S = strips[i];
      const k = shown.indexOf(i);
      const on = k >= 0; // UI-2: past the song's slots or an empty place: no strip
      S.el.hidden = !on;
      pills[i].hidden = !on;
      if (!on) continue;
      const slot = song.patch.slots[i];
      const nm = x.names.name(slot.instrument);
      const au = x.auNote ? x.auNote(slot, i) : ''; // AUHOST (D90)
      S.render({
        slot,
        base: x.base?.patch.slots[i] || null,
        changed: x.changed,
        name: nm,
        title: x.names.full(slot.instrument),
        meta: x.names.entry?.(slot.instrument) || null, // KNOB (D109)
        silent: i >= x.playable || !!au,
        note: au,
        n,
        // UI-2: the strips on show (Remove keeps one) and the neighbours ◀ / ▶ move past (hidden places skipped)
        count,
        prev: k > 0 ? shown[k - 1] : -1,
        next: k < count - 1 ? shown[k + 1] : -1,
        locked: x.locked,
        wheel: x.wheel(i),
      });
      setText(pills[i].firstChild, nm);
      pills[i].title = `Scroll to ${nm}`;
    }
    setText(pillsHint, count ? `${count} instruments · scroll ⟷` : '');
    addBtn.hidden = !song;
    const full = !!song && addPlace(song) === -1;
    addBtn.disabled = x.locked || full;
    addBtn.title = x.locked ? 'Perform lock is on: unlock to add an instrument'
      : full ? `${MAX_SLOTS} is the most a song can have` : 'Add an instrument, then pick its sound';
    addBtn.classList.toggle('slim', count >= ADD_SLIM_FROM);
    const key = song ? song.id : null;
    if (key !== shownFor) {
      shownFor = key;
      if (row.scrollLeft) row.scrollLeft = 0; // a song switch starts the row at its first instrument
    }
    visible.push();
  }

  return {
    el,
    render,
    get strips() {
      return strips.slice(0, n);
    },
    /** UI-2: the slot indices that have a strip on show. */
    get shown() {
      return shown.slice();
    },
    setWheel(fs) {
      for (const i of shown) strips[i].setWheel(fs[i] ?? null);
    },
    cancelDrags() {
      for (const s of strips) s.cancelDrag();
      endReorder(false);
    },
    /**
     * The song's slots were re-ordered (store.onSlotMap: a move, insert or remove, here or anywhere): a ⋯ menu, a step
     * panel, a fader drag or a reorder drag held by position would now act on another instrument, so they all end
     * (U-MOVE-store O1; U1 F2 did this for count changes only).
     */
    slotMap() {
      for (const s of strips) {
        s.closePanels();
        s.cancelDrag();
      }
      endReorder(false);
    },
    /** Test hook: a reorder drag is in progress (from, to). */
    get reorder() {
      return re && re.started ? { from: re.from, to: re.to } : null;
    },
    /** Focus strip i's ⋯ (after a keyboard Earlier / Later, the focus follows the instrument). */
    focusMore(i) {
      strips[i]?.moreBtn?.focus();
    },
    /** U7c Arrange: focus strip i's ◀ / ▶. */
    focusArr(i, which) {
      strips[i]?.focusArr(which);
    },
    /** U2: the strip whose range the coarse pointer is changing (null: none). */
    setPicked(i) {
      picked = i;
      strips.forEach((s, k) => s.setPicked(k === i));
      // a bar tapped on the keyboard can pick a strip scrolled out of view
      if (i !== null && i < n) {
        const x = strips[i].el.offsetLeft - row.offsetLeft;
        if (x < row.scrollLeft || x + strips[i].el.offsetWidth > row.scrollLeft + row.clientWidth) scrollTo(i);
      }
    },
    /** U2: names become pick buttons on a coarse pointer. */
    setCoarse(c) {
      coarse = !!c;
      for (const s of strips) s.setCoarse(coarse);
    },
    closePanels() {
      for (const s of strips) s.closePanels();
    },
    destroy() {
      endReorder(false);
      d.dispose();
      for (const s of strips.splice(0)) s.destroy();
      el.remove();
    },
  };
}
