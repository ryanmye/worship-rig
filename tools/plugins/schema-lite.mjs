// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Ryan Ye
//
// A small JSON Schema 2020-12 validator for the subset the Worship Rig plugin schemas use. Zero dependencies, by the
// repo's rule: no JSON-schema library. A schema that uses a keyword outside the subset is refused at compile time, so
// the schemas can never silently rely on something this file ignores.
//
// Supported: boolean schemas; $ref to a local JSON pointer ("#" or "#/..."); type (string or array; "integer"
// included); enum; const; pattern; minLength; maxLength; minimum; maximum; exclusiveMinimum; minItems; maxItems;
// uniqueItems; items (a single schema); properties; required; additionalProperties (boolean or schema);
// propertyNames; minProperties; maxProperties; dependentRequired; allOf; anyOf; oneOf; not; if/then/else.
// Annotations that are allowed and ignored: $schema, $id, $comment, $defs, title, description, default, examples.

/** Keywords this validator applies. */
export const APPLIED = Object.freeze([
  '$ref', 'type', 'enum', 'const', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum',
  'minItems', 'maxItems', 'uniqueItems', 'items', 'properties', 'required', 'additionalProperties', 'propertyNames',
  'minProperties', 'maxProperties', 'dependentRequired', 'allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else',
]);
/** Keywords allowed and ignored. */
export const ANNOTATIONS = Object.freeze(['$schema', '$id', '$comment', '$defs', 'title', 'description', 'default',
  'examples']);
/** Keywords that can fail on their own (the "rules" the tests must each break once). */
export const CONSTRAINTS = Object.freeze(['type', 'enum', 'const', 'pattern', 'minLength', 'maxLength', 'minimum',
  'maximum', 'exclusiveMinimum', 'minItems', 'maxItems', 'uniqueItems', 'required', 'minProperties', 'maxProperties',
  'dependentRequired', 'not', 'anyOf', 'oneOf']);

const TYPES = ['null', 'boolean', 'object', 'array', 'number', 'integer', 'string'];
const KNOWN = new Set([...APPLIED, ...ANNOTATIONS]);

function esc(token) {
  return String(token).replace(/~/g, '~0').replace(/\//g, '~1');
}

/** Own properties only: an inherited name such as "constructor" or "__proto__" never counts (review S1). */
function has(o, k) {
  return o !== null && typeof o === 'object' && Object.hasOwn(o, k);
}

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isFinite(v) ? 'number' : 'invalid';
  return typeof v;
}

function hasType(v, t) {
  if (t === 'integer') return Number.isInteger(v);
  return typeOf(v) === t;
}

/** Canonical JSON (sorted keys), used for deep equality. */
function canon(v) {
  if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}

function equal(a, b) {
  return canon(a) === canon(b);
}

function resolvePointer(root, ref) {
  if (ref === '#') return root;
  if (!ref.startsWith('#/')) throw new Error(`unsupported $ref ${ref}: only local "#/..." pointers`);
  let node = root;
  for (const raw of ref.slice(2).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (node === null || typeof node !== 'object' || !has(node, key)) throw new Error(`unresolved $ref ${ref}`);
    node = node[key];
  }
  return node;
}

/** Walk every subschema, calling fn(schema, pointer, insideCondition), where a condition is an "if" or a "not". */
export function walkSchema(root, fn) {
  const visit = (s, ptr, inIf) => {
    fn(s, ptr, inIf);
    if (s === null || typeof s !== 'object') return;
    for (const k of ['items', 'additionalProperties', 'propertyNames', 'then', 'else']) {
      if (!has(s, k)) continue;
      // additionalProperties: false is reported as its own keyword, not as a false subschema
      if (k === 'additionalProperties' && typeof s[k] === 'boolean') continue;
      visit(s[k], `${ptr}/${k}`, inIf);
    }
    // the insides of "if" and "not" are conditions: they never report their own errors
    if (has(s, 'if')) visit(s.if, `${ptr}/if`, true);
    if (has(s, 'not')) visit(s.not, `${ptr}/not`, true);
    for (const k of ['properties', '$defs']) {
      if (s[k] && typeof s[k] === 'object') {
        for (const [name, sub] of Object.entries(s[k])) visit(sub, `${ptr}/${k}/${esc(name)}`, inIf);
      }
    }
    for (const k of ['allOf', 'anyOf', 'oneOf']) {
      if (Array.isArray(s[k])) s[k].forEach((sub, i) => visit(sub, `${ptr}/${k}/${i}`, inIf));
    }
  };
  visit(root, '#', false);
}

