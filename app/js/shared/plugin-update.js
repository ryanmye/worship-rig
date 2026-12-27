// A plugin that is being got, put in place, or waits to be (Rig 2.14): the words of the bars and of the waiting update in
// Settings › Plugins and Sounds & Samples. Pure: facts in, words out.
import { sizeText } from './plugin-sheet.js';
import { cleanPluginText } from './plugin-text.js';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** A bar without a number: there is nothing to count (or an older host doesn't say). */
export const isBusy = (w) => !isObj(w) || w.step !== 'downloading' || !(w.total > 0);

/**
 * The line of a bar.
 * @param {{step?:string, got?:number, total?:number, sounds?:number, atMost?:boolean}|null} w  RigPluginWork.view; null: the host
 *   doesn't say. `atMost` (2.14.1): some of its sounds may be here already
 * @param {string} name the plugin's, cleaned
 */
export function workText(w, name) {
  const only = isObj(w) && w.sounds > 0 && w.total <= w.sounds; // its sounds alone
  const it = only ? `${name}’s sounds` : name;
  switch (w && w.step) {
    case 'checking': return `Unpacking and checking ${it}…`;
    case 'installing': return `Installing ${it}…`;
    case 'downloading': break;
    default: return `Getting ${it}…`;
  }
  const all = !only && w.sounds > 0 ? `${name} and its sounds` : it;
  if (!(w.total > 0)) return `Downloading ${all}…`;
  const size = `${w.atMost === true ? 'at most ' : ''}${sizeText(w.total)}`;
  return w.got > 0 ? `Downloading ${all}: ${sizeText(w.got)} of ${size}` : `Downloading ${all}, ${size}…`;
}

/**
 * The bytes of sounds that would come with an offer: the host's word (`soundsToCome`), else from what is here.
 * @param {object} offer an available[] entry, or list()'s update
 * @param {object|null} plugin the installed one
 */
export function soundsComing(offer, plugin) {
  if (Number.isFinite(offer?.soundsToCome)) return offer.soundsToCome;
  const next = isObj(offer?.soundPack) ? offer.soundPack : null;
  if (!next) return 0;
  const pack = isObj(plugin?.soundPack) ? plugin.soundPack : null;
  if (pack && (pack.wanted === false || pack.state === 'changed'
    || (['ready', 'waiting'].includes(pack.state) && pack.version === next.version))) return 0;
  return Number(next.size) || 0;
}

const list = (words) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0] || '');

/**
 * An update that is here and hasn't gone in: what it waits for, and what can be done.
 * @param {string} version
 * @param {string[]} waits  the host's (window | import | plays | others) and shared/quiet-moment.js quietBlocks'
 * @param {string} name
 */
export function waitText(version, waits, name) {
  const until = {
    locked: 'Perform is unlocked', recording: 'the recording has ended', window: 'its window is closed', import: 'its import has finished',
    plays: `${name} has stopped playing`, others: 'the other plugin has stopped playing', drone: 'the drone is off',
    played: 'nobody has played for two minutes',
  };
  const has = new Set(waits.includes('sounds') && !waits.includes('plays') && !waits.includes('others') ? [...waits, 'others'] : waits);
  const why = Object.keys(until).filter((k) => has.has(k)).map((k) => until[k]);
  const v = `Version ${cleanPluginText(version, 32)} has been downloaded.`;
  if (!why.length) return `${v} It will be installed in a moment.`;
  return `${v} It will be installed by itself once ${list(why)}.${has.has('locked') ? '' : ' To install it now, choose Update now.'}`;
}

/**
 * What the user has to agree to before a plugin is updated right now; null: nothing they would notice.
 * @param {{state?:string}} plugin  list()'s
 * @param {string[]} waits as waitText
 * @param {string} name
 */
export function stopText(plugin, waits, name) {
  const has = (...k) => k.some((x) => waits.includes(x));
  if (plugin?.state !== 'running' || !has('window', 'plays', 'others', 'sounds', 'drone', 'recording')) return null;
  return [`${name} will stop for a moment and then start again.`, has('window') ? 'Its window will close.' : '',
    has('plays') ? 'What it is playing will end.' : '', has('recording') ? 'The recording will go on.' : '',
    has('drone', 'others') ? 'Everything else will keep playing.' : ''].filter(Boolean).join(' ');
}
