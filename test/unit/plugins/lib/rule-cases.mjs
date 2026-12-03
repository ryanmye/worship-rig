// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// Generates, for a valid document, one invalid variant per schema rule that the document exercises. A "rule" is a
// failable keyword as listed by schema-lite's listRules (one per required property). The valid document is the valid
// case for every rule on its path; each variant is that rule's invalid case. Tests then check that every rule in the
// schema got a case (coverage) and that each variant fails on exactly the rule it targets (among any others).

import { resolvePointer, CONSTRAINTS } from '../../../../tools/plugins/schema-lite.mjs';

const TYPE_CANDIDATES = ['\u0000', 7, 1.5, true, null, [], {}];
const ANY_CANDIDATES = ['\u0000', 1.5, true, null, [], {}, 7];

function typeMatches(v, t) {
  if (t === 'integer') return Number.isInteger(v);
  if (t === 'number') return typeof v === 'number';
  if (t === 'null') return v === null;
  if (t === 'array') return Array.isArray(v);
  if (t === 'object') return v !== null && typeof v === 'object' && !Array.isArray(v);
  return typeof v === t;
}

function esc(token) {
  return String(token).replace(/~/g, '~0').replace(/\//g, '~1');
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * @param {object} schema the root schema
 * @param {Function} validate compile(schema), with matchesAt
 * @param {any} doc a valid document
 * @param {string} [entry] the JSON pointer the document is checked against (compile's `entry`)
 * @returns {Array<{rule: string, doc: any}>}
 */
export function ruleCases(schema, validate, doc, entry = '#') {
  const cases = [];
  const add = (rule, mutated) => cases.push({ rule, doc: mutated });
  const SKIP = Symbol('skip');

  const visit = (node, ptr, inst, set) => {
    if (typeof node === 'boolean') return;
    if (Object.hasOwn(node, '$ref')) visit(resolvePointer(schema, node.$ref), node.$ref, inst, set);

    for (const k of CONSTRAINTS) {
      if (!Object.hasOwn(node, k)) continue;
      try {
        mutate(k);
      } catch (e) {
        if (e !== SKIP) throw e;
      }
    }
    function mutate(k) {
      const rule = `${ptr}/${k}`;
      switch (k) {
        case 'type': {
          const ts = Array.isArray(node.type) ? node.type : [node.type];
          add(rule, set(TYPE_CANDIDATES.find((c) => !ts.some((t) => typeMatches(c, t)))));
          break;
        }
        case 'enum': add(rule, set('\u0000')); break;
        case 'const': {
          const c = node.const;
          add(rule, set(c === true ? false : c === false ? true : typeof c === 'number' ? c + 1 : `${c}\u0000`));
          break;
        }
        case 'pattern': if (typeof inst === 'string') add(rule, set('\u0000')); break;
        case 'minLength': if (typeof inst === 'string' && node.minLength > 0) add(rule, set('')); break;
        case 'maxLength': if (typeof inst === 'string') add(rule, set('a'.repeat(node.maxLength + 1))); break;
        case 'minimum': if (typeof inst === 'number') add(rule, set(node.minimum - 1)); break;
        case 'maximum': if (typeof inst === 'number') add(rule, set(node.maximum + 1)); break;
        case 'exclusiveMinimum': if (typeof inst === 'number') add(rule, set(node.exclusiveMinimum)); break;
        case 'minItems': if (Array.isArray(inst) && node.minItems > 0) add(rule, set([])); break;
        case 'maxItems': {
          if (!Array.isArray(inst) || !inst.length) break;
          add(rule, set(Array.from({ length: node.maxItems + 1 }, () => inst[0])));
          break;
        }
        case 'uniqueItems': if (Array.isArray(inst) && inst.length) add(rule, set([inst[0], inst[0]])); break;
        case 'minProperties': if (isObject(inst)) add(rule, set({})); break;
        case 'maxProperties': {
          if (!isObject(inst)) break;
          const o = {};
          for (let i = 0; i <= node.maxProperties; i++) o[`k${i}`] = 1;
          add(rule, set(o));
          break;
        }
        case 'required': {
          if (!isObject(inst)) break;
          for (const r of node.required) {
            if (!Object.hasOwn(inst, r)) continue;
            const { [r]: _gone, ...rest } = inst;
            add(`${ptr}/required/${esc(r)}`, set(rest));
          }
          break;
        }
        case 'dependentRequired': {
          if (!isObject(inst)) break;
          for (const [key, needs] of Object.entries(node.dependentRequired)) {
            if (!Object.hasOwn(inst, key)) continue;
            const rest = { ...inst };
            for (const n of needs) delete rest[n];
            add(`${ptr}/dependentRequired/${esc(key)}`, set(rest));
          }
          break;
        }
        case 'anyOf':
        case 'oneOf': {
          const c = ANY_CANDIDATES.find((v) => !node[k].some((_, i) => validate.matchesAt(`${ptr}/${k}/${i}`, v)));
          if (c !== undefined) add(rule, set(c));
          break;
        }
        case 'not': break; // unused by the plugin schemas; schema-lite's own tests cover it
        default: break;
      }
    }

    if (isObject(inst)) {
      const props = node.properties || {};
      if (node.additionalProperties === false) add(`${ptr}/additionalProperties`, set({ ...inst, '\u0000extra': 1 }));
      for (const [name, sub] of Object.entries(props)) {
        const childPtr = `${ptr}/properties/${esc(name)}`;
        if (sub === false) {
          add(childPtr, set({ ...inst, [name]: 1 }));
          continue;
        }
        if (Object.hasOwn(inst, name)) visit(sub, childPtr, inst[name], (nv) => set({ ...inst, [name]: nv }));
      }
      for (const name of Object.keys(inst)) {
        if (Object.hasOwn(props, name)) continue;
        if (isObject(node.additionalProperties)) {
          visit(node.additionalProperties, `${ptr}/additionalProperties`, inst[name],
            (nv) => set({ ...inst, [name]: nv }));
        }
      }
      if (Object.hasOwn(node, 'propertyNames')) {
        const name = Object.keys(inst)[0];
        if (name !== undefined) {
          visit(node.propertyNames, `${ptr}/propertyNames`, name, (nk) => {
            if (typeof nk !== 'string') throw SKIP; // a property name can only be a string: not a case
            const o = {};
            for (const [k2, v2] of Object.entries(inst)) o[k2 === name ? nk : k2] = v2;
            return set(o);
          });
        }
      }
    }
    if (Array.isArray(inst) && Object.hasOwn(node, 'items')) {
      inst.forEach((item, i) => visit(node.items, `${ptr}/items`, item,
        (nv) => set(inst.map((x, j) => (j === i ? nv : x)))));
    }
    if (Array.isArray(node.allOf)) node.allOf.forEach((sub, i) => visit(sub, `${ptr}/allOf/${i}`, inst, set));
    for (const k of ['anyOf', 'oneOf']) {
      if (!Array.isArray(node[k])) continue;
      node[k].forEach((sub, i) => {
        if (validate.matchesAt(`${ptr}/${k}/${i}`, inst)) visit(sub, `${ptr}/${k}/${i}`, inst, set);
      });
    }
    if (Object.hasOwn(node, 'if')) {
      if (validate.matchesAt(`${ptr}/if`, inst)) {
        if (Object.hasOwn(node, 'then')) visit(node.then, `${ptr}/then`, inst, set);
      } else if (Object.hasOwn(node, 'else')) {
        visit(node.else, `${ptr}/else`, inst, set);
      }
    }
  };

  visit(resolvePointer(schema, entry), entry, doc, (v) => v);
  return cases;
}
