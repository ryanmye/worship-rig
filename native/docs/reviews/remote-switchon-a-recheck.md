# Switch-on A fixes: skeptic re-check

Tree: `/home/claude/wt-fullpage`, branch `lane-switchon-a-fix`, head 21199c1 (4 fix commits on top of 7401586).
Checked against `native/docs/reviews/remote-switchon-a.md`.

This was a read-only review. I did not run ctest or Playwright, and nothing bound 8437 or 8438. I did these things:
- Built the hostkit libraries in `/tmp/recheck-a/build` (RelWithDebInfo).
- Wrote one PoC, `scratch/remote/recheck-a/poc_recheck.cpp`. It includes the tree's `test_remote_v2_server.cpp` for
  its helpers and uses only ephemeral ports. `build.sh` sits next to it.
- Ran `node --test` on `test/unit/remote/{full-store,remote-host,remote-ops}.test.mjs`: 72/72. These tests open no
  ports.

## Verdict: FIX-FIRST

There are two blockers. B1 is closed against the review's 4-address PoC but reopens at 24 addresses. S1 is closed for
one token but not for 8 tokens minted from one address.

| item | verdict |
|---|---|
| B1 reserve squatting | **PARTIAL (blocking)** |
| S1 per-token cap | **PARTIAL (blocking, at should-fix grade)** |
| S2 feed epoch | CLOSED |
| N1 D52 note | CLOSED (nit) |
| N2 activation is no unlock | CLOSED |
| N3 no cooldown from a phone | CLOSED |
| N4 snapshot copies | PARTIAL (follows S1) |
| static budget 800 / 429 page | CLOSED (one v1 delta, harmless) |
| S5 Charts tier under Lock | CLOSED |
| v1 / trusted regressions | one small v1 change (N-R1), no trusted regression |

---

## B1: PARTIAL. 24 or more addresses still hold the reserve

**Code.** `remote_server.cpp`:
- `:990`: in `pick()`, an unauthenticated WebSocket counts as a squatter unless it is shielded and younger than 250 ms.
- `:1292-1301`: one shielded upgrade per address per `kGraceMs` (1.5 s).
- `:998-1018`: the per-address budget (2/s, burst 4). A refusal evicts nobody (`:1019-1031`, checked).
- Constants: `remote_server.h:193-197`.

**Why it fails.** Every shield is a per-address resource, so the protection scales with the attacker's address count.
- Keeping all 4 reserve slots shielded takes 4 / 0.25 s = 16 shielded upgrades a second.
- Each address gives 1 per 1.5 s, so about 24 addresses are enough.
- A refused dial costs the attacker nothing in the reserve: `budget()` is charged only when there is a victim.
- When a slot's 250 ms runs out, the attacker's next dial takes it within milliseconds. A phone's newcomer is a
  half-head for one loop turn, so it is also the oldest squatter there.

On a typical /24 Wi-Fi, 24 IPv4 aliases are one shell loop. IPv6 makes it harder, because each /64 is one key.

**Measured.** `poc_recheck -tc='B1*'`. Same precondition as round 7: 12 healthy readers from 3 addresses. On top of
that:
- `limitLoopback = true`, so the accept budget is the LAN's 8/s, burst 30, per address;
- SO_SNDBUF 4 KB;
- each squatter re-upgrades only when its address's shield is due again (SMART);
- 10 tries each, at a phone's pace.

