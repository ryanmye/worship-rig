// Plugin API 1.0 (D58/D60/D61, native/docs/PLUGINS-PROPOSAL.md §3.1, §3.3): the manifest parser and validator, and
// the action names a plugin may be granted. Lane PL2. Pure: Foundation only, no WebKit and no app state, so
// tools/plugins/swift-unit.sh (swiftc, test/unit/plugins/swift-unit.test.mjs) runs it on its own against
// native/apple/tests/plugins/manifest-vectors.json and the PL1 schema's generated cases, and the self-test's
// `plugins-install` runs it inside the app.
//
// The rules are PL1's (worship-rig-plugins 44cbddd (review round 2), spec/manifest.schema.json, copied to
// native/docs/plugin-api/manifest.schema.json): the host refuses every manifest the schema refuses, including UNKNOWN
// fields at every level (NOTES.md "Spec decisions": the manifest is strict; messages are not). test/unit/plugins/
// manifest-schema.test.mjs runs every rule case schema-lite generates from PL1's fixtures through this parser and
// fails if one is accepted. On top of the schema, the host checks what JSON Schema can't say (each refusal names
// "host rule" in the vectors):
//   - `api` major 1 and minor <= the host's (`api-version`, §3.2 Versioning); `minRig` <= this app (`api-version`);
//   - `permissions.actions` only names from RigPluginActions.grantable: ACTIONS and PAGE_COMMANDS (the trusted tier
//     at most) minus the library / song / disk edits (PL1 review N9); HELPERS, MAC_ONLY_HELPERS and MAC_ONLY_SHELL
//     are refused as "never grantable" (§3.3);
//   - settings keys unique, choice values unique, a choice default among the values, min <= default <= max;
//   - `net[].host` `$setting:<key>` names a lan-host or text field; `importer.outputs` within `permissions.write`;
//   - the settings defaults together at most 16 KiB of JSON (api.md §5.1).
// Review round 1 tightened the schema: display text is `plainText` with caps (name 1-64, author 1-100, description
// <= 1000, labels 1-200, choice values 1-64: N8), relPath segments <= 255 and paths <= 1024 (N12), list and settings
// caps (S4), and `actionName` is the 24-name enum, which is RigPluginActions.grantable (N9). Round 2 widened
// `plainText` (R2-N2: invisible, interlinear and tag characters, lone surrogates, > 4 combining marks: RigPluginText).
// The manifest's bytes are capped (64 KB, as a message) before JSON parsing.
//
// Patterns are matched with `RigPluginManifest.matches`: the WHOLE string, never ICU's `$` (which also matches before
// a final "\n", so "com.example.x\n" would pass `^…$`).
#if os(macOS)
import Foundation

/// The plugin API this host speaks (§3.2 Versioning: one major, every minor up to its own). Rig 2.2: 1.1 adds the
/// `play`, `panel` and `setlist` permissions and their methods (api.md §9.5 to §9.7). Rig 2.3: 1.2 adds `window`
/// (§9.8) and `sounds` (§9.9). Rig 2.4: 1.3 adds a note's own fade-in, play.notes `fade` (§9.5). Rig 2.5: 1.4 adds
/// `songs` (§9.10), play.spots, positions of sounds and surround.set (§9.11). Rig 2.6: 1.5 adds `mini` on a panel's items
/// (§9.6: the menu-bar popover's card). Rig 2.8: 1.6, more room and `soundPack` (§9.12). Rig 2.9: 1.7 adds the `keys`
/// permission (§9.13: the notes the player plays), play.start's `away` and play.level's `room` (§9.5). Older manifests run
/// as before.
enum RigPluginAPI {
    static let major = 1
    static let minor = 7
    static var version: String { "\(major).\(minor)" }
}

/// The action names of app/js/shared/remote-ops.js, as a plugin's `actions` grant may list them (§3.3, §4.1).
/// test/unit/plugins/actions-mirror.test.mjs keeps these lists equal to remote-ops.js.
enum RigPluginActions {
    /// remote-ops.js ACTIONS: controller actions (they run as `act`).
    static let actions: [String] = [
        "selectSong", "nextSong", "prevSong", "cueSong", "clearCue", "go", "cueNext", "cuePrev", "panic", "fadeOutAll",
        "transposeUp", "transposeDown", "transposeBy", "swell", "toggleClick", "startClick", "stopClick", "record",
        "restartAudio", "checkSet", "addFromBank", "tryBankSong", "backFromTrial", "keepTrial", "scenes.go", "scenes.next",
        "scenes.prev", "scenes.save", "scenes.remove", "scenes.adjust", "scenes.take", "revert",
    ]
    /// remote-ops.js PAGE_COMMANDS: the D34 page commands (the ones that are not also ACTIONS run as `cmd`).
    static let pageCommands: [String] = [
        "prevSong", "nextSong", "prevSnapshot", "nextSnapshot", "panic", "droneOn", "droneOff",
    ]
    /// remote-ops.js HEAVY_OPS (the 2/s, burst 4 bucket of §3.4).
    static let heavy: Set<String> = [
        "addSong", "duplicateSong", "deleteSong", "resetToFactory", "addSetlist", "deleteSetlist", "setChart",
        "addFromBank", "tryBankSong", "keepTrial", "backFromTrial", "selectSong", "cueSong", "go", "nextSong",
        "prevSong", "cueNext", "cuePrev", "restartAudio", "record",
    ]
    /// remote-ops.js HELPERS, MAC_ONLY_HELPERS and MAC_ONLY_SHELL: named here only so a refusal can say "never
    /// grantable" (§3.3) instead of "unknown"; the allowlist above is what decides.
    static let neverGrantable: Set<String> = [
        "addSong", "duplicateSong", "deleteSong", "resetToFactory", "addSetlist", "deleteSetlist", "addSlot",
        "insertSlot", "removeSlot", "moveSlot", "addToSetlist", "removeFromSetlist", "moveSong", "setSkip",
        "moveSetlist",
        "setCurrentSetlist", "setChart", "chartHistory", "notesHistory",
        "setMidiLearn", "setKeyboard", "importJSON", "applyDeviceSettings", "topUpPacks", "seedFactory", "setClick",
        "keepCurrent", "restoreKept", "allowOverwrite", "setReadOnly", "reload", "update", "setOutputName", "setOutputComp",
        "deletableSamples", "trashUserSamples", "set", "op",
    ]
    /// PL1 review N9 (proposal inconsistency (m)): ACTIONS has library and song edits, disk writes and an audio
    /// restart, which §3.3 and PL1 permissions.md say are never grantable ("editing the library, songs"). These are
    /// the trusted-tier ACTIONS a plugin never reaches, each with why. `revert` is here too (a guess, LANE.md: it
    /// rewrites the song to Perform's baseline, a song edit); the transposes stay (Perform's own controls, undone by
    /// Revert) as plugin #2's example uses them.
    static let excluded: [String: String] = [
        "addFromBank": "adds a song to the library", "tryBankSong": "adds a trial song to the library",
        "backFromTrial": "removes the trial song", "keepTrial": "keeps a trial song in the library",
        "scenes.save": "edits a song's snapshots", "scenes.remove": "edits a song's snapshots",
        "scenes.adjust": "edits a song's snapshots", "scenes.take": "edits a song's snapshots",
        "record": "writes a recording to disk", "restartAudio": "restarts the audio engine",
        "checkSet": "reads the computer's state",
        "revert": "rewrites the song to its saved state",
    ]
    /// The explicit allowlist (N9): what an `actions` permission may name. Every name is in ACTIONS or PAGE_COMMANDS
    /// and not in `excluded` (test/unit/plugins/actions-mirror.test.mjs checks both, and one test per excluded name).
    static let grantable: Set<String> = [
        "selectSong", "nextSong", "prevSong", "cueSong", "clearCue", "go", "cueNext", "cuePrev", "panic", "fadeOutAll",
        "transposeUp", "transposeDown", "transposeBy", "swell", "toggleClick", "startClick", "stopClick",
        "scenes.go", "scenes.next", "scenes.prev", "prevSnapshot", "nextSnapshot", "droneOn", "droneOff",
    ]

