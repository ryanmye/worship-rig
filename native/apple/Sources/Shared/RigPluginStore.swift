// Plugin storage and discovery (PLUGINS-PROPOSAL §2.3 layout, §5 flow 2 "Install from folder", §4.4). Lane PL2. macOS
// only. UNBUILT on Linux (compiled by mac-check).
//
//   <root> = ~/Library/Application Support/Worship Rig Native/Plugins   (RigPaths.pluginsDir; the self-test's temp)
//   <root>/<id>/<version>/        the plugin's files, as copied at install (0700)
//   <root>/<id>/installed.json    the host's record: {id, version, files: {path: sha256}, installedAt, signed: false}.
//                                 The scheme handler serves only these paths, and only while each still hashes to
//                                 its value (RigPluginFiles.readVerified). PL6's signature covers the same map.
//   <root>/<id>/data.json         storage.get / .set, at most 256 KB (RigPluginLimits.storageMaxBytes)
//   UserDefaults `rigPlugins`     {<id>: {enabled: Bool, settings: "<JSON>", settingsVersion: Int, approved: "<JSON>",
//                                 source: "<path>"}} (PL3 adds the grants here; PL4's form writes the settings through
//                                 setSettings, its permission sheet `approved` through approve, and an install records
//                                 the folder it came from for Reload). The values are kept as JSON text: a
//                                 switched-off number is null, which a property list can't hold.
//   Keychain                      `secret` settings (PL1 review N6): generic passwords, service
//                                 "com.ryanmye.worshiprig.native.plugin.<id>", account = the key. Never in
//                                 UserDefaults, data.json, a log or a backup; removed with the plugin.
//
// Discovery reads only installed.json records and the manifest inside the version folder (re-validated: a manifest
// written for a newer host after an app downgrade is listed as a problem, not run). Install copies, never links or
// moves, and leaves the plugin disabled: PL4's permission sheet enables it.
//
// The proposal says `~/Library/Application Support/Worship Rig/Plugins/`; the native app's support folder is
// "Worship Rig Native" (RigPaths.supportDirName: the Electron app owns "Worship Rig"), so that is where they go.
#if os(macOS)
import Foundation
import Security

struct RigInstalledPlugin {
    let manifest: RigPluginManifest
    /// The version folder (the plugin's files).
    let dir: URL
    /// path → SHA-256, from installed.json.
    let files: [String: String]
    let signed: Bool
    let installedAt: Double
    var enabled: Bool

    var id: String { manifest.id }
}

final class RigPluginStore {
    let root: URL
    /// false in the self-test: nothing is read from or written to UserDefaults.
    let persist: Bool
    static let defaultsKey = "rigPlugins"
    private var memory: [String: Any] = [:]
    /// persist == false: the secrets the Keychain would hold, by id then key.
    private var memorySecrets: [String: [String: String]] = [:]
    /// Folders that failed discovery, with why (listed by PL4 so a broken plugin can be removed).
    private(set) var problems: [String: String] = [:]

    init(root: URL, persist: Bool) {
        self.root = root
        self.persist = persist
    }

    // MARK: state

    private var state: [String: Any] {
        get { persist ? (UserDefaults.standard.dictionary(forKey: Self.defaultsKey) ?? [:]) : memory }
        set {
            if persist { UserDefaults.standard.set(newValue, forKey: Self.defaultsKey) } else { memory = newValue }
        }
    }

    /// Ruling (k): in 2.0 there is no signing and the developer switch is the only gate, so an unsigned folder
    /// install may use any id, `com.ryanmye.*` included. TODO(2.1 signing, PL6): set this to refuse a reserved id
    /// unless the signature is Ryan's (`signed` is always false in 2.0). The seam is here so the unit tests and the
    /// self-test pin today's answer and 2.1 changes one place.
    var reservedIdPolicy: (_ manifest: RigPluginManifest, _ signed: Bool) -> String? = { _, _ in nil }

    /// Lane PL3: an importer's picks, [{index, pick, bookmark (security-scoped, read-only), name}]; forgotten on
    /// remove with the rest of the id's state.
    func grants(_ id: String) -> [[String: Any]] {
        ((state[id] as? [String: Any])?["grants"] as? [[String: Any]]) ?? []
    }

