// PAUSEKEY (Rig 2.14.3, D116): the Mac's play/pause key for a plugin that plays: who has a player, what a press does, how long
// the key stays Rig's, and the plugin's picture. Compiled by swift-unit.sh.
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Ambient's panel, as 1.10.1 sends it.
private func ambient(_ on: Bool, mood: String = "rain") -> [[String: Any]] {
    [["type": "status", "id": "status", "text": "Playing"],
     ["type": "button", "id": "toggle", "label": on ? "Stop" : "Start", "style": "primary", "pressed": on],
     ["type": "choice", "id": "mood", "label": "Mood", "value": mood,
      "options": [["value": "rain", "label": "Rain"], ["value": "jianghu", "label": "江湖"]]],
     ["type": "choice", "id": "key", "label": "Key", "value": "song", "options": [["value": "song", "label": "The song's"]]]]
}

func testNowPlaying() {
    // the card says which button starts it, and what plays
    expect(RigPluginPlayer.button(ambient(true)) == "toggle" && RigPluginPlayer.button(ambient(false)) == "toggle",
           "key: the button that says whether it plays")
    expect(RigPluginPlayer.title(ambient(true, mood: "jianghu")) == "江湖", "key: the mood")
    expect(RigPluginPlayer.title(ambient(true, mood: "gone")) == nil && RigPluginPlayer.title([]) == nil, "key: no title")
    expect(RigPluginPlayer.button([["type": "button", "id": "ding", "label": "Ding"]]) == nil,
           "key: a button that doesn't say whether it plays can't be Start")

    var k = RigNowPlaying()
    func pause(_ t: TimeInterval) -> String { k.pause(now: t).map { "\($0.id)\($0.waits ? "~" : "")" }.joined(separator: " ") }
    // without a player nothing of a plugin counts: the key is somebody else's
    expect(k.heard("bell", on: true, why: nil, player: false, now: 0) == .nothing && k.show == .off && k.look == nil,
           "key: a plugin without a player never has it")
    expect(pause(0) == "" && k.play(now: 0) == [] && k.show == .off, "key: nothing plays, nothing happens")
    // it plays, the key pauses it: its notes end, then its rain; Play starts it again
    _ = k.heard("amb", on: true, why: nil, player: true, now: 1)
    expect(k.show == .playing("amb") && k.look == nil, "key: it plays, and no timer waits")
    expect(pause(10) == "amb" && k.show == .paused("amb"), "key: paused at once")
    expect(pause(10) == "", "key: a second press while it stops asks nothing more")
    expect(k.heard("amb", on: true, why: "key", player: true, now: 10) == .nothing && k.show == .paused("amb"),
           "key: its rain still sounds: that isn't playing again")
    _ = k.heard("amb", on: false, why: "key", player: true, now: 10)
    expect(k.show == .paused("amb") && k.look == 10 + RigNowPlaying.keep, "key: kept for a while")
    expect(k.play(now: 100) == ["amb"] && k.show == .playing("amb") && !k.unsure, "key: Play")
    _ = k.heard("amb", on: true, why: nil, player: true, now: 103)
    expect(k.show == .playing("amb") && k.look == nil && k.held.isEmpty, "key: it plays again, no timer")
    expect(k.play(now: 104) == [], "key: Play while it plays starts nothing")
    // kept no longer than that, and only after the key's own pause
    _ = pause(200)
    _ = k.heard("amb", on: false, why: "key", player: true, now: 200)
    k.expire(now: 200 + RigNowPlaying.keep - 1)
    expect(k.show == .paused("amb"), "key: not a second early")
    k.expire(now: 200 + RigNowPlaying.keep)
    expect(k.show == .off && k.look == nil && k.play(now: 801) == [], "key: given up")
    for why in [nil, "panic", "fade", "audio", "ended"] as [String?] {
        _ = k.heard("amb", on: true, why: nil, player: true, now: 900)
        _ = k.heard("amb", on: false, why: why, player: true, now: 901)
        expect(k.show == .off, "key: stopped any other way it is given up at once (\(why ?? "its own Stop"))")
    }
    // paused while the player plays: the key means stay quiet, and it doesn't count as a pause to come back from by itself
    _ = k.heard("amb", on: true, why: nil, player: true, now: 1000)
    _ = k.heard("amb", on: false, why: "player", player: true, now: 1001)
    expect(k.show == .playing("amb"), "key: it waits for the player: still there to pause")
    expect(pause(1002) == "amb~", "key: it has nothing to fade")
    _ = k.heard("amb", on: false, why: "key", player: true, now: 1002)
    expect(k.show == .paused("amb") && k.play(now: 1003) == ["amb"], "key: quiet, and Play starts it")
    // paused again before it was heard: it is stopped as soon as it is
    expect(pause(1004) == "" && k.show == .paused("amb"), "key: Pause right after Play")
    expect(k.heard("amb", on: true, why: nil, player: true, now: 1006) == .pause, "key: then it stops when it comes")
    expect(pause(1006) == "amb", "key: as any pause")
    // Play while it is still stopping
    expect(k.play(now: 1006.1) == [], "key: first it stops")
    expect(k.heard("amb", on: false, why: "key", player: true, now: 1006.2) == .play && k.play(now: 1006.2) == ["amb"],
           "key: then it starts")
    // Play that isn't heard: the next one may find the plugin waiting, so it is quietened first
    k.expire(now: 1006.2 + RigNowPlaying.startWait)
    expect(k.show == .paused("amb") && k.unsure && k.look != nil, "key: Play again")
    expect(k.play(now: 1100) == ["amb"], "key: and again")
    // PANIC after the key's pause: Play doesn't bring it back
    k.expire(now: 1200)
    _ = k.heard("amb", on: false, why: "panic", player: true, now: 1201)
    expect(k.show == .off && !k.unsure, "key: PANIC gives it up")
    // the page didn't take it; the plugin is disabled
    _ = k.heard("amb", on: true, why: nil, player: true, now: 1300)
    _ = pause(1301)
    k.failed("amb", pause: k.pauses)
    expect(k.show == .playing("amb") && k.look == nil, "key: it still plays and says so")
    _ = pause(1302)
    k.ended("amb")
    expect(k.show == .off && k.stopping.isEmpty, "key: its run ended")
    // two at once: both stop, the one that started last is shown
    _ = k.heard("a", on: true, why: nil, player: true, now: 1400)
    _ = k.heard("b", on: true, why: nil, player: true, now: 1401)
    expect(k.show == .playing("b") && pause(1402) == "b a", "key: all plugins' music")
}

