// Lane PLCI: why a plugin's WebContent process ended, in words a CI log can use. Pure (Foundation only), so
// tools/plugins/swift-unit.sh tests it with the rest of the plugin host's pure Swift; RigPluginRunner and the
// self-test (RigSelfTestPlugins) wire it to WebKit and to ~/Library/Logs/DiagnosticReports.
//
// Why: on the macos-15 runner (run 47080291330) every plugin page's process ended three times in about a second and
// the log said only "its web content process ended". Nothing said whether it crashed, was killed by WebKit for an
// invalid IPC message, or ran out of memory, nor how far the page got. Now the runner records WebKit's termination
// reason (the delegate SPI `_webView:webContentProcessDidTerminateWithReason:`), how long after the start it came,
// whether the page had committed, and what the scheme handler served; the self-test appends a summary of any fresh
// WebContent crash report.
#if os(macOS)
import Foundation

/// One end of a plugin's WebContent process, as the runner saw it.
struct RigPluginExit {
    /// `_WKProcessTerminationReason` (WKNavigationDelegatePrivate.h; nil when only the public delegate method ran).
    var reason: Int?
    /// Seconds from the view's creation.
    var after: TimeInterval
    /// The page had committed (the runner had its pid).
    var committed: Bool
    /// What the scheme handler answered for this view, in order ("/main.js 200").
    var served: [String]

    /// WebKit's `_WKProcessTerminationReason` in words. The numbers are WebKit's (safari-7625.2.8.18-branch,
    /// NavigationState.mm `wkProcessTerminationReason`): 2 also covers a process swap and an idle exit; 3 also covers
    /// a process WebKit found unresponsive and one the UI, network or GPU process ended for an invalid IPC message
    /// (`MESSAGE_CHECK`, `EnabledBy=` a preference that is off), which leave no crash report.
    static func reasonName(_ raw: Int?) -> String {
        switch raw {
        case nil: return "no reason given"
        case 0?: return "over its memory limit"
        case 1?: return "over its CPU limit"
        case 2?: return "ended by the app or WebKit"
        case 3?: return "crash (or killed by WebKit: an invalid IPC message, unresponsive)"
        case 4?: return "the shared-process crash limit"
        case let n?: return "reason \(n)"
        }
    }

    /// "crash (…), 0.31 s after its start, before its page committed; served / 200, /main.js 200"
    var text: String {
        // plain statements, no `+` chains of ternaries: Xcode 16.4 gives up on those (lane PLCI, run 47086508764)
        let s: Double = (after * 100).rounded() / 100
        let when: String = committed ? "after" : "before"
        var t: String = "\(Self.reasonName(reason)), \(s) s after its start, \(when) its page committed"
        let shown: [String] = Array(served.prefix(6))
        if shown.isEmpty {
            t += "; nothing served"
        } else {
            t += "; served " + shown.joined(separator: ", ")
        }
        if served.count > shown.count { t += " and \(served.count - shown.count) more" }
        return t
    }
}

/// A crash report (.ips) cut to what a CI log needs: the exception, the termination, WebKit's application-specific
/// text (a RELEASE_ASSERT's message) and the crashing thread's frames.
enum RigCrashReport {
    static let webContentPrefix = "com.apple.WebKit.WebContent"

    /// A WebContent process's report file (`com.apple.WebKit.WebContent-2026-12-03-095700.ips`, a simulated crash's
    /// `ExcUserFault_com.apple.WebKit.WebContent-….ips`; `.crash` before macOS 12).
    static func isWebContent(_ fileName: String) -> Bool {
        fileName.contains(webContentPrefix) && (fileName.hasSuffix(".ips") || fileName.hasSuffix(".crash"))
    }

    /// At most `maxLines` lines. An .ips is a one-line JSON header, then the report as JSON; anything else (or an
    /// .ips that does not parse) gives its first `maxLines` lines as they are.
    static func summary(_ text: String, maxLines: Int = 40) -> [String] {
        let raw = text.split(separator: "\n", omittingEmptySubsequences: false).prefix(maxLines).map(String.init)
        guard let nl = text.firstIndex(of: "\n") else { return raw }
        let header = (try? JSONSerialization.jsonObject(with: Data(text[..<nl].utf8))) as? [String: Any]
        guard let body = (try? JSONSerialization.jsonObject(with: Data(text[text.index(after: nl)...].utf8)))
                as? [String: Any] else { return raw }
        var out: [String] = []
        func add(_ s: String) { if out.count < maxLines { out.append(s) } }
        let proc: String = (body["procName"] as? String) ?? (header?["app_name"] as? String) ?? "?"
        var first = "process \(proc)"
        if let pid = body["pid"] as? Int { first += " pid \(pid)" }
        if let os = header?["os_version"] as? String { first += ", \(os)" }
        if let parent = body["parentProc"] as? String { first += ", parent \(parent)" }
        add(first)
        if let e = body["exception"] as? [String: Any] {
            let words: [String] = ["type", "signal", "subtype", "codes"].compactMap { (k: String) -> String? in
                e[k] as? String
            }
            add("exception " + words.joined(separator: " "))
        }
        if let t = body["termination"] as? [String: Any] {
            let words: [String] = ["namespace", "indicator"].compactMap { (k: String) -> String? in t[k] as? String }
            var s: String = "termination " + words.joined(separator: " ")
            if let by = t["byProc"] as? String { s += " by \(by)" }
            add(s)
            for r in (t["reasons"] as? [String] ?? []).prefix(4) { add("  reason: \(r)") }
            if let d = t["details"] as? [String] { for r in d.prefix(4) { add("  detail: \(r)") } }
        }
        if let asi = body["asi"] as? [String: Any] {
            for (image, v) in asi.sorted(by: { $0.key < $1.key }) {
                let lines = (v as? [String]) ?? [String(describing: v)]
                for l in lines.prefix(6) { add("asi \(image): \(l)") }
            }
        }
        let images = (body["usedImages"] as? [[String: Any]] ?? []).map { $0["name"] as? String ?? "?" }
        let threads = body["threads"] as? [[String: Any]] ?? []
        var fi: Int? = body["faultingThread"] as? Int
        if fi == nil { fi = threads.firstIndex { (th: [String: Any]) -> Bool in th["triggered"] as? Bool == true } }
        if let fi, fi >= 0, fi < threads.count {
            let th = threads[fi]
            var s = "crashing thread \(fi)"
            let label: String? = (th["queue"] as? String) ?? (th["name"] as? String)
            if let label { s += " (\(label))" }
            add(s + ":")
            for (i, f) in (th["frames"] as? [[String: Any]] ?? []).enumerated() {
                let ii = f["imageIndex"] as? Int ?? -1
                let image = ii >= 0 && ii < images.count ? images[ii] : "?"
                var fr = "  \(i) \(image) "
                if let sym = f["symbol"] as? String {
                    fr += sym
                    if let loc = f["symbolLocation"] as? Int { fr += " + \(loc)" }
                } else if let off = f["imageOffset"] as? Int {
                    fr += "+0x" + String(off, radix: 16)
                }
                add(fr)
            }
        }
        return out.count > 1 ? out : raw
    }
}
#endif
