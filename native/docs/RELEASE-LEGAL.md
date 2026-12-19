# 2.0 release: privacy and legal checklist (lane-privacy, 2026-11-29)

Not legal advice: these are the checks the code and the cited pages support, and the questions they leave for Ryan.
Marks: **[C]** checked in this tree (v2-native at 129fd9e, with N8 and N9 merged); **[V]** read on the
linked page on 2026-11-29; **[U]** not verified (from memory: check before acting on it).

## 1. Before the 2.0 tag

RELFINAL (2026-12-17, v2-native 0b604bdd): every box below but the first is satisfied by the tree (read again, not
run on a Mac): privacy.html's update-check and plugins text, `PRIVACY_URL` in Settings › About, `LICENSE` with its
Required Notice, LICENSES.md's sample, font and third-party rows (each `native/core/third_party` directory has one),
`stage-licenses.sh --check` on a fresh staging folder (14 licence files, exit 0), `git ls-files user-samples
sound-packs` empty and no `.exs` / `.logicx` / `.band` / `.aupreset` tracked, no chart in the factory songs. The
first box waits on `main`: the policy URL goes live only when `docs/site/` reaches it (Ryan's merge, D1).

- [ ] **Privacy policy URL** is live: https://ryanmye.github.io/worship-rig/privacy.html (`docs/site/privacy.html`,
  deployed by `pages.yml` with the rest of `docs/site/`, **from `main` only**: until v2-native's `docs/site` reaches
  main, the URL is a 404 and the in-app link with it). Effective date 2026-12-06 (was 2026-11-29; the plugins
  section). Re-read it against §3 if the update check, the remote or what is stored changes; a change gets a new
  effective date. If `main` moves later than that date, set the effective date to the day it moves (Ryan's call).
- [x] **The update-check text follows N9 as merged** (129fd9e): GitHub's releases API, at most once a day (the
  first check on a new Mac 5 minutes after launch), at most 1 request a minute and 10 an hour, the "Check for
  updates" switch in Settings › Mac › Updates enforced in the page and in Swift. Re-read privacy.html "The update
  check" if any of that changes.
- [x] **The plugins text follows PL7 as merged** **[C]** (5dfced5b, read from the code, not run on a Mac):
  privacy.html "Plugins (hidden developer switch)" and its line in "The short version" (effective date moved to
  2026-12-06). By default (switch off) the update check stays the only internet call. With the switch on, an
  approved integration plugin may connect only to the hosts and ports its manifest lists (`lan` or `internet`),
  shown on the install sheet first; §3 "Plugins" has the file:line facts. Re-read the page if PL6 (catalogue,
  signing) or the `net` rules change, or if plugins stop needing the switch.
