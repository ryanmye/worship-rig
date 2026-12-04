// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Ryan Ye
//
// The follower (DECISIONS D39, in its order): SetFlow's song → Rig's song (a link, or the title), its performance key
// → Rig's transpose (the drone follows by Rig's own rule, D26.1a), the section type → a snapshot (`sectionMap`),
// vamp → hold or a pad swell, the end → a song-end fade (never PANIC), and the setlist's next song → Rig's cue.
//
// It acts on *changes* from SetFlow, never on Rig's state alone: each change becomes an intent, the intent is
// carried out once (when Rig is ready for it) and then forgotten. So the keys player can still pick another song,
// transpose or snapshot by hand between SetFlow's changes, and the plugin never fights them.
//
// Intents run in lanes, one call in flight per lane, so a slow song switch never holds up a section change (the
// 50 ms gate, PLUGINS-PROPOSAL §7). The lanes, in the order they are tried:
//   scene  scenes.go(n)            a section change, mapped through sectionMap
//   fade   fadeOutAll(s)           SetFlow went from playing to ended
//   swell  swell(on)               vamp start / end, when the vamp setting is 'swell'
//   song   selectSong(id)          SetFlow loaded another song
//   key    transposeBy(semitones)  SetFlow's performance key differs from what Rig plays (after the song switch)
//   cue    cueSong(id)             the setlist's next song
// Rig's limits (api.md §12: rig.act 10 a second; song changes are heavy, 2 a second, burst 4) are kept here with the
// SDK's own TokenBucket, so a fast-clicking MD never earns the plugin a refusal; an answer `rate-limited` anyway is
// retried after a short wait. Nothing here touches audio by itself: when SetFlow drops, nothing is sent.
//
// While it follows songs, a SetFlow song with no Rig song (or two) moves nothing: its key and sections belong to a
// song Rig doesn't play, so applying them to what Rig plays would be wrong (review S1).

import { TokenBucket } from '../rig-plugin.js';
import { parseKey, keyDelta, looseTitle, normTitle, sectionKey } from './music.js';

/** Which actions remote-ops.js counts as heavy (HEAVY_OPS): their own bucket, 2 a second, burst 4. */
const HEAVY = new Set(['selectSong', 'cueSong']);
const LANES = ['scene', 'fade', 'swell', 'song', 'key', 'cue'];
const ACTION = { scene: 'scenes.go', fade: 'fadeOutAll', swell: 'swell', song: 'selectSong', key: 'transposeBy',
  cue: 'cueSong' };
/**
 * How long to wait before retrying a `rate-limited` or `busy` answer. Most are remote-host's lag governor, which
 * trusts a bad reading for 250 ms (LAG_FRESH_MS): just past it the next try meets a fresh reading. Page refusals come
 * back through actResult and don't count toward Rig's suspension (RigPluginPolicy.swift; review S7), and the
 * plugin's own TokenBucket keeps the retries under Rig's 10 a second.
 */
const RETRY_MS = 260;
/**
 * The lanes whose act is retried after a `timeout` answer. Rig answers timeout after 10 s while the act may still run
 * on a stalled page, so only absolute acts (the same snapshot, swell state or cue twice is harmless) go again. A
 * second transposeBy would move the key twice, a late selectSong could undo the keys player, and a late fade would
 * land on the next song (review S3, S8).
 */
const RETRY_TIMEOUT = new Set(['scene', 'swell', 'cue']);
/**
 * After Rig answers a song switch, how long its song topic may still name the old song. In the app the state comes
 * after the answer (remote-host's feed, then a 20-a-second fan-out); found by the plugins-setflow self-test row.
 */
const SWITCH_SETTLE_MS = 2000;
/**
 * After the plugin's own scenes.go, how long Rig's snapshot topic may still show what played before it (it is
 * computed at the change and crosses Swift and this page; found by the plugins-setflow self-test row). Meanwhile the
 * plugin's own last snapshot is taken for what plays.
 */
const SNAP_SETTLE_MS = 1500;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
/** The title of the setlist entry after the one SetFlow plays, or null. */
const nextTitle = (svc) => (svc && svc.items[svc.index + 1] ? svc.items[svc.index + 1].title : null);