/// PAUSEKEY 2: one order of messages per test. `+` it sounds, `-` it is silent (its reason), `P` a press at that time.
private struct Orders {
    var k = RigNowPlaying()
    var t: TimeInterval = 1000
    /// What the shell was asked to do: pause (`~`: it only waits, it is told), play, or `!`: the key found nothing.
    var did: [String] = []

    init(playing: Bool = true) {
        if playing { on() }
    }
    /// As RigPluginNowPlaying.heard and .press do.
    mutating func on(_ why: String? = nil) { next(k.heard("amb", on: true, why: why, player: true, now: t)) }
    mutating func off(_ why: String?) { next(k.heard("amb", on: false, why: why, player: true, now: t)) }
    private mutating func next(_ n: RigNowPlaying.Next) {
        switch n {
        case .nothing: break
        case .pause: pause()
        case .play: play()
        }
    }
    private mutating func pause() {
        for x in k.pause(now: t) {
            did.append(x.waits ? "pause~" : "pause")
            if x.waits { off("key") }
        }
    }
    private mutating func play() {
        let unsure = k.unsure
        if !k.play(now: t).isEmpty { did.append(unsure || k.unsure ? "rest play" : "play") }
    }
    mutating func press(after: TimeInterval = 0.05) {
        t += after
        switch k.show {
        case .off: did.append("!")
        case .playing: pause()
        case .paused: play()
        }
    }
    var held: Bool { k.show == .paused("amb") }
    var plays: Bool { k.show == .playing("amb") }
}

