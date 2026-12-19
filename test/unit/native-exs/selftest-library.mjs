// Lane N6b: the Mac self-test's synthetic GarageBand library (RigSelfTestImporter.swift), described here once:
//   SELFTEST_EXS   the instrument (tools/exs/writer.mjs description). Swift embeds writeExs(SELFTEST_EXS) as base64
//                  (RigSelfTestImporter.exsBase64); selftest-library.test.mjs checks the two agree byte for byte.
//   caf(frames)    the consolidated CAF Swift generates at test time (RigSelfTestImporter.caf): Apple's CAF layout
//                  ('caff' v1, 'desc' lpcm 48 kHz stereo 16-bit big-endian integer, 'data' with its edit count), the
//                  frame-index signal of convert.test.mjs / convert-ref.mjs (ch0 = i & 0x7fff, ch1 = i >> 15)
//   wav(frames)    the second sample, a 44.1 kHz WAV of the same signal (the resampled zone)
// No Apple content: every byte is generated.
import { writeExs } from '../../../tools/exs/writer.mjs';
import { buildWav } from '../../../tools/exs/wav.mjs';

export const CAF_NAME = 'Selftest Keys_consolidated.caf';
export const WAV_NAME = 'Selftest C5.wav';
export const CAF_FRAMES = 120000;
export const WAV_FRAMES = 44100;

export const SELFTEST_EXS = {
  name: 'Selftest Keys',
  endian: 'little',
  groups: [{ name: 'All', volume: 0, minVel: 0, maxVel: 127 }],
  samples: [
    { fileName: CAF_NAME, name: 'Selftest Keys_consolidated', path: '', length: CAF_FRAMES, sampleRate: 48000,
      bitDepth: 16, channels: 2, type: 'caff' },
    { fileName: WAV_NAME, name: 'Selftest C5', path: '', length: WAV_FRAMES, sampleRate: 44100, bitDepth: 16,
      channels: 2, type: 'WAVE' },
  ],
  zones: [
    // one segment holding the ch0 wrap at 32768
    { name: 'C3', root: 48, keyLow: 0, keyHigh: 54, sampleStart: 0, sampleEnd: 40000, group: 0, sample: 0 },
    // two segments, joined (wraps at 65536 and 98304)
    { name: 'C4', root: 60, keyLow: 55, keyHigh: 66, sampleStart: 50000, sampleEnd: 70000,
      segment2: { start: 90000, end: 110000 }, group: 0, sample: 0 },
    // the whole 44.1 kHz file, resampled to 48 kHz
    { name: 'C5', root: 72, keyLow: 67, keyHigh: 127, sampleStart: 0, sampleEnd: 0, group: 0, sample: 1 },
  ],
};

/** The expected convert jobs' segments, by note (what the self-test cuts its expectation from). */
export const SELFTEST_SEGMENTS = {
  C3: [{ start: 0, end: 40000 }],
  C4: [{ start: 50000, end: 70000 }, { start: 90000, end: 110000 }],
  C5: [{ start: 0, end: null }],
};

export const exsBytes = () => writeExs(SELFTEST_EXS);

/** The CAF Swift writes (big-endian 16-bit PCM, stereo, 48 kHz, frame-index signal). @param {number} frames */
export function caf(frames = CAF_FRAMES) {
  const head = Buffer.alloc(8 + 12 + 32 + 12 + 4);
  let o = 0;
  head.write('caff', o, 'latin1'); head.writeUInt16BE(1, 4); head.writeUInt16BE(0, 6); o = 8;
  head.write('desc', o, 'latin1'); head.writeBigInt64BE(32n, o + 4); o += 12;
  head.writeDoubleBE(48000, o); head.write('lpcm', o + 8, 'latin1'); head.writeUInt32BE(0, o + 12);
  head.writeUInt32BE(4, o + 16); head.writeUInt32BE(1, o + 20); head.writeUInt32BE(2, o + 24);
  head.writeUInt32BE(16, o + 28); o += 32;
  head.write('data', o, 'latin1'); head.writeBigInt64BE(BigInt(4 + frames * 4), o + 4); o += 12;
  head.writeUInt32BE(0, o);
  const data = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) {
    data.writeInt16BE(i & 0x7fff, i * 4);
    data.writeInt16BE(i >> 15, i * 4 + 2);
  }
  return Buffer.concat([head, data]);
}

/** The 44.1 kHz WAV (frame-index signal). @param {number} frames */
export function wav(frames = WAV_FRAMES) {
  const d = Buffer.alloc(frames * 4);
  for (let i = 0; i < frames; i++) {
    d.writeInt16LE(i & 0x7fff, i * 4);
    d.writeInt16LE(i >> 15, i * 4 + 2);
  }
  return buildWav({ channels: 2, sampleRate: 44100, bitsPerSample: 16 }, d);
}
