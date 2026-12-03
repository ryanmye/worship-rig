// Lane PL2: the manifest vectors' `set` / `del` (native/apple/tests/plugins/manifest-vectors.json), as main.swift's
// setPath applies them, with own properties only (a key named __proto__ is a key: PL1 review S1).

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const put = (o, k, v) => Object.defineProperty(o, k,
  { value: v, enumerable: true, writable: true, configurable: true });
const clone = (v) => JSON.parse(JSON.stringify(v));

function setPath(obj, keys, value, del) {
  const [head, ...rest] = keys;
  if (Array.isArray(obj) && /^\d+$/.test(head)) {
    const i = Number(head);
    const list = obj.slice();
    if (!rest.length && del) list.splice(i, 1);
    else list[i] = rest.length ? setPath(list[i] ?? {}, rest, value, del) : value;
    return list;
  }
  const d = isObj(obj) ? { ...obj } : {};
  for (const k of Object.getOwnPropertyNames(isObj(obj) ? obj : {})) put(d, k, obj[k]);
  if (!rest.length) {
    if (del) delete d[head];
    else put(d, head, isObj(value) ? copyOwn(value) : value);
  } else {
    put(d, head, setPath(Object.hasOwn(d, head) ? d[head] : {}, rest, value, del));
  }
  return d;
}

function copyOwn(v) {
  if (Array.isArray(v)) return v.map(copyOwn);
  if (!isObj(v)) return v;
  const o = {};
  for (const k of Object.keys(v)) put(o, k, copyOwn(v[k]));
  return o;
}

/**
 * One vector's document: its base with `set` (sorted by path, as main.swift) then `del` applied.
 * @param {object} base
 * @param {{set?:object, del?:Array<string>}} c
 * @returns {object}
 */
export function applyCase(base, c) {
  let m = clone(base);
  const set = c.set || {};
  for (const k of Object.keys(set).sort()) m = setPath(m, k.split('.'), copyOwn(set[k]), false);
  for (const k of c.del || []) m = setPath(m, k.split('.'), undefined, true);
  return m;
}