| squatter addresses | pairing from a fresh address | band v1 reconnect + PANIC acked | trusted reconnect | readers cut |
|---|---|---|---|---|
| 4 (the review's case) | 10/10 | 10/10 | 10/10 | 0 |
| 16 | 10/10 | 10/10 | 10/10 | 0 |
| 24 | **1/10** | **1/10** | 10/10 | 0 |
| 32 | **0/10** | **0/10** | 9/10 | 0 |
| 32, unpaced (re-dial at once) | 9/10 | 9/10 | 9/10 | 0 |

The threshold matches the arithmetic. The round-7 ctest's 4 addresses can't see this.

**Other points.**
- Loopback: the reserve budget applies to it (no `limitLoopback` bypass in `reserveAdmit`). That is fine.
- IPv6 (N-level): the key is the /64, so every IPv6 phone on the LAN shares one reserve slot (`kReservePerIp`), one
  2/s budget and one shield per 1.5 s. A single host in the /64 can spend that budget at 2/s. Today the QR offers
  IPv4 only (`remote_server.cpp:2434`), so this bites only phones that reach the Mac by `.local`.
- Trusted phone: it still gets in through the overflow slot. When an evictable reserve slot exists, though, it is now
  placed in the reserve, where churn can kill it (the 9/10). That is minor.

**Suggested fix (small).**
1. **Strike the address.** When a shielded reserve WebSocket reaches 250 ms (or its grace) without auth, mark its key
   "no shield" for about 60 s. A real page authenticates in its first round trip, so it never gets a strike.
   - The attack then needs 4 × 4/s × 60 s ≈ 960 fresh addresses, more than a /24 holds.
   - Keep the strike map past 256 entries, or evict entries without a strike first, so it can't be flushed.
2. Defence in depth for PANIC: let a newcomer from an address that holds a pairing (a token's `bindKey`, or a device's
   address) evict a shielded unauthenticated reserve socket, or give it the trusted overflow path.
3. Add the paced 32-address squatter to `hostkit-remote-round7`.

## S1: PARTIAL. 8 tokens from one address still hold all 24 slots

**The fix.**
- `capTokenSockets` (`remote_server.cpp:1041-1080`, called at `:1374` and `:1564`) caps each *token* at 3.
- The panic check, the trusted exemption and the "newcomer goes when every older one has a PANIC" branch all read
  correctly.

**The gap.**
- `Service::pair` (`remote_service.cpp:193-264`) has no limit on tokens per address. With the code, during the window,
  one address can mint up to `maxTokens` = 8 (`remote_service.h:21`). The basic-page tokens it evicts by LRU include
  band phones that are offline at that moment.
- Authed sockets still leave every per-address count (fix 8). So 8 × 3 = 24.

**Measured** (`poc_recheck -tc='S1*'`): 8 tokens from 127.0.0.2 left **24 authed sockets open**, and pairing from a
fresh address was answered **0/10**.

**Who can do it.** The review's "anyone who saw the code during the window" still can. The sniffed-token route (one
token) is closed.

**Fix.** The review's second option, as well as the per-token cap: count a non-trusted address's authed sockets past 2
(or 3) against the per-address 6. Alternatively, cap the authed non-trusted sockets per address at about 4 across
tokens. Add the 8-token case to `hostkit-remote-switchon-a`.

## S2: CLOSED

- `remote-host.js:320`: a random epoch per host.
- `:647` and `:702-703`: it goes in every ctl and snap. The server relays the page's frames verbatim; it only scans the
  head (`remote_v2.cpp:794`).
- Phone side:
  - `remote-store.js:458`: `resyncFrom` records the epoch.
  - `:595`: `keepNav` requires the same epoch.
  - `:625`: `p.seq < seq` sets `needsBase`, so the `stale` → `resync()` path (`main.js:97`) takes a whole base.
  - `:670` and `main.js:102`: a ctl of another epoch resyncs.
- An older Mac without an epoch behaves as before (null === null).
- Residual (theoretical): patches carry no epoch. A new feed's patch 1 could be taken as contiguous only by a phone
  whose base was seq 0. The new feed's first ctl then resyncs it.
- The unit tests pass.

## N1: CLOSED (nit)

`DECISIONS.md:866-874` adds the correction. `:841` still reads "only if the approver was heard from within 60 s" with
no inline pointer. Add "(struck: see D52 correction)" there, so the stale line isn't quoted alone.

## N2: CLOSED

`RigBus.swift:639-644` unlocks on `didBecomeActive` only when `sessionScreenLocked() == false`.
- In a GUI session the dictionary exists, and a missing key reads `false` (`:657-662`). So the fail-closed start can
  still end at activation, and nil (no session) stays locked.
- MAC_CHECK item 19 gained the `osascript activate` step.
- Unverified on Linux: the key's behaviour on Ryan's macOS (already a MAC_CHECK item).

## N3: CLOSED

- `remote_server.cpp:2341-2345` and `:2357-2360` call `Registry::endRequest` (`remote_v2.cpp:529-536`): no
  `startCooldown`, but `decidedAt_` is still set.
- The phone's approvals bucket (4/h, `:2332`) is spent first, so a phone's Not now can't be used for spam.
- The Mac's Not now still starts a cooldown (`:1857` → `deny`).
- Trade-off, accepted: a nuisance requester denied by a phone can ask again at once, at most 4 times an hour per
  approver.

## N4: PARTIAL

The per-token cap bounds it for one token. With S1's 8 tokens (each of them hello'd as a v2 device) it is back to
24 × ~3 MB. S1's per-address fix closes this too.

## Static budget (800 burst, HTML 429): CLOSED

- **Starvation.** The burst changes only the first spike per address. The sustained rate stays 120/s per key, and the
  reserve still refuses static GETs (`remote_server.cpp:1261-1263`), so control-plane admission doesn't depend on it.
  800 small responses take one address's 6 sockets about a second, one request per socket per loop turn. Pairing
  doesn't starve.
