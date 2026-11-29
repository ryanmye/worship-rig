// TOUCH3 (D51): shared/keyboard-models.js — the starter-curve table, MIDI-name matching, the offer and the write.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KEYBOARD_MODELS, MODEL_BRANDS, MODEL_CAVEAT, keyboardModel, matchKeyboard, starterOffer, starterWrite, modelOfCurve,
  modelSourceText, modelAssumesText, checkTable, aModel,
} from '../../../app/js/shared/keyboard-models.js';
import {
  checkCurve, parseVelocity, formatVelocity, compileCurve, calAt, CAL_PRESETS, presetOfCurve,
} from '../../../app/js/shared/velocity-cal.js';

test('every table curve is valid (velocity-cal checkCurve / parseVelocity), monotone and unchanged by the check', () => {
  assert.ok(KEYBOARD_MODELS.length >= 8 && KEYBOARD_MODELS.length <= 15, `${KEYBOARD_MODELS.length} entries`);
  assert.deepEqual(checkTable().filter((r) => !r.ok), []);
  const ids = new Set();
  for (const m of KEYBOARD_MODELS) {
    assert.ok(!ids.has(m.id), `unique id ${m.id}`);
    ids.add(m.id);
    const r = checkCurve(m.points);
    assert.ok(r.ok, `${m.id}: ${r.error}`);
    assert.deepEqual(r.curve, { in: [...m.points.in], out: [...m.points.out] }, `${m.id}: the check repairs nothing`);
    // through Pianoteq's text both ways (what Copy gives and what a forum post pastes)
    const p = parseVelocity(formatVelocity(m.points));
    assert.ok(p.ok, m.id);
    assert.deepEqual(p.curve, r.curve, `${m.id}: text round trip`);
    // monotone at every 0.25 step, and inside 0..127
    const c = compileCurve(m.points);
    let prev = -1;
    for (let v = 0; v <= 127; v += 0.25) {
      const y = calAt(c, v);
      assert.ok(y >= prev - 1e-9 && y >= 0 && y <= 127, `${m.id} at ${v}: ${y} after ${prev}`);
      prev = y;
    }
    // not a preset by accident, and the record is complete
    assert.equal(presetOfCurve(m.points), null, m.id);
    assert.match(m.source.url, /^https:\/\/forum\.modartt\.com\/viewtopic\.php\?p?id=\d+$/, m.id);
    assert.match(m.source.date, /^\d{4}-\d{2}-\d{2}$/, m.id);
    assert.ok(m.source.who && m.source.site, m.id);
    assert.ok(m.assumes === null || (typeof m.assumes === 'string' && m.assumes), m.id);
    assert.ok(Object.isFrozen(m) && Object.isFrozen(m.points) && Object.isFrozen(m.points.in), `${m.id} read-only`);
    assert.equal(keyboardModel(m.id), m);
    assert.ok(MODEL_BRANDS.includes(m.brand));
  }
  assert.equal(keyboardModel('nope'), null);
  // the FP-10 rows are the posts' numbers (IO-2.0 "Lane TOUCH" quotes the second)
  assert.equal(formatVelocity(keyboardModel('roland-fp10-b').points),
    'Velocity = [0, 1, 18, 32, 50, 108, 127; 0, 0, 30, 57, 84, 127, 127]');
  assert.equal(formatVelocity(keyboardModel('roland-fp10').points),
    'Velocity = [0, 15, 30, 50, 70, 90, 127; 0, 27, 47, 62, 75, 90, 127]');
});