    func setGrants(_ id: String, _ list: [[String: Any]]) {
        var s = state
        var e = s[id] as? [String: Any] ?? [:]
        e["grants"] = list.isEmpty ? nil : list
        s[id] = e
        state = s
    }

    func isEnabled(_ id: String) -> Bool { ((state[id] as? [String: Any])?["enabled"] as? Bool) == true }

    func setEnabled(_ id: String, _ on: Bool) {
        var s = state
        var e = s[id] as? [String: Any] ?? [:]
        e["enabled"] = on
        s[id] = e
        state = s
    }

    /// PL4: the permissions the user approved on the permission sheet (the manifest's `permissions` as it was then),
    /// nil before the first approval. Kept over an install (an upgrade's sheet shows only what is new: §5 flow 3) and
    /// forgotten with the plugin. Stored as JSON text, as the settings are.
    func approved(_ id: String) -> [String: Any]? {
        guard let t = (state[id] as? [String: Any])?["approved"] as? String else { return nil }
        return (try? JSONSerialization.jsonObject(with: Data(t.utf8))) as? [String: Any]
    }

    /// The user approved `permissions` for `id` (a plugin of `kind`): recorded, and the plugin enabled.
    func approve(_ id: String, _ permissions: [String: Any], kind: String) {
        setApproval(id, permissions, kind: kind, enable: true)
    }

    /// The kind of plugin the approval was for (PL4 review N5: content that becomes code asks again); nil before.
    func approvedKind(_ id: String) -> String? {
        (state[id] as? [String: Any])?["approvedKind"] as? String
    }

    private func setApproval(_ id: String, _ permissions: [String: Any]?, kind: String?, enable: Bool) {
        var s = state
        var e = s[id] as? [String: Any] ?? [:]
        if let permissions {
            guard JSONSerialization.isValidJSONObject(permissions),
                  let d = try? JSONSerialization.data(withJSONObject: permissions, options: [.sortedKeys]) else {
                return
            }
            e["approved"] = String(decoding: d, as: UTF8.self)
            e["approvedKind"] = kind
        } else {
            e.removeValue(forKey: "approved")
            e.removeValue(forKey: "approvedKind")
        }
        if enable { e["enabled"] = true }
        s[id] = e
        state = s
    }

    /// PL4 review S2: every entry that is enabled without an approval covering what it asks for (enabled before the
    /// permission sheet existed, or by any path but the sheet) is disabled, so its row shows Enable, which opens the
    /// sheet. RigPlugins does this at init, before `launch`. The ids it disabled.
    @discardableResult
    func disableUnapproved(rigVersion: String) -> [String] {
        var out: [String] = []
        for p in list(rigVersion: rigVersion) where p.enabled
            && !RigPluginGrants.covers(approved: approved(p.id), requested: p.manifest.permissions) {
            setEnabled(p.id, false)
            out.append(p.id)
        }
        return out
    }

    /// PL4: the folder `id` was last installed from (Settings › Plugins' Reload copies it again); nil if unknown.
    func source(_ id: String) -> URL? {
        ((state[id] as? [String: Any])?["source"] as? String).map { URL(fileURLWithPath: $0, isDirectory: true) }
    }

    private func setSource(_ id: String, _ url: URL) {
        var s = state
        var e = s[id] as? [String: Any] ?? [:]
        e["source"] = url.path
        s[id] = e
        state = s
    }

