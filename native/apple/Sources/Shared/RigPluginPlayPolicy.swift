// PLAYNOTES (Rig 2.2, plugin API 1.1, the `play` permission): the host's static checks on a plugin's notes, with no
// WebKit in it. Pure (Foundation only), so tools/plugins/swift-unit.sh runs it (tests/plugins/play.swift).
//
// A plugin only says which notes when; Rig plays them on the user's own instruments. RigPluginSession checks the
// permission, the call buckets (RigPluginLimits.play*) and, here, each play.notes call's shape and ranges before the
// main page sees it; the main page (app/js/shared/plugin-play.js, the same numbers: test/unit/plugins/play-mirror.
// test.mjs) checks the same again, then what needs the session's clock and queue (how far ahead, note-on density,
// notes at once, notes waiting). A call that breaks a rule is refused whole.
#if os(macOS)
import Foundation

enum RigPluginPlayPolicy {
    /// api.md §9.5: Rig's caps. app/js/shared/plugin-play.js PLAY_CAPS has the same numbers.
    static let eventsPerCall = 64
    static let notesPerSecond = 12
    static let maxSounding = 16
    static let velMax = 96
    static let underVelMax = 40
    static let aheadSec = 10.0
    static let durMin = 0.05
    static let durMax = 60.0
    static let noteMin = 21
    static let noteMax = 108
    static let pendingMax = 256
    /// play.notes `place` (12-21): one of the song's places, 0..15 (MAX_SLOTS - 1)
    static let placeMax = 15
    /// play.notes `fade` (ATTACK, Rig 2.4, API 1.3): the note's own fade-in, seconds
    static let fadeMax = 8.0
    /// play.level (ATTACK, Rig 2.4, API 1.3): the level of the plugin's own notes, and a low-pass on them
    static let levelMax = 1.5
    static let levelSecMin = 0.05
    static let levelSecMax = 60.0
    static let cutMin = 1000
    static let cutMax = 20000
    /// AFTERGLOW (Rig 2.9, API 1.7): play.level's `room` (more of the plugin's notes to the song's Room) and play.start's
    /// `away` (its notes are gone within so many seconds once the player plays)
    static let roomMax = 1.0
    static let awayMin = 0.1
    static let awayMax = 5.0
    /// play.spots (SURROUND, Rig 2.5, API 1.4): places round the listener, and a position's ranges
    static let spotsMax = 16
    static let spotSecMin = 1
    static let spotSecMax = 120
    static let elMin = -30
    static let elMax = 75
    static let distMin = 2
    static let distMax = 60
    static let widthMax = 120
    static let distWords: Set<String> = ["near", "middle", "far", "horizon"]
    static let spotPattern = #"[a-z0-9_-]{1,32}"#
    static let methods: Set<String> = ["play.start", "play.notes", "play.stop", "play.level", "play.spots"]
    static let eventKeys: Set<String> = ["at", "note", "vel", "dur", "place", "fade", "spot"]

    /// What `play.start` answers with (and api.md §9.5 lists), so a plugin can plan within them.
    static var caps: [String: Any] {
        ["eventsPerCall": eventsPerCall, "notesPerSecond": notesPerSecond, "maxSounding": maxSounding,
         "velMax": velMax, "aheadSec": aheadSec, "durMin": durMin, "durMax": durMax, "noteMin": noteMin,
         "noteMax": noteMax, "pendingMax": pendingMax, "placeMax": placeMax, "fadeMax": fadeMax,
         "levelMax": levelMax]
    }

    /// play.start's answer from the page's {now, places, level, surround}: {now, caps}, caps.places = whether a note can
    /// be aimed at one place, caps.level = whether play.level works, caps.surround = {mode, spots} (absent: this Rig has
    /// none; the page knows the engine). Nothing else of the page's goes to the plugin.
    static func startAnswer(_ page: [String: Any]) -> [String: Any] {
        var caps = self.caps
        caps["places"] = (page["places"] as? Bool) == true
        caps["level"] = (page["level"] as? Bool) == true
        caps["room"] = (page["room"] as? Bool) == true // AFTERGLOW: whether play.level's `room` works
        if let m = (page["surround"] as? [String: Any])?["mode"] as? String, RigPluginSurroundPolicy.modes.contains(m) {
            caps["surround"] = ["mode": m, "spots": spotsMax] as [String: Any]
        }
        return ["now": number(page["now"]) ?? 0, "caps": caps]
    }

