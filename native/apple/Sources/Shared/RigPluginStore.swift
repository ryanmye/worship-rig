// Plugin storage and discovery (PLUGINS-PROPOSAL §2.3 layout, §5 flow 2 "Install from folder", §4.4). Lane PL2. macOS
// only. UNBUILT on Linux (compiled by mac-check).
//
//   <root> = ~/Library/Application Support/Worship Rig Native/Plugins   (RigPaths.pluginsDir; the self-test's temp)
//   <root>/<id>/<version>/        the plugin's files, as copied at install (0700)
//   <root>/<id>/installed.json    the host's record: {id, version, files: {path: sha256}, installedAt, signed, keyId?}.
//                                 The scheme handler serves only these paths, and only while each still hashes to
//                                 its value (RigPluginFiles.readVerified). PLUGINS21 (2.1): a signed plugin's
//                                 version folder also holds its SIGNATURE.json (never served: not in `files`), and
//                                 `files` must be exactly the map it signs. `signed` is never taken from this record:
//                                 every load checks the signature again with the pinned keys (an edited record, a
//                                 changed file list or an unknown key is a problem, not a signed plugin).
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
    /// PLUGINS21: the key that signed it (verified at load), nil when unsigned.
    var keyId: String? = nil
    /// SOUNDS (D71): what the install's check found in each of the manifest's sounds (installed.json `sounds`).
    var sounds: [String: RigSoundInfo] = [:]

    var id: String { manifest.id }
}

final class RigPluginStore {
    let root: URL
    /// false in the self-test: nothing is read from or written to UserDefaults.
    let persist: Bool
    static let defaultsKey = "rigPlugins"
    private var memory: [String: Any] = [:]
    private var packRecords: [String: RigPluginPackRecord] = [:]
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

    /// PLUGINS21 (2.1, api.md §3.1 / §17, D65): a `com.ryanmye.*` id installs only when a pinned key signed it.
    /// The self-test's store relaxes it for its unsigned copy of plugins/setflow (RigHost.enableSelfTestPlugins).
    static let reservedRule: (_ manifest: RigPluginManifest, _ keyId: String?) -> String? = { m, keyId in
        guard m.reserved else { return nil }
        if let k = keyId, RigPluginKeys.isPinned(k) || k.hasPrefix(RigPluginKeys.testPrefix) { return nil }
        // PLUGFOLDER (D66): folder installs are for everyone now, so this is said to people, not only developers
        return "\(m.id) is reserved for Worship Rig's own plugins, which must be signed by Worship Rig. "
            + "Install it from Available instead"
    }
    var reservedIdPolicy: (_ manifest: RigPluginManifest, _ keyId: String?) -> String? = RigPluginStore.reservedRule

    /// PLUGFOLDER (D66): is this id + version one the catalogue withdrew (RigPluginCatalog.isRevoked)? Set by
    /// RigPluginCatalogHost; `commit` refuses such a version from any source, a folder included (before, a folder
    /// install of a withdrawn version was only caught at the next catalogue check).
    var revokedCheck: ((_ id: String, _ version: String) -> Bool)?

    /// PLUGINS21: the catalogue withdrew this version (RigPluginCatalog.revoked): it stays off until another version
    /// is installed. Kept in the id's state.
    func revokedVersion(_ id: String) -> String? { (state[id] as? [String: Any])?["revoked"] as? String }

    func setRevoked(_ id: String, _ version: String?) {
        var s = state
        var e = s[id] as? [String: Any] ?? [:]
        e["revoked"] = version
        s[id] = e
        state = s
    }

    /// PLUGINS21: where the installed copy came from (`catalogue` or `folder`).
    func origin(_ id: String) -> String? { (state[id] as? [String: Any])?["origin"] as? String }

    /// PLUGFOLDER (D66): installed from Worship Rig's catalogue. Everything else came from a folder: a 2.0 install
    /// has no recorded origin, and 2.0 installed only from folders.
    func fromCatalogue(_ id: String) -> Bool { origin(id) == "catalogue" }