test('matchKeyboard: a model token is a confident match', () => {
  const id = (n, mf) => {
    const r = matchKeyboard(n, mf);
    return r && r.kind === 'model' ? r.model.id : r && r.kind;
  };
  for (const [n, mf, want] of [
    ['FP-10', '', 'roland-fp10'], ['Roland FP-10', 'Roland', 'roland-fp10'], ['FP10', '', 'roland-fp10'],
    ['FP-10 Bluetooth', '', 'roland-fp10'], ['fp-10', '', 'roland-fp10'], ['FP-30', 'Roland', 'roland-fp30'],
    ['P-45', 'Yamaha Corporation', 'yamaha-p45'], ['P-45B', '', 'yamaha-p45'], ['P-515', '', 'yamaha-p515'],
    ['ES110', 'KAWAI', 'kawai-es110'], ['KAWAI ES110 MIDI', '', 'kawai-es110'], ['ES100', '', 'kawai-es100'],
    ['ES7', 'Kawai', 'kawai-es7'], ['MP11SE', '', 'kawai-mp11se'], ['PX-S3000', 'CASIO', 'casio-pxs3000'],
    ['PX-S5000', '', 'casio-pxs5000'], ['PX-S7000', '', 'casio-pxs7000'],
    ['KeyLab 88 MkII MIDI', 'Arturia', 'arturia-keylab88mk2'], ['KeyLab 88 Mk2', '', 'arturia-keylab88mk2'],
    // touch3-skeptic S2 / S4: Arturia's other word order; typographic hyphens and fullwidth letters
    ['KeyLab mkII 88 MIDI', 'Arturia', 'arturia-keylab88mk2'], ['KeyLab mkII 88', '', 'arturia-keylab88mk2'],
    ['FP\u201110', '', 'roland-fp10'], ['\uff26\uff30-10', '', 'roland-fp10'], ['P\u201345', '', 'yamaha-p45'],
  ]) assert.equal(id(n, mf), want, `${n} / ${mf}`);
  // the first entry of a model is the one matched (the FP-10's second curve is a menu variant)
  assert.equal(matchKeyboard('FP-10').model.variant, undefined);
});

test('matchKeyboard: no false match on generic names, look-alike models or a second brand', () => {
  for (const [n, mf] of [
    ['USB MIDI', ''], ['USB-MIDI', ''], ['USB MIDI Device', ''], ['MIDI Device', ''], ['MIDI', ''], ['Digital Piano', ''],
    ['USB Audio Device', ''], ['Port 1', ''], ['MIDI Keyboard', ''], ['Bluetooth MIDI', ''], ['', ''],
    // other models of the same makers: never the table's model
    ['FP-100', ''], ['FP-30X', ''], ['FP-300', ''], ['XFP-10', ''], ['P-125', ''], ['P-450', ''], ['YDP-145', ''],
    ['ES120', ''], ['ES1100', ''], ['ES70', ''], ['MP11', ''], ['PX-S1000', ''], ['PX-S30000', ''],
    ['KeyLab 88 MK3', ''], ['KeyLab 88 MkIII', ''], ['KeyLab Essential 88', ''], ['KeyLab 61 MkII', ''],
    ['Keystation 88 MK3', 'M-Audio'], ['Keystation 49es Port 1', ''], ['Komplete Kontrol S88 MK2', ''],
    // a model token under another brand's name, two brands, two models
    ['Korg FP-10', ''], ['FP-10', 'Yamaha'], ['Roland P-45', ''], ['Casio ES110', ''], ['FP-10 / P-45', ''],
    // the on-screen keys
    ['@computer', ''],
    // touch3-skeptic S1: a controller's DAW / control port is not where its notes come from
    ['KeyLab mkII 88 DAW', 'Arturia'], ['KeyLab 88 MkII DAW', ''], ['MIDIIN2 (KeyLab 88 MkII)', ''],
    ['MIDIIN3 (KeyLab mkII 88)', ''], ['FP-10 MCU', ''],
  ]) {
    const r = matchKeyboard(n, mf);
    assert.ok(!r || r.kind !== 'model', `${JSON.stringify(n)} / ${mf}: ${r && r.kind === 'model' ? r.model.id : ''}`);
  }
  assert.equal(matchKeyboard('USB MIDI'), null);
  assert.equal(matchKeyboard('Digital Piano'), null);
  assert.equal(matchKeyboard('Korg FP-10'), null);
  assert.equal(matchKeyboard(null), null);
  assert.equal(matchKeyboard(42), null);
});

