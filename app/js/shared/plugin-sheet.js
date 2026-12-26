// Settings › Plugins (lane PL4; PLUGINS-PROPOSAL §5, PL1 spec/permissions.md "The permission sheet", api.md §5):
// the words and rules the view draws with. Pure: no DOM, no store, no window.rig, so
// test/unit/plugins/plugin-sheet.test.mjs runs every rule here on its own.
//
//   permissionLines(perms, kind)    every requested permission as a plain-words line (the sheet; the Permissions list)
//   addedPermissions(approved, req) what `req` asks for beyond `approved` (an upgrade's sheet: only the new ones). The
//                                   same rule as Swift's RigPluginGrants.added, which is the authority: the page can't
//                                   enable what the host doesn't find approved
//   stateOf(plugin)                 the state a row shows: running / starting / stopping / restarting / stopped /
//                                   suspended / crashed-stopped / failed / disabled, with its words
//   fieldInput / parseField         the settings form's text for a value, and the value for a typed text
//
// Plugin text (labels, hosts, types, names) is cleaned with plugin-text.js (plainText rules) before it is worded.
// The fixed words follow permissions.md where it gives them ("Add instruments to My Samples (up to 40 GB)", "Not
// signed: nobody has reviewed this plugin."); the rest are this lane's (LANE.md "spec questions for PL1").
import { os } from './platform.js';
import { cleanPluginText } from './plugin-text.js';

const LABEL_MAX = 200;
const clean = (s, max = LABEL_MAX) => cleanPluginText(s, max);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** permissions.md: the line an unsigned plugin's sheet adds (verbatim). */
export const UNSIGNED_LINE = 'Not signed: nobody has reviewed this plugin.';
/** PLUGINS21 (2.1): the badge's tooltip and the sheet's line for a plugin a pinned key signed. */
export const SIGNED_LINE = 'Signed: from Worship Rig’s plugin catalogue, unchanged since it was signed.';
/**
 * PLUGFOLDER (2.1.x, D66): the sheet's and the row's line for an unsigned plugin added from a folder (for everyone
 * since D66, no developer switch). It says what UNSIGNED_LINE says, in words for anyone, and what to do about it.
 */
export const FOLDER_LINE = 'Added from a folder: not checked by Worship Rig. Only add plugins you trust.';
/** PLUGFOLDER: a plugin added from a folder that Worship Rig's key signed (not from the catalogue). */
export const FOLDER_SIGNED_LINE = 'Added from a folder, signed by Worship Rig: unchanged since it was signed.';
/**
 * LOOPBACK (2.1): the ports Worship Rig's own servers use (the browser remote 8450..8459, the Chrome and 1.x page
 * servers 8437 and up), never reachable by a plugin on this Mac. Mirrors RigNetGuard.rigPorts, which is the authority.
 */
export const RIG_OWN_PORTS = Object.freeze({ from: 8437, to: 8459 });

/** PANELS (API 1.1, PANEL.md "Manifest"): the sheet's line for `panel`. */
export const PANEL_LINE = 'Add a tab to Perform’s sidebar';
/** WINDOW (API 1.2, Rig 2.3): the sheet's line for `window` (spec/permissions.md). */
export const WINDOW_LINE = 'Open its own window';
/** SOUNDS (API 1.2, Rig 2.3): the sheet's line for `sounds` (spec/permissions.md). */
export const SOUNDS_LINE = 'Play its own sounds, and sounds you add to it';

/** permissions.md `quotaGB`: the default for an importer that writes. */
export const DEFAULT_QUOTA_GB = 2;

/** `write` kinds → what the plugin adds (permissions.md: "Add instruments to My Samples (up to 40 GB)"). */
export const WRITE_WORDS = Object.freeze({
  samples: 'Add instruments to My Samples',
  pads: 'Add pads to My Pads',
  patches: 'Add song packs to My Samples (patch packs)',
});

/** Integration `read` topics → what the plugin can see. */
export const TOPIC_WORDS = Object.freeze({
  song: 'See the current song',
  setlist: 'See the set list',
  snapshot: 'See which snapshot is playing',
  transport: 'See the click and the tempo',
  lock: 'See whether Perform Lock is on',
  'library.index': 'See your library’s song names, keys and tempos',
  'library.charts': 'See your songs’ charts',
});

