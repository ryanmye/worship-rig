// SOUNDS (Rig 2.3, plugin API 1.2 `sounds`, D71): the rules of a plugin's recordings, with no WebKit in them, so
// tools/plugins/swift-unit.sh runs each one (tests/plugins/sounds.swift). RigPluginSounds.swift is the feature itself.
//
//   RigPluginSoundSpec     one entry of the manifest's `sounds` (a file of the package)
//   RigPluginSoundPolicy   Rig's limits, and the static checks of each sounds.* call
//   RigSoundCheck          is this file a recording Rig can play: decoded whole once, in pieces, off the main thread
//   RigPluginSoundStore    the user's own sounds of one plugin: copies in <plugin folder>/.sounds, with their index
#if os(macOS)
import AudioToolbox
import Foundation

struct RigPluginSoundSpec: Equatable {
    let id: String
    let file: String
    let label: String
    let loop: Bool
    let gain: Double
    let credit: String
}

enum RigPluginSoundPolicy {
    static let methods: Set<String> = ["sounds.list", "sounds.play", "sounds.set", "sounds.stop", "sounds.import",
                                       "sounds.remove"]
    static let idPattern = #"[a-z0-9][a-z0-9-]{0,31}"#
    /// The user's own sounds' ids start so; a manifest's may not.
    static let userPrefix = "u-"
    static let extensions: Set<String> = ["wav", "flac", "m4a", "aac", "mp3", "caf", "aif", "aiff"]
    static let bundledMax = 32
    /// from API 1.3 (Rig 2.4); Rig 2.3 refuses more than 32, so an older `api` keeps that
    static let bundledMax13 = 64
    /// from API 1.6 (Rig 2.8, D95)
    static let bundledMax16 = 320
    static let labelMax = 64
    /// The answer to sounds.list from API 1.6 (each other message stays at 64 KiB): 320 of the package's and 100 of the
    /// user's, every label 64 characters of 4 bytes, come to about 170 KiB.
    static let listBytes = 256 * 1024
    static let creditMax = 200
    /// What the core plays at once: per plugin (sound_voice.h kPerOwner).
    static let playingMax = 6
    static let secMax = 900.0
    static let secMin = 0.05
    static let rates = 8000.0...192_000.0
    static let fadeMax = 30.0
    /// The package's limits when it declares sounds: a declared sound file, and everything together.
    static let packageFileMax = 64 << 20
    static let packageMax: Int64 = 256 << 20
    /// The user's own: a file, how many, all of one plugin's.
    static let userFileMax = 320 << 20
    static let userCountMax = 100
    static let userQuota: Int64 = 1 << 30

    static func validId(_ s: String) -> Bool { RigPluginManifest.matches(s, idPattern) }

    static func validFile(_ p: String) -> Bool {
        RigPluginManifest.validRelativePath(p) && p.contains(".")
            && extensions.contains(p.split(separator: ".").last.map { $0.lowercased() } ?? "")
    }

    /// nil when `args` is a valid call of `method`; else the code and the words (fields it doesn't know are ignored).
    /// `minor`: the plugin's own API minor; `pos` (SURROUND, D75) needs 1.4.
    static func check(_ method: String, _ a: [String: Any],
                      minor: Int = RigPluginAPI.minor) -> (code: String, message: String)? {
        func bad(_ why: String) -> (String, String) { ("invalid", "\(method): \(why)") }
        func range(_ k: String, _ hi: Double) -> Bool {
            guard let v = a[k] else { return true }
            guard let d = RigPluginPlayPolicy.number(v) else { return false }
            return d >= 0 && d <= hi
        }
        switch method {
        case "sounds.play", "sounds.set", "sounds.remove", "sounds.stop":
            if method != "sounds.stop" || a["id"] != nil {
                guard let id = a["id"] as? String, !(a["id"] is NSNumber), validId(id) else {
                    return bad("id is a sound's id")
                }
            }
        default:
            return nil
        }
        if !range("gain", 1) { return bad("gain is 0 to 1") }
        if !range("room", 1) { return bad("room is 0 to 1") }
        if !range("fade", fadeMax) { return bad("fade is 0 to \(Int(fadeMax)) seconds") }
        if !range("offset", secMax) { return bad("offset is 0 to \(Int(secMax)) seconds") }
        if let l = a["loop"], !RigPluginSession.isBool(l) { return bad("loop is true or false") }
        if method == "sounds.play" || method == "sounds.set", let p = a["pos"] {
            if minor < 4 { return bad("pos needs plugin API 1.4 (set api to \"1.4\")") }
            if (p as? String) != "around" || p is NSNumber, let why = RigPluginPlayPolicy.checkPos(p) {
                return bad("pos: \(why) or \"around\"")
            }
            if a["secs"] != nil {
                guard let s = RigPluginPlayPolicy.number(a["secs"]), s >= Double(RigPluginPlayPolicy.spotSecMin),
                      s <= Double(RigPluginPlayPolicy.spotSecMax) else {
                    return bad("secs is \(RigPluginPlayPolicy.spotSecMin) to \(RigPluginPlayPolicy.spotSecMax)")
                }
            }
        }
        if method == "sounds.set", a["gain"] == nil, a["room"] == nil, a["pos"] == nil {
            return bad("gain or room is missing")
        }
        return nil
    }
}

