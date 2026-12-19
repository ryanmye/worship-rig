// The slice of Node's Buffer that tools/exs/parser.mjs uses, for pages without Node (N6a; the native app's importer
// page in WKWebView loads parser.mjs unchanged, NATIVE-GAPS row 1e). parser.mjs calls Buffer.isBuffer / Buffer.from
// and, on the result, toString('latin1' | 'utf8', start, end), readUInt32LE/BE, readInt32LE/BE, readInt8, subarray,
// some, indexing and length. Nothing else in tools/exs that the page loads touches Buffer (core.mjs, mapping.mjs and
// layout.mjs are Buffer-free; wav.mjs / convert.mjs are Node-only and stay out of the page).
// Checked against Node's Buffer by test/unit/exs/core-browser.test.mjs (parseExs of the fixtures in Chromium).

// n6a-skeptic F1: ignoreBOM, because Node's buf.toString('utf8') keeps a leading EF BB BF as U+FEFF and the default
// TextDecoder strips it (an .exs name or fileName starting with a BOM would differ from Node's parse).
const utf8 = new TextDecoder('utf-8', { ignoreBOM: true });

/** A Uint8Array with Node Buffer's read / toString methods (subarray keeps the class: TypedArray species). */
export class ShimBuffer extends Uint8Array {
  /**
   * @param {ArrayBuffer|ArrayLike<number>|Uint8Array} src
   * @param {number} [byteOffset]
   * @param {number} [length]
   */
  static from(src, byteOffset, length) {
    const off = byteOffset || 0;
    if (src instanceof ArrayBuffer) return new ShimBuffer(src, off, length ?? src.byteLength - off);
    if (typeof src === 'string') return new ShimBuffer(new TextEncoder().encode(src));
    return new ShimBuffer(src); // a copy, as Buffer.from(array | typedArray)
  }

  static isBuffer(x) {
    return x instanceof ShimBuffer;
  }

  get #view() {
    return new DataView(this.buffer, this.byteOffset, this.byteLength);
  }

  #check(o, n) {
    if (!Number.isInteger(o) || o < 0 || o + n > this.length) throw new RangeError(`offset ${o} out of range`);
  }

  readUInt32LE(o = 0) {
    this.#check(o, 4);
    return this.#view.getUint32(o, true);
  }

  readUInt32BE(o = 0) {
    this.#check(o, 4);
    return this.#view.getUint32(o, false);
  }

  readInt32LE(o = 0) {
    this.#check(o, 4);
    return this.#view.getInt32(o, true);
  }

  readInt32BE(o = 0) {
    this.#check(o, 4);
    return this.#view.getInt32(o, false);
  }

  readInt8(o = 0) {
    this.#check(o, 1);
    return this.#view.getInt8(o);
  }

  readUInt16LE(o = 0) {
    this.#check(o, 2);
    return this.#view.getUint16(o, true);
  }

  /** 'utf8' (invalid bytes → U+FFFD, as Node) or 'latin1' / 'binary'; [start, end) clamped as Node does. */
  toString(encoding = 'utf8', start = 0, end = this.length) {
    const s = Math.max(0, Math.min(this.length, start | 0));
    const e = Math.max(s, Math.min(this.length, end === undefined ? this.length : end | 0));
    const bytes = Uint8Array.prototype.subarray.call(this, s, e);
    const enc = String(encoding).toLowerCase();
    if (enc === 'latin1' || enc === 'binary') {
      let out = '';
      for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
      return out;
    }
    if (enc === 'utf8' || enc === 'utf-8') return utf8.decode(bytes);
    throw new TypeError(`ShimBuffer: unsupported encoding ${encoding}`);
  }
}

/** Make `globalThis.Buffer` the shim when there is no real one (a no-op under Node). @returns {boolean} installed */
export function installBufferShim() {
  if (typeof globalThis.Buffer !== 'undefined') return false;
  globalThis.Buffer = ShimBuffer;
  return true;
}
