# UPDURL skeptic review

Lane `lane-updurl` on `origin/v2-native` 7052742e (builder commits aba2fee, b206b4f, ebc25d6, 5bd91b2). Reviewed
2026-12-02 by reading, plus a Python port of `safeOpenUrl` / `plainSegment` (base and fix) fed with the page's real
verdicts from Node. No Swift toolchain here: the compile and the real run are CI `mac-check` only.

## Verdict: MERGE

The fix is refuse-more only, sits on the one path every segment takes, refuses nothing the release workflow can
produce, and makes `update-urls` WebKit-independent on Safari-18 and Safari-26 WebKit. Three trivial fixes are
committed on the lane (K-2, K-4, K-6). Nothing blocks.

## Evidence

- Harness: `/home/claude/scratch/updurl-skeptic/` (`vectors.mjs` pulls the probe's 40 + 5 vectors out of
  RigSelfTest.swift and runs them through 70-update.js's `safeOpenUrl` on Node 22.23.5 → `page-node.json`;
  `port.py` is a line-for-line port of the Swift; `run.py` replays `stepUpdate`'s `update-urls` loop). Run:
  `python3 -I run.py`.
- Port fidelity: allowedInURL set, `hasPrefix` (all-ASCII by then), `dropFirst(prefix.count)`, the `/` split with
  the first (empty) segment dropped, `%XX` decode with `i + 2 < count`, the UTF-8 round trip (Python strict decode
  rejects the same overlongs / surrogates / > U+10FFFF as Swift's repairing decoder), `.`/`..`, `/ \` C0 DEL.
- Replay of `update-urls` (40 page vectors + 5 stricter), WebKit-26 simulated by encoding `^` in the href path:

  | code | WebKit 15 (20621, raw `^`) | WebKit 26 (`^` → `%5E`) |
  |---|---|---|
  | base 7052742e | 0 mismatches | 1: `accepted the stricter case …/releases/a%5Eb` (Ryan's failure, reproduced) |
  | lane | 0 | 0 |

- Swift-only vectors: on the base 8 of 11 refuse vectors are accepted (every percent-encoded one: `%5E %5e %7C %7c
  %5B %5D`, `/tag/v1%5E`, `/download/%5B1%5D/x.dmg`), 3 raw ones refused by `allowedInURL`; on the lane all 11
  refused. All 6 accept vectors return the input unchanged on both. So the new vectors fail first on any WebKit.

## Findings

### K-1. No legitimate feed URL is newly refused (CONFIRMED, no action)

- Tags: release-native.yml:111 requires `^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$`; git refnames also forbid
  `^ [`. Assets are fixed names (release-native.yml:357-358: `Worship-Rig-arm64.dmg/.zip`, `SHA256SUMS`,
  `worship-rig-starter-library.json`). Port: `-rc.1`, `-beta.2`, `+build.5`, `%2Bbuild.5`, `caf%C3%A9`, `%E2%9C%93`,
  `/latest`, `/expanded_assets/…`, every asset path: accepted on base and lane alike.
- Placement: `plainSegment` has one caller, `safeOpenUrl`'s per-segment loop; `safeOpenUrl`'s only production caller
  is `openURL` (`updateOpen`). Every segment after `githubOrigin` passes through it.

### K-2. A changed Swift line was 165 characters (FIXED, 160ef88)

RigSelfTest.swift header ("update-urls … update-off") — wrapped. The MAC_CHECK table row is long, as every row of
that table already is.

### K-3. Other encodings: nothing N4 meant to refuse still gets through (CONFIRMED, informational)

- `%255E` → decodes once to literal `%5E` (bytes `% 5 E`): accepted, as before. Not a `^`: GitHub sees `%5E` text.
  Single-level decoding matches the page (`decodeURIComponent`) and the browser.
- Overlong `^` (`%C1%9E`, `%E0%81%9E`): refused by the UTF-8 round trip on base and lane.
- Full-width `＾` (`%EF%BC%BE`): accepted on both; it is an ordinary letter-like character, like `café`.
- Query/fragment: raw `? #` never pass `allowedInURL`, so a decoded `| ^ [ ]` can only sit in a path segment;
  `%3F` / `%23` decode to literal path characters and are accepted (as before, and by the page).
- Residual inconsistency (no action): decoded `{ } \` " < >` and space are still accepted while their raw forms are
  refused. The lane closes only N4's four, which is what the WebKit change exposed; WebKit already encodes those
  others, so they were never in the stricter-case set. A future WebKit that encodes `|` or `[ ]` too (both are only
  in whatwg's userinfo set today) is already covered.

### K-4. update.test.mjs:329 depended on Node keeping a raw `^` (FIXED, 2f98b4c)

The N4 test asserted `/[?#|^[\]]/` on the page's href of `…/a^b`. whatwg/url's path percent-encode set now contains
U+005E, so a Node whose URL parser (ada) catches up would serialise `…/a%5Eb` and fail it. Now
`/[?#|^[\]]|%5E/i`. `node --test test/unit/native-shell/update.test.mjs test/unit/shell/update-check.test.mjs`:
40 / 40.

### K-5. Docs accurate; one nuance (informational)

- CONTRACT_CHANGES / MAC_CHECK / doc comments match the code and the trace (17 vectors, 11 + 6, 8 newly refused).
- Safari 26 also ships for macOS Sequoia and Sonoma, and installing it updates the system WebKit, so "macOS 26.4" is
  incidental: a macOS 15 runner image that picks up Safari 26 would have failed the base the same way. CI's WebKit
  20621.x is Safari 18. With the fix it no longer matters; the detail now logs the WebKit `CFBundleVersion`.
- The other Safari 26 URL fixes (opaque-path round trip, host/hostname setters and `@`, Windows drive letters after
  `file:///`) touch none of the 40 vectors: all are `https://` hierarchical URLs, none use setters, and the `file:`
  vector is refused by the page's prefix check before parsing.

### K-6. Detail string had "disagree ; page hrefs" (FIXED, fe816db)

Cosmetic: moved the spaces. Nothing parses the detail (grep of tools/ and test/).

### K-7. Swift compile risk by reading: low (UNVERIFIED until CI)

- `for b in out where … { return false }` sits in `plainSegment`'s body after the existing identical loop; `b` is
  `UInt8` against integer literals.
- `Bundle(identifier:)?.infoDictionary?["CFBundleVersion"] ?? "?"` is `Any`, interpolated: the base already has the
  identical line (RigSelfTest.swift:3187 at 7052742e), which builds in CI.
- `String(href.dropFirst(rel.count))` (Substring → String), `[String]` interpolation, `var urlsDetail +=` with a
  ternary (assignment binds loosest): fine. No unused bindings; no duplicate names in the closure scope.
- No `SWIFT_TREAT_WARNINGS_AS_ERRORS` / `-warnings-as-errors` in project.yml, tools/mac or the workflows.

## Unverified

- Swift compile and the self-test run (CI `mac-check`, macOS 15 / WebKit 20621); a run on Safari-26 WebKit (Ryan's
  Mac) is the real proof the required check is green again.
- whatwg/url PR #846 / issue #607 numbers (from the investigator notes): github.com was not reachable from here.
  Confirmed instead: the WHATWG URL Standard's path percent-encode set lists U+005E; WebKit bug 289083
  "Percent-encode ^ in non-opaque URL paths", 291614@main, 2025-03-05; Safari 26 release notes, URLs: "Fixed
  percent-encoding `^` in non-opaque URL paths. (146233526)".
