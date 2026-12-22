// The full remote's controller (D49; native/docs/lanes/REMOTE-FULL.md §4.4, §4.8, §9 step 5): an EventTarget with
// the controller's public surface, driven by the Mac. Per member (shared/remote-ops.js is the table the Mac checks):
// - D34's set (song and snapshot Previous / Next, drone on / off, PANIC) goes as `cmd`, at every tier; PANIC as
//   `cmd panic` (round 3 S3-1: it passes every tier and Lock). A song change refused 'rate-limited' (the Mac is still
//   loading the last one: busv2-review round 4 S4-1) is never queued or retried: the controller says 'busy' and the
//   person presses again (the default UX; RATE_LIMITED below keeps it easy to change).
// - The other ACTIONS go as `act`, trusted only (a control device is refused here: 'not-trusted').
// - Getters come from the Mac's `ctl` feed (status, songState, goTarget, trial, engineSlots, scenes.state, the
//   baseline); scenes.view() is computed here (shared/scenes.js) on the mirrored scene state.
// - Events (songSelected, action, status, scene, …) are re-emitted from `ev` and `ctl`.
// - Mac-only members (MIDI Learn, touch capture, MIDI / click outputs, pads, samples, backups, device settings,
//   on-screen notes, wheels) are inert: null, [] or {error:'mac-only'}.
// `baseline` is the shared Revert snapshot (R5) as the v6 Perform takes it (ctx.baseline): ctl.baseline {id, rev};
// the song comes with `get baseline` (trusted only, round 2 S2-3) when the rev moves. Pure (no DOM).
import { ACTIONS } from '../../js/shared/remote-ops.js';
import { applyScene, sceneHolds, sceneFieldOf, SCENE_MAX } from '../../js/shared/scenes.js';
import { songTapOf } from '../../js/store.js';

/** NEXTSONG (D91): = controller.js PRESS_GUARD_MS (test/unit/remote/nextsong-remote.test.mjs). */
export const PRESS_GUARD_MS = 700;

/**
 * Pending UX decision (Ryan): what a song change refused 'rate-limited' does. 'hint' = say "loading…" briefly and
 * let the person press again (never queued). The shell reads it; change it here.
 */
export const RATE_LIMITED = Object.freeze({ mode: 'hint', hintMs: 1500 });
/**
 * TAPGO skeptic T2, narrowed in round 2 (T8, T9): a "Play it at once" tap whose GO was refused before it ran takes
 * back the cue its cueSong set, so the Mac is not left with a cue in switch mode. The feed may not show that cue yet,
 * and the budget that refused the GO may refuse the clearCue too ('rate-limited'), so the conditions are looked at
 * again after these waits (ms; the device budget refills 100 ms/s). A cleanup, not a song change: RATE_LIMITED's
 * "never queued or retried" is about song changes.
 */
export const TAP_CLEAR_RETRY_MS = Object.freeze([250, 500, 1000, 2000]);
/**
 * TAPGO T8: the refusals that come before a `go` runs, from remote-host (its budget, tierError) and the native server
 * (remote_v2.cpp's tier gate, its rate buckets); this page's own refusal of an untrusted device too. Never
 * 'timeout' / 'offline' (the GO may still be waiting for its samples on the Mac), 'failed', or an answer.
 */
export const TAP_CLEAN_ERRORS = Object.freeze(['rate-limited', 'locked', 'not-trusted']);

/** The page commands (D34) this controller sends as `cmd`, by member. */
export const CMD_MEMBERS = Object.freeze({ nextSong: 'nextSong', prevSong: 'prevSong', panic: 'panic',
  'scenes.next': 'nextSnapshot', 'scenes.prev': 'prevSnapshot' });

