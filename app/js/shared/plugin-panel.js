// PANELS (Rig 2.2, plugin API 1.1; rigbuild/playnotes/PANEL.md): a plugin's panel items as the page draws them. Pure:
// no DOM, no store. The Mac app is the authority (native/apple/Sources/Shared/RigPluginPanel.swift checks and cleans
// every panel.set / panel.update before it reaches the page); the page checks and cleans again with the same rules
// before it draws (as plugin-text.js does for a toast), so a page that trusts nothing it is sent draws only these
// eight item types with plain text. Both run native/apple/tests/plugins/panel-vectors.json
// (test/unit/plugins/panel.test.mjs here, tests/plugins/panel.swift there).
import { cleanPluginText } from './plugin-text.js';

/** PANEL.md's numbers (RigPluginPanelRules in Swift). */
export const PANEL_LIMITS = Object.freeze({
  maxItems: 48, titleMax: 12, labelMax: 40, textMax: 200, optionLabelMax: 24, valueTextMax: 40, optionValueMax: 64,
  optionsMin: 2, optionsMax: 48, rowMax: 4,
  /** ≤ this many options draw as segmented buttons, more as a list (UI-26, views/v6/edit/choice.js SEG_MAX). */
  segMax: 5,
  /** PLUGCARD (2.6, API 1.5): items with `mini: true`, on the menu-bar popover's card. */
  miniMax: 4,
  /** A slider sends at most this many inputs a second while it moves (the last one always). */
  sliderPerSecond: 20,
});

const ID_RE = /^[a-z0-9_-]{1,32}$/;
/** The fields each type may have besides `type` and `id`. */
const FIELDS = Object.freeze({
  heading: ['text'], text: ['text', 'tone'], button: ['label', 'style', 'pressed', 'disabled'],
  toggle: ['label', 'value', 'disabled'], choice: ['label', 'options', 'value', 'disabled'],
  slider: ['label', 'min', 'max', 'step', 'value', 'valueText', 'disabled'], row: ['items'], status: ['text'],
  surround: [], // SURROUND (2.5, API 1.4): Rig's own switch; the plugin gives it nothing and gets no input from it
});
const REQUIRED = Object.freeze({
  heading: ['text'], text: ['text'], button: ['label'], toggle: ['label', 'value'], choice: ['options', 'value'],
  slider: ['label', 'min', 'max', 'value'], row: ['items'], status: ['text'], surround: [],
});
export const PANEL_TYPES = Object.freeze(Object.keys(FIELDS));
const MINI_TYPES = new Set(['text', 'button', 'toggle', 'choice', 'slider', 'status']);
const INPUT_TYPES = new Set(['button', 'toggle', 'choice', 'slider']);
// Swift's RigPluginText.isPlain: no control, bidi or invisible character (option values are refused, not cleaned)
const NOT_PLAIN = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029\\u061c\\u200b\\u200e\\u200f'
  + '\\u202a-\\u202e\\u2060-\\u2064\\u2066-\\u2069\\ufeff\\ufff9-\\ufffb\\u{E0000}-\\u{E007F}]', 'u');

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

class PanelError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
const bad = (m) => new PanelError('invalid', m);

function text(v, field, max, required) {
  if (typeof v !== 'string') throw bad(`${field} must be a string`);
  const t = cleanPluginText(v, max);
  if (required && !t) throw bad(`${field} is empty`);
  return t;
}

/** A choice option value: a string of 1-64 plain characters or a finite number; null when it is neither. */
export function optionValue(v) {
  if (typeof v === 'string' && v.length >= 1 && [...v].length <= PANEL_LIMITS.optionValueMax && !NOT_PLAIN.test(v)) {
    return v;
  }
  return num(v);
}
/** Same option value, by JSON type and value ("1" is not 1). */
export const sameValue = (a, b) => (typeof a === typeof b) && (typeof a === 'string' || num(a) !== null) && a === b;

