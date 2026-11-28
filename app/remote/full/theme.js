// The full remote's look (D49; REMOTE-FULL §3.2 "Theme: local", §3.9 Look, §4.12): the device's own theme and
// colour-blind colours (R13: `theme` and `cvd` are this device's, never sent), drawn by the Mac's own theme files.
// Those name their fonts and textures from the app root (`url('/fonts/…')`, `url('/themes/…')`), which the static route
// never serves: everything lives under /v/<build>/ (§4.12, immutable). So the remote fetches the theme's stylesheet
// and puts it in a <style> with those URLs moved under the build (style-src 'unsafe-inline' allows it; the Mac's
// files are unchanged). The attributes are the ones main.js sets (shared/themes.js themeAttrs).
import { resolveThemeId, themeAttrs } from '../../js/shared/themes.js';

/**
 * Root-relative url()s in a stylesheet moved under `base` (the build's root, ending in '/').
 * @param {string} css
 * @param {string} base
 * @returns {string}
 */
export function rebaseCssUrls(css, base) {
  return String(css).replace(/url\(\s*(['"]?)\/(?!\/)/g, (m, q) => `url(${q}${base}`);
}

/**
 * The files a (rebased) theme stylesheet names: its fonts and images, as absolute URLs.
 * @param {string} css
 * @param {string} base
 * @returns {string[]}
 */
export function cssUrls(css, base) {
  const out = new Set();
  const re = /url\(\s*['"]?([^'")]+)['"]?\s*\)/g;
  let m;
  while ((m = re.exec(css))) if (m[1].startsWith('/')) out.add(new URL(m[1], base).href);
  return [...out];
}

/**
 * Follow the store's theme and cvd settings.
 * @param {{store:object, base:string, fetch?:Function, doc?:Document, warn?:Function,
 *   warm?:(urls:string[]) => Promise<*>}} o  warm: the theme's fonts and images into the cache first (preload.js)
 * @returns {{apply(id:string):Promise<string>, readonly current:string|null, destroy():void}}
 */
export function followTheme(o) {
  const doc = o.doc || document;
  const fetchFn = o.fetch || ((...a) => globalThis.fetch(...a));
  const warn = o.warn || (() => {});
  let current = null;
  let seq = 0;
  const cache = new Map(); // css path → rebased text
  function setAttrs(a) {
    const html = doc.documentElement;
    html.dataset.theme = a.html.theme;
    html.dataset.mode = a.html.mode;
    html.style.colorScheme = a.colorScheme;
    if (doc.body) {
      doc.body.dataset.theme = a.body.theme;
      doc.body.dataset.mode = a.body.mode;
    }
  }
  async function apply(id) {
    const tid = resolveThemeId(id);
    const a = themeAttrs(tid);
    const my = ++seq;
    current = tid;
    let style = doc.getElementById('theme-css');
    if (!a.css) {
      style?.remove();
      setAttrs(a);
      return tid;
    }
    if (style && style.dataset.css === a.css) {
      setAttrs(a); // the same file (Daylight Stage ↔ Day): attributes only
      return tid;
    }
    let text = cache.get(a.css);
    if (text === undefined) {
      try {
        const r = await fetchFn(new URL(a.css.slice(1), o.base).href, { cache: 'force-cache' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        text = rebaseCssUrls(await r.text(), new URL(o.base).pathname);
        cache.set(a.css, text);
        if (o.warm) await o.warm(cssUrls(text, o.base));
      } catch (err) {
        warn(`theme ${tid} did not load: ${err && err.message}`);
        return current;
      }
    }
    if (my !== seq) return current;
    if (!style) {
      style = doc.createElement('style');
      style.id = 'theme-css';
      doc.head.append(style); // last: themes win on source order (themes/boot.js)
    }
    style.textContent = text;
    style.dataset.css = a.css;
    setAttrs(a);
    return tid;
  }
  let shownCvd = null;
  function applyCvd(v) {
    const want = v === 'rg' || v === 'by' ? v : null;
    if (want === shownCvd) return;
    const cl = doc.documentElement.classList;
    cl.remove('cvd-rg', 'cvd-by');
    if (want) cl.add(`cvd-${want}`);
    shownCvd = want;
  }
  const onState = (st) => {
    const tid = resolveThemeId(st.settings.theme);
    if (tid !== current) apply(tid);
    applyCvd(st.settings.cvd);
  };
  const off = o.store.subscribe(onState);
  onState(o.store.get());
  return {
    apply,
    get current() {
      return current;
    },
    destroy: () => off(),
  };
}
