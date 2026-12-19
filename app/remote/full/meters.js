// The full remote's meter + spectrum feed (D49 level 1; native/docs/lanes/REMOTE-FULL.md §4.5, §9 step 9). The views
// read levels the way they read a local engine: controller.slotLevel(i) for a strip's bar, engine.analyserL/R for a
// stereo meter, engine.ctx + getFloatFrequencyData for eq-keyboard's spectrum. Here those reads are answered from the
// Mac's `m` messages (shared/meter-feed.js decodes them), and the reads themselves decide what this device subscribes
// to ({t:'sub', meters:{slots, out, rta}}):
// - A topic read within IDLE_MS is subscribed; one nobody read for IDLE_MS is dropped (the bridge's rule, SHELL.md
//   "meter subscription"). A meter only reads while it is on screen (meterClock: IntersectionObserver, no reads under
//   a hidden document / low-resource), eq-keyboard only while its frame loop runs, so a closed panel costs nothing.
// - Meters sleep after 0.5 s of silence and stop reading (meterClock). While a meter of that kind is still on screen
//   (o.visible()), its topics stay subscribed, and a frame with sound in it wakes them (o.wake: wakeMeters), so a
//   strip asleep on screen still lights when the Mac plays.
// - The spectrum is full access's only (N8): below it the remote's engine.ctx never reads 'running' (eq-keyboard
//   then draws the curve without a spectrum) and `rta` is never asked for; the Mac strips `f` for those sockets too.
// - eq-keyboard redraws its graph on every frame while it has an analyser: ctx.state reads 'running' only when a
//   spectrum frame is new since the last draw (≤ 15 Hz from the Mac), and reading it marks the spectrum wanted.
// - Degrading: a level older than STALE_MS reads as none (the bars fall to rest); a malformed frame is ignored; a
//   spectrum gone stale is drawn once at the floor, then not at all. No `m` (throttled, dropped behind 32 KB of queue,
//   low-resource on the Mac) looks the same as silence.
// - A hidden page unsubscribes at once; a new socket (welcome) gets the current subscription again (the Mac's is per
//   socket). Pure: no DOM, no Web Audio (node tests drive it with a fake clock).
import { decodeMeters, bandsToBins, LEVEL_FLOOR_DB, BINS } from '../../js/shared/meter-feed.js';
import { AnalyserFacade } from '../../js/shared/analyser-facade.js';

/** A topic nobody read for this long is dropped (the bridge's 2 s). */
export const IDLE_MS = 2000;
/** A level or spectrum older than this reads as none (the Mac sends ≤ 15 Hz; 10 frames lost). */
export const STALE_MS = 700;
/** How often the subscription is checked (expiry, keep-alive). */
export const CHECK_MS = 500;
/** A frame with sound wakes sleeping meters at most this often. */
const WAKE_MS = 250;
/** "Sound": a peak above −90 dBFS (meterClock's SILENT_AMP). */
const SOUND_AMP = 10 ** (-90 / 20);
/** The sample rate the remote's bins are laid out at (bands are absolute Hz, so any rate maps them). */
export const SAMPLE_RATE = 48000;

const sameSub = (a, b) => a.out === b.out && a.rta === b.rta && a.slots.length === b.slots.length
  && a.slots.every((x, i) => x === b.slots[i]);
const EMPTY = Object.freeze({ slots: Object.freeze([]), out: false, rta: false });

/**
 * @param {object} o
 * @param {(msg:object) => void} o.send  transport.send (fire and forget)
 * @param {() => ('control'|'charts'|'trusted'|null)} o.tier  this device's tier now (null = not connected)
 * @param {() => {level:boolean, meter:boolean}} [o.visible]  a strip bar / a stereo meter is on screen (meterClock)
 * @param {() => boolean} [o.hidden]  the page is hidden (document.visibilityState)
 * @param {() => void} [o.wake]  wake sleeping meters (meterClock wakeMeters)
 * @param {{setTimeout:Function, clearTimeout:Function}} [o.timers]
 * @param {() => number} [o.now]
 * @returns {object} the feed: slotLevel(i), analyserL / analyserR / ctx (the engine's members), onMeters(m),
 *   onWelcome(), onHidden(), sub (what was sent last), stats(), dispose()
 */
