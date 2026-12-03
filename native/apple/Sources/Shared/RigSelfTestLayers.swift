// Lane PLCI: the self-test's plugin layer probe. UNBUILT on Linux (compiled by mac-check). RigSelfTestPlugins runs it
// only when a plugin page's WebContent process ended before its page committed (the macos-15 runner, run
// 47080291330: every plugin page died three times in a second, while the app's own pages and the escape row's plain
// control view ran). It answers "which sandbox layer kills the process on this WebKit" in one CI run, where nothing
// can be reproduced locally.
//
// Each variant is a hidden WKWebView built the way RigPluginRunner.makeView builds a plugin's (keep the two in step),
// with some layers left out, on a page like a plugin's (the CSP as header and meta, a module entry that posts one
// message through page.js and channel.js). Phase 1: everything; nothing; everything but one layer; nothing but one
// layer. Phase 2, only when the WKPreferences switches alone kill it: each switch on its own. A variant is "alive"
// when its page finished loading and its process was still there a second later, "died" when WebKit said its process
// ended (with WebKit's reason), else "no answer". `up` / `msg`: channel.js's first frame (what the page has) and the
// entry's message arrived.
#if os(macOS)
import Foundation
import WebKit

final class RigSelfTestLayers {
    static let layers = ["harden", "rules", "world", "prefs", "csp"]
    static let probeId = "org.selftest.layers"

    struct Variant {
        let name: String
        let on: Set<String>
        /// For `harden`: only these switches (nil: every one).
        var only: Set<String>?
    }

    private let plugins: RigPlugins
    private let limits: RigPluginLimits
    private let deadline: Date
    private var views: [String: (WKWebView, Probe, Scheme, Handler)] = [:]
    private(set) var results: [String: String] = [:]

    init(plugins: RigPlugins, limits: RigPluginLimits, deadline: Date) {
        self.plugins = plugins
        self.limits = limits
        self.deadline = deadline
    }

    /// Phase 1 (12 views, 6 at a time), then phase 2 if `harden` alone kills it; `done` with one line per variant.
    func run(_ done: @escaping ([String]) -> Void) {
        // named steps, not nested multi-statement closures: Xcode 16.4 (the macos-15 runner) gives up on long ones
        plugins.ruleList(for: Self.probeId) { [weak self] (rules: WKContentRuleList?) in
            self?.phase1(rules, done)
        }
    }

    private func phase1(_ rules: WKContentRuleList?, _ done: @escaping ([String]) -> Void) {
        let all: Set<String> = Set(Self.layers)
        var v: [Variant] = [Variant(name: "all", on: all), Variant(name: "none", on: [])]
        for l in Self.layers {
            v.append(Variant(name: "all-" + l, on: all.subtracting([l])))
            v.append(Variant(name: "only-" + l, on: [l]))
        }
        batches(v, rules) { [weak self] in self?.phase2(rules, done) }
    }

    /// Each switch on its own, only when the switches alone kill the page.
    private func phase2(_ rules: WKContentRuleList?, _ done: @escaping ([String]) -> Void) {
        guard results["only-harden"]?.hasPrefix("died") == true else { return done(lines()) }
        let each: [String] = RigPluginSandbox.setters + RigPluginSandbox.featuresOff.sorted()
        var singles: [Variant] = []
        for k in each { singles.append(Variant(name: "switch " + k, on: ["harden"], only: [k])) }
        batches(singles, rules) { [weak self] in done(self?.lines() ?? []) }
    }

    private func lines() -> [String] {
        var out: [String] = []
        for k in results.keys.sorted() { out.append(k + ": " + (results[k] ?? "")) }
        return out
    }

    private func batches(_ list: [Variant], _ rules: WKContentRuleList?, _ done: @escaping () -> Void) {
        guard !list.isEmpty else { return done() }
        guard deadline.timeIntervalSinceNow > 5 else {
            for v in list { results[v.name] = "not run (budget)" }
            return done()
        }
        let now = Array(list.prefix(6)), rest = Array(list.dropFirst(6))
        var open = now.count
        for v in now {
            start(v, rules) { [self] in
                open -= 1
                if open == 0 { batches(rest, rules, done) }
            }
        }
    }

