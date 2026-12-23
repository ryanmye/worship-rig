// AFTERGLOW (Rig 2.9, plugin API 1.7, the `keys` permission "Hear the notes you play", D97): the host's rules for the only
// thing a plugin may hear of what the player plays, with no WebKit in it. Pure (Foundation only), so
// tools/plugins/swift-unit.sh runs it (tests/plugins/keys.swift).
//
// Pitch, loudness, start and length of the player's own notes, about a second late, while the plugin listens. The page
// (app/js/shared/plugin-keys.js, the same numbers) makes the bundles; here each one is built again field by field, so
// nothing else can come along: no keyboard's name, no pedal, no controller. Neither place writes a note down: refusals and
// counts never say which.
#if os(macOS)
import Foundation

enum RigPluginKeysPolicy {
    static let methods: Set<String> = ["keys.listen"]
    static let events: Set<String> = ["keys.notes", "keys.forget"]
    /// The API minor that has it (Rig 2.9).
    static let minMinor = 7
    static let lateSec = 1.0
    static let notesPerBundle = 64
    static let durMax = 600.0
    static let reasons: Set<String> = ["panic", "song", "audio", "page"]

    /// keys.listen {on}: nil when it is a valid call.
    static func check(_ a: [String: Any]) -> (code: String, message: String)? {
        RigPluginSession.isBool(a["on"]) ? nil : ("invalid", "keys.listen {on}: on is true or false")
    }

    /// The page's event data as the plugin gets it, or nil when it isn't one.
    static func data(_ name: String, _ d: [String: Any]) -> [String: Any]? {
        if name == "keys.forget" {
            guard let why = d["reason"] as? String, reasons.contains(why) else { return nil }
            return ["reason": why]
        }
        guard name == "keys.notes", let now = RigPluginPlayPolicy.number(d["now"]), now >= 0,
              RigPluginSession.isBool(d["playing"]), let playing = d["playing"] as? Bool,
              let list = d["notes"] as? [Any], list.count <= notesPerBundle else { return nil }
        var notes: [[String: Any]] = []
        for x in list {
            guard let n = x as? [String: Any], let note = RigPluginPlayPolicy.whole(n["note"]), (0...127).contains(note),
                  let vel = RigPluginPlayPolicy.whole(n["vel"]), (1...127).contains(vel),
                  let at = RigPluginPlayPolicy.number(n["at"]), at >= 0,
                  let dur = RigPluginPlayPolicy.number(n["dur"]), dur >= 0, dur <= durMax else { return nil }
            notes.append(["note": note, "vel": vel, "at": at, "dur": dur])
        }
        return ["now": now, "playing": playing, "notes": notes]
    }
}

/// Which runs listen now: (plugin id → its run's session number), so an event for a run that is over goes nowhere.
struct RigPluginKeysRuns {
    private(set) var listening: [String: Int] = [:]

    /// True when it changed who listens (Settings › Plugins shows it).
    mutating func answered(_ id: String, _ session: Int, _ on: Bool) -> Bool {
        let was = listening[id]
        listening[id] = on ? session : nil
        return (was != nil) != on
    }
    /// The run is over. True when it listened.
    mutating func ended(_ id: String) -> Bool { listening.removeValue(forKey: id) != nil }
    /// The page reloaded: nobody listens there any more. The runs to tell.
    mutating func reloaded() -> [String: Int] {
        defer { listening.removeAll() }
        return listening
    }
}
#endif
