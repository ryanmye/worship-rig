// PAUSEKEY (Rig 2.14.3, D116): the Mac's play/pause key for a plugin that plays: when Rig takes part in macOS's Now Playing,
// what a press does, and the plugin's picture. Pure (no MediaPlayer, no WebKit): tools/plugins/swift-unit.sh runs it
// (tests/plugins/now-playing.swift). RigPluginNowPlaying.swift is the part that talks to macOS and the plugins.
//
// Only a plugin with a player takes part: one whose card has a button that says whether it plays (a button with `pressed`,
// API 1.1): without it Rig couldn't start it again. The key never touches the keys, pads, drone, click or a recording.
#if os(macOS)
import CoreGraphics
import Foundation
import ImageIO

/// What a plugin's card (its panel) says for Now Playing.
enum RigPluginPlayer {
    /// Its Start / Stop button: the id of the card's button that says whether it plays.
    static func button(_ items: [[String: Any]]) -> String? {
        RigPluginCard.pick(items).first { $0["type"] as? String == "button" && $0["pressed"] as? Bool != nil }?["id"] as? String
    }

    /// What plays: the label picked in the card's first choice.
    static func title(_ items: [[String: Any]]) -> String? {
        guard let c = RigPluginCard.pick(items).first(where: { $0["type"] as? String == "choice" }),
              let v = c["value"] as? String, let l = c["options"] as? [[String: Any]] else { return nil }
        return l.first { $0["value"] as? String == v }?["label"] as? String
    }
}

/// Now Playing, as it follows the plugins' play sessions and sounds (RigPluginPanels.sounding) and the key. Nothing here
/// runs by itself: `look` says when the time matters, and `expire` is what happens then.
///
/// The key's last press is what counts until something is done by hand. The messages about it come in any order, and late: a
/// plugin has notes and recordings with an end each, tidies up after itself, and may have asked for a recording just before
/// it heard of the pause. So the end of the key's own pause has a word of its own, `byKey`, which never gives the key up;
/// "fade" and "panic" are the user's, and do at once.
struct RigNowPlaying {
    enum Show: Equatable {
        case off
        /// It plays, waits until the player has finished ("Paused while you play": the key then means stay quiet), or was
        /// just started by the key.
        case playing(String)
        /// The key paused it; Play starts it again.
        case paused(String)
    }
    enum Next: Equatable { case nothing, pause, play }

    /// `why` of an end that the key's pause asked for (the plugin hears "fade", as after a Fade out).
    static let byKey = "key"
    /// After the key's pause the key stays Rig's so long: long enough for a prayer or an answered phone, and later a press
    /// doesn't start music nobody remembers.
    static let keep: TimeInterval = 600
    /// So long the key's Play may take to be heard (Ambient gets the mood's song ready first).
    static let startWait: TimeInterval = 20
    static let fade = 4.0
    /// What begins so soon after the key's pause, with nothing done by hand, was asked for before it.
    static let late: TimeInterval = 5
    /// What ends so soon after the key's Play was heard was something older; the music is still to come.
    static let settle: TimeInterval = 2
    /// The end of a pause comes within milliseconds. After this Play doesn't wait for it any more.
    static let stuck: TimeInterval = 10

    /// What plays or was paused by the player (never open: a card that stopped goes).
    private(set) var plays = RigPluginCards()
    /// Paused by the key.
    private(set) var held: [String] = []
    /// The key asked these to stop, and they still sound (their end comes within milliseconds).
    private(set) var stopping: Set<String> = []
    /// Of these, the ones that something else ended first (the player's note, a restart of the audio): they would come back by
    /// themselves, so they are told to stay quiet.
    private var toTell: Set<String> = []
    private var until: TimeInterval = 0
    private var pausedAt: TimeInterval = -.infinity
    /// The key's pauses so far: an answer to an older one counts for nothing.
    private(set) var pauses = 0
    /// The pause that comes next is the last one again, not a press.
    private var repeated = false
    /// The key's Play is on its way.
    private(set) var starting = false
    private var startUntil: TimeInterval = 0
    /// Paused again before it was heard.
    private var cancelled = false
    /// The key's Play was heard just now.
    private var begun: (id: String, at: TimeInterval, until: TimeInterval)?
    /// The user did something with the plugin since the key's last press: what begins or ends then may be his doing.
    private var byHand = false
    /// The key's last Play wasn't heard: the plugin may be waiting for something of its own (the player to finish), and its Start
    /// button would then stop it. It is told to be quiet first.
    private(set) var unsure = false
    /// Play came while it was still stopping.
    private var again = false

