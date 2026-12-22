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
import { createMeterFeed } from './meters.js';
import { mountShell } from './shell.js';
import { mountLayout } from './layout.js';
import { mountPanels, NAME_KEY } from './panels.js';
import { followTheme } from './theme.js';
import { warmGraph, limiter, WARM_CONCURRENCY, WARMED } from './preload.js';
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
const refuse = (error, what, detail) => shell?.refused(error, what, detail);
// the store and the controller reach the Mac through the transport (created below; they only call it later)
let transport = null;
const request = (msg) => transport.request(msg);
const tier = () => (transport && transport.state === 'live' ? transport.tier : null);
// §9 step 9: the meter + spectrum feed; what the views read is what this device subscribes to
const meters = createMeterFeed({
  send: (msg) => transport && transport.state === 'live' && transport.send(msg),
  tier,
  visible: () => (views && views.meters ? views.meters.visible() : { level: false, meter: false }),
  hidden: () => document.visibilityState === 'hidden',
  wake: () => views?.meters?.wake(),
});
const engine = createRemoteEngine({ meters });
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
/**
 * Views review S7: a batch of heavy helpers (a CSV song list's one addSong per row) as the Mac takes them, ≤ 2 a
 * second: the import's own "Added n" is only the mirror's word, this is the Mac's.
 */
function onProgress(p) {
  if (!shell) return;
  if (!p.finished) {
    shell.toast(`Adding on the Mac: ${p.done} of ${p.total}…`, 'info', { ms: 20000 });
  } else if (p.refused) {
    shell.toast(`The Mac took ${p.done} of ${p.total}; it refused ${p.refused}.`, 'warn', { ms: 8000 });
  } else shell.toast(`Done on the Mac: ${p.done} of ${p.total}.`, 'ok', { ms: 4000 });
}
/**
 * D56: is this the song on the Mac's screen now? The ctl's status (the song playing, whose chart Perform shows) or
 * its song states; before any ctl, no (the Mac still asks back with `need-confirm` if it is).
 */
function showing(songId) {
  const c = controller && controller.ctl;
  if (!c || typeof songId !== 'string') return false;
  if (c.status && c.status.songId === songId) return true;
  return !!c.songs && Object.entries(c.songs)
    .some(([k, v]) => k.startsWith(`${songId}@`) && v && v.state === 'playing');
}
const store = createRemoteStore({ request, tier, onRefuse: refuse, warn: (m) => console.warn(`[remote] ${m}`),
  controlWrite, onProgress, showing, confirmLive: () => (shell ? shell.confirmLive() : false),
  macLocked: () => (controller.ctl ? !!(controller.ctl.locked || controller.ctl.screenLocked) : null) });
const controller = createRemoteController({ request, tier, store, onRefuse: refuse, meters });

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
      // switch-on A S2: a ctl of another feed (the Mac page reloaded) asks for a whole base too
      if (store.checkEpoch(m.epoch) === 'gap' || store.checkSeq(m.seq) === 'gap') store.resync();
      controller.onCtl(m);
      break;
    case 'ev':
      controller.onEv(m);
      break;
    case 'm': // §9 step 9: levels (and, for full access, the spectrum); no render, the meters draw themselves
      meters.onMeters(m);
      return;
    case 'plugins': // PHONECARD (D92): a plugin plays, or this phone has its card open
      withPlugins((p) => p.message(m));
      break;
    case 'requests': // D52: the requests a full-access phone may answer (sent again whenever the list changes)
      shell?.setRequests(m.list);
      break;
    default:
      break;
  }
  shell?.render();
  if (store.seq !== null) loadViews();
}

/**
 * Views review S5: the Mac runs another build than this page (the app was updated while the phone stayed on the
 * page): every lazy file of ours is a 404 under /v/<our build>/, and the bus may have moved on. The page reloads once
 * per build (sessionStorage holds the build it reloaded from), then only says so. Signals: `welcome.build` (when the
 * Mac sends it) differs from ours; else a HEAD of our own boot.js answers 404 at a welcome or an unpaired state; a
 * warm-up 404.
 */
const BUILD_RELOAD_KEY = 'worship-rig.remote.full.build-reloaded';
let buildNoted = false;
function buildChanged() {
  let from = BUILD;
  try {
    from = sessionStorage.getItem(BUILD_RELOAD_KEY);
    if (from !== BUILD) sessionStorage.setItem(BUILD_RELOAD_KEY, BUILD);
  } catch {
    from = BUILD; // storage blocked: never risk a loop
  }
  if (from !== BUILD) {
    store.flushOut();
    location.reload();
    return;
  }
  if (buildNoted) return;
  buildNoted = true;
  shell?.toast('The Mac was updated: reload this page.', 'warn', { ms: 30000 });
}
let probeAt = -Infinity;
let probeLater = null;
// D52 lane (a flaky e2e): a HEAD sent while the Mac was down (it went "unpaired: remote-off" and restarts with another
// build) failed, and nothing asked again; a failed HEAD now asks again, 1 a second, up to PROBE_RETRIES times
const PROBE_RETRIES = 30;
let probeFails = 0;
/** Is our build still the Mac's? (HEAD of our own entry: a 404 means another build serves now.) At most 1 a second. */
function probeBuild() {
  if (!BUILD || probeLater !== null) return;
  const wait = 1000 - (Date.now() - probeAt);
  if (wait > 0) {
    probeLater = setTimeout(() => {
      probeLater = null;
      probeBuild();
    }, wait);
    return;
  }
  probeAt = Date.now();
  globalThis.fetch(new URL('remote/full/boot.js', BASE).href, { method: 'HEAD', cache: 'no-store' })
    .then((r) => {
      probeFails = 0;
      if (r.status === 404) fullOrBuild();
    }, () => {
      if (++probeFails <= PROBE_RETRIES) probeBuild();
    });
}
/**
 * Switch-on review S3: our build's file is gone. Another build (the Mac updated) still serves /full/; a Mac with Full
 * remote switched off answers it 404 (only the basic page at `/`), and reloading into that strands the phone on "not
 * found": say so instead, with the basic page's link, and stop the socket.
 */