/// What a check found (kept with the file: the core plays exactly `frames`).
struct RigSoundInfo: Equatable {
    let frames: Int64
    let rate: Double
    let channels: Int
    let bytes: Int64
    var seconds: Double { rate > 0 ? Double(frames) / rate : 0 }

    var record: [String: Any] {
        ["frames": NSNumber(value: frames), "rate": rate, "channels": channels, "bytes": NSNumber(value: bytes)]
    }
    init(frames: Int64, rate: Double, channels: Int, bytes: Int64) {
        self.frames = frames
        self.rate = rate
        self.channels = channels
        self.bytes = bytes
    }
    init?(_ r: [String: Any]?) {
        guard let r, let f = (r["frames"] as? NSNumber)?.int64Value, let s = (r["rate"] as? NSNumber)?.doubleValue,
              let c = (r["channels"] as? NSNumber)?.intValue, let b = (r["bytes"] as? NSNumber)?.int64Value,
              f > 0, s > 0, c == 1 || c == 2, b > 0 else { return nil }
        self.init(frames: f, rate: s, channels: c, bytes: b)
    }
}

struct RigSoundError: Error, Equatable {
    /// In plain words, after the file's name: "it is …".
    let message: String
}

enum RigSoundCheck {
    /// The whole file is decoded once (nothing kept): a damaged, protected or silent-by-header file is found here, not
    /// on stage. Never on the main thread: 15 minutes take about a second.
    static func check(_ url: URL, maxBytes: Int) -> Result<RigSoundInfo, RigSoundError> {
        func no(_ why: String) -> Result<RigSoundInfo, RigSoundError> { .failure(RigSoundError(message: why)) }
        var st = stat()
        guard lstat(url.path, &st) == 0 else { return no("it can’t be found") }
        guard (st.st_mode & S_IFMT) == S_IFREG else { return no("it isn’t a file") }
        guard st.st_size > 0 else { return no("it is empty") }
        guard st.st_size <= Int64(maxBytes) else { return no("it is over \(maxBytes >> 20) MB") }
        let unreadable = { () -> Result<RigSoundInfo, RigSoundError> in
            no(isProtected(url) ? "it is copy-protected (DRM), so other apps can’t play it"
                : "it is damaged, or not a kind of audio file Worship Rig can play")
        }
        var ref: ExtAudioFileRef?
        guard ExtAudioFileOpenURL(url as CFURL, &ref) == noErr, let f = ref else { return unreadable() }
        defer { ExtAudioFileDispose(f) }
        var src = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        guard ExtAudioFileGetProperty(f, kExtAudioFileProperty_FileDataFormat, &size, &src) == noErr else {
            return unreadable()
        }
        let channels = Int(src.mChannelsPerFrame)
        guard channels == 1 || channels == 2 else {
            return no("it has \(channels) channels (only mono and stereo files can be used)")
        }
        guard RigPluginSoundPolicy.rates.contains(src.mSampleRate) else {
            return no("its sample rate is \(Int(src.mSampleRate)) Hz (8000 to 192000 can be used)")
        }
        var client = AudioStreamBasicDescription(
            mSampleRate: src.mSampleRate, mFormatID: kAudioFormatLinearPCM,
            mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked, mBytesPerPacket: UInt32(4 * channels),
            mFramesPerPacket: 1, mBytesPerFrame: UInt32(4 * channels), mChannelsPerFrame: UInt32(channels),
            mBitsPerChannel: 32, mReserved: 0)
        guard ExtAudioFileSetProperty(f, kExtAudioFileProperty_ClientDataFormat,
                                      UInt32(MemoryLayout<AudioStreamBasicDescription>.size), &client) == noErr else {
            return unreadable()
        }
        let most = Int64(RigPluginSoundPolicy.secMax * src.mSampleRate)
        let chunk: UInt32 = 32768
        var buf = [Float](repeating: 0, count: Int(chunk) * channels)
        var frames: Int64 = 0
        while true {
            var n = chunk
            let status: OSStatus = buf.withUnsafeMutableBytes { raw in
                var list = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
                    mNumberChannels: UInt32(channels), mDataByteSize: UInt32(raw.count), mData: raw.baseAddress))
                return ExtAudioFileRead(f, &n, &list)
            }
            guard status == noErr else { return unreadable() }
            if n == 0 { break }
            frames += Int64(n)
            if frames > most { return no("it is over \(Int(RigPluginSoundPolicy.secMax / 60)) minutes long") }
        }
        let info = RigSoundInfo(frames: frames, rate: src.mSampleRate, channels: channels, bytes: Int64(st.st_size))
        guard info.seconds >= RigPluginSoundPolicy.secMin else { return no("it has no sound in it") }
        return .success(info)
    }

    /// A FairPlay file's MP4 boxes name their protection ("drms" / "sinf"); asked only once a file didn't play.
    static func isProtected(_ url: URL) -> Bool {
        guard ["m4a", "m4p", "m4b", "mp4", "aac"].contains(url.pathExtension.lowercased()),
              let d = try? Data(contentsOf: url, options: .alwaysMapped) else { return false }
        return d.range(of: Data("drms".utf8)) != nil || d.range(of: Data("sinf".utf8)) != nil
    }
}

