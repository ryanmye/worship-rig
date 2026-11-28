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

/** What a refusal says (the remote's own toasts; ack errors are REMOTE-FULL §4.7's). */
export const REFUSAL_TEXT = Object.freeze({
  'not-trusted': 'Ask at the Mac for full access to change that.',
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
});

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
 * @returns {{render():void, refused(error:string, what:string):void, note(text:string, ms?:number):void,
 *   toast(msg:string, kind?:string, opts?:object):void, destroy():void, el:HTMLElement,
 *   els:{perform:HTMLElement, edit:HTMLElement, views:HTMLElement, body:HTMLElement, header:HTMLElement,
 *   panels:HTMLElement, device:HTMLElement}, onRender(fn:Function):Function}}
 */
export function mountShell(root, ctx) {
  const { store, controller, transport } = ctx;
  const offs = [];
  const renderers = new Set();
  let trust = { pending: false, check: null, sec: null, error: null };
  let noteTimer = null;
  let busyUntil = 0; // views review N10: the play bar says "loading…" until then

  // ---- header (fixed; PANIC never in a tab bar, never scrolled away: §4.13)
  const conn = h('span.rf-conn', { 'data-testid': 'rf-conn', role: 'status' });
  const tierBadge = h('button.rf-tier', { type: 'button', 'data-testid': 'rf-tier',
    title: 'This device’s access: tap for the Device panel',
    onclick: () => root.dispatchEvent(new CustomEvent('rf-module', { detail: { id: 'device' } })) });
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
    h('div.rf-status', {}, conn, tierBadge, lockBadge, editedTop), lockBtn, panic);

  // ---- pairing
  const code = h('input.rf-code', {
    'data-testid': 'rf-code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: '6',
    placeholder: '6-digit code', 'aria-label': 'Pairing code',
  });
  const pairNote = h('p.rf-pair-note', { 'data-testid': 'rf-pair-note' });
  const pairBtn = h('button.rf-btn', { type: 'button', 'data-testid': 'rf-pair-btn', text: 'Pair', onclick: pairNow });
  const pairCard = h('section.rf-card.rf-pair', { 'data-testid': 'rf-pair', hidden: true },
    h('h2', { text: 'Pair with the Mac' }),
    h('p', { text: 'Enter the code shown in Settings › Mac › Remote on the Mac.' }),
    h('div.rf-row', {}, code, pairBtn), pairNote,
    h('p.rf-foot', {}, h('a', { href: '/basic/', 'data-testid': 'rf-basic-link', text: 'Basic page' })));
  let pairing = false;
  async function pairNow() {
    const c = code.value.replace(/\D/g, '');
    if (c.length !== 6 || pairing) {
      pairNote.textContent = 'The code is 6 digits.';
      return;
    }
    pairing = true;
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
  const trustBtn = h('button.rf-btn.rf-trust', { type: 'button', 'data-testid': 'rf-trust', onclick: toggleTrust });
  const check = h('p.rf-check', { 'data-testid': 'rf-check', hidden: true });
  const lockBtn2 = h('button.rf-btn', { type: 'button', 'data-testid': 'rf-lock-btn2', hidden: true,
    onclick: () => store.set('settings.performLock', !store.rawLocked()) });
  const edited = h('p.rf-edited', { 'data-testid': 'rf-edited', hidden: true });
  const tierText = h('p.rf-tiertext', { 'data-testid': 'rf-tiertext' });
  const mainCard = h('section.rf-card.rf-main.rf-panel', { 'data-testid': 'rf-main', 'data-panel': 'device',
    hidden: true },
  song, meta, h('div.rf-row.rf-navrow', {}, prev, next), hint, edited,
  h('h2.rf-sub', { text: 'This device' }), tierText,
  h('div.rf-row', {}, trustBtn, lockBtn2), check,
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
  const body = h('main.rf-body', {}, banner, pairCard, waitCard, stage);
  const el = h('div.rf', { 'data-testid': 'rf' }, header, body, toastEl);
  root.replaceChildren(el);

  function toggleTrust() {
    if (transport.tier === 'trusted') transport.send({ t: 'trust', want: false });
    else transport.send({ t: 'trust', want: true });
  }
  function note(text, ms = 3000, kind = 'info') {
    toastEl.textContent = text || '';
    toastEl.dataset.kind = kind;
    if (noteTimer !== null) clearTimeout(noteTimer);
    noteTimer = text ? setTimeout(() => {
      noteTimer = null;
      toastEl.textContent = '';
    }, ms) : null;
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
    const locked = !!(c ? c.locked || c.screenLocked : store.rawLocked());
    const based = store.seq !== null;
    conn.textContent = CONN_TEXT[st] || st;
    conn.dataset.state = st;
    el.dataset.state = st;
    // views review B1: the last known tier while reconnecting (the Control look must not drop and come back)
    el.dataset.tier = (live ? tier : store.knownTier) || '';
    el.dataset.macLocked = String(live && locked);
    tierBadge.textContent = live ? (tier === 'trusted' ? 'Full access' : 'Control') : '';
    tierBadge.dataset.tier = live ? tier : '';
    tierBadge.hidden = !live;
    lockBadge.hidden = !(live && locked);
    lockBadge.textContent = c && c.screenLocked && !c.locked ? 'Mac screen locked' : 'Mac locked';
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
    trustBtn.textContent = tier === 'trusted' ? 'Drop full access' : trust.pending ? 'Waiting for the Mac…'
      : 'Ask for full access';
    trustBtn.disabled = tier !== 'trusted' && trust.pending;
    tierText.textContent = !live ? '' : tier === 'trusted'
      ? 'Full access: this device can edit songs, sounds, setlists, charts and notes, also while the Mac is locked.'
      : 'Control: this device can change songs and snapshots, turn the drone on or off and PANIC. Everything '
        + 'else is read-only here until someone at the Mac allows full access.';
    check.hidden = !(live && tier !== 'trusted' && trust.pending && trust.check);
    check.textContent = trust.check ? `Check number ${trust.check}: at the Mac, Settings › Mac › Remote › Allow `
      + 'the request with this number.' : '';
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

  /** A write or press refused here or by the Mac: a short note. */
  function refused(error) {
    note(REFUSAL_TEXT[error] || REFUSAL_TEXT.failed, 3500, 'warn');
  }

  // ---- wiring
  offs.push(store.subscribe(() => render()));
  for (const type of ['status', 'lock', 'ctl', 'edited']) offs.push(controller.on(type, () => render()));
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
      trust = { pending: false, check: null, sec: null, error: null };
    }
    render();
  };
  const onTrust = (e) => {
    const m = e.detail || {};
    trust = { pending: !!m.pending, check: m.check ?? trust.check, sec: m.sec ?? null, error: m.error || null };
    if (m.error === 'wait') note(`Not now at the Mac. You can ask again in ${m.waitSec || 30} seconds.`, 5000);
    else if (m.error === 'rate-limited') note('Wait a moment before asking again.');
    else if (!m.pending && !m.error) note('The request for full access ended.');
    render();
  };
  const onTier = () => {
    trust = { pending: false, check: null, sec: null, error: null };
    render();
  };
  const onWelcome = (e) => { // a request still waiting at the Mac comes back with its check number (welcome.check)
    const m = e.detail || {};
    trust = { pending: Number.isInteger(m.check), check: m.check ?? null, sec: null, error: null };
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
    el, render, refused, note, toast,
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
