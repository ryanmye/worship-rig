// Settings › Mac › Remote (remote lane, D34 / D45; native/docs/lanes/REMOTE.md §2.6): the browser remote's switch,
// the address and QR code a phone opens, the pairing code, "New code" and "Forget phones". Native Mac app only: shown
// when window.rig.remote exists (app/js/native-shell/40-bus.js → RigBus.swift → rig_remote). Off by default; the
// setting lives in the shell (UserDefaults), not in the library, because it belongs to this Mac, not to the songs.
// Everything shown comes from rig.remote.info() / onInfo(): {on, port, code, paired, pausedSec, addresses, url,
// pairingSec, pairUrl, qr:{size, modules}}. The QR code is drawn from the module matrix the core made (no QR code in
// JS); it opens the first address, and every address is listed when the Mac has more than one (UI skeptic S9).
//
// Full remote (D49; REMOTE-FULL §4.10, §4.15; §9 step 8), shown when rig.remote.setFullRemote exists: the "Full remote
// (beta)" switch (info.fullRemote; off by default; switching it restarts a running server), and while it runs with v2
// (info.v2): the Allow request cards (info.requests: name, address, check number; busv2-review S2), the devices
// (info.devices: name · tier · address, with Make trusted / Make control / Remove) and the basic-page pairings
// (info.basic, Remove → rig_remote_remove_pairing; round 2 S2-1). Every name is rendered as text (textContent), never
// HTML. Allow passes the card's check number (rig.remote.allow(device, check)); a decision (Allow, Not now, Make
// control, Remove) and any change of the request list disable the cards' buttons for DECISION_LOCK_MS (S2: a double
// click on a card that re-rendered can't approve another one). ALLOW_VARIANT picks how Allow asks (round 2 N2-4,
// Ryan's call): 'confirm' shows the number and asks "Does the phone show this number?"; 'pick' shows three numbers
// and asks which one the phone shows (a wrong pick is "Not now"). Only Allow raises a tier (R2), so "Make trusted"
// only takes the person to that device's request card.

import { os } from '../shared/platform.js';

/** Windows: how often it is asked again whether phones may come in, while the answer is on the screen. */
export const NETWORK_REFRESH_MS = 5000;

/**
 * What keeps phones out on Windows, in the order it matters: '' when nothing does, when a phone has paired, and on the
 * Mac (its info has neither field).
 * @param {{on?:boolean, paired?:number, firewall?:string, network?:string}} info rig.remote.info()
 */
export function networkHint(info) {
  if (!isObj(info) || !info.on || info.paired > 0) return '';
  if (info.firewall === 'blocked') {
    return 'Windows’ firewall is keeping phones out. In Windows Security › Firewall & network protection › Allow an app '
      + 'through firewall, press Change settings and tick Worship Rig under Private.';
  }
  if (info.network === 'public' && info.firewall !== 'off') {
    return 'Windows treats this network as public, so phones may not get through. If it is your own network: Windows '
      + 'Settings › Network & internet, open the network you are on, and choose Private network.';
  }
  if (info.firewall === 'none') {
    return 'If Windows asks whether Worship Rig may use your networks, choose Private networks and press Allow access.';
  }
  return '';
}

/** Plain words for what the remote can do (D34), shown under the switch. */
export const REMOTE_HINT = 'Phones on this Wi-Fi can open a page that shows the song and snapshot, steps them, '
  + 'switches the drone, has PANIC and the controls of a plugin that plays by itself, such as Ambient. With Full remote below, you can give a phone more. Lock blocks everything '
  + 'but PANIC.';

/** D52, under "Phones can approve requests". */
export const PHONES_APPROVE_HINT = 'A phone with full access that you allowed here can allow other phones (with the '
  + 'number check) and show the pairing code. Phones it allows can’t allow others, and lose access when it does.';

/** What Full remote adds (D49, D52), under its switch. switch-on review B S7: every level, in its own words. */
export const FULL_REMOTE_HINT = os('Phones and laptops get the whole app, at one of three levels. Control (every '
  + 'paired phone): what the basic remote does. Charts & notes (you allow it): also changes charts and notes, not '
  + 'while Lock is on. Full access (you allow it): edits everything, also while Lock is on or the Mac is locked. '
  + 'Access ends when the remote goes off. Switching this restarts the remote: phones pair again.');

/**
 * How Allow asks (round 2 N2-4). 'pick' (Ryan, 2026-11-29): three numbers, "Which number does the phone show?"; a
 * wrong pick is Not now. 'confirm' (kept, tested): the card shows the check number, "Does the phone show this
 * number?" Allow / Not now.
 */
