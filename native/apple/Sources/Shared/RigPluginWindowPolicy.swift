// WINDOW (Rig 2.3, plugin API 1.2, D70): the rules of a plugin's own window, with no AppKit or WebKit in them, so
// tools/plugins/swift-unit.sh runs each one (tests/plugins/window.swift). RigPluginWindows.swift is the window itself.
//
//   RigPluginWindowSpec    the manifest's `window` block, its sizes clamped
//   RigPluginWindowPlace   where a window opens: the remembered frame, brought back onto a screen that is there now
//   RigPluginWindowQueue   how much may wait for one side to take it
//   RigPluginWindowInbox   the window page's messages: size, rate, queue, JSON; what passes is one event's text
#if os(macOS)
import CoreGraphics
import Foundation

/// The manifest's `window` (sizes in points, of the page).
struct RigPluginWindowSpec: Equatable {
    static let least = CGSize(width: 320, height: 240)
    static let most = CGSize(width: 1600, height: 1200)

    let entry: String
    let title: String
    let size: CGSize
    let minSize: CGSize

    /// Clamped, not refused: `size` to 320x240 .. 1600x1200, the least size to 320x240 .. `size`.
    init(entry: String, title: String, width: Double, height: Double, minWidth: Double?, minHeight: Double?) {
        func clamp(_ v: Double, _ lo: CGFloat, _ hi: CGFloat) -> CGFloat {
            v.isFinite ? min(max(CGFloat(v).rounded(), lo), hi) : lo
        }
        self.entry = entry
        self.title = title
        size = CGSize(width: clamp(width, Self.least.width, Self.most.width),
                      height: clamp(height, Self.least.height, Self.most.height))
        minSize = CGSize(width: clamp(minWidth ?? 0, Self.least.width, size.width),
                         height: clamp(minHeight ?? 0, Self.least.height, size.height))
    }

    /// The window's title: always Rig's words around the plugin's name, never the page's own <title>.
    static func title(name: String) -> String { "\(RigPluginText.display(name, max: RigPluginText.nameMax)) (plugin)" }
}

enum RigPluginWindowPlace {
    /// The frame to open at. `saved`: the frame it had last, in screen points; `size`: the default frame's;
    /// `screens`: each screen's visible frame, the one Rig's window is on first. A saved frame goes to the screen it
    /// overlaps most (none: that screen is gone, so the first one, centred); it is then no larger than the screen, no
    /// smaller than `least` (while that fits), and wholly on it, title bar included.
    static func frame(saved: CGRect?, size: CGSize, least: CGSize, screens: [CGRect]) -> CGRect {
        guard let first = screens.first else { return CGRect(origin: .zero, size: size) }
        func area(_ r: CGRect) -> CGFloat { r.isNull ? 0 : r.width * r.height }
        var want = CGRect(origin: .zero, size: size)
        var screen = first
        var centre = true
        if let s = saved, [s.minX, s.minY, s.width, s.height].allSatisfy(\.isFinite), s.width > 0, s.height > 0 {
            want = s
            if let best = screens.max(by: { area($0.intersection(s)) < area($1.intersection(s)) }),
               area(best.intersection(s)) > 0 {
                screen = best
                centre = false
            }
        }
        let w = min(max(want.width, least.width), screen.width), h = min(max(want.height, least.height), screen.height)
        if centre {
            return CGRect(x: (screen.midX - w / 2).rounded(), y: (screen.midY - h / 2).rounded(), width: w, height: h)
        }
        return CGRect(x: min(max(want.minX, screen.minX), screen.maxX - w),
                      y: min(max(want.minY, screen.minY), screen.maxY - h), width: w, height: h)
    }
}

/// Messages handed on and not taken yet: past either bound the next one isn't accepted (a hung page can't grow the
/// app's memory).
struct RigPluginWindowQueue {
    static let maxMessages = 120
    static let maxBytes = 4 << 20
    private(set) var messages = 0
    private(set) var bytes = 0

    mutating func add(_ n: Int) -> Bool {
        guard messages < Self.maxMessages, bytes + n <= Self.maxBytes else { return false }
        messages += 1
        bytes += n
        return true
    }

    mutating func taken(_ n: Int) {
        messages = max(0, messages - 1)
        bytes = max(0, bytes - n)
    }
}

/// The window page's messages, on their way to the plugin's main page. The window's own channel script limits them
/// first, in the page's process; this is the authority.
struct RigPluginWindowInbox {
    private var bucket: RigTokenBucket
    private(set) var queue = RigPluginWindowQueue()
    private(set) var dropped = 0
    let maxBytes: Int

    init(limits: RigPluginLimits) {
        bucket = RigTokenBucket(rate: limits.windowSendRate, burst: limits.windowSendBurst)
        maxBytes = limits.maxMessageBytes
    }

    /// The text to check (`event`) and pass on, or nil: not a string, over the size, the rate or the queue.
    mutating func take(_ s: Any?, now: TimeInterval) -> String? {
        guard let t = s as? String, !t.isEmpty, t.utf8.count + Self.wrap <= maxBytes, bucket.take(now),
              queue.add(t.utf8.count) else {
            dropped += 1
            return nil
        }
        return t
    }

    mutating func taken(_ bytes: Int) { queue.taken(bytes) }

    private static let head = #"{"v":1,"t":"event","name":"window.message","data":{"data":"#
    private static let tail = "}}"
    static let wrap = head.utf8.count + tail.utf8.count

    /// The event's text around `json`, or nil when it isn't one JSON value (so it can't close the object and add
    /// fields of its own). Off the main thread.
    static func event(_ json: String) -> String? {
        guard (try? JSONSerialization.jsonObject(with: Data(json.utf8), options: [.fragmentsAllowed])) != nil else {
            return nil
        }
        return head + json + tail
    }
}

/// What a page of the window's kind must not have: its channel's `up` frame says what is there before any of the
/// plugin's code runs. Unlike the plugin's hidden page, this one gets clicks and keys, so what WebKit allows on a
/// user's gesture must be off too: sound (PANIC couldn't stop it), the clipboard, the share sheet.
enum RigPluginWindowSandbox {
    static let features = ["rtc", "wt", "md", "sp", "ac", "cb", "sh"]

    /// The names of the features that are there and must not be ([]: the page may run).
    static func open(_ up: [String: Any], speechGated: Bool) -> [String] {
        features.filter { k in
            let v = up[k] as? String ?? "?"
            return v != "undefined" && !(k == "sp" && v == "present" && speechGated)
        }
    }
}
#endif
