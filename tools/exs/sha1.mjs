// Pure SHA-1 (EXSID: moved out of core.mjs so mapping.mjs's slugify can use it). No node:* import: the native
// importer page loads it in WebKit. Equal to node:crypto's sha1 hex digest on the FIPS vectors and a random sweep
// (n6a-skeptic §4; test/unit/exs/core.test.mjs), so the work-file names of an import half-done by 1.x still resume.

/** SHA-1 hex of a UTF-8 string (pure: the work-file names must match 1.x's node:crypto ones, so resumes still hit). */
export function sha1Hex(str) {
  const msg = new TextEncoder().encode(String(str));
  const len = msg.length;
  const words = new Uint32Array((((len + 8) >> 6) + 1) * 16);
  for (let i = 0; i < len; i++) words[i >> 2] |= msg[i] << (24 - (i & 3) * 8);
  words[len >> 2] |= 0x80 << (24 - (len & 3) * 8);
  words[words.length - 1] = len * 8; // < 512 MB of input
  words[words.length - 2] = Math.floor(len / 0x20000000);
  let [a, b, c, d, e] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const w = new Uint32Array(80);
  const rol = (x, n) => (x << n) | (x >>> (32 - n));
  for (let o = 0; o < words.length; o += 16) {
    for (let t = 0; t < 16; t++) w[t] = words[o + t];
    for (let t = 16; t < 80; t++) w[t] = rol(w[t - 3] ^ w[t - 8] ^ w[t - 14] ^ w[t - 16], 1);
    let [A, B, C, D, E] = [a, b, c, d, e];
    for (let t = 0; t < 80; t++) {
      const f = t < 20 ? (B & C) | (~B & D) : t < 40 ? B ^ C ^ D : t < 60 ? (B & C) | (B & D) | (C & D) : B ^ C ^ D;
      const k = t < 20 ? 0x5a827999 : t < 40 ? 0x6ed9eba1 : t < 60 ? 0x8f1bbcdc : 0xca62c1d6;
      const tmp = (rol(A, 5) + f + E + k + w[t]) >>> 0;
      E = D;
      D = C;
      C = rol(B, 30) >>> 0;
      B = A;
      A = tmp;
    }
    a = (a + A) >>> 0;
    b = (b + B) >>> 0;
    c = (c + C) >>> 0;
    d = (d + D) >>> 0;
    e = (e + E) >>> 0;
  }
  return [a, b, c, d, e].map((x) => x.toString(16).padStart(8, '0')).join('');
}