    /// PLUGFOLDER (D66): where the installed copy of `id` came from (`catalogue` or `folder`), nil when nothing of
    /// that id is installed (no installed.json: a folder that failed to load still counts as installed).
    func installedOrigin(_ id: String) -> String? {
        guard RigPluginManifest.validId(id),
              FileManager.default.fileExists(atPath: root.appendingPathComponent(id)
                .appendingPathComponent("installed.json").path) else { return nil }
        return fromCatalogue(id) ? "catalogue" : "folder"
    }

    /// PLUGFOLDER (D66): a plugin from a folder and one from the catalogue never replace each other, whichever comes
    /// second: a catalogue update must not overwrite someone's own folder plugin that happens to share its id (nor
    /// its approval and settings), and a folder must not quietly take the place of a signed catalogue install. The
    /// user removes the installed one first. Same origin (an update, Update from folder): nil.
    /// PLUGAUTO (2.6, D80): `adopts`: the installed copy and the incoming one are both signed by a pinned key, so a
    /// plugin added from a folder may go on from the catalogue (RigPluginCatalogHost asks for it only while the plugin
    /// follows the catalogue).
    static func originClash(id: String, installed: String?, incoming: String,
                            adopts: Bool = false) -> RigPluginFilesError? {
        guard let installed, installed != incoming else { return nil }
        if installed == "folder" && adopts { return nil }
        if installed == "catalogue" {
            return RigPluginFilesError(code: "origin", message: "\(id) is already installed from Worship Rig’s "
                + "catalogue. Remove it first to add it from a folder")
        }
        return RigPluginFilesError(code: "origin", message: "\(id) was added from a folder. Remove it first to "
            + "install it from Worship Rig’s catalogue")
    }

    /// PLUGINS21 / PLUGFOLDER (D66): why `p` may not run at all now, whatever its Enabled setting, or nil. Only a
    /// version the catalogue withdrew (§4.5). Since D66 an unsigned plugin (from a folder) runs without the developer
    /// switch once the user allowed it on the permission sheet, as any other.
    func blockReason(_ p: RigInstalledPlugin) -> String? {
        revokedVersion(p.id) == p.manifest.version ? "this version was withdrawn: update or remove it" : nil
    }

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

    /// PLAYNOTES (2.2): "Keep playing quietly while I play" for a plugin with `play` (the user's choice in Settings ›
    /// Plugins; off by default: the plugin's notes stop when the player plays). Forgotten with the plugin.
    func playUnder(_ id: String) -> Bool { ((state[id] as? [String: Any])?["playUnder"] as? Bool) == true }

    func setPlayUnder(_ id: String, _ on: Bool) {
        var s = state
        var e = s[id] as? [String: Any] ?? [:]
        e["playUnder"] = on ? true : nil
        s[id] = e
        state = s
    }

    /// WINDOW (2.3): where the user last had the plugin's window, [x, y, width, height] in screen points (nil: never
    /// opened). Forgotten with the plugin.
    func windowFrame(_ id: String) -> [Double]? {
        let a = ((state[id] as? [String: Any])?["window"] as? [Any])?.compactMap { ($0 as? NSNumber)?.doubleValue }
        return a?.count == 4 ? a : nil
    }

    func setWindowFrame(_ id: String, _ f: [Double]) {
        guard f.count == 4, f.allSatisfy(\.isFinite), windowFrame(id) != f else { return }
        var s = state
        var e = s[id] as? [String: Any] ?? [:]
        e["window"] = f
        s[id] = e
        state = s
    }

    /// PLUGAUTO (2.6, D80): the user's "Update automatically" for `id`; nil: never touched (RigPluginAutoUpdate.on has
    /// the default). It goes when the plugin becomes signed or unsigned: a yes to the one isn't a yes to the other.
    func autoUpdate(_ id: String) -> Bool? { (state[id] as? [String: Any])?["auto"] as? Bool }

    func setAutoUpdate(_ id: String, _ on: Bool?) { set(id, "auto", on) }

    /// PLUGAUTO: the ids whose switch was turned on.
    func autoUpdateIds() -> [String] { state.keys.filter { autoUpdate($0) == true }.sorted() }

