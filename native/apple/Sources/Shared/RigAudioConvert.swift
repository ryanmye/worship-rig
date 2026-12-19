// The native importer's converter (lane N6b, NATIVE-GAPS N6 step 3): the core's `convert` job runner in the Mac app
// (docs/garageband-import.md "Importer core (N6a)" → "Convert jobs"), registered as the core's `native` encoder
// (encoders().native: AAC m4a or 16-bit WAV at 48 kHz, jobs in parallel). UNBUILT on Linux (compiled only by CI
// mac-check); macOS only (the iPad has no GarageBand library).
//
//   job (plain data from the importer page, via RigImporter)
//     → decode the source with AVAudioFile at its own rate, only the segments' frames (a consolidated CAF is 184 MB)
//     → the maths stage, in DOUBLE precision, in convert-ref.mjs's order: per segment (clamped to the file) an RBJ
//       10 Hz high-pass whose state starts at zero, join, gain, fade-out (RigConvertMath; the Mac self-test step
//       `importer-vectors` replays tools/exs/convert-vectors.json through it within its 1e-5 tolerance)
//     → resample to `rate` (48000) with AVAudioConverter (mastering quality) when the source differs
//     → encode: AAC in an .m4a (ExtAudioFile, kAudioFileM4AType, `bitrate`) or 16-bit PCM WAV (rounded here)
//     → `<dst>.part`, then rename(2) to `dst` (the core sees a file only when it is complete)
//   answers {ok: true} or {ok: false, msg, cancelled?}; never throws.
// Jobs run on an OperationQueue at .utility QoS with at most `jobs` = cpus − 2 (1…4) at once (1.x: two cores fewer
// than the Mac has, so the audio and the UI keep theirs). Cancel (the page's convertCancel when its AbortSignal
// fires) stops a job between chunks of 64k frames and removes its .part.
#if os(macOS)
import Foundation
import AVFoundation
import AudioToolbox

/// One conversion job: the core's `job` object (core.mjs convert()).
struct RigConvertJob {
    var src: String
    var dst: String
    var format: String
    var bitrate: Int
    /// Output rate; 0 = the source's.
    var rate: Double
    /// Source-frame ranges [start, end) in play order; end nil = to the end of the file.
    var segments: [(start: Int, end: Int?)]
    var gainDb: Double
    var fadeOutSec: Double
    var totalSec: Double
    var highpassHz: Double

    init?(_ d: [String: Any]) {
        guard let src = d["src"] as? String, let dst = d["dst"] as? String, let format = d["format"] as? String,
              format == "m4a" || format == "wav" else { return nil }
        self.src = src
        self.dst = dst
        self.format = format
        // n6b-skeptic S5: every number comes from a page, so each is bounded before an Int / UInt32 conversion
        // (Int(1e300) and UInt32(1 << 40) trap and would take the app, and its audio, down)
        let num = { (k: String) -> Double? in
            guard let v = (d[k] as? NSNumber)?.doubleValue, v.isFinite else { return nil }
            return v
        }
        let br = num("bitrate") ?? 192_000
        bitrate = br >= 8_000 && br <= 512_000 ? Int(br) : 192_000
        let r = num("rate") ?? 0
        rate = r >= 8_000 && r <= 384_000 ? r : 0
        // frame numbers, rounded and held to ±2^50 (renderJob's clamp to the file comes later; a negative one ends at
        // 0 or at its start either way, so .rounded() and Math.round agree on every result)
        let lim = Double(1 << 50)
        let frame = { (v: Double) -> Int in Int(max(-lim, min(lim, v.rounded()))) }
        let segs = (d["segments"] as? [[String: Any]]) ?? []
        segments = segs.prefix(64).map { s -> (start: Int, end: Int?) in
            let a = (s["start"] as? NSNumber)?.doubleValue ?? 0
            let b = (s["end"] as? NSNumber)?.doubleValue
            return (start: frame(a.isFinite ? a : 0), end: b.flatMap { $0.isFinite ? frame($0) : nil })
        }
        let bounded = { (v: Double?, lim: Double) -> Double in v.map { max(-lim, min(lim, $0)) } ?? 0 }
        gainDb = bounded(num("gainDb"), 200)
        fadeOutSec = bounded(num("fadeOutSec"), 1e6)
        totalSec = bounded(num("totalSec"), 1e6)
        highpassHz = bounded(num("highpassHz"), 1000)
    }
}

