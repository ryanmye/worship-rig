// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0
// Copyright (c) 2026 Ryan Ye
//
// The plugin put together on the SDK: handlers first (so nothing Rig sends after welcome is missed), then start(),
// Rig's topics, the SetFlow link, the status line and the SetFlow tab in Perform's sidebar (1.1, panel.js). main.js
// runs it in Rig's page; the tests run it against the SDK's fake host.
//
// Settings: the panel's Follow switches are the same `followSong` / `followKey` settings as the form. A switch asks
// Rig to store the new value (settings.set, through the SDK's rig.setSettings; API 1.1, the panel permission); Rig
// then sends settings.changed and both places show it. The host setting is never written (Rig refuses a lan-host
// field, one a net entry names, and secrets): the panel only shows it. A Rig that refuses settings.set
// (unknown-method, no-permission) gets a run-only override instead: the panel and the follower use it until the form
// changes that setting, or the plugin restarts.

import { RigError, TokenBucket } from '../rig-plugin.js';
import { Follower } from './follower.js';
import { SetFlowLink } from './link.js';
import { Conductor } from './conductor.js';
import { CONTENT_PATH, songPath, readStatus, readSections } from './setflow.js';
import { Panel, panelItems, BUTTONS, TOGGLES, PRESS_SHOWN_MS, SETTINGS_SET_RATE } from './panel.js';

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

/** Section line words for the panel: the follower's own (as on the status line), capitalised. */
const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);
const nextOf = (svc) => {
  if (!svc) return undefined;
  const n = svc.items[svc.index + 1];
  return n ? { title: n.title, key: n.key } : null;
};

/**
 * Run the SetFlow plugin on an SDK plugin object (not started yet).
 * @param {import('../rig-plugin.js').RigPlugin} rig
 * @param {{backoff?: number[], setTimer?: Function, clearTimer?: Function, now?: Function}} [opts] tests only
 * @returns {Promise<{follower: Follower, link: SetFlowLink, conductor: Conductor, panel: Panel,
 *   settings: () => object}>}
 */
