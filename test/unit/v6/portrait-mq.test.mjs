// Lane PORTRAIT, skeptic F4: the upright layout is one query. views/v6/portrait.js holds PORTRAIT_MQ; every v6
// module that matches it imports it, and every `(orientation: portrait)` @media in app/styles-v6*.css lists exactly
// its members (other members may join the list, e.g. the song bar's `(max-width: 900px)`). A CSS copy that drifted
// from the JS gave half a portrait board: a 280 px sidebar column starting above the strips.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PORTRAIT_MQ, SHORT_PORTRAIT_MAX_H } from '../../../app/js/views/v6/portrait.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const APP = path.join(ROOT, 'app');
const norm = (s) => s.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')').trim();
/** A media query list → its members (top-level commas only; none of ours nests parentheses with commas). */
const members = (list) => norm(list).split(/\s*,\s*/).filter(Boolean);
const WANT = members(PORTRAIT_MQ);

test('PORTRAIT_MQ: a portrait query list', () => {
  assert.ok(WANT.length >= 1);
  for (const m of WANT) assert.match(m, /^\(orientation: portrait\) and /);
});

test('every portrait @media in app/styles-v6*.css lists exactly PORTRAIT_MQ\'s members', () => {
  const files = fs.readdirSync(APP).filter((f) => /^styles-v6.*\.css$/.test(f));
  assert.ok(files.length >= 8, `v6 stylesheets: ${files}`);
  let seen = 0;
  const bad = [];
  for (const f of files) {
    const css = fs.readFileSync(path.join(APP, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/@media([^{]*)\{/g)) {
      const list = members(m[1]);
      const portrait = list.filter((x) => /orientation:\s*portrait/.test(x));
      if (!portrait.length) continue;
      seen += 1;
      const ok = portrait.length === WANT.length && WANT.every((w) => portrait.includes(w));
      if (!ok) bad.push(`${f}: @media ${norm(m[1])}`);
    }
  }
  assert.ok(seen >= 8, `portrait @media rules found: ${seen}`);
  assert.deepEqual(bad, []);
});

test('short portrait: every max-height @media inside a portrait @media is SHORT_PORTRAIT_MAX_H (skeptic R2-5)', () => {
  const files = fs.readdirSync(APP).filter((f) => /^styles-v6.*\.css$/.test(f));
  const found = [];
  for (const f of files) {
    const css = fs.readFileSync(path.join(APP, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of css.matchAll(/@media([^{]*)\{/g)) {
      if (!/orientation:\s*portrait/.test(m[1])) continue;
      // the block's body: up to its matching brace
      let depth = 1;
      let i = m.index + m[0].length;
      for (; i < css.length && depth; i++) depth += css[i] === '{' ? 1 : css[i] === '}' ? -1 : 0;
      const body = css.slice(m.index + m[0].length, i);
      for (const n of body.matchAll(/@media[^{]*max-height:\s*(\d+)px/g)) found.push(`${f}: ${n[1]}`);
    }
  }
  assert.ok(found.length >= 1, 'no short-portrait block found');
  assert.deepEqual(found.filter((x) => !x.endsWith(`: ${SHORT_PORTRAIT_MAX_H}`)), []);
});

test('no v6 module spells its own portrait query: they import PORTRAIT_MQ', () => {
  const dir = path.join(APP, 'js', 'views', 'v6');
  const own = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.endsWith('.js') && e.name !== 'portrait.js'
        && /orientation:\s*portrait/.test(fs.readFileSync(p, 'utf8'))) own.push(path.relative(APP, p));
    }
  };
  walk(dir);
  assert.deepEqual(own, []);
});
