# LANE n6 (builder): CI link-local alias (BACKLOG N-6)

Brief: `hostkit-remote-reserve2` "re-check 2 link-local" skips unless `canBind("169.254.77.2")` succeeds (only that
one address). Add the alias to lo in the Linux ctest jobs of `.github/workflows/native-core.yml` (build-test on
ubuntu-latest, sanitizers), not macOS. Verify locally skip→run, Release + ASan, then remove the alias.

- [ ] workflow step (Linux only, idempotent)
- [ ] build rig_hostkit_tests Release + ASan (ccache, -j2)
- [ ] before: ctest -R reserve2 shows the skip line
- [ ] after alias: link-local case runs and passes (Release, ASan); full ctest -R hostkit Release
- [ ] remove alias; CONTRACT_CHANGES + BACKLOG tick; delete build dirs

Findings:
