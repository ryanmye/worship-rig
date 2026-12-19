// AUTOUPDATE (2.0.2): which toast, if any, main.js shows about updates in the Mac app (pure: no DOM). The update
// status comes from window.rig (app/js/native-shell/70-update.js); Settings › About has the full story and buttons.

/**
 * "Version x is available" only shows this soon after launch (the launch check runs 20 s in), never later in the
 * day: an hourly check that finds a release mid-service stays in Settings › About (N9: nothing appears mid-set).
 */
export const UPDATE_TOAST_WINDOW_MS = 3 * 60 * 1000;

/**
 * AUTOUPDATE (2.0.2): the one quiet toast about updates, or null. "Updated to version x." once after an update
 * restarted the app; "Version x is available." once per version, only when one click can install it, only in the
 * first minutes after launch (UPDATE_TOAST_WINDOW_MS) and never while Perform is locked for the service (main.js shows
 * it, with a button to Settings › About; nothing installs from it).
 * @param {object} s UpdateStatus (with `install`)
 * @param {{locked?: boolean, toastedVersion?: string|null, toastedLast?: boolean, sinceLaunchMs?: number}} o
 *   Perform's lock, what main.js already showed, and how long the page has been up
 * @returns {{kind: 'update'|'updated'|'failed', text: string, version?: string}|null}
 */
export function updateToastFor(s, o = {}) {
  if (!s || typeof s !== 'object' || o.locked) return null;
  const i = s.install || {};
  if (i.last && !o.toastedLast) {
    return i.last.result === 'ok' ? { kind: 'updated', text: `Updated to version ${s.current}.` }
      : { kind: 'failed', text: `The update didn’t finish. You still have version ${s.current}.` };
  }
  if (s.state !== 'update' || i.can !== true || !s.latest || s.latest === o.toastedVersion) return null;
  if (i.state && i.state !== 'idle') return null;
  if (!(o.sinceLaunchMs >= 0 && o.sinceLaunchMs <= UPDATE_TOAST_WINDOW_MS)) return null;
  return { kind: 'update', text: `Version ${s.latest} is available.`, version: s.latest };
}
