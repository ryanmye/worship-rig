// SEQ (D106): a place's step pattern as a word, and its row in the PARAMS table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clamp, describe, isOffValue, formatValue } from '../../../app/js/shared/params.js';
import {
  STEP_COUNTS, STEP_STARTS, STEPS_DEFAULT, STEPS_MAX, validSteps, parseSteps, formatSteps, resizeSteps, stepsUsed, startOf,
} from '../../../app/js/shared/step-pattern.js';

test('the starting patterns are patterns, differ in strength, and read back as they are', () => {
  assert.deepEqual(STEP_STARTS.map((p) => p.label),
    ['Steady eighths', 'Dotted pulse', 'Offbeat', 'Slow rise', 'Two-bar line']);
  for (const p of STEP_STARTS) {
    assert.ok(validSteps(p.steps), p.id);
    const s = parseSteps(p.steps);
    assert.ok(STEP_COUNTS.includes(s.length));
    assert.equal(formatSteps(s), p.steps);
    assert.ok(new Set(s.filter((x) => !'.-'.includes(x.note)).map((x) => x.strength)).size > 3, `${p.id}: not all alike`);
    assert.equal(startOf(p.steps, p.rate), p);
  }
  assert.equal(startOf(undefined, undefined).id, 'steady');
  assert.equal(startOf(STEP_STARTS[1].steps, '1/4'), null);
});

test('only whole patterns are taken: 8, 16 or 32 steps, nothing else, 128 characters at the most', () => {
  const step = 'a807';
  for (const n of STEP_COUNTS) assert.ok(validSteps(step.repeat(n)));
  for (const bad of ['', step, step.repeat(7), step.repeat(24), step.repeat(64), `${step.repeat(7)}a007`,
    `${step.repeat(7)}x807`, `${step.repeat(8)}\n`, 'a8 7'.repeat(8), null, 5, [step.repeat(8)]]) {
    assert.equal(validSteps(bad), false, JSON.stringify(bad));
  }
  assert.equal(STEPS_MAX, 128);
  assert.deepEqual(parseSteps('nonsense'), parseSteps(STEPS_DEFAULT));
  assert.equal(formatSteps([{ note: 'h', strength: 140, length: 0 }, { note: '.', strength: -3, length: 22 }]), 'h991.010');
});

test('the row: a bad word is the default, the default is off', () => {
  const p = 'slots.3.steps';
  assert.equal(describe(p).default, STEPS_DEFAULT);
  assert.equal(clamp(p, 'x'), STEPS_DEFAULT);
  assert.equal(clamp(p, STEP_STARTS[2].steps), STEP_STARTS[2].steps);
  assert.equal(isOffValue(p, STEPS_DEFAULT), true);
  assert.equal(isOffValue(p, STEP_STARTS[2].steps), false);
  assert.equal(formatValue(p, STEP_STARTS[2].steps), STEP_STARTS[2].steps);
});

test('another length repeats or cuts; the meter says how many steps play', () => {
  const s = parseSteps(STEP_STARTS[0].steps);
  assert.equal(formatSteps(resizeSteps(s, 16)), STEP_STARTS[0].steps.repeat(2));
  assert.equal(formatSteps(resizeSteps(resizeSteps(s, 32), 8)), STEP_STARTS[0].steps);
  for (const [n, rate, sig, used, bars] of [[8, '1/8', '4/4', 8, 1], [8, '1/8', '3/4', 6, 1], [16, '1/8', '3/4', 12, 2],
    [8, '1/16', '4/4', 8, 1], [16, '1/16', '4/4', 16, 1], [8, '1/8', '6/8', 6, 1], [32, '1/16', '5/4', 20, 1],
    [16, '1/8d', '4/4', 16, null], [8, '1/4', undefined, 8, 2]]) {
    assert.deepEqual(stepsUsed(n, rate, sig), { used, bars }, `${n} ${rate} ${sig}`);
  }
});