func testNowPlayingOrders() {
    // the ends of one pause, in every order; the press after them starts it
    let ends: [(String, (inout Orders) -> Void)] = [
        ("notes, then recordings (or the other way round)", { $0.on("key"); $0.off("key") }),
        ("notes only, or recordings only", { $0.off("key") }),
        ("the plugin tidies up between them", { $0.on("key"); $0.off(nil); $0.off("key") }),
        ("the plugin tidies up before both", { $0.off(nil); $0.off("key"); $0.off("key") }),
        ("the plugin tidies up after both", { $0.on("key"); $0.off("key"); $0.off(nil); $0.off(nil) }),
    ]
    for (what, end) in ends {
        var o = Orders()
        o.press()
        end(&o)
        expect(o.held, "key orders: \(what): paused, and the key is Rig's")
        o.press()
        expect(o.did == ["pause", "play"], "key orders: \(what): the next press starts it (\(o.did))")
        o.on()
        expect(o.plays && o.k.held.isEmpty, "key orders: \(what): it plays")
    }
    // the end of the pause before comes late: while Play is on its way, or once it plays again
    var o = Orders()
    o.press(); o.off(nil); o.press(); o.off("key")
    expect(o.plays, "key orders: a late end while Play is on its way changes nothing")
    o.on("key")
    expect(o.k.starting, "key orders: nor with a recording of before that still sounds")
    o.on(); o.press()
    expect(o.did == ["pause", "play", "pause"], "key orders: then the key pauses it (\(o.did))")
    // a recording (or a session) asked for before the pause begins after it: it is stopped too, and the key stays
    for (what, end) in [("the plugin stops it itself", nil), ("Rig stops it", "key")] as [(String, String?)] {
        o = Orders()
        o.press(); o.off("key")
        o.t += 0.1
        o.on()
        expect(o.held && o.did == ["pause", "pause"], "key orders: begun before the pause, heard after it: paused all the same (\(what))")
        o.off(end); o.off("key")
        expect(o.held, "key orders: and the key is still Rig's (\(what))")
        o.press(); o.on()
        expect(o.plays && o.did == ["pause", "pause", "play"], "key orders: and starts it (\(what), \(o.did))")
    }
    // as it was seen in 2.14.3, about once in 150 pauses: one pause, its two ends, 71 ms later something for 1 ms (a session or a
    // recording, it makes no difference here), and whether Rig's second fade is answered or found nothing any more
    for answered in [true, false] {
        o = Orders()
        o.press(); o.t += 0.004; o.on("key"); o.off("key")
        o.t += 0.071; o.on(nil)
        expect(o.held, "key orders: heard again 71 ms after one pause: still paused")
        o.t += 0.001; o.off(nil)
        if answered { o.off("key") }
        expect(o.held && o.k.stopping.isEmpty && o.k.look != nil, "key orders: silent 1 ms later: paused, and the key is Rig's")
        var one = o
        one.press(after: 9); one.on()
        expect(one.plays && one.did.last == "play", "key orders: a press 9 s later starts it (\(one.did))")
        for _ in 0..<9 { o.press(after: 0.27) }
        expect(o.plays && !o.did.contains("!") && o.did.filter { $0 == "play" }.count == 1,
               "key orders: nine quick ones: each is heard, it is started once (\(o.did))")
    }
    // the same recording while Play is on its way: it comes and goes, and then the music starts
    o = Orders()
    o.press(); o.off("key"); o.press(); o.on(); o.off(nil)
    expect(o.plays, "key orders: something old came and went: Play is still on its way")
    o.press()
    expect(o.held, "key orders: a press then means pause")
    o.on()
    expect(o.held && o.did == ["pause", "play", "pause"], "key orders: and it is stopped when it comes (\(o.did))")
    // presses faster than the plugin: only the last one counts, and nothing is pressed twice
    o = Orders()
    o.press(); o.press()
    expect(o.plays, "key orders: Play while it stops: Play is on its way")
    o.press()
    expect(o.held, "key orders: and the third press is a pause again")
    o.on("key"); o.off("key")
    expect(o.held && o.did == ["pause"], "key orders: it stays quiet (\(o.did))")
    o = Orders()
    o.press(); o.off("key"); o.press(); o.press(); o.press()
    expect(o.plays && o.did == ["pause", "play"], "key orders: Play, Pause, Play before it is heard: started once (\(o.did))")
    o.on()
    expect(o.plays && o.did == ["pause", "play"], "key orders: and it plays")
    // any number of presses, the messages as slow as they like: an even number plays, an odd one is quiet, never nothing
    for n in 1...10 {
        for slow in 0...3 {
            o = Orders()
            var plugin = true // what the plugin does, some presses behind
            var asked: [(at: Int, on: Bool)] = []
            var seen = 0
            func take(_ i: Int) {
                while o.did.count > seen {
                    asked.append((i + slow, o.did[seen].hasSuffix("play")))
                    seen += 1
                }
                while let a = asked.first, a.at <= i {
                    asked.removeFirst()
                    if a.on == plugin { continue }
                    plugin = a.on
                    if a.on { o.on(); o.on() } else { o.on("key"); o.off(nil); o.off("key") }
                }
            }
            for i in 0..<n { o.press(); take(i) }
            for i in n..<(n + 40) { take(i) }
            expect(!o.did.contains("!"), "key orders: \(n) presses, \(slow) behind: the key always finds it (\(o.did))")
            expect(n % 2 == 0 ? o.plays && plugin : o.held && !plugin, "key orders: \(n) presses, \(slow) behind: as the last one says")
        }
    }
    // the player's note (or a restart of the audio) was first: the plugin would come back by itself, so it is told
    for why in ["player", "audio", "page"] {
        o = Orders()
        o.press(); o.on(why); o.off("key")
        expect(o.held && o.did == ["pause", "pause~"], "key orders: \(why) came first: it is told to stay quiet (\(o.did))")
        o.press()
        expect(o.did.last == "play", "key orders: \(why) came first: Play starts it")
        o = Orders()
        o.press(); o.press(); o.off(why)
        expect(o.did == ["pause", "rest play"] && o.plays, "key orders: \(why) and Play meanwhile: told, then started (\(o.did))")
    }
    // by hand: Stop, PANIC and Fade out give the key back at once, at any moment
    for why in ["panic", "fade"] {
        let moments: [(String, (inout Orders) -> Void)] = [
            ("while it plays", { _ in }),
            ("while the key's pause is on its way", { $0.press() }),
            ("between its two ends", { $0.press(); $0.on("key") }),
            ("while it is paused", { $0.press(); $0.off("key") }),
            ("while Play is on its way", { $0.press(); $0.off("key"); $0.press() }),
            ("just after Play was heard", { $0.press(); $0.off("key"); $0.press(); $0.on() }),
        ]
        for (when, before) in moments {
            o = Orders()
            before(&o)
            o.off(why)
            expect(o.k.show == .off && o.k.look == nil, "key orders: \(why) by hand \(when): given up")
            o.off("key"); o.off(nil)
            expect(o.k.show == .off, "key orders: \(why) by hand \(when): for good")
        }
        o = Orders()
        o.press(); o.on(why); o.off(why)
        expect(o.k.show == .off, "key orders: \(why) by hand, notes and recordings: given up")
    }
    // the user starts it himself right after the key's pause, and stops it again
    o = Orders()
    o.press(); o.off("key"); o.k.touched("amb"); o.on()
    expect(o.plays && o.did == ["pause"], "key orders: Start by hand right after the pause: it plays")
    o.off(nil)
    expect(o.k.show == .off, "key orders: Stop by hand: given up at once")
    o = Orders()
    o.press(); o.off("key"); o.press(); o.on(); o.k.touched("amb"); o.off(nil)
    expect(o.k.show == .off, "key orders: Stop by hand right after the key's Play: given up at once")
    // much later the plugin starts by itself: that is a start
    o = Orders()
    o.press(); o.off("key"); o.t += RigNowPlaying.late; o.on()
    expect(o.plays && o.did == ["pause"], "key orders: a start of its own later on: it plays")
    // an answer to the pause before the last one, and one that never comes
    o = Orders()
    o.press()
    let old = o.k.pauses
    o.off("key"); o.press(); o.on(); o.press()
    o.k.failed("amb", pause: old)
    expect(o.held, "key orders: a late answer to an earlier pause changes nothing")
    o.press(after: RigNowPlaying.stuck)
    expect(o.did.last == "play", "key orders: no end ever came: Play works all the same (\(o.did))")
}

