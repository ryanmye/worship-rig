// The full remote's page shell (D49; native/docs/lanes/REMOTE-FULL.md §4.13 "Every layout", §9 steps 5–7): a fixed
// header with the connection state, the trust badge (Control grey / Full access brass), "Mac locked" in amber,
// "Last change from …", Lock / Unlock for a trusted device and PANIC (large, never scrolled away, never in a tab bar);
// the pairing card; the stage the v6 views mount on (views.js: #view-perform / #view-edit, as main.js's index.html);
// the remote's own panels (Device: the song, Previous / Next, ask for / drop full access with the check number;
// Record and Settings: panels.js); the module switcher's places (layout.js: tab bar on a phone, rail on a tablet or
// laptop); one toast line.
// Writes go through controller.* and store.set only (CLAUDE.md module boundaries). Names from the Mac or other
// devices go in with textContent only (busv2-review S2: no innerHTML anywhere).
import { RATE_LIMITED } from './remote-controller.js';
import { CHART_REFUSED } from './remote-store.js';

/** What a refusal says (the remote's own toasts; ack errors are REMOTE-FULL §4.7's). */
export const REFUSAL_TEXT = Object.freeze({
  // switch-on review B1: with an “Ask for full access” button (needAccess), not “at the Mac”: a phone may approve too
  'not-trusted': 'Full access is needed to change that.',
  locked: 'The Mac is locked: only PANIC works from here.',
  'mac-only': 'That is only at the Mac.',
  offline: 'Not connected to the Mac.',
  // round 5 S5-2: an edit lost to the network; the phone takes the Mac's version back as soon as it can
  // views review N2: the Mac's version comes with the next base, which can take a few seconds (its 1-per-5-s budget)
  'not-saved': 'Not saved: the Mac did not get that change. The Mac’s version comes back in a moment; try again.',
  'rate-limited': 'The Mac is busy. Try again in a moment.',
  timeout: 'The Mac did not answer.',
  invalid: 'That did not work.',
  failed: 'That did not work.',
  'too-large': 'That is too big to send.',
  // D55 review S2: an Undo / Redo / Restore from a version another device changed meanwhile
  stale: 'Not done: the history changed meanwhile. Look again, then try again.',
});

/**
 * D52 page: what a refused chart write says (setChart, or a set of songs.<id>.chart). REVIEW-7 N7-3: refusals are
 * real errors once the core fix lands; held-by-other: another device's change already waits for that song.
 */
export const CHART_REFUSAL_TEXT = CHART_REFUSED;

/** D52: what an approval or New code answer says (REMOTE-FULL "Approval from a full-access phone"). */
export const APPROVE_TEXT = Object.freeze({
  'not-trusted': 'Only a phone with full access can do that.',
  // REVIEW-7 N7-2 / N7-4: the Mac's own limit is a reason now; the "heard from within 60 s" rule is gone
  'not-allowed': 'The Mac does not let this phone do that (phone approval is off at the Mac, this phone was itself '
    + 'allowed by a phone, the Mac allowed that device Charts & notes only, or it is more than this phone has).',
  'wrong-pick': 'That was not the number on their phone: the request was turned down. They can ask again shortly.',
  'rate-limited': 'Too many approvals: wait a moment (at most 4 an hour from one phone).',
  invalid: 'That request is no longer waiting.',
  offline: 'Not connected to the Mac.',
  timeout: 'The Mac did not answer.',
  failed: 'That did not work.',
});
/**
 * D52 round 7 (d4f66dc): why the Mac lowered this device ({t:'tier', tier:'control', reason}): its approver was
 * removed or timed out (S7-2's cascade), the Mac turned phone approval off, or its own full access ran out.
 */
export const TIER_REASON_TEXT = Object.freeze({
  'approver-ended': 'The phone that let you in was removed or timed out. This device is Control now.',
  'approvals-off': 'The Mac ended access given by phones. This device is Control now.',
  expired: 'Full access ended. This device is Control now.',
});
/** This device's name at the Mac (hello.name): Settings › Name, and the pairing card (switch-on review S6). */
export const NAME_KEY = 'worship-rig.remote.full.name';
/** D52: the levels by their names on the page. */
export const TIER_LABEL = Object.freeze({ control: 'Control', charts: 'Charts & notes', trusted: 'Full access' });
const SCOPE_LABEL = Object.freeze({ charts: 'Charts & notes', full: 'Full access' });
/**
 * Lane D52-ui3: is "Charts & notes only" ticked by default on this phone's approvals card for a full-access request?
 * Yes: approving from a phone is the riskier path (a stolen phone), so it grants the least by default; the person
 * unticks it to give full access. The Mac's own card grants what was asked (settings-remote.js: unticked).
 */
export const PHONE_CHARTS_ONLY = true;

const CONN_TEXT = Object.freeze({
  idle: 'Starting…', connecting: 'Connecting…', live: 'Connected', waiting: 'The Mac is busy, retrying…',
  unpaired: 'Not paired', blocked: 'Not paired',
});
/** How long a view's toast stays, by kind (main.js TOAST_MS, shorter: the phone's screen is small). */
const TOAST_MS = Object.freeze({ info: 3500, ok: 3000, warn: 5000, error: 7000 });

/**
 * h('tag.class', {attrs}, ...children): a tiny element builder (no innerHTML anywhere: names are untrusted).
 * @returns {HTMLElement}
 */
export function h(spec, attrs = {}, ...kids) {
  const [tag, ...cls] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'text') el.textContent = String(v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids) if (c) el.append(c);
  return el;
}

