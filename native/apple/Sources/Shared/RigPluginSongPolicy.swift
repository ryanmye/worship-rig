// SONGMAKE (plugin API 1.4, Rig 2.5; rigbuild SONGMAKE.md, SDK spec/api.md §9.10): the shape of songs.* and
// instruments.find, checked in the session before the main page sees a call. Pure (tests/plugins/songs.swift). The page
// (app/js/plugin-songs.js) checks it all again and is the authority on the library: names, owners, instruments, edits.
#if os(macOS)
import Foundation

enum RigPluginSongPolicy {
    static let methods = ["songs.make", "songs.list", "songs.read", "songs.remove", "instruments.find"]
    static let nameMax = 60
    static let notesMax = 2000
    static let placesMax = 16
    static let wishesMax = 8
    static let paramsMax = 64
    static let textMax = 300
    static let findMax = 50

    /// The format's rows: "n" a number, "b" true or false, a list the words it takes ("#": a number too). It is
    /// app/js/plugin-songs.js formatShape(), from Rig's PARAMS table; test/unit/plugins/songs.test.mjs keeps them equal.
    static let formatJSON = #"""
    {
      "place": {
        "level": "n", "pan": "n", "width": "n", "octave": "n", "transpose": "n",
        "velocity": ["soft", "normal", "hard", "fixed", "custom"], "mono": ["off", "lowest", "highest"],
        "sustain": "b", "pedalHold": ["natural", "#"], "attack": "n", "release": "n",
        "sends": {
          "reverb": "n", "delay": "n", "chorus": "n"
        },
        "eq": {
          "low": "n", "high": "n", "lowHz": "n", "mid1": "n", "mid1Hz": "n", "mid1Q": "n", "mid2": "n",
          "mid2Hz": "n", "mid2Q": "n", "highHz": "n", "cutHz": "n", "hiCutHz": "n",
          "b1": {"on": "b", "type": ["off", "lowshelf", "peak", "highshelf", "notch", "lowcut", "highcut"], "hz": "n", "db": "n", "q": "n"},
          "b2": {"on": "b", "type": ["off", "lowshelf", "peak", "highshelf", "notch", "lowcut", "highcut"], "hz": "n", "db": "n", "q": "n"},
          "b3": {"on": "b", "type": ["off", "lowshelf", "peak", "highshelf", "notch", "lowcut", "highcut"], "hz": "n", "db": "n", "q": "n"},
          "b4": {"on": "b", "type": ["off", "lowshelf", "peak", "highshelf", "notch", "lowcut", "highcut"], "hz": "n", "db": "n", "q": "n"},
          "b5": {"on": "b", "type": ["off", "lowshelf", "peak", "highshelf", "notch", "lowcut", "highcut"], "hz": "n", "db": "n", "q": "n"},
          "b6": {"on": "b", "type": ["off", "lowshelf", "peak", "highshelf", "notch", "lowcut", "highcut"], "hz": "n", "db": "n", "q": "n"},
          "b7": {"on": "b", "type": ["off", "lowshelf", "peak", "highshelf", "notch", "lowcut", "highcut"], "hz": "n", "db": "n", "q": "n"},
          "b8": {"on": "b", "type": ["off", "lowshelf", "peak", "highshelf", "notch", "lowcut", "highcut"], "hz": "n", "db": "n", "q": "n"}
        },
        "touch": {
          "shape": "n", "min": "n", "max": "n", "top": "n"
        }
      },
      "fx": {
        "reverb": {"size": "n", "damp": "n", "predelay": "n", "level": "n", "lowCut": "n", "highCut": "n"},
        "delay": {"time": "n", "feedback": "n", "pingpong": "b", "tone": "n", "sync": ["off", "1/4", "1/8d", "1/8"], "level": "n"},
        "chorus": {"rate": "n", "depth": "n", "level": "n"},
        "lofi": {"amount": "n", "wow": "n", "flutter": "n", "crackle": "n", "bits": "n", "tone": "n", "saturation": "n"},
        "eq": {"low": "n", "mid": "n", "high": "n"},
        "comp": {"amount": "n"}
      },
      "kinds": [
        "piano", "keys", "organ", "pad", "synth", "lead", "bells", "guitar", "bass", "strings",
        "choir", "wind", "plucked", "percussion", "drone", "other"
      ]
    }
    """#
    private static let format: [String: Any] =
        (try? JSONSerialization.jsonObject(with: Data(formatJSON.utf8))) as? [String: Any] ?? [:]
    private static let place = format["place"] as? [String: Any] ?? [:]
    private static let fx = format["fx"] as? [String: Any] ?? [:]
    static let kinds = Set(format["kinds"] as? [String] ?? [])

    private struct Refusal: Error {
        var code = "invalid"
        let message: String
    }

    /// nil = fine; else the api.md §11.1 code and the words.
    /// `minor`: the plugin's own API minor; halfMemory and reach (LEAN, D94) need 1.6.
    static func check(_ method: String, _ a: [String: Any],
                      minor: Int = RigPluginAPI.minor) -> (code: String, message: String)? {
        do {
            switch method {
            case "songs.make": try make(a, minor)
            case "songs.list": try only(a, [], "")
            case "songs.read", "songs.remove":
                try only(a, ["id"], "")
                guard let id = a["id"] as? String, !id.isEmpty, id.count <= 128 else {
                    throw Refusal(message: "id: a song's id")
                }
            case "instruments.find": try find(a)
            default: break
            }
            return nil
        } catch let r as Refusal {
            return (r.code, "\(method) \(r.message)")
        } catch {
            return ("invalid", "\(method): not valid")
        }
    }

    private static func only(_ o: [String: Any], _ keys: Set<String>, _ at: String) throws {
        if let k = o.keys.sorted().first(where: { !keys.contains($0) }) {
            throw Refusal(message: "\(at.isEmpty ? "" : at + ": ")unknown field \(k.prefix(40))")
        }
    }
    private static func isBool(_ v: Any?) -> Bool {
        guard let n = v as? NSNumber else { return false }
        return CFGetTypeID(n) == CFBooleanGetTypeID()
    }
    private static func number(_ v: Any?) -> Double? {
        guard let n = v as? NSNumber, !isBool(v), n.doubleValue.isFinite else { return nil }
        return n.doubleValue
    }

    /// `v` against a row of the format, or an object of rows.
    private static func fits(_ v: Any, _ shape: Any, _ at: String) throws {
        if let rows = shape as? [String: Any] {
            guard let o = v as? [String: Any] else { throw Refusal(message: "\(at): an object") }
            try only(o, Set(rows.keys), at)
            for (k, x) in o { try fits(x, rows[k] as Any, "\(at).\(k)") }
        } else if let words = shape as? [String] {
            if let s = v as? String, s != "#", words.contains(s) { return }
            if words.contains("#"), number(v) != nil { return }
            throw Refusal(message: "\(at): one of \(words.filter { $0 != "#" }.joined(separator: ", "))")
        } else if (shape as? String) == "b" {
            if !isBool(v) { throw Refusal(message: "\(at): true or false") }
        } else if number(v) == nil {
            throw Refusal(message: "\(at): a number")
        }
    }

    private static func make(_ a: [String: Any], _ minor: Int) throws {
        try only(a, ["name", "song", "force"], "")
        guard let name = a["name"] as? String, !name.isEmpty, name.count <= 4 * nameMax else {
            throw Refusal(message: "name: 1-\(nameMax) characters")
        }
        if let f = a["force"], !isBool(f) { throw Refusal(message: "force: true or false") }
        guard let song = a["song"] as? [String: Any] else { throw Refusal(message: "song: an object") }
        try only(song, ["key", "tempo", "volume", "notes", "halfMemory", "places", "fx"], "song")
        if let h = song["halfMemory"] {
            if minor < 6 { throw Refusal(message: "song.halfMemory needs plugin API 1.6 (set api to \"1.6\")") }
            if !isBool(h) { throw Refusal(message: "song.halfMemory: true or false") }
        }
        if let k = song["key"] {
            guard let s = k as? String, RigPluginManifest.matches(s, "[A-G][#b]?m?") else {
                throw Refusal(message: "song.key: a key name like G, Bb or F#m")
            }
        }
        if let t = song["tempo"], !(t is NSNull), number(t) == nil { throw Refusal(message: "song.tempo: a number") }
        if let v = song["volume"], number(v) == nil { throw Refusal(message: "song.volume: a number") }
        if let n = song["notes"] {
            guard let s = n as? String else { throw Refusal(message: "song.notes: text") }
            if s.utf16.count > notesMax {
                throw Refusal(code: "too-large", message: "song.notes: at most \(notesMax) characters")
            }
        }
        guard let places = song["places"] as? [Any], !places.isEmpty else {
            throw Refusal(message: "song.places: 1-\(placesMax) places")
        }
        if places.count > placesMax { throw Refusal(code: "too-large", message: "song.places: at most \(placesMax)") }
        for (i, p) in places.enumerated() { try checkPlace(p, "places[\(i)]", minor) }
        if let f = song["fx"] { try fits(f, fx, "fx") }
    }

    private static func checkPlace(_ v: Any, _ at: String, _ minor: Int) throws {
        guard var p = v as? [String: Any] else { throw Refusal(message: "\(at): an object") }
        guard let wishes = p.removeValue(forKey: "instrument") as? [Any], !wishes.isEmpty else {
            throw Refusal(message: "\(at).instrument: a list of wishes")
        }
        if wishes.count > wishesMax {
            throw Refusal(code: "too-large", message: "\(at).instrument: at most \(wishesMax) wishes")
        }
        for (i, w) in wishes.enumerated() { try checkWish(w, "\(at).instrument[\(i)]") }
        for k in ["empty", "muted"] {
            if let b = p.removeValue(forKey: k), !isBool(b) { throw Refusal(message: "\(at).\(k): true or false") }
        }
        if let r = p.removeValue(forKey: "range") {
            guard let l = r as? [Any], l.count == 2, l.allSatisfy({ number($0) != nil }) else {
                throw Refusal(message: "\(at).range: [low, high]")
            }
        }
        if let r = p.removeValue(forKey: "reach") {
            if minor < 6 { throw Refusal(message: "\(at).reach needs plugin API 1.6 (set api to \"1.6\")") }
            guard let l = r as? [Any], l.count == 2,
                  l.allSatisfy({ x in number(x).map { $0 >= 0 && $0 <= 127 && $0 == $0.rounded() } ?? false }) else {
                throw Refusal(message: "\(at).reach: [low, high], whole keys 0-127")
            }
        }
        if let f = p.removeValue(forKey: "fixedVelocity"), number(f) == nil {
            throw Refusal(message: "\(at).fixedVelocity: a number")
        }
        if let x = p.removeValue(forKey: "params") {
            guard let o = x as? [String: Any] else { throw Refusal(message: "\(at).params: an object") }
            if o.count > paramsMax { throw Refusal(code: "too-large", message: "\(at).params: at most \(paramsMax)") }
            for (k, v) in o {
                guard RigPluginManifest.matches(k, "[A-Za-z_][A-Za-z0-9_]{0,63}"), isBool(v) || number(v) != nil else {
                    throw Refusal(message: "\(at).params: a control's key with a number, true or false")
                }
            }
        }
        try fits(p, place, at)
    }

    private static func checkWish(_ v: Any, _ at: String) throws {
        guard let w = v as? [String: Any], !w.isEmpty else {
            throw Refusal(message: "\(at): {id?, name?, kind?}, at least one of them")
        }
        try only(w, ["id", "name", "kind"], at)
        for k in ["id", "name"] where w[k] != nil { try text(w[k], "\(at).\(k)") }
        if let k = w["kind"] { try kind(k, "\(at).kind") }
    }
    private static func text(_ v: Any?, _ at: String) throws {
        guard let s = v as? String, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              s.utf16.count <= textMax else { throw Refusal(message: "\(at): 1-\(textMax) characters") }
    }
    private static func kind(_ v: Any, _ at: String) throws {
        guard let s = v as? String, kinds.contains(s) else {
            throw Refusal(message: "\(at): one of \(kinds.sorted().joined(separator: ", "))")
        }
    }

    private static func find(_ a: [String: Any]) throws {
        try only(a, ["name", "kind", "limit"], "")
        if let n = a["name"] { try text(n, "name") }
        if let k = a["kind"] { try kind(k, "kind") }
        if let l = a["limit"] {
            guard let n = number(l), n == n.rounded(), n >= 1, n <= Double(findMax) else {
                throw Refusal(message: "limit: 1-\(findMax)")
            }
        }
    }
}
#endif