/** Members a remote never runs (§3, §4.4): what each answers. */
export const INERT = Object.freeze({
  learn: null, learnCapture: null, cancelLearn: null, clearLearn: null, captureTouch: null, midiOutputs: [],
  clickOutputs: { aux: false, channels: 2 }, reloadPads: { error: 'mac-only' }, attachPads: { error: 'mac-only' },
  rescanUserSamples: { error: 'mac-only' }, rescanPatchPacks: { error: 'mac-only' }, backupNow: { error: 'mac-only' },
  importLatestBackup: { error: 'mac-only' }, applyDeviceSettings: { error: 'mac-only' },
  inspectDeviceSettings: null, listPreviousLibraries: [], restorePreviousLibrary: { error: 'mac-only' },
  midiClockStats: null, recentVelocities: [], keyboardRouting: null, resumeAudio: null, preloadSetlist: null,
  restoreChromePads: null, toggleView: false, setLowResource: null, setWindowVisible: null, onMenu: null,
  noteActivity: null,
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * @param {object} o
 * @param {(msg:object) => Promise<object>} o.request transport.request
 * @param {() => ('control'|'trusted'|null)} o.tier
 * @param {object} o.store the RemoteStore (scenes.view reads songs; the baseline is taken against it)
 * @param {(error:string, what:string) => void} [o.onRefuse]
 * @param {{slotLevel(i:number):object|null}} [o.meters] meters.js's feed (§9 step 9)
 * @param {{setTimeout:Function}} [o.timers] TAPGO T2: the clearCue retry's waits (tests); default the page's
 * @returns {object} the controller
 */
export function createRemoteController(o) {
  const api = new EventTarget();
  let lastGo = 0; // NEXTSONG (D91): api.press
  const emit = (type, detail) => api.dispatchEvent(Object.assign(new Event(type), { detail }));
  const tier = () => (o.tier ? o.tier() : null);
  const onRefuse = o.onRefuse || (() => {});
  let ctl = null;
  let status = { audio: null, loading: false, ready: false, recording: false, songId: null, cue: null, go: null,
    click: { on: false, counting: false, available: false }, lowResource: false, library: { readOnly: false } };
  const serial = new Set(); // members with a song change waiting for its ack (one at a time, as the Mac does)

  function refused(error, what) {
    try {
      onRefuse(error, what);
    } catch {
      /* a toast must not break a press */
    }
  }
  /** A D34 command (any tier). Song changes: one in flight; 'rate-limited' → 'busy', never queued (S4-1). */
  async function cmd(member) {
    const name = CMD_MEMBERS[member];
    const songChange = member === 'nextSong' || member === 'prevSong';
    if (songChange && serial.has('song')) {
      emit('busy', { fn: member, why: 'in-flight' });
      return false;
    }
    if (songChange) serial.add('song');
    try {
      const ack = await o.request({ t: 'cmd', cmd: name });
      if (ack.ok) return true;
      if (ack.error === 'rate-limited' && songChange) emit('busy', { fn: member, why: 'rate-limited' });
      else refused(ack.error || 'failed', member);
      return false;
    } finally {
      if (songChange) serial.delete('song');
    }
  }
  /**
   * A trusted action (`act`), by its ACTIONS row name: the ack itself (TAPGO T8: tapSong reads the error). Refused
   * here, before sending, when this device isn't trusted: {ok:false, error:'not-trusted' | 'offline'}.
   */
  async function actAck(name, args) {
    if (tier() !== 'trusted') {
      const error = tier() ? 'not-trusted' : 'offline';
      refused(error, name);
      return { ok: false, error };
    }
    const ack = await o.request({ t: 'act', fn: name, args: JSON.parse(JSON.stringify(args)) });
    if (!ack.ok) {
      if (ack.error === 'rate-limited') emit('busy', { fn: name, why: 'rate-limited' });
      else refused(ack.error || 'failed', name);
    }
    return ack;
  }
  /** A trusted action (`act`): its return value, null when it was refused or failed. */
  async function act(name, args) {
    const ack = await actAck(name, args);
    return ack.ok && ack.ret !== undefined ? ack.ret : null;
  }

  const wait = (ms) => new Promise((r) => (o.timers || globalThis).setTimeout(r, ms));
  /**
   * TAPGO T2 / T8 / T9: take back the cue a "Play it at once" tap set on `id` / `index`, after its GO was refused
   * before it ran (TAP_CLEAN_ERRORS). clearCue on the Mac also drops a GO waiting for its samples, so it is sent only
   * while the mirrored state (the ctl feed) shows the tap's own cue (id and index) and no GO waiting, from a trusted
   * device. The feed runs up to a frame behind (it may still show no cue, or an earlier tap's), so a check that fails
   * waits once (TAP_CLEAR_RETRY_MS[0], two frames) and looks again, then stops (T12); a clearCue refused
   * 'rate-limited' is retried on the whole TAP_CLEAR_RETRY_MS schedule, re-checked each time. A device no longer
   * trusted stops at once. The caller holds the 'tap' guard throughout (T14). Quiet: no 'busy' hint and no refusal
   * toast for its own tries.
   * @returns {Promise<boolean>} true when the clearCue ran
   */
  async function clearTapCue(id, index) {
    for (let i = 0; ; i++) {
      if (tier() !== 'trusted') return false; // T11: an untrusted device's clearCue is refused anyway; nothing sent
      const c = status.cue;
      // the tap's own cue, and no switch waiting (anyone's: clearCue would cancel it)
      const own = !!c && c.id === id && (!Number.isInteger(index) || c.index === index) && !status.go;
      if (own) {
        const ack = await o.request({ t: 'act', fn: 'clearCue', args: [] });
        if (ack.ok) return true;
        if (ack.error !== 'rate-limited') return false;
      }
      // T12: a state that isn't the tap's own gets one re-check (two feed frames), not the whole schedule: the 'tap'
      // guard is held meanwhile, and every switch tap from this device is dropped as busy
      if ((!own && i >= 1) || i >= TAP_CLEAR_RETRY_MS.length) return false;
      await wait(TAP_CLEAR_RETRY_MS[i]);
    }
  }

  // ---- the baseline (R5): {get, onChange, revert} for the v6 Perform's ctx.baseline
  const baseSubs = new Set();
  let base = null; // {id, rev, song}
  let baseWant = null; // {id, rev} from the last ctl
  let baseAsking = null;
  const baseNotify = () => {
    for (const cb of [...baseSubs]) {
      try {
        cb();
      } catch {
        /* a view's listener */
      }
    }
  };
  async function fetchBaseline() {
    const want = baseWant;
    if (!want || tier() !== 'trusted') return;
    if (baseAsking && same(baseAsking, want)) return;
    baseAsking = want;
    const ack = await o.request({ t: 'get', what: 'baseline' });
    baseAsking = null;
    if (!same(want, baseWant)) return fetchBaseline(); // moved meanwhile
    if (ack.ok && isObj(ack.ret) && ack.ret.id === want.id && isObj(ack.ret.song)) {
      base = { id: want.id, rev: want.rev, song: Object.freeze(ack.ret.song) };
      baseNotify();
    }
    return undefined;
  }
  const baseline = {
    /** {id, song} once a trusted device has fetched it; a control device sees no song (round 2 S2-3). */
    get: () => (base && baseWant && base.id === baseWant.id && base.rev === baseWant.rev
      ? { id: base.id, song: base.song } : null),
    /** {id, rev} as the Mac advertises it (every tier). */
    ref: () => baseWant,
    onChange(cb) {
      baseSubs.add(cb);
      return () => baseSubs.delete(cb);
    },
    /** Revert on the Mac, against its snapshot (§4.8). */
    revert: () => act('revert', []),
  };

  // ---- incoming
  function onCtl(c) {
    if (!isObj(c)) return;
    const prev = ctl;
    ctl = c;
    if (isObj(c.status) && !same(c.status, status)) {
      status = c.status;
      emit('status', { ...status });
    }
    // PANIC2 S2: a drone stopped / back (ctl.droneStopped) re-renders the views as a scene change does
    if (!prev || !same(prev.scenes, c.scenes) || prev.droneStopped !== c.droneStopped) emit('scene', c.scenes);
    if (!prev || !same(prev.trial, c.trial)) emit('trial', c.trial);
    if (!prev || !same(prev.goTarget, c.goTarget)) emit('song', { goTarget: c.goTarget });
    if (!prev || prev.locked !== c.locked || prev.screenLocked !== c.screenLocked) {
      emit('lock', { locked: !!c.locked, screenLocked: !!c.screenLocked });
    }
    if (!prev || !same(prev.edited, c.edited)) emit('edited', c.edited);
    const b = isObj(c.baseline) && typeof c.baseline.id === 'string' ? { id: c.baseline.id, rev: c.baseline.rev }
      : null;
    if (!same(b, baseWant)) {
      baseWant = b;
      baseNotify();
      fetchBaseline();
    }
    emit('ctl', c);
  }
  function onEv(e) {
    if (!isObj(e) || typeof e.type !== 'string') return;
    emit(e.type, isObj(e.detail) ? e.detail : {});
  }
  /** The tier changed (welcome / tier message): a trusted device fetches the baseline it could not before. */
  function onTier() {
    if (tier() === 'trusted') fetchBaseline();
  }

  // ---- the surface
  const scenes = Object.freeze({
    state: () => (isObj(ctl && ctl.scenes) ? { ...ctl.scenes } : { id: null, n: null, count: 0 }),
    view(song) {
      const sc = ctl && ctl.scenes;
      const scene = song && isObj(sc) && sc.id === song.id && Number.isInteger(sc.n) && Array.isArray(song.scenes)
        ? song.scenes[sc.n] : null;
      const heard = scene ? applyScene(song, scene) : song;
      return droneStoppedOn(heard) ? { ...heard, drone: { ...heard.drone, mode: 'off' } } : heard;
    },
    go: (n) => act('scenes.go', [n ?? null]),
    next: () => cmd('scenes.next'),
    prev: () => cmd('scenes.prev'),
    save: (n, opts) => act('scenes.save', opts === undefined ? [n] : [n, opts]),
    remove: (n) => act('scenes.remove', [n]),
    /**
     * D26.1: a live move on top of the playing snapshot, when the snapshot holds the field (predicted here with
     * sceneHolds, as the Mac's adjustScene decides; the Mac's answer is the truth). The tweak itself is not in the
     * ctl yet, so scenes.view() shows the saved snapshot (step 6 decides whether the ctl carries it).
     */
    adjust(path, value) {
      const sc = playing();
      if (!sc || tier() !== 'trusted' || !sceneHolds(sc, path)) return false;
      act('scenes.adjust', [path, value]);
      return true;
    },
    take(addr, value) {
      const f = sceneFieldOf(addr);
      // PANIC2 S2: the drone a double PANIC stopped (ctl.droneStopped) comes back with the Mac's droneOn (any tier),
      // which lifts the stop there; nothing is written when that is the sound asked for, else the view writes it
      if (f && f.path === 'drone.mode' && ctl && typeof ctl.droneStopped === 'string'
        && (!f.id || f.id === ctl.droneStopped) && o.store) {
        const song = o.store.getSong(ctl.droneStopped);
        if (song && (!f.id || f.id === song.id) && o.store.get().settings.currentSongId === song.id) {
          if (value === 'off') return true;
          api.droneOn();
          const st0 = ctl.scenes;
          const sc0 = isObj(st0) && st0.id === song.id && Number.isInteger(st0.n) && Array.isArray(song.scenes)
            ? song.scenes[st0.n] : null;
          const own = (sc0 ? applyScene(song, sc0) : song).drone;
          if (own && own.mode === value) return true;
        }
      }
      const st = ctl && ctl.scenes;
      if (!f || !isObj(st) || (f.id && f.id !== st.id)) return false;
      if (!f.unit) return scenes.adjust(f.path, value);
      const sc = playing();
      const keys = isObj(value) ? Object.keys(value) : [];
      if (!sc || tier() !== 'trusted' || !keys.length || !keys.every((k) => sceneHolds(sc, `fx.${f.unit}.${k}`))) {
        return false;
      }
      act('scenes.take', [addr, value]);
      return true;
    },
    max: SCENE_MAX,
  });
  /** PANIC2 S2: true when `song` is the one whose drone a double PANIC stopped on the Mac (ctl.droneStopped). */
  function droneStoppedOn(song) {
    return !!(song && ctl && typeof ctl.droneStopped === 'string' && ctl.droneStopped === song.id && isObj(song.drone)
      && song.drone.mode !== 'off');
  }
  /** The snapshot playing on the Mac's current song, from the mirror (null: none). */
  function playing() {
    const st = ctl && ctl.scenes;
    if (!isObj(st) || !st.id || !Number.isInteger(st.n) || !o.store) return null;
    const song = o.store.getSong(st.id);
    return song && Array.isArray(song.scenes) ? song.scenes[st.n] || null : null;
  }
  Object.assign(api, {
    /**
     * TAPGO: a setlist tap (the v6 Setlist module calls controller.tapSong), per the Mac's settings.songTapAction as
     * mirrored here (a patch round trip behind the Mac: skeptic T4, documented). 'cue': the Mac's tapSong rules (a
     * tap cues; on the cued entry it clears, or GOes for a key). 'switch': cueSong then GO, in two acts (a cueSong
     * onto the playing song clears the cue and answers false: nothing more), so no new wire op: remote-ops ACTIONS
     * and the native server's lists stay as they are. Skeptic T2 (narrowed by T8 / T9): a GO refused before it ran
     * (TAP_CLEAN_ERRORS) is followed by clearTapCue, so "Play it at once" leaves no cue of its own on the Mac; a GO
     * that timed out, failed or answered false is left alone (it may still be waiting, or something else replaced
     * it). One switch tap at a time per device, as cmd() does for Next / Prev: a second tap while one is on the
     * wire is dropped ('busy' {why: 'in-flight'}), never interleaved. Trusted only, as cueSong is.
     * @param {string} id
     * @param {{index?:number, key?:boolean}} [opts]
     */
    async tapSong(id, opts = {}) {
      const at = Number.isInteger(opts.index) ? { index: opts.index } : {};
      const sw = !!o.store && songTapOf(o.store.get().settings) === 'switch';
      if (!sw) {
        if (api.songState(id, opts.index).cued) return opts.key ? act('go', []) : act('clearCue', []);
        return act('cueSong', [id, at]);
      }
      if (serial.has('tap')) {
        emit('busy', { fn: 'tapSong', why: 'in-flight' });
        return false;
      }
      serial.add('tap');
      try {
        const cued = await act('cueSong', [id, at]);
        if (cued !== true) return cued;
        const went = await actAck('go', []);
        if (went.ok) return went.ret === undefined ? null : went.ret;
        // T2 / T8: only a refusal that came before the GO ran; a timeout's GO may still be waiting for its samples
        if (TAP_CLEAN_ERRORS.includes(went.error)) await clearTapCue(id, opts.index);
        return null;
      } finally {
        serial.delete('tap');
      }
    },
    nextSong: () => cmd('nextSong'),
    /** NEXTSONG (D91): a double tap is one press; the Mac guards Next and Prev itself, a GO's twin is dropped here. */
    press: (what) => {
      const at = Date.now();
      if (what === 'go' && at - lastGo < PRESS_GUARD_MS && o.store?.get().settings.pressGuard !== false) return false;
      if (what === 'go') lastGo = at;
      return what === 'go' ? api.go() : what === 'prev' ? api.prevSong() : api.nextSong();
    },
    prevSong: () => cmd('prevSong'),
    panic: () => cmd('panic'),
    /** Drone on / off (D34, `on` given: a retry never flips it twice). */
    droneOn: () => o.request({ t: 'cmd', cmd: 'droneOn' }).then((a) => !!a.ok),
    droneOff: () => o.request({ t: 'cmd', cmd: 'droneOff' }).then((a) => !!a.ok),
    revertSong: () => baseline.revert(),
    scenes,
    baseline,
    songState: (id, j) => {
      const s = ctl && isObj(ctl.songs) ? ctl.songs[`${id}@${j}`] : null;
      return s || { state: null, load: null, cued: false, going: false };
    },
    songReady: (id) => !!(status.ready && status.songId === id && !status.loading),
    goTarget: () => (ctl && ctl.goTarget) || null,
    switchPromise: () => null,
    trial: () => (ctl && ctl.trial) || null,
    engineSlots: () => (ctl && Number.isInteger(ctl.engineSlots) ? ctl.engineSlots : 16),
    patchPacks: () => null,
    bankSong: () => null,
    lastBackupAt: () => null,
    // §9 step 9: a strip's level from the Mac's `m` frames (meters.js); null with no feed, no frame, or a stale one
    slotLevel: (i) => (o.meters ? o.meters.slotLevel(i) : null),
    perform: Object.freeze({ noteOn() {}, noteOff() {}, sustain() {}, bend() {}, wheel() {}, nudgeWheel() {},
      expression() {}, releaseAll() {} }), // §3.1, §3.2: no notes, wheels or bend from a remote
    on(type, cb) {
      const fn = (e) => cb(e.detail);
      api.addEventListener(type, fn);
      return () => api.removeEventListener(type, fn);
    },
    onActivity: () => () => {},
    onStatus(cb) {
      const fn = (e) => cb(e.detail);
      api.addEventListener('status', fn);
      cb({ ...status });
      return () => api.removeEventListener('status', fn);
    },
    handleCommand: () => false,
    handleRemoteCommand: () => false,
    menuBarState: () => null,
    publishState: () => {},
    dispose: () => {},
    start: () => Promise.resolve(),
    midiReady: () => Promise.resolve(false),
    // remote-only
    onCtl, onEv, onTier,
  });
  for (const [k, v] of Object.entries(INERT)) api[k] = () => (Array.isArray(v) ? [] : isObj(v) ? { ...v } : v);
  for (const name of Object.keys(ACTIONS)) {
    if (name.startsWith('scenes.') || name === 'revert' || name in CMD_MEMBERS) continue;
    if (typeof api[name] === 'function') continue;
    api[name] = (...args) => act(name, args);
  }
  Object.defineProperty(api, 'status', { get: () => ({ ...status }), enumerable: true });
  Object.defineProperty(api, 'kbOctave', { get: () => 0, enumerable: true });
  Object.defineProperty(api, 'packsReady', { get: () => Promise.resolve(), enumerable: true });
  Object.defineProperty(api, 'ctl', { get: () => ctl, enumerable: true });
  return api;
}