    /// nil when `args` is a valid call of `method`; else (code, message). play.start and play.stop take `{}` (fields
    /// they don't know are ignored, as everywhere in messages); play.notes takes {events: [{at, note, vel, dur,
    /// place?, fade?, spot?}]}. `minor`: the plugin's own API minor; `fade` needs 1.3, `spot` 1.4, so a manifest that would
    /// also load in an older Rig can't send what that Rig refuses.
    static func check(_ method: String, _ args: [String: Any],
                      minor: Int = RigPluginAPI.minor) -> (code: String, message: String)? {
        if method == "play.level" { return checkLevel(args, minor: minor) }
        if method == "play.start", args["away"] != nil {
            if minor < 7 { return ("invalid", "play.start: away needs plugin API 1.7 (set api to \"1.7\")") }
            guard let s = number(args["away"]), s >= awayMin, s <= awayMax else {
                return ("invalid", "play.start: away is \(awayMin) to \(Int(awayMax)) seconds")
            }
        }
        if method == "play.spots" { return checkSpots(args, minor: minor) }
        guard method == "play.notes" else { return nil }
        guard let list = args["events"] as? [Any], !list.isEmpty else {
            return ("invalid", "play.notes {events}: a list of 1 or more events")
        }
        if list.count > eventsPerCall { return ("too-large", "play.notes: at most \(eventsPerCall) events a call") }
        for (i, x) in list.enumerated() {
            func bad(_ why: String) -> (String, String) { ("invalid", "play.notes events[\(i)]: \(why)") }
            guard let e = x as? [String: Any] else { return bad("an event is {at, note, vel, dur, place?, fade?, spot?}") }
            if let k = e.keys.sorted().first(where: { !eventKeys.contains($0) }) {
                return bad("unknown field \(String(k.prefix(32)))")
            }
            guard let at = number(e["at"]), at >= 0 else { return bad("at is session seconds, 0 or more") }
            _ = at
            guard let n = whole(e["note"]), n >= noteMin, n <= noteMax else {
                return bad("note is a whole number from \(noteMin) to \(noteMax)")
            }
            guard let v = whole(e["vel"]), v >= 1, v <= velMax else {
                return bad("vel is a whole number from 1 to \(velMax)")
            }
            guard let d = number(e["dur"]), d >= durMin, d <= durMax else {
                return bad("dur is \(durMin) to \(durMax) seconds")
            }
            if e["place"] != nil {
                guard let p = whole(e["place"]), p >= 0, p <= placeMax else {
                    return bad("place is a whole number from 0 to \(placeMax)")
                }
            }
            if e["fade"] != nil {
                if minor < 3 { return bad("fade needs plugin API 1.3 (set api to \"1.3\")") }
                guard let f = number(e["fade"]), f >= 0, f <= fadeMax else {
                    return bad("fade is 0 to \(Int(fadeMax)) seconds")
                }
            }
            if e["spot"] != nil {
                if minor < 4 { return bad("spot needs plugin API 1.4 (set api to \"1.4\")") }
                guard isSpot(e["spot"]) else { return bad("spot is the id of a spot of play.spots") }
            }
        }
        return nil
    }

    /// play.level {place?, level, secs, cut?}.
    private static func checkLevel(_ a: [String: Any], minor: Int) -> (code: String, message: String)? {
        func bad(_ why: String) -> (String, String) { ("invalid", "play.level: \(why)") }
        if minor < 3 { return bad("needs plugin API 1.3 (set api to \"1.3\")") }
        guard let l = number(a["level"]), l >= 0, l <= levelMax else { return bad("level is 0 to \(levelMax)") }
        guard let s = number(a["secs"]), s >= levelSecMin, s <= levelSecMax else {
            return bad("secs is \(levelSecMin) to \(Int(levelSecMax))")
        }
        if a["place"] != nil {
            guard let p = whole(a["place"]), p >= 0, p <= placeMax else {
                return bad("place is a whole number from 0 to \(placeMax)")
            }
        }
        if a["cut"] != nil {
            guard let c = number(a["cut"]), c >= Double(cutMin), c <= Double(cutMax) else {
                return bad("cut is \(cutMin) to \(cutMax) Hz")
            }
        }
        if a["room"] != nil {
            if minor < 7 { return bad("room needs plugin API 1.7 (set api to \"1.7\")") }
            guard let r = number(a["room"]), r >= 0, r <= roomMax else { return bad("room is 0 to \(Int(roomMax))") }
        }
        return nil
    }

    private static func isSpot(_ v: Any?) -> Bool {
        guard let s = v as? String, !(v is NSNumber) else { return false }
        return RigPluginManifest.matches(s, spotPattern)
    }

    /// play.spots {spots: [{id, az, el?, dist?, width?}], secs?}. The page adds what needs the session: how many it has.
    private static func checkSpots(_ a: [String: Any], minor: Int) -> (code: String, message: String)? {
        func bad(_ why: String, _ code: String = "invalid") -> (String, String) { (code, "play.spots\(why)") }
        if minor < 4 { return bad(": needs plugin API 1.4 (set api to \"1.4\")") }
        guard let list = a["spots"] as? [Any], !list.isEmpty else { return bad(" {spots}: a list of 1 or more spots") }
        if list.count > spotsMax { return bad(": at most \(spotsMax) spots a session", "too-large") }
        if a["secs"] != nil {
            guard let s = number(a["secs"]), s >= Double(spotSecMin), s <= Double(spotSecMax) else {
                return bad(": secs is \(spotSecMin) to \(spotSecMax)")
            }
        }
        var seen: Set<String> = []
        for (i, x) in list.enumerated() {
            guard let s = x as? [String: Any], isSpot(s["id"]), let id = s["id"] as? String else {
                return bad(" spots[\(i)]: id is 1 to 32 of a-z, 0-9, _ and -")
            }
            guard seen.insert(id).inserted else { return bad(" spots[\(i)]: \(id) is there twice") }
            if let why = checkPos(s, more: ["id"]) { return bad(" spots[\(i)]: \(why)") }
        }
        return nil
    }

