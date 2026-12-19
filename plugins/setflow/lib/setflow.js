// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Ryan Ye
//
// SetFlow's LAN protocol as this plugin reads it (protocol-level interop only, DECISIONS D39: SetFlow has no licence,
// so none of its code or text is here). Learned from andteklin/setflow at 741b972 (native/docs/lanes/PL8-LANE.md):
//
//   WebSocket  ws://<host>:5280/ws. The host sends {type:'status', status} at once and after every change, plus
//              'inputs', 'ack', 'inputResult', 'clients', 'library', 'midi', 'error'. A client says
//              {type:'hello', clientId, role:'musician'|'control'|'stage'}; a conductor sends {type:'command',
//              envelope}; an approved clicker sends {type:'input', command:{type:'NEXT'|'PREVIOUS'}}.
//   HTTP       GET /api/session/content (the pinned song's sections, with their type), GET /api/songs/<id> (the
//              same sections, a fallback), POST /api/session/control {controllerId}, POST /api/inputs/request
//              {clientId, label}.
//
// Everything here is a tolerant reader: unknown fields are ignored, a missing or mistyped field reads as "unknown"
// (null), never as an error, so a newer SetFlow degrades instead of breaking the follower.

export const WS_PATH = '/ws';
export const CONTENT_PATH = '/api/session/content';
export const CONTROL_PATH = '/api/session/control';
export const INPUT_REQUEST_PATH = '/api/inputs/request';
/** @param {string} id */
export const songPath = (id) => `/api/songs/${encodeURIComponent(id)}`;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v, max = 256) => (typeof v === 'string' && v.length <= max ? v : null);
const int = (v) => (Number.isInteger(v) ? v : null);

/**
 * One WebSocket text from SetFlow → the parsed object, or null (not JSON, not an object, no `type`).
 * @param {string} text
 * @returns {object|null}
 */
export function parseMessage(text) {
  if (typeof text !== 'string') return null;
  let m;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  return isObj(m) && typeof m.type === 'string' ? m : null;
}

/**
 * @typedef {object} SessionView
 * @property {string} id the session id (a new one per song loaded)
 * @property {number} revision
 * @property {string|null} songId SetFlow's song id
 * @property {string} status 'ready' | 'active' | 'ended', or whatever a newer SetFlow sends
 * @property {string|null} key the performance key, as SetFlow writes it
 * @property {boolean} vamping
 * @property {string|null} occurrenceId the current section occurrence (null at Ready and after the end)
 * @property {string|null} sectionId that occurrence's section
 * @property {Array<{id:string, sectionId:string}>} sequence the occurrences in play order
 */

/**
 * A `status` message's LiveStatus → what the follower and the controller use.
 * @param {*} status
 * @returns {{session: SessionView|null, controllerId: string|null, title: string|null,
 *   service: {name: string|null, index: number, items: Array<{title: string|null, key: string|null}>}|null}}
 */
export function readStatus(status) {
  const s = isObj(status) ? status : {};
  const st = isObj(s.state) ? s.state : null;
  let session = null;
  if (st && str(st.sessionId)) {
    const sequence = (Array.isArray(st.sequence) ? st.sequence : [])
      .filter((o) => isObj(o) && str(o.id) && str(o.sectionId))
      .map((o) => ({ id: o.id, sectionId: o.sectionId }));
    const occurrenceId = str(st.currentOccurrenceId);
    const cur = occurrenceId ? sequence.find((o) => o.id === occurrenceId) : null;
    session = {
      id: st.sessionId,
      revision: int(st.revision) ?? 0,
      songId: str(st.songId),
      status: str(st.status, 32) ?? 'unknown',
      key: str(st.performanceKey, 64),
      vamping: st.vamping === true,
      occurrenceId: cur ? occurrenceId : null,
      sectionId: cur ? cur.sectionId : null,
      sequence,
    };
  }
  let service = null;
  if (isObj(s.service) && Array.isArray(s.service.items) && int(s.service.index) !== null) {
    service = {
      name: str(s.service.name),
      index: s.service.index,
      items: s.service.items.map((i) => (isObj(i) ? { title: str(i.title), key: str(i.performanceKey, 64) }
        : { title: null, key: null })),
    };
  }
  return { session, controllerId: str(s.controllerId), title: str(s.title), service };
}

/**
 * The sections of a session-content or song-detail answer → Map(sectionId → {type, label}). `type` is SetFlow's
 * section type id ('verse', 'chorus', 'custom'…), `label` the name as the chart wrote it.
 * @param {*} body the parsed JSON
 * @returns {Map<string, {type: string, label: string}>}
 */
export function readSections(body) {
  const out = new Map();
  const list = isObj(body) && Array.isArray(body.sections) ? body.sections : [];
  for (const s of list) {
    if (!isObj(s) || !str(s.id)) continue;
    out.set(s.id, { type: str(s.type, 64) ?? '', label: str(s.sourceLabel) ?? str(s.displayLabel) ?? '' });
  }
  return out;
}

/**
 * The approved and pending clicker devices of an `inputs` message, as client id sets.
 * @param {*} inputs
 * @returns {{approved: Set<string>, pending: Set<string>}}
 */
export function readInputs(inputs) {
  const ids = (l) => new Set((Array.isArray(l) ? l : []).map((d) => isObj(d) && str(d.clientId)).filter(Boolean));
  const i = isObj(inputs) ? inputs : {};
  return { approved: ids(i.approved), pending: ids(i.pending) };
}