/**
 * One item checked and cleaned (Swift's RigPluginPanelModel.clean).
 * @param {*} raw
 * @param {string} at  where, for the message
 * @param {boolean} [inRow]
 * @returns {object}
 */
function clean(raw, at, inRow = false) {
  if (!isObj(raw)) throw bad(`${at} must be an object`);
  const type = raw.type;
  if (typeof type !== 'string' || !has(FIELDS, type)) throw bad(`${at}.type is not an item type`);
  if (inRow && type !== 'button' && type !== 'toggle') throw bad(`${at}: a row holds buttons and toggles only`);
  for (const k of Object.keys(raw).sort()) {
    if (k === 'mini' && MINI_TYPES.has(type)) continue;
    if (k !== 'type' && k !== 'id' && !FIELDS[type].includes(k)) throw bad(`${at}: a ${type} has no field ${k}`);
  }
  for (const k of REQUIRED[type]) {
    if (!has(raw, k) || (raw[k] === null && k !== 'value')) throw bad(`${at}: a ${type} needs ${k}`);
  }
  const out = { type };
  if (has(raw, 'id')) {
    if (typeof raw.id !== 'string' || !ID_RE.test(raw.id)) throw bad(`${at}.id must be 1 to 32 of a-z, 0-9, _ and -`);
    out.id = raw.id;
  } else if (INPUT_TYPES.has(type)) {
    throw bad(`${at}: a ${type} needs an id (it sends input)`);
  }
  for (const k of ['disabled', 'pressed', 'mini']) {
    if (!has(raw, k)) continue;
    if (typeof raw[k] !== 'boolean') throw bad(`${at}.${k} must be true or false`);
    out[k] = raw[k];
  }
  const L = PANEL_LIMITS;
  switch (type) {
    case 'heading':
    case 'status':
      out.text = text(raw.text, `${at}.text`, L.textMax, true);
      break;
    case 'text':
      out.text = text(raw.text, `${at}.text`, L.textMax, true);
      if (has(raw, 'tone')) {
        if (!['plain', 'muted', 'warn'].includes(raw.tone)) throw bad(`${at}.tone must be plain, muted or warn`);
        out.tone = raw.tone;
      }
      break;
    case 'button':
      out.label = text(raw.label, `${at}.label`, L.labelMax, true);
      if (has(raw, 'style')) {
        if (!['primary', 'plain'].includes(raw.style)) throw bad(`${at}.style must be primary or plain`);
        out.style = raw.style;
      }
      break;
    case 'toggle':
      out.label = text(raw.label, `${at}.label`, L.labelMax, true);
      if (typeof raw.value !== 'boolean') throw bad(`${at}.value must be true or false`);
      out.value = raw.value;
      break;
    case 'choice': {
      if (has(raw, 'label')) out.label = text(raw.label, `${at}.label`, L.labelMax, false);
      const opts = raw.options;
      if (!Array.isArray(opts) || opts.length < L.optionsMin || opts.length > L.optionsMax) {
        throw bad(`${at}.options must be a list of 2 to ${L.optionsMax} options`);
      }
      out.options = [];
      opts.forEach((o, i) => {
        const f = `${at}.options[${i}]`;
        if (!isObj(o)) throw bad(`${f} must be {value, label}`);
        for (const k of Object.keys(o)) if (k !== 'value' && k !== 'label') throw bad(`${f} has no field ${k}`);
        const v = optionValue(o.value);
        if (v === null) throw bad(`${f}.value must be a string of 1 to 64 characters or a number`);
        if (out.options.some((x) => sameValue(x.value, v))) throw bad(`${f}.value is listed twice`);
        out.options.push({ value: v, label: text(o.label, `${f}.label`, L.optionLabelMax, true) });
      });
      if (raw.value === null || raw.value === undefined) out.value = null;
      else {
        const m = out.options.find((x) => sameValue(x.value, raw.value));
        if (!m) throw bad(`${at}.value is not one of its options`);
        out.value = m.value;
      }
      break;
    }
    case 'slider': {
      out.label = text(raw.label, `${at}.label`, L.labelMax, true);
      const lo = num(raw.min);
      const hi = num(raw.max);
      if (lo === null || hi === null || !(lo < hi)) throw bad(`${at}: min and max must be numbers with min < max`);
      out.min = lo;
      out.max = hi;
      if (has(raw, 'step')) {
        const st = num(raw.step);
        if (st === null || !(st > 0)) throw bad(`${at}.step must be > 0`);
        out.step = st;
      }
      const v = num(raw.value);
      if (v === null) throw bad(`${at}.value must be a number`);
      out.value = Math.min(hi, Math.max(lo, v));
      if (has(raw, 'valueText')) out.valueText = text(raw.valueText, `${at}.valueText`, L.valueTextMax, false);
      break;
    }
    case 'row': {
      const m = raw.items;
      if (!Array.isArray(m) || !m.length || m.length > L.rowMax) {
        throw bad(`${at}.items must be a list of 1 to 4 buttons or toggles`);
      }
      out.items = m.map((x, i) => clean(x, `${at}.items[${i}]`, true));
      break;
    }
    default:
      break;
  }
  return out;
}

