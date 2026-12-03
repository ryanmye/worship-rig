// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// Valid documents that, between them, reach every rule in spec/*.schema.json, each with every optional field filled.

export const SETTINGS_ALL_TYPES = [
  { key: 'title', type: 'text', label: 'Title', required: false, default: 'Hello' },
  { key: 'seconds', type: 'number', label: 'Seconds', required: true, default: 5, min: 0, max: 10, off: true },
  { key: 'loud', type: 'bool', label: 'Loud', default: true },
  { key: 'mode', type: 'choice', label: 'Mode', default: 'a',
    choices: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] },
  { key: 'host', type: 'lan-host', label: 'Host', default: '192.168.1.20' },
  { key: 'token', type: 'secret', label: 'Token', required: false },
  { key: 'sections', type: 'map', label: 'Sections', default: { verse: 1, intro: 'x' } },
];

export const MANIFESTS = {
  importer: {
    api: '1.0', id: 'com.example.full-importer', name: 'Full importer', version: '1.2.3-beta.1+build.5',
    author: 'Example Author', description: 'Every field filled.', kind: 'importer', minRig: '2.0.0', entry: 'lib/main.js',
    license: 'MIT', settingsVersion: 2, settings: SETTINGS_ALL_TYPES,
    permissions: {
      read: [{ pick: 'file', label: 'An installer', types: ['.pkg', '.dmg'] }],
      write: ['samples', 'pads'], convert: true, quotaGB: 40, notify: true,
    },
    importer: { outputs: ['samples', 'pads'] },
  },
  integration: {
    api: '1.0', id: 'org.example.follow', name: 'Follower', version: '0.1.0', author: 'Example Author',
    kind: 'integration', minRig: '2.1.0', entry: 'main.js', license: 'LicenseRef-Mine',
    settings: [{ key: 'host', type: 'lan-host', label: 'Host', required: true }],
    permissions: {
      read: ['song', 'library.index'], actions: ['cueSong', 'scenes.go'],
      net: [{ proto: 'ws', host: '$setting:host', port: 5280, scope: 'lan' }],
      exports: [{ name: 'next', label: 'Next' }], notify: true,
    },
    integration: { keepPlayingOnDisconnect: true },
  },
  content: {
    api: '1.0', id: 'net.example.pads', name: 'Pads pack', version: '1.0.0', author: 'Example Author',
    kind: 'content', minRig: '2.0.0', license: 'CC0-1.0', permissions: {},
    content: { samples: ['samples/felt'], patchPacks: ['packs/sunday'], pads: ['pads'] },
  },
};

const call = (id, method, args) => (args === undefined ? { v: 1, t: 'call', id, method } : { v: 1, t: 'call', id, method, args });

