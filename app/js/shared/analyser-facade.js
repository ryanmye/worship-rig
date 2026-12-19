// AnalyserNode stand-in over levels and a spectrum that come from elsewhere (moved out of engine-bridge/
// bridge-engine.js for the full remote, REMOTE-FULL §4.5 / §9 step 9). The native bridge feeds it from the engine's
// `tick` meters and RTA; the full remote's page feeds it from the Mac's `m` messages (app/remote/full/meters.js).
// It lives in shared/ (it is pure: no Web Audio, no DOM) because the static route serves js/shared/ and never
// engine-bridge/ (busv2-review round 2, the allowlist note).
//
// The source answers `_readPeak(ch)` → the latest linear peak of channel 0 / 1, and `_readRta(ch, arr)`, which fills
// `arr` (frequencyBinCount values) with dB. meter.js takes the max of getFloatTimeDomainData, so the peak at index 0
// is enough; eq-keyboard reads getFloatFrequencyData.

/** An AnalyserNode's read surface over a source of peaks and spectra. */
export class AnalyserFacade {
  /**
   * @param {{_readPeak(ch:number):number, _readRta(ch:number, arr:Float32Array):void}} engine
   * @param {number} ch 0 = left, 1 = right
   * @param {object} ctx the context facade (meter.js reads `context.state`)
   */
  constructor(engine, ch, ctx) {
    this._engine = engine;
    this._ch = ch;
    this.context = ctx;
    this.fftSize = 2048;
    this.frequencyBinCount = 1024;
    this.minDecibels = -100;
    this.maxDecibels = -30;
    this.smoothingTimeConstant = 0.8;
  }

  /** Writes the latest tick peak at index 0 and zeros elsewhere: enough for meter.js (it takes the max). */
  getFloatTimeDomainData(buf) {
    buf.fill(0);
    if (buf.length) buf[0] = this._engine._readPeak(this._ch);
  }

  getFloatFrequencyData(arr) {
    this._engine._readRta(this._ch, arr);
  }
}
