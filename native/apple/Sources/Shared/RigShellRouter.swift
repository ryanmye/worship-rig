// window.rig in the native shell (lane N0): the injected JS files and the one message handler behind them. UNBUILT on
// Linux (compiled only by CI mac-check).
//
//   app/js/native-shell/NN-*.js  --RigShellScripts (name order, after one config line)--> WKUserScript, document start
//   page: __rigShell.call(m, args) --webkit.messageHandlers.rigShell {m, ...}--> RigShellRouter --> the feature for m
//
// Each feature of window.rig is one JS file (its members, over __rigShell.call) plus one RigShellFeature here that
// answers its methods (`RigLibrary`: backupNow / latestBackup; `RigInfo`: getInfo). A later lane adds a file and a
// feature and registers it in RigHost; nothing else changes. The JS is tested on Linux against a fake handler
// (test/unit/native-shell); keep the Swift side to argument checks and native calls.
import Foundation
import WebKit

/// One feature of window.rig: the `{m}` methods it answers. Called on the main thread; `reply` must be called once,
/// on the main thread, with a property-list value (dictionary, array, string, number, NSNull) or an error string.
protocol RigShellFeature: AnyObject {
    var methods: [String] { get }
    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void)
}

/// The `rigShell` WKScriptMessageHandlerWithReply: dispatches `{m}` to the feature that registered it.
final class RigShellRouter: NSObject, WKScriptMessageHandlerWithReply {
    private var table: [String: RigShellFeature] = [:]

    /// A method name belongs to one feature (test/unit/native-shell checks the declared names are unique).
    func register(_ feature: RigShellFeature) {
        for m in feature.methods {
            if table[m] != nil { NSLog("rig shell: method %@ registered twice; the first one wins", m) }
            if table[m] == nil { table[m] = feature }
        }
    }

    /// n8-skeptic S1: the message handler is exposed to every frame of the page world, but window.rig is injected
    /// into the main frame only (forMainFrameOnly), and the only main-frame document that calls it is rig://app. A
    /// subframe (blob: / data: / about:blank) or another main-frame document (the crash page) gets nothing: the same
    /// check as the popover's RigMiniRouter (n7-skeptic N9), for every method.
    static func allowed(_ frame: WKFrameInfo) -> Bool {
        guard frame.isMainFrame else { return false }
        let origin: WKSecurityOrigin = frame.securityOrigin
        return origin.protocol == RigSchemeHandler.scheme && origin.host == RigSchemeHandler.host
    }

    func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard Self.allowed(message.frameInfo) else { return replyHandler(nil, "not allowed") }
        guard let body = message.body as? [String: Any], let m = body["m"] as? String else {
            return replyHandler(nil, "bad message")
        }
        guard let feature = table[m] else { return replyHandler(["error": "unknown method \(m)"], nil) }
        feature.handle(m, body, reply: replyHandler)
    }
}

/// The document-start script: `window.__rigShellConfig = {...};` then every app/js/native-shell/*.js in name order.
enum RigShellScripts {
    static let dirName = "js/native-shell"
    static let separator = "\n;\n"

    static func documentStart(appDir: URL, config: [String: Any]) -> String {
        let cfg = (try? JSONSerialization.data(withJSONObject: config, options: [.sortedKeys]))
            .map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        return (["window.__rigShellConfig = \(cfg);"] + files(appDir: appDir, dirName: dirName))
            .joined(separator: separator)
    }

    /// Every `*.js` of `appDir/dirName` in name order, each after a `// name` line. Lane N7: the menu-bar popover
    /// gets only its own folder this way (RigMenuBar, "js/native-mini"), with no config line.
    static func files(appDir: URL, dirName: String) -> [String] {
        let dir = appDir.appendingPathComponent(dirName, isDirectory: true)
        let names = ((try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [])
            .filter { $0.hasSuffix(".js") }.sorted()
        if names.isEmpty { NSLog("rig shell: no scripts in %@ (window.rig will be missing)", dir.path) }
        var parts: [String] = []
        for n in names {
            guard let s = try? String(contentsOf: dir.appendingPathComponent(n), encoding: .utf8) else {
                NSLog("rig shell: cannot read %@", n)
                continue
            }
            parts.append("// \(n)\n\(s)")
        }
        return parts
    }
}

/// window.rig.getInfo (Settings › About, the D11 pad check, the self-test's `shell` step): the 1.x shape (main.js
/// 'rig:getInfo') without `electron`. The rig://app origin never changes, so port 0 and no other library (M5).
/// padsRoot (lane N4): the folder RigPads hands the core, or null. userSamplesDir (lane N2): the Mac's My Samples home, as
/// 1.x; null on the iPad on purpose, so Settings › My Samples reads the folder from /api/user-samples, which gives
/// the Files name, not the container path (n1-skeptic O3); userSampleRoots are RigPaths' (n0-skeptic).
final class RigInfo: RigShellFeature {
    let methods: [String] = ["getInfo"]
    /// The pad folder in use (RigPads.root), set by RigHost; nil = none.
    var padsRoot: () -> String? = { nil }

    func handle(_ m: String, _ body: [String: Any], reply: @escaping (Any?, String?) -> Void) {
        var i = Self.info()
        if let p = padsRoot() { i["padsRoot"] = p }
        reply(i, nil)
    }

    static var userSamplesDir: Any {
        #if os(macOS)
        return RigPaths.userSamplesHome.path
        #else
        if RigPaths.userSamplesShownName == nil { return RigPaths.userSamplesHome.path }
        return NSNull()
        #endif
    }

    static func info() -> [String: Any] {
        let d = Bundle.main.infoDictionary ?? [:]
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        #if os(macOS)
        let userData = base.appendingPathComponent(RigPaths.supportDirName, isDirectory: true)
        #else
        let userData = base
        #endif
        return [
            "version": (d["CFBundleShortVersionString"] as? String) ?? "?",
            "build": (d["CFBundleVersion"] as? String) ?? "?",
            "shell": "native",
            "platform": RigHost.platformName,
            "os": ProcessInfo.processInfo.operatingSystemVersionString,
            "userData": userData.path,
            "port": 0,
            "portChanged": false,
            "otherLibrary": NSNull(),
            "padsRoot": NSNull(),
            "userSamplesDir": RigInfo.userSamplesDir,
            "userSampleRoots": RigPaths.userSampleRoots.map { $0.path },
            "recordingsDir": RigPaths.recordingsDir.path,
            "backupsDir": RigPaths.backupsDir.path,
            "licenses": licenseFiles(),
        ]
    }

    /// LIC-F1: the files of the bundle's Licenses folder (project.yml build/Licenses: LICENSE, LICENSES.md and the
    /// shipped third-party licence texts), relative paths, sorted; Settings › About names the folder. [] if absent.
    static func licenseFiles() -> [String] {
        guard let dir = Bundle.main.resourceURL?.appendingPathComponent("Licenses", isDirectory: true).path,
              let subs = FileManager.default.subpaths(atPath: dir) else { return [] }
        return subs.filter { p in
            var isDir: ObjCBool = false
            return FileManager.default.fileExists(atPath: dir + "/" + p, isDirectory: &isDir) && !isDir.boolValue
        }.sorted()
    }
}