/**
 * @typedef {object} FollowerHost
 * @property {(name: string, args: Array) => Promise<*>} act rig.act; rejects with a RigError ({code})
 * @property {(level: string, text: string) => void} log
 * @property {() => void} changed something the status line shows has changed
 * @property {() => number} [now] ms
 * @property {(fn: Function, ms: number) => *} [setTimer]
 */

export class Follower {
  /**
   * @param {FollowerHost} host
   * @param {object} settings the plugin's settings (welcome.settings / settings.changed)
   */
  constructor(host, settings = {}) {
    this.host = host;
    this.now = host.now || (() => Date.now());
    this.setTimer = host.setTimer || ((fn, ms) => setTimeout(fn, ms));
    this.settings = settings;
    // Rig, from the state.* topics
    this.rig = { song: null, snapshot: null, setlist: null, library: null };
    // SetFlow, as last seen
    this.sf = { session: null, title: null, service: null, sections: new Map(), sectionsFor: null };
    // waitFor: the intent a retry wait belongs to; a newer intent goes at once (review S7)
    this.lanes = Object.fromEntries(LANES.map((l) => [l, { intent: null, inflight: false, waitUntil: 0,
      waitFor: null }]));
    this.bucket = new TokenBucket(10, 10, this.now);
    this.heavy = new TokenBucket(4, 2, this.now);
    this.swellOn = false; // what Rig's swell is, as far as the plugin knows (its own answers)
    this.swellWant = false; // what it should be: SetFlow vamps, the vamp setting is 'swell' (review S2)
    // SetFlow's key (parseKey) that Rig's song was last moved to (or counted as at): every key intent is a step from
    // it, and only Rig's `true` answer advances it, so a refused or replaced step is never lost (review round 3)
    this.keyApplied = null;
    this.keyNote = null; // a mode mismatch the status line shows for the rest of the song (round 4)
    this.keyLost = false; // a transpose Rig didn't answer this song: the key may be off (round 4, R4-1)
    this.gapSong = null; // the song Rig played when a status without a session came
    this.switching = null; // {rigId, until}: a switch Rig accepted that its song topic doesn't show yet
    this.sceneSent = null; // {songId, n, at}: the last scenes.go Rig accepted from this plugin
    this.timer = null;
    this.timerAt = Infinity;
    this.problems = new Map(); // lane → the last thing that went wrong (the status line shows one)
    this.matched = null; // {title, rigId|null, how} for the current SetFlow song
    this.cueTitle = null;
    this.away = false; // SetFlow dropped since the last status: its next status shows no transition
    this.held = null; // the session before a status without one: if it comes back, it isn't new (review S4)
    this.gap = false; // a status without a session came since the last one with it (treated like `away`)
    this.sectionsFailed = null; // the session whose sections couldn't be read (the status line says so)
    this.cueMatched = false;
    this.sectionLabel = null;
    this.stats = { acts: 0, refused: 0, retried: 0 };
  }

  /** @param {object} s the new settings object */
  setSettings(s) {
    this.settings = isObj(s) ? s : {};
    this.rematch(); // a new song link may match now
    this.pump(); // and send what it found at once, not at Rig's next event
  }

  // ---- Rig's side

  /**
   * A state.<topic> event (or the first value from rig.get).
   * @param {string} topic 'song' | 'snapshot' | 'setlist' | 'library.index'
   * @param {*} value
   */
  onRig(topic, value) {
    const v = isObj(value) ? value : null;
    if (topic === 'song') {
      this.rig.song = v;
      if (this.switching && v && v.id === this.switching.rigId) this.switching = null;
    } else if (topic === 'snapshot') this.rig.snapshot = v;
    else if (topic === 'setlist') this.rig.setlist = v;
    else if (topic === 'library.index') {
      this.rig.library = v;
      this.rematch();
    }
    this.pump();
  }

  // ---- SetFlow's side

