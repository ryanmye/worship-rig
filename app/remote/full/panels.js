// The full remote's own panels (D49; REMOTE-FULL §3.3, §3.8, §3.9, §9 steps 6–7): Notes, Record and Settings, beside
// the Device panel shell.js draws. These are rows only a remote has, or Mac rows the remote gets per §3.9, so they are
// the remote's own small cards rather than the Mac's Settings view (views/settings.js reaches the Mac's audio devices,
// MIDI, folders, backups, /api/health and the native shell nearly everywhere; §3.9 leaves a remote ten rows of it):
// - Notes (§3.3 "write notes", trusted; read for every device, O2): the current song's notes in a text box. The v6
//   sidebar's Notes module only reads them (the Mac writes them in Edit › Song), and Ryan wants to write notes from a
//   phone or a laptop. Song-bound: what is typed goes to the song it was typed for (`songs.<id>.notes`, never the
//   `song.notes` alias), 300 ms after the last key, whole-string last-writer-wins (remote-store.js, §4.8).
// - Record (§3.8, trusted): start / stop on the Mac (the file lands there), the time counted here from the Mac's
//   `recording` state.
// - Settings (§3.9): Look (Theme, Colour-blind colours: this device's), Perform (Chord charts on / off, Esc always
//   panics: this device's), Sound (Mono output, Restart audio: trusted), Library (Export: a download of the mirror,
//   trusted), This device (its name, sent with the next hello), About (the Mac's version and this page's build).
// Writes go through store.set / controller.* (CLAUDE.md); device-local keys stay here (remote-store.js R13).
import { h, NAME_KEY } from './shell.js';
import { pickableThemes, resolveThemeId } from '../../js/shared/themes.js';

// switch-on review S6: shell.js's pairing card writes it too (the key lives there; this re-export keeps main.js's
// import)
export { NAME_KEY } from './shell.js';
const pad2 = (n) => String(n).padStart(2, '0');
const fmtTime = (s) => `${pad2(Math.floor(s / 60))}:${pad2(Math.floor(s % 60))}`;

/**
 * @param {object} o
 * @param {ReturnType<import('./shell.js').mountShell>} o.shell
 * @param {object} o.store
 * @param {object} o.controller
 * @param {object} o.transport
 * @param {() => ('control'|'trusted'|null)} o.tier
 * @param {string} o.build this page's build id
 * @param {() => object|null} [o.views] views.js, once mounted
 * @returns {{show(id:string):void, readonly shown:string|null, destroy():void}}
 */
