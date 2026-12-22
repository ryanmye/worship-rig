// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Ryan Ye
//
// The SetFlow tab in Perform's sidebar (plugin API 1.1 "panel", Worship Rig 2.2). Rig draws the panel from a list of
// declarative items and sends input back; the plugin is the source of truth (PANEL.md). Two parts:
//
//   panelItems(view)  a pure function: what the plugin knows (connection, SetFlow's song, Rig's key, the settings,
//                     control) → the items. Built for a keys player on stage: one status line, the song, section,
//                     key and next song, the two Follow switches, and the control buttons the `control` setting
//                     allows (greyed with the reason otherwise).
//   Panel             sends it: panel.set when the layout changes, else panel.update for the items whose props
//                     changed. Changes are gathered for MIN_GAP_MS (so a burst of SetFlow statuses is one update),
//                     kept under Rig's buckets (panel.set 2 a second, burst 4; panel.update 20, burst 40), and held
//                     while the panel is hidden (panel.shown false): Rig keeps the last state and the plugin catches
//                     up when it is shown again.
//
// The calls go through the SDK's panel helper (rig.panel.set / rig.panel.update, which check the items first) and
// settings through rig.setSettings. The SDK also paces them under its own buckets (90 % of Rig's); the Panel keeps to
// the same numbers, so nothing ever queues behind a backlog in the SDK.

import { PANEL_LIMITS, TokenBucket } from '../rig-plugin.js';

export const PANEL_TITLE = 'SetFlow';
/** PANEL.md: at most 48 items (a row's buttons count), ids of 1–32 [a-z0-9_-]. */
export const MAX_ITEMS = PANEL_LIMITS.items;
/** The SDK's buckets for panel.set, panel.update and settings.set (90 % of Rig's: PANEL.md "Rate"). */
const L = PANEL_LIMITS;
export const SET_RATE = Object.freeze({ burst: L.sdkSetBurst, perSecond: L.sdkSetPerSecond });
export const UPDATE_RATE = Object.freeze({ burst: L.sdkUpdateBurst, perSecond: L.sdkUpdatePerSecond });
export const SETTINGS_SET_RATE = Object.freeze({ burst: L.sdkSettingsSetBurst, perSecond: L.sdkSettingsSetPerSecond });
/** Changes within this long go out together: at most 10 flushes a second, well under panel.update's 20. */
export const MIN_GAP_MS = 100;
/** How long a press's answer stays on the control line. */
export const PRESS_SHOWN_MS = 4000;
export const SETTINGS_PATH = 'Settings › Plugins › SetFlow';

/** Panel button id → the plugin's export (the same names a pedal or MIDI Learn presses). */
export const BUTTONS = Object.freeze({
  previous: 'previous', next: 'next', repeat: 'repeat', vamp: 'vamp', end: 'end',
  'jump-verse': 'jump.verse', 'jump-chorus': 'jump.chorus', 'jump-bridge': 'jump.bridge',
});
/** Panel toggle id → the setting it shows and writes (one setting, shown in the form and here). */
export const TOGGLES = Object.freeze({ 'follow-song': 'followSong', 'follow-key': 'followKey' });
const CLICKER_BUTTONS = new Set(['previous', 'next']);

/**
 * @typedef {object} PanelView
 * @property {boolean} configured the host setting has an address
 * @property {string|null} host
 * @property {'connecting'|'open'|'retrying'|'bad-config'} conn
 * @property {string} [why] why the last connection failed (the status line's reason)
 * @property {{state: string, text: string}|null} summary the follower's status-line summary (while open)
 * @property {boolean} playing SetFlow has a session
 * @property {string|null} title SetFlow's song
 * @property {string|null} section the section line: a label, 'Vamp', 'Ended', 'Ready'…
 * @property {string|null} sfKey SetFlow's performance key
 * @property {string|null} rigKey the key Rig's song sounds in
 * @property {boolean} keyWarn the key may be off (a mode mismatch, or a transpose Rig didn't answer)
 * @property {{title: string|null, key: string|null}|null|undefined} next the set list's next song; null = the last
 *   song; undefined = no set list
 * @property {boolean} followSong
 * @property {boolean} followKey
 * @property {'off'|'clicker'|'conductor'} control
 * @property {boolean} approved the MD approved Rig as a clicker
 * @property {boolean} otherConducts someone else is SetFlow's conductor
 * @property {{label: string, ok: boolean, text: string}|null} press the last panel press's answer, while shown
 */

const text = (id, t, tone = 'plain') => ({ type: 'text', id, text: t, tone });
const button = (id, label, disabled, style = 'plain') => ({ type: 'button', id, label, style, disabled });

/** The status line: connected / waiting / not reachable, in the plugin's status words. */
function statusText(v) {
  if (!v.configured) return 'SetFlow isn\'t set up';
  switch (v.conn) {
    case 'open': return `Connected to ${v.host}`;
    case 'retrying': return `Not reachable: ${v.why || 'SetFlow went away'}`;
    default: return `Waiting for SetFlow at ${v.host}`;
  }
}

