// The full remote page (D49; native/docs/lanes/REMOTE-FULL.md §4.1, §9 steps 5–7): boots the page core: the transport
// (transport.js), the mirror store (remote-store.js), the controller (remote-controller.js) and the engine stub
// (remote-engine.js), and mounts the shell (shell.js), the layouts (layout.js), the remote's own panels (panels.js)
// and its look (theme.js). The Mac's v6 views (views.js) are loaded and mounted on the same objects once the first
// snapshot is in, so the pairing card shows before ~100 view modules load.
// Served from the Mac at /full/ (index.html); every module comes from /v/<build>/… (the static route, §4.12).
// Plain ES modules for Safari / iOS 17.5+ (O3): no bundler, nothing past what Safari 17.5 parses and has
// (test/unit/remote/full-page.test.mjs checks the whole module graph).
import { createTransport, armQrCode } from './transport.js';
import { createRemoteStore } from './remote-store.js';
import { createRemoteController } from './remote-controller.js';
import { createRemoteEngine } from './remote-engine.js';
import { mountShell } from './shell.js';
import { mountLayout } from './layout.js';
import { mountPanels, NAME_KEY } from './panels.js';
import { followTheme } from './theme.js';
import { warmGraph, limiter, WARM_CONCURRENCY } from './preload.js';
import { VIEW_CSS } from './view-css.js';

