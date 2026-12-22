// FULLER (Rig 2.6, D82): the main page's clock while its window is hidden (macOS). WebKit runs a hidden page's timers
// about once a second; a script from here runs at once. The page asks (rigShell `pageClock` {on}) while it is hidden and
// one of its quick timers waits (app/js/shared/quick-timers.js: a plugin's notes, a scene's glide, ...), and gets
// __rigShell.pageClockTick() every 40 ms until it says stop. Nothing runs here otherwise.
#if os(macOS)
import Foundation
import WebKit

final class RigPageClock: NSObject, RigShellFeature {
    let methods: [String] = ["pageClock"]
    weak var host: RigHost?
    /// The page's play queue ticks this often (plugin-actions.js TICK_MS), the shortest of its quick timers.
    static let every: TimeInterval = 0.04
    private var timer: Timer?
    private var waits = false
    /// For the self-test.
    private(set) var ticks = 0
    private(set) var starts = 0
    var running: Bool { timer != nil }

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        guard let on = body["on"] as? Bool else { return reply(["error": "expected a boolean"], nil) }
        set(on)
        reply(["ok": true], nil)
    }

    /// A new document has asked for nothing yet.
    func pageCommitted() { set(false) }

    private func set(_ on: Bool) {
        guard on != running else { return }
        timer?.invalidate()
        timer = nil
        waits = false
        guard on else { return }
        starts += 1
        let t = Timer(timeInterval: Self.every, repeats: true) { [weak self] _ in self?.tick() }
        t.tolerance = Self.every / 8
        RunLoop.main.add(t, forMode: .common) // also while a menu is open
        timer = t
    }

    private func tick() {
        guard !waits, let wv = host?.webView else { return } // a busy page is sent one at a time
        waits = true
        ticks += 1
        wv.evaluateJavaScript("window.__rigShell && window.__rigShell.pageClockTick && window.__rigShell.pageClockTick(); 0") {
            [weak self] _, _ in self?.waits = false
        }
    }
}
#endif
