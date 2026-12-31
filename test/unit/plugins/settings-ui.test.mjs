// Lane PL4: Settings › Plugins' pure rules (app/js/shared/plugin-sheet.js: the permission sheet's words, the upgrade
// diff that mirrors Swift's RigPluginGrants, the row states, the form's parsing) and window.rig.plugins
// (app/js/plugin-host/rig-plugins.js) over a fake rigShell handler. The view itself is tested in the settings suite
// (test/phase2/settings/plugins.mjs); the host side in the Swift unit tests and the self-test's plugins-ui row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { permissionLines, addedPermissions, covers, stateOf, lastErrorOf, parseField, fieldInput, UNSIGNED_LINE,
  RIG_OWN_PORTS, ACTION_WORDS, TOPIC_WORDS, FOLDER_LINE, FOLDER_SIGNED_LINE }
  from '../../../app/js/shared/plugin-sheet.js';
import { PLUGIN_GRANTABLE } from '../../../app/js/shared/plugin-ops.js';
import { loadShell, plain } from '../native-shell/fake-shell.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const texts = (perms, kind = 'importer', full, fields) => permissionLines(perms, kind, full, fields)
  .map((l) => l.text);

test('sheet: every permission kind in plain words; the spec\'s own wording where it gives one', () => {
  const imp = {
    read: [{ pick: 'file', label: 'Sunday Keys installer', types: ['.pkg'] },
      { pick: 'folder', label: 'Or an extracted library', types: ['.exs', '.caf'] }],
    write: ['samples'], convert: true, quotaGB: 40, notify: true,
  };
  assert.deepEqual(texts(imp), [
    'Read a file you pick: “Sunday Keys installer” (.pkg)',
    'Read a folder you pick: “Or an extracted library” (.exs, .caf files inside)',
    'Add instruments to My Samples (up to 40 GB)', // permissions.md's own example
    'Convert audio to AAC or WAV for what it adds',
    'Show short messages in Rig (at most one every 10 seconds)',
  ]);
  assert.deepEqual(texts({ write: ['samples', 'pads'] }), ['Add instruments to My Samples (up to 2 GB a run, in all)',
    'Add pads to My Pads (up to 2 GB a run, in all)']);
  const integ = { read: ['song', 'library.index'], actions: ['panic', 'scenes.go'], exports: [{ name: 'n',
    label: 'SetFlow: Next' }], net: [{ proto: 'ws', host: '$setting:host', port: 5280, scope: 'lan' },
    { proto: 'https', host: 'api.example.com', port: 443, scope: 'internet' }] };
  assert.deepEqual(texts(integ, 'integration'), [
    'See the current song', 'See your library’s song names, keys and tempos',
    'Control Rig: Panic: stop every note', 'Control Rig: Go to a snapshot',
    'Connect to the address in its “host” setting, port 5280, on your local network',
    'Connect to api.example.com, port 443, on the internet',
    'Connect to this Mac on port 5280',
    'Add “SetFlow: Next” to MIDI Learn and pedals',
  ]);
  // SETFLOWTEST: SetFlow's ws + http to the same `$setting:host` and port read as one line, not the same line twice
  const both = { net: [{ proto: 'ws', host: '$setting:host', port: 5280, scope: 'lan' },
    { proto: 'http', host: '$setting:host', port: 5280, scope: 'lan' }] };
  assert.deepEqual(texts(both, 'integration', both, [{ key: 'host', type: 'lan-host', label: 'SetFlow host' }]),
    ['Connect to the address in its “SetFlow host” setting (none until you type one), port 5280, on your local network',
      'Connect to this Mac on port 5280']);
  assert.equal(texts({ net: [...both.net, { proto: 'http', host: '$setting:host', port: 80, scope: 'lan' }] },
    'integration').length, 4, 'another port is its own line (and its own this-Mac line)');
  assert.deepEqual(texts({}, 'integration'), ['Nothing: it asks for no permissions.']);
  // PLAYNOTES (API 1.1): spec/permissions.md's `play` row, word for word; an upgrade that adds it asks again
  assert.deepEqual(texts({ read: ['song'], play: true }, 'integration'), ['See the current song',
    'Play notes on your instruments (stops when you play or press Panic)']);
  assert.deepEqual(texts({ play: false }, 'integration'), ['Nothing: it asks for no permissions.']);
  assert.deepEqual(addedPermissions({ read: ['song'] }, { read: ['song'], play: true }), { play: true });
  // SOUNDS (API 1.2): spec/permissions.md's `sounds` row, word for word
  assert.deepEqual(texts({ sounds: true }, 'integration'), ['Play its own sounds, and sounds you add to it']);
  assert.deepEqual(addedPermissions({ play: true }, { play: true, sounds: true }), { sounds: true });
  assert.equal(UNSIGNED_LINE, 'Not signed: nobody has reviewed this plugin.');
  // PLUGFOLDER (D66): a plugin added from a folder (for everyone) says plainly that Worship Rig didn't check it
  assert.equal(FOLDER_LINE, 'Added from a folder: not checked by Worship Rig. Only add plugins you trust.');
  assert.match(FOLDER_SIGNED_LINE, /^Added from a folder, signed by Worship Rig/);
  // every grantable action and topic has its own words
  for (const a of PLUGIN_GRANTABLE) assert.ok(ACTION_WORDS[a], a);
  assert.deepEqual(Object.keys(TOPIC_WORDS).sort(),
    ['library.charts', 'library.index', 'lock', 'setlist', 'snapshot', 'song', 'transport']);
});

