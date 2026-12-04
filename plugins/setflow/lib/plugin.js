// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Ryan Ye
//
// The plugin put together on the SDK: handlers first (so nothing Rig sends after welcome is missed), then start(),
// Rig's topics, the SetFlow link, and the status line. main.js runs it in Rig's page; the tests run it against the
// SDK's fake host.

import { RigError } from '../rig-plugin.js';
import { Follower } from './follower.js';
import { SetFlowLink } from './link.js';
import { Conductor } from './conductor.js';
import { CONTENT_PATH, songPath, readStatus, readSections } from './setflow.js';

/** The Rig topics the follower reads (the manifest's `read`). */
export const TOPICS = Object.freeze(['song', 'snapshot', 'setlist', 'library.index']);
/**
 * The manifest's integration block says Rig stays where it is when SetFlow drops, and the plugin does the same: a drop
 * sends nothing to Rig (no fade, no PANIC), only the status line changes. A test keeps this and the manifest equal.
 */
export const KEEP_PLAYING_ON_DISCONNECT = true;
const CLIENT_ID_KEY = 'clientId';
/** A failed sections fetch is tried again this many times, this far apart. */
const SECTIONS_TRIES = 3;
const SECTIONS_RETRY_MS = 1500;
/** How many sessions' fetches are remembered as done (so a status repeat doesn't fetch again); older ones go. */
const SECTIONS_KEEP = 8;