    /// PLUGAUTO: the last time another version took the place of the installed one: {version, at (ms since 1970)}.
    func lastUpdate(_ id: String) -> [String: Any]? { (state[id] as? [String: Any])?["updated"] as? [String: Any] }

    /// PLUGSOUNDS (2.8, D96): does the user want the sounds that come with it? nil: never asked.
    func packWanted(_ id: String) -> Bool? { (state[id] as? [String: Any])?["pack"] as? Bool }
    func setPackWanted(_ id: String, _ on: Bool?) { if packWanted(id) != on { set(id, "pack", on) } }
    /// PLUGSOUNDS: they were being fetched when Rig last looked (a quit in the middle).
    func packBusy(_ id: String) -> Bool { (state[id] as? [String: Any])?["packBusy"] as? Bool == true }
    func setPackBusy(_ id: String, _ on: Bool) { if packBusy(id) != on { set(id, "packBusy", on ? true : nil) } }

    /// PLUGSOUNDS: what Rig knows of the folder it looks after in My Samples (<id>/.pack.json).
    func packRecord(_ id: String) -> RigPluginPackRecord? {
        if let r = packRecords[id] { return r }
        guard RigPluginManifest.validId(id),
              let d = try? Data(contentsOf: root.appendingPathComponent(id).appendingPathComponent(RigPluginPack.recordName)),
              let r = RigPluginPackRecord((try? JSONSerialization.jsonObject(with: d)) as? [String: Any]) else { return nil }
        packRecords[id] = r
        return r
    }
    func setPackRecord(_ id: String, _ r: RigPluginPackRecord?) {
        guard RigPluginManifest.validId(id) else { return }
        packRecords[id] = r
        let u = root.appendingPathComponent(id).appendingPathComponent(RigPluginPack.recordName)
        guard let r, let d = try? JSONSerialization.data(withJSONObject: r.json, options: [.sortedKeys]) else {
            try? FileManager.default.removeItem(at: u)
            return
        }
        try? d.write(to: u, options: [.atomic])
    }

    /// 2.14: sounds that were made ready and wait (<plugins>/<id>/.pack-waiting.json {files, work, folder}): RigPluginPacks checks
    /// them again before they are used. nil: none.
    private static let packWaitingName = ".pack-waiting.json"
    func packWaiting(_ id: String) -> (files: String, dir: URL)? {
        guard RigPluginManifest.validId(id),
              let d = hint(id, Self.packWaitingName),
              let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              let f = o["files"] as? String, let p = o["folder"] as? String else { return nil }
        return (f, URL(fileURLWithPath: p, isDirectory: true))
    }
    func setPackWaiting(_ id: String, _ w: (files: String, dir: URL)?) {
        guard RigPluginManifest.validId(id) else { return }
        let u = root.appendingPathComponent(id).appendingPathComponent(Self.packWaitingName)
        guard let w, let d = try? JSONSerialization.data(withJSONObject: ["files": w.files, "folder": w.dir.path]) else {
            try? FileManager.default.removeItem(at: u)
            return
        }
        try? d.write(to: u, options: [.atomic])
    }

    private func set(_ id: String, _ key: String, _ value: Any?) {
        var s = state
        var e = s[id] as? [String: Any] ?? [:]
        e[key] = value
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

    private func clearSource(_ id: String) {
        var s = state
        var e = s[id] as? [String: Any] ?? [:]
        e.removeValue(forKey: "source")
        s[id] = e
        state = s
    }

    private func setOrigin(_ id: String, _ origin: String) {
        var s = state
        var e = s[id] as? [String: Any] ?? [:]
        e["origin"] = origin
        s[id] = e
        state = s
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
        var keyId: String?
        if rec["signed"] as? Bool == true {
            // PLUGINS21: the signature again, every load (installed.json is only a record)
            switch Self.signer(dir, id: id, version: version, files: files) {
            case .failure(let e): return .failure(e)
            case .success(let k): keyId = k
            }
        }
        guard let sha = files["manifest.json"],
              let mdata = RigPluginFiles.readVerified(dir, "manifest.json", sha: sha, max: RigPluginManifest.maxBytes16)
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
            return .success(RigInstalledPlugin(manifest: m, dir: dir, files: files, signed: keyId != nil,
                                               installedAt: rec["installedAt"] as? Double ?? 0,
                                               enabled: isEnabled(id), keyId: keyId,
                                               sounds: (rec["sounds"] as? [String: [String: Any]] ?? [:])
                                                   .compactMapValues { RigSoundInfo($0) }))
        }
    }