/// The maths stage, exactly tools/exs/convert-ref.mjs (renderJob, highpassCoeffs, gainFactor, fadeFrames).
enum RigConvertMath {
    struct Biquad { var b0, b1, b2, a1, a2: Double }

    /// RBJ high-pass, normalized by a0 (convert-ref.mjs highpassCoeffs; Q 0.707 = ffmpeg's `highpass` default).
    static func highpass(_ hz: Double, _ rate: Double, q: Double = 0.707) -> Biquad {
        let w0 = 2 * Double.pi * hz / rate
        let c = cos(w0)
        let alpha = sin(w0) / (2 * q)
        let a0 = 1 + alpha
        return Biquad(b0: (1 + c) / 2 / a0, b1: -(1 + c) / a0, b2: (1 + c) / 2 / a0, a1: (-2 * c) / a0,
                      a2: (1 - alpha) / a0)
    }

    /// JavaScript's `Number(x.toFixed(digits))` (0 ≤ digits ≤ 15, |x| < 1e15), exactly: the integer n nearest to
    /// x × 10^digits computed on the exact product (an exact tie goes away from zero, as toFixed), then n / 10^digits
    /// (one correctly rounded division = the parse of the decimal string). n6b-skeptic M1: `(x × 100).rounded()`
    /// rounds the already rounded product and differed from convert-ref.mjs on ~5 % of 0.005 steps (−12.495 dB) and
    /// by one frame on some fade starts (total − fade = 0.1281715 s).
    static func jsFixed(_ x: Double, _ digits: Int) -> Double {
        if x < 0 { return -jsFixed(-x, digits) }
        let scale = pow(10, Double(digits)) // exact for digits ≤ 22
        let p = x * scale
        let residual = (-p).addingProduct(x, scale) // fused: exactly x × scale − p
        let fl = p.rounded(.down)
        let frac = p - fl
        let n = frac > 0.5 ? fl + 1 : frac < 0.5 ? fl : (residual >= 0 ? fl + 1 : fl)
        return n / scale
    }

    /// × 10^(round2(dB)/20), or 1 below ffmpegArgs' 0.05 dB threshold (convert-ref.mjs gainFactor).
    static func gainFactor(_ db: Double) -> Double {
        guard db != 0, abs(db) >= 0.05 else { return 1 }
        return pow(10, jsFixed(db, 2) / 20)
    }

    /// afade t=out as ffmpeg derives it from st / d in microseconds (convert-ref.mjs fadeFrames: Math.round, which
    /// is .rounded() for these positive values).
    static func fadeFrames(total: Double, fade: Double, rate: Double) -> (start: Int, frames: Int)? {
        guard fade > 0, total > fade, total < 1e6, rate > 0, rate <= 1e6 else { return nil }
        let stUs = (jsFixed(total - fade, 6) * 1e6).rounded() // Number(toFixed(6)) × 1e6, rounded: the microsecond
        let dUs = (fade * 1e6).rounded()
        return (Int((stUs * rate / 1e6).rounded()), Int((dUs * rate / 1e6).rounded()))
    }

    /// Each segment clamped to a file of `n` frames (renderJob): [a, b) with 0 ≤ a ≤ b ≤ n. None = the whole file.
    static func clamp(_ segs: [(start: Int, end: Int?)], frames n: Int) -> [(Int, Int)] {
        let list: [(start: Int, end: Int?)] = segs.isEmpty ? [(start: 0, end: nil)] : segs
        return list.map { s in
            let a = max(0, min(n, s.start))
            let b = s.end.map { max(a, min(n, $0)) } ?? n
            return (a, b)
        }
    }