/** The 24 grantable actions (shared/plugin-ops.js PLUGIN_GRANTABLE) → what the plugin can do. */
export const ACTION_WORDS = Object.freeze({
  selectSong: 'Pick a song', nextSong: 'Go to the next song', prevSong: 'Go to the previous song',
  cueSong: 'Cue a song', clearCue: 'Clear the cued song', go: 'Play the cued song (Go)',
  cueNext: 'Cue the next song', cuePrev: 'Cue the previous song',
  prevSnapshot: 'Go to the previous snapshot', nextSnapshot: 'Go to the next snapshot',
  'scenes.go': 'Go to a snapshot', 'scenes.next': 'Go to the next scene', 'scenes.prev': 'Go to the previous scene',
  panic: 'Panic: stop every note', droneOn: 'Turn the drone on', droneOff: 'Turn the drone off',
  fadeOutAll: 'Fade everything out', swell: 'Swell',
  transposeUp: 'Raise the key a semitone', transposeDown: 'Lower the key a semitone', transposeBy: 'Change the key',
  toggleClick: 'Turn the click on or off', startClick: 'Start the click', stopClick: 'Stop the click',
});

/** PLAYNOTES: the `play` permission's sheet line (spec/permissions.md). */
export const PLAY_WORDS = 'Play notes on your instruments (stops when you play or press Panic)';
/** AFTERGLOW (API 1.7, Rig 2.9): the `keys` permission's sheet line, and what a row says while the plugin hears them. */
export const KEYS_WORDS = 'Hear the notes you play, while it listens (not the sound; it can’t go online)';
export const HEARING_WORDS = 'Hears your notes';
/** SETLIST (API 1.1, Rig 2.2): the `setlist` permission's sheet line (spec/permissions.md, SETLIST.md). */
export const SETLIST_WORDS = 'Build setlists from your library and set those songs\' keys (never deletes songs or '
  + 'changes their sounds)';

/** SONGMAKE (API 1.4, Rig 2.5): the `songs` permission's two sheet lines (spec/permissions.md). */
export const SONGS_WORDS = 'Add its own songs to your library (never changes yours)';
export const INSTRUMENTS_WORDS = 'See which instruments you have';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const list = (v) => (Array.isArray(v) ? v : []);
const quoted = (s) => `“${s}”`;

/** The bytes a run may write, as `p` asks (0 when it writes nothing). Mirrors RigPluginGrants.quota. */
export function quotaOf(p) {
  if (!isObj(p) || !list(p.write).length) return 0;
  return Number.isFinite(p.quotaGB) ? p.quotaGB : DEFAULT_QUOTA_GB;
}

/**
 * Every permission in `perms` as plain words, in the manifest's order of kinds. Each line is {key, text}; `key` is
 * the permission it words (read, write, …), for tests and styling.
 * @param {object} perms a manifest's `permissions` (or the part an upgrade adds)
 * @param {string} kind 'importer' | 'integration' | 'content'
 * @param {object} [full] the whole `permissions` when `perms` is only the added part (the quota is the whole one's)
 * @param {object[]} [fields] the manifest's `settings`: a `$setting:` host is worded with its field's default
 * @returns {{key:string, text:string}[]}
 */
