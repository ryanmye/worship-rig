// Keep-awake for the native app (lane N5; shared with the remote lane, REMOTE-FULL §4.14). UNBUILT on Linux (compiled
// only by CI mac-check).
//
// Reasons are counted (take / release); each kind of hold is on while any reason that needs it is held:
//   display  the app runs (1.x parity: Electron's powerSaveBlocker 'prevent-display-sleep' for the app's whole life,
//            main.js:2071). macOS: IOPM assertion PreventUserIdleDisplaySleep "Worship Rig" (also keeps the system
//            awake). iPad: UIApplication.isIdleTimerDisabled (the screen does not dim during a set).
//   remote   the browser remote is on (RigBus). macOS: PreventUserIdleSystemSleep "Worship Rig remote": the Mac stays
//            reachable from the phones. Today `display` (held for the app's life) already keeps the system awake, so
//            this adds nothing yet; it is kept as its own reason so the remote stays right if keeping the display
//            awake ever becomes a setting or stops while hidden (n5-skeptic N5). Neither stops a manual screen lock;
//            the trusted remote works through it (D49). The iPad serves no remote, so nothing.
//   menubar  (lane N7) menu-bar mode is on (RigMenuBar). No assertion of its own; it adds .latencyCritical to the
//            activity below while held: the main window is usually hidden then, so the shell's own clock (the bus
//            pump, command relays, the popover's pushes) is what keeps the popover and the hotkeys prompt, and timer
//            coalescing in this process would bunch them. Only while the mode is on (n5-skeptic N5 kept it off for
//            the app's whole life). The WebContent processes are WebKit's: this does not reach their timers (CI:
//            6 of 20 ticks of a hidden page's 100 ms timer even under the self-test's own latencyCritical activity),
//            which is why commands and state go by evaluateJavaScript, not page timers.
//   plugins  (lane PL8) a plugin runs (RigPlugins: a runner starting, running or restarting). No assertion
//            and no activity of its own; with `remote` it holds `page`.
//   page     (lane PL8, macOS; the D39 gate's host fix, PL8-LANE.md "Host fix design") on while `remote` or `plugins`
//            is held. RigHost turns WebKit's visibility-based process suppression off for the main web view while it
//            is on: suppressed, a hidden page's every queued task (MessageChannel, postMessage, timers) waited 100 to
//            200 ms for its slot while script from Swift ran at once (measured, macOS 27), so remote-host's lag
//            governor read an idle page as loaded and refused trusted phones and plugins. The governor is unchanged;
//            the page's DOM timers stay throttled (WebKit's own switch). Not held otherwise (battery).
//   any      ProcessInfo activity [.userInitiated] (it includes idleSystemSleepDisabled): no App Nap timer coalescing
//            while a reason is held (the page's timers and the bus would otherwise drift when the window is hidden,
//            finding 9). Not .latencyCritical: audio runs on its own real-time thread, and 1.x had nothing like it
//            for the app's whole life (n5-skeptic N5); `menubar` adds it.
// A closed lid on battery sleeps anyway [U]. Main thread only (like everything the shell features do).
import Foundation
#if os(macOS)
import IOKit.pwr_mgt
#else
import UIKit
#endif

final class RigPower {
    enum Reason: String, CaseIterable {
        case display
        case remote
        case menubar
        case plugins
    }

    static let shared = RigPower()

    /// The assertion names, as `pmset -g assertions` lists them (MAC_CHECK step 4 item 19).
    static let displayName = "Worship Rig"
    static let remoteName = "Worship Rig remote"

    private var counts: [Reason: Int] = [:]
    #if os(macOS)
    private var displayAssertion: IOPMAssertionID = 0
    private var systemAssertion: IOPMAssertionID = 0
    #endif
    private var activity: NSObjectProtocol?
    /// The options `activity` was begun with (lane N7: `menubar` adds .latencyCritical, which needs a new activity).
    private var activityOptions: ProcessInfo.ActivityOptions?

    /// Hold `r` once more (main thread).
    func take(_ r: Reason) {
        counts[r] = count(r) + 1
        update()
    }

    /// Give back one hold of `r`; extra releases are ignored.
    func release(_ r: Reason) {
        let n = count(r)
        guard n > 0 else { return }
        counts[r] = n - 1
        update()
    }

    func count(_ r: Reason) -> Int { counts[r] ?? 0 }

