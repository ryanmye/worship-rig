// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Ryan Ye
//
// Rig as a SetFlow controller (D39, Ryan 2026-11-28): the plugin's exports (a pedal or MIDI Learn, through
// action.invoke) send SetFlow's live commands. The `control` setting picks one of two paths:
//
//   clicker    SetFlow's approved-input path: NEXT and PREVIOUS only. The plugin asks once to be an input
//              (POST /api/inputs/request); the MD approves it in SetFlow's Control View, which stays the conductor.
//   conductor  full control: every command, as SetFlow's conductor. SetFlow has no login, so taking control
//              (POST /api/session/control) is opt-in, says so on the status line, and happens only on a press.
//
// Presses go one at a time, each with the revision the last answer gave (as SetFlow's own clients do), so two quick
// presses are never refused as stale. At most 4 wait; more are refused. A press runs only in the mode it was made in:
// turning control off (or changing it) drops what still waits, and a press whose control POST was answered after
// that sends nothing (review S5). Turning control off does not hand control back: SetFlow's protocol (as the lane
// file reads it) has no release, only a POST naming the new conductor, and the plugin can't know who that should be.
// The MD takes it back in SetFlow's Control View.
//
// Taking control from someone else shows a toast (ui.notify), and the status line says while someone else has it
// (review S9).

import { RigError } from '../rig-plugin.js';
import { CONTROL_PATH, INPUT_REQUEST_PATH, readInputs, readStatus } from './setflow.js';

/** Export name → SetFlow command. `jump.<type>` jumps to a section of that type. */
export const COMMANDS = Object.freeze({ next: 'NEXT', previous: 'PREVIOUS', repeat: 'REPEAT', vamp: 'VAMP',
  end: 'END' });
const CLICKER = new Set(['NEXT', 'PREVIOUS']);
const ANSWER_MS = 4000;
const MAX_WAITING = 4;

