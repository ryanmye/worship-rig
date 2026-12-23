// Settings › Plugins (lane PL4; PLUGINS-PROPOSAL §5 flows 2-3, PL1 spec/permissions.md "The permission sheet" and
// api.md §5): the host's rules behind the page's permission sheet and settings form. Pure (Foundation only), so
// tools/plugins/swift-unit.sh tests it with the rest of the plugin host. macOS only. UNBUILT on Linux.
//
//   RigPluginGrants  what a manifest asks for beyond what the user approved (an upgrade's sheet shows only that, and
//                    the page can't enable a plugin until it is approved: RigPlugins `pluginSetEnabled`)
//   RigPluginForm    the settings form: what the page may see (never a secret's value), the page's answer checked
//                    field by field and merged over the stored values, and the required fields still empty
//                    (api.md §5.2: such a plugin is not started)
#if os(macOS)
import Foundation

enum RigPluginGrants {
    /// permissions.md `quotaGB`: 2 when an importer that writes leaves it out.
    static let defaultQuotaGB = 2.0

    /// One JSON value as canonical text (sorted keys), so equal grants compare equal.
    static func key(_ v: Any) -> String {
        guard JSONSerialization.isValidJSONObject([v]),
              let d = try? JSONSerialization.data(withJSONObject: [v], options: [.sortedKeys]) else { return "?" }
        return String(decoding: d, as: UTF8.self)
    }

    /// The bytes a run may write, as `p` asks (0 when it writes nothing).
    static func quota(_ p: [String: Any]?) -> Double {
        guard let p, let w = p["write"] as? [Any], !w.isEmpty else { return 0 }
        return (p["quotaGB"] as? NSNumber)?.doubleValue ?? defaultQuotaGB
    }

    /// What `requested` asks for that `approved` doesn't grant, in the manifest's own shape (so the page words it the
    /// same way): list items not approved, `true` switches not approved, a bigger `quotaGB`, any other value that
    /// differs. `approved` nil (never approved): all of `requested`.
    ///
    /// `read` entries compare by position (PL4 review N3, the ruling for PL3's seam): PL3 binds the file or folder
    /// the user picked to `read[index]`, so an entry that changed at all (its label, `pick`, `types`: PL3 review N1,
    /// a wider `types` re-prompts) or moved to another index is new, and asks again.
    static func added(approved: [String: Any]?, requested: [String: Any]) -> [String: Any] {
        guard let approved else { return requested }
        var out: [String: Any] = [:]
        for (k, v) in requested where k != "quotaGB" {
            if k == "read", let list = v as? [Any] {
                let had = (approved[k] as? [Any] ?? []).map(key)
                let new = list.enumerated().filter { i, x in i >= had.count || had[i] != key(x) }.map(\.element)
                if !new.isEmpty { out[k] = new }
            } else if let list = v as? [Any] {
                let have = Set((approved[k] as? [Any] ?? []).map(key))
                let new = list.filter { !have.contains(key($0)) }
                if !new.isEmpty { out[k] = new }
            } else if let n = v as? NSNumber, RigPluginSession.isBool(n) {
                if n.boolValue && !((approved[k] as? NSNumber).map { RigPluginSession.isBool($0) && $0.boolValue }
                                    ?? false) {
                    out[k] = true
                }
            } else if approved[k].map(key) != key(v) {
                out[k] = v
            }
        }
        let q = quota(requested)
        if q > quota(approved) { out["quotaGB"] = q }
        return out
    }

    /// The user approved everything `requested` asks for (never true before a first approval).
    static func covers(approved: [String: Any]?, requested: [String: Any]) -> Bool {
        approved != nil && added(approved: approved, requested: requested).isEmpty
    }

    /// `covers`, for an update. A signed plugin's update from the catalogue (`trusted`) may bring other `exports`, and that asks
    /// for nothing (LAST28, D80): an export is a name the user may teach a pedal or key. Until they do nothing happens, and then
    /// the plugin hears only that name: it is no input of the user's that opens anything, and what it does next needs its own
    /// permission as ever. Every other permission, and every unsigned plugin, as `covers`.
    static func coversUpdate(approved: [String: Any]?, requested: [String: Any], trusted: Bool) -> Bool {
        var asks = requested
        if trusted { asks["exports"] = nil }
        return covers(approved: approved, requested: asks)
    }