    var show: Show {
        if starting || again, let id = held.first { return .playing(id) }
        if let c = plays.list.first(where: { !stopping.contains($0.id) }) { return .playing(c.id) }
        return held.first.map { .paused($0) } ?? .off
    }
    /// When to call `expire` (nil: nothing waits).
    var look: TimeInterval? { held.isEmpty ? nil : until }
    /// `id` has something to do with Now Playing.
    func knows(_ id: String) -> Bool { held.contains(id) || plays.list.contains { $0.id == id } }

    /// `id`'s sound began or ended (RigPluginCards.heard). `player`: its card has a Start / Stop button.
    mutating func heard(_ id: String, on: Bool, why: String?, player: Bool, now: TimeInterval) -> Next {
        if on && !player && !knows(id) { return .nothing }
        if why == "panic" || why == "fade" { // PANIC, Fade out: Play doesn't bring it back
            plays.heard(id, on: on, why: why)
            forget(id)
            return .nothing
        }
        if stopping.contains(id) { return stops(id, on: on, why: why) }
        if on { return begins(id, why: why, now: now) }
        plays.heard(id, on: false, why: why)
        if let b = begun, b.id == id, why != "player" {
            begun = nil
            if !byHand, now - b.at < Self.settle { (held, starting, until) = ([id], true, b.until) }
        }
        return .nothing
    }

    /// Something of `id` that the key asked to stop: its notes' end, its recordings' end, or both.
    private mutating func stops(_ id: String, on: Bool, why: String?) -> Next {
        if let why, why != Self.byKey { toTell.insert(id) }
        if on { return .nothing } // its notes ended, its recordings are next
        stopping.remove(id)
        let tell = toTell.remove(id) != nil
        // to be told, it counts as waiting for the player: the pause that follows finds nothing to fade
        plays.heard(id, on: false, why: tell && !again ? "player" : Self.byKey)
        if again {
            if tell { unsure = true }
            guard stopping.isEmpty else { return .nothing }
            again = false
            return .play
        }
        repeated = tell
        return tell ? .pause : .nothing
    }

    private mutating func begins(_ id: String, why: String?, now: TimeInterval) -> Next {
        if starting, why == Self.byKey { return .nothing } // an end of the pause before
        plays.heard(id, on: true, why: why)
        if held.contains(id), !starting, !byHand, cancelled || now - pausedAt < Self.late {
            if cancelled { pausedAt = now } // what else it starts comes after this
            (cancelled, repeated) = (false, true)
            return .pause
        }
        if starting, held.contains(id), !byHand { begun = (id, now, until) }
        held = []
        (starting, cancelled, unsure) = (false, false, false)
        return .nothing
    }

    /// The user pressed, chose or typed something in `id`'s panel, card or window, or pressed one of its exports.
    mutating func touched(_ id: String) {
        guard knows(id) else { return }
        byHand = true
        begun = nil
    }

    /// Its run ended: there is nothing left to pause or to start.
    mutating func ended(_ id: String) {
        plays.heard(id, on: false, why: "ended")
        forget(id)
    }

    private mutating func forget(_ id: String) {
        stopping.remove(id)
        toTell.remove(id)
        if begun?.id == id { begun = nil }
        drop(id)
    }

    private mutating func drop(_ id: String) {
        held.removeAll { $0 == id }
        if held.isEmpty { (starting, cancelled, again, unsure) = (false, false, false, false) }
    }

