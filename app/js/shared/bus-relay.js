// The native Mac shell's menu-bar relay (lane N7; docs/menubar-mode.md "Native side: as built"), as a pure model.
// Swift runs it (RigBus.swift: the hub; RigMenuBar.swift: the popover and the status menu); this module is the same
// logic in JS, so its rules run under node against test/phase2/mini/fixtures/bus-messages.json
// (test/unit/native-shell/menubar.test.mjs). Keep the two in step: every rule below names its Swift twin.
//
//   main page  rig.busPublish(json) ──publish──▶ checkBusState ──▶ last state, seq + 1 ──▶ popover (when shown)
//                                                                                     └──▶ status menu
//   popover    rig.miniCommand(json) ─command──▶ checkBusCommand, no `via` ──▶ main page (openMain: the shell)
//
// The checks are rig_bus.h's (rig_bus_check_state / rig_bus_check_command), which port Electron main.js's caps and
// bus.js's rules: a cap in string length (64 KB state, 4 KB command), JSON, a nesting bound of 16, then bus.js. The
// seq rule is preload.js miniSubscribe's: a subscriber takes a state only when its seq is newer than the last one it
// took, so a "last state" reply that arrives after a newer push never overwrites it.
// Pure: no DOM, no Web Audio, no timers.

import { stateError, commandError } from './bus.js';

/** Electron main.js BUS_STATE_MAX = RIG_BUS_STATE_MAX (rig_bus.h), in string length (UTF-16 code units). */
export const RELAY_STATE_MAX = 64 * 1024;
/** Electron main.js BUS_COMMAND_MAX = RIG_BUS_COMMAND_MAX. */
export const RELAY_COMMAND_MAX = 4 * 1024;
/** bus_check.cpp: nested deeper than this is not a bus message. */
export const RELAY_DEPTH = 16;

function deeperThan(v, max, d = 0) {
  if (v === null || typeof v !== 'object') return false;
  if (d >= max) return true;
  for (const x of Array.isArray(v) ? v : Object.values(v)) if (deeperThan(x, max, d + 1)) return true;
  return false;
}

function check(text, max, rule) {
  if (typeof text !== 'string') return 'expected a JSON string';
  if (text.length > max) return `too large (${text.length} > ${max})`;
  let m;
  try {
    m = JSON.parse(text);
  } catch {
    return 'not JSON';
  }
  if (deeperThan(m, RELAY_DEPTH)) return 'too deep';
  return rule(m);
}

/**
 * rig_bus_check_state's rules: null when `text` is a valid bus v1 `state`, else the reason.
 * @param {string} text JSON text
 * @returns {string|null}
 */
export const checkBusState = (text) => check(text, RELAY_STATE_MAX, stateError);

/**
 * rig_bus_check_command's rules: null when `text` is a valid bus v1 `command`, else the reason.
 * @param {string} text JSON text
 * @returns {string|null}
 */
export const checkBusCommand = (text) => check(text, RELAY_COMMAND_MAX, commandError);

/**
 * A subscriber's seq filter (preload.js miniSubscribe; the popover polyfill app/js/native-shell/mini/00-mini.js):
 * `cb(json)` only for a seq newer than the last one taken.
 * @param {(json:string) => void} cb
 * @returns {(json:string, seq:number) => boolean} true when delivered
 */
export function createSeqFilter(cb) {
  let seen = 0;
  return (json, seq) => {
    if (typeof json !== 'string' || !(seq > seen)) return false;
    seen = seq;
    cb(json);
    return true;
  };
}

/**
 * The hub's local side (RigBus.busPublish / localCommand, RigMenuBar's popover push).
 * @param {{deliver:(json:string) => void, openMain:() => void, push:(json:string, seq:number) => void,
 *   onState?:(state:object) => void, afterCommand?:(cmd:object) => void}} o
 *   deliver: a command into the main page (`__rigShell.bus(json)`, the remote's path too). openMain: the shell shows
 *   the window itself (never forwarded, as main.js sendBusCommand). push: a state into the popover
 *   (`__rigShell.miniState(json, seq)`). onState: the status menu's rebuild. afterCommand: the shell's state pump.
 * @returns {{publish:(json:string) => ({ok:true, seq:number, changed:boolean}|{error:string}),
 *   command:(json:string) => ({ok:true}|{error:string}), lastState:() => ({json:string, seq:number}|null),
 *   setShown:(v:boolean) => void, pageGone:() => void, miniReloaded:() => void, readonly seq:number,
 *   readonly shown:boolean}}
 */
export function createRelay(o) {
  let seq = 0;
  let last = null;
  let shown = false;
  let sentSeq = 0;

  // main.js sendToPopover: the newest state, once, and only to a popover that is on screen (a hidden one gets it when
  // it is shown: fewer wake-ups while idle)
  const toMini = () => {
    if (!shown || last === null || sentSeq >= seq) return;
    sentSeq = seq;
    o.push(last, seq);
  };

  return {
    /** RigBus busPublish. An unchanged state (the pump re-sends it) costs no seq and no push. */
    publish(json) {
      const err = checkBusState(json);
      if (err) return { error: err };
      if (json === last) return { ok: true, seq, changed: false };
      last = json;
      seq += 1;
      toMini();
      if (o.onState) o.onState(JSON.parse(json));
      return { ok: true, seq, changed: true };
    },
    /**
     * RigBus localCommand (the popover's miniCommand and the status menu's items). `via` is the relay's own mark for
     * the browser remote (D45): a local page never sets it.
     */
    command(json) {
      const err = checkBusCommand(json);
      if (err) return { error: err };
      const m = JSON.parse(json);
      if (m.via !== undefined) return { error: 'via is set by the relay only' };
      if (m.type === 'openMain') {
        o.openMain();
        return { ok: true };
      }
      o.deliver(json);
      if (o.afterCommand) o.afterCommand(m);
      return { ok: true };
    },
    /** The popover's miniLastState: what a page that just subscribed asks for. */
    lastState: () => (last === null ? null : { json: last, seq }),
    /** NSPopover did show / did close. */
    setShown(v) {
      shown = !!v;
      toMini();
    },
    /** The main page is loading or gone (RigBus.pageLoading / pageGone): its state is not shown any more. */
    pageGone() {
      last = null;
    },
    /** The popover's page loaded again: it has seen nothing (it asks miniLastState itself). */
    miniReloaded() {
      sentSeq = 0;
    },
    get seq() {
      return seq;
    },
    get shown() {
      return shown;
    },
  };
}