export function permissionLines(perms, kind, full, fields) {
  const p = isObj(perms) ? perms : {};
  const out = [];
  const add = (key, text) => out.push({ key, text });
  for (const r of list(p.read)) {
    if (typeof r === 'string') {
      add('read', TOPIC_WORDS[r] || `See ${clean(r, 64)}`);
    } else if (isObj(r)) {
      const types = list(r.types).map((t) => clean(t, 16)).filter(Boolean);
      const what = r.pick === 'folder' ? 'a folder you pick' : 'a file you pick';
      const inside = r.pick === 'folder' ? ' files inside' : '';
      add('read', `Read ${what}: ${quoted(clean(r.label))}${types.length ? ` (${types.join(', ')}${inside})` : ''}`);
    }
  }
  const writes = list(p.write).filter((w) => has(WRITE_WORDS, w));
  const q = quotaOf(isObj(full) ? full : p);
  // one quota for every kind the plugin writes (the whole request's, when this is an upgrade's added part)
  const shared = list((isObj(full) ? full : p).write).length > 1;
  for (const w of writes) add('write', `${WRITE_WORDS[w]} (up to ${q} GB${shared ? ' a run, in all' : ''})`);
  // an upgrade that raises the quota (addedPermissions gives quotaGB): its own line, as the kinds it already had now
  // write more too
  const upgrade = isObj(full) && full !== p;
  if (Number.isFinite(p.quotaGB) && (!writes.length || upgrade)) add('quotaGB', `Write up to ${p.quotaGB} GB a run`);
  if (p.convert === true) add('convert', 'Convert audio to AAC or WAV for what it adds');
  const actions = list(p.actions).filter((a) => typeof a === 'string');
  for (const a of actions) add('actions', `Control Rig: ${ACTION_WORDS[a] || clean(a, 64)}`);
  const netSeen = new Set(); // SETFLOWTEST: ws + http to the same host and port is one line, not the same one twice
  const macPorts = []; // LOOPBACK: a lan entry's declared port reaches this Mac too, unless Rig itself uses it
  for (const n of list(p.net)) {
    if (!isObj(n)) continue;
    const host = String(n.host || '');
    let where = clean(host, 253);
    if (host.startsWith('$setting:')) {
      // PL4 review N6: the address the plugin will use until the user types one, named (a later version can change
      // the default without asking for anything new)
      const f = list(fields).find((x) => isObj(x) && x.key === host.slice(9));
      const d = f && typeof f.default === 'string' && f.default ? f.default : '';
      where = `the address in its ${quoted(clean(f && f.label ? f.label : host.slice(9), 64))} setting`;
      if (f) where += d ? ` (by default ${clean(d, 253)})` : ' (none until you type one)';
    }
    const scope = n.scope === 'internet' ? 'the internet' : 'your local network';
    const line = `Connect to ${where}, port ${Number(n.port) || '?'}, on ${scope}`;
    if (!netSeen.has(line)) add('net', line);
    netSeen.add(line);
    const port = Number(n.port);
    if (n.scope === 'lan' && Number.isInteger(port) && port >= 1 && port <= 65535 && !macPorts.includes(port)
        && (port < RIG_OWN_PORTS.from || port > RIG_OWN_PORTS.to)) macPorts.push(port);
  }
  for (const port of macPorts) add('net', os(`Connect to this Mac on port ${port}`));
  // LAST28 (2.8): more than one is one line, their names behind its Show (`names`)
  const controls = list(p.exports).filter(isObj).map((e) => clean(e.label));
  if (controls.length === 1) add('exports', `Add ${quoted(controls[0])} to MIDI Learn and pedals`);
  else if (controls.length) out.push({ key: 'exports', text: `Add ${controls.length} controls to MIDI Learn and pedals`, names: controls });
  // PLAYNOTES (API 1.1, Rig 2.2): spec/permissions.md's sheet wording, word for word
  if (p.play === true) add('play', PLAY_WORDS);
  if (p.keys === true) add('keys', KEYS_WORDS);
  // SETLIST (API 1.1): spec/permissions.md's sheet wording, word for word
  if (p.setlist === true) add('setlist', SETLIST_WORDS);
  if (p.songs === true) {
    add('songs', SONGS_WORDS);
    add('songs', INSTRUMENTS_WORDS);
  }
  if (p.notify === true) add('notify', 'Show short messages in Rig (at most one every 10 seconds)');
  // PANELS (API 1.1, PANEL.md): its own tab in Perform's sidebar (Rig draws it; the plugin fills it)
  if (p.panel === true) add('panel', PANEL_LINE);
  if (p.window === true) add('window', WINDOW_LINE);
  if (p.sounds === true) add('sounds', SOUNDS_LINE);
  if (!out.length && kind !== undefined) add('none', 'Nothing: it asks for no permissions.');
  return out;
}

/** Canonical JSON (sorted keys), so equal grants compare equal. */
export function canonical(v) {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}

/**
 * What `requested` asks for that `approved` doesn't grant (RigPluginGrants.added, mirrored): list items not
 * approved, `true` switches not approved, a bigger quota, any other value that differs. `approved` null (never
 * approved): all of `requested`.
 * @param {object|null} approved
 * @param {object} requested
 * @returns {object}
 */
export function addedPermissions(approved, requested) {
  const req = isObj(requested) ? requested : {};
  if (!isObj(approved)) return { ...req };
  const out = {};
  for (const [k, v] of Object.entries(req)) {
    if (k === 'quotaGB') continue;
    if (k === 'read' && Array.isArray(v)) {
      // by position (PL4 review N3): PL3 binds a picked file or folder to read[index], so an entry that changed at
      // all (label, pick, a wider `types`: PL3 review N1) or moved is new
      const had = list(approved.read).map(canonical);
      const fresh = v.filter((x, i) => had[i] !== canonical(x));
      if (fresh.length) out[k] = fresh;
    } else if (Array.isArray(v)) {
      const have = new Set(list(approved[k]).map(canonical));
      const fresh = v.filter((x) => !have.has(canonical(x)));
      if (fresh.length) out[k] = fresh;
    } else if (typeof v === 'boolean') {
      if (v && approved[k] !== true) out[k] = true;
    } else if (canonical(approved[k]) !== canonical(v)) {
      out[k] = v;
    }
  }
  const q = quotaOf(req);
  if (q > quotaOf(approved)) out.quotaGB = q;
  return out;
}

