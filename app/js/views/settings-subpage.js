// Settings subpages (SETTINGS2, 2.2; rigbuild/settings2/PLAN.md). A category can show one subpage in place of its
// own content: "‹ <Category>" and a title on top, the subpage below. Shared by every category:
//   dynamic   the category draws it when it opens (Settings › Plugins › <plugin>: open(cat, key, {title, render}))
//             and it is taken down when it closes;
//   static    an existing section moved into it once (define(cat, key, {title, el})): it stays in the DOM, hidden
//             while the category shows its list, so the v6 search still finds its rows (a hit opens it) and a
//             [data-section] inside it is a deep link to it.
// One level deep, one subpage at a time. Esc goes back one level: while a subpage is on show, <html> carries
// `data-settings-subpage`, the flag main.js and settings.js read (like data-gb-import) to leave Esc to escape() here.
// Leaving the category or closing Settings closes it; Back puts the focus back on what opened it.

/** The <html> attribute set while a subpage of the category on show is open (main.js / settings.js Esc stand down). */
export const SUBPAGE_FLAG = 'data-settings-subpage';

/**
 * @param {{h:Function, btn:Function, panels:Map<string,HTMLElement>, labelOf:(cat:string)=>string,
 *   isOpen:()=>boolean, current:()=>string|null, onChange?:(active:{cat:string,key:string}|null)=>void}} o
 *   panels: settings.js's category → tabpanel map (read when a subpage opens, so the v6 Settings' extra categories
 *   are there too); onChange: told after every open / close (the v6 Settings' crumb)
 * @returns {object} define / open / close / closeAll / go / provide / active / sync / escape / destroy
 */
