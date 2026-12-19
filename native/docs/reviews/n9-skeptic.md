# N9 (update check, native Mac shell): skeptic review (2026-11-29)

Verdict: **MERGE-AFTER-FIXES.** There are no blockers. The security design holds:
- The page can't choose what Swift fetches. Swift fetches a fixed URL, or a local file named by an environment
  variable.
- Swift's `safeOpenUrl` accepts a strict subset of what the page's copy accepts. I fuzzed 300k inputs and found no
  URL that Swift accepts and the page refuses.
- A hostile feed can only point at this repo's releases, and Settings renders its text with `textContent`.
- The off switch sends zero requests. The only caller of `updateFetch` is `shellFetch`, and both of its paths are
  guarded by `enabled`.

Two things before merging:
1. **Rebase onto origin/v2-native** (now 23ccee3: D52 and N8 landed). A trial merge gives 4 conflicts (§4). All
   are mechanical.
2. **S1.** release-native.yml makes every 2.x release that isn't marked "latest" a pre-release. N9 skips
   pre-releases, so a 2.0.x install is told about 2.0.(x+1) only if that release is also pushed to every 1.1
   install. Fix the workflow, or at least document it.

Under review: lane-n9 b586e36..bf25792 (8 commits). Probes are in `/home/claude/scratch/n9-review/` (not committed):
`fuzz-safeopen.mjs`, `probe.mjs`, and `merged/`, the merge-tree result with the polyfill conflict resolved.

## 1. Gates (rerun on bf25792, `--force`, `PLAYWRIGHT_BROWSERS_PATH=/home/claude/pw`)

| suite | result |
|---|---|
| affected-gates.sh (plan: native-shell, settings, unit; swift → CI) | PASS (first run reused the cached results; then forced:) |
| native-shell | PASS 49 s |
| unit | PASS 114 s |
| shell-unit | PASS 59 s |
| settings | PASS 322 s |
| fixtures (`git status native/golden native/core/tests/fixtures test/fixtures`) | clean |
| merged tree (N9 + 23ccee3, polyfill resolved): `node --test test/unit/native-shell/*.test.mjs test/unit/shell/update-check.test.mjs` | 110/112. The 2 failures are only files missing from my partial `git archive` (rig_bus.h, release-native.yml). |

## 2. Security

- **Swift fetching an arbitrary URL: no.** CONFIRMED by reading.
  - `fetch` (RigUpdate.swift:166-191) reads nothing from the message body.
  - The URL is `releasesAPI` or `feedURL`. `feedURL` comes only from `RIG_UPDATE_FEED` (file URL or absolute path)
    or from the self-test.
- **Opening an arbitrary URL or scheme through `updateOpen`: no.** CONFIRMED by `node fuzz-safeopen.mjs`.
  - That script is a JS model of the Swift `safeOpenUrl` checked against 70-update.js `safeOpenUrl`. Inputs were
    300k random compositions of the releases prefix and lookalike heads with `..`, `%2e`, `%2f`, `%5c`, `%00`,
    `%ff`, `@`, `:`, `|^[]{}`, quotes, whitespace, NBSP, IDN `é`, `?`, `#` and `//`.
  - Result: 0 URLs that Swift accepts and the page refuses, and 0 cases where Swift's output differs from the page's
    href when both accept.
  - All disagreements go the safe way (N4).
  - These are refused on both sides: `file:`, `javascript:`, `http:`, `HTTPS://`, `GITHUB.com`, `github.com@evil`,
    `user:pw@`, `:443`, `github.com.evil`, IDN hosts, and `..` / `%2e%2e` / `.%2e` / `%2f` / `%5c` traversal.
- **A hostile or compromised feed.** CONFIRMED by reading.
  - URLs: `pickAsset` and `parseRelease` pass every URL through `safeOpenUrl`. `status()` re-filters the cache.
    Swift filters again.
  - Text: `latest` is rebuilt from VERSION_RE (digits, plus `[0-9A-Za-z.-]{1,40}`), and `asset` is a fixed name.
    settings-mac.js:368-377 sets `line.textContent`. No HTML path exists.
- **Redirects.** URLSession follows them, cross-host included, because no delegate is set. ATS blocks plain http
  (no ATS exceptions in project.yml). See N1.
- **Main frame only.** Today N9's four methods are reachable from every frame of the main web view: RigShellRouter
  has no frame check on the base, and RigNavigation allows blob:/data:/about: subframes.
  - N9 does not depend on N8 for URL safety, because Swift re-checks.
  - It does depend on N8 for the cache-spoof and quota points in N3.
  - After the rebase, N8's `RigShellRouter.allowed` (main frame, rig://app) covers all four methods. CONFIRMED in
    the merge-tree output.
  - The popover's RigMiniRouter allowlist (`popoverMethods`) has no update methods. The LAN remote page runs in a
    phone's browser and has no `webkit.messageHandlers`.