  /**
   * A SetFlow status (readStatus's view). Turns what changed into intents.
   * @param {{session: object|null, title: string|null, service: object|null}} view
   */
  onStatus(view) {
    this.lastStatus = view;
    const prev = this.sf.session || this.held;
    const s = view.session;
    const prevService = this.sf.service;
    this.sf.session = s;
    if (!s) {
      // SetFlow plays nothing (or sent a state this reader can't use). Its title, setlist and match are kept: if the
      // same session comes back, it is not new, so the keys player's own song, key and snapshot stay (review S4).
      // What still waits for it is held, not sent (plan: 'wait' with no session; N13), and goes on if it comes back:
      // dropping it lost a song switch waiting for its retry (review round 2, R2-1). A new session replaces it.
      // The fade is dropped (it was for an end SetFlow no longer shows) and the swell lets go.
      this.held = prev;
      if (!this.gap) this.gapSong = this.rig.song ? this.rig.song.id : null;
      this.gap = true;
      this.lanes.fade.intent = null;
      this.setSwell(false);
      this.changedNow();
      return this.pump();
    }
    this.held = null;
    // the same session id naming another song is a new session too: a SetFlow that restarted may count its ids from
    // the start again (review round 3, R3-2; how SetFlow makes its ids is a guess). The song id, or with none the title
    const prevTitle = this.sf.title;
    // compared only when both have one: one status whose song id is missing or unreadable is not a new song, or the
    // player's own song and snapshot would be overridden again (round 4, R4-3)
    const sameSong = !prev || (s.songId && prev.songId ? s.songId === prev.songId
      : !s.songId && !prev.songId ? view.title === prevTitle : true);
    this.sf.title = view.title;
    this.sf.service = view.service;
    const newSession = !prev || prev.id !== s.id || !sameSong;
    if (newSession) {
      this.problems.clear();
      this.lanes.scene.intent = null; // the old song's section is gone
      this.lanes.fade.intent = null; // and so is its end (review S3)
      this.lanes.song.intent = null; // and a switch to the old song, if one still waited
      this.lanes.key.intent = null; // and its key, even if the new key can't be read or isn't followed (N-R3-1)
      this.keyApplied = null; // the new song's first key is compared with Rig's
      this.keyNote = null;
      this.keyLost = false;
      if (this.sf.sectionsFor !== s.id) this.sf.sections = new Map();
      this.matched = this.resolveSong(view.title, s.songId);
      if (this.settings.followSong !== false && this.matched.rigId) {
        this.lanes.song.intent = { rigId: this.matched.rigId, index: this.setlistIndexOf(this.matched.rigId) };
      }
    }
    // a song switch held through a gap is old news if the keys player picked a song meanwhile: theirs stays (N-R3-2)
    const held = this.lanes.song.intent;
    const now = this.rig.song ? this.rig.song.id : null;
    if (!newSession && this.gap && held && now !== this.gapSong && now !== held.rigId) this.lanes.song.intent = null;
    // the key: a new song, or the MD changed it
    if (newSession || prev.key !== s.key) this.keyChanged();
    // the section
    if (newSession || prev.occurrenceId !== s.occurrenceId) this.sectionChanged();
    // vamp and end: a swell or a fade starts only on a change seen while connected (a reconnect into a vamp or an
    // ended song starts nothing: it may be long over); letting a swell go is always safe
    const seen = !newSession && !this.away && !this.gap;
    this.away = false;
    this.gap = false;
    if (seen && !prev.vamping && s.vamping && this.settings.vamp === 'swell') this.setSwell(true);
    else if (newSession || !s.vamping || s.status === 'ended') this.setSwell(false);
    else this.setSwell(this.swellWant); // re-arms a swell that Rig refused
    // only a song that was playing fades: END pressed at Ready ends nothing that sounds. The fade belongs to this
    // session's end: it is not sent once SetFlow has moved on (review S3)
    if (seen && prev.status === 'active' && s.status === 'ended') {
      const secs = this.settings.endFade;
      if (typeof secs === 'number' && secs > 0) this.lanes.fade.intent = { secs, session: s.id };
    }
    // the setlist's next song
    const next = nextTitle(view.service);
    if (newSession || next !== nextTitle(prevService)) this.cueChanged(next);
    this.changedNow();
    this.pump();
  }

  /**
   * Whether SetFlow's song runs in Rig: always when the plugin doesn't follow songs (the key and the sections apply to
   * what Rig plays), else only when it found the Rig song.
   */
  targetKnown() {
    return this.settings.followSong === false || !!(this.matched && this.matched.rigId);
  }