/// One of the user's own sounds.
struct RigUserSound: Equatable {
    let id: String
    let label: String
    let file: String
    let info: RigSoundInfo
    /// How it plays unless the plugin says: a long recording is a bed, a short one a one-shot.
    var loop: Bool { info.seconds >= 10 }
}

/// SOUNDFOLDER (D117): the folder the user chose for a plugin, and what came of each file in it.
struct RigSoundFolder: Codable, Equatable {
    /// `id`: its sound here ("" when there is none: refused, or taken away since). `why`: why it was refused.
    struct Seen: Codable, Equatable {
        var id = ""
        var size: Int64
        var time: Double
        var why: String?
    }
    var path: String
    var bookmark: Data?
    var files: [String: Seen] = [:]

    init(_ url: URL) {
        path = url.path
        bookmark = try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
    }
    /// Where it is now: a renamed or moved folder is found again; nil when it isn't there (never asks, mounts nothing).
    func url() -> URL? {
        var stale = false
        let found = bookmark.flatMap {
            try? URL(resolvingBookmarkData: $0, options: [.withoutUI, .withoutMounting], relativeTo: nil,
                     bookmarkDataIsStale: &stale)
        }
        for u in [found, URL(fileURLWithPath: path, isDirectory: true)].compactMap({ $0 }) {
            var dir: ObjCBool = false
            if FileManager.default.fileExists(atPath: u.path, isDirectory: &dir), dir.boolValue { return u }
        }
        return nil
    }
}

/// Every method runs on RigPluginSounds' one work queue. The folder's name starts with a dot: an update of the plugin
/// (RigPluginStore.commit) leaves it, and so does an older Rig; Remove deletes it with the plugin's folder.
final class RigPluginSoundStore {
    let dir: URL
    private let base: URL
    private var indexURL: URL { dir.appendingPathComponent("index.json") }

    init(pluginFolder: URL) {
        base = pluginFolder
        dir = pluginFolder.appendingPathComponent(".sounds", isDirectory: true)
    }

    func url(_ s: RigUserSound) -> URL { dir.appendingPathComponent(s.file) }
    func isThere(_ s: RigUserSound) -> Bool { FileManager.default.isReadableFile(atPath: url(s).path) }