/** The build's root (/v/<build>/) and its id (§4.12). */
const BASE = new URL('../../', import.meta.url).href;
const BUILD = (/\/v\/([^/]+)\//.exec(new URL(BASE).pathname) || [])[1] || '';
/** `?spy=1` (tests): record every controller / engine member a view reads that the remote lacks (§4.4). */
const SPY = new URLSearchParams(location.search).get('spy') === '1' ? new Set() : null;
/** Every file after the page core goes through this: a few sockets at a time (preload.js). */
const limit = limiter(WARM_CONCURRENCY);
const sameBuild = (u) => u.startsWith(BASE);

/** The pairing code from the QR link (`#p=123456`), taken out of the address bar (and history) at once. */
function codeFromHash() {
  const m = /(?:^#|&)p=(\d{6})(?:&|$)/.exec(location.hash || '');
  if (!m) return null;
  try {
    history.replaceState(null, '', location.pathname + location.search);
  } catch {
    location.hash = '';
  }
  return m[1];
}

let shell = null;
let layout = null;
let views = null;
let viewsPending = null;
const refuse = (error, what) => shell?.refused(error, what);
const engine = createRemoteEngine();
// the store and the controller reach the Mac through the transport (created below; they only call it later)
let transport = null;
const request = (msg) => transport.request(msg);
const tier = () => (transport && transport.state === 'live' ? transport.tier : null);
/**
 * D34 for a Control device in the views' own words (steps 6–7): the v6 Drone module's ON tile writes the current
 * song's `drone.mode` ('off' or a source); for Control that is the page command droneOff / droneOn (a set, never a
 * flip), which the Mac turns into the same write. Anything else stays refused.
 */
function controlWrite(path, value) {
  if (path !== `songs.${store.get().settings.currentSongId}.drone.mode`) return false;
  if (value === 'off') controller.droneOff();
  else controller.droneOn();
  return true;
}
const store = createRemoteStore({ request, tier, onRefuse: refuse, warn: (m) => console.warn(`[remote] ${m}`),
  controlWrite });
const controller = createRemoteController({ request, tier, store, onRefuse: refuse });

function onMessage(m) {
  switch (m.t) {
    case 'snap':
      store.applySnap(m);
      engine.setInstruments(m.inst);
      if (m.ctl) controller.onCtl(m.ctl);
      break;
    case 'patch': {
      const r = store.applyPatch(m);
      if (r !== 'ok') store.resync(); // a gap, an old feed (the Mac page reloaded) or no base yet
      break;
    }
    case 'ctl':
      if (store.checkSeq(m.seq) === 'gap') store.resync();
      controller.onCtl(m);
      break;
    case 'ev':
      controller.onEv(m);
      break;
    default:
      break;
  }
  shell?.render();
  if (store.seq !== null) loadViews();
}

/** Steps 6–7: the page reloads once when the views' modules would not load (round 6 S6-1's rule for boot.js). */
const VIEWS_RELOAD_KEY = 'worship-rig.remote.full.views-reloaded';
/**
 * The v6 views, once: after the first base (an empty mirror would show the empty-library card first). Their files
 * are warmed first (preload.js). A failed load reloads the page once (round 6: "a failed dynamic import after boot is
 * theirs to retry"; a second import() can't: Chromium keeps the failed module in the page's module map, measured in
 * test/phase2/remote-full), then the Device panel says so.
 */
function loadViews() {
  if (views || viewsPending) return;
  const entries = [new URL('./views.js', import.meta.url).href, ...VIEW_CSS.map(([href]) => new URL(href, BASE).href)];
  viewsPending = warmGraph(entries, { fetch: (...a) => globalThis.fetch(...a), limit, same: sameBuild })
    .then(() => import('./views.js')).then((mod) => mod.mountViews(shell.els, {
    store, controller, engine, tier,
    toast: (msg, kind, opts) => shell.toast(msg, kind, opts),
    openSettings: () => layout.select('settings'),
    onView: (name) => layout?.onView(name),
    spy: SPY,
    phone: layout.layout === 'phone',
  })).then((v) => {
    views = v;
    layout.attach(v);
    shell.render();
    try {
      sessionStorage.removeItem(VIEWS_RELOAD_KEY);
    } catch {
      /* storage blocked */
    }
  }, (err) => {
    console.warn('[remote] the views did not load', err);
    let reloaded = '1';
    try {
      reloaded = sessionStorage.getItem(VIEWS_RELOAD_KEY);
      if (!reloaded) sessionStorage.setItem(VIEWS_RELOAD_KEY, '1');
    } catch {
      reloaded = '1'; // storage blocked: never risk a loop
    }
    if (!reloaded) {
      location.reload();
      return;
    }
    viewsPending = null;
    shell.toast('The full page did not load completely (the Mac may be busy): the Device panel still works. '
      + 'Reload to try again.', 'warn', { ms: 10000 });
  });
}

/** This device's name (empty: the Mac names it from the User-Agent: iPhone, iPad, Mac…). */
const name = () => {
  try {
    return localStorage.getItem(NAME_KEY) || '';
  } catch {
    return '';
  }
};
transport = createTransport({
  wsUrl: () => `ws://${location.host}/ws`,
  WebSocket: globalThis.WebSocket,
  fetch: (...a) => globalThis.fetch(...a),
  name,
  // round 5 S5-2: after an edit failed offline / timed out, the next hello asks for a whole base (no `have`)
  have: () => (store.needsBase ? null : store.seq),
  onMessage,
});
const syncTier = () => {
  store.setTier(tier());
  controller.onTier();
  views?.onTier();
  layout?.onTier();
  shell?.render();
};
transport.addEventListener('welcome', syncTier);
transport.addEventListener('tier', syncTier);
transport.addEventListener('state', syncTier);

const code = codeFromHash();
shell = mountShell(document.getElementById('app'), { store, controller, transport, pairCode: code });
const panels = mountPanels({ shell, store, controller, transport, tier, build: BUILD });
layout = mountLayout({ shell, store, controller, tier, panels });
const theme = followTheme({ store, base: BASE, warn: (m) => console.warn(`[remote] ${m}`),
  fetch: (...a) => limit(() => globalThis.fetch(...a)), warm: (urls) => warmGraph(urls, {
    fetch: (...a) => globalThis.fetch(...a), limit, same: sameBuild }) });
// busv2-review S5 / Q3, round 5 S5-1: a code in the link pairs by itself only when this device has no pairing and
// was not removed or forgotten at the Mac, and only before its first welcome; else it is only offered (filled in)
armQrCode(transport, code);
transport.start();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') transport.reconnect();
  else store.flushOut();
});

// test and debug hook (as the Mac page's __rig)
globalThis.__remote = {
  store, controller, engine, transport, layout, panels, theme, spy: SPY,
  get shell() {
    return shell;
  },
  get views() {
    return views;
  },
  /** Resolves once the v6 views are mounted (tests). */
  viewsReady: () => viewsPending || Promise.resolve(null),
};