    /// What an update did to the controls: how many names are new, and which are gone (with the label they had). A name
    /// with another label is the same control.
    static func exportChange(from old: [String: Any], to new: [String: Any]) -> (added: Int, gone: [[String: String]]) {
        func list(_ p: [String: Any]) -> [(String, String)] {
            (p["exports"] as? [Any] ?? []).compactMap { $0 as? [String: Any] }
                .compactMap { e in (e["name"] as? String).map { ($0, e["label"] as? String ?? $0) } }
        }
        let had = list(old), has = Set(list(new).map(\.0)), was = Set(had.map(\.0))
        return (has.subtracting(was).count, had.filter { !has.contains($0.0) }.map { ["name": $0.0, "label": $0.1] })
    }

    /// The same grants both ways (PL4 review N1: the sheet's Allow names the permissions it showed, and the host
    /// approves only when they are what the installed version asks for).
    static func same(_ a: [String: Any], _ b: [String: Any]) -> Bool {
        added(approved: a, requested: b).isEmpty && added(approved: b, requested: a).isEmpty
    }
}

enum RigPluginForm {
    static func secretKeys(_ m: RigPluginManifest) -> Set<String> {
        Set(m.settings.filter { $0["type"] as? String == "secret" }.compactMap { $0["key"] as? String })
    }

    /// What the settings form shows: the fields, the values (stored, else defaults) WITHOUT any secret, and which
    /// secrets are set. A secret's value never reaches the page (PL1 review N6; api.md §5.1: write-only).
    static func view(stored: [String: Any]?, _ m: RigPluginManifest) -> [String: Any] {
        let secrets = secretKeys(m)
        var values = RigPluginSettings.fit(stored ?? [:], m)
        var set: [String: Bool] = [:]
        for k in secrets {
            set[k] = ((values.removeValue(forKey: k) as? String) ?? "").isEmpty == false
        }
        return ["fields": m.settings, "values": values, "secrets": set, "version": m.settingsVersion]
    }

    /// The page's Save: `values` (the plain fields it changed) and `secrets` (key → a new value, or null to clear;
    /// a secret not named keeps its stored value), each checked against its field, merged over `stored`. The result
    /// is every value to store (secrets included: RigPluginStore moves those to the Keychain), or why not.
    ///
    /// `unset` (PL4 review N7): plain fields the user left empty (an optional host or number); they are dropped, so
    /// the plugin gets the field's default, or no key (api.md §5.2: "absent from the object").
    static func merge(stored: [String: Any]?, values: [String: Any], secrets: [String: Any], unset: [String] = [],
                      _ m: RigPluginManifest) -> Result<[String: Any], RigPluginFormError> {
        let fields = Dictionary(m.settings.compactMap { f in (f["key"] as? String).map { ($0, f) } },
                                uniquingKeysWith: { a, _ in a })
        let secretSet = secretKeys(m)
        var out = RigPluginSettings.fit(stored ?? [:], m)
        for (k, v) in values {
            guard let f = fields[k], !secretSet.contains(k) else {
                return .failure(.init(key: k, message: "not a setting of this plugin"))
            }
            guard RigPluginSettings.fits(v, f) else {
                return .failure(.init(key: k, message: "doesn't fit the field"))
            }
            out[k] = v
        }
        for k in unset {
            guard fields[k] != nil, !secretSet.contains(k), values[k] == nil else {
                return .failure(.init(key: k, message: "not a setting of this plugin"))
            }
            out.removeValue(forKey: k)
        }
        for (k, v) in secrets {
            guard secretSet.contains(k), let f = fields[k] else {
                return .failure(.init(key: k, message: "not a secret setting of this plugin"))
            }
            if v is NSNull {
                out.removeValue(forKey: k)
            } else if let s = v as? String, !s.isEmpty, RigPluginSettings.fits(s, f) {
                out[k] = s
            } else {
                return .failure(.init(key: k, message: "doesn't fit the field"))
            }
        }
        guard RigPluginSettings.jsonBytes(out) <= RigPluginSettings.maxBytes else {
            return .failure(.init(key: "", message: "the settings are over 16 KiB in all"))
        }
        return .success(out)
    }

    /// The labels of `required` fields with no value (api.md §5.2: the plugin is not started until each has one). An
    /// empty text, host or secret is no value; a number switched off (null) is one.
    static func missingRequired(_ values: [String: Any], _ m: RigPluginManifest) -> [String] {
        m.settings.compactMap { f in
            guard (f["required"] as? NSNumber).map({ RigPluginSession.isBool($0) && $0.boolValue }) == true,
                  let k = f["key"] as? String else { return nil }
            let v = values[k]
            let empty = v == nil || ((v as? String).map { $0.isEmpty } ?? false)
            return empty ? RigPluginText.display(f["label"] as? String ?? k, max: RigPluginText.labelMax) : nil
        }
    }
}

struct RigPluginFormError: Error, Equatable {
    /// The field it is about ("" for the whole form).
    let key: String
    let message: String
}
#endif