export const ALLOW_VARIANT = 'pick';
/** Ryan 2026-11-29: how often the devices' times are read again while the list shows (last seen moves silently). */
export const TIMES_REFRESH_MS = 30000;
/** busv2-review S2: the cards' buttons stay disabled this long after a decision or a change of the request list. */
export const DECISION_LOCK_MS = 1000;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isId = (v) => typeof v === 'string' && v.length > 0 && v.length <= 64;
const isCheck = (v) => Number.isInteger(v) && v >= 0 && v <= 999;
const text = (v, max = 120) => (typeof v === 'string' ? v.slice(0, max) : '');

/**
 * SETTINGS2 (2.2): the one line Settings › Mac shows for Phone remote (its subpage holds the rest).
 * @param {object} info rig.remote.info()
 * @returns {string}
 */
export function remoteSummary(info) {
  if (!isObj(info) || !info.on) return 'Off';
  const n = Number.isInteger(info.paired) && info.paired > 0 ? info.paired : 0;
  const asks = requestCards(info).length;
  return ['On', n === 1 ? '1 phone paired' : `${n} phones paired`, info.fullRemote ? 'Full remote' : '',
    asks ? `${asks} asking for access` : ''].filter(Boolean).join(' · ');
}

/**
 * The Allow requests in an info object, in its order (busv2-review S2: all of them, not only `pending`).
 * @param {object} info
 * @returns {Array<{device:string, name:string, address:string, check:number, sec:number}>}
 */
export function requestCards(info) {
  if (!isObj(info) || !info.on || !Array.isArray(info.requests)) return [];
  return info.requests.filter((r) => isObj(r) && isId(r.device) && isCheck(r.check)).map((r) => ({
    device: r.device, name: text(r.name) || 'A device', address: text(r.address, 64), check: r.check,
    sec: Number.isFinite(r.sec) ? Math.max(0, Math.round(r.sec)) : 0,
    // D52: what it asks for (absent = full, as before) and the server's three numbers (the check among them)
    scope: r.scope === 'charts' ? 'charts' : 'full',
    picks: validPicks(r.picks, r.check),
  }));
}
/** D52: the server's picks when they are three different two-digit numbers with the check among them, else null. */
function validPicks(p, check) {
  if (!Array.isArray(p) || p.length !== 3 || !p.includes(check)) return null;
  if (!p.every((n) => Number.isInteger(n) && n >= 10 && n <= 99) || new Set(p).size !== 3) return null;
  return p.slice();
}
const TIERS = ['control', 'charts', 'trusted']; // D52 rank order

/**
 * The paired full-remote devices.
 * @param {object} info
 * @returns {Array<{id:string, name:string, tier:'control'|'trusted', address:string, pending:boolean}>}
 */
export function deviceRows(info) {
  if (!isObj(info) || !info.on || !Array.isArray(info.devices)) return [];
  const list = info.devices.filter((d) => isObj(d) && isId(d.id) && TIERS.includes(d.tier));
  const nameOf = (id) => {
    const a = list.find((x) => x.id === id);
    return a ? text(a.name) || 'a phone' : 'a phone';
  };
  return list.map((d) => ({ id: d.id, name: text(d.name) || 'A device', tier: d.tier, address: text(d.address, 64),
    pending: isCheck(d.check), lastSeenSec: secs(d.lastSeenSec),
    trustedSinceSec: d.tier !== 'control' ? secs(d.trustedSinceSec) : null,
    trustEndsSec: d.tier !== 'control' ? secs(d.trustEndsSec) : null,
    // D52: a pending request's scope, and the phone that allowed it (null: the Mac)
    scope: isCheck(d.check) ? (d.scope === 'charts' ? 'charts' : 'full') : null,
    approvedBy: isId(d.approvedBy) ? d.approvedBy : null,
    approvedByName: isId(d.approvedBy) ? nameOf(d.approvedBy) : null,
    // REVIEW-7: the devices this phone allowed (they lose access with it) and the Mac's charts-only cap
    admitted: Array.isArray(d.admitted) ? d.admitted.filter(isId) : [],
    admittedNames: Array.isArray(d.admitted) ? d.admitted.filter(isId).map(nameOf) : [],
    macLimited: d.macLimited === true }));
}

/** REVIEW-7 S7-2: devices a phone allowed that still have more than Control (the switch's warning counts them). */
export function phoneAdmissions(info) {
  return deviceRows(info).filter((d) => d.approvedBy && d.tier !== 'control').length;
}
const secs = (v) => (Number.isFinite(v) && v >= 0 ? Math.round(v) : null);

/** "just now" / "3 min ago" / "2 h ago" / "1 day ago". @param {number} sec */
export function ago(sec) {
  if (!(sec >= 60)) return 'just now';
  if (sec < 3600) return `${Math.floor(sec / 60)} min ago`;
  if (sec < 172800) return `${Math.floor(sec / 3600)} h ago`;
  return `${Math.floor(sec / 86400)} days ago`;
}