    /// Steps 2-5 over the cut segments (`parts[s][c]`: segment s, channel c, already cut): the high-pass per segment
    /// with its state reset, the join, the gain, the fade. Double precision throughout (a float32 biquad drifts ~5e-4).
    static func render(_ parts: [[[Double]]], rate: Double, job: RigConvertJob) -> [[Double]] {
        let channels = parts.first?.count ?? 0
        let total = parts.reduce(0) { $0 + ($1.first?.count ?? 0) }
        let hp = job.highpassHz > 0 ? highpass(job.highpassHz, rate) : nil
        let g = gainFactor(job.gainDb)
        let fade = fadeFrames(total: job.totalSec, fade: job.fadeOutSec, rate: rate)
        var out: [[Double]] = []
        out.reserveCapacity(channels)
        for c in 0..<channels {
            // one flat buffer per channel (unsafe pointers: the self-test runs a Debug build, where nested array
            // subscripts cost a uniqueness check per sample)
            var y = [Double](repeating: 0, count: total)
            y.withUnsafeMutableBufferPointer { yp in
                var k = 0
                for seg in parts {
                    seg[c].withUnsafeBufferPointer { xp in
                        var x1 = 0.0, x2 = 0.0, y1 = 0.0, y2 = 0.0
                        for v0 in xp {
                            var v = v0
                            if let h = hp {
                                let o = h.b0 * v + h.b1 * x1 + h.b2 * x2 - h.a1 * y1 - h.a2 * y2
                                x2 = x1
                                x1 = v
                                y2 = y1
                                y1 = o
                                v = o
                            }
                            yp[k] = v
                            k += 1
                        }
                    }
                }
                for t in 0..<total {
                    var v = yp[t] * g
                    if let f = fade {
                        let ramp = Double(f.start + f.frames - t) / Double(f.frames)
                        v *= max(0, min(1, ramp))
                    }
                    yp[t] = v
                }
            }
            out.append(y)
        }
        return out
    }
}

/// A cancel flag shared by a job and whoever cancels it.
final class RigConvertFlag {
    private let lock = NSLock()
    private var value = false
    var isSet: Bool {
        lock.lock()
        defer { lock.unlock() }
        return value
    }
    func set() {
        lock.lock()
        value = true
        lock.unlock()
    }
}

final class RigAudioConvert {
    /// Parallel jobs: cpus − 2, at least 1, at most 4 (core.mjs defaultJobs; 1.x's importer).
    static var jobs: Int { max(1, min(4, ProcessInfo.processInfo.activeProcessorCount - 2)) }
    /// Frames read, rendered and written per step (a cancel is seen between steps).
    static let chunk = 1 << 16

    private let queue: OperationQueue = {
        let q = OperationQueue()
        q.name = "rig.importer.convert"
        q.qualityOfService = .utility
        q.maxConcurrentOperationCount = RigAudioConvert.jobs
        return q
    }()
    /// Running and queued jobs by the page's id (main thread).
    private var flags: [Int: RigConvertFlag] = [:]
    /// n6b-skeptic S2: ids the page cancelled before their job was submitted (the convert message's scope check was
    /// still on fsQueue); cleared with cancelAll (a new page numbers its jobs from 1 again).
    private var cancelledEarly = Set<Int>()
    /// Self-test: every finished job's (dst, answer).
    var onFinished: ((String, [String: Any]) -> Void)?

    /// Queue `job`; `done` gets the answer on the main thread. `verify(dst)` is asked on the job's thread right
    /// before the final rename (the destination's folder still resolves inside the home: n6b-skeptic S3).
    func submit(id: Int, job: RigConvertJob, verify: @escaping (String) -> Bool = { _ in true },
                done: @escaping ([String: Any]) -> Void) {
        let flag = RigConvertFlag()
        if cancelledEarly.remove(id) != nil { flag.set() }
        flags[id] = flag
        queue.addOperation { [weak self] in
            let r = Self.run(job, cancelled: { flag.isSet }, verify: verify)
            DispatchQueue.main.async {
                self?.flags[id] = nil
                self?.onFinished?(job.dst, r)
                done(r)
            }
        }
    }

    func cancel(id: Int) {
        if let f = flags[id] {
            f.set()
        } else if cancelledEarly.count < 10_000 {
            cancelledEarly.insert(id)
        }
    }