export function createSubpages(o) {
  const { h, btn, panels } = o;
  const defs = new Map(); // `${cat} ${key}` → frame (static subpages)
  const providers = new Map(); // cat → (key) => boolean | Promise<boolean> (dynamic subpages by key: deep links)
  let active = null; // {cat, key, frame, dynamic, cleanup, from}
  const id = (cat, key) => `${cat} ${key}`;
  const changed = () => {
    sync();
    if (typeof o.onChange === 'function') o.onChange(active ? { cat: active.cat, key: active.key } : null);
  };

  function frame(cat, key, title) {
    const label = o.labelOf(cat);
    const back = btn(`‹ ${label}`, () => close({ focus: true }), { class: 'st-sub-back',
      'data-testid': 'settings-subpage-back', 'aria-label': `Back to ${label}` });
    const titleEl = h('h2.st-sub-title', { text: title, 'data-testid': 'settings-subpage-title' });
    const body = h('div.st-sub-body');
    const wrap = h('div.st-sub', { role: 'region', 'aria-label': title, 'data-sub': key,
      'data-testid': `settings-subpage-${cat}` }, h('div.st-sub-head', {}, back, titleEl), body);
    return { cat, key, wrap, body, back, titleEl };
  }
  const setTitle = (f, t) => {
    f.titleEl.textContent = t;
    f.wrap.setAttribute('aria-label', t);
  };

  /**
   * A static subpage: `el` moves into it now and stays there.
   * @param {string} cat
   * @param {string} key
   * @param {{title:string, el:HTMLElement, opener?:() => Element|null}} d  opener: the row that opens it (Back
   *   puts the focus there, whatever opened it: a deep link, a search hit)
   */
  function define(cat, key, d) {
    const panel = panels.get(cat);
    if (!panel) return null;
    const f = frame(cat, key, d.title);
    f.body.append(d.el);
    f.opener = typeof d.opener === 'function' ? d.opener : null;
    panel.append(f.wrap);
    defs.set(id(cat, key), f);
    return f.wrap;
  }

  /**
   * Show a subpage of `cat` (the category must be on show: settings.js shows it first).
   * @param {string} cat
   * @param {string} key
   * @param {{title?:string, render?:(body:HTMLElement)=>(void|Function), focus?:boolean,
   *   from?:Element|(() => Element|null)}} [d]
   *   render: a dynamic subpage's content (its return value runs when it closes); focus (default true): the focus
   *   goes to Back; from: what gets the focus back, or a function returning it (default: the focused element)
   * @returns {{body:HTMLElement, setTitle:(t:string)=>void}|null}
   */
  function open(cat, key, d = {}) {
    const panel = panels.get(cat);
    if (!panel) return null;
    const stat = defs.get(id(cat, key));
    if (!stat && typeof d.render !== 'function') return null;
    if (active && active.cat === cat && active.key === key && !d.render) return handle(active.frame);
    const from = d.from || (stat && stat.opener) || document.activeElement;
    close({ focus: false, quiet: true });
    const f = stat || frame(cat, key, d.title || key);
    if (!stat) panel.append(f.wrap);
    else if (d.title) setTitle(f, d.title);
    active = { cat, key, frame: f, dynamic: !stat, cleanup: null, from };
    panel.classList.add('st-in-sub');
    f.wrap.classList.add('on');
    if (!stat) {
      try {
        const c = d.render(f.body);
        if (typeof c === 'function') active.cleanup = c;
      } catch (err) {
        console.warn('[settings] a subpage failed to draw', err);
      }
    }
    const scroller = panel.parentElement;
    if (scroller) scroller.scrollTop = 0;
    if (d.focus !== false) f.back.focus({ preventScroll: true });
    changed();
    return handle(f);
  }
  const handle = (f) => ({ body: f.body, setTitle: (t) => setTitle(f, t) });

  /**
   * Back one level: the category's own content again.
   * @param {{focus?:boolean, quiet?:boolean}} [d] focus: back to what opened it (or the category's tab)
   * @returns {boolean} whether a subpage was open
   */
  function close(d = {}) {
    if (!active) return false;
    const a = active;
    active = null;
    if (a.cleanup) {
      try {
        a.cleanup();
      } catch (err) {
        console.warn('[settings] a subpage failed to close', err);
      }
    }
    a.frame.wrap.classList.remove('on');
    if (a.dynamic) a.frame.wrap.remove();
    panels.get(a.cat)?.classList.remove('st-in-sub');
    if (d.focus) {
      const from = typeof a.from === 'function' ? a.from() : a.from; // a getter: the opener may have been redrawn
      const back = from && from.isConnected && from.getClientRects().length ? from : null;
      (back || panels.get(a.cat))?.focus?.({ preventScroll: false });
    }
    if (!d.quiet) changed();
    return true;
  }

  /** Deep link: a static subpage, or the category's provider (a plugin's page by its id). */
  function go(cat, key) {
    if (defs.has(id(cat, key))) return !!open(cat, key, { focus: false });
    const p = providers.get(cat);
    return p ? p(key) : false;
  }

  /** The flag follows: set while Settings is open on the category whose subpage is on show. */
  function sync() {
    const on = !!(active && o.isOpen() && o.current() === active.cat);
    document.documentElement.toggleAttribute(SUBPAGE_FLAG, on);
  }

  /**
   * settings.js's Esc (window, capture): back one level unless something over Settings owns Esc.
   * @param {KeyboardEvent} e
   * @returns {boolean} handled
   */
  function escape(e) {
    const html = document.documentElement;
    if (e.key !== 'Escape' || e.metaKey || e.ctrlKey || e.altKey || !active || !o.isOpen()) return false;
    if (html.hasAttribute('data-hotkey-capture') || html.hasAttribute('data-gb-import')
      || html.hasAttribute('data-settings-search')) return false;
    e.preventDefault();
    e.stopImmediatePropagation(); // main.js / settings.js may run after this listener: this Esc was a Back
    close({ focus: true });
    return true;
  }

  return {
    define,
    open,
    close,
    closeAll: () => close({ focus: false }),
    go,
    /** @param {string} cat @param {(key:string)=>boolean|Promise<boolean>} fn */
    provide: (cat, fn) => providers.set(cat, fn),
    /** @returns {{cat:string, key:string, dynamic:boolean}|null} */
    active: () => (active ? { cat: active.cat, key: active.key, dynamic: active.dynamic } : null),
    /** The key of a static subpage holding `el`, or null. */
    keyOf: (el) => {
      const w = el instanceof Element ? el.closest('.st-sub') : null;
      return w && [...defs.values()].some((f) => f.wrap === w) ? w.dataset.sub : null;
    },
    sync,
    escape,
    destroy() {
      close({ focus: false, quiet: true });
      document.documentElement.removeAttribute(SUBPAGE_FLAG);
    },
  };
}
