// Lane PL8 (skeptic S1; the E4 precedent in native-core.yml): the page rows and the D39 gate have only run on a Mac
// here, never on GitHub's macos-15 VM. On CI (check.sh passes RIG_SELFTEST_CI=1 when GITHUB_ACTIONS is true) they are
// reported, not required, and their checks carry the marker "ci-reported" in selftest.json. On a Mac they stay
// required. Flip to required after the first green macos-15 run on v2-native (empty `ciReportedRows`).
// Pure (Foundation only): tools/plugins/swift-unit.sh compiles it with tests/plugins/selftest-ci.swift.
import Foundation

enum RigSelfTestCI {
    static let flag = "RIG_SELFTEST_CI"
    static let marker = "ci-reported"
    /// The rows relaxed on CI (RigSelfTestPageTasks and RigSelfTestSetFlow's gate).
    static let ciReportedRows: Set<String> = [
        "page-hold-plugins", "page-hidden-tasks", "page-hidden-governor", "page-hidden-flood", "page-hidden-reload",
        "plugins-setflow-gate",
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
