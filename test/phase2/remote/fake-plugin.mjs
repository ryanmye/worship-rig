// PHONECARD (D92): the Mac app's side of a plugin's card for the two remote suites, over rig-remote-dev's `plugins <json>`
// and `plugin <json>` lines: what RigPhoneCards / RigPluginPanels do (tests/plugins/panel.swift tests those), small.
// The plugin is Ambient's shape: a status, Start / Stop, a mood, a level.

export const ID = 'org.example.ambient';
const opt = (v) => ({ value: v.toLowerCase().replace(' ', '-'), label: v });
const MOODS = ['Rain', 'Morning', 'Night', 'Quiet room', 'Royal court'];

/**
 * @param {(line:string) => void} send a line to rig-remote-dev
 * @returns {object} `got`: the phones' messages; `set(change)`: the plugin's state; `take(line)`: a `plugin …` line
 */
export function fakePlugin(send) {
  const st = { able: true, state: 'running', play: 'stopped', why: '', canStart: false, mood: 'rain', pad: 1, status: '',
    asleep: false, refuse: false, extra: null, list: null,
    moods: MOODS };
  let open = [];
  let ack = 0;
  const got = [];
  const words = () => st.status || { playing: `Playing · ${st.moods.find((m) => opt(m).value === st.mood)} in Bm`,
    paused: 'Paused while you play. Back when you stop.', stopped: 'Stopped' }[st.play];
  const items = () => [
    { type: 'status', id: 'status', text: words() },
    { type: 'button', id: 'toggle', label: st.play === 'stopped' ? 'Start' : 'Stop', style: 'primary',
      pressed: st.play !== 'stopped' },
    { type: 'choice', id: 'mood', label: 'Mood', value: st.mood, options: st.moods.map(opt) },
    { type: 'slider', id: 'pad', label: 'Pads', min: 0, max: 1.5, step: 0.05, value: st.pad,
      valueText: `${Math.round(st.pad * 100)} %` },
  ];
  const head = () => ({ id: ID, title: 'Ambient', name: 'Ambient', state: st.state, canStart: st.canStart, why: st.why });
  function publish() {
    const isOpen = open.includes(ID);
    const mine = st.able && (st.play !== 'stopped' || isOpen)
      ? [{ ...head(), play: st.play, ...(isOpen ? { items: st.state === 'running' ? st.list || items() : [] } : {}) }]
      : [];
    const gone = open.filter((x) => !st.able || x !== ID).map((id) => ({ id, state: 'gone' }));
    const list = [...mine, ...(st.extra || []), ...gone];
    const can = st.able ? [{ id: ID, title: 'Ambient', name: 'Ambient' }] : [];
    send(`plugins ${JSON.stringify({ ack, list, can, ...(st.asleep ? { asleep: true } : {}) })}`);
  }
  return {
    got, st,
    get open() {
      return open;
    },
    set(change = {}) {
      Object.assign(st, change);
      publish();
    },
    take(json) {
      const m = JSON.parse(json);
      got.push(m);
      if (m.do === 'open') open = m.ids;
      else {
        ack = m.n;
        const same = m.seen === undefined || m.seen === (st.play !== 'stopped');
        if (!st.refuse) {
          if (m.do === 'input' && m.item === 'mood') st.mood = m.value;
          if (m.do === 'input' && m.item === 'pad') st.pad = m.value;
          if (m.do === 'input' && m.item === 'toggle' && same) st.play = st.play === 'stopped' ? 'playing' : 'stopped';
          if (m.do === 'start') Object.assign(st, { state: 'running', canStart: false });
          if (m.do === 'stop') Object.assign(st, { state: 'stopped', play: 'stopped', canStart: true });
        }
      }
      publish();
    },
  };
}