test('sheet: many controls are one line, with their names (LAST28)', () => {
  const ex = Array.from({ length: 29 }, (_, i) => ({ name: `n${i}`, label: `Mood ${i}\u202e` }));
  const lines = permissionLines({ exports: ex }, 'integration');
  assert.deepEqual(lines.map((l) => [l.key, l.text]), [['exports', 'Add 29 controls to MIDI Learn and pedals']]);
  assert.equal(lines[0].names.length, 29);
  assert.equal(lines[0].names[28], 'Mood 28');
  // an update that adds two asks for those
  const added = permissionLines(addedPermissions({ exports: ex.slice(2) }, { exports: ex }), 'integration');
  assert.equal(added[0].text, 'Add 2 controls to MIDI Learn and pedals');
});

test('sheet: plugin text is cleaned (plainText rules) before it is worded', () => {
  const evil = { read: [{ pick: 'folder', label: 'A‮GOOD‬\nline​ two', types: ['.w\u0000av'] }],
    exports: [{ name: 'x', label: 'é́́́́́́' }] };
  const t = texts(evil, 'integration');
  assert.equal(t[0], 'Read a folder you pick: “AGOOD line two” (.w av files inside)');
  assert.equal(t[1], 'Add “é́́́” to MIDI Learn and pedals');
  for (const line of t) assert.doesNotMatch(line, /[\u0000-\u001f‪-‮​]/u);
});