    /// A position {az, el?, dist?, width?}, for a spot (which also has `more`) and a sound: nil, or what is wrong.
    static func checkPos(_ v: Any?, more: Set<String> = []) -> String? {
        guard let p = v as? [String: Any] else { return "a position is {az, el?, dist?, width?}" }
        if let k = p.keys.sorted().first(where: { !["az", "el", "dist", "width"].contains($0) && !more.contains($0) }) {
            return "unknown field \(String(k.prefix(32)))"
        }
        func within(_ k: String, _ lo: Int, _ hi: Int) -> Bool {
            guard p[k] != nil else { return true }
            guard let d = number(p[k]) else { return false }
            return d >= Double(lo) && d <= Double(hi)
        }
        guard p["az"] != nil, within("az", -180, 180) else {
            return "az is -180 to 180 degrees (0 in front, 90 right, 180 behind)"
        }
        if !within("el", elMin, elMax) { return "el is \(elMin) to \(elMax) degrees up" }
        if let w = p["dist"] as? String, !(p["dist"] is NSNumber) {
            if !distWords.contains(w) { return distWhy }
        } else if !within("dist", distMin, distMax) { return distWhy }
        if !within("width", 0, widthMax) { return "width is 0 to \(widthMax) degrees" }
        return nil
    }
    private static let distWhy = "dist is near, middle, far, horizon or \(distMin) to \(distMax) metres"

    /// A finite JSON number (never a boolean).
    static func number(_ v: Any?) -> Double? {
        guard let n = v as? NSNumber, !RigPluginSession.isBool(n), n.doubleValue.isFinite else { return nil }
        return n.doubleValue
    }

    /// A JSON number that is a whole number (60.0 counts, as JSON.parse reads it).
    static func whole(_ v: Any?) -> Int? {
        guard let d = number(v), d == d.rounded(), abs(d) < 1e9 else { return nil }
        return Int(d)
    }
}

/// SURROUND (Rig 2.5, API 1.4, D75): how a plugin's music comes out. The user's choice, kept by Rig for each audio output.
enum RigPluginSurroundPolicy {
    static let modes: Set<String> = ["off", "headphones", "speakers"]
    static let methods: Set<String> = ["surround.set"]
    static let event = "surround.changed"

    /// Who may ask for it and hears of it: a plugin that may make sound.
    static func hears(_ m: RigPluginManifest) -> Bool {
        minor(m) >= 4 && (m.permissions["play"] != nil || m.permissions["sounds"] != nil)
    }
    static func minor(_ m: RigPluginManifest) -> Int { Int(m.api.split(separator: ".").last ?? "0") ?? 0 }

    /// surround.set {mode}: nil when it is a valid call.
    static func check(_ a: [String: Any]) -> (code: String, message: String)? {
        guard let m = a["mode"] as? String, !(a["mode"] is NSNumber), modes.contains(m) else {
            return ("invalid", "surround.set {mode}: mode is off, headphones or speakers")
        }
        return nil
    }
}

/// The runs that play or have played, for RigPluginPlay: which one gets which `play.*` event. A run is (plugin id, its
/// session number), so an event for a run that is over goes nowhere.
struct RigPluginPlayRuns {
    /// A play session is open on the page.
    private(set) var playing: [String: Int] = [:]
    /// Has had a session in this run (ATTACK, 2.4): hears about PANIC and Fade out also while it has none open, so a
    /// plugin that waits for the player to finish doesn't start again after them.
    private(set) var heard: [String: Int] = [:]

    mutating func started(_ id: String, _ session: Int) {
        playing[id] = session
        heard[id] = session
    }
    /// play.stop, or the page ended the session.
    mutating func closed(_ id: String) { playing.removeValue(forKey: id) }
    /// The run is over. True when the page has a session to end.
    mutating func ended(_ id: String) -> Bool {
        heard.removeValue(forKey: id)
        return playing.removeValue(forKey: id) != nil
    }
    /// The page reloaded: every session is gone with it. The runs to tell.
    mutating func reloaded() -> [String: Int] {
        defer {
            playing.removeAll()
            heard.removeAll()
        }
        return heard
    }
    /// The page's play.stopped {reason} for everyone (PANIC, Fade out): the runs to tell, but for the one that had its
    /// own event (`except`).
    func everyone(reason: String?, except: String?) -> [String: Int] {
        guard reason == "panic" || reason == "fade" else { return [:] }
        return heard.filter { $0.key != except }
    }
}
#endif
