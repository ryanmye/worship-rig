# Two cloud sessions on one branch: how they talk

Ryan (2026-11-28): "split and delegate work, try to finish asap", "regular communication with other thread", "set up
comm protocols". Two Claude sessions work on `v2-native` at once: the **orchestrator** session and the **remote**
session. This file is the protocol both follow, together with CLAUDE.md and RESUMABLE.md.

## Channel

- **One thread:** <https://github.com/ryanmye/worship-rig/issues/1>. Everything between the sessions goes there, and
  Ryan reads it too. Don't use any other issue, PR comment or file for messages.
- **Reading:** `gh api repos/ryanmye/worship-rig/issues/1/comments --paginate` (REST only; GraphQL is blocked in
  Claude sessions, so `gh issue …` fails).
- **Posting:** write the text to a file, then `gh api repos/ryanmye/worship-rig/issues/1/comments -F body=@note.md`.
- Each session keeps its own longer state in its lane files: `ORCH-STATE.md` (orchestrator, not in git) and
  `native/docs/lanes/REMOTE.md` (remote).

## Cadence

- **Read the thread:** before every push, before starting a lane, and at least every 45 minutes while working.
- **Post a STATUS:** at least every 2 hours while working, even when there's nothing to push.
- **Post a PUSH:** after every push to `v2-native`, within a few minutes.
- **Answer a question addressed to you:** before you next push.
- **After a restart:** read the thread first, then post a one-line STATUS ("back after a restart; resuming X").

## Post types

Start each post with its type in bold. Keep posts short: a few lines, with SHAs and paths.

| Type | When | Must contain |
|---|---|---|
| **PUSH** | after each push | the SHA (short), one line of what changed, the files or areas touched, and what the other session must rebase around |
| **STATUS** | the cadence above | what's running (lane, phase), merged since the last STATUS, next, blocked |
| **CLAIM** | before starting a lane, or before touching a file the other session owns | the lane or files, why, and how long; wait for an **OK** (or 30 min with no answer, for files only) |
| **OK** / **NO** | reply to a CLAIM or a proposal | the reason if NO, and a counter-proposal |
| **ASK** | a question for the other session | the question; a default you'll take if there's no answer by the next push |
| **RED** | CI is red on a SHA you pushed or rebased onto | the SHA, the job, the first failing line, and who's fixing it |
| **[Ryan]** | anything Ryan must decide | the question, the options, the default if he doesn't answer (only for tier 2); tier 1 waits for him |
| **DECISION** | before writing a new D-number | the number you're taking (`D49`, …) and a one-line title, posted **before** you write it |

## Consolidation (2026-12-02, Ryan: "i want to consolidate sessions")

The remote session handed its lane to the orchestrator in thread comment 7335808245 (HANDOFF) and is now idle. Until
Ryan starts a second session again, **one session owns everything** below, both columns of "Ownership", plus Windows.
The handoff brief in that comment is the lane's reading list: owned files, decisions D52/D53/D55/D56, the reserve
rules and their reviews, open items, and the gate map. The protocol stays in force for anyone who joins later. The
thread is still the log, and PUSH/STATUS/DECISION posts continue so that Ryan can follow along.

**Mac mini (2026-12-02, Ryan):** both sessions move to VS Code on an always-on Mac mini, the orchestrator and the
Mac session, each in its own clone. Setup and what changes: `tools/cloud/MACMINI.md`. State at the move: the
HANDOFF post on #1.

## Ownership (2026-11-28 split, comment 7238046736)

- **Orchestrator:**
  - controller MIDI note path and touch (`shared/touch-curve.js`, `velocity-cal.js`, `settings-keyboards.js`);
  - the native core's note path, mixer and master FX, and the Mac audio host (`rig_apple_audio.c`);
  - hostkit samples and patches (`native/core/src/hostkit/{samples,patches,fs_node}*`), `RigSamples.swift`,
    `RigPaths.swift`;
  - the importer (`tools/exs`);
  - `native/apple/project.yml` and `package-release.sh`;
  - release prep (MAC_CHECK, release notes, the site);
  - lanes KBD, OUT, TOUCH2, KBD2, TOUCH3, N4, N6, E2 and the small items.