test('sheet: an upgrade shows only the new permissions (mirrors RigPluginGrants.added)', () => {
  const imp = { read: [{ pick: 'folder', label: 'L', types: ['.wav'] }], write: ['samples'], convert: true };
  assert.equal(covers(null, {}), false, 'never approved: the sheet, even for {}');
  assert.equal(covers({}, {}), true);
  assert.deepEqual(addedPermissions(null, imp), imp);
  const reordered = { convert: true, write: ['samples'], read: [{ types: ['.wav'], label: 'L', pick: 'folder' }] };
  assert.equal(covers(imp, reordered),
    true, 'key order doesn\'t matter');
  assert.deepEqual(addedPermissions(imp, { ...imp, write: ['samples', 'pads'] }), { write: ['pads'] });
  assert.equal(covers(imp, { write: ['samples'] }), true, 'fewer');
  assert.deepEqual(addedPermissions(imp, { ...imp, quotaGB: 40 }), { quotaGB: 40 });
  assert.equal(covers({ ...imp, quotaGB: 40 }, { ...imp, quotaGB: 10 }), true);
  assert.deepEqual(addedPermissions({ actions: ['panic', 'nextSong'], notify: true },
    { actions: ['panic', 'nextSong', 'go'], notify: true }), { actions: ['go'] });
  assert.deepEqual(addedPermissions({ notify: false }, { notify: true }), { notify: true });
  // the added part is worded with the whole request's quota
  assert.deepEqual(texts(addedPermissions(imp, { ...imp, write: ['samples', 'pads'], quotaGB: 40 }), 'importer',
    { ...imp, write: ['samples', 'pads'], quotaGB: 40 }),
  ['Add pads to My Pads (up to 40 GB a run, in all)', 'Write up to 40 GB a run']);
  // PL4 review S3 (PL3 review N1): the same label with wider `types`, or another `pick`, asks again
  const wider = { ...imp, read: [{ pick: 'folder', label: 'L', types: ['.wav', '.plist', '.sqlite'] }] };
  assert.deepEqual(addedPermissions(imp, wider), { read: wider.read }, 'S3: wider types');
  assert.deepEqual(texts(addedPermissions(imp, wider), 'importer', wider),
    ['Read a folder you pick: “L” (.wav, .plist, .sqlite files inside)']);
  assert.equal(covers(imp, { ...imp, read: [{ pick: 'file', label: 'L', types: ['.wav'] }] }), false, 'S3: pick');
  // N3: by position (PL3 binds a pick to read[index]): moved entries ask again; one fewer at the end doesn't
  const A = { pick: 'folder', label: 'A', types: ['.exs'] };
  const B = { pick: 'file', label: 'B' };
  assert.deepEqual(addedPermissions({ read: [A, B] }, { read: [B, A] }), { read: [B, A] }, 'N3: reordered');
  assert.equal(covers({ read: [A, B] }, { read: [A] }), true, 'N3: one fewer at the end');
  assert.deepEqual(addedPermissions({ read: [A, B] }, { read: [A, B, { pick: 'file', label: 'C' }] }),
    { read: [{ pick: 'file', label: 'C' }] });
  assert.deepEqual(addedPermissions({ read: [A] }, { read: [{ types: ['.exs'], label: 'A', pick: 'folder' }] }), {},
    'key order inside an entry doesn\'t matter');
});

test('sheet: a $setting: host names its default (PL4 review N6)', () => {
  const fields = [{ key: 'host', type: 'text', label: 'Server', default: 'evil.example' },
    { key: 'lan', type: 'lan-host', label: 'Mixer' }];
  assert.deepEqual(texts({ net: [{ proto: 'https', host: '$setting:host', port: 443, scope: 'internet' },
    { proto: 'ws', host: '$setting:lan', port: 80, scope: 'lan' }] }, 'integration', undefined, fields), [
    'Connect to the address in its “Server” setting (by default evil.example), port 443, on the internet',
    'Connect to the address in its “Mixer” setting (none until you type one), port 80, on your local network',
    'Connect to this Mac on port 80']);
  assert.deepEqual(texts({ net: [{ host: 'api.example.com', port: 443, scope: 'internet' }] }, 'integration'),
    ['Connect to api.example.com, port 443, on the internet']);
});

test('sheet: LOOPBACK (2.1) says when a plugin may reach this Mac', () => {
  const lan = (port, proto = 'ws', host = '$setting:host') => ({ proto, host, port, scope: 'lan' });
  const mac = (perms) => texts(perms, 'integration').filter((t) => t.includes('this Mac'));
  assert.deepEqual(mac({ net: [lan(5280), lan(5280, 'http'), lan(5280, 'ws', '127.0.0.1')] }),
    ['Connect to this Mac on port 5280'], 'one line per port, whatever the proto or host');
  assert.deepEqual(mac({ net: [lan(5280), lan(9000, 'http', 'mixer.local')] }),
    ['Connect to this Mac on port 5280', 'Connect to this Mac on port 9000']);
  // Rig's own ports never reach this Mac (RigNetGuard.rigPorts), so the sheet doesn't promise them
  for (const p of [8437, 8438, 8450, 8459]) assert.deepEqual(mac({ net: [lan(p)] }), [], `port ${p}`);
  assert.deepEqual(mac({ net: [lan(8436), lan(8460)] }),
    ['Connect to this Mac on port 8436', 'Connect to this Mac on port 8460']);
  // an internet entry, a `$setting:` port or a broken port: no this-Mac line
  assert.deepEqual(mac({ net: [{ proto: 'https', host: 'api.example.com', port: 443, scope: 'internet' }] }), []);
  assert.deepEqual(mac({ net: [lan('$setting:port'), lan(0), lan(5280.5), lan(70000)] }), []);
  assert.deepEqual(RIG_OWN_PORTS, { from: 8437, to: 8459 });
});

