// Lane PL8: the SetFlow plugin started against the SDK's fake host, with a fake Rig (fake-rig.mjs) and a fake SetFlow
// (fake-setflow.mjs) answering its calls. welcome carries the manifest's own grants and settings defaults, as PL7's
// host builds them (RigPluginIntegrations.grantsFor: the manifest's permissions, `read` as topics).
import { readFileSync } from 'node:fs';
import { FakeHost } from './fake-host.mjs';
import { fakeRig } from './fake-rig.mjs';
import { fakeSetFlow, song } from './fake-setflow.mjs';
import { createPlugin } from '../../../../../plugins/setflow/rig-plugin.js';
import { run } from '../../../../../plugins/setflow/lib/plugin.js';

export const MANIFEST = JSON.parse(readFileSync(new URL('../../../../../plugins/setflow/manifest.json',
  import.meta.url), 'utf8'));
export { song };

/** The manifest's defaults, as Rig's form gives them to a plugin no one has configured yet (api.md §5.2). */
export function defaults() {
  const out = {};
  for (const f of MANIFEST.settings) if (f.default !== undefined) out[f.key] = f.default;
  return out;
}

/** Poll until `cond()` is true (or fail after `ms`). */
export async function until(cond, ms = 2000, what = 'condition') {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 3));
  }
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Start the plugin.
 * @param {object} o
 * @param {Array} o.songs SetFlow's setlist (fake-setflow `song()` entries)
 * @param {Array} o.rigSongs Rig's library ({id, name, pc, scenes?})
 * @param {string} o.current Rig's song at the start
 * @param {object} [o.settings] over the defaults
 * @param {boolean} [o.extra] unknown fields in every SetFlow message
 * @param {number} [o.loadMs] Rig's song load time
 * @param {number} [o.topicMs] how late Rig's state.* events come (fakeRig)
 */
export async function world({ songs, rigSongs, current, settings = {}, extra = false, loadMs = 15, topicMs = 0 }) {
  const rig = fakeRig({ songs: rigSongs, current, loadMs, granted: MANIFEST.permissions.actions, topicMs });
  const sf = fakeSetFlow({ songs, extra });
  const grants = { ...MANIFEST.permissions, read: MANIFEST.permissions.read };
  const host = new FakeHost({ methods: { ...rig.methods, ...sf.methods }, bucket: true,
    autoWelcome: { rig: '2.1.0', grants, settings: { host: 'setflow.local', ...defaults(), ...settings },
      limits: {} } });
  rig.attach(host);
  sf.attach(host);
  const plugin = createPlugin({ id: MANIFEST.id, version: MANIFEST.version, channel: host.channel });
  const parts = await run(plugin, { backoff: [20, 40, 80] });
  const statuses = () => host.sent.filter((m) => m.t === 'status');
  const lastStatus = () => statuses().pop();
  return { rig, sf, host, plugin, ...parts, statuses, lastStatus,
    /** Change settings as Rig's form would (settings.changed with the whole object). */
    settings(more) {
      const all = { ...plugin.settings, ...more };
      host.send({ t: 'event', name: 'settings.changed', data: all });
    },
    /** A press of an export, as Rig sends it (action.invoke). Resolves the result message. */
    press: (name) => host.call('action.invoke', { name }),
  };
}

/** The usual library: three songs Rig has, keys E, A and D; Rig plays "Other" at the start. */
export const RIG_SONGS = [
  { id: 'r-way', name: 'Way Maker', pc: 4 },
  { id: 'r-good', name: 'Goodness of God', pc: 9 },
  { id: 'r-other', name: 'Other Song', pc: 2 },
];