    /// The key that signed the installed files, checked now.
    private static func signer(_ dir: URL, id: String, version: String,
                               files: [String: String]) -> Result<String, RigPluginFilesError> {
        guard let sd = RigPluginFiles.readSmall(dir, RigPluginSignature.fileName, max: RigPluginSignature.maxBytes),
              case .success(let sig) = RigPluginSignature.parse(sd), sig.files == files else {
            return .failure(.init(code: "bad-signature", message: "its signature no longer matches its files"))
        }
        if let why = sig.verify(id: id, version: version) {
            return .failure(.init(code: "bad-signature", message: why))
        }
        return .success(sig.keyId)
    }

    /// PLUGAUTO: the installed copy as its record has it: its version, whether it was signed when it was installed, and
    /// whether that signature holds now. nil: nothing installed, or a record that can't be read.
    private func installedCopy(_ id: String) -> (version: String, wasSigned: Bool, signed: Bool)? {
        let base = root.appendingPathComponent(id, isDirectory: true)
        guard let d = RigPluginFiles.readSmall(base, "installed.json", max: 1 << 20),
              let rec = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              let version = rec["version"] as? String, RigPluginManifest.semver(version) != nil,
              let files = rec["files"] as? [String: String] else { return nil }
        guard rec["signed"] as? Bool == true else { return (version, false, false) }
        let dir = base.appendingPathComponent(version, isDirectory: true)
        if case .success = Self.signer(dir, id: id, version: version, files: files) { return (version, true, true) }
        return (version, true, false)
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
        /// PLUGINS21: the key that signed it, nil when unsigned.
        var keyId: String? = nil
        var sounds: [String: RigSoundInfo] = [:]
    }

    /// SOUNDS (D71): the files the folder's manifest declares as sounds, read before the folder is listed (they may be
    /// larger). The manifest is checked after.
    static func declaredSounds(_ src: URL) -> Set<String> {
        guard let d = RigPluginFiles.readSmall(src, "manifest.json", max: RigPluginManifest.maxBytes16),
              let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              (o["permissions"] as? [String: Any])?["sounds"] as? Bool == true else { return [] }
        return Set((o["sounds"] as? [[String: Any]] ?? []).compactMap { $0["file"] as? String }
            .filter(RigPluginSoundPolicy.validFile))
    }