/** Every item, rows' members included, in order. */
export const flatItems = (items) => (Array.isArray(items) ? items : [])
  .flatMap((it) => [it, ...(Array.isArray(it?.items) ? it.items : [])]);

const tooManyMini = (items) => flatItems(items).filter((it) => it.mini === true).length > PANEL_LIMITS.miniMax;
const MINI_WORDS = `at most ${PANEL_LIMITS.miniMax} items may have mini`;

/**
 * panel.set's items checked and cleaned, all or nothing.
 * @param {*} items
 * @returns {{ok:true, items:object[]}|{ok:false, code:string, message:string}}
 */
export function checkPanelItems(items) {
  if (!Array.isArray(items)) return { ok: false, code: 'invalid', message: 'items must be a list' };
  const n = items.reduce((a, x) => a + 1 + (isObj(x) && Array.isArray(x.items) ? x.items.length : 0), 0);
  if (n > PANEL_LIMITS.maxItems) {
    return { ok: false, code: 'too-large', message: `a panel has at most 48 items (rows' too): ${n}` };
  }
  try {
    const out = items.map((x, i) => clean(x, `items[${i}]`));
    const seen = new Set();
    for (const it of flatItems(out)) {
      if (!it.id) continue;
      if (seen.has(it.id)) return { ok: false, code: 'invalid', message: `id ${it.id} is used twice` };
      seen.add(it.id);
    }
    if (tooManyMini(out)) return { ok: false, code: 'invalid', message: MINI_WORDS };
    return { ok: true, items: out };
  } catch (e) {
    return { ok: false, code: e.code || 'invalid', message: e.message };
  }
}

/**
 * `items` with item `id` changed by `props` (panel.update), or why not. `items` is not changed.
 * @param {object[]} items  cleaned items
 * @param {string} id
 * @param {object} props
 * @returns {{ok:true, items:object[], item:object}|{ok:false, code:string, message:string}}
 */
export function updatePanelItem(items, id, props) {
  const no = (message) => ({ ok: false, code: 'invalid', message });
  if (!Array.isArray(items)) return no('send panel.set first');
  if (typeof id !== 'string') return no('id must be a string');
  if (!isObj(props)) return no('props must be an object');
  for (const k of ['type', 'id', 'items']) if (has(props, k)) return no(`panel.update can't change ${k}`);
  const list = items.map((x) => ({ ...x }));
  for (let i = 0; i < list.length; i += 1) {
    const members = Array.isArray(list[i].items) ? list[i].items : null;
    const j = members ? members.findIndex((m) => m.id === id) : -1;
    if (list[i].id !== id && j < 0) continue;
    const inRow = j >= 0;
    const old = inRow ? members[j] : list[i];
    try {
      const merged = { ...old, ...props };
      const cleaned = clean(merged, id, inRow);
      if (inRow) list[i].items = members.map((m, k) => (k === j ? cleaned : m));
      else list[i] = cleaned;
      return tooManyMini(list) ? no(MINI_WORDS) : { ok: true, items: list, item: cleaned };
    } catch (e) {
      return no(e.message);
    }
  }
  return no(`no item has id ${cleanPluginText(id, 32)}`);
}

