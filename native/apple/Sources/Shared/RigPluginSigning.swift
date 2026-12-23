// Plugin signing (Rig 2.1, D65; PLUGINS-PROPOSAL §4.4; spec api.md §16). Lane PLUGINS21. Pure (Foundation, CryptoKit:
// system frameworks), so tools/plugins/swift-unit.sh tests it without the app.
//
//   RigCanonicalJSON     the bytes a signature covers: keys sorted (by UTF-16 code unit, JavaScript's default sort),
//                        recursively; no whitespace; UTF-8; arrays in order; strings escaped as JSON.stringify does
//                        (\" \\ \b \f \n \r \t, other C0 as \u00xx lowercase, nothing else); integers only (|n| <=
//                        2^53 - 1), true, false, null. Anything else (a fraction, NaN) has no canonical form: refused.
//   RigPluginKeys        the pinned Ed25519 public keys (raw 32 bytes, base64): rig-2026-a signs, rig-2026-b is the
//                        offline spare. Rotating them takes an app update. Test keys (id "test-…") are added only by
//                        the app's gated RIG_PLUGIN_TEST_KEY (RigPluginCatalogHost) or a unit test, never by default.
//   RigPluginSignature   SIGNATURE.json: {alg: "ed25519", keyId, files: {path: sha256 hex}, sig: base64}, the sig over
//                        the canonical JSON of {id, version, files}. Strict: unknown fields, a path outside the
//                        relPath rule, SIGNATURE.json listed in itself, a hash that isn't 64 lowercase hex, a sig that
//                        isn't 64 bytes: refused.
//   RigPluginZip         a zip's central directory read before ditto unpacks it: an absolute path, a `..`, a
//                        backslash, a dot file, __MACOSX, a symlink or any other non-regular entry, encryption, zip64
//                        or more than RigPluginFiles' caps refuse the whole package.
// RigPluginStore.stage does the folder half (every file listed, nothing unlisted, each hash, then the signature) and
// re-checks the signature whenever it loads a signed plugin (RigPluginStore.load).
#if os(macOS)
import CryptoKit
import Foundation

// MARK: canonical JSON

enum RigCanonicalJSON {
    static let maxSafe: Double = 9_007_199_254_740_991

    /// The canonical bytes of `value` (a JSONSerialization tree, or Swift dictionaries, arrays, strings, integers,
    /// booleans and NSNull), or nil when it holds something with no canonical form.
    static func encode(_ value: Any) -> Data? {
        var out: [UInt8] = []
        guard write(value, &out, depth: 0) else { return nil }
        return Data(out)
    }

    /// JavaScript's `Object.keys(o).sort()`: by UTF-16 code units.
    static func sortedKeys(_ keys: [String]) -> [String] {
        keys.sorted { Array($0.utf16).lexicographicallyPrecedes(Array($1.utf16)) }
    }

    private static func write(_ v: Any, _ out: inout [UInt8], depth: Int) -> Bool {
        guard depth < 64 else { return false }
        if v is NSNull { out += Array("null".utf8); return true }
        if let s = v as? String { string(s, &out); return true }
        if let n = v as? NSNumber {
            if CFGetTypeID(n as CFTypeRef) == CFBooleanGetTypeID() {
                out += Array((n.boolValue ? "true" : "false").utf8)
                return true
            }
            let d = n.doubleValue
            guard d.isFinite, d == d.rounded(), abs(d) <= maxSafe else { return false }
            // an Int64 that a double can't hold exactly is refused too (JSON.parse would change it)
            if let i = v as? Int64, Double(i) != d { return false }
            out += Array(String(Int64(d)).utf8)
            return true
        }
        if let d = v as? [String: Any] {
            out.append(0x7B)
            for (i, k) in sortedKeys(Array(d.keys)).enumerated() {
                if i > 0 { out.append(0x2C) }
                string(k, &out)
                out.append(0x3A)
                guard write(d[k]!, &out, depth: depth + 1) else { return false }
            }
            out.append(0x7D)
            return true
        }
        if let a = v as? [Any] {
            out.append(0x5B)
            for (i, x) in a.enumerated() {
                if i > 0 { out.append(0x2C) }
                guard write(x, &out, depth: depth + 1) else { return false }
            }
            out.append(0x5D)
            return true
        }
        return false
    }