    /// The importer page went away: every job stops (the core is gone, nobody reads their answers).
    func cancelAll() {
        flags.values.forEach { $0.set() }
        cancelledEarly.removeAll()
    }

    var running: Int { flags.count }

    // MARK: one job (on the queue)

    private struct Fail: Error { let msg: String }

    static func run(_ job: RigConvertJob, cancelled: () -> Bool,
                    verify: (String) -> Bool = { _ in true }) -> [String: Any] {
        let part = job.dst + ".part"
        if cancelled() { return ["ok": false, "msg": "cancelled", "cancelled": true] }
        do {
            let (parts, srcRate) = try decode(job, cancelled: cancelled)
            if cancelled() { return ["ok": false, "msg": "cancelled", "cancelled": true] }
            var y = RigConvertMath.render(parts, rate: srcRate, job: job)
            let rate = job.rate > 0 ? job.rate : srcRate
            if rate != srcRate { y = try resample(y, from: srcRate, to: rate) }
            if cancelled() { return ["ok": false, "msg": "cancelled", "cancelled": true] }
            unlink(part) // a .part a stopped run left (never followed: unlink removes a link itself)
            if job.format == "wav" {
                try writeWav(y, rate: rate, to: part, cancelled: cancelled)
            } else {
                try writeAac(y, rate: rate, bitrate: job.bitrate, to: part, cancelled: cancelled)
            }
            if cancelled() {
                unlink(part)
                return ["ok": false, "msg": "cancelled", "cancelled": true]
            }
            if !verify(job.dst) {
                unlink(part)
                return ["ok": false, "msg": "the destination folder moved out of My Samples"]
            }
            if Darwin.rename(part, job.dst) != 0 {
                let e = String(cString: strerror(errno))
                unlink(part)
                return ["ok": false, "msg": "rename: \(e)"]
            }
            return ["ok": true]
        } catch let f as Fail {
            unlink(part)
            if f.msg == "cancelled" { return ["ok": false, "msg": "cancelled", "cancelled": true] }
            return ["ok": false, "msg": f.msg]
        } catch {
            unlink(part)
            return ["ok": false, "msg": error.localizedDescription]
        }
    }

