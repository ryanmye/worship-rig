# LANE n6 (builder): CI link-local alias (BACKLOG N-6)

Brief: `hostkit-remote-reserve2` "re-check 2 link-local" skips unless `canBind("169.254.77.2")` succeeds (only that
one address). Add the alias to lo in the Linux ctest jobs of `.github/workflows/native-core.yml` (build-test on
ubuntu-latest, sanitizers), not macOS. Verify locally skip→run, Release + ASan, then remove the alias.

- [x] workflow step (Linux only, idempotent)
- [x] build rig_hostkit_tests Release + ASan (ccache, -j2)
- [x] before: ctest -R reserve2 shows the skip line
- [x] after alias: link-local case runs and passes (Release, ASan); full ctest -R hostkit Release
- [x] remove alias; CONTRACT_CHANGES + BACKLOG tick; delete build dirs

Findings:
- Needs only 169.254.77.2 (canBind, test_remote_v2_server.cpp:3372). Before: skip MESSAGE, 0 assertions (reserve2
  311); after: 17/17 (reserve2 328/328), Release and ASan. ctest -R hostkit Release 33/33 with the alias.
- Step uses `[ -z "$(ip -4 -o addr show dev lo to …)" ]` instead of `grep -q` (SIGPIPE under pipefail) or `|| true`.
- TSan's -R list matches no hostkit test, so the alias only matters for release/ASan ctest.
- The box had no `ip` (apt iproute2) and no `ccache` (apt ccache); setup.sh installs neither.
- Unverified: sudo ip addr add on GitHub's ubuntu runner (CI proves it).

Skeptic (n6-skeptic.md): MERGE. K-1 128-char CONTRACT_CHANGES line rewrapped (573fc35); K-2 default shell is bash -e
(no pipefail), harmless; K-3 BACKLOG note: no hostkit ctest under TSan (1688f64). Before/after 0→17, reserve2 328,
hostkit 33/33 with alias; mutant (pre-S-1) killed. Unverified: sudo ip on the runner (CI only).