    /// The slow half of an install (PL4, PL2 review N7): list, validate, copy and hash, into a staging folder. Touches
    /// only files (nothing of `state`, the storage cache or `problems`), so it may run on any thread; the main
    /// thread's `commit` installs it.
    /// PLUGINS21: a folder with a SIGNATURE.json (a catalogue package, or a signed folder)
    /// is a signed install: every file must be listed with its hash, nothing else may be there (dot files included:
    /// api.md §16), and a pinned key must have signed {id, version, files}. `requireSigned` (the catalogue) refuses a
    /// folder without one.
    func stage(from src: URL, rigVersion: String, requireSigned: Bool = false) throws -> Staged {
        let x = try examine(src, rigVersion: rigVersion, requireSigned: requireSigned)
        try ensureRoot()
        let base = root.appendingPathComponent(x.manifest.id, isDirectory: true)
        let fm = FileManager.default
        try? fm.createDirectory(at: base, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        var isDir: ObjCBool = false
        guard fm.fileExists(atPath: base.path, isDirectory: &isDir), isDir.boolValue,
              (try? fm.destinationOfSymbolicLink(atPath: base.path)) == nil else {
            throw RigPluginFilesError(code: "failed", message: "cannot make the plugin's folder")
        }
        let staging = base.appendingPathComponent("\(Self.stagingPrefix)\(UUID().uuidString)", isDirectory: true)
        do {
            return try finish(x, try RigPluginFiles.copy(src, x.files, to: staging, sounds: x.sounds), staging: staging, source: src,
                              rigVersion: rigVersion)
        } catch {
            try? fm.removeItem(at: staging)
            if let e = error as? RigPluginFilesError { throw e }
            throw RigPluginFilesError(code: "failed", message: error.localizedDescription)
        }
    }

    static let stagingPrefix = ".staging-", asidePrefix = ".old-"

    /// What `examine` found in a folder: nothing of it is trusted before `finish` saw the hashes.
    private struct Examined {
        let manifest: RigPluginManifest
        let sig: RigPluginSignature?
        let files: [String]
        let sounds: Set<String>
    }

    /// The first half: what is in the folder, its signature's list, its manifest.
    private func examine(_ src: URL, rigVersion: String, requireSigned: Bool) throws -> Examined {
        let declared = Self.declaredSounds(src)
        let listing = try RigPluginFiles.list(src, sounds: declared)
        let signedFolder = listing.files.contains(RigPluginSignature.fileName)
        if requireSigned && !signedFolder {
            throw RigPluginFilesError(code: "bad-signature", message: "the package is not signed (no SIGNATURE.json)")
        }
        var sig: RigPluginSignature?
        if signedFolder {
            if let dot = listing.skipped.first {
                throw RigPluginFilesError(code: "bad-signature", message: "\(dot): a signed plugin has no dot files")
            }
            guard let sd = RigPluginFiles.readSmall(src, RigPluginSignature.fileName, max: RigPluginSignature.maxBytes)
            else { throw RigPluginFilesError(code: "bad-signature", message: "SIGNATURE.json cannot be read") }
            switch RigPluginSignature.parse(sd) {
            case .failure(let e): throw e
            case .success(let x): sig = x
            }
            let present = Set(listing.files).subtracting([RigPluginSignature.fileName])
            let listed = Set(sig!.files.keys)
            if let extra = present.subtracting(listed).sorted().first {
                throw RigPluginFilesError(code: "bad-signature", message: "\(extra) is not listed in SIGNATURE.json")
            }
            if let gone = listed.subtracting(present).sorted().first {
                throw RigPluginFilesError(code: "bad-signature", message: "\(gone) is listed but missing")
            }
        }
        guard listing.files.contains("manifest.json"),
              let mdata = RigPluginFiles.readSmall(src, "manifest.json", max: RigPluginManifest.maxBytes16 + 1) else {
            throw RigPluginFilesError(code: "invalid", message: "the folder has no manifest.json")
        }
        let m: RigPluginManifest
        switch RigPluginManifest.parse(mdata, rigVersion: rigVersion) {
        case .failure(let e): throw RigPluginFilesError(code: e.code, message: "\(e.field): \(e.message)")
        case .success(let x): m = x
        }
        if m.kind == .content {
            // PACKS (D100): only a sound pack, and only from the catalogue (Settings › Sounds & Samples › More sounds)
            guard m.pack != nil, requireSigned else {
                throw RigPluginFilesError(code: "invalid", message: m.pack == nil ? "Worship Rig can’t install this kind of pack"
                    : "a sound pack comes from Settings › Sounds & Samples › More sounds")
            }
        }
        // the reserved-id rule is applied once the signature is checked (below): an unsigned folder now
        if sig == nil, let why = reservedIdPolicy(m, nil) {
            throw RigPluginFilesError(code: "invalid", message: why)
        }
        if let e = m.entry, !listing.files.contains(e) {
            throw RigPluginFilesError(code: "invalid", message: "entry \(e) is not in the folder")
        }
        if let e = m.window?.entry, !listing.files.contains(e) { // WINDOW (API 1.2)
            throw RigPluginFilesError(code: "invalid", message: "window.entry \(e) is not in the folder")
        }
        if let s = m.sounds.first(where: { !listing.files.contains($0.file) }) { // SOUNDS (API 1.2)
            throw RigPluginFilesError(code: "invalid", message: "sounds: \(s.file) is not in the folder")
        }
        return Examined(manifest: m, sig: sig, files: listing.files, sounds: declared)
    }

    /// The second half, over the folder that will be installed (`staging`) and its files' hashes.
    private func finish(_ x: Examined, _ all: [String: String], staging: URL, source src: URL, rigVersion: String) throws -> Staged {
        let m = x.manifest, sig = x.sig
        var hashes = all
        // the manifest that was validated is the one copied (re-read from the copy: no TOCTOU on the source)
        let msha = hashes["manifest.json"] ?? ""
        guard let copied = RigPluginFiles.readVerified(staging, "manifest.json", sha: msha),
              case .success(let cm) = RigPluginManifest.parse(copied, rigVersion: rigVersion),
              cm.id == m.id, cm.version == m.version else {
            throw RigPluginFilesError(code: "invalid", message: "manifest.json changed while it was copied")
        }
        var keyId: String?
        if let sig {
            // PLUGINS21: the bytes installed are the bytes signed (hashed while copied), then the signature
            hashes.removeValue(forKey: RigPluginSignature.fileName)
            for (p, h) in sig.files where hashes[p] != h {
                throw RigPluginFilesError(code: "bad-signature", message: "\(p) doesn't match its signed hash")
            }
            guard hashes == sig.files else {
                throw RigPluginFilesError(code: "bad-signature", message: "the files don't match SIGNATURE.json")
            }
            if let why = sig.verify(id: cm.id, version: cm.version) {
                throw RigPluginFilesError(code: "bad-signature", message: why)
            }
            guard let copiedSig = RigPluginFiles.readSmall(staging, RigPluginSignature.fileName,
                                                           max: RigPluginSignature.maxBytes),
                  case .success(let again) = RigPluginSignature.parse(copiedSig), again.files == sig.files,
                  again.sig == sig.sig, again.keyId == sig.keyId else {
                throw RigPluginFilesError(code: "bad-signature", message: "SIGNATURE.json changed while copied")
            }
            if let why = reservedIdPolicy(cm, sig.keyId) {
                throw RigPluginFilesError(code: "invalid", message: why)
            }
            keyId = sig.keyId
        }
        var sounds: [String: RigSoundInfo] = [:]
        for s in cm.sounds { // SOUNDS (D71): each is decoded once here, so it can't fail on stage
            switch RigSoundCheck.check(staging.appendingPathComponent(s.file),
                                       maxBytes: RigPluginSoundPolicy.packageFileMax) {
            case .failure(let e):
                throw RigPluginFilesError(code: "invalid", message: "the sound \(s.file) can’t be used: \(e.message)")
            case .success(let i): sounds[s.id] = i
            }
        }
        return Staged(manifest: cm, staging: staging, hashes: hashes, source: src, keyId: keyId, sounds: sounds)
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
        forgetWaiting(s)
        try? FileManager.default.removeItem(at: s.staging)
    }

    // MARK: a download that waits, over a restart (2.14)

    /// <plugins>/<id>/.waiting.json: the staged copy beside it is the whole package of `version` with this SHA-256. Written once
    /// it was checked, so a download that was cut short has none. It is only a hint: `reopen` checks everything again.
    private static let waitingName = ".waiting.json"
    struct Waiting: Equatable {
        let version: String
        let sha: String
        let folder: String
    }

    /// A small dot file of Rig's own beside a plugin (readSmall takes no dot names), never through a link.
    private func hint(_ id: String, _ name: String) -> Data? {
        let u = root.appendingPathComponent(id).appendingPathComponent(name)
        var st = stat()
        guard lstat(u.path, &st) == 0, (st.st_mode & S_IFMT) == S_IFREG, st.st_size <= 8192 else { return nil }
        return try? Data(contentsOf: u)
    }

    func waiting(_ id: String) -> Waiting? {
        guard RigPluginManifest.validId(id),
              let d = hint(id, Self.waitingName),
              let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any], o["id"] as? String == id,
              let v = o["version"] as? String, let sha = o["sha256"] as? String, let f = o["folder"] as? String,
              f.hasPrefix(Self.stagingPrefix), UUID(uuidString: String(f.dropFirst(Self.stagingPrefix.count))) != nil else { return nil }
        return Waiting(version: v, sha: sha, folder: f)
    }