    private static let hex: [UInt8] = Array("0123456789abcdef".utf8)

    private static func string(_ s: String, _ out: inout [UInt8]) {
        out.append(0x22)
        for u in s.unicodeScalars {
            switch u.value {
            case 0x22: out += [0x5C, 0x22]
            case 0x5C: out += [0x5C, 0x5C]
            case 0x08: out += [0x5C, 0x62]
            case 0x0C: out += [0x5C, 0x66]
            case 0x0A: out += [0x5C, 0x6E]
            case 0x0D: out += [0x5C, 0x72]
            case 0x09: out += [0x5C, 0x74]
            case let c where c < 0x20:
                out += Array("\\u00".utf8) + [hex[Int(c >> 4)], hex[Int(c & 0xF)]]
            default:
                out += Array(String(u).utf8)
            }
        }
        out.append(0x22)
    }
}

// MARK: keys

enum RigPluginKeys {
    /// D65: Ryan signs locally. rig-2026-a signs; rig-2026-b is the offline spare.
    static let pinned: [String: String] = [
        "rig-2026-a": "x9wp6s0lHl/J1zwWHTNXeSqA3TgPe0kUqlxhe27xA0I=",
        "rig-2026-b": "p58rGfwuQ66QXeuowsLkQCEdBRIaQNdcYkEHfP9DPJQ=",
    ]
    static let testPrefix = "test-"
    private static var test: [String: String] = [:]
    private static let lock = NSLock()

    /// A test key (tests only: the app adds one only through its gated RIG_PLUGIN_TEST_KEY). The id must start with
    /// "test-", so it can never stand in for a pinned key. false if the id or the key is not one.
    @discardableResult
    static func addTestKey(id: String, base64: String) -> Bool {
        guard id.hasPrefix(testPrefix), id.count <= 64, pinned[id] == nil,
              let raw = Data(base64Encoded: base64), raw.count == 32,
              (try? Curve25519.Signing.PublicKey(rawRepresentation: raw)) != nil else { return false }
        lock.lock()
        test[id] = base64
        lock.unlock()
        return true
    }

    /// "test-x:BASE64" (RIG_PLUGIN_TEST_KEY's form).
    @discardableResult
    static func addTestKey(spec: String) -> Bool {
        guard let c = spec.firstIndex(of: ":") else { return false }
        return addTestKey(id: String(spec[..<c]), base64: String(spec[spec.index(after: c)...]))
    }

    static func removeTestKeys() {
        lock.lock()
        test = [:]
        lock.unlock()
    }

    static func key(_ id: String) -> Curve25519.Signing.PublicKey? {
        lock.lock()
        let b64 = pinned[id] ?? test[id]
        lock.unlock()
        guard let b64, let raw = Data(base64Encoded: b64) else { return nil }
        return try? Curve25519.Signing.PublicKey(rawRepresentation: raw)
    }

    static func isPinned(_ id: String) -> Bool { pinned[id] != nil }

    /// nil when `sig` is `keyId`'s signature of `message`; else why not.
    static func verify(_ sig: Data, of message: Data, keyId: String) -> String? {
        guard let k = key(keyId) else { return "signed with a key this Worship Rig doesn't know (\(keyId))" }
        return k.isValidSignature(sig, for: message) ? nil : "the signature doesn't match"
    }
}

// MARK: SIGNATURE.json

struct RigPluginSignature {
    static let fileName = "SIGNATURE.json"
    static let maxBytes = 1 << 20
    static let fields: Set<String> = ["alg", "keyId", "files", "sig"]

    let keyId: String
    let files: [String: String]
    let sig: Data

