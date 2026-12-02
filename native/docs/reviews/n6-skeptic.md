# N6 skeptic review: CI link-local alias (BACKLOG N-6)

Lane `lane-n6` (base `d2f1dca`; builder commits `57b613e`, `058c6cc`, `d86efb2`). Reviewed on the same cloud box
(g++-13, Release, ccache, -j2).

**Verdict: MERGE** (after the two trivial skeptic commits on the lane: K-1 fixed, K-3 BACKLOG note). The one open
item, whether `sudo ip addr add` works on GitHub's ubuntu runner, can only be proven by CI.

## Findings

- **K-1 (fixed, `573fc35`).** CONTRACT_CHANGES "N6: CI link-local alias" had one 128-character line (the
  "Unverified until pushed" bullet). Rewrapped; every added line in the lane diff is now ≤ 120.
- **K-2 (note, no change).** CONTRACT_CHANGES says the step body "was run under `bash -e -o pipefail`". A `run:` step
  with no `shell:` key runs as `bash -e {0}` on Linux, without pipefail (pipefail comes only with an explicit
  `shell: bash`; from the GitHub docs as I remember them, not re-read here, see "Unverified"). The step has no pipe,
  so this makes no difference. I ran it under plain `bash -e`: same result.
- **K-3 (BACKLOG note, `1688f64`; not fixed).** The TSan step's `-R` list matches **0** of the 33 hostkit ctests
  (checked with `ctest -N -R "<that regex>"`). The builder is right that the alias doesn't matter to TSan. It does
  mean that the hostkit server (`remote_server.cpp`: poll thread, 56 `std::thread`/`std::atomic`/`std::mutex` lines)
  never runs under TSan in CI. Nothing in BACKLOG mentioned this, so I added a "measure first" item. It is a separate
  gap from N-6.
- **O-1 (accepted).** The step is copied into two jobs (build-test, sanitizers). It is two lines plus a comment, so
  drift is a small risk. A composite action would cost more than it saves.
- **O-2 (accepted, by design).** If `ip`/`sudo` are missing or refused, the step fails the whole Linux job; it does
  not just skip one case. Simulated here: a fake `sudo` that exits 1 gives rc=1, and an empty PATH gives rc=127.
  This loud failure is what the builder intended (no `|| true`).

## Evidence

**Actions/YAML.**
- Parsed with PyYAML. Step order in build-test: checkout, setup-node, download goldens, Install ninja,
  **alias**, Configure, Build, Test. In sanitizers: … Install ninja, **alias**, ASan + UBSan, TSan.
- Both copies have the same `run` body. `if: runner.os == 'Linux'` is valid at step level in a matrix job, so the
  macos-15 leg skips the step and nothing else changes for macOS.
- sanitizers is ubuntu-only and needs no `if:`. mac-check and remote-webkit are macOS and untouched.
- No other workflow runs ctest on Linux. goldens only renders WAVs. test.yml and release-native mac/ipad are
  macos-15. release-native `release` and pages are ubuntu jobs, but neither builds or tests native/core.
- The same two jobs already run `sudo apt-get`, so sudo works on that image.
- Idempotence: I extracted the step body from the YAML and ran it twice with `bash -e`. Run 1 added the alias, run 2
  was a no-op, and both returned rc=0. Output is in `/home/claude/scratch/n6-sk/step-run.log`.

**Test side.**
- `canBind("169.254.77.2")` is an `AF_INET` bind to port 0, so a /32 on lo is enough.
- The server under test binds `o.bind = ip` with `anyPort`. The client binds the same source IP and connects.
- With the alias, `localIsLinkLocal(fd)` (getsockname on the accepted socket) sees 169.254.77.2. That is exactly the
  S-1 accept path.
- **Before/after (Release, my build):**
  - Without the alias, the case runs with **0** assertions (the skip MESSAGE).
  - With the alias, it passes **17/17**, and `ctest -R reserve2` passes **328/328** (6 cases, 208 skipped by
    filter).
  - These match the builder (0 → 17; 311 → 328).
- **Full `ctest -R hostkit`, Release, alias present: 33/33 passed** (252.6 s; builder 33/33, 254.8 s).
- **Mutation:** I changed `remote_server.cpp:859` to always drop a link-local peer (the pre-S-1 behaviour) and rebuilt.
  With the alias, the case fails at `test_remote_v2_server.cpp:3403` (`statusOf == 401`), 16/17. So the case now
  guards the fix on CI. I reverted with `git checkout` and the tree is clean.
- **Effect on other tests:**
  - `getifaddrs` appears in only one place in `native/`, `localAddresses()` in `remote_server.cpp`, used for the
    info/QR address list. It skips `IFF_LOOPBACK`, so the lo alias is never advertised or ranked.
  - Every other `canBind` skip site uses only 127.0.0.x addresses.
  - `isLinkLocalIPv4` is only applied to peer/local socket addresses, which tests set explicitly.
  - No other test under `native/core/tests` or `tools` mentions 169.254.
  - Conclusion: the alias changes no other test's behaviour, which agrees with the 33/33 above.

**Docs.**
- BACKLOG N-6 tick and CONTRACT_CHANGES section are accurate: what, why, numbers and the unverified runner permission.
  The only problem was the line length (K-1).

## Unverified

- That GitHub's ubuntu-latest runner allows `sudo ip addr add` on lo (CAP_NET_ADMIN via passwordless sudo). This is
  expected, because hosted runners are VMs and the same jobs already `sudo apt-get`. Only the first push proves it.
  On that run, check that the step log shows `169.254.77.2/32` on lo and that the ctest output no longer contains
  the skip MESSAGE.
- I did not re-read the GitHub docs on the default `bash -e {0}` shell or on passwordless sudo: fetching
  docs.github.com needed an approval that nobody answered. K-2 and the sudo expectation rest on memory and on the
  in-repo `sudo apt-get` evidence.
- I did not rerun ASan myself. The builder's ASan log shows the same 0 → 17 and 311 → 328.

Cleanup: alias removed (`lo` holds only 127.0.0.1/8), my build dir deleted, and the builder's empty
`native/core/build/` removed. Logs are in `/home/claude/scratch/n6-sk/`.
