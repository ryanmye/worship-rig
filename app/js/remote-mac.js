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
// - D52: "Allowed by <phone>" toast when info.lastApproval.n moves (a full-access phone approved another), and the
//   "Chart updated" chip over Perform for a held chart (remote-host's onChartPending): "Chart updated by <name>",
//   Peek, "Show new chart" (host.applyPendingChart) and "Keep until the song ends" (nothing sent). The chip is one
//   element in o.performRoot (main.js's #view-perform, which holds either Perform), so neither Perform view is
//   forked; it hides with Perform (Edit) and never exists while remote-host doesn't (the remote or Full remote off).
//   REVIEW-7: a held copy replaced by another author shows the new author; one dropped (author-gone, author-lowered,
//   mac-edit) takes the chip away; "Waits until Lock is off" for one whose song ended under Lock; Show answering
//   false says the author has no access any more. A revocation (info.lastRevocation.n) is toasted too.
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
/** D52: how much of a held chart the chip's peek shows. */
export const PEEK_MAX_CHARS = 4000;

/** D52: the toast for a phone's approval (info.lastApproval), or null. @param {object} la */
export function approvalToast(la) {
  if (!isObj(la)) return null;
  const by = cleanName(la.byName) || 'a phone';
  const who = cleanName(la.name) || 'a device';
  const what = la.tier === 'charts' ? 'charts & notes' : la.tier === 'trusted' ? 'full access' : null;
  return what ? `Allowed by ${by}: ${who} has ${what}` : `Allowed by ${by}: ${who}`;
}

/**
 * REVIEW-7 S7-2: the notice for info.lastRevocation, or null. Lane D52-ui3: approver-ended names the phone from
 * `lr.byName` (the core sends the approver whose drop cascaded), else from `prev` (the devices of the info before
 * it: the approver may be gone from the new one), else generically. approvals-off says it was this Mac's switch.
 * @param {object} lr {n, reason, by?, byName?, devices:[{id, name}]}
 * @param {Array<object>} [prev]
 * @returns {string|null}
 */
export function revocationToast(lr, prev = []) {
  if (!isObj(lr) || !Array.isArray(lr.devices) || !lr.devices.length) return null;
  const names = lr.devices.map((d) => (isObj(d) && cleanName(d.name)) || 'a device').join(', ');
  if (lr.reason === 'approvals-off') {
    return `Phones can approve was turned off on this Mac: ${names} lost access`;
  }
  if (lr.reason === 'approver-ended') {
    let phone = cleanName(lr.byName);
    if (!phone) {
      const ids = new Set(lr.devices.map((d) => isObj(d) && d.id));
      const before = Array.isArray(prev) ? prev : [];
      const byId = typeof lr.by === 'string' ? lr.by : null;
      const was = before.find((d) => isObj(d) && ids.has(d.id) && typeof d.approvedBy === 'string');
      const by = before.find((d) => isObj(d) && d.id === (byId || (was && was.approvedBy)));
      phone = (by && cleanName(by.name)) || '';
    }
    return `${phone || 'The phone that allowed them'} was removed or timed out: ${names} lost access`;
  }
  return `${names} lost access`;
}

