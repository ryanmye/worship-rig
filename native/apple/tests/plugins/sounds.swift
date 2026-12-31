// SOUNDS (Rig 2.3, plugin API 1.2 `sounds`, D71): the session's sounds.* gate, the check every recording goes through
// (wav, aiff, caf, flac, m4a, mp3-less: this Mac encodes no MP3; damaged, protected, too long, odd ones), the package's
// limits, and the user's own copies. Every audio file here is a tone made by the test. Compiled by swift-unit.sh.
import AudioToolbox
import Foundation

private func soundManifest(_ sounds: [[String: Any]]? = nil, perms: [String: Any] = ["sounds": true],
                           id: String = "org.example.s") -> [String: Any] {
    var o: [String: Any] = ["api": "1.2", "id": id, "name": "Weather", "version": "1.0.0", "kind": "integration",
                            "minRig": "2.0.0", "entry": "main.js", "author": "a", "license": "MIT",
                            "permissions": perms, "integration": [String: Any]()]
    if let sounds { o["sounds"] = sounds }
    return o
}

private func soundSession(_ perms: [String: Any] = ["sounds": true]) -> RigPluginSession {
    guard case .success(let m) = RigPluginManifest.parse(
        try! JSONSerialization.data(withJSONObject: soundManifest(perms: perms)), rigVersion: "2.3.0") else {
        fatalError("sounds manifest")
    }
    let s = RigPluginSession(manifest: m, limits: RigPluginLimits(), rigVersion: "2.3.0",
                             extraMethods: RigPluginSoundPolicy.methods)
    _ = s.receive(up, now: 0)
    _ = s.receive(msg(#"{"v":1,"t":"hello","api":"1.2","id":"org.example.s","version":"1.0.0"}"#), now: 0)
    return s
}

private func passed(_ out: [RigPluginSession.Output]) -> String? {
    for case .hostCall(_, let m, _) in out { return m }
    return nil
}

/// A tone, written by the system's own encoder. nil: this Mac can't write that kind.
@discardableResult
private func tone(_ url: URL, sec: Double, rate: Double = 44100, channels: UInt32 = 1,
                  type: AudioFileTypeID = kAudioFileWAVEType, format: AudioFormatID = kAudioFormatLinearPCM) -> URL? {
    var file = AudioStreamBasicDescription()
    file.mSampleRate = rate
    file.mFormatID = format
    file.mChannelsPerFrame = channels
    if format == kAudioFormatLinearPCM {
        file.mFormatFlags = kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked
            | (type == kAudioFileAIFFType ? kAudioFormatFlagIsBigEndian : 0)
        file.mBitsPerChannel = 16
        file.mBytesPerFrame = 2 * channels
        file.mFramesPerPacket = 1
        file.mBytesPerPacket = 2 * channels
    } else if format == kAudioFormatFLAC {
        file.mFormatFlags = kAppleLosslessFormatFlag_16BitSourceData
    }
    var ref: ExtAudioFileRef?
    guard ExtAudioFileCreateWithURL(url as CFURL, type, &file, nil, AudioFileFlags.eraseFile.rawValue, &ref) == noErr,
          let f = ref else { return nil }
    var client = AudioStreamBasicDescription(
        mSampleRate: rate, mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked, mBytesPerPacket: 4 * channels,
        mFramesPerPacket: 1, mBytesPerFrame: 4 * channels, mChannelsPerFrame: channels, mBitsPerChannel: 32,
        mReserved: 0)
    guard ExtAudioFileSetProperty(f, kExtAudioFileProperty_ClientDataFormat,
                                  UInt32(MemoryLayout<AudioStreamBasicDescription>.size), &client) == noErr else {
        ExtAudioFileDispose(f)
        return nil
    }
    let total = Int(sec * rate), chunk = 65536
    var buf = [Float](repeating: 0, count: chunk * Int(channels))
    var at = 0
    while at < total {
        let n = min(chunk, total - at)
        for i in 0..<n {
            let v = Float(0.4 * sin(2 * Double.pi * 440 * Double(at + i) / rate))
            for c in 0..<Int(channels) { buf[i * Int(channels) + c] = v }
        }
        let st: OSStatus = buf.withUnsafeMutableBytes { raw in
            var l = AudioBufferList(mNumberBuffers: 1, mBuffers: AudioBuffer(
                mNumberChannels: channels, mDataByteSize: UInt32(n * Int(channels) * 4), mData: raw.baseAddress))
            return ExtAudioFileWrite(f, UInt32(n), &l)
        }
        if st != noErr { break }
        at += n
    }
    ExtAudioFileDispose(f)
    return at >= total ? url : nil
}

private func why(_ r: Result<RigSoundInfo, RigSoundError>) -> String {
    if case .failure(let e) = r { return e.message }
    return ""
}

func testSounds(_ scratch: String) {
    let fm = FileManager.default
    let dir = URL(fileURLWithPath: scratch).appendingPathComponent("sounds-\(UUID().uuidString)", isDirectory: true)
    try! fm.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: dir) }
    testSoundSession()
    testSoundCheck(dir)
    testSoundPackage(dir)
    testSoundStore(dir)
}

