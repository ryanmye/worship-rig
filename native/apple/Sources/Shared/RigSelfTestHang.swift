// INTEL (D93): what a self-test that stands still was doing. When no row has reported for 60 s (twice in a run at most), or a
// row's own wait ran out, /usr/bin/sample writes the stacks of Rig, of the Audio Units' process and of what the caller names
// into RIG_SELFTEST_OUT (check.sh: its out folder, which the workflows upload). Without that folder nothing is written.
#if os(macOS)
import Foundation

enum RigSelfTestHang {
    /// RIG_SELFTEST_QUIET overrides it, to try this out.
    static let quiet: TimeInterval = ProcessInfo.processInfo.environment["RIG_SELFTEST_QUIET"].flatMap(Double.init) ?? 60
    private static let queue = DispatchQueue(label: "rig.selftest.sample", qos: .userInitiated)

    /// Any thread; returns at once. Files: hang-<why>-<rig | pid>.txt
    static func sample(_ why: String, also pids: [pid_t] = []) {
        guard let dir = ProcessInfo.processInfo.environment["RIG_SELFTEST_OUT"], dir.hasPrefix("/") else { return }
        FileHandle.standardError.write(Data("selftest: samples of \(why) go to the out folder\n".utf8))
        queue.async {
            var running: [Process] = [] // side by side: one takes seconds, and the plugins' process may not live that long
            for pid in pids + [getpid()] {
                let p = Process()
                p.executableURL = URL(fileURLWithPath: "/usr/bin/sample")
                p.arguments = ["\(pid)", "2", "-file", "\(dir)/hang-\(why)-\(pid == getpid() ? "rig" : "\(pid)").txt"]
                p.standardOutput = FileHandle.nullDevice
                p.standardError = FileHandle.nullDevice
                if (try? p.run()) != nil { running.append(p) }
            }
            running.forEach { $0.waitUntilExit() }
        }
    }

    /// `last`: seconds since the start at the last row reported. A thread of its own: the main thread may be what hangs.
    static func watch(_ report: RigSelfTestReport) {
        Thread.detachNewThread {
            var said = 0.0, times = 0
            while times < 2 {
                Thread.sleep(forTimeInterval: 5)
                let last = report.lastCheckAt
                guard report.elapsed - last > quiet, last != said else { continue }
                said = last
                times += 1
                sample("after-\(Int(last))s", also: RigSelfTestAudioUnits.ownHosts())
            }
        }
    }
}
#endif