    func list() -> [RigUserSound] {
        guard let d = RigPluginFiles.readSmall(base, "installed.json", max: 1 << 20), !d.isEmpty,
              let t = try? Data(contentsOf: indexURL), t.count <= 1 << 20,
              let a = (try? JSONSerialization.jsonObject(with: t)) as? [[String: Any]] else { return [] }
        return a.prefix(RigPluginSoundPolicy.userCountMax).compactMap { e in
            guard let id = e["id"] as? String, RigPluginSoundPolicy.validId(id),
                  id.hasPrefix(RigPluginSoundPolicy.userPrefix), let label = e["label"] as? String,
                  let file = e["file"] as? String, RigPluginManifest.validRelativePath(file), !file.contains("/"),
                  let info = RigSoundInfo(e) else { return nil }
            return RigUserSound(id: id, label: RigPluginText.display(label, max: RigPluginSoundPolicy.labelMax),
                                file: file, info: info)
        }
    }

    private func save(_ l: [RigUserSound]) -> Bool {
        let a: [[String: Any]] = l.map { s in
            s.info.record.merging(["id": s.id, "label": s.label, "file": s.file]) { x, _ in x }
        }
        guard let d = try? JSONSerialization.data(withJSONObject: a, options: [.sortedKeys]) else { return false }
        return (try? d.write(to: indexURL, options: .atomic)) != nil
    }

    static func used(_ l: [RigUserSound]) -> Int64 { l.reduce(0) { $0 + $1.info.bytes } }

