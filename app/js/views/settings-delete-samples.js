// Settings › Sounds & Samples › "Delete sounds…" (lane DELSOUNDS; Ryan 2026-12-02: "option to selectively delete
// sounds"). The Mac app and the Windows app only (there the Recycle Bin, src/files/app_files.cpp): mounted when window.rig has deletableSamples and trashUserSamples (the native shell's
// 50-samples.js, macOS; RigSamples.swift → rig_hostkit sample_delete.h). Electron and Chrome have no such members, so
// there is no button there (Electron retires with 2.0, D59); the phones never load Settings and can't call either
// (R9; remote-ops.js MAC_ONLY_HELPERS).
// Flow: a list of the sounds the user added (My Samples; built-in sounds are never listed: they have no `user:` id and
// live outside the My Samples folders) with a search box and checkboxes → Delete… → a confirm step naming, for each
// sound, the songs that use it (shared/sample-usage.js) → Move to Trash → the existing Rescan (settings.js
// rescanSamples: the shell's scan, the engine's reloadManifests, the pickers and the remote follow) → the list again.
// Songs are never edited: a slot on a deleted sound shows "(not available)" until another is picked. Favorites
// (settings.favoriteInstruments) keep the old id harmlessly.
// A sound that can only go with the rest of its pack (its files share the pack's folder) ticks and unticks with its
// pack mates (unticking any of them unticks it too); one the app can't delete at all (`blocked`) can't be ticked and says why.
// While the panel is open it sets data-gb-import on <html>: the flag main.js, settings.js and the v6 Settings read as
// "a panel over Settings owns Esc" (the GarageBand import's), so Esc closes this panel only.
// Focus (skeptic S3): opening moves it into the panel (Close while loading, then the search box); every redraw puts
// it back on the same control (by data-testid), else on the step's first one (Back on the confirm step); Tab and
// Shift+Tab wrap inside the card, as in the GarageBand panel.
import { songsUsing, bankSongsUsing, usageText } from '../shared/sample-usage.js';
import { os } from '../shared/platform.js';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The text of the result line after a delete. */
export function resultText(r) {
  if (!r || r.error) return `Nothing was deleted: ${(r && r.error) || 'no answer'}.`;
  const trashed = Array.isArray(r.trashed) ? r.trashed : [];
  // "list": the sound's files were already gone, only its entry left its pack's list (skeptic N3)
  const listed = trashed.filter((x) => x && x.what === 'list').length;
  const done = trashed.length - listed;
  const refused = Array.isArray(r.refused) ? r.refused.length : 0;
  const parts = [];
  if (done) parts.push(`Moved ${plural(done, 'sound')} to ${os('the Trash')}.`);
  if (listed) parts.push(`Removed ${plural(listed, 'sound')} whose files were already gone from the list.`);
  if (refused) parts.push(`${plural(refused, 'sound')} could not be deleted.`);
  if (!done && !listed && !refused) parts.push('Nothing was deleted.');
  return parts.join(' ');
}

/**
 * @param {{rig: object, h: Function, btn: Function, store: object, rescan: () => Promise<any>, host: HTMLElement,
 *   toast?: Function, bankSongs?: () => object[]}} d  bankSongs: controller.bankSongs (the Song bank songs not in
 *   the library)
 * @returns {{button: HTMLElement, open: Function, close: Function, destroy: Function}}
 */