/**
 * @param {HTMLElement} root
 * @param {{store:object, controller:object, transport:object, pairCode?:string|null}} ctx
 * @returns {{render():void, refused(error:string, what:string, detail?:string):void,
 *   note(text:string, ms?:number):void, toast(msg:string, kind?:string, opts?:object):void, destroy():void,
 *   el:HTMLElement, setRequests(list:object[]):void, chartHeld(songId:string):void, tierEnded(reason:string):void,
 *   els:{perform:HTMLElement, edit:HTMLElement, views:HTMLElement, body:HTMLElement, header:HTMLElement,
 *   panels:HTMLElement, device:HTMLElement}, onRender(fn:Function):Function}}
 */
export function mountShell(root, ctx) {
  const { store, controller, transport } = ctx;
  const offs = [];
  const renderers = new Set();
  let trust = { pending: false, check: null, sec: null, error: null, scope: null };
  let noteTimer = null;
  let busyUntil = 0; // views review N10: the play bar says "loading…" until then

  // ---- header (fixed; PANIC never in a tab bar, never scrolled away: §4.13)
  const conn = h('span.rf-conn', { 'data-testid': 'rf-conn', role: 'status' });
  const tierBadge = h('button.rf-tier', { type: 'button', 'data-testid': 'rf-tier',
    title: 'This device’s access: tap for the Device panel',
    onclick: () => openAccess() }); // switch-on review B1: it used to dispatch on #app, which layout.js never hears
  // §9 step 9: the Mac's output meter (views.js outMeter, mounted with the views), on Play in every layout (the Mac
  // shows it in main.js's top bar, which the remote does not mount); hidden, it reads nothing (meterClock)
  const outMeterSlot = h('span.rf-out-meter', { 'data-testid': 'rf-out-meter', hidden: true });
  const lockBadge = h('span.rf-lock', { 'data-testid': 'rf-lock', text: 'Mac locked', hidden: true });
  const editedTop = h('span.rf-edited-top', { 'data-testid': 'rf-edited-top', hidden: true });
  // §4.3 Lock overlay: a trusted device's views see no Lock; the header carries the Mac's real one, and its button
  const lockBtn = h('button.rf-btn.rf-lockbtn', { type: 'button', 'data-testid': 'rf-lock-btn', hidden: true,
    onclick: () => store.set('settings.performLock', !store.rawLocked()) });
  const panic = h('button.rf-panic', {
    type: 'button', 'data-testid': 'rf-panic', 'aria-label': 'PANIC: stop all sound', text: 'PANIC',
    onclick: () => controller.panic(),
  });
  const header = h('header.rf-header', { 'data-testid': 'rf-header' },
    h('div.rf-status', {}, conn, tierBadge, lockBadge, editedTop, outMeterSlot), lockBtn, panic);

  // ---- pairing
  const code = h('input.rf-code', {
    'data-testid': 'rf-code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6',
    placeholder: '6-digit code', 'aria-label': 'Pairing code',
  });
  const pairNote = h('p.rf-pair-note', { 'data-testid': 'rf-pair-note' });
  // switch-on review S6: optional, so a request reads "Sam's iPhone" rather than "iPhone #3"; the last name used is
  // filled in, and Pair keeps it before the first hello carries it
  let lastName = '';
  try {
    lastName = localStorage.getItem(NAME_KEY) || '';
  } catch {
    lastName = '';
  }
  const nameIn = h('input.rf-in.rf-pair-name', { type: 'text', maxlength: '40', 'data-testid': 'rf-pair-name',
    value: lastName, placeholder: 'Your name (optional), e.g. Sam’s iPhone', autocomplete: 'nickname',
    'aria-label': 'Your name (optional): the Mac shows it with your requests' });
  const pairBtn = h('button.rf-btn', { type: 'button', 'data-testid': 'rf-pair-btn', text: 'Pair', onclick: pairNow });
  const pairCard = h('section.rf-card.rf-pair', { 'data-testid': 'rf-pair', hidden: true },
    h('h2', { text: 'Pair with the Mac' }),
    h('p', { text: 'Enter the code shown in Settings › Mac › Remote on the Mac.' }),
    h('div.rf-row', {}, code, pairBtn), h('div.rf-row', {}, nameIn), pairNote,
    h('p.rf-foot', {}, h('a', { href: '/basic/', 'data-testid': 'rf-basic-link', text: 'Basic page' })));
  let pairing = false;
  async function pairNow() {
    const c = code.value.replace(/\D/g, '');
    if (c.length !== 6 || pairing) {
      pairNote.textContent = 'The code is 6 digits.';
      return;
    }
    pairing = true;
    const nm = nameIn.value.trim();
    if (nm) {
      try {
        localStorage.setItem(NAME_KEY, nm);
      } catch {
        /* storage blocked: the Mac names it from the browser */
      }
    }
    pairNote.textContent = 'Pairing…';
    const r = await transport.pair(c);
    pairing = false;
    pairNote.textContent = r.ok ? '' : r.message;
    if (r.ok) code.value = '';
  }
  code.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') pairNow();
  });
  // §3.1 "Banners: read, one header strip": the Mac in trouble (its sound stalled, its library not saving), from the
  // ctl's allowlisted status (busv2-review B1: no Mac message text); Restart audio for a trusted device (§3.2)
  const bannerText = h('span.rf-banner-t', { 'data-testid': 'rf-banner-text' });
  const bannerBtn = h('button.rf-btn.rf-banner-b', { type: 'button', 'data-testid': 'rf-banner-restart',
    text: 'Restart audio', onclick: () => controller.restartAudio() });
  const banner = h('div.rf-banner', { 'data-testid': 'rf-banner', role: 'alert', hidden: true }, bannerText, bannerBtn);
  const waitCard = h('section.rf-card.rf-waitcard', { 'data-testid': 'rf-wait', hidden: true },
    h('p.rf-meta', { text: 'Waiting for the Mac…' }));

  // ---- the Device panel: the song, Previous / Next (D34), full access, Lock
  const song = h('h1.rf-song', { 'data-testid': 'rf-song' });
  const meta = h('p.rf-meta', { 'data-testid': 'rf-song-meta' });
  const prev = h('button.rf-btn.rf-nav', { type: 'button', 'data-testid': 'rf-prev', 'aria-label': 'Previous song',
    text: '◀︎ Previous', onclick: () => controller.prevSong() });
  const next = h('button.rf-btn.rf-nav', { type: 'button', 'data-testid': 'rf-next', 'aria-label': 'Next song',
    text: 'Next ▶︎', onclick: () => controller.nextSong() });
  const hint = h('p.rf-hint', { 'data-testid': 'rf-hint', role: 'status' });
  // D52: the scope chooser. Control asks for "Edit charts & notes" or "Full access"; Charts & notes asks for full
  // access or drops to Control; full access drops to Charts & notes or to Control (lowering needs no request)
  const trustBtn = h('button.rf-btn.rf-trust', { type: 'button', 'data-testid': 'rf-trust', onclick: toggleTrust });
  const trustBtn2 = h('button.rf-btn.rf-trust', { type: 'button', 'data-testid': 'rf-trust-charts',
    onclick: () => (['trusted', 'control'].includes(transport.tier) ? ask('charts')
      : transport.send({ t: 'trust', want: false })) });
  const check = h('p.rf-check', { 'data-testid': 'rf-check', hidden: true });
  const lockBtn2 = h('button.rf-btn', { type: 'button', 'data-testid': 'rf-lock-btn2', hidden: true,
    onclick: () => store.set('settings.performLock', !store.rawLocked()) });
  const edited = h('p.rf-edited', { 'data-testid': 'rf-edited', hidden: true });
  const tierText = h('p.rf-tiertext', { 'data-testid': 'rf-tiertext' });
  // D52: a full-access phone shows the pairing code (newCode: it opens the pairing window and rolls the code, as the
  // Mac's New code, but never reopens one two Removes closed). The code and its link; no QR here (the core draws the
  // Mac's QR matrix for Settings only, and the page has no QR encoder)
  const codeBtn = h('button.rf-btn', { type: 'button', 'data-testid': 'rf-newcode', text: 'Pairing code',
    onclick: newCode });
  const codeOut = h('p.rf-code-out', { 'data-testid': 'rf-newcode-out', hidden: true });
  const codeRow = h('div.rf-row', { 'data-testid': 'rf-newcode-row', hidden: true }, codeBtn);
  async function newCode() {
    codeBtn.disabled = true;
    const ack = await transport.request({ t: 'newCode' });
    codeBtn.disabled = false;
    const r = ack && ack.ok && ack.ret;
    codeOut.hidden = false;
    if (r && typeof r.code === 'string') {
      const mins = Number.isFinite(r.sec) ? Math.max(1, Math.round(r.sec / 60)) : null;
      codeOut.replaceChildren(h('b.rf-code-big', { 'data-testid': 'rf-newcode-code', text: r.code }),
        h('span', { text: ' · or open ' }), h('span.rf-code-url', { 'data-testid': 'rf-newcode-url',
          text: String(r.url || '') }),
        h('span', { text: mins ? ` · for ${mins} min` : '' }));
    } else codeOut.textContent = APPROVE_TEXT[(ack && ack.error) || 'failed'] || APPROVE_TEXT.failed;
  }
  const mainCard = h('section.rf-card.rf-main.rf-panel', { 'data-testid': 'rf-main', 'data-panel': 'device',
    hidden: true },
  song, meta, h('div.rf-row.rf-navrow', {}, prev, next), hint, edited,
  h('h2.rf-sub', { text: 'This device' }), tierText,
  h('div.rf-row', {}, trustBtn2, trustBtn, lockBtn2), check, codeRow, codeOut,
  h('p.rf-foot', {}, h('a', { href: '/basic/', 'data-testid': 'rf-basic-link2', text: 'Basic page' })));

  // ---- Play's song row on a phone (D34: Previous / Next is the remote's first job; the v6 song bar has no arrows)
  const playPrev = h('button.rf-btn.rf-pnav', { type: 'button', 'data-testid': 'rf-play-prev',
    'aria-label': 'Previous song', text: '◀︎', onclick: () => controller.prevSong() });
  const playNext = h('button.rf-btn.rf-pnav', { type: 'button', 'data-testid': 'rf-play-next',
    'aria-label': 'Next song', text: '▶︎', onclick: () => controller.nextSong() });
  const playAt = h('span.rf-play-at', { 'data-testid': 'rf-play-at' });
  const playbar = h('div.rf-playbar', { 'data-testid': 'rf-playbar' }, playPrev, playAt, playNext);

  // ---- the stage the views mount on (main.js's index.html: #view-perform, #view-edit)
  const perform = h('div.view.view-perform', { id: 'view-perform', 'data-testid': 'rf-view-perform' });
  const editEl = h('div.view.view-edit', { id: 'view-edit', 'data-testid': 'rf-view-edit', hidden: true });
  const views = h('div.views.rf-views', { id: 'views', 'data-testid': 'rf-views', hidden: true }, perform, editEl);
  const panels = h('div.rf-panels', { 'data-testid': 'rf-panels' }, mainCard);
  const toastEl = h('p.rf-toast', { 'data-testid': 'rf-toast', role: 'status', 'aria-live': 'polite' });
  // views review S4: the stage (play bar, views, the remote's panels over them) is its own box under the banner, so a
  // banner moves it down instead of covering a panel's heading (Notes' song, Device's song name)
  const stage = h('div.rf-stage', { 'data-testid': 'rf-stage' }, playbar, views, panels);
  // D52: requests a full-access phone may answer, and a held chart (the chooser)
  const approvals = h('section.rf-approvals', { 'data-testid': 'rf-approvals', hidden: true, 'aria-live': 'polite' });
  const heldText = h('span.rf-held-t', { 'data-testid': 'rf-held-text' });
  const heldShow = h('button.rf-btn', { type: 'button', 'data-testid': 'rf-held-show', text: 'Show new chart',
    onclick: showHeld });
  const heldKeep = h('button.rf-btn', { type: 'button', 'data-testid': 'rf-held-keep',
    text: 'Keep current until the song ends', onclick: () => {
      keptHeld = heldKey(controller.ctl && controller.ctl.chartPending);
      render();
    } });
  // the peek (`get pendingChart`, charts and full access): the held chart's text, read-only, under the line
  let peekFor = null; // the song the line is about now
  let peekShown = null; // the song whose held chart the peek shows
  const peekText = h('pre.rf-held-peek', { 'data-testid': 'rf-held-peek-text', hidden: true });
  const heldPeek = h('button.rf-btn', { type: 'button', 'data-testid': 'rf-held-peek', text: 'See the new chart',
    onclick: () => peek() });
  const heldLine = h('div.rf-held', { 'data-testid': 'rf-held', role: 'status', hidden: true }, heldText,
    h('span.rf-held-acts', {}, heldPeek, heldShow, heldKeep), peekText);
  // switch-on review S3: Full remote was switched off at the Mac (the static route is gone): say so, and offer the
  // basic page, which a server without Full remote serves at `/` (its /basic/ is gone too)
  const goneCard = h('section.rf-card.rf-gone', { 'data-testid': 'rf-gone', hidden: true },
    h('h2', { text: 'Full remote was turned off at the Mac' }),
    h('p', { text: 'The basic remote (song, snapshots, drone, PANIC) still works. Pair it with the Mac’s code.' }),
    h('p', {}, h('a.rf-btn.rf-primary', { href: '/', 'data-testid': 'rf-gone-basic', text: 'Open the basic remote' })));
  const body = h('main.rf-body', {}, goneCard, banner, approvals, heldLine, pairCard, waitCard, stage);
  const el = h('div.rf', { 'data-testid': 'rf' }, header, body, toastEl);
  root.replaceChildren(el);

  function toggleTrust() {
    if (transport.tier === 'trusted') transport.send({ t: 'trust', want: false });
    else ask('full');
  }
  /** D52: ask for a level (a pending request answers with its check number and scope). */
  function ask(scope) {
    transport.send({ t: 'trust', want: true, scope });
  }
  // ---- D52: requests to answer (a full-access phone), and held charts
  let requests = [];
  let requestsAt = 0; // S2's rule: no decision within 1 s of the list changing
  let approveMsg = '';
  const heldKey = (cp) => (cp ? `${cp.songId}|${cp.by}` : null);
  let keptHeld = null; // the held chart this phone said Keep to
  let myHeld = null; // {songId, state}: this device's own chart edit the Mac holds (or just applied / dropped)
  function setRequests(list) {
    requests = Array.isArray(list) ? list.filter((r) => r && typeof r.device === 'string') : [];
    requestsAt = Date.now();
    approveMsg = '';
    renderApprovals();
    setTimeout(renderApprovals, 1050);
  }
  async function decide(r, check, chartsOnly) {
    const msg = check === null ? { t: 'deny', device: r.device }
      : { t: 'allow', device: r.device, check, ...(chartsOnly ? { scope: 'charts' } : {}) };
    approvals.dataset.busy = '1';
    const ack = await transport.request(msg);
    delete approvals.dataset.busy;
    // switch-on review S6: say what was given ("Allowed Sam's iPhone: Charts & notes."), not only who
    const given = chartsOnly || r.scope === 'charts' ? SCOPE_LABEL.charts : SCOPE_LABEL.full;
    approveMsg = ack && ack.ok ? (check === null ? `Not now: ${r.name || 'the device'} was told.`
      : `Allowed ${r.name || 'the device'}: ${given}.`) : APPROVE_TEXT[(ack && ack.error) || 'failed']
      || APPROVE_TEXT.failed;
    renderApprovals();
  }
  const onlyCharts = new Map(); // device → the "Charts & notes only" box, kept across renders
  // lane D52-ui3 (Ryan: "do what you think is right"): ticked unless this phone unticked it (PHONE_CHARTS_ONLY)
  const chartsOnlyOf = (dev) => (onlyCharts.has(dev) ? onlyCharts.get(dev) : PHONE_CHARTS_ONLY);
  let approvalsKey = '';
  function renderApprovals() {
    const show = transport.state === 'live' && transport.tier === 'trusted' && (requests.length || approveMsg);
    approvals.hidden = !show;
    if (!show) { approvalsKey = ''; return; }
    const fresh = Date.now() - requestsAt < 1000;
    // Every shell render calls this: rebuild only when what it shows changes, so a ticked box and the
    // buttons under a finger survive (D52 page).
    const key = JSON.stringify([requests, approveMsg, fresh]);
    if (key === approvalsKey) return;
    approvalsKey = key;
    for (const dev of [...onlyCharts.keys()]) if (!requests.some((r) => r.device === dev)) onlyCharts.delete(dev);
    const rows = requests.map((r) => {
      const scope = r.scope === 'charts' ? 'charts' : 'full';
      // REVIEW-7 N7-2: the Mac limited this device to Charts & notes; a phone grants no more (the core refuses it)
      const capped = scope === 'full' && r.macLimited === true;
      const only = scope === 'full' && !capped ? h('input', { type: 'checkbox',
        'data-testid': `rf-approve-only-${r.device}`, onchange: (e) => onlyCharts.set(r.device, e.target.checked) })
        : null;
      if (only) only.checked = chartsOnlyOf(r.device);
      const picks = (Array.isArray(r.picks) ? r.picks : []).map((n) => h('button.rf-btn.rf-pick', {
        type: 'button', 'data-testid': `rf-pick-${r.device}-${n}`, text: String(n), disabled: fresh,
        onclick: () => decide(r, n, capped || (scope === 'full' && chartsOnlyOf(r.device))) }));
      // REVIEW-7 N7-1 / N7-4: the picks only prove anything if the approver reads the number off the guest's own
      // screen (the three are the same for the device's whole session now); no timing rule is offered as one
      return h('div.rf-req', { 'data-testid': `rf-req-${r.device}` },
        h('p.rf-req-t', { text: `${r.name || 'A device'}${r.address ? ` · ${r.address}` : ''} asks for `
          + `${SCOPE_LABEL[scope]}.` }),
        h('p.rf-hint', { 'data-testid': `rf-req-hint-${r.device}`, text: 'Look at their screen and tap the '
          + 'number it shows. If you can’t see their screen, tap Not now.' }),
        h('div.rf-row', {}, ...picks, h('button.rf-btn', { type: 'button', 'data-testid': `rf-deny-${r.device}`,
          text: 'Not now', disabled: fresh, onclick: () => decide(r, null, false) })),
        only ? h('label.rf-req-only', {}, only, h('span', { text: ' Charts & notes only' })) : null,
        capped ? h('p.rf-hint', { 'data-testid': `rf-approve-capped-${r.device}`, text: 'The Mac allowed this '
          + 'device Charts & notes only, so that is what a phone can give it.' }) : null);
    });
    // switch-on review S1: replaceChildren writes a null child as the text "null" (h() drops it, replaceChildren
    // doesn't)
    approvals.replaceChildren(...[h('h2', { text: 'Requests' }), ...rows,
      approveMsg ? h('p.rf-hint', { 'data-testid': 'rf-approve-msg', text: approveMsg }) : null].filter(Boolean));
  }
  /** Show the held chart now (`act applyPendingChart`, full access). */
  async function showHeld() {
    const cp = controller.ctl && controller.ctl.chartPending;
    if (!cp) return;
    heldShow.disabled = true;
    const ok = await controller.applyPendingChart(cp.songId);
    heldShow.disabled = false;
    // d4f66dc (S7-1): false = its author lost access meanwhile; the core drops it (ev dropped says why)
    if (ok === false) {
      note(`Not shown: ${cp.name || 'the phone that wrote it'} no longer has access to charts.`, 5000, 'warn');
    }
  }
  /** D52: show (or hide) the held chart's text: `get pendingChart` answers {songId, by, name, chart} or null. */
  async function peek() {
    if (peekShown && peekShown === peekFor) {
      peekShown = null;
      return render();
    }
    const songId = peekFor;
    if (!songId) return;
    heldPeek.disabled = true;
    const ack = await transport.request({ t: 'get', what: 'pendingChart', arg: songId });
    heldPeek.disabled = false;
    const ret = ack && ack.ok ? ack.ret : null;
    const chart = ret && typeof ret === 'object' && ret.chart && typeof ret.chart === 'object' ? ret.chart : null;
    if (!chart || typeof chart.text !== 'string') {
      note('The Mac holds no new chart for that song now.', 3000, 'info');
      peekShown = null;
    } else {
      peekText.textContent = chart.text;
      peekShown = songId;
    }
    render();
  }
  const HELD_TEXT = Object.freeze({
    held: 'Saved. It goes to the Mac’s screen after this song.',
    waitingUnlock: 'Saved. Waiting until Lock is off.',
    applied: 'Your chart is on the Mac’s screen now.',
    failed: 'The Mac could not take your chart.',
  });
  // REVIEW-7 S7-1 / N7-5 (d4f66dc): why a held chart went (ev chartPending `dropped` with `reason`, or `replaced`)
  const DROPPED_WHY = Object.freeze({
    'author-gone': 'that device was removed at the Mac',
    'author-lowered': 'that device no longer has Charts & notes',
    'mac-edit': 'the Mac changed the chart',
    replaced: 'a newer change replaced it',
  });
  const MY_DROPPED = Object.freeze({
    'author-gone': 'Your waiting change was discarded: this device was removed at the Mac.',
    'author-lowered': 'Your waiting change was discarded: this device no longer has Charts & notes.',
    'mac-edit': 'Your waiting change was discarded: the Mac changed the chart.',
    replaced: 'Your waiting change was replaced by a newer one.',
  });
  const droppedText = (reason) => MY_DROPPED[reason] || 'Your waiting change was discarded at the Mac.';
  const replacedText = (who) => (who ? `Your waiting change was replaced by ${who}.` : MY_DROPPED.replaced);
  let otherEnded = null; // {text, at}: a full-access phone is told when someone's held chart went (8 s on the line)
  /** The held chart in ctl is this device's own, and its song ended under Lock (ctl chartPending.waiting). */
  const waitsUnlock = (songId) => {
    const cp = controller.ctl && controller.ctl.chartPending;
    return !!(cp && cp.songId === songId && cp.waiting === 'unlock');
  };
  /** D52 round 7: the Mac lowered this device and said why ({t:'tier', reason}). */
  function tierEnded(reason) {
    const text = TIER_REASON_TEXT[reason];
    if (text) note(text, 8000, 'warn');
  }
  /** D52: this device's chart write was held (remote-store onChartHeld). */
  function chartHeld(songId) {
    myHeld = { songId, state: 'held' };
    note(HELD_TEXT.held, 5000, 'ok');
    render();
  }
  function renderHeld(tier) {
    const cp = controller.ctl && controller.ctl.chartPending;
    const name = (id) => (store.seq !== null && store.getSong(id) ? store.getSong(id).name : 'this song');
    const show = (songId) => {
      heldLine.hidden = false;
      peekFor = songId;
      heldPeek.hidden = !songId;
      heldPeek.textContent = peekShown && peekShown === songId ? 'Hide the new chart' : 'See the new chart';
      peekText.hidden = !(peekShown && peekShown === songId);
    };
    if (tier === 'trusted' && cp && heldKey(cp) !== keptHeld && cp.by !== transport.device) {
      show(cp.songId);
      heldText.textContent = `${cp.name || 'A phone'} updated the chart of ${name(cp.songId)}: `
        + (cp.waiting === 'unlock' ? 'waiting until Lock is off.' : 'it waits for the song to end.');
      heldShow.hidden = false;
      heldKeep.hidden = false;
      return;
    }
    // newer news first: someone's held chart went (unless this device's own edit is still held)
    if (tier === 'trusted' && !(myHeld && myHeld.state === 'held') && otherEnded && Date.now() - otherEnded.at < 8000) {
      show(null);
      heldText.textContent = otherEnded.text;
      heldShow.hidden = true;
      heldKeep.hidden = true;
      return;
    }
    if (myHeld) {
      show(myHeld.state === 'held' ? myHeld.songId : null);
      heldText.textContent = myHeld.state === 'held' ? `Your chart edit of ${name(myHeld.songId)}: `
        + (waitsUnlock(myHeld.songId) ? HELD_TEXT.waitingUnlock : HELD_TEXT.held)
        : myHeld.state === 'dropped' ? droppedText(myHeld.reason)
          : myHeld.state === 'replaced' ? replacedText(myHeld.by) : HELD_TEXT[myHeld.state] || '';
      heldShow.hidden = true;
      heldKeep.hidden = true;
      return;
    }
    heldLine.hidden = true;
    peekFor = null;
    peekShown = null;
  }

  /**
   * One line over the stage; with `action` ({label, run, testid?}) a button in it (switch-on review B1: a hint that
   * says what is missing also offers to ask for it).
   */
  function note(text, ms = 3000, kind = 'info', action = null) {
    toastEl.textContent = text || '';
    if (text && action) {
      toastEl.append(' ', h('button.rf-btn.rf-toast-act', { type: 'button', 'data-testid': action.testid
        || 'rf-toast-act', text: action.label, onclick: () => {
        note('');
        action.run();
      } }));
    }
    toastEl.dataset.kind = kind;
    if (noteTimer !== null) clearTimeout(noteTimer);
    noteTimer = text ? setTimeout(() => {
      noteTimer = null;
      toastEl.textContent = '';
    }, ms) : null;
  }
  /** Switch-on review B1: open the Device panel (the access request, the check number); layout.js listens on el. */
  function openAccess() {
    el.dispatchEvent(new CustomEvent('rf-module', { detail: { id: 'device' } }));
  }
  /**
   * Switch-on review B1: "Full access is needed to <what>." with a button that asks for it (unless a request is
   * already waiting) and opens the Device panel, where the check number shows. Below full access only.
   * @param {string} what  e.g. 'edit', 'use the Song bank'
   */
  function needAccess(what) {
    const waiting = trust.pending && trust.scope !== 'charts';
    note(`Full access is needed to ${what}.`, 6000, 'info', { testid: 'rf-ask-full',
      label: waiting ? 'See the request' : 'Ask for full access', run: () => {
        if (transport.state === 'live' && transport.tier !== 'trusted' && !waiting) ask('full');
        openAccess();
      } });
  }
  /** A view's toast (main.js toast's signature): one line over the stage. */
  function toast(msg, kind = 'info', opts = {}) {
    const text = String(msg ?? '').trim();
    if (!text) return;
    note(text, Number(opts && opts.ms) || TOAST_MS[kind] || TOAST_MS.info, kind);
  }

  function render() {
    const st = transport.state;
    const live = st === 'live';
    const tier = transport.tier;
    const c = controller.ctl;
    const locked = store.macLocked ? store.macLocked() : store.rawLocked();
    const based = store.seq !== null;
    conn.textContent = CONN_TEXT[st] || st;
    conn.dataset.state = st;
    el.dataset.state = st;
    // views review B1: the last known tier while reconnecting (the Control look must not drop and come back)
    el.dataset.tier = (live ? tier : store.knownTier) || '';
    el.dataset.macLocked = String(live && locked);
    tierBadge.textContent = live ? TIER_LABEL[tier] || 'Control' : '';
    tierBadge.dataset.tier = live ? tier : '';
    tierBadge.hidden = !live;
    lockBadge.hidden = !(live && locked);
    // D52: below full access a locked Mac takes PANIC only; D55 (Ryan 2026-11-29): Charts & notes keeps its charts and
    // notes there
    lockBadge.textContent = (c && c.screenLocked && !c.locked ? 'Mac screen locked' : 'Mac locked')
      + (tier === 'trusted' ? '' : tier === 'charts' ? ' · charts, notes and PANIC' : ' · PANIC only');
    pairCard.hidden = !(st === 'unpaired' || st === 'blocked');
    waitCard.hidden = !pairCard.hidden || based || st === 'idle';
    el.dataset.paired = String(pairCard.hidden && st !== 'idle');
    mainCard.hidden = pairCard.hidden === false || st === 'idle';
    const cur = based ? store.currentSong() : null;
    song.textContent = cur ? cur.name : live ? 'Waiting for the Mac…' : '';
    const ids = based ? store.navIds() : [];
    const at = cur ? ids.indexOf(cur.id) : -1;
    const ss = c && c.status;
    meta.textContent = cur ? [at >= 0 ? `Song ${at + 1} of ${ids.length}` : '', ss && ss.loading ? 'loading…' : '']
      .filter(Boolean).join(' · ') : '';
    // control under Lock: only PANIC (R12); trusted works through Lock (D49)
    const navOk = live && (tier === 'trusted' || !locked);
    prev.disabled = !navOk;
    next.disabled = !navOk;
    playPrev.disabled = !navOk;
    playNext.disabled = !navOk;
    // views review N10: a Next pressed while the last one loads says "loading…" here too, not only in the toast
    const busy = ss && ss.loading ? 'loading…' : Date.now() < busyUntil ? 'loading…' : '';
    playAt.textContent = cur ? [at >= 0 ? `${at + 1} / ${ids.length}` : '', busy].filter(Boolean).join(' · ') : '';
    panic.disabled = false;
    trustBtn.hidden = !live;
    trustBtn2.hidden = !live;
    const waiting = tier !== 'trusted' && trust.pending;
    trustBtn.textContent = tier === 'trusted' ? 'Drop full access' : waiting && trust.scope !== 'charts'
      ? 'Waiting for full access…' : tier === 'charts' ? 'Ask for full access' : 'Full access';
    trustBtn2.textContent = tier === 'trusted' ? 'Keep charts & notes only' : tier === 'charts' ? 'Drop to Control'
      : waiting && trust.scope === 'charts' ? 'Waiting for charts & notes…' : 'Edit charts & notes';
    trustBtn.disabled = waiting && trust.scope !== 'charts';
    trustBtn2.disabled = tier === 'control' && waiting && trust.scope === 'charts';
    tierText.textContent = !live ? '' : tier === 'trusted'
      ? 'Full access: this device can edit songs, sounds, setlists, charts and notes, also while the Mac is locked.'
      : tier === 'charts'
        ? 'Charts & notes: this device can view, write and import charts and notes, change songs and snapshots, turn '
          + 'the drone on or off and PANIC. Everything else is read-only here. While the Mac is locked: charts, notes '
          + 'and PANIC.'
        : 'Control: this device can change songs and snapshots, turn the drone on or off and PANIC. Everything else '
          + 'is read-only here: ask for Charts & notes to fix a chart, or Full access for everything.';
    check.hidden = !(live && tier !== 'trusted' && trust.pending && trust.check);
    const asked = SCOPE_LABEL[trust.scope] || SCOPE_LABEL.full;
    check.textContent = trust.check ? `Check number ${trust.check} (asking for ${asked}): at the Mac (Settings › Mac `
      + '› Remote) or on a phone with full access, Allow the request with this number.' : '';
    codeRow.hidden = !(live && tier === 'trusted');
    if (codeRow.hidden) codeOut.hidden = true;
    renderHeld(tier);
    renderApprovals();
    const lockText = store.rawLocked() ? 'Unlock the Mac' : 'Lock the Mac';
    lockBtn.hidden = !(live && tier === 'trusted');
    lockBtn.textContent = store.rawLocked() ? 'Unlock' : 'Lock';
    lockBtn.setAttribute('aria-label', lockText);
    lockBtn.setAttribute('aria-pressed', String(store.rawLocked()));
    lockBtn2.hidden = lockBtn.hidden;
    lockBtn2.textContent = lockText;
    const stalled = !!(live && ss && (ss.audio === 'stalled' || ss.audio === 'restarting'));
    const notSaving = !!(live && ss && ss.library && ss.library.readOnly);
    banner.hidden = !(stalled || notSaving);
    bannerText.textContent = stalled ? (ss.audio === 'restarting' ? 'The Mac’s sound is restarting…'
      : 'The Mac’s sound has stopped.') : notSaving ? 'The Mac is not saving changes right now.' : '';
    bannerBtn.hidden = !(stalled && ss.audio === 'stalled' && tier === 'trusted');
    const ed = c && c.edited;
    const other = !!(ed && ed.device && ed.device !== transport.device && ed.name);
    edited.hidden = !other;
    edited.textContent = other ? `Last change from ${ed.name}` : '';
    editedTop.hidden = !other;
    editedTop.textContent = other ? `Edited from ${ed.name}` : '';
    for (const fn of [...renderers]) fn();
  }

  /** A write or press refused here or by the Mac: a short note (a chart's says it was not saved, and why). */
  function refused(error, what, detail) {
    if (error === 'not-trusted' && transport.tier !== 'trusted' && !/chart|^setChart$/.test(what || '')) {
      return needAccess('change that');
    }
    const chart = what === 'setChart' || /^songs\.[^.]+\.chart$/.test(what || '');
    const text = chart && typeof detail === 'string' && detail && detail.length <= 200 ? `Not saved: ${detail}`
      : chart && CHART_REFUSAL_TEXT[error] ? CHART_REFUSAL_TEXT[error] : REFUSAL_TEXT[error] || REFUSAL_TEXT.failed;
    note(text, chart ? 5000 : 3500, 'warn');
  }

  // ---- wiring
  offs.push(store.subscribe(() => render()));
  for (const type of ['status', 'lock', 'ctl', 'edited']) offs.push(controller.on(type, () => render()));
  /** The line about this device's own edit says what became of it for 8 s, then goes. */
  const clearMineLater = () => setTimeout(() => {
    if (myHeld && myHeld.state !== 'held') myHeld = null;
    render();
  }, 8000);
  // D52: ev chartPending (held / applied / dropped / failed): this device's own edit says what became of it
  offs.push(controller.on('chartPending', (d) => {
    if (!d || !d.songId) return render();
    const song = store.seq !== null && store.getSong(d.songId) ? store.getSong(d.songId).name : 'a song';
    if (d.by !== transport.device) {
      // a full-access phone: someone's held chart went without being shown (it says who and why)
      if (d.state === 'dropped' && transport.tier === 'trusted') {
        otherEnded = { at: Date.now(), text: `${d.name || 'A phone'}’s waiting chart for ${song} was discarded: `
          + `${DROPPED_WHY[d.reason] || 'the Mac dropped it'}.` };
        setTimeout(render, 8050);
      }
      return render();
    }
    if (d.state === 'held') myHeld = { songId: d.songId, state: 'held' };
    else if (myHeld && myHeld.songId === d.songId) {
      const reason = typeof d.reason === 'string' ? d.reason : null;
      const by = d.state === 'replaced' && typeof d.replacedByName === 'string' ? d.replacedByName : null;
      myHeld = { songId: d.songId, state: d.state, reason, by };
      note(d.state === 'dropped' ? droppedText(reason) : d.state === 'replaced' ? replacedText(by)
        : HELD_TEXT[d.state] || '', 5000, d.state === 'applied' ? 'ok' : 'warn');
      clearMineLater();
    }
    return render();
  }));
  offs.push(controller.on('busy', (d) => { // pending UX decision (RATE_LIMITED): a hint, press again; never queued
    if (RATE_LIMITED.mode !== 'hint') return;
    const song = d && (d.fn === 'nextSong' || d.fn === 'prevSong');
    const text = song ? 'loading…' : 'busy…';
    hint.textContent = text;
    note(text, RATE_LIMITED.hintMs);
    if (song) {
      busyUntil = Date.now() + RATE_LIMITED.hintMs;
      render();
    }
    setTimeout(() => {
      hint.textContent = '';
      render();
    }, RATE_LIMITED.hintMs);
  }));
  const onState = (e) => {
    const d = e.detail || {};
    if (d.state === 'unpaired' || d.state === 'blocked') {
      if (d.message) pairNote.textContent = d.message;
      if (ctx.pairCode && !code.value) code.value = ctx.pairCode; // offered, never sent by itself here
      trust = { pending: false, check: null, sec: null, error: null, scope: null };
      requests = [];
    }
    render();
  };
  const onTrust = (e) => {
    const m = e.detail || {};
    const askedFor = SCOPE_LABEL[trust.scope] || SCOPE_LABEL.full; // switch-on review S7: the scope asked for
    trust = { pending: !!m.pending, check: m.check ?? trust.check, sec: m.sec ?? null, error: m.error || null,
      scope: m.scope || (m.pending ? trust.scope || 'full' : null) };
    if (m.error === 'wait') note(`Not now at the Mac. You can ask again in ${m.waitSec || 30} seconds.`, 5000);
    else if (m.error === 'rate-limited') note('Wait a moment before asking again.');
    else if (!m.pending && !m.error) note(`The request for ${askedFor} ended.`);
    render();
  };
  const onTier = () => {
    trust = { pending: false, check: null, sec: null, error: null, scope: null };
    if (transport.tier !== 'trusted') requests = [];
    render();
  };
  const onWelcome = (e) => { // a request still waiting at the Mac comes back with its check number (welcome.check)
    const m = e.detail || {};
    trust = { pending: Number.isInteger(m.check), check: m.check ?? null, sec: null, error: null,
      scope: m.scope || null };
    render();
  };
  transport.addEventListener('state', onState);
  transport.addEventListener('trust', onTrust);
  transport.addEventListener('tier', onTier);
  transport.addEventListener('welcome', onWelcome);
  offs.push(() => {
    transport.removeEventListener('state', onState);
    transport.removeEventListener('trust', onTrust);
    transport.removeEventListener('tier', onTier);
    transport.removeEventListener('welcome', onWelcome);
  });
  render();

  return {
    el, render, refused, note, toast, setRequests, chartHeld, tierEnded, needAccess, openAccess,
    /** Switch-on review S3: Full remote is off at the Mac: the card instead of the page. */
    fullRemoteOff() {
      el.dataset.gone = 'true';
      goneCard.hidden = false;
    },
    /** §9 step 9: put the views' output meter in the play bar (once the views mounted). @param {HTMLElement} m */
    setOutMeter(m) {
      outMeterSlot.replaceChildren(m);
      outMeterSlot.hidden = !m;
    },
    els: { perform, edit: editEl, views, body, stage, header, panels, device: mainCard },
    /** Run `fn` after every render (layout.js, panels.js). @returns {Function} off */
    onRender(fn) {
      renderers.add(fn);
      return () => renderers.delete(fn);
    },
    destroy() {
      for (const off of offs.splice(0)) off();
      el.remove();
    },
  };
}