export class Conductor {
  /**
   * @param {object} o
   * @param {import('./link.js').SetFlowLink} o.link
   * @param {() => object} o.settings
   * @param {string} o.clientId
   * @param {() => Map<string, {type: string, label: string}>} o.sections the session's sections (the follower's)
   * @param {(level: string, text: string) => void} o.log
   * @param {() => void} o.changed
   * @param {(text: string) => void} [o.notify] a toast in Rig (ui.notify)
   * @param {(fn: Function, ms: number) => *} [o.setTimer]
   * @param {() => string} [o.newId]
   */
  constructor(o) {
    this.o = o;
    this.setTimer = o.setTimer || ((fn, ms) => setTimeout(fn, ms));
    this.newId = o.newId || (() => `rig-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
    this.view = null; // readStatus of the last status
    this.inputs = { approved: new Set(), pending: new Set() };
    this.asked = false; // a clicker request sent on this connection
    this.chain = Promise.resolve();
    this.waiting = 0;
    this.acks = new Map(); // commandId → resolve
    this.inputAnswers = []; // FIFO of resolves (SetFlow answers inputs in order)
    this.lastAck = null; // the newest state an ack carried (it can be ahead of the last status)
    this.seq = 0; // arrival order of statuses and acks (a song change's ack names the new session)
    this.viewSeq = 0;
    this.ackSeq = 0;
    this.stats = { sent: 0, accepted: 0, rejected: 0, tookControl: 0 };
  }

  get mode() {
    const m = this.o.settings().control;
    return m === 'clicker' || m === 'conductor' ? m : 'off';
  }

  /**
   * The status line's prefix: full control is always shown while it is on (SetFlow has no auth), and so is someone
   * else conducting, as the next press takes control from them.
   */
  label() {
    if (this.mode === 'conductor') {
      const other = this.view && this.view.controllerId && this.view.controllerId !== this.o.clientId;
      return other ? 'FULL CONTROL (the MD has it) · ' : 'FULL CONTROL of SetFlow · ';
    }
    if (this.mode === 'clicker') {
      if (this.inputs.approved.has(this.o.clientId)) return 'Clicker · ';
      return this.asked || this.inputs.pending.has(this.o.clientId) ? 'Clicker: waiting for the MD · ' : '';
    }
    return '';
  }

  // ---- what SetFlow says

  onStatus(status) {
    this.view = readStatus(status);
    this.viewSeq = ++this.seq;
  }

  onInputs(inputs) {
    this.inputs = readInputs(inputs);
    this.o.changed();
  }

  onAck(ack) {
    if (!ack || typeof ack.commandId !== 'string') return;
    if (ack.state && typeof ack.state === 'object') {
      this.lastAck = ack.state;
      this.ackSeq = ++this.seq;
    }
    const done = this.acks.get(ack.commandId);
    if (done) {
      this.acks.delete(ack.commandId);
      done(ack);
    }
  }

  onInputResult(r) {
    const done = this.inputAnswers.shift();
    if (done) done(r || {});
  }

  /** A new connection: ask again to be a clicker if that is the mode and SetFlow doesn't know us yet. */
  onConnected() {
    this.asked = false;
    this.inputAnswers.splice(0).forEach((f) => f({ accepted: false, message: 'reconnected' }));
    if (this.mode === 'clicker') this.requestInput();
  }

  async requestInput() {
    if (this.asked || this.inputs.approved.has(this.o.clientId)) return;
    this.asked = true;
    this.o.changed();
    try {
      await this.o.link.http(INPUT_REQUEST_PATH, { method: 'POST',
        body: { clientId: this.o.clientId, label: 'Worship Rig (keys)' } });
    } catch (e) {
      this.asked = false;
      this.o.log('warn', `clicker request: ${e && e.code}`);
    }
  }

  // ---- a press

  /**
   * action.invoke {name}: one press. Resolves {sent, accepted}; rejects with a RigError the host shows nobody but
   * logs (api.md §9.4).
   * @param {string} name an export name
   */
  invoke(name) {
    const cmd = this.commandFor(name);
    if (this.mode === 'off') {
      return Promise.reject(new RigError('failed', 'SetFlow control is off (the plugin\'s settings)'));
    }
    if (!cmd) return Promise.reject(new RigError('invalid', `no such SetFlow command: ${name}`));
    if (this.mode === 'clicker' && !CLICKER.has(cmd.type)) {
      return Promise.reject(new RigError('failed', `${cmd.type} needs the full conductor setting`));
    }
    if (this.waiting >= MAX_WAITING) return Promise.reject(new RigError('busy', 'too many presses waiting'));
    this.waiting++;
    const mode = this.mode;
    const run = () => {
      this.stillIn(mode);
      return mode === 'clicker' ? this.click(cmd) : this.conduct(cmd);
    };
    const p = this.chain.then(run, run).finally(() => { this.waiting--; });
    this.chain = p.catch(() => {});
    return p;
  }

  /** Throws unless control is still in `mode` (the press was made in it). */
  stillIn(mode) {
    if (this.mode === mode) return;
    throw new RigError('failed', this.mode === 'off' ? 'SetFlow control was turned off; the press was dropped'
      : 'SetFlow control was changed; the press was dropped');
  }

  /** The SetFlow command for an export, or null. Jumps resolve the section type against the current song. */
  commandFor(name) {
    if (Object.hasOwn(COMMANDS, name)) return { type: COMMANDS[name] };
    const m = /^jump\.([a-z]+)$/.exec(name);
    if (!m) return null;
    return { type: 'JUMP', want: m[1] };
  }

  async click(cmd) {
    if (!this.inputs.approved.has(this.o.clientId)) {
      this.requestInput();
      throw new RigError('failed', 'Waiting for the MD to approve Worship Rig as a clicker in SetFlow');
    }
    const answer = new Promise((resolve) => {
      this.inputAnswers.push(resolve);
      this.setTimer(() => {
        const i = this.inputAnswers.indexOf(resolve);
        if (i >= 0) this.inputAnswers.splice(i, 1);
        resolve({ accepted: false, message: 'no answer from SetFlow' });
      }, ANSWER_MS);
    });
    this.stats.sent++;
    if (!(await this.o.link.send({ type: 'input', command: { type: cmd.type } }))) {
      this.inputAnswers.splice(this.inputAnswers.length - 1, 1);
      throw new RigError('failed', 'SetFlow is not connected');
    }
    const r = await answer;
    if (r.accepted) this.stats.accepted++;
    else this.stats.rejected++;
    if (!r.accepted) throw new RigError('failed', String(r.message || 'refused').slice(0, 200));
    return { sent: cmd.type, accepted: true };
  }

  async conduct(cmd) {
    let state = this.newestState();
    if (!state) throw new RigError('failed', 'SetFlow plays nothing yet');
    if (this.view.controllerId !== this.o.clientId) {
      // SetFlow has no auth: taking control is what the user opted into with the conductor setting
      const from = this.view.controllerId;
      // checked again when the POST's turn comes: control turned off meanwhile takes nothing (review round 2, R2-3)
      const r = await this.o.link.http(CONTROL_PATH, { method: 'POST', body: { controllerId: this.o.clientId },
        guard: () => this.stillIn('conductor') });
      if (r.status !== 200) throw new RigError('failed', `SetFlow refused control (${r.status})`);
      this.stats.tookControl++;
      if (r.json) this.view = readStatus(r.json);
      state = this.newestState();
      this.o.log('info', 'took control of SetFlow (full conductor setting)');
      if (from && this.o.notify) this.o.notify('Worship Rig took control of SetFlow (a pedal press)');
      this.o.changed();
      if (!state) throw new RigError('failed', 'SetFlow plays nothing yet');
    }
    const command = { type: cmd.type };
    if (cmd.type === 'JUMP') {
      const target = this.jumpTarget(cmd.want, state);
      if (!target) throw new RigError('failed', `this song has no ${cmd.want}`);
      Object.assign(command, target);
    }
    this.stillIn('conductor'); // turned off while the control POST was out: send nothing
    const commandId = this.newId();
    const envelope = { commandId, sessionId: state.sessionId, expectedRevision: state.revision, source: 'midi',
      controllerId: this.o.clientId, command };
    const answer = new Promise((resolve) => {
      this.acks.set(commandId, resolve);
      this.setTimer(() => {
        if (this.acks.delete(commandId)) resolve({ accepted: false, message: 'no answer from SetFlow' });
      }, ANSWER_MS);
    });
    this.stats.sent++;
    if (!(await this.o.link.send({ type: 'command', envelope }))) {
      this.acks.delete(commandId);
      throw new RigError('failed', 'SetFlow is not connected');
    }
    const ack = await answer;
    if (ack.accepted) this.stats.accepted++;
    else this.stats.rejected++;
    if (!ack.accepted) throw new RigError('failed', String(ack.message || ack.reason || 'refused').slice(0, 200));
    return { sent: cmd.type, accepted: true };
  }

  /**
   * The newer of the last status's state and the last ack's: in one session the higher revision; across sessions
   * (an ack for NEXT after the end names the next song's new session) the one that arrived last.
   */
  newestState() {
    const st = this.view && this.view.session ? this.rawState() : null;
    const a = this.lastAck && typeof this.lastAck.sessionId === 'string'
      && Number.isInteger(this.lastAck.revision) ? this.lastAck : null;
    if (!st || !a) return st || a;
    if (a.sessionId === st.sessionId) return a.revision > st.revision ? a : st;
    return this.ackSeq > this.viewSeq ? a : st;
  }

  rawState() {
    const s = this.view.session;
    return { sessionId: s.id, revision: s.revision, currentOccurrenceId: s.occurrenceId,
      sequence: s.sequence };
  }

  /**
   * A section of type `want` to jump to: the next visit after the current one (so its own occurrence), else the
   * first section of that type in the song (SetFlow plays it once, inserted).
   */
  jumpTarget(want, state) {
    const sections = this.o.sections();
    const isType = (sectionId) => {
      const s = sections.get(sectionId);
      return !!s && (s.type === want || s.label.toLowerCase().replace(/[^a-z]/g, '').startsWith(want));
    };
    const seq = Array.isArray(state.sequence) ? state.sequence : [];
    const pos = seq.findIndex((o) => o && o.id === state.currentOccurrenceId);
    const ahead = seq.find((o, i) => i > pos && o && isType(o.sectionId));
    if (ahead) return { sectionId: ahead.sectionId, targetOccurrenceId: ahead.id };
    for (const [id] of sections) if (isType(id)) return { sectionId: id };
    return null;
  }
}
