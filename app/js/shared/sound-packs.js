// PACKS (Rig 2.9, D100): sound packs in Settings › Sounds & Samples › "More sounds": what a row says and offers, from what
// the Mac says (rig.plugins.catalog().packs and list(): RigPluginCatalog.packOffers, RigPluginPacks.info). No page in it.
import { cleanPluginText, cleanPluginName } from './plugin-text.js';
import { sizeText } from './plugin-sheet.js';
import { os } from './platform.js';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v.filter(isObj) : []);

/** An installed sound pack (a `content` plugin): never a row in Settings › Plugins. */
export const isSoundPack = (p) => isObj(p) && p.kind === 'content';

/**
 * One row per pack: the catalogue's order, the sizes of one pack (a `group`) together; then what is installed and no longer
 * in the catalogue, so that it can still be removed.
 * @param {object[]} offers catalog().packs
 * @param {object[]} plugins list().plugins
 * @returns {{group:string, name:string, text:string, sizes:{id:string, label:string, size:number, state:string,
 *   plugin:object|null}[]}[]}
 */
export function packRows(offers, plugins) {
  const mine = new Map(list(plugins).filter(isSoundPack).map((p) => [p.id, p]));
  const rows = new Map();
  for (const o of list(offers)) {
    const group = String(o.group || o.id);
    if (!rows.has(group)) rows.set(group, { group, name: cleanPluginName(o.name), text: cleanPluginText(o.description, 200), sizes: [] });
    rows.get(group).sizes.push({ id: String(o.id), label: cleanPluginText(o.label, 24), size: Number(o.size) || 0, state: o.state,
      plugin: mine.get(o.id) || null });
    mine.delete(o.id);
  }
  for (const p of mine.values()) {
    if (!isObj(p.soundPack) || p.soundPack.state === 'missing') continue;
    rows.set(p.id, { group: p.id, name: cleanPluginName(p.name), text: cleanPluginText(p.description, 200),
      sizes: [{ id: p.id, label: '', size: Number(p.soundPack.size) || 0, state: 'gone', plugin: p }] });
  }
  return [...rows.values()];
}

/** The size a row starts with: the one that is here or on its way, else the first. */
export const firstSize = (row) => row.sizes.find((s) => !['get', 'failed'].includes(packState(s).kind)) || row.sizes[0];

/**
 * What a size is, in words, with what can be done about it.
 * @param {{id:string, size:number, state:string, plugin:object|null}} s a row's size
 * @param {boolean} [coming] its download runs (its bar is on show)
 * @returns {{kind:'getting'|'installed'|'changed'|'withdrawn'|'get'|'failed', text:string, bad?:boolean, get?:string,
 *   how?:'install'|'sounds', replace?:boolean, remove?:boolean}}  `how`: rig.plugins.installAvailable or getSounds
 */
export function packState(s, coming = false) {
  const p = s.plugin;
  const pack = p && isObj(p.soundPack) ? p.soundPack : null;
  const state = pack ? pack.state : 'missing';
  const why = pack ? cleanPluginText(pack.why, 200) : '';
  if (coming || state === 'getting') return { kind: 'getting', text: '' };
  if (p && p.revoked === true && state !== 'missing' && s.state !== 'update') {
    return { kind: 'withdrawn', text: 'Worship Rig no longer offers this version.', bad: true, remove: true };
  }
  const how = !p || s.state === 'update' ? 'install' : 'sounds';
  switch (state) {
    case 'ready': case 'waiting': case 'checking': return { kind: 'installed', text: 'Installed', remove: true };
    case 'old':
      return why ? { kind: 'installed', text: `Installed. The new version didn’t come: ${why}.`, bad: true, get: 'Try again', how, remove: true }
        : { kind: 'installed', text: 'Installed. A new version is out.', get: 'Update', how, remove: true };
    case 'changed':
      return { kind: 'changed', text: `The folder “${cleanPluginText(pack.name, 64)}” in My Samples isn’t as it came, so Worship Rig leaves it `
        + `alone. “Replace it” puts that folder in ${os('the Trash')}.`, replace: true, remove: true };
    default:
      return why ? { kind: 'failed', text: `It didn’t come: ${why}.`, bad: true, get: 'Try again', how }
        : { kind: 'get', text: '', get: 'Get', how };
  }
}

/** The bar's line: "Downloading: 30 MB of 113 MB", then the step without a number (2.14). */
export const packBarText = (got, total, step = 'downloading', atMost = false) => (step === 'checking' ? 'Unpacking and checking…'
  : step === 'installing' ? 'Installing…'
    : total > 0 ? `Downloading: ${sizeText(got)} of ${atMost ? 'at most ' : ''}${sizeText(total)}` : 'Downloading…');