  /**
   * The swell SetFlow's vamp asks for. The lane compares it with what Rig has. Called on every status, so a swell
   * Rig refused for good (a `failed` swell(false)) is tried again at SetFlow's next status (review round 2, R2-4).
   */
  setSwell(on) {
    const l = this.lanes.swell;
    if (on !== this.swellWant) {
      this.swellWant = on;
      l.intent = { on };
    } else if (on !== this.swellOn && !l.intent && !l.inflight) {
      l.intent = { on };
    }
  }

  /**
   * SetFlow's performance key → an intent to bring the song it is on in Rig to that key. The key rule (review round
   * 2, R2-2; the lane file): the song's first key moves Rig's song to SetFlow's key when both are major or both
   * minor, and sends nothing, with a warning, when the modes differ (E against Em, or F#m against A: which of the two
   * data sets spells the mode right can't be told). After that every change of SetFlow's key is a step between
   * SetFlow's own keys (F to G: +2), applied to what Rig plays, so a key the player set by hand moves by the same
   * step. The intent names only SetFlow's newest key; the plan works out the step from `keyApplied` (round 3).
   */
  keyChanged() {
    const s = this.sf.session;
    if (this.settings.followKey === false || !s) return;
    const l = this.lanes.key;
    if (!this.targetKnown()) {
      l.intent = null;
      return;
    }
    const k = parseKey(s.key);
    if (!k) {
      if (s.key) this.problem('key', `Can't read SetFlow's key "${s.key}"`);
      return;
    }
    l.intent = { rigId: this.targetSong(), key: k, text: s.key };
  }

  /** The setlist's next song (a title, or null) → an intent to cue it in Rig. */
  cueChanged(title) {
    this.cueTitle = title;
    this.lanes.cue.intent = null; // a cue for an older next song never goes
    if (this.settings.cueNext === false || !title) return;
    const n = this.resolveSong(title, null);
    this.cueMatched = !!n.rigId;
    if (n.rigId) this.lanes.cue.intent = { rigId: n.rigId };
  }

  /**
   * Rig's library changed (a song added or renamed). Only what found no Rig song is matched again: re-reading the
   * key or the cue here would undo the keys player's own changes (a transpose changes library.index too).
   */
  rematch() {
    const s = this.sf.session;
    if (!s) return;
    if (this.matched && !this.matched.rigId) {
      this.matched = this.resolveSong(this.sf.title, s.songId);
      if (this.matched.rigId && this.settings.followSong !== false) {
        this.lanes.song.intent = { rigId: this.matched.rigId, index: this.setlistIndexOf(this.matched.rigId) };
        this.keyChanged();
        this.sectionChanged();
      }
    }
    if (this.cueTitle && !this.cueMatched) this.cueChanged(this.cueTitle);
    this.changedNow();
  }

  /**
   * The sections of the session `sessionId` arrived (from /api/session/content).
   * @param {string} sessionId
   * @param {Map<string, {type: string, label: string}>} sections
   */
  onSections(sessionId, sections) {
    this.sf.sections = sections;
    this.sf.sectionsFor = sessionId;
    if (this.sf.session && this.sf.session.id === sessionId) {
      this.sectionChanged();
      this.changedNow();
      this.pump();
    }
  }

  /** The current occurrence → an intent for its snapshot (or nothing: unmapped, or not known yet). */
  sectionChanged() {
    const s = this.sf.session;
    this.sectionLabel = null;
    if (!s || !s.sectionId) return;
    const sec = this.sf.sectionsFor === s.id ? this.sf.sections.get(s.sectionId) : null;
    if (!sec) return; // onSections calls this again when they arrive
    this.sectionLabel = sec.label || sec.type;
    if (!this.targetKnown()) {
      this.lanes.scene.intent = null;
      return;
    }
    const n = this.snapshotFor(sec);
    if (n === undefined) return;
    if (n === null) {
      this.problem('scene', `"${sec.label || sec.type}" maps to the song's own levels: Rig can't do that yet`);
      return;
    }
    this.lanes.scene.intent = { n, occ: s.occurrenceId, rigId: this.targetSong() };
  }

