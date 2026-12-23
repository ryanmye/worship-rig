// PANELS (Rig 2.2, plugin API 1.1; the contract is rigbuild/playnotes/PANEL.md, mirrored in the SDK's api.md §9.6): a
// plugin's own tab in Perform's sidebar. The plugin sends a declarative list of items (panel.set / panel.update);
// Rig draws them with its own sidebar components (app/js/views/v6/sidebar/plugin-panel.js) and sends the user's
// input back (panel.input), plus panel.shown when the tab shows or hides. settings.set (coordinator, 12-21) lets the
// panel's toggles and choices write the plugin's own settings, so the panel and Settings › Plugins agree.
//
// Pure: Foundation only, no WebKit and no app state, so tools/plugins/swift-unit.sh runs every rule here on its own
// (native/apple/tests/plugins/panel.swift, against panel-vectors.json, which test/unit/plugins/panel.test.mjs runs
// through app/js/shared/plugin-panel.js too: the page cleans again with the same rules). RigPluginSession calls it
// for panel.set / panel.update / settings.set (after the method's permission and its §12 bucket);
// RigPluginPanels.swift carries the result to the main page and the page's input back.
//
// Every string is plain text, cleaned (RigPluginText.display) and cut at its cap with "…" (never refused for length);
// a required string that is empty after cleaning is `invalid`, as is a field the item's type doesn't have.
#if os(macOS)
import Foundation

/// A refused panel call: a §11.1 code ('invalid', 'too-large') and a sentence for the plugin's developer.
struct RigPanelError: Error, Equatable {
    let code: String
    let message: String
    static func invalid(_ m: String) -> RigPanelError { RigPanelError(code: "invalid", message: m) }
}

enum RigPluginPanelRules {
    static let maxItems = 48
    static let titleMax = 12
    static let labelMax = 40
    static let textMax = 200
    static let optionLabelMax = 24
    static let valueTextMax = 40
    static let optionValueMax = 64
    static let optionsMin = 2
    /// LEAN (Rig 2.8, API 1.6, D95): 48; a plugin of an older `api` keeps 24, as an older Rig would refuse more.
    static let optionsMax = 48
    static let optionsMaxBefore16 = 24
    static let rowMax = 4
    static let settingsKeysMax = 32
    /// ≤ 5 options draw as segmented buttons, more as the sidebar's list (UI-26, views/v6/edit/choice.js SEG_MAX).
    static let segMax = 5
    static let idPattern = #"[a-z0-9_-]{1,32}"#
    static let types: Set<String> = ["heading", "text", "button", "toggle", "choice", "slider", "row", "status",
                                     "surround"]
    /// The types that send input (an `id` is required).
    static let inputTypes: Set<String> = ["button", "toggle", "choice", "slider"]
    /// PLUGCARD (Rig 2.6, API 1.5): `mini: true` on an item puts it on the menu-bar popover's card, at most four.
    static let miniMax = 4
    static let miniTypes: Set<String> = ["text", "button", "toggle", "choice", "slider", "status"]
    /// The fields each type may have (besides `type`, `id` and, on `miniTypes`, `mini`).
    static let fields: [String: Set<String>] = [
        "heading": ["text"],
        "text": ["text", "tone"],
        "button": ["label", "style", "pressed", "disabled"],
        "toggle": ["label", "value", "disabled"],
        "choice": ["label", "options", "value", "disabled"],
        "slider": ["label", "min", "max", "step", "value", "valueText", "disabled"],
        "row": ["items"],
        "status": ["text"],
        "surround": [], // SURROUND (API 1.4): Rig's own switch; the plugin gives it nothing and gets no input from it
    ]
    static let required: [String: [String]] = [
        "heading": ["text"], "text": ["text"], "button": ["label"], "toggle": ["label", "value"],
        "choice": ["options", "value"], "slider": ["label", "min", "max", "value"], "row": ["items"],
        "status": ["text"],
    ]
}