private func testSoundSession() {
    let none = soundSession([:])
    for (i, x) in RigPluginSoundPolicy.methods.sorted().enumerated() {
        expect(errCode(none.receive(call(i + 1, x, #"{"id":"rain","gain":1}"#), now: 1)) == "no-permission",
               "sounds: \(x) needs the permission")
    }
    expect(none.soundEvent("sounds.changed", [:]) == nil, "sounds: no event without the permission")

    let s = soundSession()
    var n = 10, t = 0.0
    func go(_ m: String, _ a: String) -> [RigPluginSession.Output] {
        n += 1
        t += 5
        let out = s.receive(call(n, m, a), now: t)
        s.answered(n)
        return out
    }
    for ok in [("sounds.list", "{}"), ("sounds.play", #"{"id":"rain"}"#), ("sounds.stop", "{}"),
               ("sounds.play", #"{"id":"u-1f","gain":0,"fade":30,"offset":900,"loop":false,"room":1,"later":2}"#),
               ("sounds.set", #"{"id":"rain","gain":0.5}"#), ("sounds.set", #"{"id":"rain","room":0}"#),
               ("sounds.stop", #"{"id":"rain","fade":0}"#), ("sounds.remove", #"{"id":"u-1f"}"#)] {
        expect(passed(go(ok.0, ok.1)) == ok.0, "sounds: \(ok.0) \(ok.1)")
    }
    for bad in [("sounds.play", "{}"), ("sounds.play", #"{"id":7}"#), ("sounds.play", #"{"id":"../x"}"#),
                ("sounds.play", #"{"id":"rain","gain":1.1}"#), ("sounds.play", #"{"id":"rain","gain":true}"#),
                ("sounds.play", #"{"id":"rain","fade":31}"#), ("sounds.play", #"{"id":"rain","offset":-1}"#),
                ("sounds.play", #"{"id":"rain","loop":1}"#), ("sounds.play", #"{"id":"rain","room":"some"}"#),
                ("sounds.set", #"{"id":"rain"}"#), ("sounds.set", #"{"gain":1}"#), ("sounds.stop", #"{"id":""}"#),
                ("sounds.remove", "{}")] {
        expect(errCode(go(bad.0, bad.1)) == "invalid", "sounds: \(bad.0) \(bad.1) is invalid")
    }

    // import: only just after the user's own input on the panel or in the window, once for each
    expect(errCode(s.receive(call(200, "sounds.import", "{}"), now: 500)) == "refused", "sounds: no picker by itself")
    s.userInput(now: 510)
    expect(passed(s.receive(call(201, "sounds.import", "{}"), now: 511.9)) == "sounds.import", "sounds: after the panel")
    s.answered(201)
    expect(errCode(s.receive(call(202, "sounds.import", "{}"), now: 511.95)) == "refused", "sounds: one input, one picker")
    s.windowInput(now: 520)
    expect(passed(s.receive(call(203, "sounds.import", "{}"), now: 521)) == "sounds.import", "sounds: after the window")
    s.answered(203)
    s.windowInput(now: 530)
    expect(errCode(s.receive(call(204, "sounds.import", "{}"), now: 532.1)) == "refused", "sounds: 2.1 s is too late")
    // a click in the window never lets the plugin open a window
    let w = soundSession(["sounds": true])
    w.windowInput(now: 1)
    expect(errCode(w.receive(call(1, "window.open", "{}"), now: 1.1)) == "no-permission", "sounds: no window permission")

    // the buckets
    func burst(_ m: String, _ a: String) -> Int {
        let b = soundSession()
        var k = 0
        for i in 0..<60 {
            if passed(b.receive(call(i + 1, m, a), now: 5)) != nil { k += 1 }
            b.answered(i + 1)
        }
        return k
    }
    expect(burst("sounds.play", #"{"id":"rain"}"#) == 12, "sounds: play burst 12")
    expect(burst("sounds.set", #"{"id":"rain","gain":1}"#) == 40, "sounds: set burst 40")
    expect(burst("sounds.list", "{}") == 6, "sounds: list burst 6")

    let ev = s.soundEvent("sounds.stopped", ["reason": "panic"])
    expect(ev?["name"] as? String == "sounds.stopped" && ev?["t"] as? String == "event", "sounds: an event")
    s.stopSent()
    expect(errCode(s.receive(call(300, "sounds.play", #"{"id":"rain"}"#), now: 600)) == "stopped",
           "sounds: nothing while stopping")
    expect(s.soundEvent("sounds.changed", [:]) == nil, "sounds: no event while stopping")
}

private func testSoundCheck(_ dir: URL) {
    let most = RigPluginSoundPolicy.userFileMax
    func at(_ n: String) -> URL { dir.appendingPathComponent(n) }
    // what must play: each kind, mono and stereo, odd rates
    let kinds: [(String, AudioFileTypeID, AudioFormatID, Double, UInt32)] = [
        ("a.wav", kAudioFileWAVEType, kAudioFormatLinearPCM, 44100, 1),
        ("b.wav", kAudioFileWAVEType, kAudioFormatLinearPCM, 11025, 2),
        ("c.wav", kAudioFileWAVEType, kAudioFormatLinearPCM, 192000, 2),
        ("d.aif", kAudioFileAIFFType, kAudioFormatLinearPCM, 48000, 2),
        ("e.caf", kAudioFileCAFType, kAudioFormatLinearPCM, 32000, 1),
        ("f.flac", kAudioFileFLACType, kAudioFormatFLAC, 44100, 2),
        ("g.m4a", kAudioFileM4AType, kAudioFormatMPEG4AAC, 44100, 2)]
    for k in kinds {
        guard let u = tone(at(k.0), sec: 1.5, rate: k.3, channels: k.4, type: k.1, format: k.2) else {
            failures.append("sounds: this Mac didn't write \(k.0)")
            continue
        }
        switch RigSoundCheck.check(u, maxBytes: most) {
        case .failure(let e): failures.append("sounds: \(k.0) plays (\(e.message))")
        case .success(let i):
            expect(abs(i.seconds - 1.5) < 0.06 && i.rate == k.3 && i.channels == Int(k.4), "sounds: \(k.0) \(i)")
        }
    }
    // what must not, in words
    expect(why(RigSoundCheck.check(at("none.wav"), maxBytes: most)).contains("can’t be found"), "sounds: a missing file")
    try! Data().write(to: at("empty.wav"))
    expect(why(RigSoundCheck.check(at("empty.wav"), maxBytes: most)).contains("empty"), "sounds: an empty file")
    try! Data("RIFF, but no recording".utf8).write(to: at("text.wav"))
    expect(why(RigSoundCheck.check(at("text.wav"), maxBytes: most)).contains("damaged"), "sounds: not a recording")
    try! fm.createSymbolicLink(at: at("link.wav"), withDestinationURL: at("a.wav"))
    expect(why(RigSoundCheck.check(at("link.wav"), maxBytes: most)).contains("isn’t a file"), "sounds: a link")
    expect(why(RigSoundCheck.check(at("a.wav"), maxBytes: 1 << 10)).contains("MB"), "sounds: too large")
    tone(at("blip.wav"), sec: 0.02)
    expect(why(RigSoundCheck.check(at("blip.wav"), maxBytes: most)).contains("no sound"), "sounds: too short")
    tone(at("low.wav"), sec: 1, rate: 4000)
    expect(why(RigSoundCheck.check(at("low.wav"), maxBytes: most)).contains("sample rate"), "sounds: 4 kHz")
    tone(at("four.wav"), sec: 0.5, channels: 4)
    expect(why(RigSoundCheck.check(at("four.wav"), maxBytes: most)).contains("4 channels"), "sounds: 4 channels")
    tone(at("long.wav"), sec: 901, rate: 8000)
    expect(why(RigSoundCheck.check(at("long.wav"), maxBytes: most)).contains("15 minutes"), "sounds: over 15 minutes")
    // a FairPlay file's sample entry is "drms": nothing but the store's own app plays it
    var m4a = try! Data(contentsOf: at("g.m4a"))
    while let r = m4a.range(of: Data("mp4a".utf8)) { m4a.replaceSubrange(r, with: Data("drms".utf8)) }
    try! m4a.write(to: at("bought.m4a"))
    expect(why(RigSoundCheck.check(at("bought.m4a"), maxBytes: most)).contains("copy-protected"), "sounds: a DRM file")
    // cut short in the middle of its data: refused or shorter, never a crash
    var cut = try! Data(contentsOf: at("g.m4a"))
    cut.removeLast(cut.count / 2)
    try! cut.write(to: at("cut.m4a"))
    _ = RigSoundCheck.check(at("cut.m4a"), maxBytes: most)
    var seed: UInt64 = 7
    for i in 0..<60 { // bytes flipped at random: an answer every time
        var d = try! Data(contentsOf: at(["a.wav", "g.m4a", "f.flac"][i % 3]))
        for _ in 0..<12 {
            seed = seed &* 6364136223846793005 &+ 1442695040888963407
            d[Int(seed >> 33) % min(d.count, i % 2 == 0 ? 256 : d.count)] = UInt8(truncatingIfNeeded: seed >> 20)
        }
        try! d.write(to: at("fuzz"))
        _ = RigSoundCheck.check(at("fuzz"), maxBytes: most)
    }
}

private let fm = FileManager.default

private func package(_ src: URL, _ o: [String: Any], _ files: (URL) -> Void) {
    try? fm.removeItem(at: src)
    try! fm.createDirectory(at: src.appendingPathComponent("snd"), withIntermediateDirectories: true)
    try! JSONSerialization.data(withJSONObject: o).write(to: src.appendingPathComponent("manifest.json"))
    try! Data("hello();".utf8).write(to: src.appendingPathComponent("main.js"))
    files(src)
}

private func testSoundPackage(_ dir: URL) {
    let store = RigPluginStore(root: dir.appendingPathComponent("Plugins"), persist: false)
    let src = dir.appendingPathComponent("src")
    let rain: [String: Any] = ["id": "rain", "file": "snd/rain.wav", "label": "Rain", "loop": true, "credit": "Me"]
    package(src, soundManifest([rain])) { tone($0.appendingPathComponent("snd/rain.wav"), sec: 2) }
    guard let p = try? store.install(from: src, rigVersion: "2.3.0") else {
        failures.append("sounds: a package with a sound installs")
        return
    }
    expect(abs((p.sounds["rain"]?.seconds ?? 0) - 2) < 0.01, "sounds: the install knows its length")
    if case .success(let again) = store.load(p.id, rigVersion: "2.3.0") {
        expect(again.sounds == p.sounds && again.manifest.sounds.first?.credit == "Me", "sounds: and keeps it")
    } else { failures.append("sounds: it loads again") }
    func refused(_ what: String, _ has: String, _ o: [String: Any], _ files: (URL) -> Void) {
        package(src, o, files)
        do {
            _ = try store.install(from: src, rigVersion: "2.3.0")
            failures.append("sounds: \(what) is refused")
        } catch { expect("\(error)".contains(has), "sounds: \(what): \(error)") }
    }
    refused("a file that isn't there", "not in the folder", soundManifest([rain])) { _ in }
    refused("a file that doesn't decode", "can’t be used", soundManifest([rain])) {
        try! Data("no".utf8).write(to: $0.appendingPathComponent("snd/rain.wav"))
    }
    // 40 MB: a declared sound may be, any other file may not, and not without the permission
    func big(_ u: URL, _ mb: Int) {
        fm.createFile(atPath: u.path, contents: nil)
        let h = try! FileHandle(forWritingTo: u)
        try! h.truncate(atOffset: UInt64(mb) << 20)
        try! h.close()
    }
    refused("another large file", "over", soundManifest([rain])) {
        tone($0.appendingPathComponent("snd/rain.wav"), sec: 1)
        big($0.appendingPathComponent("snd/other.wav"), 40)
    }
    refused("a large file without the permission", "over", soundManifest(perms: [:])) {
        big($0.appendingPathComponent("snd/rain.wav"), 40)
    }
    refused("a sound over 64 MB", "over", soundManifest([rain])) {
        big($0.appendingPathComponent("snd/rain.wav"), 65)
    }
    package(src, soundManifest([rain])) { tone($0.appendingPathComponent("snd/rain.wav"), sec: 240, rate: 44100, channels: 2) }
    let size = (try? fm.attributesOfItem(atPath: src.appendingPathComponent("snd/rain.wav").path)[.size] as? Int) ?? 0
    expect(size > 40 << 20 && (try? store.install(from: src, rigVersion: "2.3.0")) != nil, "sounds: a 42 MB sound installs")
}

private func testSoundStore(_ dir: URL) {
    let base = dir.appendingPathComponent("mine")
    let st = RigPluginSoundStore(pluginFolder: base)
    let wav = dir.appendingPathComponent("Sea at Night.wav")
    tone(wav, sec: 12, rate: 22050)
    func add(_ u: URL, quota: Int64 = 1 << 30, max: Int = 320 << 20, free: Int64 = 1 << 40) -> (RigUserSound?, String) {
        switch st.add(u, quota: quota, maxBytes: max, free: free) {
        case .success(let s): return (s, "")
        case .failure(let e): return (nil, e.message)
        }
    }
    expect(add(wav).1.contains("removed"), "sounds: no copies for a plugin that isn't there")
    expect(!fm.fileExists(atPath: base.path), "sounds: and no folder made")
    try! fm.createDirectory(at: base, withIntermediateDirectories: true)
    try! Data("{}".utf8).write(to: base.appendingPathComponent("installed.json"))
    guard let sea = add(wav).0 else { return failures.append("sounds: the user's file is added") }
    expect(sea.id.hasPrefix("u-") && RigPluginSoundPolicy.validId(sea.id), "sounds: its id \(sea.id)")
    expect(sea.label == "Sea at Night" && sea.loop && st.isThere(sea), "sounds: its name; 12 s loops")
    tone(dir.appendingPathComponent("clap.wav"), sec: 1)
    let clap = add(dir.appendingPathComponent("clap.wav")).0
    expect(clap?.loop == false, "sounds: 1 s plays once")
    expect(st.list() == [sea, clap].compactMap { $0 }, "sounds: the list, again from disk")
    expect(RigPluginSoundStore.used(st.list()) == sea.info.bytes + (clap?.info.bytes ?? 0), "sounds: bytes used")
    // refused, with nothing left behind
    let files = { (try? fm.contentsOfDirectory(atPath: st.dir.path))?.count ?? 0 }
    let before = files()
    expect(add(wav, quota: 1 << 20).1.contains("remove one first"), "sounds: the quota")
    expect(add(wav, max: 1 << 18).1.contains("MB"), "sounds: a huge file isn't copied")
    expect(add(wav, free: 2 << 30).1.contains("almost full"), "sounds: a full disk")
    try! Data("x".utf8).write(to: dir.appendingPathComponent("junk.wav"))
    expect(add(dir.appendingPathComponent("junk.wav")).1.contains("damaged"), "sounds: a damaged file")
    expect(add(dir.appendingPathComponent("junk.txt")).1.contains("isn’t a WAV"), "sounds: another kind of file")
    expect(add(dir.appendingPathComponent("song.m4p")).1.contains("copy-protected"), "sounds: a protected file")
    expect(files() == before, "sounds: nothing left behind")
    // the file goes missing: said, still listed, and removable
    try! fm.removeItem(at: st.url(sea))
    expect(!st.isThere(sea) && st.list().count == 2, "sounds: a file that went away")
    expect(st.remove(sea.id) && !st.remove(sea.id) && st.list().map(\.id) == [clap?.id], "sounds: remove")
    // an index someone edited: no path out of the folder
    let evil: [[String: Any]] = [["id": "u-1", "label": "x", "file": "../installed.json", "frames": 1, "rate": 1.0,
                                  "channels": 1, "bytes": 1]]
    try! JSONSerialization.data(withJSONObject: evil).write(to: st.dir.appendingPathComponent("index.json"))
    expect(st.list().isEmpty, "sounds: an edited index names nothing outside")

    // SOUNDFOLDER (D117): the sounds become what the folder holds
    st.setFolder(nil)
    try! JSONSerialization.data(withJSONObject: [Any]()).write(to: st.dir.appendingPathComponent("index.json"))
    let sea2 = dir.appendingPathComponent("Following", isDirectory: true)
    try! fm.createDirectory(at: sea2, withIntermediateDirectories: true)
    let then = Date().addingTimeInterval(60)
    let go = { (now: Date) in st.follow(now: now, free: 1 << 40) }
    expect(go(then) == .init(), "folder: none chosen")
    tone(sea2.appendingPathComponent("a.wav"), sec: 1)
    tone(sea2.appendingPathComponent("b.wav"), sec: 1.5)
    try! Data("x".utf8).write(to: sea2.appendingPathComponent("bad.wav"))
    try! Data("x".utf8).write(to: sea2.appendingPathComponent("notes.txt"))
    try! Data("x".utf8).write(to: sea2.appendingPathComponent(".hidden.wav"))
    guard let byHand = add(sea2.appendingPathComponent("a.wav")).0, let other = add(wav).0 else {
        return failures.append("folder: two added by hand")
    }
    expect(st.setFolder(RigSoundFolder(sea2)), "folder: chosen")
    var f = go(Date())
    expect(f.there && f.later && f.added.isEmpty && st.list().count == 2, "folder: a file just written waits")
    f = go(then)
    let names = { st.list().map(\.label).sorted() }
    expect(f.added.count == 1 && names() == ["Sea at Night", "a", "b"], "folder: b came, a was here already: \(names())")
    expect(st.folder()?.files["a.wav"]?.id == byHand.id, "folder: the same file added by hand is that one")
    expect(st.folder()?.files["bad.wav"]?.why?.contains("damaged") == true && st.folder()?.files.count == 3,
           "folder: what is refused is said, other files aren't looked at")
    f = go(then)
    expect(f == .init(there: true), "folder: nothing changed, nothing done")
    let b1 = st.folder()?.files["b.wav"]?.id ?? ""
    tone(sea2.appendingPathComponent("b.wav"), sec: 3)
    f = go(then)
    expect(f.removed == [b1] && f.added.count == 1 && names().count == 3
        && abs((st.list().first { $0.label == "b" }?.info.seconds ?? 0) - 3) < 0.01, "folder: a changed file is replaced")
    try! Data("broken now".utf8).write(to: sea2.appendingPathComponent("b.wav"))
    f = go(then)
    expect(f.removed.isEmpty && names().count == 3, "folder: a damaged one doesn't take the place of a good one")
    // taken away in Rig (a plugin may): it doesn't come back until its file changes
    expect(st.remove(byHand.id) && go(then).added.isEmpty && !names().contains("a"), "folder: removed stays removed")
    // the folder is renamed: still followed; it goes away: everything stays
    let sea3 = dir.appendingPathComponent("Renamed", isDirectory: true)
    try! fm.moveItem(at: sea2, to: sea3)
    expect(st.folder()?.url()?.lastPathComponent == "Renamed", "folder: a renamed folder is found")
    try! fm.removeItem(at: sea3.appendingPathComponent("b.wav"))
    f = go(then)
    expect(f.removed.count == 1 && names() == ["Sea at Night"] && st.list().map(\.id) == [other.id],
           "folder: a file taken out goes, one added by hand never")
    tone(sea3.appendingPathComponent("c.wav"), sec: 1)
    expect(go(then).added.count == 1, "folder: c")
    try! fm.removeItem(at: sea3)
    expect(go(then) == .init() && names() == ["Sea at Night", "c"], "folder: gone, and its sounds stay")
    st.setFolder(nil)
    expect(st.folder() == nil && names().count == 2, "folder: let go, the sounds stay")

    // an update of the plugin keeps them; Remove takes them
    let store = RigPluginStore(root: dir.appendingPathComponent("P2"), persist: false)
    let src = dir.appendingPathComponent("src2")
    package(src, soundManifest()) { _ in }
    guard let p = try? store.install(from: src, rigVersion: "2.3.0") else { return failures.append("sounds: installs") }
    let folder = store.root.appendingPathComponent(p.id)
    let own = RigPluginSoundStore(pluginFolder: folder)
    guard case .success = own.add(wav, free: 1 << 40) else { return failures.append("sounds: added to the plugin") }
    var next = soundManifest()
    next["version"] = "1.1.0"
    package(src, next) { _ in }
    _ = try? store.install(from: src, rigVersion: "2.3.0")
    expect(own.list().count == 1 && own.isThere(own.list()[0]), "sounds: an update keeps them")
    try? store.remove(p.id)
    expect(!fm.fileExists(atPath: folder.path), "sounds: Remove deletes them")
}
