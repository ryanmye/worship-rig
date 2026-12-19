// Lane PL8 (the D39 gate's host fix, PL8-LANE.md "Host fix design"): RigPower's `page` hold, compiled with the plugin
// unit tests by tools/plugins/swift-unit.sh. The hold keeps the main page's WebContent process out of WebKit's
// visibility-based process suppression while the remote is on or a plugin runs (RigHost applies it to the web view;
// the self-test's page-hidden-tasks row checks that part in the app). Only reasons no IOPM assertion needs are taken
// here (`plugins`, `menubar`) except one `remote` round trip, released at once.
import Foundation

func testPagePower() {
    // looked up by name, so this fails (not just stops compiling) on a RigPower without the reason
    guard let plugins = RigPower.Reason(rawValue: "plugins") else {
        expect(false, "power: RigPower has no `plugins` reason")
        return
    }
    let held = { (p: RigPower) in p.snapshot()["pageAwake"] as? Bool }
    let p = RigPower()
    expect(held(p) == false, "power: nothing held, no page hold (got \(String(describing: held(p))))")
    p.take(.menubar)
    expect(held(p) == false, "power: menubar alone does not hold the page")
    p.release(.menubar)
    p.take(plugins)
    expect(held(p) == true, "power: a running plugin holds the page")
    p.take(plugins)
    p.release(plugins)
    expect(held(p) == true, "power: counted, one of two plugin holds released")
    p.release(plugins)
    expect(held(p) == false, "power: the last plugin hold released")
    p.release(plugins)
    expect(held(p) == false && p.count(plugins) == 0, "power: an extra release is ignored")
    p.take(.remote)
    expect(held(p) == true, "power: the remote holds the page")
    p.take(plugins)
    p.release(.remote)
    expect(held(p) == true, "power: remote off, a plugin still running")
    p.release(plugins)
    expect(held(p) == false, "power: neither, released")

    // the hook RigHost sets: told once on set (the state now), then on each change only
    var told: [Bool] = []
    p.onPageAwake = { told.append($0) }
    p.take(plugins)
    p.take(.remote)
    p.release(plugins)
    p.release(.remote)
    expect(told == [false, true, false], "power: the hook heard \(told), want [false, true, false]")
    expect(RigPower.pageAwake(remote: 0, plugins: 0) == false && RigPower.pageAwake(remote: 1, plugins: 0)
           && RigPower.pageAwake(remote: 0, plugins: 2), "power: pageAwake(remote:plugins:)")
    expect(p.pageEdges == 6, "power: 6 edges so far, got \(p.pageEdges)")

    // T6 (midway review M6): the remote restored at launch (RigBus.restore) before RigHost subscribes: the hook is
    // told `true` the moment it is set, so the SPI is off from the first load
    let q = RigPower()
    q.take(.remote)
    var first: [Bool] = []
    q.onPageAwake = { first.append($0) }
    expect(first == [true], "power: a hold taken before the hook is applied on subscribe (got \(first))")
    q.release(.remote)
    expect(first == [true, false], "power: then its release (got \(first))")
}