- [x] **In-app link**: Settings › About, the last row "Privacy" › "Privacy policy" (`app/js/views/settings.js`
  `PRIVACY_URL`; today's and the v6 Settings share the node, and the v6 search finds "privacy"). A target=_blank
  link: the native shell opens http(s) in the browser (`RigNavigation.swift` decidePolicyFor / createWebViewWith),
  Electron through `setWindowOpenHandler`, Chrome in a tab. On the Mac: MAC_CHECK step 4 item 26.
- [x] **Licence notices in the app** (lane small2, LIC-F1): `Resources/Licenses` holds LICENSE, LICENSES.md and every
  shipped third-party licence text; `package-release.sh` fails the build otherwise (`stage-licenses.sh --check`), and
  Settings › About names the folder. Nothing to do unless a dependency is added (then a row in LICENSES.md
  "Third-party code" and its text staged).
- [x] **CC BY-SA sample attribution and share-alike** (Musyng Kite, the 21 GM samples): LICENSES.md "Musyng Kite
  soundfont samples (CC BY-SA 3.0)" keeps the attribution, the licence link and the list of modifications; the site's
  Credits repeat the notice. Share-alike: the modified samples stay under CC BY-SA 3.0 (never relicensed with the
  code's PolyForm Noncommercial), and the release notes / site must not say "all of Worship Rig is noncommercial-only"
  without that exception. Salamander (CC BY 3.0) needs attribution only; VSCO 2 CE is CC0.
- [x] **No GarageBand / Logic or Sunday Keys content** in git, the app or a release asset. Guards: `.gitignore`
  (`user-samples/`, `sound-packs/`), electron-builder `files` (`!**/user-samples/**`), and `package-release.sh`'s two
  bundle checks (no Apple / pack audio types or `pack.json`; every file under `Resources/app` and `Resources/docs` is
  tracked in git). Sunday Keys is personal content by the same rule (`native/docs/lanes/SUNDAY-KEYS.md`). Checked
  2026-11-29: `git ls-files user-samples sound-packs` is empty; no `.exs` / Sunday Keys file is tracked.
- [x] **No copyrighted songs**: the 19 factory songs (`app/js/presets.js`, also `docs/starter/
  worship-rig-starter-library.json`) are sound presets with notes written for the app; none has a chart or lyrics.
  The chart test fixtures use invented lines and "Amazing Grace" (1779, public domain). No site screenshot shows a
  chart. Keep it that way: screenshots and demo libraries with a chart use invented or public-domain text.
- [x] **US export (EAR).** Worship Rig is free, its source is public, and it implements no cryptography of its own:
  HTTPS for the update check is the OS's (`URLSession`; 1.x: Electron's Chromium), the remote is plain HTTP, SHA-1
  is used only for the WebSocket handshake and the patch-pack hash, and the remote's tokens come from the OS's CSPRNG.
  BIS, "Encryption items NOT Subject to the EAR": publicly available encryption source code, and object code whose
  source is also publicly available, are not subject to the EAR **[V]**
  (https://www.bis.gov/learn-support/encryption-controls/encryption-items-not-subject-to-ear). 15 CFR 742.15(b):
  the email notification (crypt@bis.doc.gov, enc@nsa.gov) is required only for publicly available source code that
  performs "non-standard cryptography", and (b)(1) holds even when commercial use needs a licence fee, as PolyForm
  Noncommercial's does **[V]** (https://www.law.cornell.edu/cfr/text/15/742.15). Worship Rig has no non-standard
  cryptography, so nothing is filed. Revisit if TLS, a PAKE or any own crypto is added to the remote.

## 2. App Store items, for later (not for the GitHub release)

All **[U]**: from memory, to check on Apple's current pages before a submission.
- App Store Connect needs a **privacy policy URL** (the one above) for every app.
- **App Privacy label "Data Not Collected"**: nothing is sent to Ryan. Check Apple's definition of "collect"
  against the update check (GitHub sees the IP address); an App Store build likely drops the update check anyway
  (next item).
- Mac App Store builds update through the store: the N9 update check and its Download button would have to be
  compiled out there.
- **Export compliance question**: the iPad target already has `ITSAppUsesNonExemptEncryption: false`; the Mac target
  has none yet (add it with the same value if the answer is the same: OS HTTPS only).
- **Age rating questionnaire**: no user-generated content shared with strangers, no web browsing inside the app, no
  purchases; expect the lowest rating.
- Sandboxing (Mac App Store): the remote's listening socket needs the network-server entitlement, and the My Samples
  / recordings folders under ~/Music need user-selected or music-folder access.

## 3. Data-flow facts behind privacy.html (file:line, checked 2026-11-29)

Network, Mac app 2.0:
- Update check (N9, merged): one GET of `https://api.github.com/repos/ryanmye/worship-rig/releases?per_page=20`
  (`native/apple/Sources/Shared/RigUpdate.swift:40`), ephemeral URLSession with no cookies or cache (`:88`), headers
  Accept, User-Agent `Worship-Rig/<version>` and `Accept-Language: en` (`:257-259`); a redirect is followed only to
  https://api.github.com (`:392-400`). Swift's own limits: at most 1 network request a minute and 10 an hour
  (`:58-59`, `networkAllowed`), no request while the switch is off (`fetch` `guard enabled`, `updateSetEnabled`), off
  in Debug builds, the self-test and with `RIG_UPDATE_CHECK=0` (`:143-145`). The page: once a day (`DAY_MS`), 1 h
  after an offline failure (`app/js/native-shell/70-update.js:46-47`), the launch check 20 s after launch
  (`:235`) or 5 minutes on a Mac with no cache yet (`RigUpdate.swift:62`, `info()`); macOS only (`70-update.js:38`).
  The switch: `settings.updateCheck`, absent = on (`app/js/shell-mirror.js:31`), "Check for updates" in Settings ›
  Mac › Updates (`app/js/views/settings-mac.js:339, 372`; `settings.js` places it); off hides Check now (`:394`).
  Download and What's new open only this repo's GitHub release URLs in the browser (`RigUpdate.swift`
  `safeOpenUrl`).
- Loopback only: once, 4 s after launch, `http://127.0.0.1:8437/api/health` to spot the Chrome version
  (`native/apple/Sources/Shared/RigApp.swift:412-424`, `RigAppDelegate.swift:50`).
- Web page loads: the UI is `rig://app` from the bundle (`RigSchemeHandler.swift`); any http(s) / mailto navigation is
  cancelled and handed to the system browser (`RigNavigation.swift:56-59, 92-99`). The web app fetches only
  same-origin paths; theme fonts are bundled (`app/themes/*/theme.css` `src: url('/fonts/…')`).
- No crash reporting, analytics or telemetry: no MetricKit, crash reporter, analytics or third-party SDK in
  `native/apple/Sources` or `app/` (grep, 2026-11-29). 1.x: `spellcheck: false`, no `crashReporter`
  (`main.js:983, 1428`).
- The iPad app: no update check (`70-update.js:38`), no remote (`app/js/native-shell/40-bus.js:52`), no request of its
  own.

Plugins (Mac only; checked 2026-12-06 at 5dfced5b, read from the code, not run):
- The hidden developer switch: `defaults write com.ryanmye.worshiprig.native RigPluginDeveloper -bool true`, read
  once at launch; off, RigHost makes no RigPlugins, so nothing is listed, loaded or started
  (`native/apple/Sources/Shared/RigPluginPolicy.swift:289-296`).
- Only the integration kind may ask for `net` (`RigPluginManifest.swift:147-151`, `permissionsByKind`). Each entry
  is `{proto, host, port, scope}`, proto ws / wss / http / https, scope `lan` or `internet` (`:600-625`); under
  `lan` a literal host must be an address, a `.local` or a single-label name, else a `$setting:` field the user
  fills in (`:621`).
- After DNS, every address must be in the entry's scope: `lan` = private, link-local or ULA; `internet` = public
  unicast only (`RigPluginNetPolicy.swift:160-166`); the Mac's own addresses are never a target (`:406-420`).
- The install sheet lists each entry: "Connect to <host or the setting's address>, port <n>, on your local network /
  the internet" (`app/js/shared/plugin-sheet.js:104-118`), and a plugin starts only once everything it asks for is
  approved (`RigPlugins.swift:370`, "needs approval").
- What a plugin may read and so send: the `read` topics song, setlist, snapshot, transport, lock, library.index and
  library.charts (`RigPluginManifest.swift:142-143`). Storage: plugins under
  `~/Library/Application Support/Worship Rig Native/Plugins` (`RigPluginStore.swift:4`), settings in UserDefaults
  `rigPlugins.<id>`, secrets in the Keychain (`RigPlugins.swift:392, 422`).
- An outgoing connection to a local address can show macOS's Local Network prompt (TN3179, below); MAC_CHECK 35
  notes its text.

The remote (Mac only):
- Off by default; on/off, "Full remote (beta)" and "Phones can approve requests" are the only remote values saved
  (UserDefaults `rig.remote.enabled.v1`, `rig.remote.v2.v1`, `rig.remote.phonesCanApprove.v1`:
  `native/apple/Sources/Shared/RigBus.swift:52-58`); left on, it starts again at launch (`RigBus.swift:117`).
- Listens on 8450–8459 (`native/core/src/hostkit/remote_server.h:43`); a peer that is not loopback, RFC 1918,
  link-local, CGNAT, ULA is closed without a reply (`remote_server.cpp:770-773`, `peerOf` `:79`). No Bonjour (grep).
- Pairing: 6-digit code, open 5 minutes (`remote_service.h:26`); tokens in memory only (native/docs/lanes/REMOTE.md
  §2.3). Device registry: name, token, tier, the address it paired from, last seen (`remote_v2.h:160-180`), reported to
  Settings as name / address / tier / `lastSeenSec` (`remote_v2.cpp:662-690`); never saved (REMOTE-FULL.md §4.10).
  Full access ends after 12 h idle or 24 h (`remote_v2.h:77, 80`).
- What a device gets: basic page `{song, snapshot, snapshotCount, droneOn, locked, audio}` (REMOTE.md §2.3 "View");
  Full remote: the library minus hidden settings (`app/js/remote-host.js:255-259, 615`), held in a memory store on the
  device (`app/remote/full/remote-store.js:143`). The device's localStorage keeps the token
  (`app/remote/index.html:134`), its name (`app/remote/full/panels.js:18`) and its own view settings.
- Plain HTTP on the LAN (REMOTE-FULL.md §4.10 "Cleartext").

On disk (`native/apple/Sources/Shared/RigPaths.swift:1-11`): recordings `~/Music/Worship Rig/`, backups
`~/Library/Application Support/Worship Rig Native/backups/` (newest 10, `RigLibrary.swift:30`), My Samples and patch
packs `~/Music/Worship Rig/Samples/`, the merged samples manifest in Application Support; iPad under Documents. The
library is the page's localStorage (`RigLibrary.swift:1-4`). The 1.x backups are read on this Mac for the import offer
(`RigLibrary.swift:108-116`). The update cache: UserDefaults `RigUpdateCheck` (`RigUpdate.swift:54`).

1.x / Chrome: server on 127.0.0.1 (`server.js:714`); update check `releases/latest` (`update-check.js:10, 12`),
installed app only (`main.js:1277`), its own in-memory session (`main.js:1286`); Chrome has no `window.rig`, so no
update check (`shell-mirror.js`).

The site (`docs/site/`): no `<script>`, iframe or third-party host; fonts in `docs/site/fonts/` (`style.css:15-24`).
GitHub Pages logs visitors' IP addresses for security **[V]**
(https://docs.github.com/en/pages/getting-started-with-github-pages/about-github-pages); GitHub General Privacy
Statement **[V]** (https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).

Local Network privacy: listening for and accepting incoming TCP connections does not need the Local Network
permission (macOS 15+, iOS 14+); outgoing connections to local addresses, Bonjour and `.local` lookups do **[V]**
(Apple TN3179, https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy). The
remote only accepts, so no prompt is expected; `project.yml` carries an `NSLocalNetworkUsageDescription` anyway.

## 4. Copyright note for users (on privacy.html)

"Your songs and copyright": the app ships no songs; charts and lyrics users import or share through the remote are
theirs to license, usually through CCLI (Church Copyright License; SongSelect for charts) or the publisher. Planning
Center's summary lists the CCLI Church Rehearsal License as covering copies of commercial **audio** recordings, not
charts **[V]** (https://help.planningcenter.com/en/copyright-concerns.html), so the page does not name it for
sharing charts. Which CCLI licence covers giving chord charts to the band is **[U]**: Ryan to confirm with CCLI if
the page should name one.
