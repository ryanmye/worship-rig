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

/** The Revert buttons: today's Perform (`revert-song`) and v6's bottom bar (`v6-revert`; remote-mac-skeptic N6: by
 *  name, so a future `*-revert` hold button doesn't get the line). */
export const REVERT_SELECTOR = '[data-testid="revert-song"], [data-testid="v6-revert"]';
/** The attribute styles.css draws under the Revert button (R6). */
export const EDITED_ATTR = 'data-edited-from';
/** Messages kept while remote-host.js loads (the server retries a `need` after 5 s anyway). */
export const QUEUE_MAX = 64;
/** How soon after a store change the Revert line is checked again (Perform's changed dots settle first). */
export const LINE_CHECK_MS = 250;
export const BANNER_ID = 'remote-request';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * PANIC in either form (busv2-review S3-1: `cmd panic`, or `act panic` with no args). remote-mac-skeptic N1: the
 * load queue never drops one.
 * @param {string} msg the message's JSON
 * @returns {boolean}
 */
export function isPanicMessage(msg) {
  let m;
  try {
    m = typeof msg === 'string' ? JSON.parse(msg) : msg;
  } catch {
    return false;
  }
  if (!isObj(m)) return false;
  if (m.t === 'cmd') return m.cmd === 'panic';
  const noArgs = m.args === undefined || m.args === null || (Array.isArray(m.args) && !m.args.length);
  return m.t === 'act' && m.fn === 'panic' && noArgs;
}

/**
 * remote-mac-skeptic N5: Perform's Revert snapshot read late (main.js's ctx.macBaseline; Perform can be swapped
 * meanwhile), so remote-host gets this stand-in: every get() reads it again, a new one is
 * subscribed to (its onChange reaches remote-host's), and revert() throws while there is none (acked 'failed').
 * @param {() => (object|null)} read
 * @returns {{get:Function, onChange:Function, revert:Function, dispose:Function}}
 */
export function lateBaseline(read) {
  let cbs = [];
  let cur = null;
  let off = null;
  const fire = () => cbs.slice().forEach((f) => {
    try {
      f();
    } catch {
      /* remote-host's own */
    }
  });
  function sync() {
    let b = null;
    try {
      b = read();
    } catch {
      b = null;
    }
    if (!isObj(b)) b = null;
    if (b === cur) return cur;
    if (off) off();
    off = null;
    cur = b;
    if (cur && typeof cur.onChange === 'function') {
      const o = cur.onChange(fire);
      off = typeof o === 'function' ? o : null;
    }
    fire(); // another baseline: remote-host moves its rev
    return cur;
  }
  return {
    get() {
      const b = sync();
      return b && typeof b.get === 'function' ? b.get() : null;
    },
    onChange(cb) {
      if (typeof cb === 'function') cbs.push(cb);
      sync();
      return () => {
        cbs = cbs.filter((f) => f !== cb);
      };
    },
    revert() {
      const b = sync();
      if (!b || typeof b.revert !== 'function') throw new Error('no Revert snapshot yet');
      return b.revert();
    },
    dispose() {
      if (off) off();
      off = null;
      cur = null;
      cbs = [];
    },
  };
}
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
 * @param {() => (object|null)} [o.baseline] main.js's ctx.macBaseline (R5): Perform's Revert snapshot, read on each
 *   use through lateBaseline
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
  let baseline = null; // lateBaseline over o.baseline, while remote-host runs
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
      baseline = typeof o.baseline === 'function' ? lateBaseline(o.baseline) : null;
      host = mod.createRemoteHost({
        store, controller, engine: o.engine || null,
        publish: (json) => remote.remotePublish(json),
        reply: (device, json) => remote.remoteReply(device, json),
        tierOf: (device) => remote.tier(device),
        screenLocked: () => !!remote.screenLocked(),
        baseline: baseline || undefined,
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
    if (baseline) baseline.dispose();
    baseline = null;
    renderLine();
  }
  function deliver(from, msg) {
    Promise.resolve(host.receive(from, msg)).catch((err) => console.warn('[remote] a remote message failed', err));
  }
  cleanups.push(remote.onRemote((from, msg) => {
    if (host) return deliver(from, msg);
    if (!wantOn) return undefined;
    if (queue.length < QUEUE_MAX) return queue.push([from, msg]);
    // N1: full: a PANIC takes the place of the newest message that isn't one (order kept; S3-2's trailing copy too)
    if (!isPanicMessage(msg)) return undefined;
    let i = queue.length - 1;
    while (i >= 0 && isPanicMessage(queue[i][1])) i--;
    if (i >= 0) queue.splice(i, 1);
    return queue.push([from, msg]); // (all PANICs: one more; the server's PANIC bucket bounds them)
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
