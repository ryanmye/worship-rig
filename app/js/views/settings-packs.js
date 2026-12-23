// PACKS (Rig 2.9, D100): Settings › Sounds & Samples › My Samples › "More sounds": sampled instruments to download, a row per
// pack: its name, one line, its size (or a choice of sizes), Get; its bar while it loads; then Installed, with Remove.
// Mac app only (rig.plugins.catalog): the iPad app, Chrome and the phones show nothing. The words are shared/sound-packs.js,
// the work is Swift's (RigPluginCatalogHost, RigPluginPacks: a pack is a signed plugin without code, D96, D100). Nothing here
// goes to the network but Get: the list is the catalogue as the daily check read it.
import { h } from './components/util.js';
import { segmented } from './components/buttons.js';
import { packRows, packState, packBarText, firstSize } from '../shared/sound-packs.js';
import { sizeText } from '../shared/plugin-sheet.js';
import { os } from '../shared/platform.js';
import { cleanPluginText } from '../shared/plugin-text.js';
import { songsUsing, usageText } from '../shared/sample-usage.js';

/**
 * @param {object} d
 * @param {object} d.plugins window.rig.plugins
 * @param {Function} d.btn settings.js's button
 * @param {() => object} d.library store.get()
 * @param {() => void} [d.onSamples] My Samples changed
 * @returns {{el:HTMLElement, shown:() => void, hidden:() => void, destroy:() => void, refresh:() => Promise<void>}}
 */