function checkKeywords(root) {
  walkSchema(root, (s, ptr) => {
    if (typeof s === 'boolean') return;
    if (s === null || typeof s !== 'object' || Array.isArray(s)) throw new Error(`schema at ${ptr} is not an object`);
    for (const k of Object.keys(s)) {
      if (!KNOWN.has(k)) throw new Error(`unsupported keyword "${k}" at ${ptr}`);
    }
    if (has(s, '$ref')) resolvePointer(root, s.$ref);
    if (has(s, 'type')) {
      const ts = Array.isArray(s.type) ? s.type : [s.type];
      for (const t of ts) if (!TYPES.includes(t)) throw new Error(`unknown type "${t}" at ${ptr}`);
    }
    if (has(s, 'pattern')) new RegExp(s.pattern, 'u'); // throws on a bad pattern
    if (has(s, 'items') && Array.isArray(s.items)) throw new Error(`tuple "items" is not supported (${ptr})`);
  });
}

/**
 * Compile a schema into a validator.
 * @param {object|boolean} schema a JSON Schema using only the supported subset
 * @param {{entry?: string}} [opts] validate against the subschema at this JSON pointer (e.g. "#/$defs/fromPlugin")
 * @returns {(value: any) => {valid: boolean, errors: Array<{instancePath: string, schemaPath: string,
 *   keyword: string, message: string, causes?: object[]}>}}
 */
export function compile(schema, { entry = '#' } = {}) {
  checkKeywords(schema);
  const root = resolvePointer(schema, entry);
  const regexes = new Map();
  const re = (p) => {
    if (!regexes.has(p)) regexes.set(p, new RegExp(p, 'u'));
    return regexes.get(p);
  };

  function run(s, sp, v, ip, errs) {
    if (s === true) return true;
    if (s === false) {
      errs.push({ instancePath: ip, schemaPath: sp, keyword: 'false', message: 'is not allowed here' });
      return false;
    }
    const start = errs.length;
    const fail = (keyword, message, extra) => {
      errs.push({ instancePath: ip, schemaPath: `${sp}/${keyword}`, keyword, message, ...extra });
    };

    if (has(s, '$ref')) run(resolvePointer(schema, s.$ref), s.$ref, v, ip, errs);

    if (has(s, 'type')) {
      const ts = Array.isArray(s.type) ? s.type : [s.type];
      if (!ts.some((t) => hasType(v, t))) fail('type', `must be ${ts.join(' or ')}`);
    }
    if (has(s, 'const') && !equal(v, s.const)) fail('const', `must be ${JSON.stringify(s.const)}`);
    if (has(s, 'enum') && !s.enum.some((e) => equal(v, e))) {
      fail('enum', `must be one of ${s.enum.map((e) => JSON.stringify(e)).join(', ')}`);
    }

    if (typeof v === 'string') {
      const len = [...v].length;
      if (has(s, 'minLength') && len < s.minLength) fail('minLength', `must be at least ${s.minLength} characters`);
      if (has(s, 'maxLength') && len > s.maxLength) fail('maxLength', `must be at most ${s.maxLength} characters`);
      if (has(s, 'pattern') && !re(s.pattern).test(v)) fail('pattern', `must match ${s.pattern}`);
    }

    if (typeOf(v) === 'number') {
      if (has(s, 'minimum') && v < s.minimum) fail('minimum', `must be >= ${s.minimum}`);
      if (has(s, 'maximum') && v > s.maximum) fail('maximum', `must be <= ${s.maximum}`);
      if (has(s, 'exclusiveMinimum') && v <= s.exclusiveMinimum) {
        fail('exclusiveMinimum', `must be > ${s.exclusiveMinimum}`);
      }
    }

    if (Array.isArray(v)) {
      if (has(s, 'minItems') && v.length < s.minItems) fail('minItems', `must have at least ${s.minItems} items`);
      if (has(s, 'maxItems') && v.length > s.maxItems) fail('maxItems', `must have at most ${s.maxItems} items`);
      if (s.uniqueItems === true) {
        const seen = new Set();
        for (const item of v) {
          const c = canon(item);
          if (seen.has(c)) {
            fail('uniqueItems', `has a repeated item ${c}`);
            break;
          }
          seen.add(c);
        }
      }
      if (has(s, 'items')) v.forEach((item, i) => run(s.items, `${sp}/items`, item, `${ip}/${i}`, errs));
    }

    if (typeOf(v) === 'object') {
      const keys = Object.keys(v);
      if (Array.isArray(s.required)) {
        for (const k of s.required) {
          if (!has(v, k)) {
            errs.push({ instancePath: ip, schemaPath: `${sp}/required/${esc(k)}`, keyword: 'required',
              message: `must have "${k}"` });
          }
        }
      }
      if (has(s, 'minProperties') && keys.length < s.minProperties) {
        fail('minProperties', `must have at least ${s.minProperties} properties`);
      }
      if (has(s, 'maxProperties') && keys.length > s.maxProperties) {
        fail('maxProperties', `must have at most ${s.maxProperties} properties`);
      }
      if (s.dependentRequired) {
        for (const [k, needs] of Object.entries(s.dependentRequired)) {
          if (!has(v, k)) continue;
          for (const n of needs) {
            if (!has(v, n)) {
              errs.push({ instancePath: ip, schemaPath: `${sp}/dependentRequired/${esc(k)}`,
                keyword: 'dependentRequired', message: `"${k}" needs "${n}"` });
            }
          }
        }
      }
      const props = s.properties || {};
      for (const k of keys) {
        if (has(props, k)) {
          run(props[k], `${sp}/properties/${esc(k)}`, v[k], `${ip}/${esc(k)}`, errs);
        } else if (has(s, 'additionalProperties')) {
          if (s.additionalProperties === false) {
            errs.push({ instancePath: `${ip}/${esc(k)}`, schemaPath: `${sp}/additionalProperties`,
              keyword: 'additionalProperties', message: `unknown property "${k}"` });
          } else {
            run(s.additionalProperties, `${sp}/additionalProperties`, v[k], `${ip}/${esc(k)}`, errs);
          }
        }
        if (has(s, 'propertyNames')) run(s.propertyNames, `${sp}/propertyNames`, k, `${ip}/${esc(k)}`, errs);
      }
    }

    if (Array.isArray(s.allOf)) s.allOf.forEach((sub, i) => run(sub, `${sp}/allOf/${i}`, v, ip, errs));
    if (Array.isArray(s.anyOf)) {
      const causes = [];
      const ok = s.anyOf.some((sub, i) => run(sub, `${sp}/anyOf/${i}`, v, ip, causes));
      if (!ok) fail('anyOf', 'must match one of the allowed forms', { causes });
    }
    if (Array.isArray(s.oneOf)) {
      const causes = [];
      let n = 0;
      s.oneOf.forEach((sub, i) => {
        const mine = [];
        if (run(sub, `${sp}/oneOf/${i}`, v, ip, mine)) n++;
        else causes.push(...mine);
      });
      if (n !== 1) fail('oneOf', n === 0 ? 'must match exactly one form (matches none)' :
        `must match exactly one form (matches ${n})`, n === 0 ? { causes } : undefined);
    }
    if (has(s, 'not') && run(s.not, `${sp}/not`, v, ip, [])) fail('not', 'must not match the forbidden form');
    if (has(s, 'if')) {
      if (run(s.if, `${sp}/if`, v, ip, [])) {
        if (has(s, 'then')) run(s.then, `${sp}/then`, v, ip, errs);
      } else if (has(s, 'else')) {
        run(s.else, `${sp}/else`, v, ip, errs);
      }
    }
    return errs.length === start;
  }

  const validate = (value) => {
    const errors = [];
    const valid = run(root, entry, value, '', errors);
    return { valid, errors };
  };
  /** Does value match the subschema at a JSON pointer of this schema? (Used by the tests.) */
  validate.matchesAt = (pointer, value) => run(resolvePointer(schema, pointer), pointer, value, '', []);
  return validate;
}