    /// Lane PL8: the `page` hold's rule (pure; tests/plugins/power.swift).
    static func pageAwake(remote: Int, plugins: Int) -> Bool { remote > 0 || plugins > 0 }

    /// Lane PL8: the `page` hold now (macOS; always false on the iPad, which has no such hold).
    private(set) var pageHeld = false
    /// Lane PL8 (midway review M8): how many times the `page` hold changed since launch (the self-test bounds it).
    private(set) var pageEdges = 0

    /// Lane PL8: told the `page` hold's state once when set, then on each change (RigHost, main thread).
    var onPageAwake: ((Bool) -> Void)? {
        didSet { onPageAwake?(pageHeld) }
    }

    /// iPad: the system clears isIdleTimerDisabled in some transitions [U]; RigApp calls this on didBecomeActive.
    func reassert() { update() }

    private func update() {
        let display = count(.display) > 0
        let system = count(.remote) > 0
        #if os(macOS)
        displayAssertion = Self.hold(display, displayAssertion, type: "PreventUserIdleDisplaySleep",
                                     name: Self.displayName)
        systemAssertion = Self.hold(system, systemAssertion, type: "PreventUserIdleSystemSleep", name: Self.remoteName)
        #else
        UIApplication.shared.isIdleTimerDisabled = display
        #endif
        #if os(macOS)
        let page = Self.pageAwake(remote: count(.remote), plugins: count(.plugins))
        if page != pageHeld {
            pageHeld = page
            pageEdges += 1
            onPageAwake?(page)
        }
        #endif
        let menubar = count(.menubar) > 0
        let any = display || system || menubar
        var want: ProcessInfo.ActivityOptions? = nil
        if any { want = menubar ? [.userInitiated, .latencyCritical] : [.userInitiated] }
        guard want != activityOptions else { return }
        if let a = activity { ProcessInfo.processInfo.endActivity(a) }
        activity = nil
        activityOptions = want
        if let opts = want {
            activity = ProcessInfo.processInfo.beginActivity(options: opts, reason: "Worship Rig is ready to play")
        }
    }

    #if os(macOS)
    /// Create or release one assertion so that it is held exactly when `on`. `type` is the kIOPMAssertionType… value
    /// (written out: the CFSTR macros are not needed then). Returns the id now held (0 = none).
    private static func hold(_ on: Bool, _ id: IOPMAssertionID, type: String, name: String) -> IOPMAssertionID {
        if on && id == 0 {
            var newID: IOPMAssertionID = 0
            let rc = IOPMAssertionCreateWithName(type as CFString, IOPMAssertionLevel(kIOPMAssertionLevelOn),
                                                 name as CFString, &newID)
            if rc != kIOReturnSuccess {
                NSLog("rig power: IOPMAssertionCreateWithName(%@) failed: %d", type, rc)
                return 0
            }
            return newID
        }
        if !on && id != 0 {
            IOPMAssertionRelease(id)
            return 0
        }
        return id
    }

    /// The names of this process's power assertions as the OS reports them (IOPMCopyAssertionsByProcess, what
    /// `pmset -g assertions` prints). Self-test: the display hold is there while the app runs, the remote one only
    /// while the remote is on.
    static func osAssertionNames() -> [String] {
        var raw: Unmanaged<CFDictionary>?
        guard IOPMCopyAssertionsByProcess(&raw) == kIOReturnSuccess, let dict = raw?.takeRetainedValue() else {
            return []
        }
        let me = getpid()
        var names: [String] = []
        for (k, v) in dict as NSDictionary {
            guard let pid = (k as? NSNumber)?.int32Value, pid == me, let list = v as? [Any] else { continue }
            for item in list {
                if let d = item as? [String: Any], let n = d["AssertName"] as? String { names.append(n) }
            }
        }
        return names.sorted()
    }
    #endif

    /// Self-test / diagnostics: the counts and what is held.
    func snapshot() -> [String: Any] {
        var out: [String: Any] = [:]
        for r in Reason.allCases { out[r.rawValue] = count(r) }
        out["activity"] = activity != nil
        out["latencyCritical"] = activityOptions?.contains(.latencyCritical) == true
        out["pageAwake"] = pageHeld
        out["pageEdges"] = pageEdges
        #if os(macOS)
        out["displayAssertion"] = displayAssertion != 0
        out["systemAssertion"] = systemAssertion != 0
        out["os"] = Self.osAssertionNames()
        #else
        out["idleTimerDisabled"] = UIApplication.shared.isIdleTimerDisabled
        #endif
        return out
    }
}
