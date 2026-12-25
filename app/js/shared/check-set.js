// CHECK (Rig 2.13, D111): "Ready for Sunday": what isn't right with tonight's set, from what Rig knows anyway. Pure: facts in,
// findings out, worst first, and what each says in words (the phone says them itself, from the Mac's codes).
//   finding = {id, level: 'bad' | 'look', songs?: [song id], names?: [string], n?: number, fix?: a FIXES id}
// A fact that couldn't be read is absent, and then nothing is said about it.

/** What each button does; `phone`: harmless enough for a phone (nothing changes the song that plays, or the Mac's settings). */
export const FIXES = Object.freeze({
  restart: { label: 'Restart sound', phone: true },
  audio: { label: 'Sound settings', section: 'audio' },
  units: { label: 'Audio Units', section: 'audio-units' },
  midi: { label: 'MIDI settings', section: 'midi' },
  sounds: { label: 'Sounds', section: 'samples' },
  pads: { label: 'My Pads', section: 'pads' },
  backups: { label: 'Backups', section: 'backups' },
  song: { label: 'Go to the song', song: true },
  tempo: { label: 'Set a tempo', song: true, module: 'metronome' },
  chart: { label: 'Go to the song', song: true, module: 'chart' },
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const key = (ref) => `${ref.type}:${ref.id}`;
/** Is this place heard: switched on in the song, or in one of its snapshots? */
const heardAt = (song, i) => {
  const on = (x) => isObj(x) && x.muted !== true && !(x.gain === 0);
  return isObj(song.patch.slots[i]) && (on(song.patch.slots[i]) || (song.scenes || []).some((c) => on(c?.slots?.[i])));
};
const places = (song, test) => song.patch.slots.some((sl, i) => heardAt(song, i) && test(sl));
/** Quieter than this and nobody hears it (−40 dB). */
const SILENT = 0.01;
const GB = 1e9;
/** Below this a recording of a whole service may not fit: two hours are 1.4 GB, more with a file per part. */
export const DISK_LOW = 3 * GB;

/** Does something in the song keep time, so that it wants a tempo? */
export function wantsTempo(song) {
  const delay = song.patch.fx?.delay;
  const echo = delay && delay.sync && delay.sync !== 'off' && delay.returnGain !== 0
    && places(song, (s) => s.sends?.delay > 0);
  return !!echo || places(song, (s) => (s.arp && s.arp !== 'off')
    || ([s.fx1, s.fx2].includes('tremolo') && s.fxTremSync && s.fxTremSync !== 'off'));
}

/**
 * @param {object} f  facts:
 *   songs: [the set's songs, each once, as they are there]; library: true when there is no set, only the library
 *   instruments: [refKey] of every sound this Rig has (absent: not known yet); broken: [refKey] whose files can't be read;
 *   unitsOff: Audio Units are switched off; units: [refKey] it has (absent: not looked); web: this engine plays none
 *   lamps: {midi, audio, ready}, each {led, why} (../lamps.js): what isn't green is always said; latency (ms); closed: there is no output at all; outputAway: the chosen one isn't connected; muted
 *   window: this one is the second and muted; unsaved; midi: {inputs:[names]}; ports: [MIDI outputs] (absent: n/a)
 *   pads: {count, has(pc, minor) → bool} | null; loading: [ids of songs not there yet]; battery: {percent}; lowPower; freeBytes; charts
 * @returns {object[]} findings, worst first; none = ready
 */
export function checkSet(f) {
  const out = [];
  const say = (id, level, x = {}) => out.push({ id, level, ...x });
  const list = f.songs || [];
  const where = (test) => list.filter(test).map((s) => s.id);
  const some = (id, level, songs, x = {}) => songs.length && say(id, level, { songs, ...x });

  const { midi, audio, ready } = f.lamps || {};
  const lit = (l) => !!l && l.led !== 'ok'; // a lamp that isn't green
  if (f.window || audio?.why === 'muted') say('window', 'bad');
  else if (f.closed) say('no-output', 'bad', { fix: 'audio' });
  else if (lit(audio) && audio.why !== 'slow') {
    if (audio.why === 'starting' || audio.why === 'restarting') say('sound-starting', 'bad');
    else say(audio.why === 'stalled' ? 'stopped' : 'paused', 'bad', { fix: 'restart' });
  }
  if (f.muted) say('muted', 'bad');
  if (lit(midi)) {
    if (midi.why === 'starting') say('midi-starting', 'bad');
    else say(midi.why === 'none' || midi.why === 'listening' ? 'no-keyboard' : midi.why === 'denied' ? 'midi-blocked' : 'midi-off', 'bad', { fix: 'midi' });
  }
  if (f.unsaved) say('unsaved', 'bad', { fix: 'backups' });

  // sounds that aren't here: a place that is silent, or one where another sound stands in (SHARE, D110)
  const here = f.instruments ? new Set(f.instruments) : null;
  const units = f.units ? new Set(f.units) : null;
  const broken = new Set(f.broken || []);
  const gone = { silent: new Map(), other: new Map(), unread: new Map(), off: new Map() };
  const note = (m, ref, song) => {
    const k = key(ref);
    if (!m.has(k)) m.set(k, { ref, songs: new Set() });
    m.get(k).songs.add(song.id);
  };
  for (const song of list) {
    song.patch.slots.forEach((sl, i) => {
      if (!isObj(sl)) return;
      const ref = sl.instrument;
      if (isObj(sl.wanted?.instrument)) note(gone.other, { ...sl.wanted.instrument, name: sl.wanted.name }, song);
      if (!heardAt(song, i)) return; // switched off: it isn't missed
      if (ref.type === 'au') {
        if (f.web || f.unitsOff) note(gone.off, ref, song);
        else if (units && !units.has(key(ref))) note(gone.silent, ref, song);
      } else if (here && !here.has(key(ref))) note(gone.silent, ref, song);
      else if (broken.has(key(ref))) note(gone.unread, ref, song);
    });
  }
  const lost = (id, level, m, fix) => {
    if (!m.size) return;
    const all = [...m.values()];
    some(id, level, list.filter((s) => all.some((x) => x.songs.has(s.id))).map((s) => s.id), { names: all.map((x) => f.nameOf(x.ref)), fix });
  };
  lost('missing', 'bad', gone.silent, 'sounds');
  lost('units-off', 'bad', gone.off, f.web ? undefined : 'units');
  lost('unread', 'bad', gone.unread, 'sounds');

  const plays = (s) => places(s, () => true) || (s.drone && s.drone.mode !== 'off');
  some('silent', 'bad', where((s) => !plays(s)), { fix: 'song' });
  some('master', 'bad', where((s) => plays(s) && Number(s.patch.fx?.master?.volume) < SILENT), { fix: 'song' });
  if (f.battery && f.battery.percent <= 20) say('battery', 'bad', { n: f.battery.percent });
  if (f.freeBytes < GB) say('disk', 'bad', { n: Math.round(f.freeBytes / 1e8) / 10 });

  if (audio?.why === 'slow') say('delay', 'look', { n: f.latency, fix: 'audio' });
  if (f.outputAway && !f.closed) say('output-away', 'look', { fix: 'audio' });
  lost('stand-in', 'look', gone.other, 'sounds');
  const padded = list.filter((s) => s.drone?.mode === 'files');
  if (f.pads !== undefined) {
    if (!f.pads?.count) some('pads', 'look', padded.map((s) => s.id), { fix: 'pads' });
    else some('pad-keys', 'look', padded.filter((s) => !f.pads.has(s.hearIn, s.minor)).map((s) => s.id), { fix: 'pads' });
  }
  if (f.midi && !lit(midi)) {
    const heard = new Set(f.midi.inputs || []);
    some('other-keyboard', 'look', where((s) => places(s, (sl) => sl.keyboard && !heard.has(sl.keyboard))), { fix: 'midi' });
  }
  if (f.ports) {
    some('midi-out', 'look', where((s) => places(s, (sl) => sl.midiOut && !f.ports.includes(sl.midiOut.port))), { fix: 'midi' });
  }
  some('tempo', 'look', where((s) => !(Number(s.tempo) > 0) && wantsTempo(s)), { fix: 'tempo' });
  // charts: only where the set is played from charts
  const charted = list.filter((s) => s.chart);
  if (f.charts && charted.length * 2 >= list.length && charted.length < list.length) {
    some('chart', 'look', where((s) => !s.chart), { fix: 'chart' });
  }
  if (lit(ready) && ready.why === 'loading') say('loading', 'look', f.loading?.length ? { songs: f.loading } : {});
  if (f.battery && f.battery.percent > 20) say('battery', 'look', { n: f.battery.percent });
  if (f.lowPower) say('low-power', 'look');
  if (f.freeBytes >= GB && f.freeBytes < DISK_LOW) say('disk', 'look', { n: Math.round(f.freeBytes / 1e8) / 10 });
  return out;
}

const NAMED = 3;
/** "A, B and 3 more" */
export function someOf(names) {
  const all = [...new Set(names.filter(Boolean))];
  if (all.length <= NAMED) return all.length > 1 ? `${all.slice(0, -1).join(', ')} and ${all.at(-1)}` : all[0] || '';
  return `${all.slice(0, NAMED - 1).join(', ')} and ${all.length - NAMED + 1} more`;
}

/**
 * A finding in words: what is wrong, and what it means for the music.
 * @param {object} x a finding
 * @param {{song:(id:string) => string, mac?:boolean, device?:string}} o  song: its name; device: 'Mac' | 'iPad' | 'computer'
 * @returns {{title:string, text:string}}
 */
export function wordsOf(x, o) {
  const songs = someOf((x.songs || []).map(o.song));
  const it = x.names?.length ? someOf(x.names) : '';
  const dev = o.device || 'Mac';
  const many = (x.songs || []).length > 1;
  const w = (title, text = '') => ({ title, text });
  switch (x.id) {
    case 'window': return w('This window is muted', 'Worship Rig is open in another one.');
    case 'no-output': return w('No sound output', 'Plug in headphones or an interface.');
    case 'stopped': return w('The sound has stopped');
    case 'muted': return w(`The ${dev}’s sound is turned all the way down`, `Turn it up on the ${dev}.`);
    case 'no-keyboard': return w('No keyboard', 'Plug it in: it connects by itself.');
    case 'sound-starting': return w('The sound is still starting');
    case 'paused': return w('The sound is paused', `Click anywhere in Worship Rig on the ${dev}.`);
    case 'midi-starting': return w('MIDI is still starting');
    case 'midi-blocked': return w('MIDI isn’t allowed here', 'No keyboard can play until it is.');
    case 'midi-off': return w('MIDI doesn’t work here', 'No keyboard can play.');
    case 'delay': return w(`Notes come late: ${x.n} ms`, 'Choose “Lowest” delay or another output.');
    case 'unsaved': return w('Changes aren’t being saved', 'Export your library to be safe.');
    case 'missing': return w(it ? `Not here: ${it}` : 'A sound isn’t here', `Silent in ${songs}.`);
    case 'units-off': return w(it ? `Audio Units are off: ${it}` : 'Audio Units are off', `Silent in ${songs}.`);
    case 'unread': return w(it ? `Can’t be read: ${it}` : 'A sound can’t be read', `Notes are missing in ${songs}.`);
    case 'stand-in': return w(it ? `Not here: ${it}` : 'A sound isn’t here', `Another one plays instead in ${songs}.`);
    case 'silent': return w(many ? 'Songs with every sound off' : 'A song with every sound off', songs);
    case 'master': return w('The volume is all the way down', songs);
    case 'output-away': return w('Your sound output isn’t connected', `The ${dev}’s own plays instead.`);
    case 'pads': return w('My Pads isn’t connected', `Rig’s own drone plays in ${songs}.`);
    case 'pad-keys': return w('No pad in that key', `Rig’s own drone plays in ${songs}.`);
    case 'other-keyboard': return w('A second keyboard isn’t connected', `Every keyboard plays its sounds in ${songs}.`);
    case 'midi-out': return w('A synth isn’t connected', `Its part is silent in ${songs}.`);
    case 'tempo': return w('No tempo', `Echo or rhythm can’t follow in ${songs}.`);
    case 'chart': return w('No chart', songs);
    case 'loading': return w('Still loading', songs);
    case 'battery': return w(`On battery, ${x.n} %`, `Plug the ${dev} in.`);
    case 'low-power': return w('Low Power Mode is on', 'The sound may crackle.');
    case 'disk': return w(`Little space: ${x.n} GB`, 'A recording of the service may not fit.');
    default: return w('Something isn’t right');
  }
}

/** The findings as they go to a phone: codes, songs and a number, no names of files, sounds or devices. */
export const forPhone = (list) => list.map(({ id, level, songs, n, fix }) => ({ id, level, ...(songs ? { songs: songs.slice(0, 60) } : {}),
  ...(Number.isFinite(n) ? { n } : {}), ...(fix ? { fix } : {}) }));