/// The panel of one run of one plugin (RigPluginSession holds one; a new run starts with none).
struct RigPluginPanelModel {
    /// The cleaned items Rig draws (nil: no panel.set yet in this run).
    private(set) var items: [[String: Any]]?

    // MARK: checks

    private static func isBool(_ v: Any?) -> Bool { RigPluginSession.isBool(v) }
    private static func isString(_ v: Any?) -> Bool { v is String && !(v is NSNumber) }
    private static func number(_ v: Any?) -> Double? {
        guard let n = v as? NSNumber, !isBool(n) else { return nil }
        let d = n.doubleValue
        return d.isFinite ? d : nil
    }

    /// A cleaned, capped string; nil when `v` isn't a string. `required`: empty after cleaning is refused.
    private static func text(_ v: Any?, _ field: String, max: Int, required: Bool) throws -> String {
        guard isString(v), let s = v as? String else { throw RigPanelError.invalid("\(field) must be a string") }
        let t = RigPluginText.display(s, max: max)
        if required && t.isEmpty { throw RigPanelError.invalid("\(field) is empty") }
        return t
    }

    /// One option value: a string of 1-64 characters or a finite number.
    static func optionValue(_ v: Any?) -> Any? {
        if isString(v), let s = v as? String, !s.isEmpty, s.unicodeScalars.count <= RigPluginPanelRules.optionValueMax,
           RigPluginText.isPlain(s, min: 1, max: RigPluginPanelRules.optionValueMax) {
            return s
        }
        if let d = number(v) { return NSNumber(value: d) }
        return nil
    }

    /// Two option values are the same (by JSON type and value: "1" is not 1).
    static func sameValue(_ a: Any?, _ b: Any?) -> Bool {
        if let x = a as? String, isString(a), let y = b as? String, isString(b) { return x == y }
        if let x = number(a), let y = number(b) { return x == y }
        return false
    }

