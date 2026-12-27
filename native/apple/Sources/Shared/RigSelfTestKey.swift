// PAUSEKEY (Rig 2.14.3, D116): the self-test's run with a real plugin and macOS's Now Playing. With
// RIG_PAUSEKEY_DIR=<a plugin's folder> the self-test runs this instead of its other plugin rows: the plugin installed in
// the temporary store and started by the Start button of its card, on the null output (nothing is heard). The key itself
// can't be pressed by a program without a permission; `press` is what macOS calls when it is.
//
//   plugins-key  passes when: it plays and Now Playing has its name and picture; the key: it stops within a second, stays
//                quiet for RIG_PAUSEKEY_REST seconds (6), and Now Playing says paused; the key again: it plays; the player
//                plays, it waits, the key: it stays quiet; eleven quick presses pause it, one more
//                starts it; PANIC: nothing is registered any more.
//                RIG_PAUSEKEY_SHOW seconds: it plays on so long after its start, for a look at Control Center.
#if os(macOS)
import Foundation

final class RigSelfTestKey {
    static let row = "plugins-key"
    static var dir: String? {
        ProcessInfo.processInfo.environment["RIG_PAUSEKEY_DIR"].flatMap { $0.isEmpty ? nil : $0 }
    }
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let allow: (String) -> Void
    private var id = ""
    private var bad: [String] = []
    private var steps: [[String: Any]] = []
    private let t0 = Date()

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, allow: @escaping (String) -> Void) {
        self.host = host
        self.report = report
        self.plugins = plugins
        self.allow = allow
    }

    private static func env(_ k: String, _ d: Double) -> Double {
        ProcessInfo.processInfo.environment[k].flatMap(Double.init) ?? d
    }
    private var key: RigPluginNowPlaying? { host.pluginNowPlaying }
    private var sounds: Bool {
        host.pluginPlay?.playing[id] != nil || host.pluginSounds?.playing[id]?.ids.isEmpty == false
    }

    func run(_ done: @escaping () -> Void) {
        plugins.install(from: URL(fileURLWithPath: Self.dir ?? "")) { [self] r in
            guard case .success(let p) = r else {
                report.check(Self.row, false, "not run: the plugin did not install: \(r)")
                return done()
            }
            id = p.id
            allow(id)
            plugins.setEnabled(id, true)
            if let why = plugins.start(id, user: true) {
                report.check(Self.row, false, "not run: start \(why)")
                return done()
            }
            let finish = { [self] in
                report.set("pauseKey", ["steps": steps, "bad": bad, "stats": key?.stats ?? [:],
                                        "logs": Array((plugins.runner(id)?.logs ?? []).suffix(20))])
                report.check(Self.row, bad.isEmpty, ms: Date().timeIntervalSince(t0) * 1000,
                             bad.isEmpty ? "\(steps.count) steps" : bad.joined(separator: "; "))
                done()
            }
            until("its Start button", 20, { [self] in startButton != nil }) { [self] in
                note("ready")
                if key?.told != nil { bad.append("something is registered before it plays") }
                if RigNowPlayingCenter.loaded { bad.append("MediaPlayer is loaded before a plugin plays") }
                _ = host.pluginPanels?.press(id, startButton ?? "")
                until("it plays", 60, { [self] in sounds && key?.told?.playing == true }) { [self] in
                    note("plays")
                    after(Self.env("RIG_PAUSEKEY_SHOW", 2)) { [self] in firstPause(finish) }
                } or: { finish() }
            } or: { finish() }
        }
    }

    /// The plugin's own Start / Stop button, as its window, the menu bar's card and a phone show it.
    private var pressed: Bool {
        (host.pluginPanels?.items(id) ?? []).first { $0["id"] as? String == startButton }?["pressed"] as? Bool ?? true
    }
    private var startButton: String? { RigPluginPlayer.button(host.pluginPanels?.items(id) ?? []) }

    private func firstPause(_ finish: @escaping () -> Void) {
        note("shown")
        if !(key?.press(.toggle) ?? false) { bad.append("the key found nothing") }
        until("the key stops it", 1, { [self] in !sounds }) { [self] in
            note("paused")
            if key?.told?.playing != false { bad.append("Now Playing doesn't say paused") }
            after(Self.env("RIG_PAUSEKEY_REST", 6)) { [self] in
                note("rested")
                if sounds { bad.append("it came back by itself") }
                host.pluginPanels?.peek(id)
                until("its own button says stopped", 3, { [self] in !pressed }) { [self] in
                    note("button")
                    key?.press(.toggle)
                    until("the key starts it", 60, { [self] in sounds }) { [self] in
                        note("again")
                        quick(11, finish)
                    } or: { finish() }
                } or: { finish() }
            }
        } or: { finish() }
    }

    /// Eleven presses, one every 50 ms, faster than the plugin follows: the last one is a pause. One more, and it plays.
    private func quick(_ left: Int, _ finish: @escaping () -> Void) {
        guard left == 0 else {
            if key?.press(.toggle) != true { bad.append("quick presses: the key found nothing, \(left) to go") }
            return after(0.05) { [self] in quick(left - 1, finish) }
        }
        after(3) { [self] in
            note("quick")
            if sounds || key?.told?.playing != false { bad.append("after quick presses it isn't paused") }
            if key?.press(.toggle) != true { bad.append("after quick presses the key found nothing") }
            until("after quick presses the key starts it", 60, { [self] in sounds }) { [self] in
                // what is still on its way is over by then
                after(3) { [self] in
                    note("quick, again")
                    if !sounds { bad.append("after quick presses it doesn't go on") }
                    playerPlays(finish)
                }
            } or: { finish() }
        }
    }

    /// The player's note, as in the `play` row; then the key while it waits.
    private func playerPlays(_ finish: @escaping () -> Void) {
        host.webView.callAsyncJavaScript(
            "const m = window.__rig.midi; m._inject([0x90, 50, 100]); m._inject([0x80, 50, 0]);",
            arguments: [:], in: nil, in: .page, completionHandler: nil)
        until("it steps back", 5, { [self] in !sounds }) { [self] in
            note("waits")
            if key?.told?.playing != true { bad.append("while it waits there is nothing to pause") }
            key?.press(.toggle)
            after(Self.env("RIG_PAUSEKEY_QUIET", 6)) { [self] in
                note("quiet")
                if sounds || key?.told?.playing != false { bad.append("paused while it waited, it came back") }
                host.library.emitMenu("panic")
                until("PANIC gives the key back", 3, { [self] in key?.told == nil }) { [self] in
                    note("gone")
                    if RigNowPlayingCenter.load_()?.shown != nil { bad.append("Now Playing isn't empty") }
                    finish()
                } or: { finish() }
            }
        } or: { finish() }
    }

    private func note(_ what: String) {
        let info = RigNowPlayingCenter.loaded ? RigNowPlayingCenter.load_()?.shown : nil
        let items = host.pluginPanels?.items(id) ?? []
        steps.append(["step": what, "at": (Date().timeIntervalSince(t0) * 10).rounded() / 10, "sounds": sounds,
                      "nowPlaying": info ?? [:],
                      "card": host.pluginPanels?.phones.plays.list.first { $0.id == id }?.play.rawValue ?? "",
                      "pressed": pressed,
                      "status": items.first { $0["type"] as? String == "status" }?["text"] as? String ?? ""])
    }

    private func after(_ s: Double, _ next: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + s) { next() }
    }

    private func until(_ what: String, _ secs: Double, _ ok: @escaping () -> Bool, _ next: @escaping () -> Void,
                       or: @escaping () -> Void) {
        let end = Date().addingTimeInterval(secs)
        func look() {
            if ok() { return next() }
            if Date() >= end {
                note(what)
                bad.append("\(what): not within \(Int(secs)) s")
                return or()
            }
            after(0.05) { look() }
        }
        look()
    }
}
#endif