    /// Copy one picked file in and check the copy. `free`: the disk's free bytes (tests); it must keep `floor`.
    func add(_ src: URL, quota: Int64 = RigPluginSoundPolicy.userQuota,
             maxBytes: Int = RigPluginSoundPolicy.userFileMax, free: Int64? = nil,
             floor: Int64 = 2 << 30) -> Result<RigUserSound, RigSoundError> {
        func no(_ why: String) -> Result<RigUserSound, RigSoundError> { .failure(RigSoundError(message: why)) }
        let ext = src.pathExtension.lowercased()
        if ext == "m4p" { return no("it is copy-protected (DRM), so other apps can’t play it") }
        guard RigPluginSoundPolicy.extensions.contains(ext) else {
            return no("it isn’t a WAV, AIFF, FLAC, M4A, AAC, MP3 or CAF file")
        }
        var all = list()
        guard all.count < RigPluginSoundPolicy.userCountMax else {
            return no("the plugin already has \(RigPluginSoundPolicy.userCountMax) of your sounds: remove one first")
        }
        let real = src.resolvingSymlinksInPath() // the user picked an alias or a link: its file
        guard let size = ((try? FileManager.default.attributesOfItem(atPath: real.path))?[.size] as? NSNumber)?.int64Value
        else { return no("it can’t be found") }
        guard size <= Int64(maxBytes) else { return no("it is over \(maxBytes >> 20) MB") }
        guard Self.used(all) + size <= quota else {
            return no("your sounds for this plugin would be over \(quota >> 20) MB: remove one first")
        }
        let room = free ?? ((try? base.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?
            .volumeAvailableCapacityForImportantUsage ?? Int64.max)
        guard room - size >= floor else { return no("this Mac’s disk is almost full") }
        let fm = FileManager.default
        guard fm.fileExists(atPath: base.appendingPathComponent("installed.json").path) else {
            return no("the plugin was removed")
        }
        if !fm.fileExists(atPath: dir.path) {
            try? fm.createDirectory(at: dir, withIntermediateDirectories: false,
                                    attributes: [.posixPermissions: 0o700])
        }
        let id = RigPluginSoundPolicy.userPrefix
            + UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "").prefix(12)
        let file = "\(id).\(ext)"
        let dst = dir.appendingPathComponent(file)
        do { try fm.copyItem(at: real, to: dst) } catch { return no("it can’t be copied: \(error.localizedDescription)") }
        try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: dst.path)
        switch RigSoundCheck.check(dst, maxBytes: maxBytes) {
        case .failure(let e):
            try? fm.removeItem(at: dst)
            return .failure(e)
        case .success(let info):
            var label = RigPluginText.display(src.deletingPathExtension().lastPathComponent,
                                              max: RigPluginSoundPolicy.labelMax)
            if label.isEmpty { label = "Sound" }
            let s = RigUserSound(id: id, label: label, file: file, info: info)
            all.append(s)
            guard save(all) else {
                try? fm.removeItem(at: dst)
                return no("it can’t be saved")
            }
            return .success(s)
        }
    }

    // MARK: SOUNDFOLDER (D117)

    private var folderURL: URL { dir.appendingPathComponent("folder.json") }

    func folder() -> RigSoundFolder? {
        guard let d = try? Data(contentsOf: folderURL), d.count <= 1 << 20 else { return nil }
        return try? JSONDecoder().decode(RigSoundFolder.self, from: d)
    }

    /// nil: follow none any more; its sounds stay, as if they had been added by hand.
    @discardableResult func setFolder(_ f: RigSoundFolder?) -> Bool {
        let fm = FileManager.default
        guard let f else { return (try? fm.removeItem(at: folderURL)) != nil }
        guard fm.fileExists(atPath: base.appendingPathComponent("installed.json").path) else { return false }
        if !fm.fileExists(atPath: dir.path) {
            try? fm.createDirectory(at: dir, withIntermediateDirectories: false,
                                    attributes: [.posixPermissions: 0o700])
        }
        guard let d = try? JSONEncoder().encode(f) else { return false }
        return (try? d.write(to: folderURL, options: .atomic)) != nil
    }

    struct Followed: Equatable {
        /// Is the folder there? When it isn't, nothing changes.
        var there = false
        var added: [String] = [], removed: [String] = []
        /// A file changed a moment ago: it may still be written. Look again.
        var later = false
    }

    /// The sounds become what the folder holds: a new file is copied in, a changed one replaced, one that is gone goes.
    /// Only sounds that came from the folder are ever removed. A file that was refused is tried again once it changes.
    /// On one APFS disk the copy is a clone and takes no room.
    func follow(settle: TimeInterval = 2, now: Date = Date(), free: Int64? = nil) -> Followed {
        var out = Followed()
        guard var f = folder(), let at = f.url() else { return out }
        let was = f
        let keys: Set<URLResourceKey> = [.isRegularFileKey, .fileSizeKey, .contentModificationDateKey]
        guard let all = try? FileManager.default.contentsOfDirectory(at: at, includingPropertiesForKeys: Array(keys),
                                                                     options: .skipsHiddenFiles) else { return out }
        out.there = true
        var here = Set<String>()
        var mine = list()
        for u in all.sorted(by: { $0.lastPathComponent < $1.lastPathComponent })
        where RigPluginSoundPolicy.extensions.contains(u.pathExtension.lowercased()) {
            guard let v = try? u.resourceValues(forKeys: keys), v.isRegularFile == true, let size = v.fileSize,
                  let date = v.contentModificationDate else { continue }
            let name = u.lastPathComponent, time = date.timeIntervalSince1970
            here.insert(name)
            let old = f.files[name]
            if let old, old.size == Int64(size), abs(old.time - time) < 0.01 { continue }
            if now.timeIntervalSince1970 - time < settle, time <= now.timeIntervalSince1970 + settle {
                out.later = true
                continue
            }
            var seen = RigSoundFolder.Seen(size: Int64(size), time: time)
            let label = RigPluginText.display(u.deletingPathExtension().lastPathComponent,
                                              max: RigPluginSoundPolicy.labelMax)
            // the same file, added by hand before: that one it is
            if old == nil, let s = mine.first(where: { s in s.label == label && s.info.bytes == Int64(size)
                && isThere(s) && !f.files.values.contains { $0.id == s.id } }) {
                seen.id = s.id
            } else {
                switch add(u, free: free) {
                case .success(let s):
                    seen.id = s.id
                    out.added.append(s.id)
                case .failure(let e):
                    seen.why = e.message
                }
                // the old one goes only when the new one is good
                if let o = old?.id, !o.isEmpty {
                    if seen.id.isEmpty { seen.id = o } else if remove(o) { out.removed.append(o) }
                }
                mine = list()
            }
            f.files[name] = seen
        }
        for (name, seen) in f.files where !here.contains(name) {
            if !seen.id.isEmpty, remove(seen.id) { out.removed.append(seen.id) }
            f.files[name] = nil
        }
        if f != was { setFolder(f) }
        return out
    }

    /// False: no such sound.
    func remove(_ id: String) -> Bool {
        var all = list()
        guard let i = all.firstIndex(where: { $0.id == id }) else { return false }
        let s = all.remove(at: i)
        _ = save(all)
        try? FileManager.default.removeItem(at: url(s))
        return true
    }
}
#endif
