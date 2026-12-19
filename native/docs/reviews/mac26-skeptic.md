# MAC26 (D59) skeptic review

Commit `eb5da395` on `lane-mac26` (base `origin/v2-native` `d3064b82`). Files: `.github/workflows/native-core.yml`,
`CONTRACT_CHANGES.md` (`## MAC26 (D59)`, lines 14930-14942), `LANE.md` (new). Reviewed 2026-12-02, read-only.

## Verdict: MERGE

No must-fix findings. Push and pull_request runs are unchanged (checked below by parsing the YAML, not only by
reading the diff). The dispatch path matches GitHub's current docs. The nits are about reading the one-off run
correctly and about guarding against a mistyped label. None of them blocks the merge.

## What was checked, with evidence

- **Push / pull_request unchanged.** I parsed the old file (`origin/v2-native`) and the new one with js-yaml. Then I
  removed the D59 edits from the parsed new file (the `workflow_dispatch` key, the four
  `if: github.event_name != 'workflow_dispatch'` lines, and mac-check `runs-on` set back to `macos-15`). The two JSON
  dumps are identical (`equal after revert: true`). So the triggers, path filters, `needs`, matrix, steps, step-level
  `if`s and env are byte-for-byte unchanged in structure. Before the edit no job had a job-level `if` (`old-if=
  undefined` for all five jobs), so nothing was overwritten. The step-level `if`s (goldens :72/:81, build-test :119,
  mac-check :202/:206/:222, remote-webkit :270/:278) are untouched.
- **The implicit `success()`.** A job `if` that uses no status function gets `success() &&` added in front. On push the
  new `if`s are true, so `build-test`/`sanitizers` (both `needs: goldens`) behave as before.
- **Dispatch and `needs`.** mac-check (native-core.yml:182) has no `needs`, so skipping `goldens` on a dispatch run does
  not skip it. `build-test` and `sanitizers` would be skipped twice over: by their own `if` and by the skipped
  `goldens`. remote-webkit has no `needs`. Result: a dispatch run is mac-check alone, as the commit says.
- **`runs-on: ${{ inputs.mac_runner || 'macos-15' }}` (native-core.yml:183).** In GitHub's context availability table
  (docs "Contexts reference", fetched today), `jobs.<job_id>.runs-on` allows `github, needs, strategy, matrix, vars,
  inputs`, so the workflow validates. On push the `inputs` context holds no inputs. The docs don't say outright that
  it is empty, but they describe it only for reusable or manually triggered workflows. Dereferencing a missing
  property gives null, null is falsy, so the result is `'macos-15'`. This `inputs.x || 'default'` pattern for
  push+dispatch workflows is common. Confidence: high, not tested here. The first push of this commit (the file is in
  its own path filter, :23) confirms it.
- **Dispatch on a non-default branch.** The default branch is `main`, and `native-core.yml` is not on `origin/main`
  (`git show origin/main:...` fails). GitHub's events doc, workflow_dispatch section, fetched today, says verbatim:
  "This event will only trigger a workflow run if the workflow file exists on the default branch." It then says:
  "Once a workflow has run at least once, you can dispatch it against any branch or tag via the GitHub API or GitHub
  CLI." native-core is registered (`gh api .../actions/workflows`: id 424419764, path
  `.github/workflows/native-core.yml`, `active`) and has many push runs on v2-native (latest 2026-12-03T00:43Z).
  Once this commit is on v2-native, the file at `--ref v2-native` has the trigger. So
  `gh workflow run native-core.yml --ref v2-native -f mac_runner=macos-26` should work. Confidence: high (~85-90%),
  from the docs plus the registration state, not from an actual dispatch. The 422 fallback note in LANE.md:23-24 is
  the right thing to watch for.
- **`macos-26` label.** GitHub's hosted runner reference, fetched today, lists `macos-26` (arm64, M1, 3 CPU / 7 GB) next
  to `macos-15`, `macos-latest` and `xcode-27`, plus `macos-26-intel`. It is not marked preview or beta. CONTRACT_CHANGES
  (14941-14942) and LANE.md (13-14) are accurate on this.
- **Concurrency / permissions / artifacts / paths.** native-core has no `concurrency` block and no `permissions` block,
  before or after, so a dispatch run cancels nothing and gets the same default token. Path filters don't apply to
  workflow_dispatch. Nothing needs them to. Artifact names are scoped to the run, so the dispatch run's `mac-check`
  artifact can't clash with a push run's. No other workflow uses `workflow_run` on native-core. The only other
  reference in the repo is `tools/cloud/orchestration/ckpt.sh:4` (a `git add`), which is not affected.