    /// nil when `name` may be granted; else why not.
    static func refusal(_ name: String) -> String? {
        if grantable.contains(name) { return nil }
        if let why = excluded[name] { return "\(name) is never grantable to a plugin (it \(why))" }
        if neverGrantable.contains(name) { return "\(name) is never grantable to a plugin" }
        return "\(name) is not a Worship Rig action"
    }
}

/// A refused manifest: a §3.2 error code ('invalid', 'api-version', 'too-large'), the field and a sentence.
struct RigPluginManifestError: Error, Equatable {
    let code: String
    let field: String
    let message: String
}

/// A validated API 1.0 manifest. Only what the host uses is typed; `raw` keeps the whole object (PL4 draws the
/// settings form and the permission sheet from it).
struct RigPluginManifest {
    enum Kind: String { case importer, integration, content }

    let api: String
    let id: String
    let name: String
    let version: String
    let author: String
    let description: String
    let kind: Kind
    let minRig: String
    let entry: String?
    let license: String
    let permissions: [String: Any]
    /// permissions.actions (integration), already checked against RigPluginActions.grantable.
    let actions: [String]
    let notify: Bool
    let settings: [[String: Any]]
    /// 1 when the manifest leaves it out (PL1 NOTES decision: `settingsVersion` defaults to 1).
    let settingsVersion: Int
    /// PANELS (API 1.1, PANEL.md): the sidebar tab's label (`panel.title`, cleaned), nil without a panel.
    let panelTitle: String?
    /// WINDOW (API 1.2): the plugin's own window, nil without one.
    let window: RigPluginWindowSpec?
    /// SOUNDS (API 1.2): the package's own recordings.
    let sounds: [RigPluginSoundSpec]
    /// PLUGSOUNDS (API 1.6, D96): its own sampled sounds for My Samples, nil without any.
    let pack: RigPluginPackSpec?
    /// `com.ryanmye.*` (§3.1). Ruling (k), 2.0: there is no signing and the developer switch is the only gate, so an
    /// unsigned folder install may use any id, reserved or not; this flag is only shown (PL4) and logged.
    /// TODO(2.1 signing, PL6): refuse a reserved id unless Ryan's key signed it, in
    /// `RigPluginStore.install(from:rigVersion:)` through `RigPluginStore.reservedIdPolicy` (the seam; the self-test
    /// and the unit tests pin today's "accept").
    let reserved: Bool
    let raw: [String: Any]

    static let maxBytes = 64 * 1024
    /// From API 1.6 (Rig 2.8, D95): 320 recordings with their labels and credits, printed for people to read. What readers
    /// of the file allow; `parse` holds an older `api` to `maxBytes`.
    static let maxBytes16 = 192 * 1024
    static let kinds = ["importer", "integration", "content"]
    static let topLevel: Set<String> = ["api", "id", "name", "version", "author", "description", "kind", "minRig",
                                        "entry", "license", "permissions", "settings", "settingsVersion", "importer",
                                        "integration", "content", "panel", "window", "sounds", "soundPack"]
    static let required = ["api", "id", "name", "version", "author", "kind", "minRig", "license", "permissions"]
    static let settingTypes: Set<String> = ["text", "number", "bool", "choice", "lan-host", "secret", "map"]
    static let integrationTopics: Set<String> = ["song", "setlist", "snapshot", "transport", "lock", "library.index",
                                                 "library.charts"]
    static let writeTargets: Set<String> = ["samples", "pads", "patches"]
    static let netProtos: Set<String> = ["ws", "wss", "http", "https"]
    /// Which permission each kind may declare (§3.3). Content packs run no code, so they declare none.
    static let permissionsByKind: [Kind: Set<String>] = [
        .importer: ["read", "write", "convert", "quotaGB", "notify"],
        .integration: ["read", "actions", "net", "exports", "notify", "play", "setlist", "window",
                       "sounds", "songs", "keys"],
        .content: [],
    ]
    static let maxQuotaGB = 60.0
    /// PANELS (API 1.1): permissions any kind that runs code may declare (importer and integration; a content pack
    /// runs no code). Kept apart from permissionsByKind so API 1.1's other additions stay separate lines.
    static let codeKindPermissions: Set<String> = ["panel"]

