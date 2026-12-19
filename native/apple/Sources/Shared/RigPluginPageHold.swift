// Lane PL8 (skeptic S6): when RigPlugins takes and gives back RigPower's `plugins` hold, as a pure state machine, so
// the debounce (midway review M2, M8) is unit-tested: tools/plugins/swift-unit.sh compiles it with
// tests/plugins/page-hold.swift. RigPlugins carries out the steps (RigPower, a DispatchWorkItem on the main queue).
import Foundation

enum RigPluginRunState: String {
    case stopped, starting, running, stopping, restarting, failed, suspended
}

struct RigPluginPageHold {
    enum Step: Equatable { case take, scheduleRelease, cancelRelease, release }

    /// Is the `plugins` hold taken?
    private(set) var holds = false
    /// Is a release scheduled (it runs `fired` after RigPlugins.pageReleaseDelay unless cancelled)?
    private(set) var releasePending = false

    /// A runner that runs plugin code, or will in a moment (a crash restart's wait). Stopped, stopping, failed and
    /// suspended runners stay in RigPlugins.runners (a disabled plugin keeps its runner) and don't count.
    static func live(_ s: RigPluginRunState) -> Bool {
        s == .starting || s == .running || s == .restarting
    }

    /// Any change to the runners or their states. Taken at once; a release is scheduled after the last live runner,
    /// and cancelled when one is live again before it runs.
    mutating func changed(anyLive: Bool) -> [Step] {
        if anyLive {
            var steps: [Step] = []
            if releasePending { releasePending = false; steps.append(.cancelRelease) }
            if !holds { holds = true; steps.append(.take) }
            return steps
        }
        guard holds, !releasePending else { return [] }
        releasePending = true
        return [.scheduleRelease]
    }

    /// The scheduled release's delay is over.
    mutating func fired(anyLive: Bool) -> [Step] {
        guard releasePending else { return [] }
        releasePending = false
        guard holds, !anyLive else { return [] }
        holds = false
        return [.release]
    }
}
