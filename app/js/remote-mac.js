// Full remote on the Mac (D49; REMOTE-FULL §4.6, §4.8, §4.11, §4.15; §9 step 8). Loaded by main.js only in the native
// Mac app (window.rig.remote with onRemote, app/js/native-shell/40-bus.js); Chrome and Electron never request it.
//
// - remote-host.js is imported and started only while the server runs with "Full remote (beta)" on (info.on and
//   info.v2), and disposed when either goes off. Messages that arrive while it loads wait (at most QUEUE_MAX).
//   tierOf reads RigBus's tier map (rig.remote.tier, round 2 N2-5); the screen lock comes from RigBus too (R12).
// - "Edited from <device>": a toast (remote-host already keeps it to once per device per song per 30 s) and, on the
//   Revert button, a small "Last change from <device>" line until Revert or a song change (R6). The line is an
//   attribute on the button (EDITED_ATTR, drawn by styles.css as text, never HTML), so neither Perform is edited.
//   The Mac's own Perform Revert runs in the view: once Perform shows nothing changed (changedCount() 0) the line
//   ends and remote-host forgets the editor.
// - A pending Allow request shows a banner (§4.11): under Lock "…: unlock, then Settings › Mac › Remote"; otherwise
//   "…: Settings › Mac › Remote" with Open. Names go in as text (setBanner renders textContent).
// Timers only, no rAF (a hidden window's rAF stops).

/** The Revert buttons: today's Perform (`revert-song`) and v6's bottom bar (`<pre>-revert`). */
export const REVERT_SELECTOR = '[data-testid="revert-song"], [data-testid$="-revert"]';
/** The attribute styles.css draws under the Revert button (R6). */
export const EDITED_ATTR = 'data-edited-from';
/** Messages kept while remote-host.js loads (the server retries a `need` after 5 s anyway). */
export const QUEUE_MAX = 64;
/** How soon after a store change the Revert line is checked again (Perform's changed dots settle first). */
export const LINE_CHECK_MS = 250;
export const BANNER_ID = 'remote-request';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const cleanName = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : '');

/**
 * The banner for pending Allow requests, or null (§4.11). Pure: tests call it.
 * @param {object|null} info rig.remote info
 * @param {boolean} locked Perform Lock
 * @returns {{text:string, short:string, kind:string, withOpen:boolean}|null}
 */
export function requestBanner(info, locked) {
  if (!isObj(info) || !info.on || !Array.isArray(info.requests)) return null;
  const reqs = info.requests.filter((r) => isObj(r) && typeof r.device === 'string');
  if (!reqs.length) return null;
  const who = reqs.length === 1 ? cleanName(reqs[0].name) || 'A phone' : `${reqs.length} devices`;
  const asks = reqs.length === 1 ? 'asks' : 'ask';
  const short = `${who} ${asks} for full access`;
  if (locked) return { text: `${short}: unlock, then Settings › Mac › Remote.`, short, kind: 'info', withOpen: false };
  return { text: `${short}: Settings › Mac › Remote.`, short, kind: 'info', withOpen: true };
}

/**
 * Start the Mac side of the full remote.
 * @param {object} o
 * @param {object} o.store
 * @param {object} o.controller
 * @param {object} [o.engine]
 * @param {object} o.rig window.rig (rig.remote from native-shell/40-bus.js)
 * @param {(msg:string, kind?:string, opts?:object) => void} [o.toast]
 * @param {(id:string, b:object|null) => void} [o.setBanner] main.js's banner strip
 * @param {() => void} [o.openRemoteSettings] Settings › Mac › Remote
 * @param {() => (object|null)} [o.baseline] ctx.baseline (R5) once main.js has it: read when remote-host starts
 * @param {() => (number|null)} [o.changedCount] paths Perform marks changed against its Revert snapshot (0 = none)
 * @param {string} [o.macVersion]
 * @param {() => Promise<object>} [o.loadHost] import('./remote-host.js') (tests pass their own)
 * @param {Document} [o.doc]
 * @param {{setTimeout:Function, clearTimeout:Function}} [o.timers]
 * @returns {{readonly host:object|null, readonly on:boolean, readonly info:object|null, ready:Promise<void>,
 *   loaded:() => Promise<void>, dispose:() => void}}
 */