    /// One item checked and cleaned (`inRow`: a row's member, which may only be a button or a toggle).
    static func clean(_ raw: Any, inRow: Bool = false, where at: String) throws -> [String: Any] {
        guard let o = raw as? [String: Any] else { throw RigPanelError.invalid("\(at) must be an object") }
        guard let type = o["type"] as? String, isString(o["type"]), RigPluginPanelRules.types.contains(type) else {
            let t = (o["type"] as? String).map { "\"\(RigPluginText.display($0, max: 24))\"" } ?? "missing"
            throw RigPanelError.invalid("\(at).type \(t) is not an item type")
        }
        if inRow && type != "button" && type != "toggle" {
            throw RigPanelError.invalid("\(at): a row holds buttons and toggles only")
        }
        let allowed = RigPluginPanelRules.fields[type] ?? []
        let mini = RigPluginPanelRules.miniTypes.contains(type)
        for k in o.keys.sorted() where k != "type" && k != "id" && !allowed.contains(k) && !(k == "mini" && mini) {
            throw RigPanelError.invalid("\(at): a \(type) has no field \(RigPluginText.display(k, max: 32))")
        }
        for k in RigPluginPanelRules.required[type] ?? [] where o[k] == nil || (o[k] is NSNull && k != "value") {
            throw RigPanelError.invalid("\(at): a \(type) needs \(k)")
        }
        var out: [String: Any] = ["type": type]
        if let id = o["id"] {
            guard let s = id as? String, isString(id), RigPluginManifest.matches(s, RigPluginPanelRules.idPattern) else {
                throw RigPanelError.invalid("\(at).id must be 1 to 32 of a-z, 0-9, _ and -")
            }
            out["id"] = s
        } else if RigPluginPanelRules.inputTypes.contains(type) {
            throw RigPanelError.invalid("\(at): a \(type) needs an id (it sends input)")
        }
        for k in ["disabled", "pressed", "mini"] where o[k] != nil {
            guard isBool(o[k]) else { throw RigPanelError.invalid("\(at).\(k) must be true or false") }
            out[k] = (o[k] as? Bool) == true
        }
        switch type {
        case "heading", "status":
            out["text"] = try text(o["text"], "\(at).text", max: RigPluginPanelRules.textMax, required: true)
        case "text":
            out["text"] = try text(o["text"], "\(at).text", max: RigPluginPanelRules.textMax, required: true)
            if let tone = o["tone"] {
                guard let t = tone as? String, ["plain", "muted", "warn"].contains(t) else {
                    throw RigPanelError.invalid("\(at).tone must be plain, muted or warn")
                }
                out["tone"] = t
            }
        case "button":
            out["label"] = try text(o["label"], "\(at).label", max: RigPluginPanelRules.labelMax, required: true)
            if let st = o["style"] {
                guard let s = st as? String, ["primary", "plain"].contains(s) else {
                    throw RigPanelError.invalid("\(at).style must be primary or plain")
                }
                out["style"] = s
            }
        case "toggle":
            out["label"] = try text(o["label"], "\(at).label", max: RigPluginPanelRules.labelMax, required: true)
            guard isBool(o["value"]) else { throw RigPanelError.invalid("\(at).value must be true or false") }
            out["value"] = (o["value"] as? Bool) == true
        case "choice":
            if o["label"] != nil {
                out["label"] = try text(o["label"], "\(at).label", max: RigPluginPanelRules.labelMax, required: false)
            }
            guard let opts = o["options"] as? [Any], opts.count >= RigPluginPanelRules.optionsMin,
                  opts.count <= RigPluginPanelRules.optionsMax else {
                throw RigPanelError.invalid("\(at).options must be a list of 2 to \(RigPluginPanelRules.optionsMax) options")
            }
            var clean: [[String: Any]] = []
            for (i, x) in opts.enumerated() {
                let f = "\(at).options[\(i)]"
                guard let d = x as? [String: Any] else { throw RigPanelError.invalid("\(f) must be {value, label}") }
                for k in d.keys.sorted() where k != "value" && k != "label" {
                    throw RigPanelError.invalid("\(f) has no field \(RigPluginText.display(k, max: 32))")
                }
                guard let v = optionValue(d["value"]) else {
                    throw RigPanelError.invalid("\(f).value must be a string of 1 to 64 characters or a number")
                }
                if clean.contains(where: { sameValue($0["value"], v) }) {
                    throw RigPanelError.invalid("\(f).value is listed twice")
                }
                let label = try text(d["label"], "\(f).label", max: RigPluginPanelRules.optionLabelMax, required: true)
                clean.append(["value": v, "label": label])
            }
            out["options"] = clean
            let v = o["value"]
            if v == nil || v is NSNull {
                out["value"] = NSNull()
            } else if let m = clean.first(where: { sameValue($0["value"], v) }) {
                out["value"] = m["value"]!
            } else {
                throw RigPanelError.invalid("\(at).value is not one of its options")
            }
        case "slider":
            out["label"] = try text(o["label"], "\(at).label", max: RigPluginPanelRules.labelMax, required: true)
            guard let lo = number(o["min"]), let hi = number(o["max"]), lo < hi else {
                throw RigPanelError.invalid("\(at): min and max must be numbers with min < max")
            }
            out["min"] = lo
            out["max"] = hi
            if o["step"] != nil {
                guard let st = number(o["step"]), st > 0 else { throw RigPanelError.invalid("\(at).step must be > 0") }
                out["step"] = st
            }
            guard let v = number(o["value"]) else { throw RigPanelError.invalid("\(at).value must be a number") }
            out["value"] = Swift.min(hi, Swift.max(lo, v))
            if o["valueText"] != nil {
                out["valueText"] = try text(o["valueText"], "\(at).valueText", max: RigPluginPanelRules.valueTextMax,
                                            required: false)
            }
        case "row":
            guard let members = o["items"] as? [Any], !members.isEmpty, members.count <= RigPluginPanelRules.rowMax else {
                throw RigPanelError.invalid("\(at).items must be a list of 1 to 4 buttons or toggles")
            }
            out["items"] = try members.enumerated().map { i, m in try clean(m, inRow: true, where: "\(at).items[\(i)]") }
        default:
            break
        }
        return out
    }