private func png(_ w: Int, _ h: Int, type: UTType = .png) -> Data {
    let c = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    c.setFillColor(CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1))
    c.fill(CGRect(x: 0, y: 0, width: w, height: h))
    let d = NSMutableData()
    let to = CGImageDestinationCreateWithData(d, type.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(to, c.makeImage()!, nil)
    CGImageDestinationFinalize(to)
    return d as Data
}

func testPluginPicture() {
    let i = RigPluginIcon.image(png(1024, 1024))
    expect(i?.width == RigPluginIcon.side && i?.height == RigPluginIcon.side, "icon.png: drawn once, at its size")
    expect(RigPluginIcon.image(png(128, 128)) != nil, "icon.png: from 128")
    for (why, d) in [("not square", png(512, 400)), ("too small", png(64, 64)), ("too large", png(2050, 2050)),
                     ("no PNG", png(512, 512, type: .jpeg)), ("half a file", png(512, 512).prefix(60)),
                     ("empty", Data()), ("too many bytes", png(512, 512) + Data(count: RigPluginIcon.maxBytes))] {
        expect(RigPluginIcon.image(d) == nil, "icon.png: \(why): the plain picture")
    }
    expect(RigPluginIcon.plain()?.width == RigPluginIcon.side, "the plain picture")
}