/** Nothing new: `approved` grants everything `requested` asks for (never before a first approval). */
export function covers(approved, requested) {
  return isObj(approved) && Object.keys(addedPermissions(approved, requested)).length === 0;
}

/**
 * The state a row shows (the task's list: running / stopped / suspended / crashed-stopped / disabled, plus the
 * moments in between).
 * @param {object} p a pluginList entry
 * @returns {{state:string, text:string, tone:'ok'|'busy'|'off'|'bad'}}
 */
export function stateOf(p) {
  const s = p && p.state;
  // 2.14: "On", as its switch says: beside the plugin's own word "Running" read as playing ("Running · Stopped")
  if (s === 'running') return { state: 'running', text: 'On', tone: 'ok' };
  if (s === 'starting') return { state: 'starting', text: 'Starting…', tone: 'busy' };
  if (s === 'stopping') return { state: 'stopping', text: 'Stopping…', tone: 'busy' };
  if (s === 'restarting') return { state: 'restarting', text: 'Restarting after a crash…', tone: 'busy' };
  if (s === 'suspended') return { state: 'suspended', text: 'Suspended until Rig restarts', tone: 'bad' };
  if (p && p.crashStopped) return { state: 'crashed-stopped', text: 'Stopped after crashing', tone: 'bad' };
  if (s === 'failed') return { state: 'failed', text: 'Stopped by an error', tone: 'bad' };
  if (!p || !p.enabled) return { state: 'disabled', text: 'Disabled', tone: 'off' };
  // 2.14: its switch is on beside this. An importer only runs when it is asked to; anything else that isn't running says so
  return { state: 'stopped', text: p.kind === 'importer' ? 'Ready' : 'Not running', tone: 'off' };
}

/**
 * A running plugin's own words about itself (ui.status), as a row and its page show them beside "On". One that plays says
 * "Stopped" when its music is off: "Not playing" there, since it is the music, not the plugin.
 * @param {object} p a pluginList entry
 */
export function statusText(p) {
  const s = isObj(p?.status) ? p.status : {};
  const text = clean(s.text, 80) || clean(s.state, 16);
  const plays = isObj(p?.permissions) && (p.permissions.play === true || p.permissions.sounds === true);
  return plays ? text.replace(/^stopped\b/i, 'Not playing') : text;
}

/** The "last error" a row shows (the host's reason for a failure, crash stop or suspension), cleaned; '' if none. */
export function lastErrorOf(p) {
  const st = stateOf(p).state;
  if (!['suspended', 'crashed-stopped', 'failed', 'restarting'].includes(st)) return '';
  return clean(p.reason, 300);
}

/**
 * A settings value as the form's text box shows it (number, text, host; a map as `name = value` lines).
 * @param {object} f the field
 * @param {*} v
 * @returns {string}
 */
export function fieldInput(f, v) {
  if (v === undefined || v === null) return '';
  if (f.type === 'map') {
    // REAL22: the Mac's own order changes from launch to launch (a Swift dictionary): numbers in order (verse = 1,
    // chorus = 2, bridge = 3), then the words by name
    const num = (x) => (typeof x === 'number' ? x : Infinity);
    const order = ([a, x], [b, y]) => (num(x) === num(y) ? (a < b ? -1 : 1) : num(x) - num(y));
    return isObj(v) ? Object.entries(v).sort(order)
      .map(([k, x]) => `${k} = ${x}`).join('\n') : '';
  }
  return String(v);
}

/**
 * The value for what was typed into field `f`, or {error}. Numbers within min / max; a map from `name = value` lines
 * (a value that reads as a number is one); a text at most 1024 characters; a host the way api.md §5.1 allows it.
 * An empty number or host is {unset} (the page sends it in `unset`; the host drops the key). The host checks every
 * value again (RigPluginForm.merge).
 * @param {object} f the field
 * @param {string} text
 * @returns {{value:*}|{error:string}|{unset:true}}
 */
