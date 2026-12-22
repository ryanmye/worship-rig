// SetFlow 1.1: a fake of Rig's side of the API 1.1 panel (PANEL.md, written from the spec; Rig's own code is in the
// Worship Rig repository) and of settings.set. checkPanelCall is PANEL.md's item rules as a checker: the fake host
// uses it for every panel.set / panel.update / settings.set the plugin sends (FakeHost's checkCall), so a test fails
// on any call Rig would refuse.
//
// What it checks (PANEL.md "Methods" and "Items"): up to 48 items, rows' buttons counted; each type's own fields and
// nothing else; ids of 1–32 [a-z0-9_-], unique in the whole panel, required on anything that sends input; required
// strings not empty; tones and styles from their lists; a row holds 1–4 buttons or toggles; panel.update only after a
// panel.set, for a known id, never type/id/items, and the item still valid after it.
// Rig cuts long strings with "…" rather than refusing them; `lint` (on by default here) also fails a string past
// Rig's caps, so nothing the plugin shows is ever cut.

export const MAX_ITEMS = 48;
export const CAPS = { label: 40, text: 200, optionLabel: 24, valueText: 40 };
const ID = /^[a-z0-9_-]{1,32}$/;
const TONES = ['plain', 'muted', 'warn'];
const STYLES = ['primary', 'plain'];
const FIELDS = {
  heading: ['text'],
  text: ['text', 'tone'],
  button: ['label', 'style', 'pressed', 'disabled'],
  toggle: ['label', 'value', 'disabled'],
  choice: ['label', 'options', 'value', 'disabled'],
  slider: ['label', 'min', 'max', 'step', 'value', 'valueText', 'disabled'],
  row: ['items'],
  status: ['text'],
};
const INPUT = new Set(['button', 'toggle', 'choice', 'slider']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => typeof v === 'string' && v.trim().length > 0;
const num = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * The errors of one item (and, for a row, its buttons). `ids` collects ids for the uniqueness check.
 * @returns {string[]}
 */
export function checkItem(item, at, ids, { lint = true, inRow = false } = {}) {
  const e = [];
  const bad = (why) => e.push(`${at}: ${why}`);
  if (!isObj(item)) return [`${at}: not an object`];
  const f = FIELDS[item.type];
  if (!f) return [`${at}: unknown type ${JSON.stringify(item.type)}`];
  for (const k of Object.keys(item)) if (k !== 'type' && k !== 'id' && !f.includes(k)) bad(`${item.type} has no ${k}`);
  if (item.id !== undefined) {
    if (typeof item.id !== 'string' || !ID.test(item.id)) bad(`id ${JSON.stringify(item.id)}`);
    else if (ids.has(item.id)) bad(`id ${item.id} twice`);
    else ids.add(item.id);
  } else if (INPUT.has(item.type)) bad(`${item.type} needs an id`);
  const cap = (k, max) => {
    if (lint && typeof item[k] === 'string' && item[k].length > max) bad(`${k} over ${max} (Rig would cut it)`);
  };
  const bool = (k, req) => {
    if (item[k] === undefined ? req : typeof item[k] !== 'boolean') bad(`${k} must be true or false`);
  };
  switch (item.type) {
    case 'heading':
    case 'status':
      if (!str(item.text)) bad('text required');
      cap('text', CAPS.text);
      break;
    case 'text':
      if (!str(item.text)) bad('text required');
      if (item.tone !== undefined && !TONES.includes(item.tone)) bad(`tone ${item.tone}`);
      cap('text', CAPS.text);
      break;
    case 'button':
      if (!str(item.label)) bad('label required');
      if (item.style !== undefined && !STYLES.includes(item.style)) bad(`style ${item.style}`);
      bool('pressed', false);
      bool('disabled', false);
      cap('label', CAPS.label);
      break;
    case 'toggle':
      if (!str(item.label)) bad('label required');
      bool('value', true);
      bool('disabled', false);
      cap('label', CAPS.label);
      break;
    case 'choice': {
      if (item.label !== undefined && typeof item.label !== 'string') bad('label');
      const o = item.options;
      if (!Array.isArray(o) || o.length < 2 || o.length > 24) bad('options: 2 to 24');
      else {
        const vals = new Set();
        for (const x of o) {
          if (!isObj(x) || !str(x.label) || !(num(x.value) || (typeof x.value === 'string' && x.value.length >= 1
            && x.value.length <= 64)) || vals.has(x.value)) bad('an option');
          else vals.add(x.value);
        }
        if (item.value !== null && !vals.has(item.value)) bad('value is not an option');
      }
      bool('disabled', false);
      break;
    }
    case 'slider':
      if (!str(item.label)) bad('label required');
      if (!num(item.min) || !num(item.max) || item.min >= item.max) bad('min < max');
      if (item.step !== undefined && !(num(item.step) && item.step > 0)) bad('step > 0');
      if (!num(item.value)) bad('value');
      bool('disabled', false);
      break;
    case 'row':
      if (inRow) bad('a row in a row');
      if (!Array.isArray(item.items) || item.items.length < 1 || item.items.length > 4) bad('items: 1 to 4');
      else {
        item.items.forEach((x, i) => {
          if (!isObj(x) || !['button', 'toggle'].includes(x.type)) {
            e.push(`${at}.items[${i}]: buttons and toggles only`);
            return;
          }
          e.push(...checkItem(x, `${at}.items[${i}]`, ids, { lint, inRow: true }));
        });
      }
      break;
    default:
  }
  return e;
}

/** All items, rows' contents counted (PANEL.md: nesting counts toward 48). */
export const countItems = (items) => items.reduce((n, i) => n + 1 + (isObj(i) && Array.isArray(i.items)
  ? i.items.length : 0), 0);

/**
 * The errors of a whole panel.set's items (empty = Rig takes it).
 * @returns {string[]}
 */
export function checkItems(items, o) {
  if (!Array.isArray(items)) return ['items: a list'];
  if (countItems(items) > MAX_ITEMS) return [`too-large: ${countItems(items)} items`];
  const ids = new Set();
  return items.flatMap((x, i) => checkItem(x, `items[${i}]`, ids, o));
}

const flat = (items) => items.flatMap((i) => (i.type === 'row' ? [i, ...i.items] : [i]));

/**
 * A fake Rig panel and settings store behind FakeHost.
 * @param {{settingsSet?: 'ok'|'unknown-method'|'no-permission', lint?: boolean}} [o]
 */
export function fakePanel({ settingsSet = 'ok', lint = true } = {}) {
  let host = null;
  let plugin = null;
  const p = {
    items: null, // what Rig draws (null: no panel.set yet this run)
    calls: [], // {method, args, at}
    settingsSet,
    /** The checker FakeHost runs on every call: errors for the three API 1.1 methods, null for the rest. */
    checkCall(m) {
      const a = m.args;
      if (m.method === 'panel.set') {
        if (!isObj(a) || Object.keys(a).some((k) => k !== 'items')) return ['panel.set takes {items}'];
        return checkItems(a.items, { lint });
      }
      if (m.method === 'panel.update') {
        if (!isObj(a) || !ID.test(a.id) || !isObj(a.props) || Object.keys(a).length !== 2) {
          return ['panel.update takes {id, props}'];
        }
        if (['type', 'id', 'items'].some((k) => k in a.props)) return ['props may not change type, id or items'];
        if (!p.items) return ['panel.update before panel.set'];
        const was = flat(p.items).find((i) => i.id === a.id);
        if (!was) return [`unknown id ${a.id}`];
        return checkItem({ ...was, ...a.props }, a.id, new Set(), { lint, inRow: true });
      }
      if (m.method === 'settings.set') {
        return isObj(a) && isObj(a.values) && Object.keys(a).length === 1 ? [] : ['settings.set takes {values}'];
      }
      return null;
    },
    methods: {
      'panel.set': (a) => {
        p.calls.push({ method: 'panel.set', args: a, at: Date.now() });
        const errs = checkItems(a.items, { lint: false });
        if (errs.length) throw Object.assign(new Error(errs[0]), { code: errs[0].startsWith('too-large') ? 'too-large'
          : 'invalid' });
        p.items = structuredClone(a.items);
        return null;
      },
      'panel.update': (a) => {
        p.calls.push({ method: 'panel.update', args: a, at: Date.now() });
        const item = p.items && flat(p.items).find((i) => i.id === a.id);
        if (!item) throw Object.assign(new Error('unknown id'), { code: 'invalid' });
        Object.assign(item, structuredClone(a.props));
        return null;
      },
      'settings.set': (a) => {
        p.calls.push({ method: 'settings.set', args: a, at: Date.now() });
        if (p.settingsSet !== 'ok') throw Object.assign(new Error('no'), { code: p.settingsSet });
        // Rig stores them and sends settings.changed with the whole object
        const data = { ...plugin.settings, ...a.values };
        setImmediate(() => host.send({ t: 'event', name: 'settings.changed', data }));
        return null;
      },
    },
    attach(h, pl) {
      host = h;
      plugin = pl;
    },
    /** The user works a panel control: Rig draws the change at once (a toggle flips) and sends panel.input. */
    input(id, value) {
      const item = p.items && flat(p.items).find((i) => i.id === id);
      if (item && value !== undefined) item.value = value;
      host.send({ t: 'event', name: 'panel.input', data: value === undefined ? { id } : { id, value } });
    },
    shown(shown) {
      host.send({ t: 'event', name: 'panel.shown', data: { shown } });
    },
    /** An item Rig draws now, by id. */
    get: (id) => p.items && flat(p.items).find((i) => i.id === id),
    count: (method) => p.calls.filter((c) => c.method === method).length,
  };
  return p;
}
