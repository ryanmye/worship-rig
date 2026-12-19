// Chart import review (D7), used by the v6 Edit chart dialog (views/v6/chart/edit.js). Pasted or file text → readImport
// (logic.js) → a review:
// the parser's warnings, and the title / key / tempo / time signature the chart has, each OFFERED as an unticked
// update to the song (never applied silently). Save stores the source text (store.setChart) and writes only the
// ticked offers. A WorshipTools song-list CSV instead offers placeholder songs for the titles not in the library.
// D64 (2.0.2): the classic "Add chart…" dialog (openChartImport) went with the classic chart view.
import { h, setText } from '../components/util.js';
import { keyName } from '../../shared/music.js';
import { CHART_MAX_CHARS, chartError, isTrialId } from '../../store.js';
import {
  readImport, importOffers, offerWrites, csvPlaceholders, songKeyName, songLineCount,
} from './logic.js';

/** Files larger than this are refused before they are read (a song list may be larger than one chart). */
export const IMPORT_FILE_MAX_BYTES = 1024 * 1024;
/**
 * C-SHIP (chart-view review O7): the words for a file over IMPORT_FILE_MAX_BYTES. It used to say "A chart can be at
 * most 64 KB", which is the chart's own cap (chartError), not the file limit, so a 900 KB song list read as too big.
 * @param {number} bytes  the file's size
 * @returns {string}
 */
