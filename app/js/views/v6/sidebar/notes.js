// Sidebar module: Notes (D16; UI6-build-plan U3; mockup mock_v6.py notes_body(), tab "Sidebar · Notes"). The song's
// notes. UI-11 (2.1.x UI review): they are edited here too: Edit (or Enter on the notes focused from the keyboard)
// turns them into a text box, Done / Esc / a tap elsewhere ends it. A tap on the text still edits nothing and leaves
// nothing focused (UI6-U7b O1: Space stays the pedal, Esc Panic), so a tap while playing never takes the keys. Each
// pause in typing (500 ms, Edit › Song's NOTES_DEBOUNCE_MS) writes songs.<id>.notes for the song the edit began on,
// so a song switch mid-edit never moves the text. Frozen under Perform lock (Lock ends an edit, after saving it).
// Read, they keep today's keyboard scrolling (round2-ui #12: ↑/↓/PgUp/PgDn/Home/End scroll the focused notes and
// never reach the controller, where ↑/↓ are the mod wheel). Under them "Chart · open the chord chart" opens the Chart module (or the chart on
// the stage) while chord charts are on (C-SHIP / D33: the mockup's "coming in 2.1" is gone); off, it is not there.
import { h, setText, disposer } from '../../components/util.js';
import { say, onVoiceChange } from '../../components/voice.js';
import { button } from '../lib.js';
import { NOTES_DEBOUNCE_MS } from '../../edit/panels/song.js';

/** Edit › Song's limit on the notes (its textarea's maxlength). */
const NOTES_MAX = 10000;

