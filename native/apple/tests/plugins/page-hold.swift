// Lane PL8 (skeptic S6): RigPluginPageHold, the `plugins` hold's debounce (midway review M2, M8), compiled with the
// plugin unit tests by tools/plugins/swift-unit.sh. RigPlugins carries out its steps; the self-test's
// page-hold-plugins row checks that part in the app.
import Foundation

func testPluginPageHold() {
    typealias S = RigPluginPageHold.Step
    // `restarting` (a crash restart's wait) holds the page; the not-running states don't
    for s: RigPluginRunState in [.starting, .running, .restarting] {
        expect(RigPluginPageHold.live(s), "page-hold: \(s) must hold the page")
    }
    for s: RigPluginRunState in [.stopped, .stopping, .failed, .suspended] {
        expect(!RigPluginPageHold.live(s), "page-hold: \(s) must not hold the page")
    }
    let live = { (s: RigPluginRunState) in RigPluginPageHold.live(s) }

    // a crash-restart storm, as RigPluginRunner.failed does it: running → restarting, then (the backoff over, in one
    // main-queue turn) restarting → stopped → starting, then running; many times. PL8B (skeptic R2-4): the real
    // transient includes `.stopped`, which schedules a release that `.starting` cancels in the same turn, so the
    // steps are one take then scheduleRelease / cancelRelease pairs, and never a release. A cancelled release's work
    // item that fires anyway (fired() after the pair) does nothing either. PL8B (skeptic R1-2): `releasePending` is
    // checked after each `.starting`, before that fired(): in the app RigPlugins cancels the work item, so fired()
    // never runs after a cancel, and calling it would clear a pending flag a cancel had wrongly left set.
    var h = RigPluginPageHold()
    var steps: [S] = []
    var pendingAfterStart = 0
    for _ in 0..<50 {
        for s: RigPluginRunState in [.starting, .running, .restarting, .stopped, .starting] {
            steps += h.changed(anyLive: live(s))
            if s == .starting && h.releasePending { pendingAfterStart += 1 }
        }
        steps += h.fired(anyLive: true)
    }
    expect(pendingAfterStart == 0, "page-hold: a release still pending after \(pendingAfterStart) starts")
    let pairs = Array(repeating: [S.scheduleRelease, .cancelRelease], count: 50).flatMap { $0 }
    expect(steps == [.take] + pairs, "page-hold: a restart storm gave \(steps), not one take and 50 cancelled releases")
    expect(!steps.contains(.release), "page-hold: the storm released the hold")
    expect(h.holds && !h.releasePending, "page-hold: held through the storm")

    // the last runner stops: one release, only after the delay
    steps = h.changed(anyLive: live(.stopping)) + h.changed(anyLive: live(.stopped))
    expect(steps == [.scheduleRelease], "page-hold: stop gave \(steps), not one scheduled release")
    expect(h.holds, "page-hold: released before the delay")
    steps = h.fired(anyLive: false)
    expect(steps == [.release] && !h.holds && !h.releasePending, "page-hold: the delay over gave \(steps)")
    expect(h.fired(anyLive: false).isEmpty && h.changed(anyLive: false).isEmpty, "page-hold: a second release")

    // Stop then Run within the delay: the release is cancelled, the hold never flaps
    h = RigPluginPageHold()
    steps = h.changed(anyLive: true) + h.changed(anyLive: false) + h.changed(anyLive: true)
    expect(steps == [.take, .scheduleRelease, .cancelRelease], "page-hold: stop then run gave \(steps)")
    // R1-2: the cancel clears the pending release (checked before any fired()), so the next stop schedules one again;
    // a pending flag left set would make that stop return [] and keep the hold until the app quits
    expect(h.holds && !h.releasePending, "page-hold: stop then run left a release pending")
    steps = h.changed(anyLive: false)
    expect(steps == [.scheduleRelease], "page-hold: a stop after a cancel gave \(steps), not a scheduled release")
    expect(h.fired(anyLive: true).isEmpty && h.holds, "page-hold: a cancelled release that fires anyway released")

    // live again when the delay ends, unseen by `changed` (belt and braces): no release
    h = RigPluginPageHold()
    _ = h.changed(anyLive: true)
    _ = h.changed(anyLive: false)
    expect(h.fired(anyLive: true).isEmpty && h.holds && !h.releasePending, "page-hold: released while live")
    expect(h.changed(anyLive: false) == [.scheduleRelease], "page-hold: no release scheduled after that")

    // nothing ever live: nothing to do
    h = RigPluginPageHold()
    expect(h.changed(anyLive: false).isEmpty && h.fired(anyLive: false).isEmpty && !h.holds, "page-hold: idle")
}