export function mountPanels(o) {
  const { shell, store, controller } = o;
  const offs = [];
  const trusted = () => o.tier() === 'trusted';
  /** D52: notes are the Charts & notes level's too, but not under the Mac's Lock (PANIC only there). */
  const notesOk = () => trusted() || (o.tier() === 'charts' && !store.macLocked());
  const needTrust = (what) => {
    shell.needAccess(what); // switch-on review B1: with an Ask button
    return false;
  };

  // ---- Notes
  const notesFor = h('h2', { 'data-testid': 'rf-notes-song' });
  const notesArea = h('textarea.rf-notes', { 'data-testid': 'rf-notes-text', rows: '12', maxlength: '10000',
    'aria-label': 'Song notes', placeholder: 'Notes for this song (shown in Perform)' });
  const notesState = h('p.rf-hint', { 'data-testid': 'rf-notes-state', role: 'status' });
  let notesId = null; // the song the box shows (and writes)
  let notesTyping = false;
  notesArea.addEventListener('focus', () => {
    notesTyping = true;
  });
  notesArea.addEventListener('blur', () => {
    notesTyping = false;
    store.flushOut?.(); // the last keys now, not 300 ms later
    render();
  });
  notesArea.addEventListener('input', () => {
    if (!notesId) return;
    if (!notesOk()) {
      notesArea.value = store.getSong(notesId)?.notes || '';
      if (o.tier() === 'charts') shell.toast('The Mac is locked: only PANIC works from here.', 'warn');
      else needTrust('write notes');
      return;
    }
    store.set(`songs.${notesId}.notes`, notesArea.value);
    notesState.textContent = 'Saving…';
    watchSave();
  });
  // "Saving…" until the Mac acked (remote-store inflight); an ack moves nothing in the store, so it is polled
  let saveTimer = null;
  function watchSave() {
    if (saveTimer !== null) return;
    saveTimer = setInterval(() => {
      const path = `songs.${notesId}.notes`;
      if (notesId && (store.inflight().includes(path) || store.pending(path))) return;
      clearInterval(saveTimer);
      saveTimer = null;
      renderNotes();
    }, 250);
  }
  // views review N1: while the box is in use it stays on its song (a song change mid-word split the word between
  // the two songs); this says the Mac moved on and switches when tapped (or when the box is left)
  const notesSwitch = h('button.rf-btn.rf-notes-switch', { type: 'button', 'data-testid': 'rf-notes-switch',
    hidden: true, onclick: () => {
      notesTyping = false;
      notesArea.blur();
      render();
    } });
  const notes = h('section.rf-card.rf-panel', { 'data-panel': 'notes', 'data-testid': 'rf-panel-notes' },
    notesFor, notesSwitch, notesArea, notesState);

  // ---- Record
  let recAt = null; // when this device saw the recording start (ms)
  let recTimer = null;
  const recBtn = h('button.rf-btn.rf-rec', { type: 'button', 'data-testid': 'rf-rec', onclick: async () => {
    if (!trusted()) return needTrust('record');
    recBtn.disabled = true;
    await controller.record();
    recBtn.disabled = false;
    return true;
  } });
  const recTime = h('span.rf-rec-time', { 'data-testid': 'rf-rec-time', text: '00:00' });
  const recNote = h('p.rf-hint', { text: 'The recording is saved on the Mac.' });
  const record = h('section.rf-card.rf-panel', { 'data-panel': 'record', 'data-testid': 'rf-panel-record' },
    h('h2', { text: 'Record' }), h('div.rf-row', {}, recBtn, recTime), recNote);

  // ---- Settings
  const row = (label, ctl, hint) => h('label.rf-set', {}, h('span.rf-set-l', { text: label }), ctl,
    hint ? h('small.rf-set-h', { text: hint }) : null);
  const themeSel = h('select.rf-sel', { 'data-testid': 'rf-set-theme', 'aria-label': 'Theme' },
    ...pickableThemes().map((t) => h('option', { value: t.id, text: t.name })));
  themeSel.addEventListener('change', () => store.set('settings.theme', themeSel.value));
  const cvdSel = h('select.rf-sel', { 'data-testid': 'rf-set-cvd', 'aria-label': 'Colour-blind colours' },
    h('option', { value: '', text: 'Off' }), h('option', { value: 'rg', text: 'Red-green' }),
    h('option', { value: 'by', text: 'Blue-yellow' }));
  cvdSel.addEventListener('change', () => store.set('settings.cvd', cvdSel.value || null));
  const box = (testid, onchange) => {
    const b = h('input', { type: 'checkbox', 'data-testid': testid });
    b.addEventListener('change', () => onchange(b.checked));
    return b;
  };
  const chartBox = box('rf-set-charts', (on) => store.set('settings.chartView', on ? null : false));
  const escBox = box('rf-set-esc', (on) => store.set('settings.escPanics', on ? true : null));
  const monoBox = box('rf-set-mono', (on) => {
    if (!trusted()) {
      monoBox.checked = !on;
      return needTrust('change the output');
    }
    return store.set('settings.monoOutput', on);
  });
  const restartBtn = h('button.rf-btn', { type: 'button', 'data-testid': 'rf-set-restart', text: 'Restart audio',
    onclick: () => (trusted() ? controller.restartAudio() : needTrust('restart the Mac’s audio')) });
  const exportBtn = h('button.rf-btn', { type: 'button', 'data-testid': 'rf-set-export', text: 'Export library',
    onclick: () => (trusted() ? exportLibrary() : needTrust('export the library')) });
  let name = '';
  try {
    name = localStorage.getItem(NAME_KEY) || '';
  } catch {
    name = '';
  }
  const nameIn = h('input.rf-in', { type: 'text', maxlength: '40', 'data-testid': 'rf-set-name', value: name,
    placeholder: 'iPhone, iPad…', 'aria-label': 'This device’s name at the Mac' });
  nameIn.addEventListener('change', () => {
    try {
      localStorage.setItem(NAME_KEY, nameIn.value.trim());
    } catch {
      /* storage blocked */
    }
    shell.toast('The Mac shows the new name after the next connection.', 'ok');
  });
  const about = h('p.rf-hint', { 'data-testid': 'rf-set-about' });
  const settings = h('section.rf-card.rf-panel', { 'data-panel': 'settings', 'data-testid': 'rf-panel-settings' },
    h('h2', { text: 'Settings' }),
    h('h3.rf-sub', { text: 'Look (this device)' }), row('Theme', themeSel), row('Colour-blind colours', cvdSel),
    h('h3.rf-sub', { text: 'Perform (this device)' }), row('Chord charts', chartBox),
    row('Esc always panics', escBox, 'A keyboard’s Esc panics at once, even with something open.'),
    h('h3.rf-sub', { text: 'Sound (the Mac)' }), row('Mono output', monoBox), h('div.rf-row', {}, restartBtn),
    h('h3.rf-sub', { text: 'Library' }), h('div.rf-row', {}, exportBtn),
    h('p.rf-hint', { text: 'Import, restore and backups, audio devices, MIDI, keyboards and folders are at the Mac.' }),
    h('h3.rf-sub', { text: 'This device' }), row('Name at the Mac', nameIn),
    h('h3.rf-sub', { text: 'About' }), about,
    h('p.rf-foot', {}, h('a', { href: '/basic/', 'data-testid': 'rf-set-basic', text: 'Basic page' })));

  function exportLibrary() {
    const text = store.exportJSON();
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    const a = h('a', { href: url, download: `Worship Rig library ${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return true;
  }

  shell.els.panels.append(notes, record, settings);
  const all = () => [...shell.els.panels.querySelectorAll('.rf-panel')];
  let shown = null;
  function show(id) {
    shown = id;
    for (const p of all()) p.classList.toggle('on', p.dataset.panel === id);
    render();
  }

  function renderNotes() {
    const playing = store.currentSong();
    notesTyping = notesTyping && document.activeElement === notesArea;
    // N1: in use, the box keeps its song while it still exists
    const kept = notesTyping && notesId && store.getSong(notesId) ? store.getSong(notesId) : null;
    const cur = kept || playing;
    const id = cur ? cur.id : null;
    if (id !== notesId) { // another song: the last keys went to the one they were typed for (song-bound)
      store.flushOut?.();
      notesId = id;
      notesArea.value = cur ? cur.notes || '' : '';
    } else if (!notesTyping && cur && notesArea.value !== (cur.notes || '')) {
      notesArea.value = cur.notes || ''; // another device or the Mac wrote them
    }
    notesFor.textContent = cur ? `Notes · ${cur.name}` : 'Notes';
    const moved = !!(kept && playing && playing.id !== kept.id);
    notesSwitch.hidden = !moved;
    notesSwitch.textContent = moved ? `Now playing: ${playing.name} · tap to switch` : '';
    notesArea.readOnly = !notesOk();
    notesArea.disabled = !cur;
    const path = `songs.${notesId}.notes`;
    const waiting = notesId && (store.inflight().includes(path) || store.pending(path));
    const readOnly = o.tier() === 'charts' ? 'Read-only while the Mac is locked (PANIC only).'
      : 'Read-only: ask for Charts & notes or Full access to write notes.';
    if (!notesOk()) notesState.textContent = readOnly;
    else if (/^Read-only/.test(notesState.textContent)) notesState.textContent = '';
    else if (!waiting && notesState.textContent === 'Saving…') notesState.textContent = 'Saved on the Mac.';
  }

  function render() {
    renderNotes();
    const st = store.get().settings;
    const rec = !!controller.status.recording;
    if (rec && recAt === null) recAt = Date.now();
    if (!rec) recAt = null;
    recBtn.textContent = rec ? 'Stop recording' : 'Record';
    recBtn.classList.toggle('on', rec);
    recBtn.setAttribute('aria-pressed', String(rec));
    recTime.textContent = recAt === null ? '00:00' : fmtTime((Date.now() - recAt) / 1000);
    if (rec && recTimer === null) {
      recTimer = setInterval(() => {
        if (recAt !== null) recTime.textContent = fmtTime((Date.now() - recAt) / 1000);
      }, 500);
    } else if (!rec && recTimer !== null) {
      clearInterval(recTimer);
      recTimer = null;
    }
    themeSel.value = resolveThemeId(st.theme);
    cvdSel.value = st.cvd === 'rg' || st.cvd === 'by' ? st.cvd : '';
    chartBox.checked = st.chartView !== false;
    escBox.checked = st.escPanics === true;
    monoBox.checked = !!st.monoOutput;
    for (const b of [monoBox, restartBtn, exportBtn, recBtn]) b.classList.toggle('needs-trust', !trusted());
    const c = controller.ctl;
    const build = o.build ? ` · this page ${o.build}` : '';
    about.textContent = `Worship Rig remote${c && c.mac ? ` · the Mac ${c.mac}` : ''}${build}`;
  }
  offs.push(shell.onRender(render));
  offs.push(controller.on('status', render));
  render();

  return {
    show,
    get shown() {
      return shown;
    },
    destroy() {
      if (recTimer !== null) clearInterval(recTimer);
      if (saveTimer !== null) clearInterval(saveTimer);
      for (const off of offs.splice(0)) off();
      notes.remove();
      record.remove();
      settings.remove();
    },
  };
}