    // PL1 spec/manifest.schema.json $defs, verbatim
    static let apiPattern = #"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"#
    static let idPattern = #"[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+"#
    static let semverPattern = #"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"#
        + #"(-(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)(\.(0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*))*)?"#
        + #"(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?"#
    static let rigVersionPattern = #"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"#
    /// Review round 1 (N12): segments of 1-255 that start with a letter, digit or '_' and don't end in ' ' or '.'.
    static let relPathPattern = #"[A-Za-z0-9_](?:[A-Za-z0-9_ .-]{0,253}[A-Za-z0-9_-])?"#
        + #"(/[A-Za-z0-9_](?:[A-Za-z0-9_ .-]{0,253}[A-Za-z0-9_-])?)*"#
    static let licensePattern = #"(LicenseRef-[A-Za-z0-9.-]+|[A-Za-z0-9][A-Za-z0-9.+-]*)"#
    static let actionNamePattern = #"[A-Za-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)*"#
    /// A `lan` entry's literal host (S4): an IP literal, `<name>.local`, or one label.
    static func lanHostOK(_ host: String) -> Bool {
        guard let h = RigNetHost.parse(host, brackets: false) else { return false }
        switch h {
        case .ip: return true
        case .name(let n):
            let labels = n.split(separator: ".", omittingEmptySubsequences: false)
            return labels.count == 1 || (labels.count == 2 && labels[1] == "local")
        }
    }

    static let netHostPattern = #"(\$setting:[A-Za-z][A-Za-z0-9_]{0,63}|[A-Za-z0-9.:-]{1,253})"#
    static let exportNamePattern = #"[A-Za-z][A-Za-z0-9.-]{0,63}"#
    static let settingKeyPattern = #"[A-Za-z][A-Za-z0-9_]{0,63}"#
    static let typePattern = #"\.[A-Za-z0-9]+"#

    private static var regexCache: [String: NSRegularExpression] = [:]
    private static let regexLock = NSLock()

    /// `s` matches `pattern` as a whole (JSON Schema `^(?:p)$` without ICU's "before a final newline" `$`).
    static func matches(_ s: String, _ pattern: String) -> Bool {
        regexLock.lock()
        let re: NSRegularExpression
        if let r = regexCache[pattern] {
            re = r
        } else {
            guard let r = try? NSRegularExpression(pattern: "\\A(?:\(pattern))\\z") else {
                regexLock.unlock()
                return false
            }
            regexCache[pattern] = r
            re = r
        }
        regexLock.unlock()
        let all = NSRange(s.startIndex..., in: s)
        guard let m = re.firstMatch(in: s, options: [.anchored], range: all) else { return false }
        return m.range == all
    }

    /// Parse and check `data` (manifest.json's bytes) for a host whose version is `rigVersion` ("2.0.0").
    static func parse(_ data: Data, rigVersion: String) -> Result<RigPluginManifest, RigPluginManifestError> {
        let obj = data.count > maxBytes16 ? nil : (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let most = (obj?["api"] as? String).flatMap { $0.hasPrefix("1.") ? Int($0.dropFirst(2)) : nil }.map { $0 >= 6 } == true
            ? maxBytes16 : maxBytes
        if data.count > most {
            return .failure(.init(code: "too-large", field: "", message: "manifest.json is over \(most) bytes"))
        }
        guard let obj else {
            return .failure(.init(code: "invalid", field: "", message: "manifest.json is not a JSON object"))
        }
        do {
            return .success(try RigPluginManifestChecker(obj, rigVersion: rigVersion).check())
        } catch let e as RigPluginManifestError {
            return .failure(e)
        } catch {
            return .failure(.init(code: "invalid", field: "", message: "\(error)"))
        }
    }

    // MARK: shared rules (also used by RigPluginStore, the scheme handler and the self-test)

    /// The schema's id: reverse-DNS, 3 to 64 characters, at least two labels of [a-z0-9-], none starting or ending
    /// with '-'. Also what makes an id safe as a folder name and a URL host.
    static func validId(_ s: String) -> Bool {
        (3...64).contains(s.count) && matches(s, idPattern)
    }

    static func isReserved(_ id: String) -> Bool { id == "com.ryanmye" || id.hasPrefix("com.ryanmye.") }

    /// Semver 2.0 by the schema's pattern → (major, minor, patch, pre-release); nil if it isn't, or a number is past
    /// 9 digits (a host rule: no Rig will ever be 1000000000.0.0, and Int must hold it).
    static func semver(_ s: String) -> (Int, Int, Int, String?)? {
        guard matches(s, semverPattern) else { return nil }
        var core = Substring(s)
        if let plus = core.firstIndex(of: "+") { core = core[..<plus] }
        var pre: String?
        if let dash = core.firstIndex(of: "-") {
            pre = String(core[core.index(after: dash)...])
            core = core[..<dash]
        }
        let n = core.split(separator: ".")
        guard n.count == 3, n.allSatisfy({ $0.count <= 9 }), let a = Int(n[0]), let b = Int(n[1]), let c = Int(n[2])
        else { return nil }
        return (a, b, c, pre)
    }

    /// -1, 0, 1 by semver precedence of the core and the pre-release (build ignored); nil if either is not semver.
    static func compareVersions(_ a: String, _ b: String) -> Int? {
        guard let x = semver(a), let y = semver(b) else { return nil }
        for (p, q) in [(x.0, y.0), (x.1, y.1), (x.2, y.2)] where p != q { return p < q ? -1 : 1 }
        switch (x.3, y.3) {
        case (nil, nil): return 0
        case (nil, _): return 1
        case (_, nil): return -1
        case let (p?, q?): return comparePre(p, q)
        }
    }

    /// Semver §11.4 (CATALOG, D69: the same order as `rigp catalogue add`, which writes the versions a catalogue's
    /// `newer` is checked by): dot-separated identifiers, numbers by value and below text, a longer list last.
    private static func comparePre(_ a: String, _ b: String) -> Int {
        let x = a.split(separator: "."), y = b.split(separator: ".")
        for (p, q) in zip(x, y) where p != q {
            let pn = p.utf8.allSatisfy { $0 >= 0x30 && $0 <= 0x39 }, qn = q.utf8.allSatisfy { $0 >= 0x30 && $0 <= 0x39 }
            if pn != qn { return pn ? -1 : 1 }
            if pn && p.utf8.count != q.utf8.count { return p.utf8.count < q.utf8.count ? -1 : 1 } // no leading zeros
            return p.utf8.lexicographicallyPrecedes(q.utf8) ? -1 : 1
        }
        return x.count == y.count ? 0 : (x.count < y.count ? -1 : 1)
    }

    /// A file inside the plugin folder (the schema's relPath, api.md §3 / §4.3): '/'-separated ASCII segments of
    /// `A-Za-z0-9_ .-` of at most 255, none starting with '.' or '~' or ending in ' ' or '.', so no '.', '..', hidden
    /// file, '\', NUL or control character can reach a file system call; at most 1024 characters.
    static func validRelativePath(_ p: String) -> Bool {
        p.utf8.count <= 1024 && matches(p, relPathPattern)
    }

    /// The manifest's display text (`plainText` and its caps, review round 1 N8): refused, never cleaned, at install.
    static func plain(_ s: String, min: Int, max: Int) -> Bool { RigPluginText.isPlain(s, min: min, max: max) }
}

/// One validation pass (throws the first problem: the install sheet shows one reason at a time).
private struct RigPluginManifestChecker {
    let o: [String: Any]
    let rigVersion: String

