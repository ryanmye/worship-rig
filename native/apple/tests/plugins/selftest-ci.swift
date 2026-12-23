// Lane PL8 (skeptic S1): RigSelfTestCI, compiled with the plugin unit tests by tools/plugins/swift-unit.sh. On CI the
// timed page rows and the D39 gate are reported (marker "ci-reported"), not required; anywhere else they stay
// required. PL8B (skeptic R2-3): page-hold-plugins times no WebKit work, so it stays required on CI too, unless the
// page step was not run for time (R1-3: `notRun`).
import Foundation

func testSelftestCI() {
    let rows = ["page-hidden-tasks", "page-hidden-governor", "page-hidden-flood", "page-hidden-reload",
                "plugins-setflow-gate", "plugins-play", "plugins-panel", "plugins-window",
                 "plugins-sounds", "plugins-songs", "plugins-surround", "plugins-update", "plugins-packs"]
    // never relaxed off CI: no flag, a flag that isn't exactly "1", GitHub's own variable without check.sh's flag
    let macs: [[String: String]] = [[:], ["RIG_SELFTEST_CI": "0"], ["RIG_SELFTEST_CI": ""],
                                    ["RIG_SELFTEST_CI": "true"], ["GITHUB_ACTIONS": "true"]]
    for env in macs {
        for r in rows {
            let p = RigSelfTestCI.policy(r, required: true, env: env)
            expect(p.required && !p.ciReported, "selftest-ci: \(r) relaxed off CI (env \(env))")
        }
    }
    // relaxed on CI, with the marker
    let ci = ["RIG_SELFTEST_CI": "1"]
    for r in rows {
        let p = RigSelfTestCI.policy(r, required: true, env: ci)
        expect(!p.required && p.ciReported, "selftest-ci: \(r) still required on CI")
    }
    // every other row keeps what it asked for, on CI too; a row that asked for not required gets no marker
    for r in ["page-hold-plugins", "webcontent", "plugins-setflow", "budget", "plugins-integration"] {
        let p = RigSelfTestCI.policy(r, required: true, env: ci)
        expect(p.required && !p.ciReported, "selftest-ci: \(r) relaxed on CI but not in the list")
    }
    // R1-3: a not-run page row, the hold included, is reported on CI and stays required on a Mac; notRun relaxes
    // nothing outside the page rows
    for r in rows + ["page-hold-plugins"] {
        let p = RigSelfTestCI.policy(r, required: true, notRun: true, env: ci)
        expect(!p.required && p.ciReported, "selftest-ci: \(r) not run, still required on CI")
        for env in macs {
            let m = RigSelfTestCI.policy(r, required: true, notRun: true, env: env)
            expect(m.required && !m.ciReported, "selftest-ci: \(r) not run, relaxed off CI (env \(env))")
        }
    }
    let other = RigSelfTestCI.policy("plugins-setflow", required: true, notRun: true, env: ci)
    expect(other.required && !other.ciReported, "selftest-ci: notRun relaxed a row outside the page rows")
    let q = RigSelfTestCI.policy("page-hidden-tasks", required: false, env: ci)
    expect(!q.required && !q.ciReported, "selftest-ci: a not-required row marked")
    expect(RigSelfTestCI.ciReportedRows == Set(rows), "selftest-ci: the list is \(RigSelfTestCI.ciReportedRows)")
}