  /**
   * sectionMap's snapshot for a section: 1-based numbers as Rig's snapshot buttons show them → 0-based; undefined =
   * not mapped (leave Rig as it is); null = mapped to 0 ("own levels", which scenes.go can't reach: see the lane file).
   * Keys match the section's type ('prechorus'), else its name without a trailing number ("Pre-Chorus 2").
   */
  snapshotFor(sec) {
    const map = isObj(this.settings.sectionMap) ? this.settings.sectionMap : {};
    const byKey = new Map(Object.entries(map).map(([k, v]) => [sectionKey(k), v]));
    const name = sectionKey(sec.label).replace(/\d+[a-z]?$/, '');
    const v = byKey.has(sectionKey(sec.type)) ? byKey.get(sectionKey(sec.type))
      : byKey.has(name) ? byKey.get(name) : undefined;
    if (v === undefined) return undefined;
    const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : NaN;
    if (n === 0) return null;
    if (!Number.isInteger(n) || n < 1 || n > 64) {
      this.problem('scene', `sectionMap: "${v}" is not a snapshot number`);
      return undefined;
    }
    return n - 1;
  }

  /**
   * The Rig song SetFlow's song is (or is about to be) on Rig: the matched song while following songs (null when
   * none matched: see targetKnown), else the one Rig plays.
   */
  targetSong() {
    const l = this.lanes.song;
    if (l.intent) return l.intent.rigId;
    if (this.settings.followSong !== false) return this.matched ? this.matched.rigId : null;
    return this.rig.song ? this.rig.song.id : null;
  }

  /**
   * SetFlow's song → a Rig song id: a link in `songLinks` (by SetFlow title; the value is a Rig song name or id),
   * else the same title, else the same loose title. Two Rig songs with that title: no match (never guess on stage).
   * @param {string|null} title
   * @returns {{title: string|null, rigId: string|null, how: string}}
   */
  resolveSong(title, _songId) {
    const lib = this.rig.library && Array.isArray(this.rig.library.songs) ? this.rig.library.songs : [];
    if (!title) return { title, rigId: null, how: 'no title' };
    const links = isObj(this.settings.songLinks) ? this.settings.songLinks : {};
    const want = normTitle(title);
    for (const [k, v] of Object.entries(links)) {
      if (normTitle(k) !== want || typeof v !== 'string') continue;
      const byId = lib.find((s) => s.id === v);
      if (byId) return { title, rigId: byId.id, how: 'link' };
      const byName = lib.filter((s) => normTitle(s.name) === normTitle(v));
      if (byName.length === 1) return { title, rigId: byName[0].id, how: 'link' };
      return { title, rigId: null, how: byName.length ? 'link names two songs' : 'link names no Rig song' };
    }
    for (const [how, f] of [['title', normTitle], ['loose title', looseTitle]]) {
      const hits = lib.filter((s) => f(s.name) === f(title) && f(title) !== '');
      if (hits.length === 1) return { title, rigId: hits[0].id, how };
      if (hits.length > 1) return { title, rigId: null, how: `${hits.length} Rig songs are called that` };
    }
    const more = this.rig.library && this.rig.library.more ? ' (Rig sent part of its library)' : '';
    return { title, rigId: null, how: `no Rig song${more}` };
  }

  /** The song's place in Rig's current setlist, so a switch keeps setlist navigation where it is. */
  setlistIndexOf(rigId) {
    const sl = this.rig.setlist;
    if (!sl || !Array.isArray(sl.songs)) return undefined;
    const i = sl.songs.findIndex((s) => s && s.id === rigId);
    return i >= 0 ? i : undefined;
  }

  /** SetFlow dropped. With keepPlayingOnDisconnect nothing is sent; the old state stays for the next status. */
  onDisconnect() {
    this.away = true;
    this.changedNow();
  }

  // ---- carrying intents out

  /** Try every lane; send what is ready. Safe to call any time. */
  pump() {
    for (const lane of LANES) this.tryLane(lane);
  }