function randomId() {
  const b = new Uint8Array(9);
  globalThis.crypto.getRandomValues(b);
  return `rig-${[...b].map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Run the SetFlow plugin on an SDK plugin object (not started yet).
 * @param {import('../rig-plugin.js').RigPlugin} rig
 * @param {{backoff?: number[], setTimer?: Function, clearTimer?: Function, now?: Function}} [opts] tests only
 * @returns {Promise<{follower: Follower, link: SetFlowLink, conductor: Conductor}>}
 */
export async function run(rig, opts = {}) {
  let follower = null;
  let link = null;
  let conductor = null;
  let conn = { state: 'connecting', text: 'Starting' };
  let lastStatus = '';
  const early = []; // events that came before the parts existed (between welcome and the end of start-up)

  const log = (level, text) => rig.log(level, text);
  const showStatus = () => {
    if (!follower || !conductor) return;
    let state = conn.state;
    let text = conn.text;
    if (conn.state === 'open') ({ state, text } = follower.summary());
    text = conductor.label() + text;
    const key = `${state}|${text}`;
    if (key === lastStatus) return;
    lastStatus = key;
    rig.status(state, text);
  };

  // the session's sections: fetched once per session (song), so a section change needs no request (the 50 ms gate).
  // One fetch at a time, always for the session SetFlow plays now: when the MD skips songs, the sessions passed over
  // are never fetched, so the current song's sections don't wait behind theirs (review S6)
  const sectionsDone = []; // the last SECTIONS_KEEP sessions fetched (or given up on)
  let sectionsWant = null; // {sessionId, songId, tries}: the session to fetch next
  let fetching = false;
  const isCurrent = (id) => !!follower.sf.session && follower.sf.session.id === id;
  const doneWith = (id) => {
    if (!sectionsDone.includes(id)) sectionsDone.push(id);
    if (sectionsDone.length > SECTIONS_KEEP) sectionsDone.shift();
  };
  function fetchSections(sessionId, songId) {
    if (sectionsDone.includes(sessionId) || (sectionsWant && sectionsWant.sessionId === sessionId)) return;
    sectionsWant = { sessionId, songId, tries: 0 };
    if (!fetching) fetchLoop();
  }
  async function fetchLoop() {
    fetching = true;
    while (sectionsWant) {
      const w = sectionsWant;
      if (sectionsDone.includes(w.sessionId) || !isCurrent(w.sessionId)) {
        if (sectionsWant === w) sectionsWant = null;
        continue;
      }
      const got = await fetchOnce(w);
      if (sectionsWant !== w) continue; // SetFlow moved on meanwhile: fetch the new song's
      if (got || ++w.tries >= SECTIONS_TRIES) {
        if (!got) {
          follower.sectionsFailed = w.sessionId;
          follower.changedNow();
          log('warn', 'could not read the song\'s sections: snapshots won\'t follow this song');
        }
        doneWith(w.sessionId);
        sectionsWant = null;
      } else {
        await new Promise((r) => (opts.setTimer || setTimeout)(r, SECTIONS_RETRY_MS));
      }
    }
    fetching = false;
  }
  /** One try for `w`'s sections: the session's content, then the song's detail. Resolves whether it got them. */
  async function fetchOnce(w) {
    for (const path of [CONTENT_PATH, w.songId ? songPath(w.songId) : null]) {
      // checked before each request (each waits its turn under Rig's 1-a-second limit)
      if (!path || sectionsWant !== w || !isCurrent(w.sessionId)) continue;
      try {
        const r = await link.http(path);
        if (r.status !== 200 || !r.json) continue;
        if (path === CONTENT_PATH) {
          // the content answer names its session: it is used for whichever session SetFlow plays now, never for
          // one that has gone
          const id = r.json.sessionId;
          if (typeof id !== 'string' || !isCurrent(id)) return false;
          const map = readSections(r.json);
          if (!map.size) continue;
          follower.onSections(id, map);
          doneWith(id);
          return id === w.sessionId;
        }
        const map = readSections(r.json);
        if (map.size && isCurrent(w.sessionId)) {
          follower.onSections(w.sessionId, map);
          return true;
        }
      } catch (e) {
        // too-large (a long chart): the song's own detail is smaller, try it next
        log('warn', `sections ${path}: ${e && e.code}`);
      }
    }
    return false;
  }

  const onSetFlow = (m) => {
    switch (m.type) {
      case 'status': {
        const view = readStatus(m.status);
        conductor.onStatus(m.status);
        follower.onStatus(view);
        if (view.session) fetchSections(view.session.id, view.session.songId);
        break;
      }
      case 'inputs': return conductor.onInputs(m.inputs);
      case 'ack': return conductor.onAck(m.ack);
      case 'inputResult': return conductor.onInputResult(m);
      case 'error': return log('warn', `SetFlow: ${String(m.message).slice(0, 300)}`);
      default: // clients, library, midi and anything newer: not needed
    }
    showStatus();
  };

  // ---- events and host calls (registered before start: the host may send as soon as welcome is out)
  const queue = (name) => (data) => (link ? handle(name, data) : early.push([name, data]));
  const handle = (name, data) => {
    if (name === 'net.ws.message') link.onWsMessage(data);
    else if (name === 'net.ws.closed') {
      // sends nothing: Rig keeps playing where it is (KEEP_PLAYING_ON_DISCONNECT)
      if (link.onWsClosed(data)) follower.onDisconnect();
    } else if (name === 'settings.changed') {
      follower.setSettings(rig.settings);
      // a new host connects there; no host closes the old socket and says so (connect does both; review N10)
      const url = link.host ? link.wsUrl : null;
      if (url !== link.lastUrl) {
        link.lastUrl = url;
        link.connect();
      }
      if (conductor.mode === 'clicker') conductor.requestInput();
      showStatus();
    } else if (name === 'system.wake') link.wake();
    else if (name.startsWith('state.')) follower.onRig(name.slice(6), data);
  };
  for (const name of ['net.ws.message', 'net.ws.closed', 'settings.changed', 'system.wake',
    ...TOPICS.map((t) => `state.${t}`)]) rig.on(name, queue(name));
  rig.handle('action.invoke', async (args) => {
    if (!conductor) throw new RigError('busy', 'starting');
    const r = await conductor.invoke(typeof args.name === 'string' ? args.name : '');
    showStatus();
    return r;
  });
  rig.onStop(() => {
    if (link) link.stop();
  });

  await rig.start();

  let clientId = null;
  try {
    clientId = await rig.storage.get(CLIENT_ID_KEY);
  } catch {
    // storage refused: a new id this run (SetFlow then sees a new device)
  }
  if (typeof clientId !== 'string' || !/^rig-[0-9a-f]{8,32}$/.test(clientId)) {
    clientId = randomId();
    rig.storage.set(CLIENT_ID_KEY, clientId).catch(() => {});
  }

  follower = new Follower({
    act: (name, args) => rig.call('rig.act', { name, args }),
    log,
    changed: () => showStatus(),
    now: opts.now,
    setTimer: opts.setTimer,
  }, rig.settings);
  link = new SetFlowLink({
    call: (method, args) => rig.call(method, args),
    settings: () => rig.settings,
    grants: rig.grants,
    clientId,
    onMessage: onSetFlow,
    onState: (state, text) => {
      conn = { state: state === 'open' ? 'open' : state, text };
      if (state === 'open') conductor.onConnected();
      showStatus();
    },
    log,
    backoff: opts.backoff,
    setTimer: opts.setTimer,
    clearTimer: opts.clearTimer,
    now: opts.now,
  });
  // a toast is at most one per 10 s (the SDK refuses more): the status line says it anyway
  const notify = (text) => rig.call('ui.notify', { text }).catch((e) => log('info', `ui.notify: ${e && e.code}`));
  conductor = new Conductor({ link, settings: () => rig.settings, clientId, sections: () => follower.sf.sections,
    log, changed: () => showStatus(), notify, setTimer: opts.setTimer });

  // Rig's state: subscribe gives each topic's current value once as state.<topic> (PL7)
  try {
    await rig.call('rig.subscribe', { topics: TOPICS });
  } catch (e) {
    log('error', `rig.subscribe: ${e && e.code}`);
  }
  for (const [name, data] of early.splice(0)) handle(name, data);
  link.lastUrl = link.host ? link.wsUrl : null;
  link.connect();
  return { follower, link, conductor };
}