export function mountDeleteSamples(d) {
  const { rig, h, btn, store, rescan, host } = d;
  const toast = typeof d.toast === 'function' ? d.toast : () => {};
  const bankSongs = () => {
    try {
      return typeof d.bankSongs === 'function' ? d.bankSongs() || [] : [];
    } catch {
      return [];
    }
  };
  let isOpen = false;
  let view = 'list'; // loading | list | confirm | working | error
  let list = null; // rig.deletableSamples() answer
  let loadError = '';
  let selected = new Set();
  let filter = '';
  let result = null; // the last trashUserSamples answer
  let prevFocus = null;
  let ownsFlag = false;

  const button = btn('Delete sounds…', () => open(), { class: 'st-del-open', 'data-testid': 'del-open',
    title: os('Move sounds you added to the Trash') });
  const titleId = 'st-del-title';
  const closeX = btn('Close', () => close(), { class: 'st-del-close', 'data-testid': 'del-close',
    'aria-label': 'Close Delete sounds' });
  const body = h('div.st-del-body', { 'data-testid': 'del-body' });
  const foot = h('div.st-del-foot.st-inline');
  const card = h('div.st-del-card', { tabindex: '-1' },
    h('header.st-del-head', {}, h('h2.st-del-title', { id: titleId, text: 'Delete sounds' }), closeX),
    h('p.st-hint', { text: os('Only sounds you added (My Samples). Built-in sounds can’t be deleted. Deleted sounds go to '
      + 'the Trash, so you can put them back.') }),
    body,
    foot);
  const panel = h('div.st-del', { role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId,
    'data-testid': 'del-dialog', hidden: true }, card);
  host.append(panel);

  const onKey = (e) => {
    if (!isOpen || e.key !== 'Escape') return;
    e.preventDefault();
    if (view === 'confirm') {
      view = 'list';
      render('del-next');
    } else if (view !== 'working') close();
  };
  window.addEventListener('keydown', onKey);
  card.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    e.stopPropagation(); // Settings' own Tab trap would send focus behind the panel
    const f = [...card.querySelectorAll('button:not([disabled]),input:not([disabled])')]
      .filter((x) => x.offsetParent !== null);
    if (!f.length) {
      e.preventDefault(); // "Moving to the Trash…": nothing to reach, and nothing behind the panel either
      return;
    }
    if (e.shiftKey && document.activeElement === f[0]) {
      e.preventDefault();
      f[f.length - 1].focus();
    } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
      e.preventDefault();
      f[0].focus();
    }
  });

  const sounds = () => (list && Array.isArray(list.instruments) ? list.instruments : []);
  const byId = () => new Map(sounds().map((s) => [s.id, s]));
  const packOf = (slug) => (list && Array.isArray(list.packs) ? list.packs.find((p) => p.slug === slug) : null);
  /** The pack mates a sound goes with (itself when it can go alone). */
  const groupOf = (s) => (s.alone ? [s] : sounds().filter((x) => x.pack === s.pack && !x.blocked));

  async function load() {
    view = 'loading';
    render();
    let r;
    try {
      r = await rig.deletableSamples();
    } catch (err) {
      r = { error: String((err && err.message) || err) };
    }
    if (!isOpen) return;
    if (!r || r.error || !Array.isArray(r.instruments)) {
      loadError = (r && r.error) || 'no answer';
      view = 'error';
    } else {
      list = r;
      const have = byId();
      selected = new Set([...selected].filter((id) => have.has(id) && !have.get(id).blocked));
      view = 'list';
    }
    render(view === 'list' ? 'del-filter' : null);
  }

  function open() {
    if (isOpen) return;
    isOpen = true;
    prevFocus = document.activeElement;
    panel.hidden = false;
    const html = document.documentElement;
    ownsFlag = !html.hasAttribute('data-gb-import');
    if (ownsFlag) html.setAttribute('data-gb-import', '');
    selected = new Set();
    filter = '';
    result = null;
    load(); // renders the loading step (focus: Close), then the list (focus: the search box)
  }

  function close() {
    if (!isOpen || view === 'working') return;
    isOpen = false;
    panel.hidden = true;
    if (ownsFlag) document.documentElement.removeAttribute('data-gb-import');
    ownsFlag = false;
    if (prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected) prevFocus.focus();
    else button.focus();
  }

  function toggle(s, on) {
    for (const x of groupOf(s)) {
      if (on) selected.add(x.id);
      else selected.delete(x.id);
    }
    // N6: a sound that goes only with its whole pack can't stay ticked without this one: Move to Trash would refuse it
    if (!on) for (const x of sounds()) if (x.pack === s.pack && !x.alone) selected.delete(x.id);
    render();
  }

  function row(s) {
    const box = h('input', { type: 'checkbox', 'data-testid': `del-pick-${s.id}`, disabled: !!s.blocked });
    box.checked = selected.has(s.id);
    box.addEventListener('change', () => toggle(s, box.checked));
    const p = packOf(s.pack);
    const mates = sounds().filter((x) => x.pack === s.pack).length;
    let flag = '';
    if (s.blocked) flag = `Can’t be deleted here: ${s.blocked}.`;
    else if (!s.alone && mates > 1) flag = `Goes with the whole pack “${s.pack}” (${plural(mates, 'sound')}).`;
    else if (s.missing) flag = 'Its files are already gone: only its entry leaves the pack’s list.';
    const meta = p && p.count > 1 ? `In the pack “${s.pack}”` : `Pack “${s.pack}”`;
    return h('label.st-del-item.st-del-row', { class: s.blocked ? 'off' : null, 'data-id': s.id },
      box,
      h('span.st-del-name', { text: s.name || s.id }),
      h('span.st-del-meta', { text: meta }),
      flag ? h('span.st-del-flag', { 'data-flag': s.blocked ? 'blocked' : s.missing ? 'gone' : 'pack', text: flag })
        : null);
  }

  function renderList() {
    const all = sounds();
    if (!all.length) {
      body.replaceChildren(h('p.st-del-summary', { 'data-testid': 'del-empty', text: 'No added sounds to delete.' }),
        result ? h('p.st-hint', { 'data-testid': 'del-result', text: resultText(result) }) : null);
      foot.replaceChildren(btn('Close', () => close(), { 'data-testid': 'del-done' }));
      return;
    }
    const q = filter.trim().toLowerCase();
    const shown = q ? all.filter((s) => `${s.name} ${s.pack} ${s.id}`.toLowerCase().includes(q)) : all;
    const search = h('input.st-del-filter', { type: 'search', placeholder: 'Search your sounds',
      'aria-label': 'Search your sounds', 'data-testid': 'del-filter', value: filter });
    search.addEventListener('input', () => {
      filter = search.value;
      render('del-filter');
    });
    const n = selected.size;
    const kids = [
      h('p.st-del-summary', { 'data-testid': 'del-summary',
        text: n ? `${plural(n, 'sound')} ticked.` : 'Tick the sounds you want to delete.' }),
    ];
    if (result) {
      kids.push(h('p.st-hint', { 'data-testid': 'del-result', text: resultText(result) }));
      for (const x of result.refused || []) {
        kids.push(h('p.st-hint.st-del-refused', { text: `${(byId().get(x.id) || {}).name || x.id}: ${x.why}.` }));
      }
    }
    kids.push(search, h('div.st-del-list', { 'data-testid': 'del-list' }, ...shown.map(row)));
    body.replaceChildren(...kids);
    foot.replaceChildren(
      btn('Delete…', () => {
        view = 'confirm';
        render('del-back');
      }, { 'data-testid': 'del-next', disabled: !n }),
      btn('Cancel', () => close(), { 'data-testid': 'del-cancel' }));
  }

  function renderConfirm() {
    const have = byId();
    const ids = [...selected].filter((id) => have.has(id));
    const usage = songsUsing(store.get(), ids);
    const banked = bankSongsUsing(bankSongs(), ids);
    const used = ids.filter((id) => usage.get(id).length || banked.get(id).length).length;
    const packs = new Map();
    for (const id of ids) packs.set(have.get(id).pack, [...(packs.get(have.get(id).pack) || []), id]);
    const wholePacks = [...packs].filter(([slug, of]) => {
      const p = packOf(slug);
      return p && p.whole && of.length === p.count && p.entries === p.count;
    }).map(([slug]) => slug);
    body.replaceChildren(
      h('p.st-del-summary', { 'data-testid': 'del-ask', text: `Move ${plural(ids.length, 'sound')} to ${os('the Trash')}?` }),
      h('div.st-del-list', { 'data-testid': 'del-usage' }, ...ids.map((id) => {
        const s = have.get(id);
        const songs = usage.get(id);
        const bank = banked.get(id);
        return h('div.st-del-prow.st-del-use', { 'data-id': id,
          'data-used': songs.length || bank.length ? 'yes' : 'no' },
          h('span.st-del-name', { text: s.name || id }),
          h('span.st-del-meta', { 'data-testid': `del-used-${id}`, text: usageText(songs, 3, bank) }));
      })),
      used
        ? h('p.st-hint.st-del-warn', { 'data-testid': 'del-warn', text: `${plural(used, 'sound')} ${used === 1 ? 'is'
          : 'are'} used in songs. Those songs aren’t changed: their slots show “(not available)” until you pick `
          + 'another sound.' })
        : null,
      wholePacks.length
        ? h('p.st-hint', { 'data-testid': 'del-packs', text: `Also removes the pack folder${wholePacks.length === 1
          ? '' : 's'} ${wholePacks.map((x) => `“${x}”`).join(', ')}.` })
        : null,
      h('p.st-hint', { text: os('To undo: put the files back from the Trash (Finder › Trash › Put Back), then press '
        + 'Rescan.') }));
    foot.replaceChildren(
      btn(os('Move to Trash'), () => run(ids), { 'data-testid': 'del-confirm', class: 'danger' }),
      btn('Back', () => {
        view = 'list';
        render('del-next');
      }, { 'data-testid': 'del-back' }));
  }

  async function run(ids) {
    view = 'working';
    render();
    let r;
    try {
      r = await rig.trashUserSamples(ids);
    } catch (err) {
      r = { error: String((err && err.message) || err) };
    }
    result = r && typeof r === 'object' ? r : { error: 'no answer' };
    const done = Array.isArray(result.trashed) ? result.trashed.length : 0;
    if (done) {
      // the existing Rescan: the shell's scan and manifest, the engine's instrument list, the pickers, the remote
      try {
        await rescan();
      } catch (err) {
        console.warn('[settings] rescan after delete', err);
      }
    }
    toast(resultText(result), result.error || (result.refused && result.refused.length) ? 'warn' : 'info');
    selected = new Set();
    if (!isOpen) return;
    await load();
  }

  /** The data-testid of the focused control when it is in the card (redraws replace it), else null. */
  function focusedKey() {
    const a = document.activeElement;
    return a && a !== card && card.contains(a) && a.dataset ? a.dataset.testid || null : null;
  }
  /** Each step's first control, where focus goes when the one it was on is gone. */
  const FIRST = {
    loading: ['del-close'], error: ['del-retry'], working: [], confirm: ['del-back'],
    list: ['del-filter', 'del-done', 'del-next'],
  };
  /** Focus `key` (or the step's first control, else the card) after a redraw; a search box keeps its caret at the
   *  end. */
  function place(key) {
    const find = (k) => (k ? card.querySelector(`[data-testid="${CSS.escape(k)}"]`) : null);
    const usable = (el) => !!el && !el.disabled && !el.closest('[hidden]');
    const el = [key, ...(FIRST[view] || [])].map(find).find(usable) || card;
    if (document.activeElement !== el) el.focus();
    if (el.type === 'search') el.setSelectionRange(el.value.length, el.value.length);
  }

  /** Redraw the step; focus stays on the same control (`want`: another one, e.g. Back on the confirm step). */
  function render(want) {
    if (!isOpen) return;
    const had = focusedKey();
    draw();
    place(want || had);
  }

  function draw() {
    if (view === 'loading') {
      body.replaceChildren(h('p.st-del-summary', { 'data-testid': 'del-loading', text: 'Looking for your sounds…' }));
      foot.replaceChildren(btn('Cancel', () => close(), { 'data-testid': 'del-cancel' }));
    } else if (view === 'error') {
      body.replaceChildren(h('p.st-del-summary', { 'data-testid': 'del-error',
        text: `Your sounds could not be listed: ${loadError}.` }));
      foot.replaceChildren(btn('Try again', () => load(), { 'data-testid': 'del-retry' }),
        btn('Close', () => close(), { 'data-testid': 'del-cancel' }));
    } else if (view === 'working') {
      body.replaceChildren(h('p.st-del-summary', { 'data-testid': 'del-working', text: os('Moving to the Trash…') }));
      foot.replaceChildren();
    } else if (view === 'confirm') renderConfirm();
    else renderList();
  }

  return {
    button,
    open,
    close,
    get isOpen() { return isOpen; },
    destroy() {
      window.removeEventListener('keydown', onKey);
      if (ownsFlag) document.documentElement.removeAttribute('data-gb-import');
      panel.remove();
    },
  };
}
