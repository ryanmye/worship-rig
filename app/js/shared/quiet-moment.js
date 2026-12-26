// What "nothing is playing" means before a plugin's update goes in by itself (main.js pluginQuiet, asked by RigPluginCatalogHost;
// Rig 2.14: with the reasons, for Settings › Plugins). A file of its own: main.js loads it at the start, and nothing of the
// plugins' pages with it. Pure.

/** Nobody has played for this long, before an update goes in by itself (ms). */
export const QUIET_MS = 2 * 60 * 1000;

/**
 * What speaks against putting an update in now; [] = a quiet moment.
 * @param {{idleMs:number, droneOn:boolean, recording:boolean, sounds:boolean, locked:boolean}|null} f  null: not known
 * @returns {string[]} locked | recording | drone | sounds | played | unknown
 */
export function quietBlocks(f) {
  if (!f || !Number.isFinite(f.idleMs)) return ['unknown'];
  return [f.locked && 'locked', f.recording && 'recording', f.droneOn && 'drone', f.sounds && 'sounds', f.idleMs < QUIET_MS && 'played']
    .filter(Boolean);
}
