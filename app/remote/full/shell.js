// The full remote's page shell (D49; native/docs/lanes/REMOTE-FULL.md §4.13 "Every layout", §9 step 5): a fixed
// header with the connection state, the trust badge (Control grey / Full access brass), "Mac locked" in amber and
// PANIC (large, never scrolled away), then the pairing card or the song card: the song, Previous / Next, ask for /
// drop full access (with the check number to compare at the Mac), Lock / Unlock for a trusted device, "Edited from"
// and short notes. The real v6 views mount here in §9 steps 6–7; until then this is all the page shows.
// Writes go through controller.* and store.set only (CLAUDE.md module boundaries).
import { RATE_LIMITED } from './remote-controller.js';

/** What a refusal says (the remote's own toasts; ack errors are REMOTE-FULL §4.7's). */
export const REFUSAL_TEXT = Object.freeze({
  'not-trusted': 'Ask at the Mac for full access to change that.',
  locked: 'The Mac is locked: only PANIC works from here.',
  'mac-only': 'That is only at the Mac.',
  offline: 'Not connected to the Mac.',
  // round 5 S5-2: an edit lost to the network; the phone takes the Mac's version back as soon as it can
  'not-saved': 'Not saved: the Mac did not get that change. Showing the Mac’s version; try again.',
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

/** h('tag.class', {attrs}, ...children): a tiny element builder (no innerHTML anywhere: names are untrusted). */
function h(spec, attrs = {}, ...kids) {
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
 *   destroy():void, el:HTMLElement}}
 */
export function mountShell(root, ctx) {
  const { store, controller, transport } = ctx;
  const offs = [];
  let trust = { pending: false, check: null, sec: null, error: null };
  let noteTimer = null;

  // ---- header (fixed; PANIC never in a tab bar, never scrolled away: §4.13)
  const conn = h('span.rf-conn', { 'data-testid': 'rf-conn', role: 'status' });
  const tierBadge = h('span.rf-tier', { 'data-testid': 'rf-tier' });
  const lockBadge = h('span.rf-lock', { 'data-testid': 'rf-lock', text: 'Mac locked', hidden: true });
  const panic = h('button.rf-panic', {
    type: 'button', 'data-testid': 'rf-panic', 'aria-label': 'PANIC: stop all sound', text: 'PANIC',
    onclick: () => controller.panic(),
  });
  const header = h('header.rf-header', {}, h('div.rf-status', {}, conn, tierBadge, lockBadge), panic);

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
    h('div.rf-row', {}, code, pairBtn), pairNote);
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

  // ---- the song card
  const song = h('h1.rf-song', { 'data-testid': 'rf-song' });
  const meta = h('p.rf-meta', { 'data-testid': 'rf-song-meta' });
  const prev = h('button.rf-btn.rf-nav', { type: 'button', 'data-testid': 'rf-prev', 'aria-label': 'Previous song',
    text: '◀︎ Previous', onclick: () => controller.prevSong() });
  const next = h('button.rf-btn.rf-nav', { type: 'button', 'data-testid': 'rf-next', 'aria-label': 'Next song',
    text: 'Next ▶︎', onclick: () => controller.nextSong() });
  const hint = h('p.rf-hint', { 'data-testid': 'rf-hint', role: 'status' });
  const trustBtn = h('button.rf-btn.rf-trust', { type: 'button', 'data-testid': 'rf-trust', onclick: toggleTrust });
  const check = h('p.rf-check', { 'data-testid': 'rf-check', hidden: true });
  const lockBtn = h('button.rf-btn', { type: 'button', 'data-testid': 'rf-lock-btn', hidden: true,
    onclick: () => store.set('settings.performLock', !store.rawLocked()) });
  const edited = h('p.rf-edited', { 'data-testid': 'rf-edited', hidden: true });
  const mainCard = h('section.rf-card.rf-main', { 'data-testid': 'rf-main', hidden: true },
    song, meta, h('div.rf-row.rf-navrow', {}, prev, next), hint, edited,
    h('div.rf-row', {}, trustBtn, lockBtn), check);
  const toast = h('p.rf-toast', { 'data-testid': 'rf-toast', role: 'status' });
  const foot = h('footer.rf-foot', {}, h('a', { href: '/basic/', 'data-testid': 'rf-basic-link',
    text: 'Basic page' }));
  const el = h('div.rf', { 'data-testid': 'rf' }, header, h('main.rf-body', {}, pairCard, mainCard, toast), foot);
  root.replaceChildren(el);

  function toggleTrust() {
    if (transport.tier === 'trusted') transport.send({ t: 'trust', want: false });
    else transport.send({ t: 'trust', want: true });
  }
  function note(text, ms = 3000) {
    toast.textContent = text || '';
    if (noteTimer !== null) clearTimeout(noteTimer);
    noteTimer = text ? setTimeout(() => {
      noteTimer = null;
      toast.textContent = '';
    }, ms) : null;
  }

  function render() {
    const st = transport.state;
    const live = st === 'live';
    const tier = transport.tier;
    const c = controller.ctl;
    const locked = !!(c ? c.locked || c.screenLocked : store.rawLocked());
    conn.textContent = CONN_TEXT[st] || st;
    conn.dataset.state = st;
    tierBadge.textContent = live ? (tier === 'trusted' ? 'Full access' : 'Control') : '';
    tierBadge.dataset.tier = live ? tier : '';
    lockBadge.hidden = !(live && locked);
    pairCard.hidden = !(st === 'unpaired' || st === 'blocked');
    mainCard.hidden = pairCard.hidden === false || st === 'idle';
    const cur = store.seq === null ? null : store.currentSong();
    song.textContent = cur ? cur.name : live ? 'Waiting for the Mac…' : '';
    const ids = store.seq === null ? [] : store.navIds();
    const at = cur ? ids.indexOf(cur.id) : -1;
    const ss = c && c.status;
    meta.textContent = cur ? [at >= 0 ? `Song ${at + 1} of ${ids.length}` : '', ss && ss.loading ? 'loading…' : '']
      .filter(Boolean).join(' · ') : '';
    // control under Lock: only PANIC (R12); trusted works through Lock (D49)
    const navOk = live && (tier === 'trusted' || !locked);
    prev.disabled = !navOk;
    next.disabled = !navOk;
    panic.disabled = false;
    trustBtn.hidden = !live;
    trustBtn.textContent = tier === 'trusted' ? 'Drop full access' : trust.pending ? 'Waiting for the Mac…'
      : 'Ask for full access';
    trustBtn.disabled = tier !== 'trusted' && trust.pending;
    check.hidden = !(live && tier !== 'trusted' && trust.pending && trust.check);
    check.textContent = trust.check ? `Check number ${trust.check}: at the Mac, Settings › Mac › Remote › Allow `
      + 'the request with this number.' : '';
    lockBtn.hidden = !(live && tier === 'trusted');
    lockBtn.textContent = store.rawLocked() ? 'Unlock the Mac' : 'Lock the Mac';
    const ed = c && c.edited;
    edited.hidden = !(ed && ed.device && ed.device !== transport.device);
    edited.textContent = ed && ed.name ? `Last change from ${ed.name}` : '';
  }

  /** A write or press refused here or by the Mac: a short note. */
  function refused(error) {
    note(REFUSAL_TEXT[error] || REFUSAL_TEXT.failed);
  }

  // ---- wiring
  offs.push(store.subscribe(() => render()));
  for (const type of ['status', 'lock', 'ctl', 'edited']) offs.push(controller.on(type, () => render()));
  offs.push(controller.on('busy', (d) => { // pending UX decision (RATE_LIMITED): a hint, press again; never queued
    if (RATE_LIMITED.mode === 'hint') {
      hint.textContent = d && (d.fn === 'nextSong' || d.fn === 'prevSong') ? 'loading…' : 'busy…';
      setTimeout(() => {
        hint.textContent = '';
      }, RATE_LIMITED.hintMs);
    }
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
    el, render, refused, note,
    destroy() {
      for (const off of offs.splice(0)) off();
      el.remove();
    },
  };
}
