// Lane PL8: a fake Worship Rig for the SetFlow plugin's tests, behind the SDK's FakeHost: the integration methods the
// plugin uses (rig.subscribe, rig.act, storage) and the state.* events PL7's host sends, modelled on what the app does
// (controller.js: selectSong switches at once and its snapshots start once the song has loaded; scenes.go answers
// false while it loads or for a snapshot the song doesn't have; transposeBy moves the heard key; cueSong of the song
// that plays clears the cue). Every act is recorded with its time.

const NAMES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];

/**
 * @param {object} o
 * @param {Array<{id: string, name: string, pc: number, minor?: boolean, scenes?: number}>} o.songs the library
 *   (scenes = snapshot count)
 * @param {string} o.current the song that plays at the start
 * @param {number} [o.loadMs] how long a song switch takes to load (snapshots refused meanwhile)
 * @param {string[]} [o.granted] the actions this plugin may use (others: no-permission, as the host)
 * @param {number} [o.topicMs] state.* events this late (0: before the act's answer). The app's come later than the
 *   act's answer: remote-host's feed, then Swift's 20-a-second fan-out (found by the plugins-setflow self-test row)
 */
export function fakeRig({ songs, current, loadMs = 15, granted = null, topicMs = 0 }) {
  const lib = new Map(songs.map((s) => [s.id, { ...s, heard: s.pc, scenes: s.scenes ?? 3 }]));
  const st = { current, applied: current, cued: null, scene: null, swell: false, setlist: null };
  const acts = []; // {name, args, at, value}
  let host = null;
  let subscribed = new Set();
  const t0 = Date.now();

  // a minor song's key has an "m", as the app's keyName(pc, minor) writes it
  const name = (s, pc) => NAMES[pc] + (s.minor ? 'm' : '');
  const songValue = () => {
    const s = lib.get(st.current);
    return s ? { id: s.id, name: s.name, key: name(s, s.heard), playKey: name(s, s.pc), tempo: 72, timeSig: '4/4',
      index: null, cued: st.cued } : null;
  };
  const snapValue = () => ({ songId: st.applied, n: st.scene, count: lib.get(st.applied)?.scenes ?? 0 });
  const libValue = () => ({ songs: [...lib.values()].map((s) => ({ id: s.id, name: s.name, key: name(s, s.heard),
    tempo: 72 })), more: false });
  const values = { song: songValue, snapshot: snapValue, 'library.index': libValue, setlist: () => st.setlist };
  const send = (topic, data = values[topic]()) => {
    if (host && subscribed.has(topic)) host.send({ t: 'event', name: `state.${topic}`, data });
  };
  // late: the value as it was at the change, delivered topicMs later (the app's page computes it at once, then it
  // crosses Swift and the plugin's page)
  const emit = (topic) => {
    if (!(topicMs > 0)) return send(topic);
    const data = values[topic]();
    setTimeout(() => send(topic, data), topicMs);
    return undefined;
  };

  const ACTS = {
    selectSong: (id) => {
      if (!lib.has(id)) return false;
      st.current = id;
      st.scene = null;
      emit('song');
      emit('library.index');
      setTimeout(() => {
        if (st.current !== id) return;
        st.applied = id;
        emit('snapshot');
      }, loadMs);
      return true;
    },
    cueSong: (id) => {
      if (!lib.has(id)) return false;
      if (id === st.current) {
        st.cued = null;
        emit('song');
        return false;
      }
      st.cued = id;
      emit('song');
      return true;
    },
    'scenes.go': (n) => {
      if (st.applied !== st.current) return false;
      if (!(Number.isInteger(n) && n >= 0 && n < lib.get(st.applied).scenes)) return false;
      st.scene = n;
      emit('snapshot');
      return true;
    },
    transposeBy: (d) => {
      const s = lib.get(st.current);
      s.heard = (((s.heard + d) % 12) + 12) % 12;
      emit('song');
      emit('library.index');
      return true;
    },
    swell: (on) => {
      st.swell = on === undefined ? !st.swell : !!on;
      return st.swell;
    },
    fadeOutAll: () => null,
    panic: () => null,
  };

  const store = new Map();
  const methods = {
    'storage.get': ({ key }) => (store.has(key) ? store.get(key) : null),
    'storage.set': ({ key, value }) => {
      if (value === null) store.delete(key);
      else store.set(key, value);
      return null;
    },
    'rig.subscribe': ({ topics }) => {
      const fresh = topics.filter((t) => !subscribed.has(t));
      subscribed = new Set([...subscribed, ...topics]);
      setImmediate(() => fresh.forEach((t) => send(t))); // the first value of each new topic, once (PL7)
      return null;
    },
    'rig.get': ({ what }) => values[what](),
    'rig.act': ({ name, args = [] }) => {
      const e = new Error(`${name} not granted`);
      if (granted && !granted.includes(name)) {
        e.code = 'no-permission';
        throw e;
      }
      const value = ACTS[name](...args);
      acts.push({ name, args, at: Date.now() - t0, wall: Date.now(), value });
      return value === undefined ? null : value;
    },
  };

  return {
    methods,
    acts,
    st,
    lib,
    attach(h) {
      host = h;
    },
    /** The keys player does something by hand (not through the plugin). */
    byHand: { ...ACTS, emit },
    heardKey: (id) => name(lib.get(id), lib.get(id).heard),
    names: (filter) => acts.filter((a) => !filter || a.name === filter),
  };
}
