// Plugin API 1.0, lane PL2 (native/docs/PLUGINS-PROPOSAL.md §3.3, §4.1): which remote-ops.js actions a plugin's
// `rig.act` may reach, and the remote-host message each one becomes. Pure: no DOM, no store.
//
// The authority is the Mac app: RigPluginSession (native/apple/Sources/Shared/RigPluginPolicy.swift) checks the
// manifest's `actions` grant and the §3.4 rates before anything reaches the page; RigPluginActions.grantable
// (RigPluginManifest.swift) is the same list as PLUGIN_GRANTABLE here (test/unit/plugins/actions-mirror.test.mjs).
// plugin-actions.js checks again here, then runs the action through remote-host.js at the trusted tier, so the cap
// is the phone's: MAC_ONLY (R9) names never pass, and PL1 review N9's library / song / disk edits are left out.

import { ACTIONS, PAGE_COMMANDS } from './remote-ops.js';

/**
 * PL1 review N9: the trusted-tier ACTIONS a plugin never reaches (each edits the library or a song, writes to disk
 * or restarts the audio), with why. `revert` is a guess (LANE.md): it rewrites the song to Perform's baseline.
 */
export const PLUGIN_EXCLUDED = Object.freeze({
  addFromBank: 'adds a song to the library',
  tryBankSong: 'adds a trial song to the library',
  backFromTrial: 'removes the trial song',
  keepTrial: 'keeps a trial song in the library',
  'scenes.save': 'edits a song\'s snapshots',
  'scenes.remove': 'edits a song\'s snapshots',
  'scenes.adjust': 'edits a song\'s snapshots',
  'scenes.take': 'edits a song\'s snapshots',
  record: 'writes a recording to disk',
  restartAudio: 'restarts the audio engine',
  checkSet: 'reads the computer\'s state',
  revert: 'rewrites the song to its saved state',
});

/** The explicit allowlist: what a plugin's `actions` permission may name (ACTIONS ∪ PAGE_COMMANDS − excluded). */
export const PLUGIN_GRANTABLE = Object.freeze([
  'selectSong', 'nextSong', 'prevSong', 'cueSong', 'clearCue', 'go', 'cueNext', 'cuePrev', 'panic', 'fadeOutAll',
  'transposeUp', 'transposeDown', 'transposeBy', 'swell', 'toggleClick', 'startClick', 'stopClick',
  'scenes.go', 'scenes.next', 'scenes.prev', 'prevSnapshot', 'nextSnapshot', 'droneOn', 'droneOff',
]);

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
/** A plugin id (the manifest's reverse-DNS id; checked whole, no newline: PL1 review N3). */
export const PLUGIN_ID_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * The remote-host device a plugin acts as: stamped by the host from the plugin's id, never read from a message
 * (PL1 review S3, proposal §4.1).
 * @param {string} id
 * @returns {string|null}
 */
export function pluginDevice(id) {
  return typeof id === 'string' && id.length >= 3 && id.length <= 64 && PLUGIN_ID_RE.test(id) ? `plugin:${id}` : null;
}

/**
 * Why `name` can't run for a plugin granted `granted`, or null when it can.
 * @param {string} name
 * @param {Array<string>} granted the manifest's `actions` (as RigPlugins.act stamps it)
 * @returns {'no-permission'|'invalid'|null}
 */
export function pluginGate(name, granted) {
  if (typeof name !== 'string' || !Array.isArray(granted)) return 'invalid';
  if (!PLUGIN_GRANTABLE.includes(name) || !granted.includes(name)) return 'no-permission';
  return null;
}

/**
 * The remote-host message for a granted action: ACTIONS run as `act` (PANIC too: remote-host's PANIC form), the page
 * commands that are not ACTIONS (snapshots, drone) as `cmd`. Only `name` and `args` come from the plugin.
 * @param {string} name
 * @param {Array<*>} args
 * @param {string} id the remote-host message id (`p<n>`, made by RigPlugins.act)
 * @returns {object|null}
 */
export function pluginMessage(name, args, id) {
  if (typeof name !== 'string' || !PLUGIN_GRANTABLE.includes(name)) return null;
  const a = Array.isArray(args) ? args : [];
  if (has(ACTIONS, name)) return a.length ? { t: 'act', id, fn: name, args: a } : { t: 'act', id, fn: name };
  if (has(PAGE_COMMANDS, name)) return { t: 'cmd', id, cmd: name };
  return null;
}