/** The line under the status: the follower's warning, else what the connection means for the music. */
function noteItem(v) {
  if (v.conn === 'open' && v.summary && v.summary.state === 'warning') return text('note', v.summary.text, 'warn');
  if (v.conn === 'retrying') return text('note', 'Rig keeps playing what it was playing', 'muted');
  if (v.conn !== 'open') return text('note', 'Rig plays as it is until SetFlow answers', 'muted');
  if (!v.followSong && !v.followKey) return text('note', 'Sections, vamp and the end still follow SetFlow', 'muted');
  return text('note', 'Following SetFlow', 'muted');
}

function keyItem(v) {
  if (!v.sfKey && !v.rigKey) return text('key', 'Key: –', 'muted');
  const t = `Key: ${v.sfKey || '–'} in SetFlow · Rig plays ${v.rigKey || '–'}`;
  return text('key', v.followKey ? t : `${t} (not following)`, v.keyWarn ? 'warn' : 'plain');
}

function nextItem(v) {
  if (v.next === undefined) return text('next-song', 'Next: no set list in SetFlow', 'muted');
  if (v.next === null) return text('next-song', 'Next: none, this is the last song', 'muted');
  const t = v.next.title || 'an untitled song';
  return text('next-song', `Next: ${t}${v.next.key ? ` (${v.next.key})` : ''}`);
}

/** Why the control buttons can't be pressed, or null when they can (some of them). */
function controlItem(v) {
  if (v.press) return text('control-note', `${v.press.label}: ${v.press.text}`, v.press.ok ? 'muted' : 'warn');
  if (v.control === 'off') return text('control-note', `Control is off. Turn it on in ${SETTINGS_PATH}`, 'muted');
  if (v.conn !== 'open') return text('control-note', 'SetFlow isn\'t connected', 'muted');
  if (v.control === 'clicker') {
    return v.approved ? text('control-note', 'Clicker: Next and Previous. Full conductor has the rest', 'muted')
      : text('control-note', 'Waiting for the MD to approve Worship Rig in SetFlow\'s Control View', 'warn');
  }
  return text('control-note', v.otherConducts ? 'Full control: a press takes over from the MD'
    : 'Full control of SetFlow', 'warn');
}

/** Whether a button can be pressed now. */
function canPress(v, id) {
  if (v.conn !== 'open' || v.control === 'off') return false;
  if (v.control === 'clicker') return v.approved && CLICKER_BUTTONS.has(id);
  return true;
}

/**
 * The panel's items for what the plugin knows now. Every item that can change has an id, and every optional prop
 * that can change is always given, so a change is one panel.update (a prop can't be taken away by an update).
 * @param {PanelView} v
 * @returns {object[]}
 */
export function panelItems(v) {
  const toggles = [
    { type: 'toggle', id: 'follow-song', label: 'Follow the song', value: v.followSong, disabled: false },
    { type: 'toggle', id: 'follow-key', label: 'Follow the key', value: v.followKey, disabled: false },
  ];
  if (!v.configured) {
    return [
      { type: 'status', id: 'conn', text: statusText(v) },
      text('hint', `Set SetFlow's address in ${SETTINGS_PATH}`, 'warn'),
      { type: 'heading', text: 'Follow' },
      ...toggles,
    ];
  }
  const b = (id, label, style) => button(id, label, !canPress(v, id), style);
  return [
    { type: 'status', id: 'conn', text: statusText(v) },
    noteItem(v),
    { type: 'heading', text: 'Now' },
    v.playing ? text('song', v.title || 'An untitled song') : text('song', 'SetFlow plays nothing yet', 'muted'),
    text('section', `Section: ${v.playing && v.section ? v.section : '–'}`, v.playing ? 'plain' : 'muted'),
    keyItem(v),
    nextItem(v),
    { type: 'heading', text: 'Follow' },
    ...toggles,
    { type: 'heading', text: 'Control' },
    controlItem(v),
    { type: 'row', items: [b('previous', 'Previous'), b('next', 'Next', 'primary')] },
    { type: 'row', items: [b('repeat', 'Repeat'), b('vamp', 'Vamp'), b('end', 'End')] },
    { type: 'row', items: [b('jump-verse', 'Verse'), b('jump-chorus', 'Chorus'), b('jump-bridge', 'Bridge')] },
  ];
}

/** Every item, rows' buttons included, flat. */
export function flatItems(items) {
  return items.flatMap((i) => (i.type === 'row' ? [i, ...i.items] : [i]));
}

/** The layout: types and ids, and the whole of any item without an id (it can't be updated, only set again). */
export function layoutKey(items) {
  const one = (i) => (i.type === 'row' ? { type: 'row', items: i.items.map(one) } : i.id ? { type: i.type, id: i.id }
    : i);
  return JSON.stringify(items.map(one));
}

const propsOf = (i) => Object.fromEntries(Object.entries(i).filter(([k]) => !['type', 'id', 'items'].includes(k)));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The panel.update calls that bring `from` to `to` (same layout): one per item whose props changed, with only the
 * changed props.
 * @returns {Array<{id: string, props: object}>}
 */