/** "in under a minute" / "in 12 min" / "in 9 h" / "in 9 h 30 min". @param {number} sec */
export function inTime(sec) {
  if (!(sec >= 60)) return 'in under a minute';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (!h) return `in ${m} min`;
  return m ? `in ${h} h ${m} min` : `in ${h} h`;
}

/**
 * Ryan 2026-11-29: a device row's times line. `elapsed` = seconds since the info was read (the times move on).
 * Control: "last seen …". Full access: "last seen … · full access since … · ends in …"; it ends after 12 h unused or
 * 24 h after Allow, whichever comes first (the server's numbers; trustEndsSec is already the earlier one).
 * @param {{tier:string, lastSeenSec:number|null, trustedSinceSec:number|null, trustEndsSec:number|null}} row
 * @param {number} [elapsed]
 * @returns {string}
 */
export function deviceTimes(row, elapsed = 0) {
  const e = Math.max(0, Math.round(elapsed || 0));
  const parts = [];
  if (row.lastSeenSec !== null) parts.push(`last seen ${ago(row.lastSeenSec + e)}`);
  if (row.tier === 'trusted' || row.tier === 'charts') { // D52: the charts level has the same limits
    const what = row.tier === 'trusted' ? 'full access' : 'charts & notes';
    if (row.trustedSinceSec !== null) parts.push(`${what} since ${ago(row.trustedSinceSec + e)}`);
    if (row.trustEndsSec !== null) parts.push(`ends ${inTime(Math.max(0, row.trustEndsSec - e))}`);
  }
  if (row.approvedByName) parts.push(`allowed by ${row.approvedByName}`);
  return parts.join(' · ');
}

/**
 * Pairings on the basic page (round 2 S2-1).
 * @param {object} info
 * @returns {Array<{id:string, address:string, usedSec:number}>}
 */
export function basicRows(info) {
  if (!isObj(info) || !info.on || !Array.isArray(info.basic)) return [];
  return info.basic.filter((b) => isObj(b) && isId(b.id)).map((b) => ({ id: b.id, address: text(b.address, 64),
    usedSec: Number.isFinite(b.usedSec) ? Math.max(0, Math.round(b.usedSec)) : 0 }));
}

/** "Control" / "Full access" (§4.13's badge words). @param {string} tier */
export const tierLabel = (tier) => (tier === 'trusted' ? 'Full access' : tier === 'charts' ? 'Charts & notes'
  : 'Control');
/** D52: what a request asks for, in words. @param {'charts'|'full'} scope */
export const scopeWords = (scope) => (scope === 'charts' ? 'charts & notes' : 'full access');

/**
 * The 'pick' variant's three numbers: the check and two others (two digits, like the check), in a random order.
 * @param {number} check
 * @param {() => number} [random]
 * @returns {number[]}
 */
export function pickChoices(check, random = Math.random) {
  const out = [check];
  for (let guard = 0; out.length < 3 && guard < 1000; guard++) {
    const n = 10 + Math.floor(random() * 90);
    if (!out.includes(n)) out.push(n);
  }
  for (let n = 10; out.length < 3; n++) if (!out.includes(n)) out.push(n); // a broken random()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1)) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** "used 3 min ago" for the basic-page list. @param {number} sec */
export function usedAgo(sec) {
  if (!(sec >= 60)) return 'used just now';
  if (sec < 3600) return `used ${Math.floor(sec / 60)} min ago`;
  return `used ${Math.floor(sec / 3600)} h ago`;
}

/**
 * Draw a QR module matrix on a canvas: dark modules black on white, a 4-module quiet zone.
 * @param {HTMLCanvasElement} canvas
 * @param {{size:number, modules:string}|null} qr
 * @param {number} [px] pixels per module
 */
export function drawQr(canvas, qr, px = 4) {
  if (!qr || !Number.isInteger(qr.size) || typeof qr.modules !== 'string' || qr.modules.length !== qr.size * qr.size) {
    canvas.hidden = true;
    return;
  }
  const n = qr.size + 8;
  canvas.width = n * px;
  canvas.height = n * px;
  canvas.hidden = false;
  const g = canvas.getContext('2d');
  if (!g) return;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#000';
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (qr.modules.charCodeAt(y * qr.size + x) === 49) g.fillRect((x + 4) * px, (y + 4) * px, px, px);
    }
  }
}

/**
 * Mount the Remote section.
 * @param {{rig:object, h:Function, btn:Function, row:Function, toggle:Function, allowVariant?:string,
 *   now?:() => number, random?:() => number,
 *   timers?:{setTimeout:Function, clearTimeout:Function, setInterval:Function, clearInterval:Function}}} d
 *   settings.js's helpers; allowVariant / now / random / timers for tests
 * @returns {{el:HTMLElement, refresh:() => Promise<void>, destroy:() => void}}
 */