- **Branch protection.** `gh api .../branches/v2-native/protection` returns 404 "Branch not protected" and there are no
  rulesets. A dispatch run's skipped jobs (which GitHub reports as passing check runs) can't satisfy a required check,
  because there are none. "Required" for remote-webkit is a team convention.
- **CONTRACT_CHANGES / LANE.md.** The D59 quote matches `native/docs/DECISIONS.md:1064-1065` verbatim. The "parse check"
  claim (CONTRACT_CHANGES 14938-14939, LANE.md 11-12) is true: I reproduced it. The "web UI Run button needs the
  file on main" claim matches the docs. The descriptions of the change are accurate.

## Findings

No S (must-fix) findings.

- **N1: free-text runner input.** `native-core.yml:41-44` (`type: string`). A typo (`macos26`, `macos-26-arm`) doesn't
  fail. The job waits in the queue for a runner that never comes, and `timeout-minutes: 45` doesn't count queue time
  (GitHub's queue limit is about 24 h). Suggest `type: choice` with `options: [macos-15, macos-26]`. It documents the
  intent and makes typos impossible. If not, just cancel a run that sits in "Waiting for a runner".
- **N2: a green dispatch run does not mean the iPad shell compiled on macOS 26.** `tools/mac/check.sh:727-731`: when the
  iOS simulator platform isn't installed, `apple-sim` records `SKIPPED` and returns 0, so the job can be green
  without building the iPad target. LANE.md:25-26 says the sim runtime is unknown. It should also say that the
  read-back looks at `check-out/summary.json` stages (each of `tools`, `apple-mac`, `apple-sim`, `selftest` PASS),
  not at the run's conclusion. Also, for the D59 "check the affected code" step, record which Xcode was used
  (`check.sh` prints `xcode:` / DEVELOPER_DIR, check.sh:381).
- **N3: the dispatch run shows up wherever people read v2-native CI.** It appears in `gh run list -b v2-native`
  (`tools/cloud/SESSIONS.md:91`, `native/docs/MAC_CHECK.md:29`) and in the release gate's
  `actions/runs?branch=v2-native` (`MAC_CHECK.md:456`) as a `native-core` run on the head SHA. Four of its jobs are
  skipped, and it may well be red. It also posts a second `mac-check` check run on the same commit as that commit's
  push run. Branch protection is off, so nothing is gated by it. But a reader who takes "the latest native-core run"
  sees either a misleading green (mac-check only) or a scary red (macOS 26 findings). Suggest one line in
  CONTRACT_CHANGES/LANE: read push health with `--event push`, and the D59 run by its run id.
- **N4: where the dispatch can be run from.** The command in CONTRACT_CHANGES 14940 and LANE.md 23 needs a token with
  Actions write. On the Mac, `gh auth status` shows the keyring token with `repo, workflow` and `GH_TOKEN` is unset,
  so it works there. The cloud box's `GH_TOKEN` is read-only (`native/docs/AWAY_WEEK_PLAN.md:11`), so the command
  fails there unless it is run as `env -u GH_TOKEN gh ...` with a writable login. Suggest adding "(from the Mac)".
- **N5: job count wording.** LANE.md:22 says "the usual 5 jobs". That is 5 jobs but 6 check entries, because the
  build-test matrix expands to `(ubuntu-latest)` and `(macos-15)`. Say "5 jobs / 6 entries" so the reader of the
  first push run isn't confused.
- **N6 (optional): the trigger stays after the one run.** D59 says "run it once, not as a standing leg". A dormant
  dispatch trigger isn't a standing leg, and keeping it is cheap and reusable. Still, record the choice (keep it or
  remove it after the run) in LANE.md, so a later reader doesn't take it for unfinished cleanup.

## Not verified

- No Actions run was made, push or dispatch. Whether `inputs.mac_runner || 'macos-15'` resolves to `macos-15` on push
  is based on the docs and common practice. The first push run after merge confirms it: mac-check should run on
  macos-15 and all 5 jobs / 6 entries should run.
- The dispatch itself (`gh workflow run ... --ref v2-native`) was not tried, since that would be a write. Confidence
  comes from the docs quote and the registration state.
- No actionlint here (not installed). The schema checks above come from the docs' context table and a js-yaml parse.
- Which Xcode and iOS simulator runtime the macos-26 image provides, and so whether `apple-sim` runs or SKIPs (N2), is
  unknown until the run.
