// Full remote (D49 level 1, R7; REMOTE-FULL §4.5): the meter + spectrum feed's wire format (shared/meter-feed.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  dbToByte, byteToDb, linToByte, byteToLin, binsToBands, bandsToBins, binBands, bytesToB64, b64ToBytes, encodeMeters,
  decodeMeters, cleanSub, BANDS, BINS, LEVEL_FLOOR_DB,
} from '../../../app/js/shared/meter-feed.js';

test('dB ↔ byte round trip within 0.5 dB; silence and clipping', () => {
  for (let db = -119.9; db < 0; db += 0.37) {
    assert.ok(Math.abs(byteToDb(dbToByte(db)) - db) <= 0.25 + 1e-9, String(db));
  }
  assert.equal(dbToByte(-Infinity), 240);
  assert.equal(dbToByte(NaN), 240);
  assert.equal(dbToByte(-500), 240);
  assert.equal(byteToDb(240), LEVEL_FLOOR_DB);
  assert.equal(dbToByte(3), 0, 'over 0 dBFS reads 0 dBFS');
  assert.equal(linToByte(0), 240);
  assert.equal(byteToLin(240), 0);
  assert.ok(Math.abs(byteToLin(linToByte(0.5)) - 0.5) / 0.5 < 0.03);
  assert.equal(byteToDb(999), LEVEL_FLOOR_DB);
  assert.equal(byteToDb(1.5), LEVEL_FLOOR_DB);
});

test('1024 bins → 96 bands → 1024 bins keeps every band\'s max; outside 20 Hz–20 kHz reads the floor', () => {
  for (const sr of [44100, 48000, 96000]) {
    const L = new Float32Array(BINS).map((_, i) => -100 + ((i * 37) % 80));
    const R = new Float32Array(BINS).map((_, i) => -110 + ((i * 53) % 90));
    const bands = binsToBands(L, R, sr);
    assert.equal(bands.length, BANDS);
    const back = bandsToBins(bands, new Float32Array(BINS), sr);
    const map = binBands(sr);
    const maxOf = new Map();
    for (let i = 0; i < BINS; i++) {
      if (map[i] < 0) {
        assert.equal(back[i], LEVEL_FLOOR_DB, `bin ${i} outside`);
        continue;
      }
      maxOf.set(map[i], Math.max(maxOf.get(map[i]) ?? -Infinity, L[i], R[i]));
    }
    for (let i = 0; i < BINS; i++) {
      if (map[i] < 0) continue;
      assert.ok(Math.abs(back[i] - maxOf.get(map[i])) <= 0.25 + 1e-6, `sr ${sr} bin ${i}`);
    }
    // every band gets a value, even the low ones narrower than a bin
    assert.ok(bands.every((b) => b < 240));
  }
});

test('silence is −120 everywhere', () => {
  const s = new Float32Array(BINS).fill(-Infinity);
  const bands = binsToBands(s, s, 48000);
  assert.ok(bands.every((b) => b === 240));
  assert.ok(bandsToBins(bands, new Float32Array(BINS), 48000).every((v) => v === LEVEL_FLOOR_DB));
});

test('base64 round trip; bad input → null', () => {
  for (const n of [0, 1, 2, 3, 4, 95, 96, 97]) {
    const b = Uint8Array.from({ length: n }, (_, i) => (i * 97 + 13) & 255);
    const s = bytesToB64(b);
    assert.equal(s, Buffer.from(b).toString('base64'));
    assert.deepEqual(b64ToBytes(s), b);
  }
  for (const bad of ['abc', '****', 'ab=c', 3, null]) assert.equal(b64ToBytes(bad), null, String(bad));
});

test('encodeMeters / decodeMeters: shape, size, malformed', () => {
  const left = new Float32Array(BINS).fill(-60);
  const spectrum = { left, sampleRate: 48000 };
  const m = encodeMeters({ out: [0.5, 0.25], slots: [{ peak: 1, rms: 0.5 }, null], spectrum });
  assert.equal(m.t, 'm');
  assert.deepEqual(m.o, [linToByte(0.5), linToByte(0.25)]);
  assert.deepEqual(m.s, [[0, linToByte(0.5)], [240, 240]]);
  assert.equal(m.f.length, 128);
  assert.ok(JSON.stringify(m).length < 220, `≈ 200 bytes with spectrum (${JSON.stringify(m).length})`);
  const small = encodeMeters({ out: [0.5, 0.5], slots: [{ peak: 1, rms: 1 }, { peak: 1, rms: 1 }] });
  assert.ok(JSON.stringify(small).length < 70);
  const d = decodeMeters(JSON.parse(JSON.stringify(m)));
  assert.ok(Math.abs(d.out[0] - 0.5) < 0.02);
  assert.equal(d.slots[1].peak, 0);
  assert.equal(d.bands.length, BANDS);
  assert.deepEqual(decodeMeters({ t: 'm' }), { out: null, slots: null, bands: null });
  for (const bad of [null, {}, { t: 'x' }, { t: 'm', o: [1] }, { t: 'm', o: [1, 300] }, { t: 'm', s: [[1]] },
    { t: 'm', s: Array(17).fill([0, 0]) }, { t: 'm', f: 'AAAA' }, { t: 'm', f: 3 }]) {
    assert.equal(decodeMeters(bad), null, JSON.stringify(bad));
  }
});

test('cleanSub', () => {
  assert.deepEqual(cleanSub({ slots: [3, 1, 1], out: true, rta: 1 }), { slots: [1, 3], out: true, rta: false });
  assert.deepEqual(cleanSub(null), { slots: [], out: false, rta: false });
  for (const bad of [[], 'x', { slots: [16] }, { slots: [-1] }, { slots: [0.5] }, { slots: 'x' },
    { slots: Array(17).fill(0) }]) {
    assert.equal(cleanSub(bad), null, JSON.stringify(bad));
  }
});