- **Busy page** (`remote_server.h:211-215`, `remote_server.cpp:1240-1251`):
  - It is used only for documents. It carries a meta refresh of 2 s, no script, and the response closes.
  - One tab makes 0.5 requests a second.
  - After 2 s, 240 tokens have refilled. A cache-less load (~285 requests) can then still 429 a few files. boot.js
    then reloads only once (`RELOAD_KEY`) and shows its failure. No loop, no hammering.
  - HEAD gets no body.
- **preload `WARMED`**: shared, and a failed file is removed so it can be retried. That is correct.
- **N-R1 (v1 delta, harmless).** The `!full` branch (`:1245`) also gives a v2-off `/` over budget the HTML page
  instead of JSON. Only the content type changes. `test_remote_server.cpp:530` checks the status only.

## S5: CLOSED

- **C++.** In `gate` (`remote_v2.cpp:259-266`), only `Kind::Op` with `chartsOp` passes for charts. `chartsOp` (`:233-250`)
  allows `setChart`, or `set` with exactly `songs.<id>.chart|notes` (reserved ids refused). `Kind::Act` → not-trusted.
  `Cmd` under lock → `locked` except PANIC (`:267-269`). Allow, Deny and NewCode stay trusted-only.
- **JS.** `tierError` (`remote-ops.js:422-437`) gives the same result: charts has no `act` in `TIER_TYPES` (`:388`),
  the anchored `CHARTS_PATH_RE` (`:396`), and the cmd lock rule (`:430`).
- **store.** `store.setChart` (`store.js:3232-3245`) writes `songs.<id>.chart` only. No other field of another song is
  reachable.
- **Held edits.** `holdChart` (`remote-host.js:523-569`) and `checkPending` (`:478-508`) are unchanged.
- **Note for Ryan (not a hole).** Only *charts* of the playing song are held. A charts device's `set songs.<playing>.notes`
  under Lock is written at once (`remote-host.js:1076-1078` → `runSet`), so the Mac's notes can change mid-song under
  Lock. That is consistent with "may save notes", but the summary line "a held edit on the playing song waits" applies
  to charts only.

## Regressions

- **v1 / basic page.**
  - `capTokenSockets` also runs with v2 off: the registry is empty, so every token is capped at 3 (`:1564`, `:1374`).
    Before, the per-IP 4 applied.
  - With 4 tabs on one browser (one shared token), the oldest tab gets 1013 and reconnects after 1 s
    (`app/remote/index.html:530`), which then evicts the next one: a slow churn. That is cosmetic, but it breaks
    "v2 off: nothing changes".
  - Suggest skipping the cap when `!fullOn()`, or exempting the v1 page's first 4.
  - The 429 content type is the only other v1 change (N-R1).
- **Trusted tier.** No regression. The cap skips trusted tokens. The trusted phone still gets in through overflow
  (PoC 9-10/10). The shield and budget don't apply to its authed sockets.

## Blocking before switch-on

1. **B1 residual.** Add the strike-the-address shield (or something equivalent) and the 32-address ctest.
2. **S1 residual.** Add a per-address bound on non-trusted authed sockets across tokens, and the 8-token ctest.

Recommended, not blocking: cap only with `fullOn()` (v1 invariant), the N1 inline pointer, and a doc note that notes of
the playing song are not held.

---

## Re-check 2 (0ee5cd7, on origin 8cde90d)

This round was read only: no port-binding runs, so the numbers below are arithmetic from the code, not
measurements. I read the implementer's PoC (`scratch/remote/recheck-a-fix/`) and the new ctests.

### Verdict: still FIX-FIRST, with small fixes

| item | verdict |
|---|---|
| B1 | **PARTIAL**. It holds against an attacker limited to one /24. It is open to one with about 480 or more address keys, and 169.254/16 gives any LAN host that many. The strike map can also stay full for good. |
| S1 | **PARTIAL**. 8 tokens used from 6 addresses still hold all 24 slots. |
| v1 | **CLOSED**. `remote_server.cpp:1069`: `capTokenSockets` returns unless `fullOn()`. |

### (a) Can the 2-shield cap or the strike map be turned against real pages?

**1. The shield cap can be spent by the attacker.**
- The code: `remote_server.cpp:1349-1356`, `kReserveShieldMax = 2` (`remote_server.h:207`).
- When 2 attacker shields are live, a real phone's upgrade gets **no** shield. Its unauthenticated WebSocket can then
  be pushed out at once (`pick()`, `:1014-1016`).
- With 4 slots, about 3 sockets are older than it, so it lasts about 2–3 admissions. The attacker's admissions run at
  up to 2/s per address (the reserve budget).