    private func start(_ v: Variant, _ rules: WKContentRuleList?, _ done: @escaping () -> Void) {
        let conf = WKWebViewConfiguration()
        conf.websiteDataStore = .nonPersistent()
        conf.preferences.inactiveSchedulingPolicy = WKPreferences.InactiveSchedulingPolicy.none
        if v.on.contains("prefs") {
            conf.preferences.javaScriptCanOpenWindowsAutomatically = false
            conf.preferences.isElementFullscreenEnabled = false
            conf.preferences.isFraudulentWebsiteWarningEnabled = false
            conf.mediaTypesRequiringUserActionForPlayback = .all
            conf.allowsAirPlayForMediaPlayback = false
        }
        var note = ""
        if v.on.contains("harden") {
            let missing = RigPluginSandbox.harden(conf.preferences, only: v.only)
            if !missing.isEmpty { note = " (no switch for \(missing.joined(separator: ", ")))" }
        }
        let scheme = Scheme(csp: v.on.contains("csp"))
        conf.setURLSchemeHandler(scheme, forURLScheme: RigPluginRunner.scheme)
        let ucc = WKUserContentController()
        if v.on.contains("rules") {
            guard let rules else {
                results[v.name] = "not run: no rule list"
                return done()
            }
            ucc.add(rules)
        }
        let handler = Handler()
        if v.on.contains("world") {
            ucc.add(handler, contentWorld: RigPluginRunner.world, name: "rigPlugin")
            ucc.addUserScript(WKUserScript(source: plugins.channelScript(limits), injectionTime: .atDocumentStart,
                                           forMainFrameOnly: true, in: RigPluginRunner.world))
            ucc.addUserScript(WKUserScript(source: plugins.pageScript(), injectionTime: .atDocumentStart,
                                           forMainFrameOnly: true, in: .page))
        }
        conf.userContentController = ucc
        let wv = WKWebView(frame: NSRect(x: 0, y: 0, width: 320, height: 240), configuration: conf)
        wv.isInspectable = false
        let t = Date()
        var settled = false
        let probe = Probe()
        let finish: (String) -> Void = { [weak self] (verdict: String) in
            guard let self, !settled else { return }
            settled = true
            let s: Double = (Date().timeIntervalSince(t) * 100).rounded() / 100
            var r: String = "\(verdict) \(s) s\(note)"
            if v.on.contains("world") {
                let up: String = handler.up ?? "none"
                r += "; up \(up), msg \(handler.msgs)"
            }
            let served: String = scheme.served.isEmpty ? "nothing" : scheme.served.joined(separator: ", ")
            r += "; served " + served
            self.results[v.name] = r
            if let (w, _, _, _) = self.views.removeValue(forKey: v.name) {
                w.navigationDelegate = nil
                w.configuration.userContentController.removeAllScriptMessageHandlers()
                w.stopLoading()
            }
            done()
        }
        probe.ended = { (reason: Int?) in finish("died (" + RigPluginExit.reasonName(reason) + ")") }
        probe.finished = { () in
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.0) {
                let pid = RigPluginSandbox.pid(of: wv)
                let alive: Bool = pid > 0 && Darwin.kill(pid, 0) == 0
                finish(alive ? "alive" : "loaded, then its process was gone")
            }
        }
        probe.failed = { (why: String) in finish("load failed: " + why) }
        wv.navigationDelegate = probe
        views[v.name] = (wv, probe, scheme, handler)
        wv.load(URLRequest(url: RigPluginRunner.pageURL(Self.probeId)))
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { finish("no answer") }
    }

    /// The navigation side: load finished, failed, or the process ended (with WebKit's reason when the SPI is there).
    private final class Probe: NSObject, WKNavigationDelegate {
        var ended: ((Int?) -> Void)?
        var finished: (() -> Void)?
        var failed: ((String) -> Void)?

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finished?() }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError e: Error) {
            failed?(e.localizedDescription)
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError e: Error) {
            failed?(e.localizedDescription)
        }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { ended?(nil) }
        @objc(_webView:webContentProcessDidTerminateWithReason:)
        func webContentProcessDidTerminate(_ webView: WKWebView, reason: Int) { ended?(reason) }
    }

    /// channel.js's frames: the first `up` (what the page has) and how many messages came through.
    private final class Handler: NSObject, WKScriptMessageHandler {
        var up: String?
        var msgs = 0
        func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let d = message.body as? [String: Any] else { return }
            if d["k"] as? String == "up", up == nil {
                up = ["rtc", "wt", "md", "sp"].map { "\($0)=\(d[$0] ?? "?")" }.joined(separator: " ")
            } else if d["k"] as? String == "msg" {
                msgs += 1
            }
        }
    }

    /// A plugin-like page: `/` (the CSP as header and meta when `csp`) loading `/main.js`, which posts one message.
    private final class Scheme: NSObject, WKURLSchemeHandler {
        let csp: Bool
        var served: [String] = []
        init(csp: Bool) { self.csp = csp }

        func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
            guard let url = task.request.url else { return }
            let js = url.path == "/main.js"
            let meta = csp ? "<meta http-equiv=\"Content-Security-Policy\" content=\"\(RigPluginRunner.csp)\">" : ""
            let post = "window.webkit.messageHandlers.rigPlugin.postMessage('{\"v\":1,\"t\":\"log\"}');"
            let body = js
                ? "try { \(post) } catch (e) {}\n"
                : "<!doctype html><html><head><meta charset=\"utf-8\">\(meta)<title>plugin</title></head><body>"
                    + "<script type=\"module\" src=\"/main.js\"></script></body></html>"
            var headers = ["Content-Type": js ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8",
                           "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"]
            if csp { headers["Content-Security-Policy"] = RigPluginRunner.csp }
            let r = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)!
            served.append(url.path)
            task.didReceive(r)
            task.didReceive(Data(body.utf8))
            task.didFinish()
        }

        func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
    }
}
#endif
