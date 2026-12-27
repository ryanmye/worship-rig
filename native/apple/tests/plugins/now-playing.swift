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
    expect(k.heard("amb", on: true, why: "fade", player: true, now: 10) == .nothing && k.show == .paused("amb"),
           "key: its rain still sounds: that isn't playing again")
    _ = k.heard("amb", on: false, why: "fade", player: true, now: 10)
    expect(k.show == .paused("amb") && k.look == 10 + RigNowPlaying.keep, "key: kept for a while")
    expect(k.play(now: 100) == ["amb"] && k.show == .playing("amb") && !k.unsure, "key: Play")
    _ = k.heard("amb", on: true, why: nil, player: true, now: 103)
    expect(k.show == .playing("amb") && k.look == nil && k.held.isEmpty, "key: it plays again, no timer")
    expect(k.play(now: 104) == [], "key: Play while it plays starts nothing")
    // kept no longer than that, and only after the key's own pause
    _ = pause(200)
    _ = k.heard("amb", on: false, why: "fade", player: true, now: 200)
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
    _ = k.heard("amb", on: false, why: "fade", player: true, now: 1002)
    expect(k.show == .paused("amb") && k.play(now: 1003) == ["amb"], "key: quiet, and Play starts it")
    // paused again before it was heard: it is stopped as soon as it is
    expect(pause(1004) == "" && k.show == .paused("amb"), "key: Pause right after Play")
    expect(k.heard("amb", on: true, why: nil, player: true, now: 1006) == .pause, "key: then it stops when it comes")
    expect(pause(1006) == "amb", "key: as any pause")
    // Play while it is still stopping
    expect(k.play(now: 1006.1) == [], "key: first it stops")
    expect(k.heard("amb", on: false, why: "fade", player: true, now: 1006.2) == .play && k.play(now: 1006.2) == ["amb"],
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
    k.failed("amb")
    expect(k.show == .playing("amb") && k.look == nil, "key: it still plays and says so")
    _ = pause(1302)
    k.ended("amb")
    expect(k.show == .off && k.stopping.isEmpty, "key: its run ended")
    // two at once: both stop, the one that started last is shown
    _ = k.heard("a", on: true, why: nil, player: true, now: 1400)
    _ = k.heard("b", on: true, why: nil, player: true, now: 1401)
    expect(k.show == .playing("b") && pause(1402) == "b a", "key: all plugins' music")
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