/**
 * The page's own input on item `id`: panel.input's data and the items with the value drawn, or null when the item
 * doesn't take it (gone, disabled, a value it can't have). Swift's RigPluginPanelModel.input.
 * @param {object[]} items
 * @param {string} id
 * @param {*} [value]
 * @returns {{data:object, items:object[]}|null}
 */
export function acceptPanelInput(items, id, value) {
  if (!Array.isArray(items)) return null;
  const take = (it) => {
    if (!it || it.disabled === true || it.id !== id) return null;
    switch (it.type) {
      case 'button': return [{ id }, it];
      case 'toggle':
        return typeof value === 'boolean' ? [{ id, value }, { ...it, value }] : null;
      case 'choice': {
        const m = (it.options || []).find((o) => sameValue(o.value, value));
        return m ? [{ id, value: m.value }, { ...it, value: m.value }] : null;
      }
      case 'slider': {
        const v = num(value);
        if (v === null) return null;
        // REAL22: a step's arithmetic leaves 1.4500000000000002 (then stored, and shown in Settings): 12 digits
        const x = Number(Math.min(it.max, Math.max(it.min, v)).toPrecision(12));
        return [{ id, value: x }, { ...it, value: x }];
      }
      default: return null;
    }
  };
  for (let i = 0; i < items.length; i += 1) {
    const it = items[i];
    let r = take(it);
    if (r) return { data: r[0], items: items.map((x, k) => (k === i ? r[1] : x)) };
    if (Array.isArray(it?.items)) {
      for (let j = 0; j < it.items.length; j += 1) {
        r = take(it.items[j]);
        if (r) {
          const row = { ...it, items: it.items.map((m, k) => (k === j ? r[1] : m)) };
          return { data: r[0], items: items.map((x, k) => (k === i ? row : x)) };
        }
      }
    }
  }
  return null;
}

/** The sidebar module id of a plugin's panel (sidebar.js treats every `plugin:` id as a late module). */
export const panelModuleId = (pluginId) => `plugin:${pluginId}`;
/** `plugin:<id>` → the plugin id, or null. */
export const panelPluginId = (moduleId) => (typeof moduleId === 'string' && moduleId.startsWith('plugin:')
  ? moduleId.slice(7) : null);
/** A sidebar module id that is a plugin's panel (any plugin's: the layout keeps their places while they are away). */
export const PANEL_MODULE_RE = /^plugin:[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

/**
 * One entry of the Mac's tab list (RigPluginPanels.list), cleaned; null when it isn't one.
 * @param {*} t
 * @returns {{id:string, title:string, name:string, state:'running'|'starting'|'stopped', canStart:boolean,
 *   why:string}|null}
 */
export function cleanPanelTab(t) {
  if (!isObj(t) || typeof t.id !== 'string' || !PANEL_MODULE_RE.test(panelModuleId(t.id)) || t.id.length > 64) {
    return null;
  }
  const title = cleanPluginText(t.title, PANEL_LIMITS.titleMax);
  if (!title) return null;
  return {
    id: t.id, title, name: cleanPluginText(t.name, 64) || title,
    state: ['running', 'starting'].includes(t.state) ? t.state : 'stopped',
    canStart: t.canStart === true, why: cleanPluginText(t.why, 120),
    window: cleanPluginText(t.window, 24), // WINDOW (API 1.2): its own window's title, '' without one
  };
}