test('matchKeyboard: a brand with a generic name is a family (no single model)', () => {
  const fam = (n, mf) => {
    const r = matchKeyboard(n, mf);
    return r && r.kind === 'family' ? `${r.brand}:${r.models.length}` : r && r.kind;
  };
  assert.equal(fam('Roland Digital Piano', 'Roland'), 'Roland:3');
  assert.equal(fam('Roland Digital Piano', ''), 'Roland:3');
  assert.equal(fam('Digital Piano', 'Yamaha Corporation'), 'Yamaha:2');
  assert.equal(fam('CASIO USB-MIDI', 'CASIO'), 'Casio:3');
  assert.equal(fam('USB MIDI', 'KAWAI'), 'Kawai:4');
  assert.equal(fam('FP-10 / FP-30', ''), 'Roland:3', 'two models of one brand');
  assert.equal(fam('Digital Piano Port1', 'Yamaha Corporation'), 'Yamaha:2');
  // touch3-skeptic S3: a known brand with a model the table doesn't have is nothing, not "several models send …"
  for (const n of ['Arturia KeyStep 37', 'Roland FP-30X', 'Roland A-88MKII', 'Yamaha MODX', 'KAWAI MP7SE',
    'CASIO PX-S1100', 'Arturia KeyLab Essential 88', 'Keylab MkII DAW']) assert.equal(matchKeyboard(n), null, n);
  // a brand with no table entry is nothing
  assert.equal(matchKeyboard('Korg B2', 'KORG INC.'), null);
  assert.equal(matchKeyboard('Keystation 88 MK3', 'M-Audio'), null);
});

test('starterOffer: a confident match, no curve of its own yet, once per device', () => {
  assert.equal(starterOffer('FP-10', undefined).id, 'roland-fp10');
  assert.equal(starterOffer('FP-10', {}).id, 'roland-fp10');
  assert.equal(starterOffer('FP-10', { remember: true, balance: { black: 2 }, adjust: { heavier: 10 } }).id,
    'roland-fp10', 'Remember, key balance and shape are not a curve');
  assert.equal(starterOffer('FP-10', { modelOffered: true }), null, 'offered before');
  assert.equal(starterOffer('FP-10', { velocity: { in: [0, 127], out: [0, 127] } }), null, 'has its own points');
  assert.equal(starterOffer('FP-10', { touch: { shape: 0.6 } }), null, 'has an older curve');
  assert.equal(starterOffer('FP-10', { fixed: 90 }), null, 'plays Fixed');
  assert.equal(starterOffer('Roland Digital Piano', {}), null, 'a family: no offer');
  assert.equal(starterOffer('USB MIDI', {}), null);
  assert.equal(starterOffer('@computer', {}), null);
});

test('starterWrite: only the curve; undo puts back what was there', () => {
  const m = keyboardModel('yamaha-p45');
  const w = starterWrite({ adjust: { heavier: 10 }, balance: { black: 3 }, fixed: 80 }, m);
  assert.deepEqual(w.apply, { velocity: { in: [0, 18, 108, 127], out: [0, 0, 127, 127] }, touch: null });
  assert.equal(Object.isFrozen(w.apply.velocity.in), false, 'a copy, not the table row');
  assert.deepEqual(w.undo, { velocity: null, touch: null });
  assert.ok(!('adjust' in w.apply) && !('balance' in w.apply) && !('fixed' in w.apply));
  const prev = { velocity: { in: [0, 64, 127], out: [0, 80, 127] }, touch: { shape: 0.6 } };
  const w2 = starterWrite(prev, m);
  assert.deepEqual(w2.undo, prev);
  assert.notEqual(w2.undo.velocity, prev.velocity);
  assert.deepEqual(starterWrite(undefined, m).undo, { velocity: null, touch: null });
});

test('modelOfCurve and the UI texts', () => {
  for (const m of KEYBOARD_MODELS) assert.equal(modelOfCurve({ in: [...m.points.in], out: [...m.points.out] }), m);
  assert.equal(modelOfCurve(CAL_PRESETS.linear), null);
  assert.equal(modelOfCurve(null), null);
  const fp = keyboardModel('roland-fp10');
  assert.equal(modelSourceText(fp), `From YvesTh on the Pianoteq forum, 2021-07-15. ${MODEL_CAVEAT}`);
  assert.match(MODEL_CAVEAT, /starting point, not checked on real hardware/i);
  assert.match(modelAssumesText(fp), /Key Touch Medium/);
  assert.match(modelAssumesText(keyboardModel('kawai-es110')), /doesn’t say/);
  assert.equal(aModel(fp), 'a Roland FP-10'); // touch3-skeptic S5
  assert.equal(aModel(keyboardModel('arturia-keylab88mk2')), 'an Arturia KeyLab 88 MkII');
});