    init(_ o: [String: Any], rigVersion: String) {
        self.o = o
        self.rigVersion = rigVersion
    }

    private func bad(_ field: String, _ msg: String, _ code: String = "invalid") -> RigPluginManifestError {
        RigPluginManifestError(code: code, field: field, message: msg)
    }

    private static func isBool(_ v: Any?) -> Bool {
        guard let n = v as? NSNumber else { return false }
        return CFGetTypeID(n) == CFBooleanGetTypeID()
    }

    private static func isNumber(_ v: Any?) -> Bool {
        guard let n = v as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return false }
        return n.doubleValue.isFinite
    }

    private static func isInt(_ v: Any?) -> Bool {
        guard isNumber(v), let d = (v as? NSNumber)?.doubleValue else { return false }
        return d == d.rounded()
    }

    private static func isString(_ v: Any?) -> Bool { v is String && !(v is NSNumber) }

    /// A string field (`minLength: 1` unless `empty`), optionally matching `pattern` as a whole.
    private func string(_ field: String, _ v: Any?, label: String? = nil, empty: Bool = false,
                        pattern: String? = nil, hint: String = "") throws -> String {
        let name = label ?? field
        guard let s = v as? String, Self.isString(v) else { throw bad(field, "\(name) must be a string") }
        if !empty && s.isEmpty { throw bad(field, "\(name) is empty") }
        if let pattern, !RigPluginManifest.matches(s, pattern) {
            throw bad(field, "\(name) is not valid\(hint.isEmpty ? "" : ": \(hint)")")
        }
        return s
    }

    /// Display text (`plainText`): a string of `min`...`max` code points with no control, separator or bidi
    /// character.
    private func text(_ field: String, _ v: Any?, label: String? = nil, min: Int, max: Int) throws -> String {
        let name = label ?? field
        guard let s = v as? String, Self.isString(v) else { throw bad(field, "\(name) must be a string") }
        if min > 0 && s.isEmpty { throw bad(field, "\(name) is empty") }
        guard RigPluginManifest.plain(s, min: min, max: max) else {
            throw bad(field, "\(name) must be \(min > 0 ? "\(min) to " : "at most ")\(max) characters with no control "
                             + "or bidi characters")
        }
        return s
    }

    /// Unknown keys refused (the schema's `additionalProperties: false`).
    private func only(_ d: [String: Any], _ allowed: Set<String>, _ field: String) throws {
        for k in d.keys.sorted() where !allowed.contains(k) {
            throw bad(field.isEmpty ? k : "\(field).\(k)", "unknown field \(k)\(field.isEmpty ? "" : " in \(field)")")
        }
    }

    /// A non-empty array (`minItems: 1`), optionally `uniqueItems` (strings compared as strings, others as JSON).
    private func list(_ field: String, _ v: Any?, unique: Bool, max: Int = Int.max) throws -> [Any] {
        guard let a = v as? [Any] else { throw bad(field, "\(field) must be a list") }
        if a.isEmpty { throw bad(field, "\(field) is empty") }
        if a.count > max { throw bad(field, "\(field) has more than \(max) items") }
        if unique {
            var seen = Set<String>()
            for x in a {
                let key = (x as? String).map { "s:" + $0 } ?? Self.canonical(x)
                if !seen.insert(key).inserted { throw bad(field, "\(field) lists an item twice") }
            }
        }
        return a
    }

    private static func canonical(_ x: Any) -> String {
        guard JSONSerialization.isValidJSONObject([x]),
              let d = try? JSONSerialization.data(withJSONObject: [x], options: [.sortedKeys]) else { return "\(x)" }
        return String(decoding: d, as: UTF8.self)
    }