  tryLane(lane) {
    const l = this.lanes[lane];
    if (!l.intent || l.inflight) return;
    if (l.waitFor === l.intent && this.now() < l.waitUntil) return this.wake(l.waitUntil - this.now());
    const step = this.plan(lane, l.intent);
    if (step === 'wait') return;
    if (step === 'done') {
      l.intent = null;
      return;
    }
    const name = ACTION[lane];
    const bucket = HEAVY.has(name) ? this.heavy : null;
    if (!this.bucket.take()) return this.wake(this.bucket.waitMs());
    if (bucket && !bucket.take()) return this.wake(bucket.waitMs());
    const intent = l.intent;
    l.inflight = true;
    this.stats.acts++;
    const t0 = this.now();
    this.host.act(name, step).then((value) => {
      l.inflight = false;
      if (l.intent === intent) l.intent = null;
      this.answered(lane, intent, value, this.now() - t0, step);
      this.pump();
    }, (e) => {
      l.inflight = false;
      const code = e && e.code;
      // a transpose that timed out may still run on Rig's stalled page: count it as done, so the next step doesn't
      // repeat it (S8); the status says it wasn't answered. Refused ones (rate-limited, busy) never ran
      if (lane === 'key' && code === 'timeout') {
        this.keyApplied = intent.key;
        // if it never ran (the page reloaded), Rig is a step off: say so for the rest of the song, whatever follows
        this.keyLost = true;
        this.changedNow();
      }
      if (l.intent !== intent) {
        // a newer intent replaced it meanwhile: that one goes now, without the old one's wait (review S7)
      } else if (code === 'rate-limited' || code === 'busy' || (code === 'timeout' && RETRY_TIMEOUT.has(lane))) {
        this.stats.retried++;
        l.waitFor = intent;
        l.waitUntil = this.now() + RETRY_MS;
        this.wake(RETRY_MS);
      } else {
        l.intent = null;
        this.stats.refused++;
        if (code === 'timeout') this.problem(lane, `${name}: no answer from Worship Rig; not sent again`);
        else if (code !== 'stopped') this.problem(lane, `${name}: ${code || 'failed'}`);
      }
      this.pump();
    });
  }

  /**
   * What `lane` should send for `intent` now: an args array, 'wait' (Rig isn't ready for it yet) or 'done' (nothing
   * to send: Rig is already there, or the intent no longer applies).
   */
  plan(lane, intent) {
    const song = this.rig.song;
    // a status without a session: what waits for it is held until SetFlow's session comes back (or a new one
    // replaces it); a swell can still let go
    if (!this.sf.session && lane !== 'swell') return 'wait';
    // a switch Rig accepted counts as busy until its song topic shows it: until then the topic names the old song,
    // which the lanes below would take for the keys player moving on
    const switching = !!this.switching && this.now() < this.switching.until;
    const songBusy = this.lanes.song.intent !== null || this.lanes.song.inflight || switching;
    switch (lane) {
      case 'song':
        if (song && song.id === intent.rigId) return 'done';
        return intent.index === undefined ? [intent.rigId] : [intent.rigId, { index: intent.index }];
      case 'key': {
        if (songBusy) return 'wait';
        if (!song) return 'wait';
        if (intent.rigId && song.id !== intent.rigId) return 'done'; // the keys player moved on: don't chase
        const want = intent.key;
        const from = this.keyApplied;
        if (from && from.minor === want.minor) {
          // a step between SetFlow's keys, from the last one Rig got to
          const d = keyDelta(from.pc, want.pc);
          return d === 0 ? 'done' : [d];
        }
        if (from) {
          // SetFlow changed mode mid-song (Em relabelled G, or E to Em): the same guess as a first-key mismatch, so
          // the same answer: nothing sent, Rig counts as at SetFlow's new key, and the status says so (round 4, R4-2)
          this.keyApplied = want;
          this.keyNote = `Key: SetFlow changed mode (${intent.text}); not transposed`;
          this.changedNow();
          return 'done';
        }
        // the song's first key: compare with Rig's own key
        const k = parseKey(song.key);
        if (!k) return 'done';
        if (k.minor !== want.minor) {
          // no guess: Rig counts as at SetFlow's key from here, so later changes are steps from it
          this.keyApplied = want;
          this.keyNote = `Key: SetFlow says ${intent.text}, Rig's song is ${song.key}; not transposed`;
          this.changedNow();
          return 'done';
        }
        const d = keyDelta(k.pc, want.pc);
        if (d === 0) this.keyApplied = want;
        return d === 0 ? 'done' : [d];
      }
      case 'scene': {
        if (songBusy) return 'wait';
        const snap = this.rig.snapshot;
        // a song still loading answers scenes.go false: wait until Rig plays the song this section belongs to
        if (intent.rigId && song && song.id === intent.rigId && snap && snap.songId !== intent.rigId) return 'wait';
        if (intent.rigId && song && song.id !== intent.rigId) return 'done';
        // what plays: the plugin's own last snapshot while the topic may still be behind it, else the topic
        const own = this.sceneSent && this.now() - this.sceneSent.at < SNAP_SETTLE_MS ? this.sceneSent : null;
        const playing = own || (snap && { songId: snap.songId, n: snap.n });
        if (playing && playing.songId === (song && song.id) && playing.n === intent.n) return 'done';
        return [intent.n];
      }
      case 'cue':
        if (songBusy || !song) return 'wait';
        if (song.id === intent.rigId || song.cued === intent.rigId) return 'done'; // cueing what plays clears it
        return [intent.rigId];
      case 'swell':
        // what SetFlow asks for now, not what the intent said when it was made: a vamp that ended while swell(true)
        // waited or was in flight sends swell(false) after it (review S2)
        if (this.swellWant === this.swellOn) return 'done';
        return [this.swellWant];
      case 'fade': {
        const s = this.sf.session;
        if (!s || s.id !== intent.session || s.status !== 'ended') return 'done';
        return [intent.secs];
      }
      default:
        return 'done';
    }
  }

