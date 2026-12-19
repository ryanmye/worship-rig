// Lane PL8: a fake SetFlow host, written from its protocol as native/docs/lanes/PL8-LANE.md describes it (no SetFlow
// code: the project has no licence, DECISIONS D39). It sits where Rig's net broker would, as FakeHost methods
// (net.ws.open / .send / .close, net.http) and net.ws.* events, so the plugin runs exactly as it does in Rig.
//
// The model is a small live session: a setlist of songs, each with sections and a planned order; NEXT / PREVIOUS /
// REPEAT / VAMP / END / JUMP as SetFlow's commands behave (an approved clicker's NEXT / PREVIOUS too); a status
// broadcast after each change; one conductor id. `extra: true` adds unknown fields everywhere (tolerant reader).

/**
 * @param {object} o
 * @param {Array<{id: string, title: string, key: string, sections: Array<{id: string, type: string, label: string}>,
 *   plan: string[]}>} o.songs the setlist, in order
 * @param {string} [o.controllerId] who conducts (SetFlow's Control View)
 * @param {boolean} [o.extra] add unknown fields to every message
 */
export function fakeSetFlow({ songs, controllerId = 'md-control-view', extra = false }) {
  let host = null;
  let sock = null;
  let n = 0;
  let sessionSeq = 0;
  let down = false;
  const received = []; // every client message, parsed
  const urls = []; // every URL the plugin asked for (ws and http)
  const inputs = { approved: [], pending: [] };
  const sf = { index: 0, session: null, controllerId, service: true };
  const X = (o) => (extra ? { ...o, futureField: { nested: [1, 2] }, schemaVersion: 99 } : o);

  function load(index) {
    const song = songs[index];
    sf.index = index;
    const sequence = song.plan.map((sectionId, i) => ({ id: `occ-${i + 1}`, origin: 'planned', sectionId,
      occurrenceIndex: i, repetitionIndex: 0, repetitionCount: 1 }));
    sf.session = { sessionId: `sess-${++sessionSeq}`, revision: 0, songId: song.id, arrangementId: `arr-${song.id}`,
      arrangementRevision: 1, status: 'ready', performanceKey: song.key, plannedSequence: sequence,
      sequence: [...sequence], currentOccurrenceId: null, endedFromOccurrenceId: null, vamping: false, cues: [],
      liveDeviations: [] };
  }

  function derived(s) {
    const pos = s.sequence.findIndex((o) => o.id === s.currentOccurrenceId);
    const next = s.status === 'ready' ? s.sequence[0] : s.status === 'active' ? s.sequence[pos + 1] : null;
    return X({ ...s, sequence: s.sequence.map(X), nextOccurrenceId: next ? next.id : null,
      repetition: pos >= 0 ? { index: 1, total: s.vamping ? null : 1 } : { index: 0, total: 0 } });
  }

  function status() {
    const song = songs[sf.index];
    return X({ state: sf.session ? derived(sf.session) : null, controllerId: sf.session ? sf.controllerId : null,
      title: sf.session ? song.title : null, recovery: null,
      service: sf.service ? X({ setlistId: 'set-1', name: 'Sunday', index: sf.index,
        items: songs.map((x, i) => X({ itemId: `item-${i}`, title: x.title, arrangementName: 'Default',
          performanceKey: x.key })) }) : null });
  }

  /** Apply a command (as the conductor). Returns null or why it was refused. */
  function apply(cmd) {
    const s = sf.session;
    if (!s) return 'fake: nothing is loaded';
    const pos = s.sequence.findIndex((o) => o.id === s.currentOccurrenceId);
    if (s.status === 'ended' && cmd.type === 'NEXT' && sf.index + 1 < songs.length) {
      load(sf.index + 1);
      return null;
    }
    if (s.status === 'ready' && cmd.type === 'PREVIOUS' && sf.index > 0) {
      load(sf.index - 1);
      return null;
    }
    if (s.status === 'ended' && cmd.type !== 'PREVIOUS') return 'fake: that song already ended';
    s.revision++;
    switch (cmd.type) {
      case 'NEXT':
        if (s.status === 'ready') Object.assign(s, { status: 'active', currentOccurrenceId: s.sequence[0].id });
        else if (pos + 1 < s.sequence.length) s.currentOccurrenceId = s.sequence[pos + 1].id;
        else Object.assign(s, { status: 'ended', endedFromOccurrenceId: s.currentOccurrenceId,
          currentOccurrenceId: null });
        s.vamping = false;
        break;
      case 'PREVIOUS':
        if (s.status === 'ended') Object.assign(s, { status: 'active', currentOccurrenceId: s.endedFromOccurrenceId });
        else if (pos > 0) s.currentOccurrenceId = s.sequence[pos - 1].id;
        s.vamping = false;
        break;
      case 'REPEAT': {
        const id = `live-${s.revision}`;
        s.sequence.splice(pos + 1, 0, { ...s.sequence[pos], id, origin: 'live' });
        s.currentOccurrenceId = id;
        break;
      }
      case 'VAMP':
        s.vamping = true;
        break;
      case 'END':
        Object.assign(s, { status: 'ended', endedFromOccurrenceId: s.currentOccurrenceId, currentOccurrenceId: null,
          vamping: false });
        break;
      case 'JUMP': {
        const t = cmd.targetOccurrenceId ? s.sequence.find((o) => o.id === cmd.targetOccurrenceId)
          : s.sequence.find((o, i) => i > pos && o.sectionId === cmd.sectionId);
        if (t) s.currentOccurrenceId = t.id;
        else {
          const id = `live-${s.revision}`;
          s.sequence.splice(pos + 1, 0, { id, origin: 'live', sectionId: cmd.sectionId, occurrenceIndex: 0,
            repetitionIndex: 0, repetitionCount: 1 });
          s.currentOccurrenceId = id;
        }
        Object.assign(s, { status: 'active', vamping: false });
        break;
      }
      default:
        s.revision--;
        return 'fake: unknown command';
    }
    return null;
  }

  const wsSend = (msg) => {
    if (host && sock) host.send({ t: 'event', name: 'net.ws.message', data: { sock, text: JSON.stringify(msg) } });
  };
  const broadcast = () => wsSend(X({ type: 'status', status: status() }));

  function content() {
    const s = sf.session;
    if (!s) return { status: 409, body: { error: 'fake: nothing is loaded' } };
    const song = songs[sf.index];
    return { status: 200, body: X({ sessionId: s.sessionId, songId: song.id, title: song.title,
      sections: song.sections.map((x) => X({ id: x.id, token: x.label.slice(0, 2).toUpperCase(),
        sourceLabel: x.label, displayLabel: x.label, type: x.type, lineCount: 4,
        lines: [{ kind: 'music', lyrics: 'la la', chords: [] }] })), metadata: { title: song.title, extra: {} },
      notes: {} }) };
  }

  const methods = {
    'net.ws.open': ({ url }) => {
      urls.push(url);
      if (down) {
        const e = new Error('connection refused');
        e.code = 'failed';
        throw e;
      }
      sock = `s${++n}`;
      // SetFlow sends its status (and the inputs list) as soon as a client joins
      setImmediate(() => {
        broadcast();
        wsSend({ type: 'inputs', inputs: inputs });
      });
      return { sock };
    },
    'net.ws.send': ({ sock: s, text }) => {
      if (s !== sock) {
        const e = new Error('not open');
        e.code = 'scope';
        throw e;
      }
      const m = JSON.parse(text);
      received.push(m);
      if (m.type === 'command') {
        const e = m.envelope;
        let why = null;
        if (!sf.session || e.sessionId !== sf.session.sessionId) why = 'fake-other-session';
        else if (e.controllerId !== sf.controllerId) why = 'fake-not-conductor';
        else if (e.expectedRevision !== sf.session.revision) why = 'fake-old-revision';
        const before = sf.session && sf.session.sessionId;
        const refused = why || apply(e.command);
        const ack = { commandId: e.commandId, accepted: !refused, duplicate: false,
          revision: sf.session.revision, state: derived(sf.session) };
        if (refused) Object.assign(ack, { reason: why || 'fake-refused', message: refused });
        setImmediate(() => {
          wsSend({ type: 'ack', ack });
          if (!refused || before !== sf.session.sessionId) broadcast();
        });
      } else if (m.type === 'input') {
        const ok = inputs.approved.some((d) => d.clientId === lastHello());
        const clicker = ['NEXT', 'PREVIOUS'].includes(m.command && m.command.type);
        const why = !ok ? 'fake: this client is not on the approved list'
          : !clicker ? 'fake: approved clients send next and previous only' : apply(m.command);
        setImmediate(() => {
          wsSend({ type: 'inputResult', accepted: !why, message: why });
          if (!why) broadcast();
        });
      }
      return null;
    },
    'net.ws.close': ({ sock: s }) => {
      if (s === sock) sock = null;
      return null;
    },
    'net.http': ({ url, method = 'GET', body }) => {
      urls.push(`${method} ${url}`);
      const path = new URL(url).pathname;
      const b = body ? JSON.parse(body) : null;
      let r;
      if (method === 'GET' && path === '/api/session/content') r = content();
      else if (method === 'GET' && path.startsWith('/api/songs/')) {
        const song = songs.find((x) => x.id === decodeURIComponent(path.slice(11)));
        r = song ? { status: 200, body: { song: { id: song.id, title: song.title }, sections: song.sections.map((x) =>
          ({ id: x.id, type: x.type, sourceLabel: x.label })), arrangements: [] } } : { status: 404, body: {} };
      } else if (method === 'POST' && path === '/api/session/control') {
        sf.controllerId = b.controllerId;
        setImmediate(broadcast);
        r = { status: 200, body: status() };
      } else if (method === 'POST' && path === '/api/inputs/request') {
        if (!inputs.pending.some((d) => d.clientId === b.clientId)) {
          inputs.pending.push({ clientId: b.clientId, label: b.label, requestedAt: 'now' });
        }
        setImmediate(() => wsSend({ type: 'inputs', inputs }));
        r = { status: 200, body: inputs };
      } else r = { status: 404, body: { error: `fake: nothing at ${method} ${path}` } };
      if (methods.httpHook) r = methods.httpHook(path, r) || r;
      return { status: r.status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(r.body) };
    },
  };
  const lastHello = () => [...received].reverse().find((m) => m.type === 'hello')?.clientId;

  load(0);
  return {
    methods,
    received,
    urls,
    sf,
    inputs,
    attach(h) {
      host = h;
    },
    get sock() {
      return sock;
    },
    /** The MD's Control View sends a command (as the conductor). */
    md(type, more = {}) {
      const why = apply({ type, ...more });
      if (why) throw new Error(why);
      broadcast();
    },
    setKey(k) {
      sf.session.performanceKey = k;
      sf.session.revision++;
      broadcast();
    },
    approve(clientId) {
      inputs.pending = inputs.pending.filter((d) => d.clientId !== clientId);
      inputs.approved.push({ clientId, label: 'x', approvedAt: 'now' });
      wsSend({ type: 'inputs', inputs });
    },
    raw: (text) => host.send({ t: 'event', name: 'net.ws.message', data: { sock, text } }),
    broadcast,
    status,
    /** SetFlow goes away (the socket closes); `stay` keeps it down so reconnects fail. */
    drop(stay = false) {
      const s = sock;
      sock = null;
      down = stay;
      host.send({ t: 'event', name: 'net.ws.closed', data: { sock: s, code: 1006, reason: '' } });
    },
    up() {
      down = false;
    },
    hello: lastHello,
  };
}

/** A song for the fake: verse / chorus / bridge, played V C V C B C. */
export function song(id, title, key, extraSections = []) {
  const sections = [{ id: `${id}-v`, type: 'verse', label: 'Verse 1' }, { id: `${id}-c`, type: 'chorus',
    label: 'Chorus' }, { id: `${id}-b`, type: 'bridge', label: 'Bridge' }, ...extraSections];
  return { id, title, key, sections,
    plan: [`${id}-v`, `${id}-c`, `${id}-v`, `${id}-c`, `${id}-b`, `${id}-c`, ...extraSections.map((s) => s.id)] };
}