- To keep 2 shields live, the attacker needs 2 / 0.25 s = 8 fresh (not yet struck) addresses a second. That is about
  480 addresses a minute, because each is struck for 60 s.
- **Within a /24** (≤ ~250 addresses): it can hold the cap about half the time. A phone gets its shield on roughly half
  its tries and gets in after a retry or two. That is acceptable.
- **With ≥ ~480 keys**: the cap is held all the time. There are then ~960 admissions a second, so an unshielded phone
  lasts a few ms. A phone over Wi-Fi (101 → auth is one RTT, 10–100 ms) loses on every try: pairing and PANIC
  reconnects are locked out again.
- Where the keys come from: `isLocalIPv4` accepts **169.254/16** (`remote_net.cpp:230`). I believe macOS installs a
  169.254 link route on the Wi-Fi interface, which would make all 65 k addresses on-link for an attacker using aliases
  or raw sockets. That is unverified here; check with `netstat -rn -f inet | grep 169.254`. A /22 or larger venue
  network does the same.
- More speculative: `fe80::/10` addresses with nonzero bits 11–64 are each a separate /64 key (`remote_server.cpp:101-104`).
- The implementer's 10/10 at 32 and 64 addresses was measured on loopback. There the RTT is about 0, so the unshielded
  race is always won. It also used my paced squatter, which spends its shields slowly, so it doesn't test this case.

**2. The strike map can stay full for good (a bug, certain).**
- `shieldStruck` (`:983-987`) treats a map holding `kStrikesMax` entries as "struck" for every new key.
- Expired entries are pruned only inside `strikeShield` (`:972-981`), and only once the map is already full.
- Once 4096 strikes have accumulated, about 8.5 min at the cap's 8 strikes/s with that many keys, the map sits at 4096.
  Every address never struck before then gets no shield. That holds until some already-mapped key is shielded and
  strikes again, which real phones never do, so it lasts until the server restarts.
- The live strikes can never reach 4096 (≤ 8/s × 60 s = 480), so failing closed buys nothing.
- Fix: in `shieldStruck`, count only strikes younger than `kShieldStrikeMs` (prune there, or keep a live count).

**3. A phone with RTT over 250 ms.**
- Power-save Wi-Fi can do this now and then. The phone is struck (`:674`) even though it then authenticates, and goes
  unshielded for 60 s.
- That only matters during reserve contention, so it is acceptable. Optionally, lift the strike when the socket
  authenticates later.

**4. NAT, or several phones behind one address.**
- They already share one reserve slot (`kReservePerIp`), one 2/s budget, one shield per 1.5 s, and now one strike: one
  slow guest strikes them all.
- It is the same class as before and degrades rather than breaks. Document NAT as unsupported for the full remote.

### (b) The per-address 4 (`kMaxPairedPerIp`, `remote_server.h:202`; `trim(here…)` at `:1125`)

- One phone on the full page uses 1 socket. A 5th non-trusted phone behind one NAT address evicts the oldest with
  1013. That phone reconnects and evicts the next, so they rotate for good: at any moment one phone is reconnecting,
  and its PANIC waits for the reconnect.
- Guest networks with client isolation usually can't reach the Mac at all. A NAT'd guest network or a second router
  is the real case.
- As a security bound the 4 is weak anyway (see (c)). I would raise it to 8 (= `maxTokens`) and make the global cap
  below the bound that matters.

### (c) Bypasses left

- **S1 across addresses.**
  - v1 auth checks the token only (`:1607` `svc_.tokenValid`). The token's `bindKey` is read only for a v2 hello
    (`remote_service.cpp:326`).
  - So a code holder mints 8 tokens from one address and uses them from 6 aliases. Each token stays ≤ 3, each address
    ≤ 4, and the total is 24, with the reserve refused at `total >= maxClients()`.
  - The new ctest checks only the one-address case.
  - Fix (independent of address count): cap the non-trusted authed sockets in all at `maxClients() - kReserve` (20).
    Past it, the oldest socket of the token (or address) holding the most closes, PANIC-queued sessions excepted.
    A band of 8 phones uses ≤ 16.
- **B1**: as in (a), with ≥ ~480 keys.

### Blocking

1. **Strike map.** Count only live strikes in `shieldStruck`. This is a one-line fix.
2. **Make keys scarce.** Accept 169.254/16 as local only when the Mac itself has a 169.254 address on an interface,
   and key all of fe80::/10 as one key. Both are small, and the QR never offers either.
3. **Global non-trusted cap.** Cap non-trusted authed sockets at 20 in all, and add a ctest: 8 tokens over 6
   addresses → pairing gets in.

Not blocking: raise `kMaxPairedPerIp` to 8 once (3) is in, and add a doc line that NAT shares every per-address budget.