    /// Every item (rows' members included), in order.
    static func flat(_ items: [[String: Any]]) -> [[String: Any]] {
        items.flatMap { it in [it] + ((it["items"] as? [[String: Any]]) ?? []) }
    }

    /// PLUGCARD: how many items are marked for the menu-bar popover's card.
    private static func marked(_ items: [[String: Any]]) -> Int {
        flat(items).filter { $0["mini"] as? Bool == true }.count
    }
    private static let tooMany = RigPanelError.invalid("at most \(RigPluginPanelRules.miniMax) items may have mini")

    /// panel.set's `items`: checked and cleaned, all or nothing.
    static func check(_ raw: Any?) -> Result<[[String: Any]], RigPanelError> {
        guard let list = raw as? [Any] else { return .failure(.invalid("panel.set {items}: items must be a list")) }
        // the count first (nesting counts): a huge list is refused before anything in it is read
        let n = list.reduce(0) { $0 + 1 + (((($1 as? [String: Any])?["items"]) as? [Any])?.count ?? 0) }
        if n > RigPluginPanelRules.maxItems {
            return .failure(RigPanelError(code: "too-large", message: "a panel has at most 48 items (rows' too): \(n)"))
        }
        do {
            let out = try list.enumerated().map { i, x in try clean(x, where: "items[\(i)]") }
            var seen = Set<String>()
            for it in flat(out) {
                guard let id = it["id"] as? String else { continue }
                if !seen.insert(id).inserted { return .failure(.invalid("id \(id) is used twice")) }
            }
            if marked(out) > RigPluginPanelRules.miniMax { return .failure(tooMany) }
            return .success(out)
        } catch let e as RigPanelError {
            return .failure(e)
        } catch {
            return .failure(.invalid("\(error)"))
        }
    }

    // MARK: the calls

    /// panel.set: the new cleaned items (also kept here), or why not (nothing changes then).
    mutating func set(_ args: [String: Any]) -> Result<[[String: Any]], RigPanelError> {
        let r = Self.check(args["items"])
        if case .success(let v) = r { items = v }
        return r
    }

    /// panel.update {id, props}: the item's new cleaned form, or why not (nothing changes then).
    mutating func update(_ args: [String: Any]) -> Result<[String: Any], RigPanelError> {
        guard var list = items else { return .failure(.invalid("panel.update: send panel.set first")) }
        guard let id = args["id"] as? String, Self.isString(args["id"]) else {
            return .failure(.invalid("panel.update {id, props}: id must be a string"))
        }
        guard let props = args["props"] as? [String: Any] else {
            return .failure(.invalid("panel.update {id, props}: props must be an object"))
        }
        for k in ["type", "id", "items"] where props[k] != nil {
            return .failure(.invalid("panel.update can't change \(k)"))
        }
        // where the item is: (top index, member index or nil)
        var at: (Int, Int?)?
        for (i, it) in list.enumerated() {
            if it["id"] as? String == id { at = (i, nil); break }
            if let j = (it["items"] as? [[String: Any]])?.firstIndex(where: { $0["id"] as? String == id }) {
                at = (i, j)
                break
            }
        }
        guard let (i, j) = at else {
            return .failure(.invalid("panel.update: no item has id \(RigPluginText.display(id, max: 32))"))
        }
        var old = j.map { (list[i]["items"] as! [[String: Any]])[$0] } ?? list[i]
        if j == nil, old["type"] as? String == "row" { old.removeValue(forKey: "items") }
        var merged = old
        for (k, v) in props { merged[k] = v }
        if j == nil, list[i]["type"] as? String == "row" { merged["items"] = list[i]["items"] }
        let cleaned: [String: Any]
        do {
            cleaned = try Self.clean(merged, inRow: j != nil, where: id)
        } catch let e as RigPanelError {
            return .failure(e)
        } catch {
            return .failure(.invalid("\(error)"))
        }
        if let j {
            var members = list[i]["items"] as! [[String: Any]]
            members[j] = cleaned
            list[i]["items"] = members
        } else {
            list[i] = cleaned
        }
        if Self.marked(list) > RigPluginPanelRules.miniMax { return .failure(Self.tooMany) }
        items = list
        return .success(cleaned)
    }