function fullOrBuild() {
  globalThis.fetch(new URL('/full/', location.href).href, { cache: 'no-store' }).then((r) => {
    if (r.status !== 404) return buildChanged();
    transport.stop();
    shell?.fullRemoteOff();
    return null;
  }, () => buildChanged());
}
/** Listen for the signals (called once the transport exists). */
function watchBuild() {
  transport.addEventListener('welcome', (e) => {
    const b = e.detail && e.detail.build;
    if (typeof b === 'string' && b) {
      if (b !== BUILD) buildChanged();
    } else probeBuild();
  });
  transport.addEventListener('state', (e) => {
    if (e.detail && (e.detail.state === 'unpaired' || e.detail.state === 'blocked')) probeBuild();
  });
}

/**
 * PHONECARD (D92): plugins.js, loaded once the Mac has a plugin that could play (asked once per connection; a Mac before
 * 2.7 answers `invalid`, and there is none).
 */
let pluginsPending = null;
function withPlugins(fn) {
  pluginsPending ||= import('./plugins.js').then((mod) => mod.mountPlugins({ shell, transport, layout, tier,
    locked: () => store.macLocked() }), (err) => {
    pluginsPending = null; // the next word from the Mac tries again
    console.warn('[remote] plugins.js did not load', err);
  });
  pluginsPending.then((p) => p && fn(p));
}
async function askPlugins() {
  const a = await transport.request({ t: 'plugin', do: 'list' });
  const can = a.ok && a.ret && Array.isArray(a.ret.plugins) ? a.ret.plugins : [];
  if (can.length || pluginsPending) withPlugins((p) => p.can(can));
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
  viewsPending = warmGraph(entries, { fetch: (...a) => globalThis.fetch(...a), limit, same: sameBuild, seen: WARMED })
    .then((w) => {
      if (w.notFound.length) buildChanged(); // views review S5: another build serves /v/ now
      return import('./views.js');
    }).then((mod) => mod.mountViews(shell.els, {
    store, controller, engine, tier,
    toast: (msg, kind, opts) => shell.toast(msg, kind, opts),
    needAccess: (what) => shell.needAccess(what),
    openSettings: () => layout.select('settings'),
    onView: (name) => layout?.onView(name),
    spy: SPY,
    phone: layout.layout === 'phone',
  })).then((v) => {
    views = v;
    if (v.outMeter) shell.setOutMeter(v.outMeter.el);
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
  meters.onTier();
  store.setTier(tier());
  controller.onTier();
  views?.onTier();
  layout?.onTier();
  shell?.render();
};
watchBuild();
transport.addEventListener('welcome', syncTier);
transport.addEventListener('welcome', () => meters.onWelcome()); // a new socket: the Mac forgot the sub
transport.addEventListener('welcome', askPlugins);
transport.addEventListener('tier', syncTier);
// D52 round 7: a lowering with a reason (approver-ended / approvals-off / expired) says why
transport.addEventListener('tier', (e) => {
  const m = e && e.detail;
  if (m && typeof m.reason === 'string') shell?.tierEnded(m.reason);
});
transport.addEventListener('state', syncTier);

const code = codeFromHash();
shell = mountShell(document.getElementById('app'), { store, controller, transport, pairCode: code });
const panels = mountPanels({ shell, store, controller, transport, tier, build: BUILD });
layout = mountLayout({ shell, store, controller, tier, panels });
const theme = followTheme({ store, base: BASE, warn: (m) => console.warn(`[remote] ${m}`),
  fetch: (...a) => limit(() => globalThis.fetch(...a)), warm: (urls) => warmGraph(urls, {
    fetch: (...a) => globalThis.fetch(...a), limit, same: sameBuild, seen: WARMED }) });
// busv2-review S5 / Q3, round 5 S5-1: a code in the link pairs by itself only when this device has no pairing and
// was not removed or forgotten at the Mac, and only before its first welcome; else it is only offered (filled in)
armQrCode(transport, code);
transport.start();
document.addEventListener('visibilitychange', () => {
  // views review B1: a live socket is pinged, not dropped; only a dead one reconnects (transport.check)
  if (document.visibilityState === 'visible') transport.check();
  else store.flushOut();
  meters.onHidden(); // §9 step 9: hidden, no meters (sent at once); visible, the ones on screen again
});

// test and debug hook (as the Mac page's __rig)
globalThis.__remote = {
  store, controller, engine, transport, layout, panels, theme, meters, spy: SPY, build: BUILD,
  get shell() {
    return shell;
  },
  get views() {
    return views;
  },
  /** Resolves once the v6 views are mounted (tests). */
  viewsReady: () => viewsPending || Promise.resolve(null),
};