    /// `s`, from the package `sha`, waits: it is there after a restart. One a plugin: what waited before goes.
    func keepWaiting(_ s: Staged, sha: String) {
        let id = s.manifest.id, base = root.appendingPathComponent(id, isDirectory: true)
        if let old = waiting(id), old.folder != s.staging.lastPathComponent {
            try? FileManager.default.removeItem(at: base.appendingPathComponent(old.folder))
        }
        let o: [String: Any] = ["id": id, "version": s.manifest.version, "sha256": sha, "folder": s.staging.lastPathComponent]
        try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])
            .write(to: base.appendingPathComponent(Self.waitingName), options: [.atomic])
    }

    private func forgetWaiting(_ s: Staged) {
        let id = s.manifest.id
        guard waiting(id)?.folder == s.staging.lastPathComponent else { return }
        try? FileManager.default.removeItem(at: root.appendingPathComponent(id).appendingPathComponent(Self.waitingName))
    }

    /// At launch, before anything is staged: the copies that wait (id → its hint); every other copy an earlier run left goes.
    func waitingAtLaunch() -> [String: Waiting] {
        let fm = FileManager.default
        var out: [String: Waiting] = [:], gone: [URL] = []
        for id in (try? fm.contentsOfDirectory(atPath: root.path)) ?? [] where RigPluginManifest.validId(id) {
            let base = root.appendingPathComponent(id, isDirectory: true), w = waiting(id)
            let names = (try? fm.contentsOfDirectory(atPath: base.path)) ?? []
            if let w, names.contains(w.folder) { out[id] = w } else if names.contains(Self.waitingName) {
                gone.append(base.appendingPathComponent(Self.waitingName))
            }
            for n in names where (n.hasPrefix(Self.stagingPrefix) || n.hasPrefix(Self.asidePrefix)) && n != out[id]?.folder {
                gone.append(base.appendingPathComponent(n))
            }
        }
        if !gone.isEmpty { Self.installQueue.async { gone.forEach { try? FileManager.default.removeItem(at: $0) } } }
        return out
    }

    /// The copy that waits for `id`, checked again from nothing as a new download is: every file, the signature, the manifest; and
    /// it is still the package `entry` names (nil: the catalogue names none, or withdrew it). Else it is deleted. Reads every
    /// file: on `installQueue`.
    func reopen(_ id: String, _ w: Waiting, entry: RigPluginCatalogEntry?, rigVersion: String) -> Result<Staged, RigPluginFilesError> {
        let base = root.appendingPathComponent(id, isDirectory: true), dir = base.appendingPathComponent(w.folder, isDirectory: true)
        do {
            guard let entry, entry.id == id, entry.version == w.version, entry.sha256 == w.sha else {
                throw RigPluginFilesError(code: "invalid", message: "the catalogue names another version now")
            }
            let x = try examine(dir, rigVersion: rigVersion, requireSigned: true)
            let s = try finish(x, try RigPluginFiles.hashes(dir, x.files, sounds: x.sounds), staging: dir, source: dir, rigVersion: rigVersion)
            guard RigPluginAutoUpdate.reuses(s, sha: w.sha, entry: entry) else {
                throw RigPluginFilesError(code: "invalid", message: "it is \(s.manifest.id) \(s.manifest.version)")
            }
            return .success(s)
        } catch {
            for n in [w.folder, Self.waitingName] { try? FileManager.default.removeItem(at: base.appendingPathComponent(n)) }
            return .failure(error as? RigPluginFilesError ?? RigPluginFilesError(code: "failed", message: error.localizedDescription))
        }
    }

    /// The quick half of an install, on the main thread: the staged folder becomes `<id>/<version>`, installed.json is
    /// written, older versions go, and the plugin is disabled (S1). A storage fence left by a Remove is lifted (PL2
    /// review round 2 R2-N4).
    func commit(_ s: Staged, origin: String = "folder") throws -> RigInstalledPlugin {
        let m = s.manifest
        let fm = FileManager.default
        let base = root.appendingPathComponent(m.id, isDirectory: true)
        guard fm.fileExists(atPath: s.staging.path) else {
            throw RigPluginFilesError(code: "failed", message: "the copy went away before it was installed")
        }
        // PLUGFOLDER (D66): here, where every install path ends (a folder, Update from folder, Available, an update)
        let before = installedCopy(m.id)
        if let e = Self.originClash(id: m.id, installed: installedOrigin(m.id), incoming: origin,
                                    adopts: s.keyId != nil && before?.signed == true) {
            discard(s)
            throw e
        }
        if revokedCheck?(m.id, m.version) == true {
            discard(s)
            throw RigPluginFilesError(code: "revoked", message: "\(m.id) \(m.version) was withdrawn by Worship Rig")
        }
        do {
            let old = (try? fm.contentsOfDirectory(atPath: base.path))?.filter {
                !$0.hasPrefix(".") && $0 != "installed.json" && $0 != "data.json"
            } ?? []
            let dir = base.appendingPathComponent(m.version, isDirectory: true)
            var aside: URL?
            if fm.fileExists(atPath: dir.path) {
                let a = base.appendingPathComponent("\(Self.asidePrefix)\(UUID().uuidString)", isDirectory: true)
                try fm.moveItem(at: dir, to: a)
                aside = a
            }
            forgetWaiting(s)
            try fm.moveItem(at: s.staging, to: dir)
            var rec: [String: Any] = ["id": m.id, "version": m.version, "files": s.hashes, "signed": s.keyId != nil,
                                      "installedAt": Date().timeIntervalSince1970, "api": m.api]
            if let k = s.keyId { rec["keyId"] = k }
            if !s.sounds.isEmpty { rec["sounds"] = s.sounds.mapValues(\.record) }
            let data = try JSONSerialization.data(withJSONObject: rec, options: [.sortedKeys])
            try data.write(to: base.appendingPathComponent("installed.json"), options: [.atomic])
            // what goes is moved aside here and deleted on the install queue (a big old version is not deleted on the
            // main thread either)
            var trash: [URL] = aside.map { [$0] } ?? []
            for v in old where v != m.version {
                let a = base.appendingPathComponent("\(Self.asidePrefix)\(UUID().uuidString)", isDirectory: true)
                if (try? fm.moveItem(at: base.appendingPathComponent(v), to: a)) != nil { trash.append(a) }
            }
            if !trash.isEmpty {
                Self.installQueue.async { trash.forEach { try? FileManager.default.removeItem(at: $0) } }
            }
            removed.remove(m.id)
            // PLUGAUTO (D80): signed before, not now (only by the user's own Update from folder): the approval was for a
            // plugin Worship Rig had signed, so the sheet asks for everything again
            let unsigned = before?.wasSigned == true && s.keyId == nil
            if before != nil, before?.wasSigned != (s.keyId != nil) { setAutoUpdate(m.id, nil) }
            if let v = before?.version, v != m.version {
                set(m.id, "updated", ["version": m.version, "at": (Date().timeIntervalSince1970 * 1000).rounded()])
            }
            if unsigned || approvedKind(m.id).map({ $0 != m.kind.rawValue }) == true {
                // PL4 review N5: another kind (content that now runs code) is a new plugin to the sheet
                setApproval(m.id, nil, kind: nil, enable: false)
            } else if let a = approved(m.id), RigPluginGrants.coversUpdate(
                approved: a, requested: m.permissions,
                trusted: origin == "catalogue" && before?.wasSigned == true && s.keyId != nil) {
                // (LAST28: with a signed update's new exports, so they can be taught)
                // PL4 review N2: asking for no more, it installs quietly, and the approval shrinks to what it asks
                // now, so a later version asking again for what this one dropped shows the sheet
                setApproval(m.id, m.permissions, kind: m.kind.rawValue, enable: false)
            }
            setEnabled(m.id, false)
            if origin == "folder" { setSource(m.id, s.source) } else { clearSource(m.id) }
            setOrigin(m.id, origin)
            return RigInstalledPlugin(manifest: m, dir: dir, files: s.hashes, signed: s.keyId != nil,
                                      installedAt: rec["installedAt"] as? Double ?? 0, enabled: false,
                                      keyId: s.keyId, sounds: s.sounds)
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
        packRecords.removeValue(forKey: id)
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
