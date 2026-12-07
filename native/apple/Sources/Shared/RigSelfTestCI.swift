// Lane PL8 (skeptic S1; the E4 precedent in native-core.yml): the page rows and the D39 gate have only run on a Mac
// here, never on GitHub's macos-15 VM. On CI (check.sh passes RIG_SELFTEST_CI=1 when GITHUB_ACTIONS is true) the rows
// that time WebKit are reported, not required, and their checks carry the marker "ci-reported" in selftest.json. On a
// Mac they stay required. Flip to required (empty `ciReportedRows`) only once these rows pass on macos-15, not after
// any green run: they only warn there. `page-hidden-governor` and `page-hidden-tasks` failed on CI at 708eddff and in
// its re-run; see BACKLOG "PL8's reported-only page rows failed on CI" (REDPL8 skeptic R2-6).
// PL8B (skeptic R2-3): `page-hold-plugins` is not in the list. It checks the `plugins` hold's end state and its edge
// count after the plugin rows (RigPower and RigPluginPageHold's debounce), not how long a hidden page's task waits, so
// nothing about a VM should change it: it stays required on CI.
// Pure (Foundation only): tools/plugins/swift-unit.sh compiles it with tests/plugins/selftest-ci.swift.
import Foundation

enum RigSelfTestCI {
    static let flag = "RIG_SELFTEST_CI"
    static let marker = "ci-reported"
    /// The rows relaxed on CI: RigSelfTestPageTasks' timed rows and RigSelfTestSetFlow's gate.
    static let ciReportedRows: Set<String> = [
        "page-hidden-tasks", "page-hidden-governor", "page-hidden-flood", "page-hidden-reload", "plugins-setflow-gate",
    ]

    /// CI only when the flag is exactly "1" (check.sh sets it from GITHUB_ACTIONS=true and nothing else).
    static func onCI(_ env: [String: String]) -> Bool { env[flag] == "1" }

    /// What a check's `required` becomes, and whether it carries the marker. Only a required row in the list, on CI,
    /// is relaxed; every other check keeps what its row asked for.
    static func policy(_ name: String, required: Bool, env: [String: String]) -> (required: Bool, ciReported: Bool) {
        guard required, onCI(env), ciReportedRows.contains(name) else { return (required, false) }
        return (false, true)
    }
}