export const MESSAGES = [
  { v: 1, t: 'hello', api: '1.0', id: 'com.example.hello-importer', version: '1.0.0' },
  { v: 1, t: 'welcome', api: '1.0', rig: '2.0.0', grants: { read: [{ h: 'h1', label: 'Sunday Keys.pkg' }] },
    settings: { padSeconds: 60 }, limits: { quotaGB: 40, chunk: 1048576 } },
  { v: 1, t: 'welcome', api: '1.0', rig: '2.1.0', grants: { read: ['song', 'snapshot'] }, settings: {}, limits: {} },
  call('a', 'rig.info', {}),
  call(0, 'settings.get'),
  call(1, 'settings.migrate', { from: 1, to: 2, values: { a: 1 } }),
  call(2, 'storage.get', { key: 'last' }),
  call(3, 'storage.set', { key: 'last', value: { any: 'json' } }),
  call(4, 'status.set', { state: 'ok', text: 'Ready' }),
  call(5, 'ui.notify', { text: 'Imported 3 instruments' }),
  call(6, 'fs.list', { h: 'h1' }),
  call('fs-page-2', 'fs.list', { h: 'h1', cursor: 'p2', limit: 200 }),
  call(7, 'fs.stat', { h: 'h1' }),
  call(8, 'fs.open', { h: 'h1' }),
  call(9, 'out.begin', { out: 'o1', kind: 'samples', slug: 'felt-piano' }),
  call(10, 'out.write', { out: 'o1', path: 'raw/C3.wav', b64: 'UklGRg==', append: true }),
  call(11, 'out.mkdir', { out: 'o1', path: 'raw' }),
  call(12, 'out.commit', { out: 'o1', manifest: { instruments: [] } }),
  call(13, 'out.abort', { out: 'o1' }),
  call(14, 'convert', { src: 'o1:raw/C3.wav', dst: 'o1:samples/C3.m4a', format: 'aac', rate: 48000 }),
  call(15, 'convert', { src: 'h7', dst: 'o1:samples/D3.wav', format: 'wav' }),
  call(16, 'convert.cancel', {}),
  call(17, 'importer.scan', { roots: ['h1'] }),
  call(9007199254740991, 'importer.scan', { roots: ['h1', 'h2'], cursor: 'k:100', limit: 50 }),
  call(18, 'importer.import', { keys: ['k1'], out: 'o1' }),
  call(19, 'importer.cancel', {}),
  call(20, 'rig.get', { what: 'library.index' }),
  call(21, 'rig.subscribe', { topics: ['song', 'snapshot'] }),
  call(22, 'rig.act', { name: 'cueSong', args: ['song:abc'] }),
  call(23, 'net.ws.open', { url: 'ws://192.168.1.20:5280/path' }),
  call(24, 'net.ws.send', { sock: 's1', text: 'hi' }),
  call(25, 'net.ws.close', { sock: 's1' }),
  call(26, 'net.http', { url: 'http://192.168.1.20/api', method: 'POST', headers: { 'Content-Type': 'text/plain' },
    body: 'x' }),
  call(27, 'action.invoke', { name: 'next', args: [] }),
  { v: 1, t: 'result', id: 1, ok: true, value: { items: [] } },
  { v: 1, t: 'result', id: 'b', ok: false, error: { code: 'no-permission', message: 'needs write' } },
  { v: 1, t: 'event', name: 'settings.changed', data: { padSeconds: 30 } },
  { v: 1, t: 'event', name: 'system.wake' },
  { v: 1, t: 'event', name: 'stop.warning', data: { reason: 'idle' } },
  { v: 1, t: 'event', name: 'net.ws.message', data: { sock: 's1', text: 'song' } },
  { v: 1, t: 'event', name: 'net.ws.closed', data: { sock: 's1' } },
  { v: 1, t: 'event', name: 'state.song', data: { id: 'song:abc' } },
  { v: 1, t: 'status', state: 'connecting', text: 'Connecting to 192.168.1.20' },
  { v: 1, t: 'progress', state: 'importing', done: 1, failed: 0, total: 2,
    items: [{ key: 'k1', name: 'Felt Piano', state: 'converting', done: 3, total: 88 }] },
  { v: 1, t: 'log', level: 'info', text: 'hello' },
  { v: 1, t: 'ping', n: 1 },
  { v: 1, t: 'pong', n: 1 },
  { v: 1, t: 'stop', reason: 'quit' },
  { v: 1, t: 'bye' },
];

/** Results a plugin returns to the host's calls, with the schema entry each is checked against. */
export const VALUES = [
  ['#/$defs/value.importer.scan', { items: [{ key: 'k1', name: 'Felt Piano', out: 'samples', bytes: 8.1e8 }],
    next: 'k:100' }],
  ['#/$defs/value.importer.import', { imported: 1, failed: 0 }],
  ['#/$defs/value.settings.migrate', { values: { seconds: 120 } }],
];

export const PLUGIN_TYPES = ['hello', 'call', 'result', 'status', 'progress', 'log', 'pong', 'bye'];
export const HOST_TYPES = ['welcome', 'call', 'result', 'event', 'ping', 'stop'];
export const HOST_METHODS = ['settings.migrate', 'importer.scan', 'importer.import', 'importer.cancel', 'action.invoke'];

/** The directions a fixture message may travel: '#/$defs/fromPlugin', '#/$defs/fromHost' or both. */
export function directionsOf(m) {
  const out = [];
  const callFrom = m.t === 'call' ? (HOST_METHODS.includes(m.method) ? 'host' : 'plugin') : null;
  if (PLUGIN_TYPES.includes(m.t) && callFrom !== 'host') out.push('#/$defs/fromPlugin');
  if (HOST_TYPES.includes(m.t) && callFrom !== 'plugin') out.push('#/$defs/fromHost');
  return out;
}