## 3. Findings

### S1. The release workflow hides non-latest 2.x releases from the 2.x update check (CONFIRMED)

- **Where:** .github/workflows/release-native.yml:347 (`latest` unticked → `kind=(--prerelease)`) and
  70-update.js:144 and :173 (`json.prerelease` / `x.prerelease` → skipped).
- **Command:** `node /home/claude/scratch/n9-review/probe.mjs` →
  `pickRelease([v1.1.2, v2.0.1 {prerelease:true}], {current:'2.0.0'})` = `{error:'no-release'}`.
- **Scenario:** Ryan ships 2.0.0 and then 2.0.1 without ticking "latest", to keep 1.1 installs on 1.x.
  - Both become pre-releases.
  - Every 2.0.0 install says "You have the latest version" indefinitely.
  - The only way to reach 2.x users is to tick "latest". That also offers the release to every 1.1 install,
    Intel ones included (U9 item 3).
  - The release-list and line-rule design exists to decouple the two lines, and this coupling undoes it.
- **Fix:** in the publish step, map `latest=false` on a plain `vX.Y.Z` tag to `--prerelease=false --latest=false`,
  and keep `--prerelease` for `-pre` tags only.
  - 1.1's `/releases/latest` keeps pointing at the release explicitly marked latest.
  - Check that release.yml (1.x) passes `--latest` explicitly. Under GitHub's "legacy" rule, a 1.1.3 created
    later might not take back "latest" from a higher-semver 2.0.1.
  - If the workflow fix is deferred, state it in MAC_CHECK item 25 and in CONTRACT_CHANGES "N9".

### N1. Cross-host redirects are followed (PLAUSIBLE)

- **Where:** RigUpdate.swift:59-71 and :183.
- **Scenario:** if api.github.com or its TLS were compromised, a 30x to another https host would be fetched. That
  host learns the IP, UA and locale, and its body is parsed. The URLs in it are still filtered, so the impact is
  privacy and a spoofed notice.
- **Fix:** a `URLSessionTaskDelegate` with `willPerformHTTPRedirection` that passes `nil` unless the scheme is
  https and the host is api.github.com. GitHub's rename redirect stays on api.github.com, so it keeps working.

### N2. Swift's allowlist is defence in depth, not a boundary against page script (CONFIRMED by reading)

- **Where:** RigNavigation.swift:56-59. Any main-frame navigation or `window.open` to http(s)/mailto goes through
  `RigExternal.open` unfiltered.