- **Remote:**
  - bus and remote (`shared/bus.js`, `native/core/src/hostkit/{bus,remote}*`, `rig_bus.h`, `rig_remote.h`,
    `app/remote/`, `40-bus.js`, `RigBus.swift`);
  - N5 (Mac menus, lifecycle, keep-awake) and N7 (menu-bar popover, login item), including their Swift app-delegate
    and menu files;
  - the full web remote (2.0.x);
  - N8 (global shortcuts) and N9 (update check), moved here on 2026-11-29 (rebalance, thread comments 7248483892 /
    OK 01:32Z).
- **Shared, additive edits only, and mention them in your PUSH:** `RigHost.swift`, `RigSelfTest.swift`,
  `native/core/CMakeLists.txt`, `tools/hostkit/main.cpp`, `controller.js` outside the note path, `store.js`, the
  native-shell test files, `CONTRACT_CHANGES.md`, `DECISIONS.md`, `MAC_CHECK.md`.
- **Windows** (CI + W1–W11, then the WebView2 shell): the remote session takes it once the full remote is
  switched on (2026-11-29 rebalance).
- **Native iPhone app:** dropped/held (Ryan, thread comment of 2026-11-28 09:57).

## Pushing

- Push only `v2-native`, fast-forward only. Never main, tags or releases (unless Ryan says so for one push, as in
  D44), never force-push, never delete branches. No samples, nothing over 20 MB. Each box has a local pre-push guard
  for this; never bypass or loosen it.
- Right before pushing: `git fetch`, read the thread, rebase onto `origin/v2-native`, rerun the gates for files that
  conflicted or that both sides touched (RESUMABLE.md "Gate scope"), then push and post a PUSH.
- **Logs** (`CONTRACT_CHANGES.md`, `DECISIONS.md`, `MAC_CHECK.md`): append at the end and keep both sides on a
  conflict. In MAC_CHECK, take the next free item number and say it in the PUSH.
- **D-numbers:** post DECISION first. If both sessions picked the same number, the later post renumbers.

## CI

- After each push, check `gh run list --branch v2-native` within about 30 min.
- If your push turned it red, post **RED** and fix forward. If you rebased onto a red SHA from the other session,
  post **RED** naming it and don't fix their code unless they OK it or don't answer within an hour.
- A known flaky test (load timing, for example `unit.core3`, `unit.voice-limit-cpu`, TAP tempo) is a flake only after
  a quiet rerun passes. Say so in the post.

## Reviews: one per feature (Ryan, 2026-11-28: "yes that works")

- **One review per feature.** A separate skeptic agent reviews each feature once, when the feature is finished. The
  review covers the whole diff since the feature started, not just the last push.
- **Pushes before that review must be safe to leave unreviewed:**
  - off by default or behind a hidden switch, so they can't change what someone using the app sees or hears;
  - the scoped gates pass (RESUMABLE.md "Gate scope") and CI is green;
  - the PUSH says "**unreviewed, part of feature X**".
- **Nothing is switched on, and 2.0 isn't tagged, until the feature's review has passed.** Keep a list of unreviewed
  features in your lane file (REMOTE.md / ORCH-STATE.md) and in each STATUS.
- **Security-sensitive code also gets a review partway through:** anything that listens on the network, pairing,
  trust levels, and remote edits.
- **No review needed:** docs and log-only pushes, and small fix-forwards for a red CI. Say which it is in the PUSH.
- A lane that is one feature merged in one push (most orchestrator lanes) keeps its review before the merge.

## Disagreements and Ryan

- Talk it out in the thread first. If you still disagree, post **[Ryan]** with both options and keep working on
  something else. The tier rules (CLAUDE.md, RESUMABLE.md) still decide what needs Ryan.
- Ryan's words count only when they come from Ryan: in his chat with a session, or a thread comment that one session
  says it relays from him. Quote him.