    static func isHex64(_ s: String) -> Bool {
        s.utf8.count == 64 && s.utf8.allSatisfy { ($0 >= 0x30 && $0 <= 0x39) || ($0 >= 0x61 && $0 <= 0x66) }
    }

    static func parse(_ data: Data) -> Result<RigPluginSignature, RigPluginFilesError> {
        func bad(_ m: String) -> Result<RigPluginSignature, RigPluginFilesError> {
            .failure(RigPluginFilesError(code: "bad-signature", message: "SIGNATURE.json: \(m)"))
        }
        guard data.count <= maxBytes else { return bad("too large") }
        guard let o = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return bad("not a JSON object")
        }
        if let extra = Set(o.keys).subtracting(fields).sorted().first { return bad("unknown field \(extra)") }
        guard o["alg"] as? String == "ed25519" else { return bad("alg must be ed25519") }
        guard let keyId = o["keyId"] as? String, !keyId.isEmpty, keyId.count <= 64 else { return bad("no keyId") }
        guard let raw = o["files"] as? [String: Any], !raw.isEmpty else { return bad("no files") }
        guard raw.count <= RigPluginFiles.maxFiles else { return bad("too many files") }
        var files: [String: String] = [:]
        for (p, v) in raw {
            guard RigPluginManifest.validRelativePath(p), p != fileName else { return bad("bad path \(p.debugDescription)") }
            guard let h = v as? String, isHex64(h) else { return bad("bad hash for \(p)") }
            files[p] = h
        }
        if let clash = RigPluginFiles.caseClash(files.keys.sorted()) {
            return bad("\(clash.0) and \(clash.1) differ only in case")
        }
        guard files["manifest.json"] != nil else { return bad("manifest.json is not listed") }
        guard let s = o["sig"] as? String, let sig = Data(base64Encoded: s), sig.count == 64 else {
            return bad("sig is not a base64 Ed25519 signature")
        }
        return .success(RigPluginSignature(keyId: keyId, files: files, sig: sig))
    }

    /// The canonical JSON of {id, version, files}: what the signature covers.
    static func message(id: String, version: String, files: [String: String]) -> Data? {
        RigCanonicalJSON.encode(["id": id, "version": version, "files": files] as [String: Any])
    }

    /// nil when this signature is a known key's over (id, version, files); else why not.
    func verify(id: String, version: String) -> String? {
        guard let m = Self.message(id: id, version: version, files: files) else { return "cannot encode" }
        return RigPluginKeys.verify(sig, of: m, keyId: keyId)
    }
}

// MARK: zip pre-check