export { resolvePointer };

/**
 * Every rule (failable constraint) in a schema, as the schemaPath an error for it would carry. Rules inside an "if"
 * are conditions, not rules, and are left out. `required` and `dependentRequired` count once per property.
 * @param {object} schema
 * @returns {string[]}
 */
export function listRules(schema) {
  const rules = [];
  walkSchema(schema, (s, ptr, inIf) => {
    if (inIf) return;
    if (s === false) {
      rules.push(ptr);
      return;
    }
    if (typeof s !== 'object' || s === null) return;
    for (const k of CONSTRAINTS) {
      if (!has(s, k)) continue;
      if (k === 'required') for (const r of s.required) rules.push(`${ptr}/required/${esc(r)}`);
      else if (k === 'dependentRequired') for (const r of Object.keys(s[k])) rules.push(`${ptr}/${k}/${esc(r)}`);
      else rules.push(`${ptr}/${k}`);
    }
    if (s.additionalProperties === false) rules.push(`${ptr}/additionalProperties`);
  });
  return rules;
}

/** Flatten errors, including anyOf/oneOf causes, into schemaPaths. */
export function errorPaths(errors) {
  const out = [];
  const visit = (list) => {
    for (const e of list) {
      out.push(e.schemaPath);
      if (e.causes) visit(e.causes);
    }
  };
  visit(errors);
  return out;
}

/** One line per error, for people. */
export function formatErrors(errors) {
  return errors.map((e) => `${e.instancePath || '(root)'}: ${e.message}`);
}