export function mountRemote(d) {
  const { rig, h, btn, row } = d;
  const variant = d.allowVariant === 'pick' || d.allowVariant === 'confirm' ? d.allowVariant : ALLOW_VARIANT;
  const now = d.now || (() => Date.now());
  const random = d.random || Math.random;
  const T = d.timers || globalThis;
  let info = { on: false };
  let busy = false;
  let error = '';
  let note = ''; // the last Full remote decision's result (ok)
  let destroyed = false; // S8: a call that resolves after destroy() renders nothing and starts no timer
  const onToggle = d.toggle({ label: 'Remote', onChange: (v) => setEnabled(v) });
  onToggle.el.dataset.testid = 'setting-remote';
  const hasFull = typeof rig.remote.setFullRemote === 'function';
  const fullToggle = hasFull ? d.toggle({ label: 'Full remote (beta)', onChange: (v) => setFull(v) }) : null;
  if (fullToggle) fullToggle.el.dataset.testid = 'setting-remote-full';
  // D52: "Phones can approve requests" (on by default; RigBus keeps it)
  const hasApprove = hasFull && typeof rig.remote.setPhonesCanApprove === 'function';
  const approveToggle = hasApprove ? d.toggle({ label: 'Phones can approve requests',
    onChange: (v) => setApprove(v) }) : null;
  if (approveToggle) approveToggle.el.dataset.testid = 'setting-remote-phones-approve';
  // REVIEW-7 S7-2: off ends every phone admission, so it asks first while there are any (in the page: WKWebView has
  // no confirm() panel here)
  const approveAsk = h('div.st-remote-approve-ask', { 'data-testid': 'remote-approve-confirm', role: 'alertdialog',
    hidden: true });
  function setApprove(on) {
    const n = phoneAdmissions(info);
    if (on || !n) {
      approveAsk.hidden = true;
      return run(() => rig.remote.setPhonesCanApprove(on));
    }
    const words = h('p.st-remote-approve-ask-text', { text: `This ends access given by phones (${n} `
      + `${n === 1 ? 'device' : 'devices'}).` });
    const off = btn('Turn off', () => {
      approveAsk.hidden = true;
      run(() => rig.remote.setPhonesCanApprove(false));
    }, { 'data-testid': 'remote-approve-confirm-off' });
    const keep = btn('Keep on', () => {
      approveAsk.hidden = true;
      render();
    }, { 'data-testid': 'remote-approve-confirm-keep' });
    approveAsk.replaceChildren(words, h('div.st-inline', {}, off, keep));
    approveAsk.hidden = false;
    render(); // the switch shows on until it is confirmed
    return Promise.resolve();
  }
  const chartsOnly = new Map(); // D52: request key → "Charts & notes only" chosen on a full-access request
  const url = h('p.st-remote-url', { 'data-testid': 'remote-url' });
  // S9: every address the Mac has (a wired Mac's en0 may be on another subnet than the phones' Wi-Fi)
  const addrs = h('ul.st-remote-addrs', { 'data-testid': 'remote-addresses' });
  const qr = h('canvas.st-remote-qr', { 'data-testid': 'remote-qr', role: 'img',
    'aria-label': 'QR code: scan it with the phone’s camera to open the remote and pair it' });
  const code = h('p.st-remote-code', { 'data-testid': 'remote-code' });
  const paired = h('p.st-hint.st-remote-paired', { 'data-testid': 'remote-paired' });
  const status = h('p.st-status.st-remote-status', { 'data-testid': 'remote-status', role: 'status' });
  const networkEl = h('p.st-hint.st-remote-network', { 'data-testid': 'remote-network', hidden: true });
  const newCode = btn('New code', () => run(() => rig.remote.newCode()), { 'data-testid': 'remote-new-code',
    title: 'A new pairing code, open for 5 minutes; phones already paired stay paired' });
  const window_ = h('p.st-hint.st-remote-window', { 'data-testid': 'remote-window' });
  const forget = btn('Forget phones', () => run(() => rig.remote.forgetAll()), { 'data-testid': 'remote-forget',
    title: 'Every paired phone has to enter the code again' });
  // full remote (step 8): request cards, devices, basic-page pairings
  const requestsEl = h('div.st-remote-requests', { 'data-testid': 'remote-requests', role: 'group',
    'aria-label': 'Requests for access' }); // review B S7: a request may be for charts & notes
  const devicesH = h('h3.st-h3', { text: 'Devices' });
  const devicesEl = h('ul.st-remote-devices', { 'data-testid': 'remote-devices' });
  const basicH = h('h3.st-h3', { text: 'Basic page' });
  const basicEl = h('ul.st-remote-basic', { 'data-testid': 'remote-basic' });
  const fullEl = h('div.st-remote-full', { 'data-testid': 'remote-full', hidden: true },
    approveToggle ? row('Phones can approve requests', approveToggle.el, PHONES_APPROVE_HINT) : null,
    approveToggle ? approveAsk : null, requestsEl,
    devicesH, devicesEl, basicH, basicEl);
  const details = h('div.st-remote-details', { 'data-testid': 'remote-details' }, url, addrs, networkEl, qr, code, window_,
    h('div.st-inline', {}, newCode, forget), paired, fullEl);
  // the pairing window counts down here; the shell pushes an update when it (or a pause) ends
  let tick = null;
  let left = 0;
  const fmt = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  function renderWindow() {
    window_.textContent = left > 0 ? `Phones can pair for ${fmt(left)}.`
      : 'Pairing is closed. Press New code to pair another phone.';
    qr.style.opacity = left > 0 ? '' : '0.25';
  }
  function startTick() {
    if (tick) T.clearInterval(tick);
    tick = null;
    if (destroyed) return;
    left = info.on ? Math.max(0, info.pairingSec | 0) : 0;
    renderWindow();
    if (left > 0) {
      tick = T.setInterval(() => {
        left = Math.max(0, left - 1);
        renderWindow();
        if (!left) {
          T.clearInterval(tick);
          tick = null;
        }
      }, 1000);
    }
  }
  const el = h('section.st-section.st-remote', { 'aria-label': 'Remote', 'data-section': 'remote',
    'data-testid': 'settings-remote' },
  h('h2.st-h2', { text: 'Remote' }),
  row('Phone remote', onToggle.el, REMOTE_HINT),
  fullToggle ? row('Full remote (beta)', fullToggle.el, FULL_REMOTE_HINT) : null,
  details, status);

  /** The addresses with their URLs; the first is the one in the QR code (info.url). */
  function renderAddresses() {
    const list = Array.isArray(info.addresses) ? info.addresses.filter((a) => a && typeof a.ip === 'string') : [];
    addrs.replaceChildren(...(list.length > 1 ? list.map((a, i) => h('li', {
      text: `${a.name || 'network'}: http://${a.ip}:${info.port}/${i === 0 ? ' (the QR code)' : ''}`,
    })) : []));
    addrs.hidden = list.length < 2;
    if (!info.url) {
      url.textContent = os('This Mac has no Wi-Fi or network address. Connect it to the same network as the phones.');
    } else if (list.length > 1) {
      url.textContent = `On a phone on the same Wi-Fi, open ${info.url}, or another address below if the phone `
        + os('can’t reach it (the Mac is on more than one network):');
    } else {
      url.textContent = `On a phone on the same Wi-Fi, open ${info.url}`;
    }
  }

  /** Windows: the line about its firewall, asked again while it shows (the person is answering Windows' question). */
  let networkTimer = null;
  function renderNetwork() {
    const text = networkHint(info);
    networkEl.textContent = text;
    networkEl.hidden = !text;
    if (!text || networkTimer || destroyed) return;
    networkTimer = T.setTimeout(() => {
      networkTimer = null;
      if (destroyed || busy) return;
      Promise.resolve(rig.remote.info()).then((i) => {
        if (destroyed || busy || !isObj(i) || i.error) return;
        info = i;
        render();
      }, () => {});
    }, NETWORK_REFRESH_MS);
  }

  // ---- full remote (step 8)
  let lockUntil = 0;
  let lockTimer = null;
  let lastReqSig = '';
  let infoAt = now(); // when `info` was read (the devices' times count on from it)
  let infoSeen = null;
  let timesTimer = null;
  /** Ryan 2026-11-29: last seen moves without a registry change, so the list reads info again while it shows. */
  function watchTimes(on) {
    if (on && !timesTimer && !destroyed) {
      timesTimer = T.setInterval(() => {
        if (destroyed || busy) return;
        Promise.resolve(rig.remote.info()).then((i) => {
          if (destroyed || busy || !i || typeof i !== 'object' || i.error) return;
          info = i;
          render();
        }, () => {});
      }, TIMES_REFRESH_MS);
    } else if (!on && timesTimer) {
      T.clearInterval(timesTimer);
      timesTimer = null;
    }
  }
  const choices = new Map(); // `${device}:${check}` → the 'pick' variant's numbers, stable across re-renders
  const locked = () => now() < lockUntil;
  /** S2: the cards' buttons wait DECISION_LOCK_MS; render again once they may be pressed. */
  function lockDecisions() {
    lockUntil = now() + DECISION_LOCK_MS;
    if (lockTimer) T.clearTimeout(lockTimer);
    lockTimer = destroyed ? null : T.setTimeout(() => {
      lockTimer = null;
      render();
    }, DECISION_LOCK_MS + 20);
  }
  /** One decision: lock first (a second click lands on a disabled button), then the call, then its result. */
  function decide(fn, refused, done = '') {
    if (locked() || busy) return Promise.resolve();
    lockDecisions();
    note = '';
    return run(async () => {
      const r = await fn();
      if (r && typeof r === 'object' && !r.error && r.ok === false) {
        info = r; // the server's view now (the card that was stale is gone or changed)
        return { error: refused };
      }
      if (r && !r.error && done) note = done;
      return r;
    });
  }
  /** D52: grant what was asked, or Charts & notes only on a full-access request when that was chosen. */
  const grantOf = (c) => (c.scope === 'full' && chartsOnly.get(`${c.device}:${c.check}`) ? 'charts' : c.scope);
  const allow = (c, check) => {
    const g = grantOf(c);
    const call = g === c.scope ? () => rig.remote.allow(c.device, check)
      : () => rig.remote.allowScope(c.device, check, g);
    return decide(call, `Couldn’t allow ${c.name}: the request changed or ran out. Ask on the phone again.`,
      `${c.name} has ${scopeWords(g)} until the remote goes off.`);
  };
  const deny = (c, why) => decide(() => rig.remote.deny(c.device), `${c.name}’s request is already gone.`, why || '');
  function pick(c, n) {
    if (n === c.check) return allow(c, n);
    return deny(c, `That isn’t the number on ${c.name}. Nothing was allowed; the phone can ask again later.`);
  }

  function renderRequests(list) {
    const off = locked() || busy;
    requestsEl.replaceChildren(...list.map((c) => {
      const title = h('p.st-remote-req-title', { text: `${c.name} asks for ${scopeWords(c.scope)}.` });
      const key = `${c.device}:${c.check}`;
      // D52: on a full-access request, "Charts & notes only" (a choice, not a decision: no lock, nothing sent)
      let only = null;
      if (c.scope === 'full' && typeof rig.remote.allowScope === 'function') {
        if (variant === 'pick') {
          // switch-on review B S2: a visible on / off state (a check box look, `.on`, aria-pressed), and the picks
          // below say what they grant
          const isOn = !!chartsOnly.get(key);
          only = btn(`${isOn ? '☑' : '☐'} Charts & notes only`, () => {
            chartsOnly.set(key, !chartsOnly.get(key));
            render();
          }, { 'data-testid': 'remote-req-charts-only', 'aria-pressed': String(isOn),
            class: isOn ? 'on st-remote-only' : 'st-remote-only',
            title: isOn ? 'On: picking the number allows charts and notes only. Press for full access.'
              : 'Off: picking the number allows full access. Press for charts and notes only.' });
        } else {
          only = btn('Allow charts & notes only', () => {
            chartsOnly.set(key, true);
            allow(c, c.check);
          }, { 'data-testid': 'remote-req-charts-only',
            title: 'Let it change charts and notes only, not everything' });
          only.disabled = off;
        }
      }
      const from = h('p.st-hint.st-remote-req-from', { text: c.address ? `From ${c.address}.` : '' });
      const notNow = btn('Not now', () => deny(c), { 'data-testid': 'remote-req-deny',
        title: 'Turn the request down; the phone can ask again later' });
      notNow.disabled = off;
      let body;
      if (variant === 'pick') {
        const k = key;
        if (!choices.has(k)) choices.set(k, c.picks || pickChoices(c.check, random)); // D52: the server's picks
        // switch-on review B S2: each pick says what it grants ("Allow charts & notes" / "Allow full access")
        const grantWords = `Allow ${scopeWords(grantOf(c))}`;
        const nums = choices.get(k).map((n) => {
          const b = btn(String(n), () => pick(c, n), { 'data-testid': 'remote-req-pick', 'data-n': String(n),
            class: 'st-remote-pick', 'aria-label': `The phone shows ${n}: ${grantWords.toLowerCase()}` });
          b.append(h('span.st-remote-pick-grant', { 'data-testid': 'remote-req-pick-grant', text: grantWords }));
          b.disabled = off;
          return b;
        });
        body = [h('p.st-remote-req-ask', { text: 'Which number does the phone show?' }),
          h('div.st-inline.st-remote-picks', {}, ...nums, notNow), only ? h('div.st-inline', {}, only) : null,
          h('p.st-hint.st-remote-req-gives', { 'data-testid': 'remote-req-gives',
            text: `Picking the number gives: ${grantOf(c) === 'charts' ? 'Charts & notes' : 'Full access'}` })];
      } else {
        const yes = btn('Allow', () => {
          chartsOnly.delete(key);
          allow(c, c.check);
        }, { 'data-testid': 'remote-req-allow',
          title: `Give this device ${scopeWords(c.scope)} until the remote goes off` });
        yes.disabled = off;
        body = [h('p.st-remote-check', { 'data-testid': 'remote-req-check', text: `Check number ${c.check}` }),
          h('p.st-remote-req-ask', { text: 'Does the phone show this number?' }),
          h('div.st-inline', {}, yes, only, notNow)];
      }
      return h('div.st-remote-req', { 'data-testid': 'remote-request', 'data-device': c.device, role: 'group',
        'data-scope': c.scope, tabindex: '-1', 'aria-label': `${c.name} asks for ${scopeWords(c.scope)}` },
      title, from, ...body);
    }));
    requestsEl.hidden = !list.length;
  }

  function renderDevices(list, reqs) {
    const off = locked() || busy;
    devicesEl.replaceChildren(...list.map((dv) => {
      const label = h('span.st-remote-dev-name', { text: dv.name });
      const where = dv.address ? ` · ${dv.address}` : '';
      const asks = dv.pending ? ` · asks for ${scopeWords(dv.scope || 'full')}` : '';
      const capped = dv.macLimited ? os(' · Mac: charts only') : ''; // N7-2: a phone can't raise it; the Mac's Allow can
      const meta = h('span.st-hint.st-remote-dev-meta', { 'data-testid': 'remote-device-meta',
        text: ` · ${tierLabel(dv.tier)}${where}${asks}${capped}` });
      const admitted = dv.admittedNames.length ? h('span.st-hint.st-remote-dev-admitted', {
        'data-testid': 'remote-device-admitted',
        text: `Allowed by this phone: ${dv.admittedNames.join(', ')}. Removing ${dv.name} also ends what it allowed.`,
      }) : null;
      const times = h('span.st-hint.st-remote-dev-times', { 'data-testid': 'remote-device-times',
        text: deviceTimes(dv, (now() - infoAt) / 1000),
        title: dv.tier !== 'control' ? `${tierLabel(dv.tier)} ends after 12 h without use, or 24 h after Allow, `
          + 'whichever comes first (and when the remote goes off)' : null });
      const actions = [];
      if (dv.tier !== 'trusted') { // control or charts: up only through a request (R2)
        const req = reqs.find((c) => c.device === dv.id);
        const up = btn('Make trusted', () => {
          // R2: only Allow (with its check number) raises a tier: take the person to the card. remote-mac-skeptic
          // N2: the card itself gets the focus, never Allow or a number (one Enter must not skip reading the
          // number), and its buttons wait the 1 s lock
          lockDecisions();
          render();
          const card = [...requestsEl.children].find((n) => n.dataset && n.dataset.device === dv.id);
          if (card && card.scrollIntoView) card.scrollIntoView({ block: 'nearest' });
          if (card) card.focus();
        }, { 'data-testid': 'remote-device-trust', title: req ? 'Check the number on its request above, then Allow'
          : 'On the phone, ask for access first; then allow its request here' });
        up.disabled = !req;
        actions.push(up);
      }
      if (dv.tier === 'trusted' && typeof rig.remote.setCharts === 'function') { // D52: lowering, no request
        const mid = btn('Make charts', () => decide(() => rig.remote.setCharts(dv.id), `${dv.name} is already gone.`),
          { 'data-testid': 'remote-device-charts', title: 'Down to charts and notes only; it stays paired' });
        mid.disabled = off;
        actions.push(mid);
      }
      if (dv.tier !== 'control') {
        const down = btn('Make control', () => decide(() => rig.remote.setControl(dv.id),
          `${dv.name} is already gone.`), { 'data-testid': 'remote-device-control',
          title: 'Back to what the basic remote can do; it stays paired' });
        down.disabled = off;
        actions.push(down);
      }
      const rm = btn('Remove', () => decide(() => rig.remote.remove(dv.id), `${dv.name} is already gone.`),
        { 'data-testid': 'remote-device-remove', title: 'Unpair it: it has to enter the code again' });
      rm.disabled = off;
      actions.push(rm);
      return h('li.st-remote-dev', { 'data-testid': 'remote-device', 'data-device': dv.id, 'data-tier': dv.tier },
        label, meta, h('span.st-inline', {}, ...actions), times, admitted);
    }));
    devicesH.hidden = devicesEl.hidden = !list.length;
  }

  function renderBasic(list) {
    const off = locked() || busy;
    basicEl.replaceChildren(...list.map((b) => {
      const rm = btn('Remove', () => decide(() => rig.remote.removePairing(b.id), 'That phone is already gone.'),
        { 'data-testid': 'remote-basic-remove', title: 'Unpair it: it has to enter the code again' });
      rm.disabled = off;
      return h('li.st-remote-dev', { 'data-testid': 'remote-basic-row', 'data-pairing': b.id },
        h('span.st-remote-dev-name', { text: `basic page${b.address ? ` · ${b.address}` : ''}` }),
        h('span.st-hint', { text: ` · ${usedAgo(b.usedSec)}` }), rm);
    }));
    basicH.hidden = basicEl.hidden = !list.length;
  }

  function renderFull() {
    const show = hasFull && !!info.on && info.v2 === true;
    fullEl.hidden = !show;
    if (info !== infoSeen) {
      infoSeen = info;
      infoAt = now();
    }
    if (!show) {
      lastReqSig = '';
      watchTimes(false);
      return;
    }
    const reqs = requestCards(info);
    const devs = deviceRows(info);
    const basic = basicRows(info);
    // S2: a list changed (a new request, one gone, a new number; remote-mac-skeptic N3: a new name or address on a
    // card, a device row added, gone or changed, a basic-page row): nothing on them can be pressed for a moment
    const sig = JSON.stringify([reqs.map((c) => [c.device, c.check, c.name, c.address, c.scope, c.picks]),
      devs.map((d) => [d.id, d.tier, d.name, d.address, d.pending, d.scope, d.approvedBy, d.admitted, d.macLimited]),
      basic.map((b) => [b.id, b.address])]);
    if (sig !== lastReqSig) {
      lastReqSig = sig;
      if (reqs.length || devs.length || basic.length) lockDecisions();
    }
    for (const k of [...choices.keys()]) if (!reqs.some((c) => `${c.device}:${c.check}` === k)) choices.delete(k);
    for (const k of [...chartsOnly.keys()]) if (!reqs.some((c) => `${c.device}:${c.check}` === k)) chartsOnly.delete(k);
    watchTimes(devs.length > 0);
    renderRequests(reqs);
    renderDevices(devs, reqs);
    renderBasic(basic);
  }

  function render() {
    if (destroyed) return;
    onToggle.set(!!info.on);
    onToggle.setDisabled(busy);
    if (approveToggle) {
      approveToggle.set(info.phonesCanApprove !== false);
      approveToggle.setDisabled(busy);
    }
    if (fullToggle) {
      fullToggle.set(!!info.fullRemote);
      fullToggle.setDisabled(busy);
    }
    newCode.disabled = busy || !info.on;
    forget.disabled = busy || !info.on || !(info.paired > 0);
    details.hidden = !info.on;
    if (info.on) {
      renderAddresses();
      renderNetwork();
      drawQr(qr, info.url ? info.qr : null);
      code.textContent = `Code ${info.code || '—'}`;
      paired.textContent = info.paired === 1 ? '1 phone paired' : `${info.paired || 0} phones paired`;
    }
    renderFull();
    startTick();
    let s = error || note;
    if (!s && info.on && info.pausedSec > 0) {
      s = `Too many wrong codes: pairing paused for ${info.pausedSec} s, and the code changed.`;
    }
    status.textContent = s;
    status.hidden = !s;
    if (typeof d.onRender === 'function') d.onRender(info); // SETTINGS2: Settings › Mac's line (remoteSummary)
  }

  async function run(fn) {
    busy = true;
    render();
    try {
      const r = await fn();
      if (r && typeof r === 'object' && !r.error) info = r;
      error = r && r.error ? String(r.error) : '';
    } finally {
      busy = false;
      render();
    }
  }

  function setEnabled(on) {
    return run(async () => {
      const r = await rig.remote.setEnabled(on);
      if (r && r.error) return { error: `Couldn’t switch the remote on: ${r.error}` };
      return r;
    });
  }

  function setFull(on) {
    note = '';
    return run(async () => {
      const r = await rig.remote.setFullRemote(on);
      if (r && r.error) return { error: `Couldn’t restart the remote: ${r.error}` };
      return r;
    });
  }

  const off = rig.remote.onInfo((i) => {
    if (i && typeof i === 'object') {
      info = i;
      render();
    }
  });
  render();
  const refresh = () => run(() => rig.remote.info());
  refresh();
  return {
    el,
    refresh,
    destroy() {
      destroyed = true;
      if (tick) T.clearInterval(tick);
      tick = null;
      if (lockTimer) T.clearTimeout(lockTimer);
      lockTimer = null;
      if (networkTimer) T.clearTimeout(networkTimer);
      networkTimer = null;
      watchTimes(false);
      off();
      onToggle.destroy();
      if (fullToggle) fullToggle.destroy();
      if (approveToggle) approveToggle.destroy();
    },
  };
}
