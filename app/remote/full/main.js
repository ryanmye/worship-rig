// The full remote page (D49; native/docs/lanes/REMOTE-FULL.md §4.1, §9 step 5): boots the page core: the transport
// (transport.js), the mirror store (remote-store.js), the controller (remote-controller.js) and the engine stub
// (remote-engine.js), and mounts the shell (shell.js). The v6 views mount on the same objects in §9 steps 6–7.
// Served from the Mac at /full/ (index.html); every module comes from /v/<build>/… (the static route, §4.12).
// Plain ES modules for Safari / iOS 17.5+ (O3): no bundler, nothing past what Safari 17.5 parses and has
// (test/unit/remote/full-page.test.mjs checks the whole module graph).
import { createTransport, NO_AUTO_PAIR } from './transport.js';
import { createRemoteStore } from './remote-store.js';
import { createRemoteController } from './remote-controller.js';
import { createRemoteEngine } from './remote-engine.js';
import { mountShell } from './shell.js';

const NAME_KEY = 'worship-rig.remote.full.name';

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
const refuse = (error, what) => shell?.refused(error, what);
const engine = createRemoteEngine();
// the store and the controller reach the Mac through the transport (created below; they only call it later)
let transport = null;
const request = (msg) => transport.request(msg);
const tier = () => (transport && transport.state === 'live' ? transport.tier : null);
const store = createRemoteStore({ request, tier, onRefuse: refuse, warn: (m) => console.warn(`[remote] ${m}`) });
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
}

let name = '';
try {
  name = localStorage.getItem(NAME_KEY) || ''; // empty: the Mac names it from the User-Agent (iPhone, iPad, Mac…)
} catch {
  name = '';
}
transport = createTransport({
  wsUrl: () => `ws://${location.host}/ws`,
  WebSocket: globalThis.WebSocket,
  fetch: (...a) => globalThis.fetch(...a),
  name: () => name,
  have: () => store.seq,
  onMessage,
});
const syncTier = () => {
  store.setTier(tier());
  controller.onTier();
  shell?.render();
};
transport.addEventListener('welcome', syncTier);
transport.addEventListener('tier', syncTier);
transport.addEventListener('state', syncTier);

const code = codeFromHash();
shell = mountShell(document.getElementById('app'), { store, controller, transport, pairCode: code });
// busv2-review S5 / Q3: a code in the link pairs by itself only when this device has no pairing and was not removed
// or forgotten at the Mac; then it is only offered (the field is filled, a person taps Pair)
let autoCode = code;
transport.addEventListener('state', (e) => {
  const d = e.detail || {};
  if (d.state !== 'unpaired' || !autoCode) return;
  const c = autoCode;
  autoCode = null;
  if (NO_AUTO_PAIR.includes(d.reason) || transport.blocked) return;
  if (d.reason === 'evicted' || d.reason === 'address-changed') return; // offered (shell), not sent
  transport.pair(c);
});
transport.start();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') transport.reconnect();
  else store.flushOut();
});

// test and debug hook (as the Mac page's __rig)
globalThis.__remote = { store, controller, engine, transport, get shell() { return shell; } };