export function fileTooLargeMessage(bytes) {
  const mb = (n) => (n / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
  return `That file is too large (${mb(bytes)} MB). A file can be at most ${mb(IMPORT_FILE_MAX_BYTES)} MB `
    + `(a song list), and a chart at most ${CHART_MAX_CHARS / 1024} KB.`;
}
/**
 * C-SHIP skeptic F2: PANIC sits above the chart dialogs' backdrop (chart-view O1, styles.css .chart-dlg-open), so a
 * dialog must not reach under it: at 1024 × 700 the Edit chart dialog (92vh) put PANIC over its Cancel, and a tap
 * there panicked. While a dialog is open its host gets `--chart-dlg-clear`, the room PANIC's row takes at the
 * bottom of the window (0 when PANIC is not shown there); the host pads by it and the dialog's max-height leaves it
 * free (styles-chart.css, styles-v6-chart.css). Kept up to date on resize.
 * @param {HTMLElement} host  the dialog's full-window host
 * @returns {() => void} stop following resizes
 */
export function keepClearOfPanic(host) {
  const fit = () => {
    const p = [...document.querySelectorAll('.btn-panic')].find((x) => x.offsetParent);
    const r = p ? p.getBoundingClientRect() : null;
    const clear = r && r.height && r.top > innerHeight / 2 ? Math.ceil(innerHeight - r.top) + 8 : 0;
    host.style.setProperty('--chart-dlg-clear', `${clear}px`);
  };
  fit();
  window.addEventListener('resize', fit);
  return () => window.removeEventListener('resize', fit);
}
const WARN_SHOWN = 12;
const REVIEW_DEBOUNCE_MS = 250;

/**
 * UI6-U7b O3: the song is a Song bank trial whose bank song is already in the library. Keep it then selects that
 * library song as it is (controller.keepTrial, U7a's rule), so a chart set while trying is not kept with it.
 * @param {{store:object, controller?:object}} ctx
 * @param {string} songId
 * @returns {boolean}
 */
export function trialKeepsLibraryCopy(ctx, songId) {
  if (!isTrialId(songId)) return false;
  const t = typeof ctx.controller?.trial === 'function' ? ctx.controller.trial() : null;
  if (!t || t.id !== songId || !t.packId || typeof ctx.store.packSongs !== 'function') return false;
  return !!ctx.store.packSongs()[t.packId];
}

/**
 * The review under the chart text, shared by today's "Add chart…" dialog and the v6 Edit chart dialog (U7b): the
 * parser's summary and warnings, the title / key / tempo / time signature OFFERED as unticked updates to the song
 * (never applied silently), "written in" when the chart names no key, the tempo when neither has one, and a
 * WorshipTools song list's placeholder songs. save() stores the source (store.setChart) and writes only what is ticked.
 * @param {{store:object, toast?:Function}} ctx
 * @param {string} songId
 * @returns {{review:HTMLElement, error:HTMLElement, showError(msg?:string):void,
 *   update(src:string, o?:{fileName?:string, format?:string}):{canSave:boolean, label:string},
 *   save(src:string, o?:{fileName?:string, keepKey?:string|null}):{done:boolean, error?:string,
 *     wait?:Promise<{done:boolean, error?:string}>},
 *   readonly result:object|null}}
 *   wait (the full remote's store only, D52 page): the Mac answers later; keep the dialog open until it settles
 */
export function chartReview(ctx, songId) {
  const { store } = ctx;
  const song = () => store.getSong(songId);
  let result = null; // readImport result for the current text
  let fileName = '';
  const review = h('div.chv-review', { 'data-testid': 'chart-review', 'aria-live': 'polite' });
  const error = h('p.chv-error', { role: 'alert', hidden: true, 'data-testid': 'chart-error' });
  const showError = (msg) => {
    error.hidden = !msg;
    setText(error, msg || '');
  };
  let offerBoxes = []; // [{offer, box}]
  let keySel = null;
  let tempoIn = null;
  // skeptic V8: Element.append(null) inserts the text "null" (warnList gives null when there are no warnings)
  const add = (...nodes) => review.append(...nodes.filter((n) => n !== null && n !== undefined && n !== false));
  function warnList(warnings) {
    if (!warnings || !warnings.length) return null;
    const shown = warnings.slice(0, WARN_SHOWN);
    return h('details.chv-warn', { 'data-testid': 'chart-warnings' },
      h('summary', { text: `${warnings.length} note${warnings.length === 1 ? '' : 's'} from the parser` }),
      h('ul.chv-list', {}, shown.map((w) => h('li', { text: w })),
        warnings.length > WARN_SHOWN ? h('li', { text: `…and ${warnings.length - WARN_SHOWN} more` }) : null));
  }
  function update(src, o = {}) {
    const s = song();
    fileName = o.fileName || '';
    review.replaceChildren();
    offerBoxes = [];
    keySel = null;
    tempoIn = null;
    if (!s || !src.trim()) {
      result = null;
      return { canSave: false, label: 'Save chart' };
    }
    result = readImport(src, { name: fileName, format: o.format || 'auto' });
    // full remote (remote-views-skeptic S7, Ryan 2026-11-29): a page that sets ctx.songListImport === false (the full
    // remote: one addSong per row overruns the Mac's budget for heavy ops) says a song list is added at the Mac
    if (result.kind === 'csv' && ctx.songListImport === false) {
      add(h('p', { 'data-testid': 'chart-csv-mac', text: `A song list (${result.songs.length} song`
        + `${result.songs.length === 1 ? '' : 's'}): add song lists at the Mac, in the chart import there.` }));
      return { canSave: false, label: 'Nothing to add' };
    }
    if (result.kind === 'csv') {
      const p = csvPlaceholders(result.songs, store.songsInOrder().map((x) => x.name));
      add(
        h('p', { text: `A song list: ${result.songs.length} song${result.songs.length === 1 ? '' : 's'}. `
          + `${p.add.length} new placeholder song${p.add.length === 1 ? '' : 's'} can be added to the library`
          + (p.skipped.length ? ` (${p.skipped.length} already there).` : '.') }),
        p.add.length ? h('ul.chv-list', {}, p.add.slice(0, 20).map((x) => h('li', { text: x.name }))) : null,
        warnList(result.warnings));
      return {
        canSave: !!p.add.length,
        label: p.add.length ? `Add ${p.add.length} song${p.add.length === 1 ? '' : 's'}` : 'Nothing to add',
      };
    }
    const m = result.model;
    const lines = songLineCount(m);
    const err = chartError({ text: src });
    review.append(h('p', { 'data-testid': 'chart-summary',
      text: `Read as ${result.format === 'chordpro' ? 'ChordPro' : 'chords over lyrics'}: ${m.sections.length} `
        + `section${m.sections.length === 1 ? '' : 's'}, ${lines} line${lines === 1 ? '' : 's'}.` }));
    add(warnList(m.warnings));
    // D52 (full remote, Charts & notes level): a ctx whose chartOffers is false may write the chart only, so the
    // offers to copy tempo / key / time signature to the song, and the tempo question, are not shown
    const songWrites = ctx.chartOffers !== false;
    const found = importOffers(m, s);
    const offers = songWrites ? found.offers : [];
    const { notes } = found;
    const askTempo = songWrites && found.askTempo;
    if (offers.length) {
      const list = h('div.chv-offers', { 'data-testid': 'chart-offers' },
        h('p.chv-cap', { text: 'The chart says something different. Tick what to copy to the song:' }));
      for (const off of offers) {
        const box = h('input', { type: 'checkbox', 'data-offer': off.field });
        list.append(h('label.chv-offer', {}, box, h('span', { text: `${off.label}: ${off.to}` }),
          h('span.chv-was', { text: ` (song: ${off.from})` })));
        offerBoxes.push({ offer: off, box });
      }
      review.append(list);
    }
    for (const n of notes) review.append(h('p.chv-note', { text: n }));
    if (!m.key) {
      // the key it is written in, so Easy Transpose can move it; default = the key it was stored with (U7b's Edit
      // chart), else the song's key (stored as chart.key)
      keySel = h('select.chv-select', { 'aria-label': 'Chart is written in', 'data-testid': 'chart-written-in' });
      const cur = o.writtenIn || songKeyName(s);
      for (const minor of [false, true]) {
        for (let pc = 0; pc < 12; pc++) {
          const k = keyName(pc, minor);
          keySel.append(h('option', { value: k, text: k, selected: k === cur }));
        }
      }
      if (o.onWrittenIn) keySel.addEventListener('change', () => o.onWrittenIn(keySel.value));
      review.append(h('label.chv-field', {}, h('span', { text: 'No key in the chart. It is written in ' }), keySel));
    }
    if (askTempo) {
      tempoIn = h('input.chv-num', { type: 'number', min: 30, max: 300, step: 1, placeholder: '—',
        'aria-label': 'Tempo (BPM)', 'data-testid': 'chart-tempo' });
      review.append(h('label.chv-field', {}, h('span', { text: 'No tempo in the chart or the song. Tempo (sets the '
        + 'auto-scroll pace; optional): ' }), tempoIn));
    }
    showError(err);
    return { canSave: !err, label: 'Save chart' };
  }
  /** The key the chart is written in when it names none (the "written in" choice), else null. */
  const writtenIn = () => (keySel ? keySel.value : null);
  function save(src) {
    const s = song();
    if (!s || !result) return { done: false };
    if (store.get().settings.performLock) { // skeptic V4: Perform lock freezes library changes
      const msg = 'Perform is locked, so the chart was not saved. Unlock first.';
      showError(msg);
      return { done: false, error: msg };
    }
    if (result.kind === 'csv' && ctx.songListImport === false) return { done: false }; // as update() said
    if (result.kind === 'csv') {
      const p = csvPlaceholders(result.songs, store.songsInOrder().map((x) => x.name));
      let added = 0;
      for (const x of p.add) {
        const id = store.addSong(null, { name: x.name, setlistId: null });
        if (!id) break; // C-SHIP (chart-view O4): the library is full (the store's notice says so); stop here
        added += 1;
        if (x.notes) store.set(`songs.${id}.notes`, x.notes);
      }
      ctx.toast?.(`Added ${added} placeholder song${added === 1 ? '' : 's'} to the library.`, 'ok',
        { ms: 4000 });
      return { done: true };
    }
    const chart = { text: src, format: result.format };
    if (fileName) chart.name = fileName;
    if (keySel) chart.key = keySel.value;
    const r = store.setChart(songId, chart);
    if (!r.ok) {
      showError(r.error);
      return { done: false, error: r.error };
    }
    // D52 page (round 7): the full remote's store answers at once and the Mac later (r.wait, absent on the Mac): the
    // dialog stays open until the Mac's answer, and a refusal (invalid / too-large / failed) is shown here with the
    // text still there. D56: a Cancel at "Update it live?" keeps the dialog and its text, with nothing to say
    if (r.wait && typeof r.wait.then === 'function') {
      return { done: false, wait: r.wait.then((a) => {
        if (a && a.ok) return finish(s);
        if (a && a.cancelled) return { done: false, cancelled: true };
        const msg = (a && a.error) || 'The chart was not saved.';
        showError(msg);
        return { done: false, error: msg };
      }) };
    }
    return finish(s);
  }
  /** The rest of a save once the chart is the song's: the ticked offers, and the toast. */
  function finish(s) {
    const ticked = offerBoxes.filter((x) => x.box.checked).map((x) => x.offer);
    const writes = offerWrites(ticked, s);
    const t = tempoIn && tempoIn.value.trim() ? Math.round(Number(tempoIn.value)) : null;
    if (Number.isFinite(t) && t !== null) writes.push(['tempo', Math.max(30, Math.min(300, t))]);
    for (const [p, v] of writes) store.set(`songs.${songId}.${p}`, v);
    // skeptic UI6-U7b F4: a trial song (Song bank Try it, D17) is never saved; Back drops the chart, Keep it keeps it.
    // UI6-U7b O3: unless that bank song is already in the library: Keep it then plays the library copy as it is
    ctx.toast?.(!isTrialId(songId) ? 'Chart saved.' : trialKeepsLibraryCopy(ctx, songId)
      ? 'Chart set for this try only: this song is already in your library, and Keep it plays your copy as it is.'
      : 'Chart set for this try. Keep it to save it with the song.', 'ok', { ms: isTrialId(songId) ? 5000 : 2500 });
    return { done: true };
  }
  return {
    review, error, showError, update, save, writtenIn,
    get result() {
      return result;
    },
  };
}
