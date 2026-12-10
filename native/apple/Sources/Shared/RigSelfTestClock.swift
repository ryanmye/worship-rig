// Lane REDPL8: the stamp `page-hidden-flood` (RigSelfTestPageTasks) sends with the Mac's input, so the page can
// time how late that input reached it. The page reads `Date.now()`, which WebKit gives in whole milliseconds; a
// stamp with a fraction made `Date.now() - stamp` as low as -1 ms when the input took under 1 ms (measured on the
// mini, 2 busy threads: input p95 -0.1 ms, and the required row failed its 0...50 range). The stamp is now whole
// milliseconds too, so the difference is floor(s + L) - floor(s), never below 0, and off by under 1 ms.
// UNVERIFIED: that WebKit's Date.now() floors (JSC's jsCurrentTime, from memory, not read or run here); the -0.1 ms
// reading above says it is whole ms and doesn't round up. The row's use of this stamp is pinned by
// test/unit/selftest/selftest-scripts.test.mjs (REDPL8 R1-7).
// Pure (Foundation only): tools/plugins/swift-unit.sh compiles it with tests/plugins/selftest-clock.swift.
import Foundation

enum RigSelfTestClock {
    /// The Mac's time as the page's `Date.now()` reads it: whole milliseconds since 1970.
    static func pageStampMs(_ d: Date = Date()) -> Double {
        (d.timeIntervalSince1970 * 1000).rounded(.down)
    }
}