    func check() throws -> RigPluginManifest {
        try only(o, RigPluginManifest.topLevel, "")
        for k in RigPluginManifest.required where o[k] == nil { throw bad(k, "\(k) is missing") }

        // api first: a manifest for another major may differ in everything else
        let api = try string("api", o["api"], pattern: RigPluginManifest.apiPattern, hint: "MAJOR.MINOR, e.g. \"1.0\"")
        let parts = api.split(separator: ".")
        guard parts.count == 2, let major = Int(parts[0]), let minor = Int(parts[1]),
              major == RigPluginAPI.major, minor <= RigPluginAPI.minor else {
            throw bad("api", "needs plugin API \(api); this Worship Rig has \(RigPluginAPI.version)", "api-version")
        }
        let id = try string("id", o["id"], hint: "reverse-DNS, [a-z0-9.-], 3 to 64 characters (com.example.my-plugin)")
        guard RigPluginManifest.validId(id) else {
            throw bad("id", "id is not valid: reverse-DNS, [a-z0-9.-], 3 to 64 characters (com.example.my-plugin)")
        }
        let name = try text("name", o["name"], min: 1, max: 64)
        let version = try string("version", o["version"], pattern: RigPluginManifest.semverPattern,
                                 hint: "semver, e.g. 1.2.3")
        let author = try text("author", o["author"], min: 1, max: 100)
        let description = o["description"] == nil ? "" : try text("description", o["description"], min: 0, max: 1000)
        let license = try string("license", o["license"], pattern: RigPluginManifest.licensePattern,
                                 hint: "one SPDX id (MIT) or LicenseRef-…")
        let kindName = try string("kind", o["kind"])
        guard let kind = RigPluginManifest.Kind(rawValue: kindName) else {
            throw bad("kind", "kind must be importer, integration or content")
        }
        let minRig = try string("minRig", o["minRig"], pattern: RigPluginManifest.rigVersionPattern,
                                hint: "a Worship Rig version, e.g. 2.0.0")
        guard let c = RigPluginManifest.compareVersions(minRig, rigVersion), c <= 0 else {
            throw bad("minRig", "needs Worship Rig \(minRig) (this is \(rigVersion))", "api-version")
        }

        // the kind's own block is required; another kind's block is refused
        for k in RigPluginManifest.kinds where k != kind.rawValue && o[k] != nil {
            throw bad(k, "\(k) is not allowed when kind is \(kind.rawValue)")
        }
        // PACKS (D100): a sound pack is a `content` plugin with nothing but its `soundPack`: no folders of its own
        let soundsOnly = kind == .content && o["soundPack"] != nil
        if soundsOnly, o["content"] != nil {
            throw bad("content", "content is not allowed beside soundPack: a sound pack has only its sounds")
        }
        if o[kind.rawValue] == nil, !soundsOnly {
            throw bad(kind.rawValue, "\(kind.rawValue) is missing (kind \(kind.rawValue) needs it)")
        }

        var entry: String?
        if kind == .content {
            for k in ["entry", "settings", "settingsVersion"] where o[k] != nil {
                throw bad(k, "a content pack runs no code: no \(k)")
            }
        } else {
            guard o["entry"] != nil else { throw bad("entry", "entry is missing") }
            let e = try string("entry", o["entry"])
            guard RigPluginManifest.validRelativePath(e), e.hasSuffix(".js") else {
                throw bad("entry", "entry is not valid: a .js file inside the plugin folder (ASCII, no '..', no '/' "
                                   + "first)")
            }
            entry = e
        }

        guard let perms = o["permissions"] as? [String: Any] else {
            throw bad("permissions", "permissions must be an object")
        }
        var settingsVersion = 1
        if let sv = o["settingsVersion"] {
            guard Self.isInt(sv), let d = (sv as? NSNumber)?.doubleValue, d >= 1, d <= 1e9 else {
                throw bad("settingsVersion", "settingsVersion must be a whole number of 1 or more")
            }
            settingsVersion = Int(d)
        }
        let settings = try checkSettings()
        // PLAYNOTES (host rule): `play` is API 1.1's; a manifest written for 1.0 can't ask for it
        if perms["play"] != nil, minor < 1 {
            throw bad("permissions.play", "play needs plugin API 1.1 (set api to \"1.1\")")
        }
        // SETLIST (host rule): `setlist` is API 1.1's; a manifest written for 1.0 can't ask for it
        if perms["setlist"] != nil, minor < 1 {
            throw bad("permissions.setlist", "setlist needs plugin API 1.1 (set api to \"1.1\")")
        }
        // SONGMAKE (host rule): `songs` is API 1.4's
        if perms["songs"] != nil, minor < 4 {
            throw bad("permissions.songs", "songs needs plugin API 1.4 (set api to \"1.4\")")
        }
        // AFTERGLOW (host rule): `keys` is API 1.7's
        if perms["keys"] != nil, minor < RigPluginKeysPolicy.minMinor {
            throw bad("permissions.keys", "keys needs plugin API 1.7 (set api to \"1.7\")")
        }
        if perms["keys"] != nil, perms["net"] != nil { // what it hears can't leave the Mac
            throw bad("permissions.keys", "a plugin that hears the player's notes can't have net")
        }
        let (actions, notify) = try checkPermissions(perms, kind: kind, settings: settings)
        if !soundsOnly {
            try checkBlock(kind, perms)
        } else if !perms.isEmpty { throw bad("permissions", "a sound pack asks for no permissions") }
        let panelTitle = try checkPanel(perms, minor: minor)
        let window = try checkWindow(perms, kind: kind, minor: minor)
        let sounds = try checkSounds(perms, kind: kind, minor: minor)
        var pack: RigPluginPackSpec?
        if let x = o["soundPack"] { // PLUGSOUNDS
            if kind == .importer { throw bad("soundPack", "soundPack is not allowed when kind is \(kind.rawValue)") }
            let least = kind == .content ? 7 : 6 // PACKS (D100): alone, from API 1.7 (Rig 2.9)
            if minor < least { throw bad("soundPack", "soundPack needs plugin API 1.\(least) (set api to \"1.\(least)\")") }
            switch RigPluginPack.parse(x) {
            case .failure(let e): throw bad("soundPack", e.message)
            case .success(let p): pack = p
            }
            if kind == .content, pack?.downloads != true { // nothing is beside it, so there is nowhere else to get them
                throw bad("soundPack", "soundPack needs url, sha256 and size when kind is content")
            }
        }

        return RigPluginManifest(api: api, id: id, name: name, version: version, author: author,
                                 description: description, kind: kind, minRig: minRig, entry: entry, license: license,
                                 permissions: perms, actions: actions, notify: notify, settings: settings,
                                 settingsVersion: settingsVersion, panelTitle: panelTitle, window: window, sounds: sounds,
                                 pack: pack,
                                 reserved: RigPluginManifest.isReserved(id), raw: o)
    }

    /// The fields each setting type may have (the schema's textField … mapField).
    private static let settingFields: [String: Set<String>] = [
        "text": ["default"], "number": ["default", "min", "max", "off"], "bool": ["default"],
        "choice": ["default", "choices"], "lan-host": ["default"], "secret": [], "map": ["default"],
    ]