export function createMeterFeed(o) {
  const timers = o.timers || {
    setTimeout: (...a) => globalThis.setTimeout(...a),
    clearTimeout: (t) => globalThis.clearTimeout(t),
  };
  const now = o.now || (() => Date.now());
  const visible = o.visible || (() => ({ level: false, meter: false }));
  const hidden = o.hidden || (() => false);
  const trusted = () => o.tier() === 'trusted';

  // ---- what was read, and when
  const slotRead = new Map(); // slot index → last read
  let outRead = -Infinity;
  let rtaRead = -Infinity;
  let sent = EMPTY; // the last sub sent on this socket
  let checkTimer = null;
  let flushTimer = null;

  // ---- the latest frame
  let at = -Infinity; // when the last levels came
  let out = [0, 0];
  let slots = [];
  let bandsAt = -Infinity;
  let bands = null; // Uint8Array(96)
  let rtaVersion = 0; // a new spectrum frame (or its going stale) to draw
  let rtaDrawn = 0;
  let staleDrawn = true; // the stale floor has been drawn once
  let lastWake = -Infinity;
  const stats = { frames: 0, spectrumFrames: 0, bad: 0, subs: 0, wakes: 0 };

  function want() {
    if (hidden() || !o.tier()) return EMPTY;
    const t = now();
    const vis = visible();
    const keep = (last, kind) => t - last < IDLE_MS || (kind && last > -Infinity);
    const s = [];
    for (const [i, last] of slotRead) {
      if (keep(last, vis.level)) s.push(i);
      else slotRead.delete(i);
    }
    s.sort((a, b) => a - b);
    const outOn = keep(outRead, vis.meter);
    if (!outOn) outRead = -Infinity;
    const rtaOn = trusted() && t - rtaRead < IDLE_MS;
    return { slots: s, out: outOn, rta: rtaOn };
  }
  function flush() {
    flushTimer = null;
    const w = want();
    if (!sameSub(w, sent)) {
      sent = w;
      stats.subs += 1;
      try {
        o.send({ t: 'sub', meters: { slots: w.slots.slice(), out: w.out, rta: w.rta } });
      } catch {
        /* a lost sub is sent again at the next change */
      }
    }
    const any = w.slots.length || w.out || w.rta;
    if (any && checkTimer === null) checkTimer = timers.setTimeout(check, CHECK_MS);
  }
  function check() {
    checkTimer = null;
    flush();
  }
  /** A read of a topic: subscribe soon if it is new (one sub per turn, however many meters read). */
  function touched(isNew) {
    if (isNew && flushTimer === null) flushTimer = timers.setTimeout(flush, 0);
  }

  // ---- reads (what the views call)
  const fresh = () => now() - at < STALE_MS;
  /** controller.slotLevel(i): {peak, rms} or null (no frame yet, or stale). */
  function slotLevel(i) {
    if (!Number.isInteger(i) || i < 0 || i > 15) return null;
    const had = slotRead.has(i) && sent.slots.includes(i);
    slotRead.set(i, now());
    touched(!had);
    if (!fresh()) return null;
    const l = slots[i];
    return l ? { peak: l.peak, rms: l.rms } : null;
  }
  const markOut = () => {
    const had = sent.out;
    outRead = now();
    touched(!had);
  };
  const source = {
    _readPeak(ch) {
      markOut();
      return fresh() ? out[ch === 1 ? 1 : 0] : 0;
    },
    _readRta(ch, arr) {
      rtaDrawn = rtaVersion;
      if (!trusted() || !bands || now() - bandsAt >= STALE_MS) {
        arr.fill(LEVEL_FLOOR_DB);
        return;
      }
      bandsToBins(bands, arr, SAMPLE_RATE);
    },
  };
  // The analysers' own context (meter.js reads `context.state` before it reads a level, and skips a context that is
  // not running): running while levels are fresh, for every tier; reading it is what subscribes the output level
  const levelCtx = {
    get state() {
      markOut();
      return fresh() ? 'running' : 'suspended';
    },
    sampleRate: SAMPLE_RATE,
    currentTime: 0,
  };
  const analyserL = new AnalyserFacade(source, 0, levelCtx);
  const analyserR = new AnalyserFacade(source, 1, levelCtx);
  // engine.ctx (eq-keyboard: its spectrum only while ctx.state is 'running'): full access only, and only when there
  // is something new to draw; reading it is what keeps the spectrum subscribed
  const ctx = {
    get state() {
      if (!trusted()) return 'suspended';
      const had = sent.rta;
      rtaRead = now();
      touched(!had);
      if (bands && now() - bandsAt >= STALE_MS && !staleDrawn) { // gone stale: one draw at the floor
        staleDrawn = true;
        rtaVersion += 1;
      }
      return rtaVersion !== rtaDrawn ? 'running' : 'suspended';
    },
    sampleRate: SAMPLE_RATE,
    currentTime: 0,
  };

  // ---- frames from the Mac
  /** An `m` message. Malformed ones are counted and ignored. @param {object} m */
  function onMeters(m) {
    const d = decodeMeters(m);
    if (!d) {
      stats.bad += 1;
      return;
    }
    stats.frames += 1;
    const t = now();
    if (d.out || d.slots) at = t;
    if (d.out) out = d.out;
    if (d.slots) slots = d.slots;
    if (d.bands) {
      stats.spectrumFrames += 1;
      if (trusted()) {
        bands = d.bands;
        bandsAt = t;
        rtaVersion += 1;
        staleDrawn = false;
      }
    }
    const loud = (d.out && (d.out[0] > SOUND_AMP || d.out[1] > SOUND_AMP))
      || (d.slots && d.slots.some((l) => l.peak > SOUND_AMP));
    if (loud && o.wake && t - lastWake >= WAKE_MS) {
      lastWake = t;
      stats.wakes += 1;
      try {
        o.wake();
      } catch {
        /* a wake must not break the feed */
      }
    }
  }
  /** A new socket: the Mac forgot this device's subscription; send what is wanted again. */
  function onWelcome() {
    sent = EMPTY;
    at = -Infinity;
    bandsAt = -Infinity;
    flush();
  }
  /** The page hid (or the tier changed): send what is wanted now (nothing while hidden). */
  function onHidden() {
    flush();
  }

  return {
    slotLevel,
    analyserL,
    analyserR,
    ctx,
    onMeters,
    onWelcome,
    onHidden,
    onTier: onHidden,
    /** What this device last asked the Mac for (tests). */
    get sub() {
      return { slots: sent.slots.slice(), out: sent.out, rta: sent.rta };
    },
    /** Counters (tests, the spy page): frames, spectrumFrames, bad, subs, wakes. */
    stats: () => ({ ...stats }),
    dispose() {
      for (const t of [checkTimer, flushTimer]) if (t !== null) timers.clearTimeout(t);
      checkTimer = flushTimer = null;
    },
    BINS,
  };
}
