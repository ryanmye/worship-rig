// Lane REDPL8: RigSelfTestClock, compiled with the plugin unit tests by tools/plugins/swift-unit.sh. The page reads
// Date.now() in whole milliseconds; `page-hidden-flood` times the Mac's input as Date.now() - the stamp Swift sent.
// That difference must never go below 0 (the row wants 0...50 ms), and stays within 1 ms of the real latency.
import Foundation

func testSelftestClock() {
    // the page's Date.now(): the wall clock in whole milliseconds
    let pageNow = { (t: Double) in (t * 1000).rounded(.down) }
    var worst = 0.0, off = 0.0, n = 0
    // stamps across a millisecond's fractions, latencies from 0 to 3 ms (the mini's loaded runs: under 1 ms)
    for i in 0..<1000 {
        let sent = 1_765_230_000.000 + Double(i) * 0.000_0137 // seconds, a fraction of a ms that moves
        for l in stride(from: 0.0, through: 0.003, by: 0.000_05) {
            let late = pageNow(sent + l) - RigSelfTestClock.pageStampMs(Date(timeIntervalSince1970: sent))
            worst = min(worst, late)
            off = max(off, abs(late - l * 1000))
            n += 1
        }
    }
    expect(worst >= 0, "selftest-clock: the page's input delay reads \(worst) ms (below 0) over \(n) cases")
    expect(off < 1.0 + 1e-6, "selftest-clock: off the real latency by \(off) ms (want < 1)")
    let s = RigSelfTestClock.pageStampMs(Date(timeIntervalSince1970: 1_765_230_000.123_9))
    expect(s == 1_765_230_000_123, "selftest-clock: stamp \(s) (want whole ms, 1765230000123)")
}
