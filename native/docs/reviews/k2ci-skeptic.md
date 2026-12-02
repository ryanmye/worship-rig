# K2CI skeptic review (WIP)

Lane K2CI, branch `lane-k2ci` on `origin/v2-native` `7a0721c2` (commits 91e6150, 582646a, e7d8a25, 9b15cc4,
33ab67f). Verdict: pending.

## Status

- [ ] Memory bound PoC (per socket, per server; slow reader; base path)
- [ ] Failing-first on `62529b3f` (= `7a0721c` for `native/core`)
- [ ] CI signature under netns + `tbf` (2, 4 mbit), lane passes there
- [ ] Gates: g++ Release, clang++-20 `-Werror`, fixtures
- [ ] Docs