    private func checkSettings() throws -> [[String: Any]] {
        guard let s = o["settings"] else { return [] }
        guard let items = s as? [Any] else { throw bad("settings", "settings must be a list") }
        if items.count > 32 { throw bad("settings", "settings has more than 32 fields") }
        var keys = Set<String>()
        var out: [[String: Any]] = []
        for (i, item) in items.enumerated() {
            let f = "settings[\(i)]"
            guard let d = item as? [String: Any] else { throw bad(f, "\(f) must be an object") }
            for r in ["key", "type", "label"] where d[r] == nil { throw bad(f, "\(f).\(r) is missing") }
            let key = try string(f, d["key"], label: "\(f).key", pattern: RigPluginManifest.settingKeyPattern,
                                 hint: "a letter, then letters, digits or _ (at most 64)")
            guard let type = d["type"] as? String, RigPluginManifest.settingTypes.contains(type) else {
                let types = RigPluginManifest.settingTypes.sorted().joined(separator: ", ")
                throw bad(f, "\(f).type must be one of \(types)")
            }
            _ = try text(f, d["label"], label: "\(f).label", min: 1, max: 200)
            try only(d, Set(["key", "type", "label", "required"]).union(Self.settingFields[type] ?? []), f)
            // host rule: one value per key
            guard keys.insert(key).inserted else { throw bad(f, "settings key \(key) appears twice") }
            if let r = d["required"], !Self.isBool(r) { throw bad(f, "\(f).required must be true or false") }
            if let r = d["off"], !Self.isBool(r) { throw bad(f, "\(f).off must be true or false") }
            for n in ["min", "max"] where d[n] != nil && !Self.isNumber(d[n]) {
                throw bad(f, "\(f).\(n) must be a number")
            }
            var choices: [String] = []
            if type == "choice" {
                guard let c = d["choices"] else { throw bad(f, "\(f).choices is missing") }
                for x in try list("\(f).choices", c, unique: false, max: 64) {
                    guard let cd = x as? [String: Any] else { throw bad(f, "\(f).choices are {value, label}") }
                    try only(cd, ["value", "label"], "\(f).choices")
                    for r in ["value", "label"] where cd[r] == nil { throw bad(f, "\(f).choices need \(r)") }
                    let v = try text(f, cd["value"], label: "\(f).choices value", min: 1, max: 64)
                    _ = try text(f, cd["label"], label: "\(f).choices label", min: 1, max: 200)
                    // host rule: the stored value names one choice
                    if choices.contains(v) { throw bad(f, "\(f).choices has \(v) twice") }
                    choices.append(v)
                }
            }
            if let dv = d["default"] {
                let ok: Bool
                switch type {
                case "number": ok = Self.isNumber(dv)
                case "bool": ok = Self.isBool(dv)
                case "map":
                    // at most 64 names (plainText, 1-64) to numbers or strings of at most 256
                    ok = (dv as? [String: Any]).map {
                        $0.count <= 64 && $0.allSatisfy { k, v in
                            RigPluginManifest.plain(k, min: 1, max: 64)
                                && ((Self.isString(v) && ((v as? String)?.unicodeScalars.count ?? 0) <= 256)
                                    || Self.isNumber(v))
                        }
                    } ?? false
                case "text":
                    ok = Self.isString(dv) && RigPluginManifest.plain(dv as? String ?? "", min: 0, max: 1024)
                case "lan-host":
                    ok = Self.isString(dv) && RigPluginManifest.matches(dv as? String ?? "", #"[A-Za-z0-9.:-]{1,253}"#)
                default: ok = Self.isString(dv)
                }
                if !ok { throw bad(f, "\(f).default does not fit type \(type)") }
                // host rules: a choice default is a choice; a number default is within min...max
                if type == "choice", let v = dv as? String, !choices.contains(v) {
                    throw bad(f, "\(f).default \(v) is not one of the choices")
                }
                if type == "number", let x = (dv as? NSNumber)?.doubleValue {
                    if let lo = (d["min"] as? NSNumber)?.doubleValue, x < lo {
                        throw bad(f, "\(f).default is below min")
                    }
                    if let hi = (d["max"] as? NSNumber)?.doubleValue, x > hi {
                        throw bad(f, "\(f).default is above max")
                    }
                }
            }
            if type == "number", let lo = (d["min"] as? NSNumber)?.doubleValue,
               let hi = (d["max"] as? NSNumber)?.doubleValue, lo > hi {
                throw bad(f, "\(f).min is above max")
            }
            out.append(d)
        }
        // api.md §5.1: all values together at most 16 KiB of JSON (the defaults are the first values)
        var defaults: [String: Any] = [:]
        for d in out { if let k = d["key"] as? String, let v = d["default"] { defaults[k] = v } }
        if RigPluginSettings.jsonBytes(defaults) > RigPluginSettings.maxBytes {
            throw bad("settings", "the settings defaults are over 16 KiB of JSON together")
        }
        return out
    }

    private func checkPermissions(_ p: [String: Any], kind: RigPluginManifest.Kind,
                                  settings: [[String: Any]]) throws -> ([String], Bool) {
        let allowed = (RigPluginManifest.permissionsByKind[kind] ?? [])
            .union(kind == .content ? [] : RigPluginManifest.codeKindPermissions)
        for k in p.keys.sorted() where !allowed.contains(k) {
            let known = RigPluginManifest.permissionsByKind.values.contains { $0.contains(k) }
                || RigPluginManifest.codeKindPermissions.contains(k)
            throw bad("permissions.\(k)", known ? "a \(kind.rawValue) plugin cannot ask for \(k)"
                                                : "unknown permission \(k)")
        }
        var actions: [String] = []
        var notify = false
        if let n = p["notify"] {
            guard Self.isBool(n), (n as? NSNumber)?.boolValue == true else {
                throw bad("permissions.notify", "notify must be true (leave it out for no toasts)")
            }
            notify = true
        }
        if let pl = p["play"] {
            // PLAYNOTES (API 1.1): play notes on the user's instruments, within Rig's caps (RigPluginPlayPolicy)
            guard Self.isBool(pl), (pl as? NSNumber)?.boolValue == true else {
                throw bad("permissions.play", "play must be true (leave it out for no notes)")
            }
        }
        if let sl = p["setlist"] {
            // SETLIST (API 1.1): build setlists from library songs and set their keys (RigPluginSetlistPolicy)
            guard Self.isBool(sl), (sl as? NSNumber)?.boolValue == true else {
                throw bad("permissions.setlist", "setlist must be true (leave it out for no setlists)")
            }
        }
        if let sg = p["songs"] {
            // SONGMAKE (API 1.4): make songs of its own and see the instruments there are (RigPluginSongPolicy)
            guard Self.isBool(sg), (sg as? NSNumber)?.boolValue == true else {
                throw bad("permissions.songs", "songs must be true (leave it out for no songs)")
            }
        }
        if let ks = p["keys"] {
            // AFTERGLOW (API 1.7): hear the notes the player plays (RigPluginKeysPolicy)
            guard Self.isBool(ks), (ks as? NSNumber)?.boolValue == true else {
                throw bad("permissions.keys", "keys must be true (leave it out to hear nothing)")
            }
        }
        if let c = p["convert"] {
            guard Self.isBool(c), (c as? NSNumber)?.boolValue == true else {
                throw bad("permissions.convert", "convert must be true (leave it out for no conversion)")
            }
        }
        if let q = p["quotaGB"] {
            guard Self.isNumber(q), let g = (q as? NSNumber)?.doubleValue, g > 0, g <= RigPluginManifest.maxQuotaGB
            else { throw bad("permissions.quotaGB", "quotaGB must be a number above 0 and at most 60") }
        }
        for k in ["convert", "quotaGB"] where p[k] != nil && p["write"] == nil {
            throw bad("permissions.\(k)", "\(k) needs permissions.write")
        }
        if let w = p["write"] {
            for x in try list("permissions.write", w, unique: true) {
                guard let s = x as? String, RigPluginManifest.writeTargets.contains(s) else {
                    throw bad("permissions.write", "write lists samples, pads and/or patches")
                }
            }
        }
        if let r = p["read"] {
            if kind == .importer {
                for (i, item) in try list("permissions.read", r, unique: false, max: 16).enumerated() {
                    let f = "permissions.read[\(i)]"
                    guard let d = item as? [String: Any] else { throw bad(f, "\(f) must be {pick, label, types}") }
                    try only(d, ["pick", "label", "types"], f)
                    guard let pick = d["pick"] as? String, pick == "file" || pick == "folder" else {
                        throw bad(f, "\(f).pick must be file or folder")
                    }
                    _ = try text(f, d["label"], label: "\(f).label", min: 1, max: 200)
                    for t in try list("\(f).types", d["types"], unique: true, max: 32) {
                        guard let ext = t as? String, Self.isString(t),
                              RigPluginManifest.matches(ext, RigPluginManifest.typePattern) else {
                            throw bad(f, "\(f).types lists extensions like \".pkg\"")
                        }
                    }
                }
            } else {
                for x in try list("permissions.read", r, unique: true) {
                    guard let s = x as? String, RigPluginManifest.integrationTopics.contains(s) else {
                        let names = RigPluginManifest.integrationTopics.sorted().joined(separator: ", ")
                        throw bad("permissions.read", "read lists topics: \(names)")
                    }
                }
            }
        }
        if let a = p["actions"] {
            for item in try list("permissions.actions", a, unique: true) {
                guard let name = item as? String, Self.isString(item),
                      RigPluginManifest.matches(name, RigPluginManifest.actionNamePattern) else {
                    throw bad("permissions.actions", "actions must be action names")
                }
                // host rule: membership (the trusted-tier cap, §3.3)
                if let why = RigPluginActions.refusal(name) { throw bad("permissions.actions", why) }
                actions.append(name)
            }
        }
        if let n = p["net"] {
            let hostKeys = Set(settings.filter { ["lan-host", "text"].contains($0["type"] as? String ?? "") }
                .compactMap { $0["key"] as? String })
            for (i, item) in try list("permissions.net", n, unique: false).enumerated() {
                let f = "permissions.net[\(i)]"
                guard let d = item as? [String: Any] else { throw bad(f, "\(f) must be {proto, host, port, scope}") }
                try only(d, ["proto", "host", "port", "scope"], f)
                guard let proto = d["proto"] as? String, RigPluginManifest.netProtos.contains(proto) else {
                    throw bad(f, "\(f).proto must be ws, wss, http or https")
                }
                let host = try string(f, d["host"], label: "\(f).host", pattern: RigPluginManifest.netHostPattern,
                                      hint: "a host name, an address or $setting:<key>")
                // host rule: $setting names a field that holds a host
                if host.hasPrefix("$setting:"), !hostKeys.contains(String(host.dropFirst(9))) {
                    throw bad(f, "\(f).host names a setting that is not a lan-host or text field")
                }
                guard Self.isInt(d["port"]), let port = (d["port"] as? NSNumber)?.doubleValue, port >= 1, port <= 65535
                else { throw bad(f, "\(f).port must be 1 to 65535") }
                guard let scope = d["scope"] as? String, scope == "lan" || scope == "internet" else {
                    throw bad(f, "\(f).scope must be lan or internet")
                }
                // host rule (pl7-security-midway S4, coordinator's ruling): under lan a literal host is an address, a
                // .local name or a single-label name, so a public DNS name its author controls can't be pointed at
                // any LAN device; a host the user picks comes from a `$setting:`
                if scope == "lan", !host.hasPrefix("$setting:"), !RigPluginManifest.lanHostOK(host) {
                    throw bad(f, "\(f).host under lan must be an address, a .local name, a single-label name or "
                              + "$setting:<key>")
                }
            }
        }
        if let e = p["exports"] {
            var names = Set<String>()
            for (i, item) in try list("permissions.exports", e, unique: false).enumerated() {
                let f = "permissions.exports[\(i)]"
                guard let d = item as? [String: Any] else { throw bad(f, "\(f) must be {name, label}") }
                try only(d, ["name", "label"], f)
                for r in ["name", "label"] where d[r] == nil { throw bad(f, "\(f).\(r) is missing") }
                let name = try string(f, d["name"], label: "\(f).name", pattern: RigPluginManifest.exportNamePattern,
                                      hint: "a letter, then letters, digits, '.' or '-' (at most 64)")
                // host rule: a pedal or MIDI Learn binding names one export
                guard names.insert(name).inserted else { throw bad(f, "\(f).name \(name) is listed twice") }
                _ = try text(f, d["label"], label: "\(f).label", min: 1, max: 200)
            }
        }
        return (actions, notify)
    }

    /// PANELS (API 1.1, PANEL.md "Manifest"): `panel {title}` and `permissions.panel: true` come together, and only
    /// in a manifest written for API 1.1 or later (a host rule). The title is plainText of 1-12 characters.
    private func checkPanel(_ perms: [String: Any], minor: Int) throws -> String? {
        if let pp = perms["panel"] {
            guard Self.isBool(pp), (pp as? NSNumber)?.boolValue == true else {
                throw bad("permissions.panel", "panel must be true (leave it out for no sidebar tab)")
            }
            if minor < 1 { throw bad("permissions.panel", "panel needs plugin API 1.1 (set api to \"1.1\")") }
        }
        guard let block = o["panel"] else {
            if perms["panel"] != nil { throw bad("permissions.panel", "permissions.panel needs a panel block") }
            return nil
        }
        guard let b = block as? [String: Any] else { throw bad("panel", "panel must be an object {title}") }
        try only(b, ["title"], "panel")
        let title = try text("panel", b["title"], label: "panel.title", min: 1, max: 12)
        if perms["panel"] == nil { throw bad("panel", "panel needs permissions.panel") }
        return title
    }

    /// WINDOW (API 1.2, D70): `window {entry, title, width, height, minWidth?, minHeight?}` and `permissions.window:
    /// true` come together, in an integration written for API 1.2 or later (a host rule). Sizes are clamped to Rig's
    /// range, not refused.
    private func checkWindow(_ perms: [String: Any], kind: RigPluginManifest.Kind,
                             minor: Int) throws -> RigPluginWindowSpec? {
        if let wp = perms["window"] {
            guard Self.isBool(wp), (wp as? NSNumber)?.boolValue == true else {
                throw bad("permissions.window", "window must be true (leave it out for no window)")
            }
            if minor < 2 { throw bad("permissions.window", "window needs plugin API 1.2 (set api to \"1.2\")") }
        }
        guard let block = o["window"] else {
            if perms["window"] != nil { throw bad("permissions.window", "permissions.window needs a window block") }
            return nil
        }
        if kind != .integration { throw bad("window", "window is not allowed when kind is \(kind.rawValue)") }
        guard let b = block as? [String: Any] else {
            throw bad("window", "window must be an object {entry, title, width, height}")
        }
        try only(b, ["entry", "title", "width", "height", "minWidth", "minHeight"], "window")
        for k in ["entry", "title", "width", "height"] where b[k] == nil {
            throw bad("window", "window.\(k) is missing")
        }
        let entry = try string("window", b["entry"], label: "window.entry")
        guard RigPluginManifest.validRelativePath(entry), entry.hasSuffix(".html") else {
            throw bad("window", "window.entry is not valid: a .html file inside the plugin folder (ASCII, no '..', no "
                                + "'/' first)")
        }
        let title = try text("window", b["title"], label: "window.title", min: 1, max: 24)
        func size(_ k: String) throws -> Double? {
            guard let v = b[k] else { return nil }
            guard Self.isNumber(v), let d = (v as? NSNumber)?.doubleValue, d.isFinite, d > 0 else {
                throw bad("window", "window.\(k) must be a number above 0")
            }
            return d
        }
        let w = try size("width") ?? 0, h = try size("height") ?? 0
        let spec = RigPluginWindowSpec(entry: entry, title: title, width: w, height: h,
                                       minWidth: try size("minWidth"), minHeight: try size("minHeight"))
        if perms["window"] == nil { throw bad("window", "window needs permissions.window") }
        return spec
    }

    /// SOUNDS (API 1.2, D71): `permissions.sounds: true`, and optionally `sounds`: 1 to 32 recordings of the package (64 from API 1.3, 320 from 1.6). A
    /// plugin without the list plays only what the user adds.
    private func checkSounds(_ perms: [String: Any], kind: RigPluginManifest.Kind,
                             minor: Int) throws -> [RigPluginSoundSpec] {
        if let sp = perms["sounds"] {
            guard Self.isBool(sp), (sp as? NSNumber)?.boolValue == true else {
                throw bad("permissions.sounds", "sounds must be true (leave it out for no sounds)")
            }
            if minor < 2 { throw bad("permissions.sounds", "sounds needs plugin API 1.2 (set api to \"1.2\")") }
        }
        guard let block = o["sounds"] else { return [] }
        if kind != .integration { throw bad("sounds", "sounds is not allowed when kind is \(kind.rawValue)") }
        var ids = Set<String>()
        var out: [RigPluginSoundSpec] = []
        let most = minor >= 6 ? RigPluginSoundPolicy.bundledMax16
            : minor >= 3 ? RigPluginSoundPolicy.bundledMax13 : RigPluginSoundPolicy.bundledMax
        for (i, x) in try list("sounds", block, unique: false, max: most).enumerated() {
            let f = "sounds[\(i)]"
            guard let d = x as? [String: Any] else { throw bad("sounds", "\(f) must be {id, file, label, …}") }
            try only(d, ["id", "file", "label", "loop", "gain", "credit"], "sounds")
            for r in ["id", "file", "label"] where d[r] == nil { throw bad("sounds", "\(f).\(r) is missing") }
            let id = try string("sounds", d["id"], label: "\(f).id", pattern: RigPluginSoundPolicy.idPattern,
                                hint: "1 to 32 of a-z 0-9 -")
            if id.hasPrefix(RigPluginSoundPolicy.userPrefix) {
                throw bad("sounds", "\(f).id can't start with u- (the user's own sounds do)")
            }
            guard ids.insert(id).inserted else { throw bad("sounds", "sounds has the id \(id) twice") }
            let file = try string("sounds", d["file"], label: "\(f).file")
            guard RigPluginSoundPolicy.validFile(file) else {
                throw bad("sounds", "\(f).file is not valid: a .wav, .flac, .m4a, .aac, .mp3, .caf, .aif or .aiff file "
                                    + "inside the plugin folder")
            }
            let label = try text("sounds", d["label"], label: "\(f).label", min: 1, max: RigPluginSoundPolicy.labelMax)
            if let l = d["loop"], !Self.isBool(l) { throw bad("sounds", "\(f).loop must be true or false") }
            var gain = 1.0
            if let g = d["gain"] {
                guard Self.isNumber(g), let v = (g as? NSNumber)?.doubleValue, v >= 0, v <= 1 else {
                    throw bad("sounds", "\(f).gain must be 0 to 1")
                }
                gain = v
            }
            let credit = d["credit"] == nil ? ""
                : try text("sounds", d["credit"], label: "\(f).credit", min: 1, max: RigPluginSoundPolicy.creditMax)
            out.append(RigPluginSoundSpec(id: id, file: file, label: label,
                                          loop: (d["loop"] as? NSNumber)?.boolValue ?? false, gain: gain,
                                          credit: credit))
        }
        if perms["sounds"] == nil { throw bad("sounds", "sounds needs permissions.sounds") }
        return out
    }

    private func checkBlock(_ kind: RigPluginManifest.Kind, _ perms: [String: Any]) throws {
        let field = kind.rawValue
        guard let b = o[field] as? [String: Any] else { throw bad(field, "\(field) must be an object") }
        switch kind {
        case .importer:
            try only(b, ["outputs"], field)
            guard let outs = b["outputs"] else { throw bad(field, "an importer needs importer.outputs") }
            let write = Set((perms["write"] as? [Any] ?? []).compactMap { $0 as? String })
            for x in try list("importer.outputs", outs, unique: true) {
                guard let s = x as? String, RigPluginManifest.writeTargets.contains(s) else {
                    throw bad(field, "importer.outputs lists samples, pads and/or patches")
                }
                // host rule: it can only output where it may write
                if !write.contains(s) { throw bad(field, "importer.outputs has \(s) but permissions.write does not") }
            }
        case .integration:
            try only(b, ["keepPlayingOnDisconnect"], field)
            if let k = b["keepPlayingOnDisconnect"], !Self.isBool(k) {
                throw bad(field, "integration.keepPlayingOnDisconnect must be true or false")
            }
        case .content:
            if !perms.isEmpty { throw bad("permissions", "a content pack asks for no permissions") }
            try only(b, ["samples", "patchPacks", "pads"], field)
            if b.isEmpty { throw bad(field, "a content pack lists at least one folder") }
            for k in b.keys.sorted() {
                for x in try list("content.\(k)", b[k], unique: true) {
                    guard let s = x as? String, RigPluginManifest.validRelativePath(s) else {
                        throw bad(field, "content.\(k) must list folders inside the pack")
                    }
                }
            }
        }
    }
}
#endif