    /// The page's input on item `id` (the user's tap or drag): panel.input's data, or nil when it doesn't fit the
    /// item as it stands (gone, disabled, a value it can't have). The value is kept for redraws (PANEL.md: Rig draws
    /// the user's change at once; the plugin confirms or corrects it).
    mutating func input(_ id: String, _ value: Any?) -> [String: Any]? {
        guard var list = items else { return nil }
        for (i, it) in list.enumerated() {
            if it["id"] as? String == id {
                guard let (data, next) = Self.accept(it, value) else { return nil }
                list[i] = next
                items = list
                return data
            }
            if var members = it["items"] as? [[String: Any]],
               let j = members.firstIndex(where: { $0["id"] as? String == id }) {
                guard let (data, next) = Self.accept(members[j], value) else { return nil }
                members[j] = next
                list[i]["items"] = members
                items = list
                return data
            }
        }
        return nil
    }

    private static func accept(_ it: [String: Any], _ value: Any?) -> ([String: Any], [String: Any])? {
        guard (it["disabled"] as? Bool) != true, let id = it["id"] as? String else { return nil }
        var next = it
        switch it["type"] as? String {
        case "button":
            return (["id": id], it)
        case "toggle":
            guard isBool(value) else { return nil }
            next["value"] = (value as? Bool) == true
            return (["id": id, "value": (value as? Bool) == true], next)
        case "choice":
            guard let m = (it["options"] as? [[String: Any]] ?? []).first(where: { sameValue($0["value"], value) })
            else { return nil }
            next["value"] = m["value"]!
            return (["id": id, "value": m["value"]!], next)
        case "slider":
            guard let v = number(value), let lo = number(it["min"]), let hi = number(it["max"]) else { return nil }
            let x = Swift.min(hi, Swift.max(lo, v))
            next["value"] = x
            return (["id": id, "value": x], next)
        default:
            return nil
        }
    }

    // MARK: settings.set