  answered(lane, intent, value, ms, args) {
    if (lane === 'swell') {
      // a vamp that ended while this was in flight left a newer intent in the lane: pump() sends it next
      this.swellOn = value === true || (value !== false && args[0] === true);
    }
    if (lane === 'scene' && value === true) {
      this.sceneSent = { songId: intent.rigId || (this.rig.song && this.rig.song.id), n: intent.n, at: this.now() };
    }
    if (lane === 'song' && value !== false && !(this.rig.song && this.rig.song.id === intent.rigId)) {
      this.switching = { rigId: intent.rigId, until: this.now() + SWITCH_SETTLE_MS };
      this.wake(SWITCH_SETTLE_MS);
    }
    if (lane === 'key' && value === true) this.keyApplied = intent.key;
    // (a fade does not end a swell: the engine's fadeOutAll leaves the mod wheel up, so the swell lane still lets it
    // go; found by the interop run against SetFlow, where the swell's turn came after the fade's answer)
    if (value === false) {
      const why = { song: 'Rig could not switch to that song', key: 'Rig could not transpose that far',
        scene: `This song has no snapshot ${intent.n + 1}`, cue: 'Rig could not cue the next song' }[lane];
      if (why) this.problem(lane, why);
    } else {
      this.problems.delete(lane);
    }
    this.host.log('debug', `${ACTION[lane]} ${JSON.stringify(intent)} → ${JSON.stringify(value)} in ${ms} ms`);
    this.changedNow();
  }

  /** Pump again in `ms`. An earlier wake than the one set gets its own timer (a 300 ms retry must not wait for a
   * 2 s switch settle); a later one waits for the one set, which pumps anyway. */
  wake(ms) {
    const at = this.now() + ms;
    if (this.timer && this.timerAt <= at) return;
    this.timerAt = at;
    const t = this.setTimer(() => {
      if (this.timer === t) {
        this.timer = null;
        this.timerAt = Infinity;
      }
      this.pump();
    }, Math.max(1, Math.ceil(ms)));
    this.timer = t;
  }

  problem(lane, text) {
    this.problems.set(lane, text);
    this.host.log('warn', text);
    this.changedNow();
  }

  changedNow() {
    this.host.changed();
  }

  /** What the status line says about following (without the connection part). */
  summary() {
    const s = this.sf.session;
    if (!s) return { state: 'ok', text: 'Connected; SetFlow plays nothing yet' };
    const title = this.sf.title || 'a song';
    if (this.settings.followSong !== false && this.matched && !this.matched.rigId) {
      return { state: 'warning', text: `"${title}": ${this.matched.how}` };
    }
    const problem = [...this.problems.values()].pop();
    if (problem) return { state: 'warning', text: problem };
    if (this.keyLost) return { state: 'warning', text: 'Key: Rig didn\'t answer a transpose; check the key' };
    if (this.keyNote) return { state: 'warning', text: this.keyNote };
    if (this.sectionsFailed === s.id) return { state: 'warning', text: `${title}: no sections, so no snapshots` };
    const where = s.status === 'ended' ? 'ended' : s.vamping ? 'vamp' : this.sectionLabel || s.status;
    return { state: 'ok', text: `${title} · ${where}` };
  }
}