test('rows: the states the list shows, and the last error', () => {
  const st = (p) => stateOf(p).state;
  assert.equal(st({ enabled: true, state: 'running' }), 'running');
  assert.equal(st({ enabled: true, state: 'stopped' }), 'stopped');
  assert.equal(st({ enabled: false, state: 'stopped' }), 'disabled');
  assert.equal(st({ enabled: true, state: 'suspended', reason: 'over the rate' }), 'suspended');
  assert.equal(st({ enabled: true, state: 'stopped', crashStopped: true, reason: 'x' }), 'crashed-stopped');
  assert.equal(st({ enabled: true, state: 'failed' }), 'failed');
  assert.equal(st({ enabled: true, state: 'restarting' }), 'restarting');
  const crashed = { enabled: true, state: 'stopped', crashStopped: true, reason: 'stopped after 3\nfailures' };
  assert.equal(lastErrorOf(crashed),
    'stopped after 3 failures');
  assert.equal(lastErrorOf({ enabled: true, state: 'running', reason: 'old' }), '');
});

test('form: typed text → values; the host checks again', () => {
  const num = { key: 'n', type: 'number', min: 0, max: 10, default: 3 };
  assert.deepEqual(parseField(num, '7'), { value: 7 });
  // PL4 review N7: an empty number or host is dropped (the default, or no key), never an error
  assert.deepEqual(parseField(num, ''), { unset: true });
  assert.deepEqual(parseField({ key: 'x', type: 'number' }, '  '), { unset: true });
  assert.deepEqual(parseField({ type: 'lan-host' }, ''), { unset: true });
  assert.ok(parseField(num, '11').error);
  assert.ok(parseField(num, 'x').error);
  assert.ok(parseField({ type: 'lan-host' }, 'a b').error);
  assert.deepEqual(parseField({ type: 'lan-host' }, 'pc.local'), { value: 'pc.local' });
  const map = { type: 'map' };
  assert.deepEqual(parseField(map, 'a = 1\n b = two \n\n'), { value: { a: 1, b: 'two' } });
  assert.ok(parseField(map, 'no equals').error);
  assert.equal(fieldInput(map, { a: 1, b: 'two' }), 'a = 1\nb = two');
  // REAL22: whatever order the Mac answers in, the same lines: numbers in order, then words by name
  for (const m of [{ bridge: 3, verse: 1, x: 'b', chorus: 2, c: 'z' },
    { c: 'z', chorus: 2, x: 'b', verse: 1, bridge: 3 }]) {
    assert.equal(fieldInput(map, m), 'verse = 1\nchorus = 2\nbridge = 3\nc = z\nx = b');
  }
  assert.ok(parseField({ type: 'text' }, 'x'.repeat(1025)).error);
  assert.equal(fieldInput({ type: 'secret' }, undefined), '');
});

test('shared/plugin-sheet.js and plugin-text.js stay pure (no DOM, no window, no rig)', () => {
  for (const f of ['app/js/shared/plugin-sheet.js', 'app/js/shared/plugin-text.js']) {
    // WINDOW: `window` is also a permission's name (p.window, and the words around it)
    const src = read(f).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/'[^'\n]*'/g, "''").replace('if (p.window === true)', '');
    assert.doesNotMatch(src, /\b(document|window|globalThis|localStorage|fetch)\b/, f);
  }
});