    /// The segments' frames as doubles, planar (`parts[s][c]`), and the source rate. At most 2 channels (AAC stereo).
    private static func decode(_ job: RigConvertJob, cancelled: () -> Bool) throws -> ([[[Double]]], Double) {
        let file: AVAudioFile
        do {
            file = try AVAudioFile(forReading: URL(fileURLWithPath: job.src), commonFormat: .pcmFormatFloat32,
                                   interleaved: false)
        } catch {
            throw Fail(msg: "cannot open \((job.src as NSString).lastPathComponent): \(error.localizedDescription)")
        }
        let fmt = file.processingFormat
        let rate = fmt.sampleRate
        let channels = min(2, Int(fmt.channelCount))
        guard channels > 0, rate > 0 else { throw Fail(msg: "no audio in \((job.src as NSString).lastPathComponent)") }
        let n = Int(file.length)
        guard let buf = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(chunk)) else {
            throw Fail(msg: "out of memory")
        }
        var parts: [[[Double]]] = []
        for (a, b) in RigConvertMath.clamp(job.segments, frames: n) {
            var seg = [[Double]](repeating: [], count: channels)
            for c in 0..<channels { seg[c].reserveCapacity(b - a) }
            var at = a
            file.framePosition = AVAudioFramePosition(a)
            while at < b {
                if cancelled() { throw Fail(msg: "cancelled") }
                let want = min(chunk, b - at)
                do {
                    try file.read(into: buf, frameCount: AVAudioFrameCount(want))
                } catch {
                    let name = (job.src as NSString).lastPathComponent
                    throw Fail(msg: "cannot read \(name): \(error.localizedDescription)")
                }
                let got = Int(buf.frameLength)
                guard got > 0, let data = buf.floatChannelData else { break } // a short file: the clamp's job
                for c in 0..<channels {
                    let p = data[c]
                    for i in 0..<got { seg[c].append(Double(p[i])) }
                }
                at += got
            }
            parts.append(seg)
        }
        return (parts, rate)
    }

    /// Resample with AVAudioConverter (float32, mastering quality), trimmed or padded to round(n × to / from).
    private static func resample(_ x: [[Double]], from: Double, to: Double) throws -> [[Double]] {
        let channels = x.count
        let n = x.first?.count ?? 0
        let want = Int((Double(n) * to / from).rounded())
        guard n > 0 else { return x }
        guard let inFmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: from,
                                        channels: AVAudioChannelCount(channels), interleaved: false),
              let outFmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: to,
                                         channels: AVAudioChannelCount(channels), interleaved: false),
              let conv = AVAudioConverter(from: inFmt, to: outFmt),
              let input = AVAudioPCMBuffer(pcmFormat: inFmt, frameCapacity: AVAudioFrameCount(n)),
              let inData = input.floatChannelData
        else { throw Fail(msg: "no sample-rate converter \(from) → \(to)") }
        conv.sampleRateConverterQuality = AVAudioQuality.max.rawValue
        conv.sampleRateConverterAlgorithm = AVSampleRateConverterAlgorithm_Mastering
        for c in 0..<channels {
            let p = inData[c]
            for i in 0..<n { p[i] = Float(x[c][i]) }
        }
        input.frameLength = AVAudioFrameCount(n)
        var out = [[Double]](repeating: [], count: channels)
        for c in 0..<channels { out[c].reserveCapacity(want + 64) }
        var fed = false
        var failure: NSError?
        while true {
            guard let chunkBuf = AVAudioPCMBuffer(pcmFormat: outFmt, frameCapacity: AVAudioFrameCount(chunk)) else {
                throw Fail(msg: "out of memory")
            }
            let status = conv.convert(to: chunkBuf, error: &failure) { _, outStatus in
                if fed {
                    outStatus.pointee = .endOfStream
                    return nil
                }
                fed = true
                outStatus.pointee = .haveData
                return input
            }
            if status == .error { throw Fail(msg: "resample: \(failure?.localizedDescription ?? "failed")") }
            let got = Int(chunkBuf.frameLength)
            if got > 0, let d = chunkBuf.floatChannelData {
                for c in 0..<channels {
                    let p = d[c]
                    for i in 0..<got { out[c].append(Double(p[i])) }
                }
            }
            if status == .endOfStream || (got == 0 && fed) { break }
        }
        for c in 0..<channels {
            if out[c].count > want { out[c].removeLast(out[c].count - want) }
            while out[c].count < want { out[c].append(0) }
        }
        return out
    }

    /// 16-bit PCM WAV (rounded and clamped here, as ffmpeg's s16 output; no dither).
    private static func writeWav(_ y: [[Double]], rate: Double, to path: String, cancelled: () -> Bool) throws {
        let channels = y.count
        let n = y.first?.count ?? 0
        var fmt = AudioStreamBasicDescription(
            mSampleRate: rate, mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
            mBytesPerPacket: UInt32(2 * channels), mFramesPerPacket: 1, mBytesPerFrame: UInt32(2 * channels),
            mChannelsPerFrame: UInt32(channels), mBitsPerChannel: 16, mReserved: 0)
        var ref: ExtAudioFileRef?
        let url = URL(fileURLWithPath: path) as CFURL
        var st = ExtAudioFileCreateWithURL(url, kAudioFileWAVEType, &fmt, nil, AudioFileFlags.eraseFile.rawValue, &ref)
        guard st == noErr, let file = ref else { throw Fail(msg: "cannot create the WAV (OSStatus \(st))") }
        defer { ExtAudioFileDispose(file) }
        st = ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat,
                                     UInt32(MemoryLayout<AudioStreamBasicDescription>.size), &fmt)
        guard st == noErr else { throw Fail(msg: "WAV client format (OSStatus \(st))") }
        var at = 0
        var pcm = [Int16](repeating: 0, count: chunk * channels)
        while at < n {
            if cancelled() { throw Fail(msg: "cancelled") }
            let m = min(chunk, n - at)
            for i in 0..<m {
                for c in 0..<channels {
                    // half to even, as ffmpeg's s16 output (swresample: lrint(x × 32768), clipped)
                    let v = (y[c][at + i] * 32768).rounded(.toNearestOrEven)
                    pcm[i * channels + c] = Int16(max(-32768, min(32767, v)))
                }
            }
            st = pcm.withUnsafeMutableBytes { raw -> OSStatus in
                var abl = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
                    mNumberChannels: UInt32(channels), mDataByteSize: UInt32(m * channels * 2), mData: raw.baseAddress))
                return ExtAudioFileWrite(file, UInt32(m), &abl)
            }
            guard st == noErr else { throw Fail(msg: "WAV write (OSStatus \(st))") }
            at += m
        }
    }

    /// AAC in an MPEG-4 file. ExtAudioFile writes the encoder's priming and remainder into the file, so a decoder
    /// that honours them (AVAudioFile, Chromium's / WebKit's decodeAudioData on macOS) returns exactly the frames
    /// written; the app's onset trim removes what one that doesn't leaves at the start.
    private static func writeAac(_ y: [[Double]], rate: Double, bitrate: Int, to path: String,
                                 cancelled: () -> Bool) throws {
        let channels = y.count
        let n = y.first?.count ?? 0
        var fileFmt = AudioStreamBasicDescription()
        fileFmt.mFormatID = kAudioFormatMPEG4AAC
        fileFmt.mSampleRate = rate
        fileFmt.mChannelsPerFrame = UInt32(channels)
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        _ = AudioFormatGetProperty(kAudioFormatProperty_FormatInfo, 0, nil, &size, &fileFmt) // fills the AAC fields
        var ref: ExtAudioFileRef?
        let url = URL(fileURLWithPath: path) as CFURL
        var st = ExtAudioFileCreateWithURL(url, kAudioFileM4AType, &fileFmt, nil, AudioFileFlags.eraseFile.rawValue,
                                           &ref)
        guard st == noErr, let file = ref else { throw Fail(msg: "cannot create the m4a (OSStatus \(st))") }
        var disposed = false
        defer { if !disposed { ExtAudioFileDispose(file) } }
        guard let clientFmt = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate,
                                            channels: AVAudioChannelCount(channels), interleaved: false) else {
            throw Fail(msg: "no client format")
        }
        var client = clientFmt.streamDescription.pointee
        st = ExtAudioFileSetProperty(file, kExtAudioFileProperty_ClientDataFormat,
                                     UInt32(MemoryLayout<AudioStreamBasicDescription>.size), &client)
        guard st == noErr else { throw Fail(msg: "m4a client format (OSStatus \(st))") }
        // the bitrate is the encoder's property; then the converter config is reset so ExtAudioFile takes it
        var conv: AudioConverterRef?
        var csize = UInt32(MemoryLayout<AudioConverterRef?>.size)
        if ExtAudioFileGetProperty(file, kExtAudioFileProperty_AudioConverter, &csize, &conv) == noErr, let c = conv {
            var br = UInt32(bitrate)
            let s = AudioConverterSetProperty(c, kAudioConverterEncodeBitRate, UInt32(MemoryLayout<UInt32>.size), &br)
            if s == noErr {
                // a NULL CFArrayRef (the documented "re-read the converter" value). MAC26FIX: as a raw pointer,
                // not `CFArray?`: Swift 6.2 warned about taking the address of an Optional object reference; same
                // bytes (one pointer-sized zero), and nothing for ExtAudioFile to retain or release
                var config: UnsafeRawPointer? = nil
                _ = ExtAudioFileSetProperty(file, kExtAudioFileProperty_ConverterConfig,
                                            UInt32(MemoryLayout<UnsafeRawPointer?>.size), &config)
            } else {
                let why = "AAC bitrate \(bitrate) refused (OSStatus \(s)); the encoder's default is used"
                NSLog("rig importer: %@", why)
            }
        }
        guard let buf = AVAudioPCMBuffer(pcmFormat: clientFmt, frameCapacity: AVAudioFrameCount(chunk)),
              let data = buf.floatChannelData else { throw Fail(msg: "out of memory") }
        var at = 0
        while at < n {
            if cancelled() { throw Fail(msg: "cancelled") }
            let m = min(chunk, n - at)
            for c in 0..<channels {
                let p = data[c]
                for i in 0..<m { p[i] = Float(y[c][at + i]) }
            }
            buf.frameLength = AVAudioFrameCount(m)
            st = ExtAudioFileWrite(file, UInt32(m), buf.audioBufferList)
            guard st == noErr else { throw Fail(msg: "AAC encode (OSStatus \(st))") }
            at += m
        }
        disposed = true
        st = ExtAudioFileDispose(file) // writes the packet table (priming / remainder) and closes the file
        guard st == noErr else { throw Fail(msg: "m4a close (OSStatus \(st))") }
    }

    // MARK: self-test: the converter vectors (tools/exs/convert-vectors.json)

    /// The vectors' integer test signals (convert-ref.mjs `signal`), as floats (int16 / 32768), planar.
    static func signal(_ s: [String: Any]) -> [[Double]] {
        let frames = (s["frames"] as? NSNumber)?.intValue ?? 0
        let channels = (s["channels"] as? NSNumber)?.intValue ?? 1
        if (s["kind"] as? String) == "index" {
            var out = [[Double]]()
            for c in 0..<channels {
                out.append((0..<frames).map { i in
                    c == 0 ? Double(i & 0x7fff) / 32768 : c == 1 ? Double(i >> 15) / 32768 : 0
                })
            }
            return out
        }
        let seed = UInt32(truncatingIfNeeded: (s["seed"] as? NSNumber)?.int64Value ?? 1)
        var x: UInt32 = seed == 0 ? 1 : seed
        let amp = (s["amp"] as? NSNumber)?.intValue ?? 0
        let dc = (s["dc"] as? [NSNumber])?.map { $0.intValue } ?? []
        var flat = [Double](repeating: 0, count: frames * channels) // frame-major, as the generator steps
        flat.withUnsafeMutableBufferPointer { fp in
            for i in 0..<(frames * channels) {
                let c = i % channels
                x ^= x << 13
                x ^= x >> 17
                x ^= x << 5
                let v = ((Int(x >> 16) - 32768) * amp) / 32768 + (c < dc.count ? dc[c] : 0)
                fp[i] = Double(max(-32768, min(32767, v))) / 32768
            }
        }
        var out = [[Double]]()
        for c in 0..<channels { out.append(stride(from: c, to: frames * channels, by: channels).map { flat[$0] }) }
        return out
    }

    /// Replay every vector through the maths stage: frames and the cut map exact, the gain / fade / coefficients as
    /// stated, every check and the RMS within `tolerances.native`. → (ok, one line, the worst |error|).
    static func replayVectors(_ url: URL) -> (ok: Bool, detail: String, worst: Double) {
        guard let data = try? Data(contentsOf: url),
              let doc = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let vectors = doc["vectors"] as? [[String: Any]], !vectors.isEmpty else {
            return (false, "cannot read \(url.path)", .infinity)
        }
        let tol = ((doc["tolerances"] as? [String: Any])?["native"] as? NSNumber)?.doubleValue ?? 1e-5
        var bad: [String] = []
        var worst = 0.0
        for v in vectors {
            let id = v["id"] as? String ?? "?"
            guard let rate = (v["rate"] as? NSNumber)?.doubleValue, let sig = v["signal"] as? [String: Any],
                  var jobD = v["job"] as? [String: Any], let ex = v["expect"] as? [String: Any] else {
                bad.append("\(id): malformed")
                continue
            }
            jobD["src"] = ""
            jobD["dst"] = ""
            jobD["format"] = "wav"
            guard let job = RigConvertJob(jobD) else {
                bad.append("\(id): job")
                continue
            }
            let input = signal(sig)
            let n = input.first?.count ?? 0
            let segs = RigConvertMath.clamp(job.segments, frames: n)
            var cuts: [[Int]] = []
            var k = 0
            var parts: [[[Double]]] = []
            for (a, b) in segs {
                cuts.append([k, a, b - a])
                k += b - a
                parts.append(input.map { Array($0[a..<b]) })
            }
            let y = RigConvertMath.render(parts, rate: rate, job: job)
            var problems: [String] = []
            if (ex["frames"] as? NSNumber)?.intValue != y.first?.count {
                problems.append("frames \(y.first?.count ?? -1)")
            }
            let wantCuts = (ex["cuts"] as? [[NSNumber]])?.map { $0.map { $0.intValue } } ?? []
            if wantCuts != cuts { problems.append("cuts \(cuts)") }
            if let g = (ex["gain"] as? NSNumber)?.doubleValue, abs(g - RigConvertMath.gainFactor(job.gainDb)) > 1e-12 {
                problems.append("gain")
            }
            let fade = RigConvertMath.fadeFrames(total: job.totalSec, fade: job.fadeOutSec, rate: rate)
            if let f = ex["fade"] as? [String: Any] {
                let s = (f["start"] as? NSNumber)?.intValue, fr = (f["frames"] as? NSNumber)?.intValue
                if fade == nil || fade!.start != s || fade!.frames != fr {
                    problems.append("fade \(String(describing: fade))")
                }
            } else if fade != nil {
                problems.append("fade not expected")
            }
            if let h = ex["highpass"] as? [String: Any] {
                let mine = RigConvertMath.highpass(job.highpassHz, rate)
                let pairs: [(String, Double)] = [("b0", mine.b0), ("b1", mine.b1), ("b2", mine.b2), ("a1", mine.a1),
                                                 ("a2", mine.a2)]
                for (k2, val) in pairs where abs(((h[k2] as? NSNumber)?.doubleValue ?? .nan) - val) > 1e-12 {
                    problems.append("highpass \(k2)")
                }
            }
            for chk in (ex["checks"] as? [[Any]]) ?? [] {
                guard chk.count == 2, let f = (chk[0] as? NSNumber)?.intValue, let vals = chk[1] as? [NSNumber],
                      f >= 0, f < (y.first?.count ?? 0) else {
                    problems.append("check out of range")
                    continue
                }
                for (c, want) in vals.enumerated() where c < y.count {
                    let e = abs(y[c][f] - want.doubleValue)
                    worst = max(worst, e)
                    if e > tol { problems.append("frame \(f) ch\(c) off by \(e)") }
                }
            }
            for (c, want) in ((ex["rms"] as? [NSNumber]) ?? []).enumerated() where c < y.count {
                let m = y[c].isEmpty ? 0 : sqrt(y[c].reduce(0) { $0 + $1 * $1 } / Double(y[c].count))
                let e = abs(m - want.doubleValue)
                worst = max(worst, e)
                if e > tol { problems.append("rms ch\(c) off by \(e)") }
            }
            if !problems.isEmpty { bad.append("\(id): \(problems.prefix(3).joined(separator: ", "))") }
        }
        // n6b-skeptic M1: convert-ref.mjs's toFixed rounding where rounding the rounded product differs (exact ties
        // included); the values are V8's
        let spots: [(Double, Int, Double)] = [(1.125, 2, 1.13), (-1.125, 2, -1.13), (-12.495, 2, -12.49),
                                              (0.145, 2, 0.14), (-99.985, 2, -99.98), (1.0078125, 6, 1.007813)]
        for (x, d, want) in spots where RigConvertMath.jsFixed(x, d) != want { bad.append("toFixed(\(x), \(d))") }
        if RigConvertMath.fadeFrames(total: 0.3781715, fade: 0.25, rate: 96000)?.start != 12304 {
            bad.append("fade start for 0.3781715 s")
        }
        if abs(RigConvertMath.gainFactor(-12.495) - 0.237410542273496) > 1e-12 { bad.append("gain −12.495 dB") }
        let ok = bad.isEmpty
        let worstText = String(format: "%.2e", worst)
        let detail = ok ? "\(vectors.count) vectors: frames and cuts exact, worst |error| \(worstText) (tol. \(tol))"
            : "\(bad.count) of \(vectors.count) vectors off: " + bad.prefix(3).joined(separator: "; ")
        return (ok, detail, worst)
    }
}
#endif
