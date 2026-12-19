# Lane MAC26 (D59)

**Goal.** Run the `mac-check` job of native-core once on a macOS 26 runner (D59: "only once, then just check all the
affected code and nothing more"), without adding a standing CI leg.

**Change.** `.github/workflows/native-core.yml`: a `workflow_dispatch` trigger with input `mac_runner` (default
`macos-15`); mac-check `runs-on: ${{ inputs.mac_runner || 'macos-15' }}`; the other four jobs get
`if: github.event_name != 'workflow_dispatch'` (none had a job-level `if` before). CONTRACT_CHANGES `## MAC26 (D59)`.

**How verified (locally, no Actions run).**
- YAML parses (ruby YAML, js-yaml). Taking the D59 edits back out of the parsed file gives exactly the parsed
  v2-native file (js-yaml, JSON compare), so push / pull_request triggers, paths and every job body are unchanged.
- GitHub docs (runner reference, fetched 2026-12-02): `macos-26` is a standard hosted label, Apple silicon arm64
  (also listed: `macos-15`, `macos-26-intel`, `macos-latest`, `xcode-27`).
- GitHub docs (events, workflow_dispatch): the event needs the file on the default branch, but "once a workflow has
  run at least once, you can dispatch it against any branch or tag via the GitHub API or GitHub CLI". native-core is
  registered (workflow id 424419764, active) and has run on push.

**Not verified / open points.**
- No actionlint here; the `inputs` context in `runs-on` and `inputs.x || 'default'` on a push run are per GitHub's
  docs, not tested. The first push of this commit runs the workflow as before (the file is in its own path filter):
  check that run is the usual 6 check entries (build-test is a 2-OS matrix) with mac-check on macos-15.
- The dispatch itself (`gh workflow run native-core.yml --ref v2-native -f mac_runner=macos-26`) is untested; if gh
  answers 422 "no workflow_dispatch trigger", the API is reading the default branch's (absent) file.
- Which Xcode the macos-26 image selects by default, and whether check.sh's apple-sim stage finds the iOS Simulator
  runtime it expects there, is unknown until the run.

## Review (mac26-skeptic: MERGE) and follow-up
- N1 applied: `mac_runner` is a `choice` of macos-15 / macos-26.
- N4: dispatch from the Mac (the keyring token has workflow scope; the cloud's GH_TOKEN is read-only).
- N2: read summary.json's stages after the run; `apple-sim` SKIPPED (no iOS platform) exits 0, so green ≠ iPad built.
- N3: the dispatch run shows up in `gh run list -b v2-native`; release-gate readers filter with `--event push`.
- N6: the dispatch trigger stays after the one run (harmless; nothing dispatches it on its own). Ryan: run it once only.