export function parseField(f, text) {
  const t = String(text ?? '');
  if (f.type === 'number') {
    // left empty: dropped, so the default (or no key) applies (PL4 review N7, api.md §5.2)
    if (t.trim() === '') return { unset: true };
    const n = Number(t.trim());
    if (!Number.isFinite(n)) return { error: 'Type a number.' };
    if (Number.isFinite(f.min) && n < f.min) return { error: `At least ${f.min}.` };
    if (Number.isFinite(f.max) && n > f.max) return { error: `At most ${f.max}.` };
    return { value: n };
  }
  if (f.type === 'lan-host') {
    if (!t.trim()) return { unset: true };
    if (!/^[A-Za-z0-9.:-]{1,253}$/.test(t)) return { error: 'A host name or IP address.' };
    return { value: t };
  }
  if (f.type === 'map') {
    const out = {};
    const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
    if (lines.length > 64) return { error: 'At most 64 lines.' };
    for (const l of lines) {
      const i = l.indexOf('=');
      const k = (i < 0 ? '' : l.slice(0, i)).trim();
      const x = (i < 0 ? '' : l.slice(i + 1)).trim();
      if (!k || k.length > 64) return { error: 'Each line is name = value.' };
      if (x.length > 256) return { error: 'A value is at most 256 characters.' };
      out[k] = x !== '' && Number.isFinite(Number(x)) ? Number(x) : x;
    }
    return { value: out };
  }
  if ([...t].length > 1024) return { error: 'At most 1024 characters.' };
  return { value: t };
}

/** "2 permissions" / "1 new permission". */
export function countText(n, isNew = false) {
  return plural(n, isNew ? 'new permission' : 'permission');
}

// ---- PLUGSOUNDS (2.8, D96): the sampled sounds a plugin brings to My Samples (RigPluginPacks.info)

/** Bytes as people read them: "155 MB". */
export const sizeText = (n) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round((Number(n) || 0) / 1e6))} MB`);

/**
 * What the permission sheet says of them, or null when nothing would come: {text, asks}. `asks`: saying yes fetches or
 * replaces something, so "without the sounds" is a choice too.
 * @param {object|null} pack list()'s soundPack
 * @returns {{text:string, asks:boolean}|null}
 */
export function packAsk(pack) {
  if (!isObj(pack)) return null;
  const name = quoted(clean(pack.name, 64));
  const size = sizeText(pack.size);
  if (pack.state === 'ready') return { text: `Use its own sounds, ${name}, already in My Samples`, asks: false };
  if (pack.state === 'changed') {
    return { text: `Its sounds stay as they are: the folder ${name} in My Samples isn’t as it came`, asks: false };
  }
  if (!pack.can) return null;
  return pack.state === 'old' ? { text: `Bring its own sounds up to date, ${size}, in My Samples`, asks: true }
    : { text: `Bring its own sounds, ${size}, into My Samples`, asks: true };
}

/**
 * The line about them on the plugin's page, and its button: {text, bad?, action?: 'get'|'replace', label?}.
 * @param {object} pack list()'s soundPack
 * @param {boolean} auto "Update automatically" is on
 */
export function packLine(pack, auto) {
  const name = quoted(clean(pack.name, 64));
  const size = sizeText(pack.size);
  const why = clean(pack.why, 300);
  const get = { action: 'get', label: `Get its sounds (${size})` };
  switch (pack.state) {
    case 'ready': return { text: `${name} is in My Samples, ${sizeText(pack.bytes)}.` };
    case 'getting': return { text: `Its sounds are on their way to My Samples. It plays without them until then.` };
    case 'waiting': return { text: 'Its new sounds are here. They go into My Samples once nothing is playing.' };
    case 'checking': return { text: 'Looking in My Samples…' };
    case 'changed': return { text: `The folder ${name} in My Samples isn’t as it came, so Worship Rig leaves it alone and `
      + 'it gets no new sounds.', ...(pack.can ? { action: 'replace', label: 'Replace it…' } : {}) };
    case 'old':
      if (why) return { text: `Its new sounds didn’t come: ${why}. The ones it has stay.`, bad: true, action: 'get', label: 'Try again' };
      return { text: `${name} in My Samples is from an earlier version.${auto ? ' It is brought up to date by itself.' : ''}`,
        ...(pack.can ? { action: 'get', label: `Update its sounds (${size})` } : {}) };
    default:
      if (why) return { text: `Its sounds didn’t come: ${why}.`, bad: true, ...(pack.can ? { action: 'get', label: 'Try again' } : {}) };
      return pack.can ? { text: 'Its own sounds aren’t in My Samples. It plays without them.', ...get }
        : { text: `Its own sounds aren’t here. They come in a folder, ${name}, beside the plugin’s own: add it again from there.` };
  }
}
