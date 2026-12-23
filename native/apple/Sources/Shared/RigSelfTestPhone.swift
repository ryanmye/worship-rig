// PHONECARD (Rig 2.7, D92): the self-test's hold for a real phone page. With RIG_PHONECARD_DIR=<a plugin's folder> the
// self-test runs this instead of its other plugin rows: the plugin installed in the temporary store and started, both
// remotes on, the address and code on stderr ("phonecard: http://127.0.0.1:8450/#p=123456"), then RIG_PHONECARD_SECS
// (60 at most) for a page to do the rest, against the real app: its server, its plugin, its core (null output, so
// nothing is heard). It ends early once the file RIG_PHONECARD_DONE exists.
//
//   plugins-phone  passes when a phone opened the plugin's card, a press or a value from it reached the plugin, and the
//                  plugin opened no window by it. Not run without the folder.
#if os(macOS)
import Foundation

final class RigSelfTestPhone {
    static let row = "plugins-phone"
    static var dir: String? {
        ProcessInfo.processInfo.environment["RIG_PHONECARD_DIR"].flatMap { $0.isEmpty ? nil : $0 }
    }
    private let host: RigHost
    private let report: RigSelfTestReport
    private let plugins: RigPlugins
    private let allow: (String) -> Void

    init(host: RigHost, report: RigSelfTestReport, plugins: RigPlugins, allow: @escaping (String) -> Void) {
        self.host = host
        self.report = report
        self.plugins = plugins
        self.allow = allow
    }

    func run(_ done: @escaping () -> Void) {
        let env = ProcessInfo.processInfo.environment
        let t = Date()
        let end = t.addingTimeInterval(min(60, Double(env["RIG_PHONECARD_SECS"] ?? "") ?? 40))
        plugins.install(from: URL(fileURLWithPath: Self.dir ?? "")) { [self] r in
            guard case .success(let p) = r else {
                report.check(Self.row, false, "not run: the plugin did not install: \(r)")
                return done()
            }
            let id = p.id
            allow(id)
            plugins.setEnabled(id, true)
            let why = plugins.start(id, user: true)
            host.bus.screenLockChanged(false)
            _ = host.bus.setV2ForTest(true)
            guard why == nil, let port = host.bus.startForTest() else {
                report.check(Self.row, false, "not run: start \(why ?? "ok"), or no port")
                return done()
            }
            let code = (host.bus.info() as? [String: Any])?["code"] as? String ?? ""
            FileHandle.standardError.write(Data("phonecard: http://127.0.0.1:\(port)/#p=\(code)\n".utf8))
            hold(end, env["RIG_PHONECARD_DONE"]) { [self] in
                let s = host.pluginPanels?.stats ?? [:]
                let windows = host.pluginWindows?.windows.count ?? 0
                report.set("phonecard", ["stats": s, "windows": windows, "cards": host.pluginPanels?.phonesJSON() ?? "",
                                         "logs": Array((plugins.runner(id)?.logs ?? []).suffix(20))])
                host.bus.setEnabled(false)
                _ = host.bus.setV2ForTest(false)
                report.check(Self.row, (s["phone"] ?? 0) > 0 && windows == 0, ms: Date().timeIntervalSince(t) * 1000,
                             "\(s["phone"] ?? 0) phone messages, \(s["phones"] ?? 0) cards sent, \(windows) windows")
                done()
            }
        }
    }

    private func hold(_ end: Date, _ file: String?, _ next: @escaping () -> Void) {
        if Date() >= end || file.map({ FileManager.default.fileExists(atPath: $0) }) == true { return next() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [self] in hold(end, file, next) }
    }
}
#endif
