// MIDIMON (2.6, D79): the MIDI monitor's words (app/js/shared/midi-words.js), from real bytes through midi.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MidiInput } from '../../../app/js/midi.js';
import { midiWords } from '../../../app/js/shared/midi-words.js';

function say(bytes, o) {
  const midi = new MidiInput({ nav: null, warn: () => {} });
  const out = [];
  for (const t of ['noteon', 'noteoff', 'cc', 'bend', 'program']) {
    midi.addEventListener(t, (e) => out.push(midiWords(t, e.detail, o)));
  }
  midi._inject(bytes);
  return out;
}
const text = (bytes, o) => say(bytes, o).map((x) => x.text);

test('keys, pedals, knobs, the wheels and program buttons in plain words', () => {
  assert.deepEqual(text([0x90, 60, 87]), ['Key C4, how hard 87']);
  assert.deepEqual(text([0x90, 60, 0]), ['Key C4 up']);
  assert.deepEqual(text([0xb0, 64, 127, 64, 0, 64, 90]), ['Pedal down', 'Pedal up', 'Pedal down (90)']);
  assert.deepEqual(text([0xb0, 64, 0], { pedalInvert: true }), ['Pedal down']);
  assert.deepEqual(text([0xb0, 21, 64, 1, 12, 11, 90]), ['Knob 21 at 64', 'Mod wheel at 12', 'Expression pedal at 90']);
  assert.deepEqual(text([0xb0, 123, 0]), ['All notes off']);
  assert.deepEqual(text([0xc0, 0]), ['Program 1']);
  assert.deepEqual(text([0xe0, 0, 64, 127, 127, 0, 0]),
    ['Pitch wheel in the middle', 'Pitch wheel up 100%', 'Pitch wheel down 100%']);
});

test('one line per moving control: the same key for one knob on one channel, none for keys and switch pedals', () => {
  const [a, b, c] = say([0xb0, 21, 1, 21, 2, 22, 3]);
  assert.equal(a.key, b.key);
  assert.notEqual(a.key, c.key);
  assert.notEqual(say([0xb1, 21, 1])[0].key, a.key);
  assert.equal(say([0x90, 60, 1])[0].key, null);
  assert.equal(say([0xb0, 64, 127])[0].key, null);
});