export default {
  id: 'notes',
  label: 'Notes',
  blurb: 'song notes, Edit to change them',
  icon: '<path d="M6 3h9l4 4v14H6z"/><path d="M9 11h7M9 15h7M9 7h4"/>',
  /**
   * @param {HTMLElement} el
   * @param {object} m  sidebar module ctx (the v6 view context + size)
   * @returns {{destroy():void}}
   */
  mount(el, m) {
    const { store } = m;
    const d = disposer();
    const text = h('div.v6-notes-t.v6-notes-side', { tabindex: '0', 'data-testid': 'v6-notes-text',
      'aria-label': 'Song notes' });
    const editBtn = button(d, '.v6-notes-edit', 'Edit', { 'data-testid': 'v6-notes-edit',
      title: 'Edit this song’s notes' });
    const doneBtn = button(d, '.v6-notes-done', 'Done', { 'data-testid': 'v6-notes-done', hidden: true });
    const area = h('textarea.v6-notes-area', { 'data-testid': 'v6-notes-area', 'aria-label': 'Song notes',
      maxlength: NOTES_MAX, rows: 8, placeholder: 'Notes for this song: capo, skip the bridge, who starts…',
      hidden: true });
    // UI6-U7b O1 (as U7b F1 for the chart body, views/v6/chart/panel.js): a tap or click on the notes must not leave
    // them focused. Focused notes took Space (the browser scrolled them a page instead of the sustain pedal) and the
    // first Esc only let go of them (no Panic). Tab still reaches them (:focus-visible), and the keys below scroll.
    d.listen(text, 'focus', () => {
      let keyboard = true;
      try {
        keyboard = text.matches(':focus-visible');
      } catch {
        keyboard = true; // an engine without :focus-visible keeps today's focus
      }
      if (!keyboard) queueMicrotask(() => document.activeElement === text && text.blur());
    });
    d.listen(text, 'keydown', (e) => {
      if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const line = 40;
      const page = Math.max(line, text.clientHeight * 0.9);
      const dy = { ArrowUp: -line, ArrowDown: line, PageUp: -page, PageDown: page }[e.key];
      if (e.key === 'Enter') {
        startEdit(true); // UI-11: Enter on the notes focused from the keyboard edits them, as Edit does
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (dy !== undefined) text.scrollTop += dy;
      else if (e.key === 'Home') text.scrollTop = 0;
      else if (e.key === 'End') text.scrollTop = text.scrollHeight;
      else return;
      e.preventDefault(); // the controller ignores defaultPrevented keys
      e.stopPropagation();
    });
    const chart = button(d, '.v6-qb.v6-notes-chart', [h('b', { text: 'Chart' }),
      h('small', { text: 'open the chord chart' })], {
      title: 'Open this song’s chord chart', 'data-testid': 'v6-notes-chart',
    });
    // U7b: this opens the Chart module (or the chart on the stage); C-SHIP: hidden while chord charts are off
    d.listen(chart, 'click', () => m.openSidebar?.('chart'));
    const renderChart = () => {
      chart.hidden = store.get().settings.chartView === false;
    };
    const tools = h('div.v6-notes-tools', {}, editBtn, doneBtn);
    const root = h('div.v6-notes', { 'data-testid': 'v6-notes-mod' }, text, area, tools, chart);
    el.append(root);

    // ---- UI-11: editing. `editing` = {id: the song the edit began on, timer}; null while read.
    let editing = null;
    const locked = () => !!store.get().settings.performLock;
    // the full remote's Control level reads the notes only (remote/full/views.js ctx.canEditNotes, D52)
    const mayEdit = () => m.ctx?.canEditNotes !== false;
    const flush = () => {
      if (!editing) return;
      clearTimeout(editing.timer);
      editing.timer = 0;
      const id = editing.id;
      const cur = store.getSong(id);
      if (cur && (cur.notes || '') !== area.value) store.set(`songs.${id}.notes`, area.value);
    };
    function startEdit(keyboard = false) {
      const s = store.currentSong();
      if (editing || !s || locked() || !mayEdit()) return;
      editing = { id: s.id, timer: 0 };
      area.value = s.notes || '';
      text.hidden = true;
      editBtn.hidden = true;
      area.hidden = false;
      doneBtn.hidden = false;
      root.classList.add('editing');
      area.focus({ preventScroll: true });
      if (!keyboard) area.setSelectionRange(area.value.length, area.value.length);
    }
    /** End the edit (Done, Esc, focus leaving, Lock, a song switch, unmount): what was typed is saved first. */
    function endEdit() {
      if (!editing) return;
      flush();
      editing = null;
      const had = root.contains(document.activeElement);
      area.hidden = true;
      doneBtn.hidden = true;
      text.hidden = false;
      editBtn.hidden = false;
      root.classList.remove('editing');
      if (had && document.activeElement !== document.body) document.activeElement?.blur?.();
      shown = null;
      render();
    }
    d.listen(editBtn, 'click', (e) => startEdit(e.detail === 0));
    d.listen(doneBtn, 'click', () => endEdit());
    d.listen(area, 'input', (e) => {
      if (!editing || e.isComposing) return; // half-converted IME text waits for compositionend
      clearTimeout(editing.timer);
      editing.timer = setTimeout(flush, NOTES_DEBOUNCE_MS);
    });
    d.listen(area, 'compositionend', () => {
      if (!editing) return;
      clearTimeout(editing.timer);
      editing.timer = setTimeout(flush, NOTES_DEBOUNCE_MS);
    });
    d.listen(area, 'keydown', (e) => {
      if (e.key === 'Escape') { // Esc ends the edit (the controller never panics on keys in a text box)
        e.preventDefault();
        e.stopPropagation();
        endEdit();
      }
    });
    d.listen(area, 'blur', (e) => {
      if (e.relatedTarget === doneBtn) return; // Done ends it itself
      endEdit();
    });

    let shown = null;
    function render() {
      const s = store.currentSong();
      // UI-11: Lock or another song ends an edit (saved to the song it began on); Lock freezes the tap to edit
      if (editing && (locked() || !s || s.id !== editing.id)) endEdit();
      const lk = locked();
      editBtn.disabled = lk || !s;
      editBtn.title = lk ? 'Perform lock is on: unlock to edit the notes' : 'Edit this song’s notes';
      if (editing) return;
      const notes = store.currentSong()?.notes || '';
      if (notes === shown) return;
      shown = notes;
      text.classList.toggle('empty', !notes);
      setText(text, notes || say('notesEmpty'));
      text.scrollTop = 0;
    }
    d.add(store.subscribe(() => {
      render();
      renderChart();
    }));
    renderChart();
    d.add(onVoiceChange(() => {
      shown = null; // the empty-notes wording follows the voice
      render();
    }));
    render();
    return {
      destroy() {
        endEdit();
        d.dispose();
        root.remove();
      },
    };
  },
};