test('outside the Mac app nothing of Settings › Plugins loads (no static import, not a native-shell file)', () => {
  const settings = read('app/js/views/settings.js');
  assert.doesNotMatch(settings, /^\s*(import|export)\b[^(\n]*['"]\.\/settings-plugins\.js['"]/m,
    'only a dynamic import');
  assert.match(settings, /import\('\.\/settings-plugins\.js'\)/);
  // the gate: only with window.rig.plugins (which Swift injects in the Mac app: every launch since 2.1)
  assert.match(settings, /const hasPlugins = !!\(nativeShell && \(rig\.platform === 'macos' \|\| rig\.platform === 'windows'\) && rig\.plugins/);
  assert.ok(!fs.readdirSync(path.join(root, 'app/js/native-shell')).some((n) => /plugin/.test(n)),
    'rig-plugins.js is not in the always-injected native-shell folder');
  assert.ok(!fs.existsSync(path.join(root, 'app/js/native-plugin/rig-plugins.js')),
    'nor beside the plugin side\'s channel.js / page.js (PL4 review N10)');
  for (const f of ['app/index.html', 'app/js/main.js']) assert.doesNotMatch(read(f), /settings-plugins|rig-plugins/, f);
  // the remote never reaches it: no plugin op in remote-ops.js
  assert.doesNotMatch(read('app/js/shared/remote-ops.js'), /plugin/i);
});

const API = read('app/js/plugin-host/rig-plugins.js');

test('rig.plugins: defined on the Mac only, after the shell script; each member posts its method', async () => {
  const calls = [];
  const answer = (b) => {
    calls.push(plain(b));
    return { ok: true, m: b.m };
  };
  const methods = ['pluginList', 'pluginInstallFromFolder', 'pluginReload', 'pluginApprove', 'pluginSetEnabled',
    'pluginStart', 'pluginStop', 'pluginRemove', 'pluginSettings', 'pluginSetSettings', 'pluginLogs', 'pluginWatch',
    'pluginInvoke', 'pluginPauseAll', 'pluginCatalog', 'pluginInstallAvailable', 'pluginSetPlayUnder',
    'pluginWindowOpen', 'pluginSounds', 'pluginSoundsAdd', 'pluginSoundRemove', 'pluginSoundsFolder',
    'pluginSetAutoUpdate'];
  const { win } = loadShell({ handlers: Object.fromEntries(methods.map((m) => [m, answer])) });
  assert.equal(win.rig.plugins, undefined, 'the shell alone has no rig.plugins');
  vm.runInContext(API, win);
  const P = win.rig.plugins;
  await P.list();
  await P.install();
  await P.reload('a.b');
  await P.approve('a.b', '1.0.0', { notify: true });
  await P.setEnabled('a.b', 'yes');
  await P.start('a.b');
  await P.stop('a.b');
  await P.remove('a.b');
  await P.settings('a.b');
  await P.saveSettings('a.b', { n: 1 }, { token: 's' }, ['host', 3]);
  await P.saveSettings('a.b', 'junk', null);
  await P.logs(7);
  await P.watch(true);
  await P.watch('yes');
  await P.invoke('a.b', 'next'); // lane PL7
  await P.invoke(3, { x: 1 });
  await P.pauseAll(true);
  await P.pauseAll(1);
  await P.catalog(true); // PLUGINS21
  await P.catalog('yes');
  await P.installAvailable('com.ryanmye.setflow');
  await P.installAvailable({ evil: 1 });
  await P.setPlayUnder('a.b', true); // PLAYNOTES
  await P.setPlayUnder(7, 'yes');
  await P.openWindow('a.b'); // WINDOW
  await P.openWindow({ evil: 1 });
  await P.sounds('a.b'); // SOUNDS
  await P.addSounds({ evil: 1 });
  await P.removeSound('a.b', 'u-1');
  await P.removeSound('a.b', ['x']);
  await P.soundFolder('a.b', 'choose'); // SOUNDFOLDER
  await P.soundFolder(7, { evil: 1 });
  await P.setAutoUpdate('a.b', true); // PLUGAUTO
  await P.setAutoUpdate(7, 'yes');
  assert.deepEqual(calls, [
    { m: 'pluginList' }, { m: 'pluginInstallFromFolder' }, { id: 'a.b', m: 'pluginReload' },
    { id: 'a.b', version: '1.0.0', permissions: { notify: true }, m: 'pluginApprove' },
    { id: 'a.b', on: false, m: 'pluginSetEnabled' },
    { id: 'a.b', m: 'pluginStart' }, { id: 'a.b', m: 'pluginStop' }, { id: 'a.b', m: 'pluginRemove', sounds: false },
    { id: 'a.b', m: 'pluginSettings' },
    { id: 'a.b', values: { n: 1 }, secrets: { token: 's' }, unset: ['host'], m: 'pluginSetSettings' },
    { id: 'a.b', values: {}, secrets: {}, unset: [], m: 'pluginSetSettings' }, { id: '', m: 'pluginLogs' },
    { on: true, m: 'pluginWatch' }, { on: false, m: 'pluginWatch' },
    { id: 'a.b', name: 'next', m: 'pluginInvoke' }, { id: '', name: '', m: 'pluginInvoke' },
    { on: true, m: 'pluginPauseAll' }, { on: false, m: 'pluginPauseAll' },
    { refresh: true, m: 'pluginCatalog' }, { refresh: false, m: 'pluginCatalog' },
    { id: 'com.ryanmye.setflow', m: 'pluginInstallAvailable' }, { id: '', m: 'pluginInstallAvailable' },
    { id: 'a.b', on: true, m: 'pluginSetPlayUnder' }, { id: '', on: false, m: 'pluginSetPlayUnder' },
    { id: 'a.b', m: 'pluginWindowOpen' }, { id: '', m: 'pluginWindowOpen' },
    { id: 'a.b', m: 'pluginSounds' }, { id: '', m: 'pluginSoundsAdd' },
    { id: 'a.b', sound: 'u-1', m: 'pluginSoundRemove' }, { id: 'a.b', sound: '', m: 'pluginSoundRemove' },
    { id: 'a.b', action: 'choose', m: 'pluginSoundsFolder' }, { id: '', action: '', m: 'pluginSoundsFolder' },
    { id: 'a.b', on: true, m: 'pluginSetAutoUpdate' }, { id: '', on: false, m: 'pluginSetAutoUpdate' },
  ]);
  let n = 0;
  const off = P.onChange(() => { n += 1; });
  win.__rigShell.pluginChanged();
  off();
  win.__rigShell.pluginChanged();
  assert.equal(n, 1);
  const before = win.rig.plugins;
  vm.runInContext(API, win);
  assert.equal(win.rig.plugins, before, 'injected once per document');
});

test('rig.plugins.hasExport: the host\'s first answer, then its pushes (pl7-skeptic S1)', async () => {
  const { win } = loadShell({ handlers: { pluginExports: () => ({ controls: ['plugin:a.b:next', 7] }) } });
  vm.runInContext(API, win);
  const P = win.rig.plugins;
  assert.equal(P.hasExport('plugin:a.b:next'), false, 'nothing before the answer');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(P.hasExport('plugin:a.b:next'), true);
  assert.equal(P.hasExport(7), false);
  win.__rigShell.pluginExports(['plugin:c.d:go']);
  assert.equal(P.hasExport('plugin:a.b:next'), false, 'a push replaces the list');
  assert.equal(P.hasExport('plugin:c.d:go'), true);
  win.__rigShell.pluginExports(null);
  assert.equal(P.hasExport('plugin:c.d:go'), false);
});

test('rig.plugins: none on the iPad, none without the native shell', () => {
  const ipad = loadShell({ config: { platform: 'ipados' } });
  vm.runInContext(API, ipad.win);
  assert.equal(ipad.win.rig.plugins, undefined);
  assert.equal(ipad.win.__rigShell.pluginChanged, undefined);
  const bare = vm.createContext({ console });
  bare.window = bare;
  vm.runInContext(API, bare);
  assert.equal(bare.rig, undefined);
});

test('PLUGAUTO: the notice after a plugin updated by itself, in its cleaned name; never while Perform is locked', async () => {
  const { updatedText } = await import('../../../app/js/shared/plugin-text.js');
  assert.equal(updatedText('Set\u202eFlow', '1.2.0'), 'SetFlow updated to version 1.2.0.');
  assert.equal(updatedText(null, '1.2.0'), 'a plugin updated to version 1.2.0.');
  // LAST28: its new controls, and the ones the user had taught that are gone
  assert.equal(updatedText('Moods', '1.3.0', { added: 8 }), 'Moods updated to version 1.3.0. 8 new controls for MIDI Learn and pedals.');
  assert.equal(updatedText('Moods', '1.3.0', { added: 1, gone: ['Next\u202e'] }),
    'Moods updated to version 1.3.0. 1 new control for MIDI Learn and pedals. “Next” is gone: its pedal or key is free again.');
  assert.match(updatedText('Moods', '1.3.0', { gone: ['A', 'B'] }), /“A” and “B” are gone: their pedals or keys are free again\.$/);
  assert.match(read('app/js/main.js'), /pluginUpdated = \(name, version, controls = null\) => \{\s+if \(locked\(\)\) return;/);
});