/** D52: the peek's text for a held chart's value (a chart object, or null = the chart removed). */
export function peekText(value) {
  if (!isObj(value) || typeof value.text !== 'string') return 'The new chart is empty: Show removes this song’s chart.';
  const t = value.text;
  return t.length > PEEK_MAX_CHARS ? `${t.slice(0, PEEK_MAX_CHARS)}\n…` : t;
}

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
  // switch-on review B S7: the scope asked for (D52: absent = full); several requests may differ
  const scopes = new Set(reqs.map((r) => (r.scope === 'charts' ? 'charts' : 'full')));
  const what = scopes.size > 1 ? 'access' : scopes.has('charts') ? 'charts & notes' : 'full access';
  const short = `${who} ${asks} for ${what}`;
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
  let approvalN = null; // D52: the lastApproval.n already seen (no toast for the first one read)
  let revocationN = null; // REVIEW-7 S7-2: the same for lastRevocation.n
  let prevDevices = [];
  let lastLock = !!store.get().settings.performLock;

  // ---- remote-host's lifetime
  const wants = (i) => !!(isObj(i) && i.on && i.v2 === true);
  function takeInfo(i) {
    if (disposed || !isObj(i) || i.error) return;
    info = i;
    renderBanner();
    // D52: a full-access phone approved another device
    const la = isObj(i.lastApproval) && Number.isInteger(i.lastApproval.n) ? i.lastApproval : null;
    if (la && approvalN !== null && la.n > approvalN) {
      const msg = approvalToast(la);
      if (msg) toast(msg, 'info', { ms: 6000 });
    }
    if (la) approvalN = Math.max(approvalN ?? 0, la.n);
    else if (approvalN === null) approvalN = 0;
    // REVIEW-7 S7-2: phone admissions ended (their approver removed / timed out, or "Phones can approve" off)
    const lr = isObj(i.lastRevocation) && Number.isInteger(i.lastRevocation.n) ? i.lastRevocation : null;
    if (lr && revocationN !== null && lr.n > revocationN) {
      const msg = revocationToast(lr, prevDevices);
      if (msg) toast(msg, 'warn', { ms: 8000 });
    }
    if (lr) revocationN = Math.max(revocationN ?? 0, lr.n);
    else if (revocationN === null) revocationN = 0;
    prevDevices = Array.isArray(i.devices) ? i.devices : [];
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
        onChartPending,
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
    renderChip(); // D52: no host, no chip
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

  // ---- D52: the "Chart updated" chip
  const doc2 = doc;
  let chip = null;
  let chipPeek = false;
  const kept = new Set(); // `${songId}\u0000${at}`: "Keep until the song ends" for that held copy
  function onChartPending() {
    chipPeek = false;
    renderChip();
  }
  function chipEntry() {
    if (!host || typeof host.pendingCharts !== 'function') return null;
    const list = host.pendingCharts();
    if (!Array.isArray(list) || !list.length) return null;
    const cur = store.get().settings.currentSongId;
    const e = list.find((x) => x.songId === cur) || list[0];
    return kept.has(`${e.songId}\u0000${e.at}`) ? null : e;
  }
  function el(tag, cls, text) {
    const n = doc2.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function chipButton(label, testid, run) {
    const b = el('button', 'btn remote-chip-btn', label);
    b.type = 'button';
    b.dataset.testid = testid;
    b.addEventListener('click', run);
    return b;
  }
  function renderChip() {
    const root = o.performRoot || null;
    const e = root && doc2 ? chipEntry() : null;
    if (!e) {
      if (chip) chip.remove();
      chip = null;
      return;
    }
    if (!chip) {
      chip = el('div', 'remote-chart-chip');
      chip.dataset.testid = 'chart-chip';
      chip.setAttribute('role', 'status');
    }
    if (chip.parentNode !== root) root.append(chip); // Perform re-rendered its root: back on it
    const name = cleanName(e.name) || 'a phone';
    const held = host.pendingChart(e.songId);
    const line = el('span', 'remote-chip-text', `Chart updated by ${name}`);
    line.dataset.testid = 'chart-chip-text';
    const peek = chipButton(chipPeek ? 'Hide' : 'Peek', 'chart-chip-peek', () => {
      chipPeek = !chipPeek;
      renderChip();
    });
    peek.setAttribute('aria-expanded', String(chipPeek));
    const show = chipButton('Show new chart', 'chart-chip-show', () => {
      // onChartPending('applied') takes the chip away; REVIEW-7 S7-1: false = its author has no access any more
      // (the held copy is dropped)
      const ok = host ? host.applyPendingChart(e.songId) : false;
      if (!ok) toast('The author no longer has access: the new chart was not written.', 'warn', { ms: 6000 });
      renderChip();
    });
    const keep = chipButton('Keep until the song ends', 'chart-chip-keep', () => {
      kept.add(`${e.songId}\u0000${e.at}`); // still held: it is written when the song ends
      renderChip();
    });
    const parts = [line];
    if (e.waiting === 'unlock') { // REVIEW-7 S7-1: its song ended under Lock (a guest's edit): written after unlock
      const w = el('span', 'remote-chip-wait', 'Waits until Lock is off');
      w.dataset.testid = 'chart-chip-waiting';
      parts.push(w);
    }
    parts.push(peek, show, keep);
    if (chipPeek) {
      const pre = el('pre', 'remote-chip-peek', peekText(held ? held.value : null));
      pre.dataset.testid = 'chart-chip-peek-text';
      parts.push(pre);
    }
    chip.replaceChildren(...parts);
  }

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
    if (chip && o.performRoot && chip.parentNode !== o.performRoot) renderChip(); // D52: Perform swapped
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
    /** D52: the chip element while it shows (tests), else null. */
    get chartChip() {
      return chip;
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