export function startRemoteMac(o) {
  const { store, controller, rig } = o;
  const remote = rig && rig.remote;
  if (!remote || typeof remote.onRemote !== 'function') throw new TypeError('startRemoteMac: no rig.remote.onRemote');
  const toast = o.toast || (() => {});
  const doc = o.doc || globalThis.document || null;
  const timers = o.timers
    || { setTimeout: (...a) => globalThis.setTimeout(...a), clearTimeout: (t) => globalThis.clearTimeout(t) };
  const loadHost = o.loadHost || (() => import('./remote-host.js'));
  const cleanups = [];
  let info = null;
  let host = null;
  let loading = null;
  let wantOn = false;
  let queue = [];
  let disposed = false;
  let lineText = '';
  let lineTimer = null;
  let lastSong = store.get().settings.currentSongId;
  let lastLock = !!store.get().settings.performLock;

  // ---- remote-host's lifetime
  const wants = (i) => !!(isObj(i) && i.on && i.v2 === true);
  function takeInfo(i) {
    if (disposed || !isObj(i) || i.error) return;
    info = i;
    renderBanner();
    const w = wants(i);
    if (w === wantOn) return;
    wantOn = w;
    if (w) startHost();
    else stopHost();
  }
  function startHost() {
    if (host || loading) return;
    loading = (async () => {
      let mod;
      try {
        mod = await loadHost();
      } catch (err) {
        console.warn('[remote] remote-host.js failed to load', err);
        return;
      }
      if (!wantOn || disposed || host) return;
      const baseline = typeof o.baseline === 'function' ? o.baseline() : null;
      host = mod.createRemoteHost({
        store, controller, engine: o.engine || null,
        publish: (json) => remote.remotePublish(json),
        reply: (device, json) => remote.remoteReply(device, json),
        tierOf: (device) => remote.tier(device),
        screenLocked: () => !!remote.screenLocked(),
        baseline: isObj(baseline) ? baseline : undefined,
        onEdited,
        macVersion: o.macVersion,
      });
      const q = queue;
      queue = [];
      for (const [from, msg] of q) deliver(from, msg);
    })().finally(() => {
      loading = null;
      if (!wantOn && host) stopHost(); // switched off while it loaded
    });
  }
  function stopHost() {
    queue = [];
    if (host) {
      try {
        host.dispose();
      } catch (err) {
        console.warn('[remote] remote-host dispose failed', err);
      }
      host = null;
    }
    renderLine();
  }
  function deliver(from, msg) {
    Promise.resolve(host.receive(from, msg)).catch((err) => console.warn('[remote] a remote message failed', err));
  }
  cleanups.push(remote.onRemote((from, msg) => {
    if (host) deliver(from, msg);
    else if (wantOn && queue.length < QUEUE_MAX) queue.push([from, msg]);
  }));
  cleanups.push(remote.onInfo(takeInfo));
  if (typeof remote.onScreenLocked === 'function') {
    // R12: the ctl every device gets says so at once (remote-host only republishes it on a change it hears of)
    cleanups.push(remote.onScreenLocked(() => host && host.flush()));
  }
  const ready = Promise.resolve(remote.info()).then(takeInfo, () => {});

  // ---- "Edited from" (R6)
  function onEdited({ name, songId }) {
    const cur = store.get().settings.currentSongId;
    const song = typeof store.getSong === 'function' ? store.getSong(songId) : null;
    const who = cleanName(name) || 'a phone';
    const what = songId !== cur && song && song.name ? `: “${song.name}”` : '';
    toast(`Edited from ${who}${what}`, 'info', { ms: 3000 });
    renderLine();
  }
  function renderLine() {
    const cur = store.get().settings.currentSongId;
    const ed = host && cur ? host.lastEditor(cur) : null;
    lineText = ed ? `Last change from ${cleanName(ed.name) || 'a phone'}` : '';
    if (!doc) return;
    for (const b of doc.querySelectorAll(REVERT_SELECTOR)) {
      if (lineText) {
        if (b.getAttribute(EDITED_ATTR) !== lineText) b.setAttribute(EDITED_ATTR, lineText);
      } else if (b.hasAttribute(EDITED_ATTR)) b.removeAttribute(EDITED_ATTR);
    }
  }
  /** While a line shows: Perform back to its Revert snapshot (the Mac's Revert, or every change undone) ends it. */
  function checkLine() {
    lineTimer = null;
    if (disposed) return;
    const cur = store.get().settings.currentSongId;
    if (host && cur && host.lastEditor(cur) && typeof o.changedCount === 'function') {
      let n = null;
      try {
        n = o.changedCount();
      } catch {
        n = null;
      }
      if (n === 0) host.clearEditor(cur);
    }
    renderLine(); // also puts the line back on a Revert button Perform re-rendered
  }
  cleanups.push(store.subscribe((st) => {
    const s = st.settings;
    if (s.currentSongId !== lastSong) {
      lastSong = s.currentSongId;
      renderLine();
    }
    if (!!s.performLock !== lastLock) {
      lastLock = !!s.performLock;
      renderBanner();
    }
    if (lineText && lineTimer === null) lineTimer = timers.setTimeout(checkLine, LINE_CHECK_MS);
  }));

  // ---- the pending-request banner (§4.11)
  function renderBanner() {
    if (typeof o.setBanner !== 'function') return;
    const b = requestBanner(info, !!store.get().settings.performLock);
    if (!b) return o.setBanner(BANNER_ID, null);
    const actions = b.withOpen && typeof o.openRemoteSettings === 'function'
      ? [{ label: 'Open', run: () => o.openRemoteSettings(), testid: 'banner-remote-request-open' }] : [];
    return o.setBanner(BANNER_ID, { text: b.text, short: b.short, kind: b.kind, actions });
  }

  return {
    get host() {
      return host;
    },
    get on() {
      return wantOn;
    },
    get info() {
      return info;
    },
    ready,
    /** Resolves once a pending remote-host load has finished (tests). */
    loaded: () => Promise.resolve(loading),
    dispose() {
      disposed = true;
      wantOn = false;
      if (lineTimer !== null) timers.clearTimeout(lineTimer);
      lineTimer = null;
      for (const c of cleanups.splice(0)) {
        try {
          if (typeof c === 'function') c();
        } catch {
          /* already gone */
        }
      }
      stopHost();
      if (typeof o.setBanner === 'function') o.setBanner(BANNER_ID, null);
    },
  };
}