    /// settings.set {values}: the checks the session makes before anything is stored (coordinator, 12-21): 1-32 keys,
    /// each a declared setting, never a `secret`, a `lan-host` or a field a `net` entry names; each value fits its
    /// field as the Settings form checks it (RigPluginSettings.fits); `null` clears a field that isn't required (a
    /// number with `off` stores null). Returns (values to set, keys to clear), or why not: all or nothing.
    static func checkSettings(_ args: [String: Any], _ m: RigPluginManifest)
        -> Result<(set: [String: Any], unset: [String]), RigPanelError> {
        guard let values = args["values"] as? [String: Any], !values.isEmpty,
              values.count <= RigPluginPanelRules.settingsKeysMax else {
            return .failure(.invalid("settings.set {values}: an object of 1 to 32 settings"))
        }
        let fields = Dictionary(m.settings.compactMap { f in (f["key"] as? String).map { ($0, f) } },
                                uniquingKeysWith: { a, _ in a })
        let pinned = RigPluginSettings.pinnedKeys(m)
        var set: [String: Any] = [:]
        var unset: [String] = []
        for k in values.keys.sorted() {
            let shown = RigPluginText.display(k, max: 64)
            guard let f = fields[k] else { return .failure(.invalid("settings.set: \(shown) is not a setting of this plugin")) }
            let type = f["type"] as? String ?? ""
            if type == "secret" {
                return .failure(.invalid("settings.set: \(shown) is a secret, typed by the user in Settings"))
            }
            if pinned.contains(k) {
                return .failure(.invalid("settings.set: \(shown) holds a network address the user typed; changing it "
                                         + "would move the plugin's network grant"))
            }
            let v = values[k]!
            if v is NSNull && !(type == "number" && (f["off"] as? Bool) == true && isBool(f["off"])) {
                if (f["required"] as? Bool) == true && isBool(f["required"]) {
                    return .failure(.invalid("settings.set: \(shown) is required, so it can't be cleared"))
                }
                unset.append(k)
                continue
            }
            guard RigPluginSettings.fits(v, f) else {
                return .failure(.invalid("settings.set: the value for \(shown) doesn't fit the field"))
            }
            set[k] = v
        }
        return .success((set, unset))
    }
}
/// PLUGCARD (Rig 2.6, D81): the menu-bar popover's card for a plugin that plays by itself, drawn by Rig from the plugin's
/// panel.
enum RigPluginCard {
    /// The items on the card, in the panel's order: the ones marked `mini` (API 1.5), else what a released plugin's panel
    /// has to say and to press: its first status, choice and slider, and its main button (the first `primary` one, else
    /// the first button or toggle).
    static func pick(_ items: [[String: Any]]) -> [[String: Any]] {
        let all = RigPluginPanelModel.flat(items)
        let marked = all.filter { $0["mini"] as? Bool == true }
        if !marked.isEmpty { return Array(marked.prefix(RigPluginPanelRules.miniMax)) }
        func first(_ type: String) -> Int? { all.firstIndex { $0["type"] as? String == type } }
        let main = all.firstIndex { $0["type"] as? String == "button" && $0["style"] as? String == "primary" }
            ?? all.firstIndex { ["button", "toggle"].contains($0["type"] as? String) }
        return [first("status"), main, first("choice"), first("slider")].compactMap { $0 }.sorted().map { all[$0] }
    }
}

/// PLUGCARD: which plugins the popover has a card for, and whether each plays. Follows the plugins' play sessions and
/// sounds; nothing here runs by itself.
struct RigPluginCards {
    enum Play: String { case playing, paused, stopped }
    struct Card: Equatable {
        let id: String
        var play: Play
    }
    /// The switch has room for three beside Songs.
    static let shownMax = 3
    /// The one that started last first.
    private(set) var list: [Card] = []
    /// The player's note ended its session or sounds, and it has started none since.
    private var byPlayer: Set<String> = []
    private(set) var isOpen = false
    /// The popover's openings: at each one the page picks what it shows afresh.
    private(set) var opens = 0

    /// `id` began or ended a session or a sound. `on`: it has one now; `why`: Rig's reason for an end (nil: the plugin's
    /// own call). Ended by the player it is paused, by anything else gone; but a card in an open popover stays, stopped.
    mutating func heard(_ id: String, on: Bool, why: String?) {
        let at = list.firstIndex { $0.id == id }
        if why == "player" { byPlayer.insert(id) } else if on || why != nil { byPlayer.remove(id) }
        if on {
            if let at, list[at].play != .stopped {
                list[at].play = .playing
            } else {
                if let at { list.remove(at: at) }
                list.insert(Card(id: id, play: .playing), at: 0)
            }
        } else if let at {
            if byPlayer.contains(id), list[at].play != .stopped {
                list[at].play = .paused
            } else if isOpen {
                list[at].play = .stopped
            } else {
                list.remove(at: at)
            }
        }
    }

    mutating func popover(_ open: Bool) {
        isOpen = open
        if open { opens += 1 } else { list.removeAll { $0.play == .stopped } }
    }

    /// What an open popover lists.
    var shown: [Card] { isOpen ? Array(list.prefix(Self.shownMax)) : [] }
}

