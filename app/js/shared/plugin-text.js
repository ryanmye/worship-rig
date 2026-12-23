// Plugin display text (PL1 api.md §4.3 plainText; PL1 reviews N8, R2-N2). Pure: no DOM. Lane PL2 wrote these in
// plugin-actions.js for the "Changed by <plugin>" toast; lane PL4 moved them here so Settings › Plugins (its list,
// permission sheet, form and logs) cleans plugin text the same way. plugin-actions.js re-exports them.

const NAME_MAX = 64;
/** Bidi controls, invisible characters, interlinear annotation, tag characters, lone surrogates (R2-N2). */
const HIDDEN = new RegExp('[\\u061c\\u200b\\u200e\\u200f\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff'
  + '\\ufff9-\\ufffb\\u{E0000}-\\u{E007F}\\p{Cs}]', 'gu');

/**
 * Display text from a plugin (PL1 reviews N8, R2-N2; Swift checked it already: again here, as the toast is drawn here).
 * Controls and line separators become one space; bidi controls, invisible characters (U+200B, U+2060-2064, U+FEFF),
 * interlinear annotation, tag characters and lone surrogates go; a combining mark past the 4th in a row goes. ZWJ and
 * ZWNJ stay (emoji sequences, some scripts).
 * @param {*} s
 * @param {number} max characters
 * @returns {string}
 */
export function cleanPluginText(s, max) {
  const t = String(typeof s === 'string' ? s : '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(HIDDEN, '')
    .replace(/(\p{M}{4})\p{M}+/gu, '$1')
    .replace(/ {2,}/g, ' ')
    .trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/**
 * Display text for a plugin's name: cleanPluginText, at most 64 characters, 'a plugin' when nothing is left.
 * @param {*} s
 * @returns {string}
 */
export function cleanPluginName(s) {
  return cleanPluginText(s, NAME_MAX) || 'a plugin';
}

/**
 * PLUGAUTO (2.6): the one notice after a plugin updated by itself.
 * @param {*} name
 * @param {*} version
 * @param {{added?:number, gone?:string[]}} [controls] LAST28: new names for MIDI Learn and pedals, and the labels of the ones the
 *   user had taught that it no longer has
 * @returns {string}
 */
export function updatedText(name, version, { added = 0, gone = [] } = {}) {
  const out = [`${cleanPluginName(name)} updated to version ${cleanPluginText(version, 32)}.`];
  if (added > 0) out.push(`${added} new control${added === 1 ? '' : 's'} for MIDI Learn and pedals.`);
  const names = gone.map((x) => `“${cleanPluginText(x, 64)}”`);
  if (names.length === 1) out.push(`${names[0]} is gone: its pedal or key is free again.`);
  else if (names.length) {
    out.push(`${names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
      : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`} are gone: their pedals or keys are free again.`);
  }
  return out.join(' ');
}