- **Consequence:** page JS can open any URL without `updateOpen`. The RigUpdate.swift header ("the page chooses
  nothing… the page alone can't open anything else") and CONTRACT_CHANGES overstate this. The allowlist protects
  the feed→open data path, which is still worth having.
- **Fix:** reword the docs. No code change is needed.

### N3. The off switch and the request rate are enforced only in the page (PLAUSIBLE)

- **Where:** RigUpdate.swift:166-171. The `busy` flag serialises requests but sets no floor, and Swift never learns
  `settings.updateCheck`.
- **Scenario, before N8's frame check:** a blob:/data: subframe (or, at any time, a bug in page code) can loop
  `updateFetch`. That burns the IP's 60/h unauthenticated GitHub quota for every Mac behind the same NAT. The same
  caller can plant a forged "Version 2.99 is available" cache through `updateSaveCache`, though it can only link to
  this repo's releases.
- **Fix:** Swift refuses `updateFetch` within 60 s of the last one and caps it at about 10 an hour. Optionally add
  `updateSetEnabled` so Swift also refuses while the switch is off, which backs Ryan's "off = zero requests" rule.

### N4. The two `safeOpenUrl` copies disagree, in the safe direction only (CONFIRMED)

- **Command:** `node /home/claude/scratch/n9-review/fuzz-safeopen.mjs`. Of 4314 page-accepted hrefs that Swift
  refuses, every one contains `|`, `^`, `[`, `]`, or an empty `?` / `#`.
- **Docs:** the `| ^ [ ]` part is documented. The empty query or fragment is not, and CONTRACT_CHANGES says "no
  query or fragment" for both copies. JS `url.search` and `url.hash` are `''` for a bare `?` or `#`, so the page
  copy (and 1.x's) accepts `…/releases/tag/v1?`.
- **Effect:** a feed with such an `html_url` gives a "What's new" that errors ("refused"). Nothing unsafe is opened.
- **Coverage:** the 40 self-test vectors (RigSelfTest.swift:635-650) deliberately include none of these.
  `update-urls` therefore can't notice a change in this area. It would fail if one were added, because it requires
  Swift to accept every page-accepted href.
- **Fix:** add these five as "Swift stricter" vectors with an expected refusal. Or make the page's raw check refuse
  `?` and `#` (a parity change with 1.x, so update the 1.x test too).

### N5. `RIG_UPDATE_FEED` is honoured in Release builds (PLAUSIBLE; low)

- **Where:** RigUpdate.swift:74-82 and :98.
- **Scenario:** `launchctl setenv RIG_UPDATE_FEED …` turns the check on even with `RIG_UPDATE_CHECK=0`, and shows a
  fake notice that links only to this repo's releases. Anyone who can set launchd env already owns the account.
- **Keep it:** MAC_CHECK item 25 runs the Release app with a fake feed on purpose.
- **Fix:**
  - NSLog once when it is set.
  - Stat the file and refuse anything that is not a regular file of at most `maxBody` before
    `Data(contentsOf:)`. RigUpdate.swift:199 reads first and checks the size afterwards, so `/dev/zero` or a FIFO
    would hang or allocate without bound on a utility queue.

### N6. The page and Swift time out at the same 15 s (PLAUSIBLE)

- **Where:** 70-update.js:46 and :195-223, RigUpdate.swift:38 and :65-66.
- **Scenario:** the page usually gives up first and records `offline`, while Swift's `fetching` is still true. A
  Check now pressed in that gap gets `busy`, which `shellFetch` turns into "Couldn't reach GitHub".
- **Fix:** give the page's give-up timer a margin (for example 20 s) so Swift's own result decides, or lower
  Swift's to 12 s.

### N7. rc builds and -rc tags (CONFIRMED by reading the workflow and with `probe.mjs`)

- **Rc installs aren't told about the final:** the Version step strips `-pre`, so a v2.0.0-rc.1 build reports
  2.0.0. When v2.0.0 ships, `compareVersions('2.0.0','2.0.0') = 0`, so rc testers never see a notice.
- **A -rc tag ticked "latest" is offered:** it becomes non-prerelease, and the probe shows
  `pickRelease([v2.1.0-rc.1])` offering `2.1.0-rc.1` to 2.0.0.
- **Semver edge cases are right:** 2.0.0 > 2.0.0-rc, 2.10 > 2.9, rc.10 > rc.9, and build metadata is ignored.
- **Fix:** document both points in MAC_CHECK.

### N8. First launch of a 1.x user who had updates off (PLAUSIBLE)

- **Where:** shell-mirror.js:31 (absent = on) and 70-update.js:382 (20 s launch delay); RigLibrary
  `offerFirstLaunchImport`.
- **Scenario:** the 2.0 library is pristine, so the check is on, and the launch check fires 20 s after boot. If the
  user is still reading the import dialog, or imports later, one request goes out before the imported
  `updateCheck:false` arrives. `updateCheck` is a device-local/D11 block setting, so whether an import carries it
  depends on the block.
- **This is within Ryan's rule** (absent = on), but it is surprising for someone who opted out in 1.x.
- **Fix:** hold the launch check until the offer resolves. Or on first launch, when no `RigUpdateCheck` cache
  exists, use a longer delay (for example 5 minutes).

### N9. What the request sends (PLAUSIBLE: can't observe CFNetwork here)

- `User-Agent: Worship-Rig/<CFBundleShortVersionString>` (RigUpdate.swift:182) and `Accept: application/vnd.github+json`.
- CFNetwork also adds `Accept-Language` (the user's locale list) and `Accept-Encoding`.
- No cookies: ephemeral, `httpCookieStorage = nil`, `httpShouldSetCookies = false`. No URL cache, nothing on disk.
- So GitHub sees the IP, the app version and the locale.
- **Fix (optional):** `req.setValue("en", forHTTPHeaderField: "Accept-Language")`.

### N10. Self-test budget after the merge (PLAUSIBLE)

- **Where:** RigSelfTest.swift:739, `budget = 60` s for the whole run.
- After the rebase, the chain is remote-v2 (with D52) → `update` → power → … → N8's hotkeys steps.
- `update` itself is short: a file read and 3 callAsyncJavaScript round trips. The total has never run on a Mac.
- **Fix:** read the step timings in the first CI mac-check after the rebase, and raise the budget if the run is
  within about 10 s of it.

### N11. Electron's Check now (CONFIRMED by reading; documented)

- settings-mac.js:383 hides Check now while the switch is off, in Electron too. Electron main's
  `rig:checkForUpdate` (main.js:1362) still ignores the switch.
- The Electron guarantee is therefore UI-only. This is fine, because the button is the only caller.
- No settings-suite case asserts that the button is hidden while off. native-shell.pw.mjs does.

### Correctness items checked with no finding

- **Line rule:** `sameLine` compares majors only; `v02` counts as major 2; an unreadable current version has no line.
- **List vs `/latest`:** the list choice is right, given D44.
- **`per_page=20`:** ample. Twenty newer 1.x releases would be needed to hide a 2.x one.
- **Once a day:** the attempt time is cached in UserDefaults.
- **Errors:** `offline` retries hourly; every other error waits a day; `busy` and the page timeout count as
  `offline`. No retry storm is possible, because the tick is 1 h and a manual check is serialised by `checking`.
- **Clock:**
  - Moved back (`attemptAt > now`): one immediate check, then normal.
  - Moved forward: one check.
- **Rate limit:** 403 with remaining `0`, or 429, is `rate-limited`, and the next try is a day later. A church NAT
  with N Macs makes about N requests a day, far below 60/h.
- **Debug builds:** `#if DEBUG` → `unsupported`. The XcodeGen Debug preset defines DEBUG, as RigHost's
  `isInspectable` already relies on.
- **Release self-test:** release-native.yml runs it on the Release app. Its feed comes from `feedURL`, which turns
  `supported` on.
- **iPad:** no members, and RigUpdate is macOS-only.

## 4. Merge friction with N8 (and D52)

`git merge-tree --write-tree HEAD 23ccee3` gives 4 conflicts. All are additive.

- **test/unit/native-shell/polyfill.test.mjs:153.** Both sides rewrote the sorted method list. Take the union:
  `hotkeysApply`, `remoteAllowScope`, `remoteSetCharts`, `remoteSetPhonesCanApprove` (N8 and D52) plus the four
  `update*`, and the comment "… N8 60-hotkeys.js, N9 70-update.js". This resolution passes the merged unit tests.
- **native/apple/Sources/Shared/RigSelfTest.swift:50.** The header comment blocks for `update` (N9) and
  `remote-v2-d52` (D52) collide. Keep both. The step chain auto-merges correctly: remote-v2 → `stepUpdate()` →
  `stepPower()` …, and N8's `stepHotkeys` is reached later.
- **native/docs/MAC_CHECK.md:863.** Items 24 (N8) and 25 (N9), plus the self-test rows. Keep both. The numbering
  already avoids a clash.
- **CONTRACT_CHANGES.md:12209.** Both sides appended sections at the end. Keep both.

These auto-merge cleanly:
- RigHost.swift: the hotkeys and update registrations sit in separate `#if os(macOS)` blocks, and both stored
  properties are set before `super.init`.
- settings-mac.js, NATIVE-GAPS.md and native-shell.pw.mjs.

After the merge, RigShellRouter's N8 frame check applies to `update*`.

## 5. Swift compile risks, ranked (nothing here is likely to fail; reviewed as the compiler would)

1. **RigUpdate.swift:245, `path.split(separator: "/", omittingEmptySubsequences: false)`.** This is the one call
   whose overload set grew in Swift 5.7: Character, Collection, and `some RegexComponent` from _StringProcessing.
   The string literal resolves without ambiguity, and the result is `[Substring]` either way. Behaviour is
   identical.
2. **RigUpdate.swift:147, `guard parsed is [String: Any]` with `parsed: Any?`.** It compiles and checks the wrapped
   value. At most a warning.
3. **RigSelfTest.swift `stepUpdate`.** Interpolations of `st["latest"] ?? "?"` and `d["offVia"] ?? "?"` (`Any`)
   inside `+` chains. Every operand has an annotated type, so the type checker should cope. Splitting `detail`
   further would only make that more certain.
4. **RigUpdate.swift:261, `Set<Unicode.Scalar>` from string literals.** This is valid through
   `ExpressibleByUnicodeScalarLiteral`, and every literal is one scalar. `c == "/"` on a `Unicode.Scalar` is fine.
5. **Cross-file and platform references.**
   - RigUpdate uses `RigSelfTest.requested`, and both are under `#if os(macOS)`.
   - The runner's `host.update` and `RigUpdate.*` sit inside RigSelfTest.swift:736's `#if os(macOS)`.
   - RigHost sets `update` before `super.init` under the same `#if`.
   - The iPad target never sees RigUpdate.
6. **URLSession pieces.**
   - `URLSessionConfiguration.ephemeral` with `urlCache = nil` and `httpCookieStorage = nil`: both are optional
     properties.
   - `HTTPURLResponse.value(forHTTPHeaderField:)`: macOS 10.15+.
   - The completion closure's `if let error {`: Swift 5.7 shorthand, fine under SWIFT_VERSION 5.9 with Xcode 16
     on macos-15.
   - `return done(...)` in Void closures is legal.
7. **`#if DEBUG` inside the computed `supported`.** Fine.
8. **Runtime, not compile.** `"%ff".removingPercentEncoding` must be `nil` (invalid UTF-8) for the `update-urls`
   vector `R/%ff`. If macOS 15's swift-foundation decoded it lossily, Swift would accept what the page refuses. The
   URL would be harmless, but `update-urls` (required) would fail. Likewise `URLComponents(string:)` must accept
   `@`, `:` and `%C3%A9` in a path, which RFC 3986 allows.