/// PHONECARD (Rig 2.7, D92): what the phones get of the plugins. While nothing plays and no phone has a card open, that is
/// nothing; the list of what could play waits at the server (rig_remote.h `can`) for a phone to ask.
struct RigPhoneCards {
    struct Entry: Equatable {
        let id: String
        let play: RigPluginCards.Play
        /// A phone has it open: its items go too. Otherwise the phones get only that it plays.
        let open: Bool
    }
    static let max = 3
    /// What plays, or was paused by the player's note (a stopped one goes: nothing here is a popover kept open).
    private(set) var plays = RigPluginCards()
    /// The plugins whose cards are open on phones, and the ones among them the Mac doesn't have (any more).
    private(set) var open: [String] = []
    /// The enabled plugins that make sound, by name.
    private(set) var able: [String] = []
    /// The last phone message the cards have seen, whether anything came of it or not: the page then shows what stands.
    private(set) var ack = 0
    var asleep = false

    mutating func heard(_ id: String, on: Bool, why: String?) { plays.heard(id, on: on, why: why) }
    mutating func setOpen(_ ids: [String]) { open = ids }
    mutating func setAble(_ ids: [String]) { able = ids }
    mutating func saw(_ n: Int) { ack = Swift.max(ack, n) }
    /// The remote went off, or its numbers began again.
    mutating func reset() {
        open = []
        ack = 0
        asleep = false
    }

    func knows(_ id: String) -> Bool { able.contains(id) || plays.list.contains { $0.id == id } }
    var list: [Entry] {
        var out = plays.list.prefix(Self.max).map { Entry(id: $0.id, play: $0.play, open: open.contains($0.id)) }
        for id in open where knows(id) && !out.contains(where: { $0.id == id }) {
            out.append(Entry(id: id, play: plays.list.first { $0.id == id }?.play ?? .stopped, open: true))
        }
        return out
    }
    /// Open on a phone, and not here: disabled or removed meanwhile.
    var gone: [String] { open.filter { !knows($0) } }
    /// What a phone may open while nothing plays: what plays first.
    var can: [String] {
        let on = plays.list.map(\.id)
        return Array((on + able.filter { !on.contains($0) }).prefix(Self.max))
    }

    /// Is the button still what the phone showed when it was pressed (`seen`: its `pressed`, else its label)? A phone on
    /// slow Wi-Fi may press a "Stop" that is a "Start" by now. Anything but a button is set, not flipped.
    static func same(_ item: [String: Any], _ seen: Any?) -> Bool {
        guard item["type"] as? String == "button", let seen else { return true }
        if let p = item["pressed"] as? Bool { return (seen as? Bool) == p }
        return (seen as? String) == item["label"] as? String
    }
}

/// PANELS (PANEL.md "Where it shows"): what the page's tab for one plugin shows. A plugin with a panel that is
/// enabled (and so approved) has a tab whatever it is doing; while it isn't running the tab says so, with Start when
/// Settings › Plugins could start it now, or why not.
enum RigPluginPanelTab {
    struct Info: Equatable {
        /// running | starting | stopped
        let state: String
        let canStart: Bool
        /// Why it can't start now ("" when it can, or runs).
        let why: String
    }

    static func info(run: RigPluginRunState?, kind: RigPluginManifest.Kind, blocked: String?, paused: Bool,
                     missing: [String], approved: Bool) -> Info {
        switch run ?? .stopped {
        case .running: return Info(state: "running", canStart: false, why: "")
        case .starting, .restarting: return Info(state: "starting", canStart: false, why: "")
        case .stopping: return Info(state: "stopped", canStart: false, why: "Stopping…")
        case .suspended:
            return Info(state: "stopped", canStart: false,
                        why: "Suspended until Worship Rig restarts: it sent too many messages")
        case .stopped, .failed:
            if let b = blocked { return Info(state: "stopped", canStart: false, why: RigPluginText.display(b, max: 120)) }
            if !approved { return Info(state: "stopped", canStart: false, why: "Needs approval in Settings › Plugins") }
            if paused && kind == .integration {
                return Info(state: "stopped", canStart: false, why: "Pause all plugins is on (Settings › Plugins)")
            }
            if !missing.isEmpty {
                return Info(state: "stopped", canStart: false, why: "Fill in its settings first (Settings › Plugins)")
            }
            return Info(state: "stopped", canStart: true, why: "")
        }
    }
}
#endif