export async function run(rig, opts = {}) {
  let follower = null;
  let link = null;
  let conductor = null;
  let panel = null;
  let conn = { state: 'connecting', text: 'Starting', why: '' };
  let lastStatus = '';
  let press = null; // {label, ok, text, at}: the last panel press's answer
  // the settings as the plugin uses them: Rig's, with the panel's run-only overrides (only where settings.set is
  // refused) on top. `raw` is the last object Rig sent, to see which settings the form changed
  const overrides = {};
  let raw = { ...rig.settings };
  const settingsNow = () => ({ ...rig.settings, ...overrides });
  const early = []; // events that came before the parts existed (between welcome and the end of start-up)

  const log = (level, text) => rig.log(level, text);
  const showStatus = () => {
    if (!follower || !conductor) return;
    let state = conn.state;
    let text = conn.text;
    if (conn.state === 'open') ({ state, text } = follower.summary());
    text = conductor.label() + text;
    const key = `${state}|${text}`;
    if (panel) panel.changed();
    if (key === lastStatus) return;
    lastStatus = key;
    rig.status(state, text);
  };

  /** What the panel shows (panel.js PanelView). */
  const panelView = () => {
    const s = settingsNow();
    const sf = follower.sf;
    const ses = sf.session;
    const control = conductor.mode;
    const view = conductor.view;
    let section = null;
    if (ses) {
      section = ses.status === 'ended' ? 'Ended' : ses.vamping ? 'Vamp' : cap(follower.sectionLabel)
        || cap(ses.status === 'unknown' ? null : ses.status);
    }
    const shownPress = press && (opts.now || Date.now)() - press.at < PRESS_SHOWN_MS ? press : null;
    return {
      configured: !!link.host,
      host: link.host,
      conn: conn.state,
      why: conn.why,
      summary: conn.state === 'open' ? follower.summary() : null,
      playing: !!ses,
      title: sf.title,
      section,
      sfKey: ses ? ses.key : null,
      rigKey: follower.rig.song && typeof follower.rig.song.key === 'string' ? follower.rig.song.key : null,
      keyWarn: !!(follower.keyNote || follower.keyLost),
      next: nextOf(follower.lastStatus ? follower.lastStatus.service : null),
      followSong: s.followSong !== false,
      followKey: s.followKey !== false,
      control,
      approved: conductor.inputs.approved.has(clientId),
      otherConducts: !!(view && view.controllerId && view.controllerId !== clientId),
      press: shownPress,
    };
  };

  /** The follower and the link read the settings again (after Rig's settings.changed, or a panel override). */
  const applySettings = () => {
    follower.setSettings(settingsNow());
    // a new host connects there; no host closes the old socket and says so (connect does both; review N10)
    const url = link.host ? link.wsUrl : null;
    if (url !== link.lastUrl) {
      link.lastUrl = url;
      link.connect();
    }
    if (conductor.mode === 'clicker') conductor.requestInput();
    showStatus();
  };

  /**
   * A Follow switch in the panel: store it as the setting (Rig's form shows it too), else a run-only override.
   * settings.set is kept under Rig's bucket (4 a second, burst 8; a refusal counts toward suspension): switches
   * flicked faster wait and go together, the newest value of each setting winning.
   */
  const settingsBucket = new TokenBucket(SETTINGS_SET_RATE.burst, SETTINGS_SET_RATE.perSecond, opts.now);
  let settingsWaiting = {}; // key → the newest value not sent yet
  let settingsTimer = null;
  let settingsSetRefused = null; // the code, once Rig refused settings.set for good (an override from then on)
  const useOverride = (values) => {
    Object.assign(overrides, values);
    applySettings();
  };
  function setSetting(key, value) {
    if (settingsSetRefused) return useOverride({ [key]: value });
    settingsWaiting[key] = value;
    sendSettings();
  }
  async function sendSettings() {
    if (settingsTimer || !Object.keys(settingsWaiting).length) return;
    if (!settingsBucket.take()) {
      settingsTimer = (opts.setTimer || setTimeout)(() => {
        settingsTimer = null;
        sendSettings();
      }, settingsBucket.waitMs());
      return;
    }
    const values = settingsWaiting;
    settingsWaiting = {};
    try {
      await rig.setSettings(values);
      // Rig sends settings.changed with the new object: applied there, like a change in the form
    } catch (e) {
      const code = e && e.code;
      if (code === 'unknown-method' || code === 'no-permission') {
        settingsSetRefused = code;
        log('info', `settings.set: ${code}; the panel's switches hold until the plugin restarts or the form changes`);
        useOverride(values);
      } else {
        log('warn', `settings.set: ${code}`);
        panel.changed(); // draws the switch back where the setting is
      }
    }
  }

  /** A press in the panel: the same path as a pedal (the conductor), its answer on the control line for a moment. */
  async function panelPress(id) {
    const name = BUTTONS[id];
    const label = id.startsWith('jump-') ? `Jump to ${cap(id.slice(5))}` : cap(id);
    try {
      await conductor.invoke(name);
      press = { label, ok: true, text: 'sent', at: (opts.now || Date.now)() };
    } catch (e) {
      press = { label, ok: false, text: String((e && e.message) || 'refused').slice(0, 120),
        at: (opts.now || Date.now)() };
    }
    showStatus();
    panel.changed();
    (opts.setTimer || setTimeout)(() => panel.changed(), PRESS_SHOWN_MS + 50);
  }

  function onPanelInput(data) {
    const id = data && typeof data.id === 'string' ? data.id : '';
    if (Object.hasOwn(TOGGLES, id)) {
      if (typeof data.value !== 'boolean') return;
      panel.userSet(id, data.value);
      setSetting(TOGGLES[id], data.value); // always: a quick off-on must end on, whatever is still on its way
    } else if (Object.hasOwn(BUTTONS, id)) {
      panelPress(id);
    }
  }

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
  // (until the panel exists, the last part made: events that come while rig.subscribe is out wait here, in order)
  const queue = (name) => (data) => (panel ? handle(name, data) : early.push([name, data]));
  const handle = (name, data) => {
    if (name === 'net.ws.message') link.onWsMessage(data);
    else if (name === 'net.ws.closed') {
      // sends nothing: Rig keeps playing where it is (KEEP_PLAYING_ON_DISCONNECT)
      if (link.onWsClosed(data)) follower.onDisconnect();
    } else if (name === 'settings.changed') {
      // a setting the form changed drops the panel's override of it: the form wins
      const now = rig.settings;
      for (const k of Object.keys(overrides)) {
        if (JSON.stringify(now[k]) !== JSON.stringify(raw[k])) delete overrides[k];
      }
      raw = { ...now };
      applySettings();
    } else if (name === 'system.wake') link.wake();
    else if (name === 'panel.input') onPanelInput(data);
    else if (name === 'panel.shown') panel.onShown(data);
    else if (name.startsWith('state.')) follower.onRig(name.slice(6), data);
    if (name.startsWith('state.') || name === 'net.ws.message') panel.changed(); // Rig's key, SetFlow's next song
  };
  for (const name of ['net.ws.message', 'net.ws.closed', 'settings.changed', 'system.wake', 'panel.input',
    'panel.shown', ...TOPICS.map((t) => `state.${t}`)]) rig.on(name, queue(name));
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
  raw = { ...rig.settings };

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
  }, settingsNow());
  link = new SetFlowLink({
    call: (method, args) => rig.call(method, args),
    settings: settingsNow,
    grants: rig.grants,
    clientId,
    onMessage: onSetFlow,
    onState: (state, text, why) => {
      conn = { state: state === 'open' ? 'open' : state, text, why: why || '' };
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
  conductor = new Conductor({ link, settings: settingsNow, clientId, sections: () => follower.sf.sections,
    log, changed: () => showStatus(), notify, setTimer: opts.setTimer });

  // Rig's state: subscribe gives each topic's current value once as state.<topic> (PL7)
  try {
    await rig.call('rig.subscribe', { topics: TOPICS });
  } catch (e) {
    log('error', `rig.subscribe: ${e && e.code}`);
  }
  // the SetFlow tab: each run starts with no panel, so the first panel.set goes now (PANEL.md)
  panel = new Panel({
    call: (method, args) => (method === 'panel.set' ? rig.panel.set(args.items)
      : rig.panel.update(args.id, args.props)),
    build: () => panelItems(panelView()), log, setTimer: opts.setTimer, now: opts.now });
  panel.changed();
  for (const [name, data] of early.splice(0)) handle(name, data);
  link.lastUrl = link.host ? link.wsUrl : null;
  link.connect();
  return { follower, link, conductor, panel, settings: settingsNow };
}