    /// The key's pause: the plugins to stop. `waits`: it waits for the player and has nothing to fade.
    mutating func pause(now: TimeInterval) -> [(id: String, waits: Bool)] {
        if repeated {
            repeated = false
        } else {
            (until, pausedAt, byHand) = (now + Self.keep, now, false)
        }
        (again, begun) = (false, nil)
        if starting {
            (starting, cancelled) = (false, true)
            return []
        }
        let l = plays.list.filter { !stopping.contains($0.id) }.map { (id: $0.id, waits: $0.play == .paused) }
        guard !l.isEmpty else { return [] }
        pauses += 1
        held = l.map(\.id)
        stopping.formUnion(held)
        return l
    }

    /// The page didn't take pause number `pause`: it still plays.
    mutating func failed(_ id: String, pause: Int) {
        guard pause == pauses, stopping.remove(id) != nil else { return }
        toTell.remove(id)
        drop(id)
    }

    /// The key's play: the plugins to start (none while something plays, or nothing was paused by the key).
    mutating func play(now: TimeInterval) -> [String] {
        guard case .paused = show else { return [] }
        byHand = false
        guard stopping.isEmpty || now - pausedAt >= Self.stuck else {
            again = true
            return []
        }
        stopping = []
        if cancelled {
            cancelled = false
            if now < startUntil { // the Play before is still on its way: that one, then
                (starting, until) = (true, startUntil)
                return []
            }
            unsure = true
        }
        starting = true
        startUntil = now + Self.startWait
        until = startUntil
        return held
    }

    mutating func expire(now: TimeInterval) {
        guard !held.isEmpty, now >= until else { return }
        if starting { // not heard yet (the player plays, or the plugin couldn't): Play works again, for as long as before
            (starting, unsure) = (false, true)
            until = now + Self.keep
        } else {
            held.forEach { drop($0) }
        }
    }
}

/// A plugin's picture in Now Playing: `icon.png` in the plugin's folder, if it brings one.
enum RigPluginIcon {
    static let file = "icon.png"
    static let maxBytes = 1024 * 1024
    static let sides = 128...2048
    /// The side it is drawn at, once.
    static let side = 512

    /// The picture of a square PNG of 128 to 2048 pixels, nil for anything else.
    static func image(_ png: Data) -> CGImage? {
        guard png.count <= maxBytes, png.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
              let src = CGImageSourceCreateWithData(png as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
              CGImageSourceGetType(src) as String? == "public.png",
              let p = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
              let w = p[kCGImagePropertyPixelWidth] as? Int, let h = p[kCGImagePropertyPixelHeight] as? Int,
              w == h, sides.contains(w) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(src, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: side,
        ] as CFDictionary)
    }

    /// For a plugin without one: a note on plain dark grey. Not Rig's logo, which would look like the plugin's.
    static func plain() -> CGImage? {
        let n = CGFloat(side)
        guard let c = CGContext(data: nil, width: side, height: side, bitsPerComponent: 8, bytesPerRow: 0,
                                space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
        c.setFillColor(CGColor(srgbRed: 0.17, green: 0.18, blue: 0.20, alpha: 1))
        c.fill(CGRect(x: 0, y: 0, width: n, height: n))
        c.scaleBy(x: n / 100, y: n / 100) // y goes up
        c.setFillColor(CGColor(srgbRed: 0.74, green: 0.76, blue: 0.79, alpha: 1))
        // two quavers under one beam
        for x in [34.0, 62.0] {
            c.saveGState()
            c.translateBy(x: x, y: 31)
            c.rotate(by: 0.35)
            c.fillEllipse(in: CGRect(x: -9, y: -6.6, width: 18, height: 13.2))
            c.restoreGState()
        }
        c.fill(CGRect(x: 38.6, y: 32, width: 4, height: 38))
        c.fill(CGRect(x: 66.6, y: 32, width: 4, height: 44))
        c.move(to: CGPoint(x: 38.6, y: 62))
        for (x, y) in [(38.6, 72), (70.6, 79), (70.6, 69)] { c.addLine(to: CGPoint(x: x, y: Double(y))) }
        c.closePath()
        c.fillPath()
        return c.makeImage()
    }
}
#endif
