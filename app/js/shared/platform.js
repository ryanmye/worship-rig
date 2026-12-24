// The words of the computer the app runs on. The texts are written for the Mac; `os()` says them for Windows, from one
// flag (window.rig.platform, set before any page script) and one list. On a Mac, an iPad, a phone and in Chrome it
// gives back exactly what it got (test/unit/shared/platform.test.mjs).

/** Is this the Windows app? */
export const isWindows = (rig = globalThis.rig) => !!(rig && rig.platform === 'windows');

/** The Windows and the Mac app open an output by themselves as soon as there is one (audio_out.cpp, RigOutputKeeper). */
export const opensOutputItself = (rig = globalThis.rig) => isWindows(rig) || !!(rig && rig.platform === 'macos');

/** [from, to], in this order. Whole phrases, so a song's own words are never at risk: only fixed texts go through os(). */
const WINDOWS = Object.freeze([
  [/⌘(\S+) \(Ctrl\+\1\)/g, 'Ctrl+$1'], // texts that name both
  [/⌘⇧/g, 'Ctrl+Shift+'],
  [/⌘/g, 'Ctrl+'],
  [/this Mac/g, 'this PC'],
  [/This Mac/g, 'This PC'],
  [/your Mac/g, 'your PC'],
  [/Mac app/g, 'Windows app'],
  [/\(Finder › Trash › Put Back\)/g, '(open it on the desktop, right-click them, Restore)'],
  [/^Move to Trash$/, 'Move to Recycle Bin'],
  [/the Trash/g, 'the Recycle Bin'],
  [/in the Keychain/g, 'encrypted for your Windows account'],
  [/^Mac$/, 'PC'], // the Settings category
  [/· Mac:/g, '· PC:'],
  [/Settings › Mac(?= ›)/g, 'Settings › PC'],
  [/(?<=[ (])the Mac(?=[ ’.,:])/g, 'the PC'],
]);

/**
 * @param {string} text a fixed text of the app
 * @param {object} [rig] window.rig
 * @returns {string} the same text, in Windows' words in the Windows app
 */
export function os(text, rig = globalThis.rig) {
  if (!isWindows(rig) || typeof text !== 'string') return text;
  return WINDOWS.reduce((t, [from, to]) => t.replace(from, to), text);
}

/** A file's path as people see it: the core writes '/' on Windows too. */
export const shownPath = (path, rig = globalThis.rig) => (isWindows(rig) && typeof path === 'string'
  ? path.replaceAll('/', '\\') : path);