export function panelUpdates(from, to) {
  const old = new Map(flatItems(from).filter((i) => i.id).map((i) => [i.id, propsOf(i)]));
  const out = [];
  for (const i of flatItems(to)) {
    if (!i.id || i.type === 'row') continue;
    const was = old.get(i.id) || {};
    const props = Object.fromEntries(Object.entries(propsOf(i)).filter(([k, val]) => !same(was[k], val)));
    if (Object.keys(props).length) out.push({ id: i.id, props });
  }
  return out;
}

export class Panel {
  /**
   * @param {object} o
   * @param {(method: string, args: object) => Promise<*>} o.call 'panel.set' {items} / 'panel.update' {id, props}
   * @param {() => object[]} o.build the items for now (panelItems of the plugin's view)
   * @param {(level: string, text: string) => void} o.log
   * @param {(fn: Function, ms: number) => *} [o.setTimer]
   * @param {() => number} [o.now]
   */
  constructor(o) {
    this.o = o;
    this.setTimer = o.setTimer || ((fn, ms) => setTimeout(fn, ms));
    this.now = o.now || (() => Date.now());
    this.setBucket = new TokenBucket(SET_RATE.burst, SET_RATE.perSecond, this.now);
    this.updateBucket = new TokenBucket(UPDATE_RATE.burst, UPDATE_RATE.perSecond, this.now);
    this.shown = false; // until panel.shown says so; the first panel.set goes anyway, so Rig has something to draw
    this.sent = null; // the items as Rig has them (null: nothing set this run, or a refusal: set it all again)
    this.timer = null;
    this.flushing = false;
    this.again = false;
    this.dead = false; // Rig refused the panel for good (no permission, an older Rig, stopping)
    this.lastFlush = -Infinity;
    this.stats = { sets: 0, updates: 0, skippedHidden: 0, refused: 0 };
  }

  /** Something the panel shows may have changed: send it soon (gathered, throttled; held while hidden). */
  changed() {
    if (this.dead) return;
    if (!this.shown && this.sent) {
      this.stats.skippedHidden++;
      return;
    }
    this.schedule(Math.max(0, this.lastFlush + MIN_GAP_MS - this.now()));
  }

  /** panel.shown {shown}. */
  onShown(data) {
    this.shown = !!(data && data.shown === true);
    if (this.shown) this.changed();
  }

  /**
   * The user changed a toggle: Rig draws the new value at once and keeps it, so as far as Rig is concerned that is
   * the value now. Recording it means a setting that didn't change is drawn back with a panel.update.
   */
  userSet(id, value) {
    for (const i of flatItems(this.sent || [])) if (i.id === id) i.value = value;
    this.changed();
  }

  schedule(ms) {
    if (this.timer || this.dead) return;
    this.timer = this.setTimer(() => {
      this.timer = null;
      this.flush();
    }, Math.max(0, Math.ceil(ms)));
  }

  async flush() {
    if (this.dead) return;
    if (this.flushing) {
      this.again = true;
      return;
    }
    this.flushing = true;
    this.lastFlush = this.now();
    try {
      await this.send();
    } finally {
      this.flushing = false;
    }
    if (this.again) {
      this.again = false;
      this.changed();
    }
  }

  async send() {
    if (!this.shown && this.sent) return;
    const items = this.o.build();
    if (!this.sent || layoutKey(items) !== layoutKey(this.sent)) {
      if (!this.setBucket.take()) return this.schedule(this.setBucket.waitMs());
      if (await this.call('panel.set', { items })) {
        this.sent = structuredClone(items);
        this.stats.sets++;
      }
      return;
    }
    for (const u of panelUpdates(this.sent, items)) {
      if (!this.updateBucket.take()) return this.schedule(this.updateBucket.waitMs());
      if (!(await this.call('panel.update', u))) return;
      for (const i of flatItems(this.sent)) if (i.id === u.id) Object.assign(i, structuredClone(u.props));
      this.stats.updates++;
      if (!this.sent) return; // refused meanwhile
    }
  }

  /** One call; true when Rig took it. A refusal decides what's next: set it all again, try later, or give up. */
  async call(method, args) {
    try {
      await this.o.call(method, args);
      return true;
    } catch (e) {
      const code = e && e.code;
      this.stats.refused++;
      if (code === 'no-permission' || code === 'unknown-method' || code === 'stopped' || code === 'api-version') {
        this.dead = true;
        this.o.log(code === 'stopped' ? 'debug' : 'warn', `${method}: ${code}; the SetFlow tab stays as it is`);
        return false;
      }
      this.o.log('warn', `${method}: ${code} ${(e && e.message) || ''}`.trim());
      // invalid (Rig lost the panel, or an item it reads differently), too-large, a timeout: the whole panel again
      if (code !== 'rate-limited') this.sent = null;
      this.schedule(code === 'rate-limited' ? 500 : 1000);
      return false;
    }
  }
}
