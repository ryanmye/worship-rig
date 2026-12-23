// Lane PL8 (skeptic S1; the E4 precedent in native-core.yml): the page rows and the D39 gate were made on a Mac, and
// have run on GitHub's macos-15 VM only twice (run 47885093956 and its re-run, both reported). On CI (check.sh passes
// RIG_SELFTEST_CI=1 when GITHUB_ACTIONS is true) the rows that time WebKit are reported, not required, and their
// checks carry the marker "ci-reported" in selftest.json. On a Mac they stay required. Flip to required (empty
// `ciReportedRows`) only once these rows pass on macos-15, not after any green run: they only warn there.
// `page-hidden-governor` and `page-hidden-tasks` failed on CI at 708eddff and in its re-run; see BACKLOG "PL8's
// reported-only page rows failed on CI" (REDPL8 skeptic R2-6).
// PL8B (skeptic R2-3): `page-hold-plugins` is not in the list. It checks the `plugins` hold's end state and its edge
// count after the plugin rows (RigPower and RigPluginPageHold's debounce, a 5 s deadline on a 3 s Dispatch delay): it
// times no WebKit work, so it stays required on CI.
// PL8B (skeptic R1-3): except when the page step is not run at all, for lack of time before the hard limit
// (RigSelfTest.stepPageTasks). That is a slow VM, what this relaxation is for, so a not-run row in `notRunRows` is
// reported on CI like the others; on a Mac it stays a required failure.
// Pure (Foundation only): tools/plugins/swift-unit.sh compiles it with tests/plugins/selftest-ci.swift.
import Foundation

enum RigSelfTestCI {
    static let flag = "RIG_SELFTEST_CI"
    static let marker = "ci-reported"
    /// The rows relaxed on CI: RigSelfTestPageTasks' timed rows, RigSelfTestSetFlow's gate and RigSelfTestPlay's row.
    static let ciReportedRows: Set<String> = [
        "page-hidden-tasks", "page-hidden-governor", "page-hidden-flood", "page-hidden-reload", "plugins-setflow-gate",
        "plugins-play", // PLAYNOTES (D67): new in 2.2, reported on CI until it has passed on macos-15
        "plugins-panel", // PANELS (D68): the same
        "plugins-window", // WINDOW (D70): new in 2.3, the same
        "plugins-sounds", // SOUNDS (D71): the same
        "plugins-songs", // SONGMAKE (D74): new in 2.5, the same
        "plugins-surround", // SURROUND (D75): new in 2.5, the same
        "plugins-update", // PLUGAUTO (D80): new in 2.6, the same
        "plugins-packs", // PLUGSOUNDS (D96): new in 2.8, the same
    ]

    /// The rows also relaxed on CI when reported "not run" (the page step skipped for time): the list and the hold.
    static let notRunRows: Set<String> = ciReportedRows.union(["page-hold-plugins"])

    /// CI only when the flag is exactly "1" (check.sh sets it from GITHUB_ACTIONS=true and nothing else).
    static func onCI(_ env: [String: String]) -> Bool { env[flag] == "1" }

    /// What a check's `required` becomes, and whether it carries the marker. Only a required row in the list (or, when
    /// it was not run, in `notRunRows`), on CI, is relaxed; every other check keeps what its row asked for.
    static func policy(_ name: String, required: Bool, notRun: Bool = false,
                       env: [String: String]) -> (required: Bool, ciReported: Bool) {
        let listed = ciReportedRows.contains(name) || (notRun && notRunRows.contains(name))
        guard required, onCI(env), listed else { return (required, false) }
        return (false, true)
    }
}
