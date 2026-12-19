# Moving both sessions to the Mac mini (Ryan, 2026-12-02)

Ryan: "we'll be starting all work on an always on mac mini in a bit. get ready to hand off both sessions to that mac
mini's vs code". Both Claude sessions move to VS Code on an always-on Mac mini: the **orchestrator** (today the cloud
session; it also owns the remote lane since the 12-02 consolidation) and the **Mac session** (today VS Code on Ryan's
MacBook, lane METER). This file is the setup and the rules that change. The state at the moment of the move is in the
**HANDOFF** post on <https://github.com/ryanmye/worship-rig/issues/1>; read that first, then this file, then
CLAUDE.md, SESSIONS.md and RESUMABLE.md.

What stays the same: issue #1 is the only channel; push only `v2-native`, fast-forward only; never `main`, tags,
releases, force pushes or branch deletes (tier 1 = Ryan); no samples, Apple/GarageBand or Sunday Keys content, nothing
over 20 MB; `app/js/engine` frozen; one skeptic review per feature, failing-first tests for fixes; small lanes in git
worktrees run by background agents; never `git stash`; tell Ryan plainly what is a guess.

## 1. One-time setup on the mini

Items marked *(unverified)* were written from the cloud without access to the mini.

1. **Xcode** (full app, not only the Command Line Tools), opened once to accept its licence. `tools/mac/check.sh`
   uses `/Applications/Xcode.app` through `DEVELOPER_DIR` and never runs `sudo xcode-select`.
2. **Homebrew**, then: `brew install git gh node@22 cmake ninja xcodegen ccache llvm@20` (CI uses Node 22).
   `llvm@20` gives the `clang++` for the `-Werror` gate (`$(brew --prefix llvm@20)/bin/clang++`). The g++ gate stays
   on Linux CI (`build-test (ubuntu-latest)`); a local g++ (`brew install gcc`) is optional. *(unverified: exact
   formula names on the mini's macOS.)*
3. **GitHub:** `gh auth login` as `ryanmye`. Set `git config user.name` / `user.email` as Ryan wants commits to look.
   Commit messages keep the Claude attribution lines the session is given.
4. **One clone per session**, so the two never share a working tree or a stash list:
   `~/Projects/worship-rig-orch` (orchestrator) and `~/Projects/worship-rig-mac` (Mac session). In each:
   `git checkout v2-native && git pull --ff-only`, `npm ci`, `npx playwright install chromium` (on a Mac this is fine;
   the "never playwright install" rule was for the cloud box), and the push guard:
   `install -m 0755 tools/cloud/pre-push .git/hooks/pre-push`.
5. **Check:** `bash tools/mac/check.sh --stage tools` prints every version and the exact `brew` line for anything
   missing. Then `bash tools/mac/check.sh --quick` (core + apple-mac) once, to warm the caches.
6. **Disk:** keep ~20 GB free. Delete CMake build dirs and DerivedData when a lane is done; the Electron suites and
   `tools/audition.mjs` (~150 MB of WAVs) are the big writers.

## 2. Two sessions on one machine: what changes

- **Ports.** The UI suites bind 8437/8438 and the Electron app 8438. `test/run-all.mjs` refuses to start when they are
  busy (`requirePortsFree`), so a clash fails loudly, not silently. Rule: before a UI-suite run, the session checks
  `lsof -nP -iTCP:8437,8438 -sTCP:LISTEN`; if the other session holds them, it waits or runs its C++ gates first.
  Don't leave a dev server (`npm start` / `npm run serve`) running when the lane is done.
- **CPU.** The "at most two heavy jobs" rule is now per machine, across both sessions (two Electron/C++ builds plus
  one ctest loop is the ceiling). Say in your CLAIM when a lane will build heavily.
- **Ownership.** Ownership (SESSIONS.md) is unchanged until Ryan says otherwise: the orchestrator owns everything
  and merges; the Mac session takes lanes by **CLAIM** on #1 and waits for **OK**. The hardware items (FP-10, two
  keyboards, outputs, the real phone for the full remote) need Ryan at whichever Mac the hardware is plugged into;
  ask him which before planning a MAC_CHECK run.
- **Gates on macOS** (RESUMABLE "Gate scope" translated):
  - hostkit / core: Apple clang Release, `llvm@20` clang++ with `-Werror`, Apple clang ASan+UBSan
    (`-fsanitize=address,undefined`); Linux CI keeps g++ and its own ASan job as the backstop.
  - The fixtures check is unchanged (`cmp`, and `git status --porcelain native/golden native/core/tests/fixtures
    test/fixtures` empty).
  - Swift is now buildable locally: `bash tools/mac/check.sh --quick` (compile) and `--stage selftest`.
  - **llvm@20 and the macOS 27 SDK** (seen on the mini, 2026-12-02, lane K2CI-FIX): llvm@20 20.1.8 `clang++` can't
    build `rig_core` against the Xcode 27.2 / macOS 27 SDK. It fails at `param.h:36` with `FLT_MAX undeclared`,
    because the SDK's `math.h` takes `<float.h>` ahead of `<cfloat>`. For the `-Werror` gate, point it at the older
    CLT SDK: `-DCMAKE_OSX_SYSROOT=/Library/Developer/CommandLineTools/SDKs/MacOSX26.5.sdk`. Apple clang builds fine.
  - Linux-only test tricks: the N-6 link-local case needs `169.254.77.2` on loopback (on macOS:
    `sudo ifconfig lo0 alias 169.254.77.2/32`, needs Ryan's admin password, so leave it to CI); the K2CI slow-reader
    repro used a Linux netns + `tbf` (macOS has dummynet via `dnctl`/`pfctl`, also sudo). Without sudo, CI is the proof.
    *(unverified on the mini)*
- **Self-test and WebKit.** Self-test results that depend on WKWebView follow the mini's Safari/WebKit version, not
  only macOS (UPDURL: Safari 26 encodes `^`). CI's mac-check runner is on macOS 15 / WebKit 20621; note the mini's
  WebKit version in any self-test result you report.

## 3. Things the cloud did that need a new home

- **#1 sync every 45 min + STATUS every 2 h.** The cloud used `send_later` reminders bound to the cloud session; they
  stop at the move. On the mini, use whatever recurring prompt VS Code's Claude Code offers, or a timer Ryan sets up.
  *(unverified which mechanism the VS Code extension has)*
- **Daily summary to the dashboard** ("Worship Rig 2.0 progress", slug `6bf9b251-0c30-4e72-9c27-06eb04157579`;
  datasets progress / groups / updates). Updating it needs the claude.ai artifact tools, which a VS Code session
  probably doesn't have. Options for Ryan: keep it as a claude.ai scheduled task that reads #1 and git, or move the
  daily summary into a markdown file in the repo. Until he picks, the orchestrator posts the day's summary on #1.
- **ORCH-STATE.md** (not in git): recreate it in the orchestrator's clone root (git-ignored by
  `.git/info/exclude`), from the HANDOFF post.