    /// The stored settings values and their settingsVersion; nil when none were ever stored. `secretKeys` (the
    /// manifest's `secret` fields) are read from the Keychain.
    func settings(_ id: String, secretKeys: Set<String> = []) -> RigPluginSettingsRecord? {
        guard let e = state[id] as? [String: Any], let text = e["settings"] as? String,
              var v = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return nil }
        for k in secretKeys {
            v.removeValue(forKey: k)
            if let x = secret(id, k) { v[k] = x }
        }
        return RigPluginSettingsRecord(version: (e["settingsVersion"] as? NSNumber)?.intValue ?? 1, values: v)
    }

    /// Store `r`; the values of `secretKeys` go to the Keychain (a missing one is deleted there), the rest to
    /// UserDefaults.
    func setSettings(_ id: String, _ r: RigPluginSettingsRecord, secretKeys: Set<String> = []) {
        var plain = r.values
        for k in secretKeys {
            let v = plain.removeValue(forKey: k) as? String
            setSecret(id, k, v)
        }
        guard JSONSerialization.isValidJSONObject(plain),
              let d = try? JSONSerialization.data(withJSONObject: plain, options: [.sortedKeys]) else { return }
        var s = state
        var e = s[id] as? [String: Any] ?? [:]
        e["settings"] = String(decoding: d, as: UTF8.self)
        e["settingsVersion"] = r.version
        s[id] = e
        state = s
    }

    // MARK: secrets (Keychain)

    static func keychainService(_ id: String) -> String { "com.ryanmye.worshiprig.native.plugin.\(id)" }

    /// What UserDefaults holds for `id` (the self-test and the unit tests check no secret is in it).
    func rawState(_ id: String) -> [String: Any]? { state[id] as? [String: Any] }

    func secret(_ id: String, _ key: String) -> String? {
        guard persist else { return memorySecrets[id]?[key] }
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: Self.keychainService(id), kSecAttrAccount as String: key,
                                kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }

    func setSecret(_ id: String, _ key: String, _ value: String?) {
        guard persist else {
            memorySecrets[id, default: [:]][key] = value
            return
        }
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: Self.keychainService(id), kSecAttrAccount as String: key]
        SecItemDelete(q as CFDictionary)
        guard let value else { return }
        var add = q
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        let st = SecItemAdd(add as CFDictionary, nil)
        if st != errSecSuccess { NSLog("rig plugins: %@: a secret setting could not be stored (%d)", id, st) }
    }

    private func forgetSecrets(_ id: String) {
        guard persist else {
            memorySecrets.removeValue(forKey: id)
            return
        }
        let q: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                kSecAttrService as String: Self.keychainService(id)]
        SecItemDelete(q as CFDictionary)
    }

    private func forget(_ id: String) {
        var s = state
        s.removeValue(forKey: id)
        state = s
    }

    // MARK: discovery

    private func ensureRoot() throws {
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
    }

    /// Every installed plugin that still validates, by id order. Folders that don't are in `problems`.
    func list(rigVersion: String) -> [RigInstalledPlugin] {
        problems = [:]
        guard let ids = try? FileManager.default.contentsOfDirectory(atPath: root.path) else { return [] }
        var out: [RigInstalledPlugin] = []
        for id in ids.sorted() where !id.hasPrefix(".") {
            switch load(id, rigVersion: rigVersion) {
            case .success(let p): out.append(p)
            case .failure(let e): problems[id] = e.message
            }
        }
        return out
    }

    func load(_ id: String, rigVersion: String) -> Result<RigInstalledPlugin, RigPluginFilesError> {
        guard RigPluginManifest.validId(id) else { return .failure(.init(code: "invalid", message: "not a plugin id")) }
        let base = root.appendingPathComponent(id, isDirectory: true)
        guard let recData = RigPluginFiles.readSmall(base, "installed.json", max: 1 << 20),
              let rec = (try? JSONSerialization.jsonObject(with: recData)) as? [String: Any],
              rec["id"] as? String == id, let version = rec["version"] as? String,
              RigPluginManifest.semver(version) != nil,
              let files = rec["files"] as? [String: String] else {
            return .failure(.init(code: "invalid", message: "installed.json is missing or damaged"))
        }
        let dir = base.appendingPathComponent(version, isDirectory: true)
        guard let sha = files["manifest.json"],
              let mdata = RigPluginFiles.readVerified(dir, "manifest.json", sha: sha, max: RigPluginManifest.maxBytes)
        else {
            return .failure(.init(code: "invalid", message: "manifest.json changed since it was installed"))
        }
        switch RigPluginManifest.parse(mdata, rigVersion: rigVersion) {
        case .failure(let e):
            return .failure(.init(code: e.code, message: "\(e.field): \(e.message)"))
        case .success(let m):
            guard m.id == id, m.version == version else {
                return .failure(.init(code: "invalid", message: "manifest.json is not \(id) \(version)"))
            }
            return .success(RigInstalledPlugin(manifest: m, dir: dir, files: files,
                                               signed: rec["signed"] as? Bool == true,
                                               installedAt: rec["installedAt"] as? Double ?? 0,
                                               enabled: isEnabled(id)))
        }
    }

    // MARK: install / remove

    /// Install from folder (§5 flow 2): validate, copy in, record; the plugin is left disabled, ALWAYS: a reinstall or
    /// an upgrade over an enabled copy is disabled too (PL2 review S1: the new copy may ask for more, and only PL4's
    /// permission sheet enables, §5 flows 2 and 3). Replaces an installed copy of the same id (any version: a
    /// developer's Reload) once the new one is complete. The caller stops a running copy first. On the calling thread;
    /// the app uses `stageAsync` then `commit` (PL4, PL2 review N7: the copy and its hashes off the main thread).
    func install(from src: URL, rigVersion: String) throws -> RigInstalledPlugin {
        try commit(try stage(from: src, rigVersion: rigVersion))
    }

    /// A folder copied and hashed into `<root>/<id>/.staging-<uuid>`, not installed yet (`commit` or `discard`).
    struct Staged {
        let manifest: RigPluginManifest
        let staging: URL
        let hashes: [String: String]
        /// The folder it was copied from (Settings › Plugins' Reload copies it again).
        let source: URL
    }

    /// The slow half of an install (PL4, PL2 review N7): list, validate, copy and hash, into a staging folder. Touches
    /// only files (nothing of `state`, the storage cache or `problems`), so it may run on any thread; the main
    /// thread's `commit` installs it.
    func stage(from src: URL, rigVersion: String) throws -> Staged {
        let listing = try RigPluginFiles.list(src)
        guard listing.files.contains("manifest.json"),
              let mdata = RigPluginFiles.readSmall(src, "manifest.json", max: RigPluginManifest.maxBytes + 1) else {
            throw RigPluginFilesError(code: "invalid", message: "the folder has no manifest.json")
        }
        let m: RigPluginManifest
        switch RigPluginManifest.parse(mdata, rigVersion: rigVersion) {
        case .failure(let e): throw RigPluginFilesError(code: e.code, message: "\(e.field): \(e.message)")
        case .success(let x): m = x
        }
        if m.kind == .content {
            // the content-pack installer comes with the CC0 sound packs (§1, 2.0.x); its own lane, not this one
            throw RigPluginFilesError(code: "invalid", message: "content packs are installed by Worship Rig 2.0.x")
        }
        if let why = reservedIdPolicy(m, false) {
            throw RigPluginFilesError(code: "invalid", message: why)
        }
        if let e = m.entry, !listing.files.contains(e) {
            throw RigPluginFilesError(code: "invalid", message: "entry \(e) is not in the folder")
        }
        try ensureRoot()
        let base = root.appendingPathComponent(m.id, isDirectory: true)
        let fm = FileManager.default
        try? fm.createDirectory(at: base, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: base.path, isDirectory: &isDir), isDir.boolValue,
              (try? fm.destinationOfSymbolicLink(atPath: base.path)) == nil else {
            throw RigPluginFilesError(code: "failed", message: "cannot make the plugin's folder")
        }
        let staging = base.appendingPathComponent(".staging-\(UUID().uuidString)", isDirectory: true)
        do {
            let hashes = try RigPluginFiles.copy(src, listing.files, to: staging)
            // the manifest that was validated is the one copied (re-read from the copy: no TOCTOU on the source)
            let msha = hashes["manifest.json"] ?? ""
            guard let copied = RigPluginFiles.readVerified(staging, "manifest.json", sha: msha),
                  case .success(let cm) = RigPluginManifest.parse(copied, rigVersion: rigVersion),
                  cm.id == m.id, cm.version == m.version else {
                throw RigPluginFilesError(code: "invalid", message: "manifest.json changed while it was copied")
            }
            return Staged(manifest: cm, staging: staging, hashes: hashes, source: src)
        } catch {
            try? fm.removeItem(at: staging)
            if let e = error as? RigPluginFilesError { throw e }
            throw RigPluginFilesError(code: "failed", message: error.localizedDescription)
        }
    }

    /// `stage` on `queue` (never the main thread's work: PL2 review N7, up to 64 MiB copied and hashed), then `done` on
    /// the main queue with the staged folder or why not. The caller commits it (or discards it) there.
    func stageAsync(from src: URL, rigVersion: String, on queue: DispatchQueue = RigPluginStore.installQueue,
                    done: @escaping (Result<Staged, RigPluginFilesError>) -> Void) {
        queue.async { [self] in
            let r: Result<Staged, RigPluginFilesError>
            do { r = .success(try stage(from: src, rigVersion: rigVersion)) } catch let e as RigPluginFilesError {
                r = .failure(e)
            } catch {
                r = .failure(RigPluginFilesError(code: "failed", message: "\(error)"))
            }
            DispatchQueue.main.async { done(r) }
        }
    }

    /// One install at a time, off the main thread (two of the same id must not stage into each other's folder).
    static let installQueue = DispatchQueue(label: "rig.plugins.install", qos: .userInitiated)

    /// A staged folder that will not be installed.
    func discard(_ s: Staged) {
        try? FileManager.default.removeItem(at: s.staging)
    }

    /// The quick half of an install, on the main thread: the staged folder becomes `<id>/<version>`, installed.json is
    /// written, older versions go, and the plugin is disabled (S1). A storage fence left by a Remove is lifted (PL2
    /// review round 2 R2-N4).
    func commit(_ s: Staged) throws -> RigInstalledPlugin {
        let m = s.manifest
        let fm = FileManager.default
        let base = root.appendingPathComponent(m.id, isDirectory: true)
        guard fm.fileExists(atPath: s.staging.path) else {
            throw RigPluginFilesError(code: "failed", message: "the copy went away before it was installed")
        }
        do {
            let old = (try? fm.contentsOfDirectory(atPath: base.path))?.filter {
                !$0.hasPrefix(".") && $0 != "installed.json" && $0 != "data.json"
            } ?? []
            let dir = base.appendingPathComponent(m.version, isDirectory: true)
            var aside: URL?
            if fm.fileExists(atPath: dir.path) {
                let a = base.appendingPathComponent(".old-\(UUID().uuidString)", isDirectory: true)
                try fm.moveItem(at: dir, to: a)
                aside = a
            }
            try fm.moveItem(at: s.staging, to: dir)
            let rec: [String: Any] = ["id": m.id, "version": m.version, "files": s.hashes, "signed": false,
                                      "installedAt": Date().timeIntervalSince1970, "api": m.api]
            let data = try JSONSerialization.data(withJSONObject: rec, options: [.sortedKeys])
            try data.write(to: base.appendingPathComponent("installed.json"), options: [.atomic])
            // what goes is moved aside here and deleted on the install queue (a big old version is not deleted on the
            // main thread either)
            var trash: [URL] = aside.map { [$0] } ?? []
            for v in old where v != m.version {
                let a = base.appendingPathComponent(".old-\(UUID().uuidString)", isDirectory: true)
                if (try? fm.moveItem(at: base.appendingPathComponent(v), to: a)) != nil { trash.append(a) }
            }
            if !trash.isEmpty {
                Self.installQueue.async { trash.forEach { try? FileManager.default.removeItem(at: $0) } }
            }
            removed.remove(m.id)
            if let k = approvedKind(m.id), k != m.kind.rawValue {
                // PL4 review N5: another kind (content that now runs code) is a new plugin to the sheet
                setApproval(m.id, nil, kind: nil, enable: false)
            } else if let a = approved(m.id), RigPluginGrants.covers(approved: a, requested: m.permissions) {
                // PL4 review N2: asking for no more, it installs quietly, and the approval shrinks to what it asks
                // now, so a later version asking again for what this one dropped shows the sheet
                setApproval(m.id, m.permissions, kind: m.kind.rawValue, enable: false)
            }
            setEnabled(m.id, false)
            setSource(m.id, s.source)
            return RigInstalledPlugin(manifest: m, dir: dir, files: s.hashes, signed: false,
                                      installedAt: rec["installedAt"] as? Double ?? 0, enabled: false)
        } catch {
            discard(s)
            if let e = error as? RigPluginFilesError { throw e }
            throw RigPluginFilesError(code: "failed", message: error.localizedDescription)
        }
    }

    /// Remove (§5 flow 4): the plugin's folder and data.json go; content it installed stays (it is the user's).
    func remove(_ id: String) throws {
        guard RigPluginManifest.validId(id) else { throw RigPluginFilesError(code: "invalid", message: "bad id") }
        let base = root.appendingPathComponent(id, isDirectory: true)
        dropStorage(id) // a write behind must not bring data.json back
        // PL2 review round 2 R2-N4: until the next install of this id, storage answers nothing and keeps nothing (a
        // late storage.set would otherwise rebuild the cache, and a reinstall would inherit it)
        removed.insert(id)
        if FileManager.default.fileExists(atPath: base.path) { try FileManager.default.removeItem(at: base) }
        forget(id)
        forgetSecrets(id)
    }

    // MARK: storage (storage.get / storage.set)

    /// One plugin's data.json, parsed once and kept (PL2 review S2: every call used to read, parse, re-serialise and
    /// rewrite the whole file on the main thread, ~15.7 ms a set at 256 KB). `bytes[k]` is the JSON size of `"k":v`,
    /// so the total is known without serialising the store.
    private struct Storage {
        var values: [String: Any] = [:]
        var bytes: [String: Int] = [:]
        var total: Int { 2 + bytes.values.reduce(0, +) + max(0, bytes.count - 1) }
    }

    private var stores: [String: Storage] = [:]
    /// Ids removed since their last install (PL2 review round 2 R2-N4): storage is fenced off until `commit`.
    private(set) var removed = Set<String>()
    /// Writes behind, one at a time, off the main thread; `pending` is the debounced one per id.
    private let writer = DispatchQueue(label: "rig.plugins.storage", qos: .utility)
    private var pending: [String: (item: DispatchWorkItem, values: [String: Any])] = [:]
    /// How long a set waits for more before data.json is written.
    var writeDelay: TimeInterval = 0.25

    private func dataURL(_ id: String) -> URL { root.appendingPathComponent(id).appendingPathComponent("data.json") }

    private static func entryBytes(_ key: String, _ value: Any) -> Int? {
        let one: [String: Any] = [key: value]
        guard JSONSerialization.isValidJSONObject(one),
              let d = try? JSONSerialization.data(withJSONObject: one) else { return nil }
        return d.count - 2
    }

    private func loaded(_ id: String) -> Storage {
        if removed.contains(id) { return Storage() } // R2-N4: a removed id's data is gone, and stays gone
        if let st = stores[id] { return st }
        var st = Storage()
        if let d = RigPluginFiles.readSmall(root.appendingPathComponent(id), "data.json", max: 1 << 20),
           let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] {
            for (k, v) in o {
                guard let b = Self.entryBytes(k, v) else { continue }
                st.values[k] = v
                st.bytes[k] = b
            }
        }
        stores[id] = st
        return st
    }

    /// The plugin's stored keys (from memory after the first read).
    func storage(_ id: String) -> [String: Any] { loaded(id).values }

    /// Set one key (nil / NSNull removes it). Refused with `too-large` past `max` bytes in all (data.json's size,
    /// counted without writing it). The answer is the memory's; data.json follows within `writeDelay`, off the
    /// main thread.
    func storageSet(_ id: String, _ key: String, _ value: Any?, max: Int) -> String? {
        if removed.contains(id) { return "stopped" } // R2-N4: removed (api.md §11: the plugin is gone)
        var st = loaded(id)
        if value == nil || value is NSNull {
            st.values.removeValue(forKey: key)
            st.bytes.removeValue(forKey: key)
        } else {
            guard let v = value, let b = Self.entryBytes(key, v) else { return "invalid" }
            let old = st.bytes[key]
            st.bytes[key] = b
            if st.total > max {
                st.bytes[key] = old
                return "too-large"
            }
            st.values[key] = v
        }
        stores[id] = st
        scheduleWrite(id, st.values)
        return nil
    }

    private static func write(_ id: String, _ values: [String: Any], to url: URL) {
        guard let data = try? JSONSerialization.data(withJSONObject: values, options: [.sortedKeys]) else { return }
        do { try data.write(to: url, options: [.atomic]) } catch {
            NSLog("rig plugins: %@: data.json could not be written: %@", id, error.localizedDescription)
        }
    }

    private func scheduleWrite(_ id: String, _ values: [String: Any]) {
        pending[id]?.item.cancel()
        let url = dataURL(id)
        let item = DispatchWorkItem { Self.write(id, values, to: url) }
        pending[id] = (item, values)
        writer.asyncAfter(deadline: .now() + writeDelay, execute: item)
    }

    /// Write every pending data.json now and wait for it (quit; the unit tests).
    func flushStorage() {
        let all = pending
        pending = [:]
        for (id, p) in all {
            p.item.cancel()
            let url = dataURL(id)
            writer.async { Self.write(id, p.values, to: url) }
        }
        writer.sync {}
    }

    private func dropStorage(_ id: String) {
        pending.removeValue(forKey: id)?.item.cancel()
        writer.sync {} // one already running finishes before the folder goes
        stores.removeValue(forKey: id)
    }
}
#endif