export function mountPacks(d) {
  const { plugins: api, btn } = d;
  const listEl = h('div.st-pl-list', { role: 'list', 'aria-label': 'More sounds' });
  const status = h('p.st-hint.st-pl-status', { role: 'status', 'aria-live': 'polite', 'data-testid': 'packs-status' });
  const el = h('div.st-more-sounds', { hidden: true, 'data-testid': 'more-sounds' }, h('h3.st-h3', { text: 'More sounds' }), listEl, status);
  const bars = new Map(); // id → {got, total}: on its way
  const pressed = new Set(); // Get was pressed, and no list since says how it goes
  const chosen = new Map(); // group → id, once the user picked a size
  const segs = new Map(); // group → its segmented control
  let rows = [];
  let asking = null; // {id, name, text}: Remove was pressed
  let destroyed = false;
  let on = false;
  const say = (t) => { status.textContent = t; };
  const errText = (r) => cleanPluginText((r && r.error) || 'no answer', 200);
  const nameOf = (row, s) => (s.label ? `${row.name} (${s.label})` : row.name);

  // ---- data: one read at a time; who waits sees a list asked for after they did (as settings-plugins.js refresh)
  let reading = null;
  let next = null;
  function refresh() {
    if (!reading) {
      reading = read().finally(() => { reading = null; });
      return reading;
    }
    const again = () => {
      next = null;
      return refresh();
    };
    next ||= reading.then(again, again);
    return next;
  }
  async function read() {
    if (destroyed) return;
    let c;
    let l;
    try {
      [c, l] = await Promise.all([api.catalog(false), api.list()]);
    } catch (err) {
      console.warn('[settings] more sounds', err);
      return;
    }
    if (destroyed) return;
    const was = rows;
    rows = packRows(c && c.packs, l && l.plugins);
    for (const row of rows) {
      for (const s of row.sizes) {
        const pack = s.plugin?.soundPack;
        const before = was.flatMap((r) => r.sizes).find((x) => x.id === s.id)?.plugin?.soundPack?.state;
        if (pack?.state === 'getting') {
          const b = bars.get(s.id);
          bars.set(s.id, { got: Math.max(b?.got || 0, Number(pack.got) || 0), total: Number(pack.total) || b?.total || s.size });
        } else if (c?.installing?.includes?.(s.id)) { // its small package first (Settings was closed and opened meanwhile)
          if (!bars.has(s.id)) bars.set(s.id, { got: 0, total: s.size });
        } else {
          if (!pressed.has(s.id)) bars.delete(s.id);
          if (before === 'getting' && pack?.state === 'ready') {
            say(`${nameOf(row, s)} is in the instrument list, under My Samples.`);
            d.onSamples?.();
          }
        }
      }
    }
    render();
  }

  // ---- what the buttons do
  async function get(row, s, how) {
    if (bars.has(s.id)) return;
    say('');
    bars.set(s.id, { got: 0, total: s.size });
    pressed.add(s.id);
    render();
    let r;
    try {
      r = how === 'install' ? await api.installAvailable(s.id) : await api.getSounds(s.id);
    } catch (err) {
      r = { ok: false, error: String((err && err.message) || err) };
    }
    pressed.delete(s.id);
    if (destroyed) return;
    if ((!r || !r.ok) && r?.error !== 'cancelled') say(`${nameOf(row, s)} didn’t come: ${errText(r)}.`);
    await refresh();
  }
  async function askRemove(row, s) {
    const r = await Promise.resolve(api.soundIds(s.id)).catch(() => null);
    if (destroyed) return;
    const refs = (Array.isArray(r?.ids) ? r.ids : []).map((x) => `user:${x}`);
    const songs = [...new Map([...songsUsing(d.library(), refs).values()].flat().map((x) => [x.id, x])).values()];
    asking = { id: s.id, text: r?.known === false
      ? 'The folder in My Samples isn’t as it came, so it stays there. It only leaves this list.'
      : `${sizeText(s.plugin?.soundPack?.bytes || s.size)} go to ${os('the Trash')}. ${usageText(songs)}`
        + `${songs.length ? ' Without it those places are silent.' : ''}` };
    render();
    listEl.querySelector('[data-testid="pack-remove-yes"]')?.focus();
  }
  async function remove(row, s) {
    asking = null;
    render();
    const r = await Promise.resolve(api.remove(s.id, true)).catch((err) => ({ ok: false, error: String(err?.message || err) }));
    if (destroyed) return;
    say(!r?.ok ? `Not removed: ${errText(r)}.` : r.soundsStayed ? `Its folder stays in My Samples: ${cleanPluginText(r.soundsStayed, 200)}.`
      : `${nameOf(row, s)} is in ${os('the Trash')}.`);
    await refresh();
    d.onSamples?.();
  }

  // ---- drawing
  function barOf(s) {
    const b = bars.get(s.id) || { got: 0, total: s.size };
    return h('div.st-pl-bar', { 'data-testid': `pack-bar-${s.id}` },
      h('span.st-pl-bar-t', { text: packBarText(b.got, b.total) }),
      h('progress.st-update-progress', { max: 1, value: b.total > 0 ? Math.min(1, b.got / b.total) : 0, 'aria-label': 'Download' }),
      btn('Cancel', () => api.cancelDownload(s.id), { 'data-testid': `pack-cancel-${s.id}` }));
  }
  function rowOf(row) {
    const s = row.sizes.find((x) => x.id === chosen.get(row.group)) || row.sizes.find((x) => bars.has(x.id)) || firstSize(row);
    const st = packState(s, bars.has(s.id));
    let pick = null;
    if (row.sizes.length > 1) {
      let seg = segs.get(row.group);
      if (!seg) {
        seg = segmented({ label: `Size of ${row.name}`, value: s.id, options: row.sizes.map((x) => ({ value: x.id, label: `${x.label} · ${sizeText(x.size)}` })),
          onChange: (id) => {
            chosen.set(row.group, id);
            asking = null;
            render();
          } });
        segs.set(row.group, seg);
      }
      seg.set?.(s.id);
      pick = seg.el;
    }
    const p = st.remove && s.plugin;
    const sure = asking?.id === s.id;
    const getBtn = () => btn(st.get, () => get(row, s, st.how), { class: st.kind === 'installed' ? null : 'st-pl-primary',
      'data-testid': `pack-get-${s.id}`, 'aria-label': `${st.get}: ${nameOf(row, s)}, ${sizeText(s.size)}` });
    return h('div.st-pl-row.st-pack', { role: 'listitem', 'data-id': s.id, 'data-state': st.kind, 'data-testid': `pack-${row.group}` },
      h('div.st-pack-top', {},
        h('div.st-pl-offer-main', {},
          h('span.st-pl-name', { text: row.name }),
          row.text ? h('div.st-pl-desc', { text: row.text }) : null,
          p ? h('div.st-hint', { 'data-testid': 'pack-by', text: `${cleanPluginText(p.author, 100)} · ${cleanPluginText(p.license, 60)}` }) : null),
        pick || (st.kind === 'getting' ? null : h('span.st-pack-size', { text: sizeText(s.size) })),
        st.kind === 'get' ? getBtn() : null),
      st.kind === 'get' ? null : st.kind === 'getting' ? barOf(s) : sure ? h('div.st-pack-do', {},
        h('span.st-pack-say', { 'data-testid': 'pack-ask', text: asking.text }),
        btn('Remove', () => remove(row, s), { class: 'danger', 'data-testid': 'pack-remove-yes' }),
        btn('Cancel', () => {
          asking = null;
          render();
          listEl.querySelector(`[data-testid="pack-remove-${CSS.escape(s.id)}"]`)?.focus();
        }, { 'data-testid': 'pack-remove-no' }))
        : h('div.st-pack-do', {},
          st.text ? h(st.bad ? 'span.st-pack-say.st-pl-error' : 'span.st-pack-say', { 'data-testid': 'pack-say', text: st.text }) : null,
          st.get ? getBtn() : null,
          st.replace ? btn('Replace it', async () => {
            const r = await api.replaceSounds(s.id);
            if (!r?.ok) say(`Not replaced: ${errText(r)}.`);
            await refresh();
          }, { 'data-testid': `pack-replace-${s.id}` }) : null,
          st.remove ? btn('Remove…', () => askRemove(row, s), { 'data-testid': `pack-remove-${s.id}`,
            'aria-label': `Remove ${nameOf(row, s)}` }) : null));
  }
  function render() {
    if (destroyed) return;
    const at = listEl.contains(document.activeElement) ? document.activeElement.dataset.testid : null;
    listEl.replaceChildren(...rows.map(rowOf));
    el.hidden = !rows.length;
    if (at) listEl.querySelector(`[data-testid="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
  }

  const offChange = api.onChange(() => { if (on) refresh(); });
  const offBar = api.onProgress((p) => {
    if (destroyed || !p || !rows.some((r) => r.sizes.some((s) => s.id === p.id)) || p.over === true) return;
    bars.set(p.id, { got: Number(p.got) || 0, total: Number(p.total) || 0 });
    const box = listEl.querySelector(`[data-testid="pack-bar-${CSS.escape(p.id)}"]`);
    if (!box) return render();
    const b = bars.get(p.id); // in place: Cancel keeps its focus and its press
    box.querySelector('.st-pl-bar-t').textContent = packBarText(b.got, b.total);
    box.querySelector('progress').value = b.total > 0 ? Math.min(1, b.got / b.total) : 0;
    return undefined;
  });
  const watch = (yes) => {
    if (on === yes) return;
    on = yes;
    Promise.resolve(api.watch(yes, 'packs')).catch(() => {});
  };
  return {
    el,
    refresh,
    shown() {
      watch(true);
      refresh();
    },
    hidden() {
      asking = null;
      watch(false);
    },
    destroy() {
      watch(false);
      destroyed = true;
      offChange();
      offBar();
      for (const s of segs.values()) s.destroy?.();
    },
  };
}