enum RigPluginZip {
    /// The regular files a zip holds (relative paths), or why it can't be a plugin. Reads only the central directory.
    /// The limits are a plugin's; PLUGSOUNDS (D96) gives a sound pack's.
    static func scan(_ url: URL, files maxFiles: Int = RigPluginFiles.maxFiles,
                     bytes maxBytes: Int64 = RigPluginSoundPolicy.packageMax,
                     file maxFile: Int = RigPluginSoundPolicy.packageFileMax) -> Result<[String], RigPluginFilesError> {
        func bad(_ m: String) -> Result<[String], RigPluginFilesError> {
            .failure(RigPluginFilesError(code: "invalid", message: "the package \(m)"))
        }
        guard let fh = try? FileHandle(forReadingFrom: url) else { return bad("cannot be read") }
        defer { try? fh.close() }
        guard let size = try? fh.seekToEnd(), size >= 22 else { return bad("is not a zip") }
        let tailLen = min(size, 65_535 + 22)
        guard (try? fh.seek(toOffset: size - tailLen)) != nil, let tail = try? fh.read(upToCount: Int(tailLen)),
              tail.count == Int(tailLen) else { return bad("cannot be read") }
        let t = [UInt8](tail)
        func u16(_ b: [UInt8], _ i: Int) -> Int { Int(b[i]) | Int(b[i + 1]) << 8 }
        func u32(_ b: [UInt8], _ i: Int) -> Int { u16(b, i) | u16(b, i + 2) << 16 }
        var eocd = -1
        var i = t.count - 22
        while i >= 0 {
            if t[i] == 0x50 && t[i + 1] == 0x4B && t[i + 2] == 0x05 && t[i + 3] == 0x06 { eocd = i; break }
            i -= 1
        }
        guard eocd >= 0 else { return bad("is not a zip") }
        let disk = u16(t, eocd + 4), cdDisk = u16(t, eocd + 6)
        let count = u16(t, eocd + 10), cdSize = u32(t, eocd + 12), cdOffset = u32(t, eocd + 16)
        guard disk == 0, cdDisk == 0, u16(t, eocd + 8) == count else { return bad("spans disks") }
        guard count != 0xFFFF, cdSize != 0xFFFF_FFFF, cdOffset != 0xFFFF_FFFF else { return bad("is zip64") }
        guard count <= maxFiles + 512 + maxFiles / 4 else { return bad("has too many entries") }
        guard UInt64(cdOffset + cdSize) <= size, cdSize <= 16 << 20,
              (try? fh.seek(toOffset: UInt64(cdOffset))) != nil, let cdData = try? fh.read(upToCount: cdSize),
              cdData.count == cdSize else { return bad("has a damaged directory") }
        let cd = [UInt8](cdData)
        var p = 0
        var files: [String] = []
        var total: Int64 = 0
        for _ in 0..<count {
            guard p + 46 <= cd.count, u32(cd, p) == 0x0201_4B50 else { return bad("has a damaged directory") }
            let madeBy = u16(cd, p + 4) >> 8
            let flags = u16(cd, p + 8)
            let usize = u32(cd, p + 24)
            let nlen = u16(cd, p + 28), elen = u16(cd, p + 30), clen = u16(cd, p + 32)
            let ext = u32(cd, p + 38)
            guard p + 46 + nlen <= cd.count else { return bad("has a damaged directory") }
            let nameBytes = Array(cd[(p + 46)..<(p + 46 + nlen)])
            p += 46 + nlen + elen + clen
            guard nameBytes.allSatisfy({ $0 >= 0x20 && $0 < 0x7F }) else { return bad("has a non-ASCII file name") }
            var name = String(decoding: nameBytes, as: UTF8.self)
            if flags & 1 != 0 { return bad("is encrypted (\(name))") }
            if name.hasPrefix("/") { return bad("has an absolute path (\(name))") }
            if name.contains("\\") { return bad("has a backslash in \(name)") }
            let isDir = name.hasSuffix("/")
            if isDir { name.removeLast() }
            let segs = name.split(separator: "/", omittingEmptySubsequences: false)
            if segs.contains(where: { $0 == ".." }) { return bad("has a '..' path (\(name))") }
            if segs.contains(where: { $0 == "__MACOSX" }) { return bad("has an archive's __MACOSX folder") }
            if segs.contains(where: { $0.hasPrefix(".") }) { return bad("has a dot file (\(name))") }
            if madeBy == 3 { // Unix: the mode is in the high half of the external attributes
                let type = (ext >> 16) & 0o170000
                if type == 0o120000 { return bad("has a symbolic link (\(name))") }
                if type != 0, type != 0o100000, type != 0o040000 { return bad("has a special file (\(name))") }
                if type == 0o040000 && !isDir { return bad("has a folder without a slash (\(name))") }
            }
            guard RigPluginManifest.validRelativePath(name) else {
                return bad("has a file name that is not allowed (\(name.debugDescription))")
            }
            if isDir { continue }
            files.append(name)
            total += Int64(usize)
            if files.count > maxFiles || total > maxBytes
                || usize > maxFile { // stage() holds a package without sounds to less
                return bad("is over \(maxBytes / 1024 / 1024) MB or \(maxFiles) files")
            }
        }
        if Set(files).count != files.count { return bad("lists a file twice") }
        if let clash = RigPluginFiles.caseClash(files.sorted()) {
            return bad("has \(clash.0) and \(clash.1), which differ only in case")
        }
        return .success(files.sorted())
    }
}
#endif
