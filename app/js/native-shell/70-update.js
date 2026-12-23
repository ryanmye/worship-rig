// Native shell, document-start script 70 (lane N9; NATIVE-GAPS row 1d "Update check", CONTRACT_CHANGES "N9: update
// check (native shell)"): Settings › About's "Version x is available — Download" in the Mac app. Swift side: RigUpdate
// (a RigShellFeature, native/apple/Sources/Shared/RigUpdate.swift). The iPad app is installed from Xcode (MAC_CHECK
// step 5) and has nothing to download: nothing here runs there, so Settings shows no update rows.
//
// The checker is 1.x's (update-check.js: once a day, the cache, the quiet automatic errors, Check now, the URL
// allowlist), ported function for function so it runs in the page; test/unit/shell/update-check.test.mjs runs 1.x's
// cases against both modules (__rigShell.updateCore is this file's core). Two differences, both N9's:
//   - the line rule: only releases of the running version's major count (`sameLine`): the 2.x app is never offered a
//     1.x release, and a 1.x version would never be offered a 2.x one. 1.x's /releases/latest can be a 1.x release
//     (1.1.2 published after 2.0, D44), so the feed is the release list (LATEST_API) and the core picks the newest
//     release of the line from it (`pickRelease`; a single release object, as /releases/latest or a test feed gives,
//     works too).
//   - the request is the shell's (`updateFetch`): Swift GETs the one fixed GitHub URL (or RIG_UPDATE_FEED, a file URL,
//     for tests), so the page can't point it anywhere else; the page parses the answer.
// Download opens the release's .dmg (Worship-Rig-arm64.dmg, else the .zip: N10's names, package-release.sh) in the
// browser, and Swift opens only what its own copy of safeOpenUrl accepts (`updateOpen`). AUTOUPDATE (2.0.2): "Update
// and restart" (rig.installUpdate) asks Swift to install; Swift picks the release, downloads and checks it and
// restarts into it (RigUpdate.swift / RigUpdateInstall.swift). The page sends no URL and only shows the progress.
//
//   rig.setUpdateCheck(on)   → Promise<UpdateStatus | {error}>   shell-mirror.js mirrors settings.updateCheck (absent
//                              = on); turning on schedules the launch check if one is due (≤ 1 a day)
//   rig.checkForUpdate()     → Promise<UpdateStatus>             Check now (ignores the once-a-day limit; nothing
//                              while the switch is off: no request at all then)
//   rig.getUpdateStatus()    → Promise<UpdateStatus>             {enabled, supported, current, state, latest, pageUrl,
//                              downloadUrl, asset, checkedAt, error}; state unsupported | checking | update | latest |
//                              idle (1.x's shape)
//   rig.onUpdateStatus(cb)   → unsubscribe; cb(UpdateStatus) on every change
//   rig.openUpdate(kind)     → Promise<{ok, url} | {error}>      'download' (falls back to the release page) | 'page'
//   rig.installUpdate()      → Promise<UpdateStatus>             AUTOUPDATE: one-click install; every UpdateStatus
//                              carries install {can, reason, state, progress, received, total, version, error,
//                              detail, last}: state idle | checking | downloading | verifying | restarting | failed;
//                              `last` = the helper's result from the update before this launch ({result, detail})
// Swift methods: updateInfo → {current (CFBundleShortVersionString), arch, supported, launchDelayMs, cache (JSON text
// or null)}; updateSetEnabled {on}; updateFetch → {status, body, rateRemaining} | {error}; updateSaveCache {cache};
// updateOpen {url}; updateInstall / updateInstallStatus → the install state. Swift keeps its own copy of the switch,
// a request floor (60 s, 10 an hour) and the URL allowlist, so none of the off rule, the rate or the open rests on
// this page alone.
// The Windows app (native/windows/src/update): the same methods. Its shell gives a list of the windows- releases
// alone, their tags as plain versions and their setup.exe under one name; arch is 'windows-x64'.
(function () {
  'use strict';
  var w = window;
  var rig = w.rig;
  var shell = w.__rigShell;
  if (!rig || rig.shell !== 'native' || !shell || typeof shell.call !== 'function') return;
  if (rig.platform !== 'macos' && rig.platform !== 'windows') return;
  if (typeof rig.setUpdateCheck === 'function') return; // injected once per document

  // ---- 1.x update-check.js, constant for constant (the test checks REPO / RELEASES_PAGE / DAY_MS against it)
  var REPO = 'ryanmye/worship-rig';
  // N9: the release list, not /releases/latest (see the header); 20 is months of releases of both lines
  var LATEST_API = 'https://api.github.com/repos/' + REPO + '/releases?per_page=20';
  var RELEASES_PAGE = 'https://github.com/' + REPO + '/releases';
  var DAY_MS = 24 * 60 * 60 * 1000;
  var OFFLINE_RETRY_MS = 60 * 60 * 1000;
  // n9-skeptic N6: 1.x waits 15 s; the page waits longer than Swift's own 15 s (RigUpdate.timeout), so Swift's
  // answer decides and a Check now never meets a request still running in Swift
  var GIVE_UP_MS = 20000;
  /** The most entries of a release list looked at (the API pages at 100). */
  var MAX_RELEASES = 100;
  var VERSION_RE =
    /^\s*v?(\d{1,6})(?:\.(\d{1,6}))?(?:\.(\d{1,6}))?(?:-([0-9A-Za-z.-]{1,40}))?(?:\+[0-9A-Za-z.-]*)?\s*$/;
  var GITHUB = 'https://github.com';
  var RELEASES_PATH = '/' + REPO + '/releases';

  var isObj = function (v) { return !!v && typeof v === 'object' && !Array.isArray(v); };

  function parseVersion(s) {
    if (typeof s !== 'string') return null;
    var m = VERSION_RE.exec(s);
    if (!m) return null;
    return { nums: [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)], pre: m[4] || '' };
  }

  function compareVersions(a, b) {
    var x = parseVersion(a);
    var y = parseVersion(b);
    if (!x || !y) return x ? 1 : y ? -1 : 0;
    for (var i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] > y.nums[i] ? 1 : -1;
    if (x.pre === y.pre) return 0;
    if (!x.pre) return 1;
    if (!y.pre) return -1;
    var pa = x.pre.split('.');
    var pb = y.pre.split('.');
    for (var j = 0; j < Math.max(pa.length, pb.length); j++) {
      if (pa[j] === undefined) return -1;
      if (pb[j] === undefined) return 1;
      var na = /^\d+$/.test(pa[j]);
      var nb = /^\d+$/.test(pb[j]);
      if (na && nb && Number(pa[j]) !== Number(pb[j])) return Number(pa[j]) > Number(pb[j]) ? 1 : -1;
      if (na !== nb) return na ? -1 : 1;
      if (pa[j] !== pb[j]) return pa[j] > pb[j] ? 1 : -1;
    }
    return 0;
  }

  /**
   * N9: a release is on the running version's line when both parse and their majors are equal (tags v2.* for the
   * 2.x app, release-native.yml; v1.* for 1.x, release.yml). An unreadable current version has no line.
   */
  function sameLine(tag, current) {
    var t = parseVersion(tag);
    var c = parseVersion(current);
    return !!t && !!c && t.nums[0] === c.nums[0];
  }

  function buildArch(arch, translated) {
    if (arch === 'windows-x64') return arch;
    return arch === 'arm64' || translated === true ? 'arm64' : 'x64';
  }

  /** v11-review-fixes R-5, unchanged: the URL to open, or null (RigUpdate.safeOpenUrl is the Swift copy). */
  function safeOpenUrl(u) {
    if (typeof u !== 'string' || u.length > 2048 || /[\s"'<>\\\x00-\x1f\x7f]/.test(u)) return null;
    if (u.indexOf(GITHUB + '/') !== 0) return null;
    var url;
    try {
      url = new w.URL(u);
    } catch (e) {
      return null;
    }
    if (url.origin !== GITHUB || url.username || url.password || url.port || url.search || url.hash) return null;
    var raw = u.slice(GITHUB.length).split(/[?#]/)[0];
    var segs = raw.split('/').slice(1);
    for (var i = 0; i < segs.length; i++) {
      var d;
      try {
        d = decodeURIComponent(segs[i]);
      } catch (e) {
        return null;
      }
      if (d === '.' || d === '..' || /[/\\\x00-\x1f\x7f]/.test(d)) return null;
    }
    var path = url.pathname;
    if (path !== RELEASES_PATH && path.indexOf(RELEASES_PATH + '/') !== 0) return null;
    return url.href;
  }
  var openable = function (u) { return safeOpenUrl(u) !== null; };

  function pickAsset(assets, arch) {
    if (!Array.isArray(assets)) return null;
    var names = arch === 'windows-x64' ? ['Worship-Rig-Windows-x64-setup.exe']
      : ['Worship-Rig-' + arch + '.dmg', 'Worship-Rig-' + arch + '.zip'];
    for (var i = 0; i < names.length; i++) {
      var name = names[i];
      for (var j = 0; j < assets.length; j++) {
        var a = assets[j];
        if (a && a.name === name && openable(a.browser_download_url)) {
          return { name: name, url: safeOpenUrl(a.browser_download_url) };
        }
      }
    }
    return null;
  }

  /** 1.x's, plus the line rule: a release of another major is no release of ours (null). */
  function parseRelease(json, o) {
    if (!json || typeof json !== 'object' || json.draft || json.prerelease) return null;
    var v = parseVersion(json.tag_name);
    if (!v || !sameLine(json.tag_name, o.currentVersion)) return null;
    var latest = v.nums.join('.') + (v.pre ? '-' + v.pre : '');
    var asset = pickAsset(json.assets, o.arch);
    return {
      latest: latest,
      update: compareVersions(latest, o.currentVersion) > 0,
      pageUrl: safeOpenUrl(json.html_url) || RELEASES_PAGE,
      downloadUrl: asset ? asset.url : null,
      asset: asset ? asset.name : null,
    };
  }

  /**
   * N9: the feed's JSON → parseRelease's answer or {error}. A list (the API's /releases): the newest published
   * (non-draft, non-prerelease) release of the line; none of the line = 'no-release' (counts as up to date, as an
   * empty repo does in 1.x). One release object (/releases/latest, a test feed): parseRelease, except that a release
   * of another line is 'no-release' too, not 'bad-response'.
   */
  function pickRelease(json, o) {
    var seen = false;
    if (Array.isArray(json)) {
      var best = null;
      var n = Math.min(json.length, MAX_RELEASES);
      for (var i = 0; i < n; i++) {
        var x = json[i];
        if (!isObj(x) || !parseVersion(x.tag_name)) continue;
        seen = true;
        if (x.draft || x.prerelease || !sameLine(x.tag_name, o.currentVersion)) continue;
        // INTEL (D93): the Intel files are attached after the arm64 ones, or not at all: no files, no offer
        if (o.arch === 'x64' && !pickAsset(x.assets, 'x64')) continue;
        if (!best || compareVersions(x.tag_name, best.tag_name) > 0) best = x;
      }
      if (best) return parseRelease(best, o) || { error: 'bad-response' };
      return seen || json.length === 0 ? { error: 'no-release' } : { error: 'bad-response' };
    }
    var r = parseRelease(json, o);
    if (r) return r;
    var other = isObj(json) && !json.draft && !json.prerelease && !!parseVersion(json.tag_name);
    return { error: other ? 'no-release' : 'bad-response' };
  }

  function isCheckDue(cache, now) {
    var at = cache && Number(cache.attemptAt);
    if (!Number.isFinite(at) || at <= 0 || at > now) return true;
    return now - at >= (cache.error === 'offline' ? OFFLINE_RETRY_MS : DAY_MS);
  }

  /**
   * One request to the feed; never rejects (1.x's error codes). 1.x aborts the fetch after 15 s; a shell request
   * can't be aborted here (Swift has its own 15 s timeout), so the page stops waiting after 20 s instead.
   */
  function fetchLatest(o) {
    var timer = null;
    var give = new Promise(function (resolve) {
      if (typeof w.setTimeout === 'function') {
        timer = w.setTimeout(function () { resolve({ error: 'offline' }); }, o.timeoutMs || GIVE_UP_MS);
      }
    });
    var work = Promise.resolve().then(function () {
      return o.fetch(o.url || LATEST_API, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Worship-Rig/' + o.currentVersion },
      });
    }).then(function (res) {
      if (res.status === 404) return { error: 'no-release' };
      var h = res.headers && typeof res.headers.get === 'function' ? res.headers : null;
      var remaining = h ? h.get('x-ratelimit-remaining') : null;
      if (res.status === 429 || (res.status === 403 && remaining === '0')) return { error: 'rate-limited' };
      if (!res.ok) return { error: 'bad-response' };
      return Promise.resolve().then(function () { return res.json(); }).then(function (json) {
        return pickRelease(json, o);
      }, function () {
        return { error: 'bad-response' };
      });
    }, function () {
      return { error: 'offline' };
    });
    return Promise.race([work, give]).then(function (r) {
      if (timer !== null && typeof w.clearTimeout === 'function') w.clearTimeout(timer);
      return r;
    });
  }

  /** 1.x's createUpdateChecker, the same options and members. */
  function createUpdateChecker(o) {
    var now = o.now || function () { return Date.now(); };
    var later = o.setTimeout || function (fn, ms) { return w.setTimeout(fn, ms); };
    var cancel = o.clearTimeout || function (h) { w.clearTimeout(h); };
    var launchDelayMs = o.launchDelayMs === undefined || o.launchDelayMs === null ? 20000 : o.launchDelayMs;
    var tickMs = o.tickMs === undefined || o.tickMs === null ? 60 * 60 * 1000 : o.tickMs;
    var enabled = false;
    var checking = false;
    var timer = null;
    var manualError = null;
    var cache = o.readCache() || null;

    function status() {
      var c = cache || {};
      // N9: a cached version of another line (an app moved to a new major) is not known
      var known = !!c.latest && !!parseVersion(c.latest) && sameLine(c.latest, o.currentVersion);
      var update = known && compareVersions(c.latest, o.currentVersion) > 0;
      return {
        enabled: enabled,
        supported: !!o.supported,
        current: o.currentVersion,
        state: !o.supported ? 'unsupported' : checking ? 'checking' : update ? 'update' : known ? 'latest' : 'idle',
        latest: known ? c.latest : null,
        pageUrl: (update && safeOpenUrl(c.pageUrl)) || RELEASES_PAGE,
        downloadUrl: (update && safeOpenUrl(c.downloadUrl)) || null,
        asset: update ? c.asset || null : null,
        checkedAt: Number.isFinite(c.checkedAt) ? c.checkedAt : null,
        error: manualError,
      };
    }
    function push() {
      var s = status();
      if (o.onStatus) o.onStatus(s);
      return s;
    }

    function run(manual) {
      if (!o.supported || checking) return Promise.resolve(status());
      checking = true;
      if (manual) manualError = null;
      push();
      var at = now();
      return fetchLatest(o).then(function (r) {
        checking = false;
        if (r.error && r.error !== 'no-release') {
          cache = Object.assign({}, cache || {}, { attemptAt: at, error: r.error });
          if (manual) manualError = r.error;
        } else {
          var latest = r.error ? o.currentVersion : r.latest;
          cache = { attemptAt: at, checkedAt: at, error: null, latest: latest, pageUrl: r.pageUrl || RELEASES_PAGE,
            downloadUrl: r.downloadUrl || null, asset: r.asset || null };
          manualError = null;
        }
        try {
          o.writeCache(cache);
        } catch (e) {
          /* a cache that can't be saved only means one more check next launch */
        }
        return push();
      });
    }

    function schedule(ms) {
      if (timer) cancel(timer);
      timer = later(tick, ms);
    }
    function tick() {
      timer = null;
      if (!enabled) return Promise.resolve();
      var p = isCheckDue(cache, now()) ? run(false) : Promise.resolve();
      return p.then(function () {
        if (enabled) schedule(tickMs);
      });
    }

    return {
      setEnabled: function (on) {
        var next = !!on && !!o.supported;
        if (next && !enabled) schedule(launchDelayMs);
        if (!next && timer) {
          cancel(timer);
          timer = null;
        }
        enabled = !!on;
        return push();
      },
      checkNow: function () { return run(true); },
      status: status,
      urlFor: function (kind) {
        var s = status();
        var u = kind === 'download' ? s.downloadUrl || s.pageUrl : s.pageUrl;
        return safeOpenUrl(u);
      },
      dispose: function () {
        enabled = false;
        if (timer) cancel(timer);
        timer = null;
      },
    };
  }

  shell.updateCore = {
    REPO: REPO, LATEST_API: LATEST_API, RELEASES_PAGE: RELEASES_PAGE, DAY_MS: DAY_MS,
    OFFLINE_RETRY_MS: OFFLINE_RETRY_MS, parseVersion: parseVersion, compareVersions: compareVersions,
    buildArch: buildArch, pickAsset: pickAsset, parseRelease: parseRelease, isCheckDue: isCheckDue,
    fetchLatest: fetchLatest, createUpdateChecker: createUpdateChecker, safeOpenUrl: safeOpenUrl,
    sameLine: sameLine, pickRelease: pickRelease,
  };

  // ---- the page's members over RigUpdate

  /** The shell's request as a fetch Response (status, ok, headers.get, json()); a shell error is a network error. */
  function shellFetch() {
    return shell.call('updateFetch').then(function (r) {
      if (!isObj(r) || typeof r.status !== 'number') throw new Error((r && r.error) || 'no answer');
      var rate = typeof r.rateRemaining === 'string' ? r.rateRemaining : null;
      return {
        status: r.status,
        ok: r.status >= 200 && r.status < 300,
        headers: { get: function (k) { return String(k).toLowerCase() === 'x-ratelimit-remaining' ? rate : null; } },
        json: function () { return Promise.resolve().then(function () { return JSON.parse(String(r.body)); }); },
      };
    });
  }

  var statusCbs = [];
  function emit(s) {
    statusCbs.slice().forEach(function (cb) {
      try { cb(s); } catch (e) { console.warn('[rig] update status handler failed', e); }
    });
  }

  // ---- AUTOUPDATE (2.0.2): the one-click install's state, polled from Swift while it runs
  var INSTALL_POLL_MS = 300;
  var WORKING = { checking: true, downloading: true, verifying: true, restarting: true };
  var place = { can: false, reason: 'unsupported', last: null }; // from updateInfo
  var inst = { state: 'idle' };
  var polling = false;
  var installCore = null; // the checker, once made

  /** The page's UpdateStatus plus `install` (a copy: callers can't change the shared state). */
  function withInstall(s) {
    var i = { can: place.can, reason: place.reason, last: place.last, state: 'idle' };
    ['state', 'progress', 'received', 'total', 'version', 'error', 'detail'].forEach(function (k) {
      if (inst[k] !== undefined && inst[k] !== null) i[k] = inst[k];
    });
    return Object.assign({}, s, { install: i });
  }
  function setInst(r) {
    if (!isObj(r) || typeof r.state !== 'string') return false;
    inst = r;
    if (installCore) emit(withInstall(installCore.status()));
    return true;
  }
  function poll() {
    if (polling) return;
    polling = true;
    (function step() {
      w.setTimeout(function () {
        shell.call('updateInstallStatus').then(function (r) {
          setInst(r);
          if (WORKING[inst.state]) return step();
          polling = false;
        }, function () {
          polling = false;
        });
      }, INSTALL_POLL_MS);
    })();
  }

  var starting = null;
  /** The checker, made once per document from updateInfo (asked on the first member call, not at document start). */
  function checker() {
    if (starting) return starting;
    starting = shell.call('updateInfo').then(function (info) {
      var ok = isObj(info) && typeof info.current === 'string' && !info.error;
      if (!ok) console.warn('[rig] updateInfo:', (info && info.error) || 'no answer');
      var cache = null;
      if (ok && typeof info.cache === 'string') {
        try { cache = JSON.parse(info.cache); } catch (e) { cache = null; }
      }
      var delay = ok && typeof info.launchDelayMs === 'number' ? info.launchDelayMs : NaN;
      if (ok && isObj(info.install)) {
        place.can = info.install.ok === true;
        place.reason = typeof info.install.reason === 'string' ? info.install.reason : 'unsupported';
      }
      if (ok && isObj(info.lastInstall) && typeof info.lastInstall.result === 'string') {
        place.last = { result: info.lastInstall.result, detail: String(info.lastInstall.detail || '') };
      }
      installCore = createUpdateChecker({
        fetch: shellFetch,
        supported: ok && info.supported === true,
        currentVersion: ok ? info.current : '?',
        arch: buildArch(ok ? info.arch : 'arm64'),
        readCache: function () { return isObj(cache) ? cache : null; },
        writeCache: function (c) {
          shell.call('updateSaveCache', { cache: JSON.stringify(c) }).then(function (r) {
            if (r && r.error) console.warn('[rig] updateSaveCache:', r.error);
          });
        },
        launchDelayMs: Number.isFinite(delay) && delay >= 0 ? delay : 20000,
        onStatus: function (st) { emit(withInstall(st)); },
      });
      return installCore;
    });
    return starting;
  }

  rig.setUpdateCheck = function (on) {
    if (typeof on !== 'boolean') return Promise.resolve({ error: 'expected a boolean' }); // main.js's check
    // n9-skeptic N3: Swift holds the switch too and refuses updateFetch while it is off (off until told on)
    return checker().then(function (c) {
      return shell.call('updateSetEnabled', { on: on }).then(function (r) {
        if (r && r.error) console.warn('[rig] updateSetEnabled:', r.error);
        c.setEnabled(on);
        return withInstall(c.status());
      });
    });
  };
  rig.getUpdateStatus = function () { return checker().then(function (c) { return withInstall(c.status()); }); };
  // N9 (Ryan, 2026-11-29: an off switch that means no request): with Settings › Mac › Updates off (setUpdateCheck
  // false, settings.updateCheck) Check now sends nothing either and answers the status. 1.x's Check now ignored the
  // switch; Settings hides the button while it is off (settings-mac.js)
  rig.checkForUpdate = function () {
    return checker().then(function (c) {
      return (c.status().enabled ? c.checkNow() : Promise.resolve(c.status())).then(withInstall);
    });
  };
  rig.onUpdateStatus = function (cb) {
    if (typeof cb !== 'function') return function () {};
    statusCbs.push(cb);
    return function () { statusCbs = statusCbs.filter(function (f) { return f !== cb; }); };
  };
  /**
   * AUTOUPDATE (2.0.2): "Update and restart". Swift does everything (it reads the release itself; nothing is sent);
   * the page polls updateInstallStatus while it works. Answers the status with `install`.
   */
  rig.installUpdate = function () {
    return checker().then(function (c) {
      if (WORKING[inst.state]) return withInstall(c.status());
      return shell.call('updateInstall').then(function (r) {
        if (!setInst(r)) setInst({ state: 'failed', error: (r && r.error) || 'no answer' });
        if (WORKING[inst.state]) poll();
        return withInstall(c.status());
      }, function (e) {
        setInst({ state: 'failed', error: 'no answer', detail: String((e && e.message) || e) });
        return withInstall(c.status());
      });
    });
  };
  rig.openUpdate = function (kind) {
    return checker().then(function (c) {
      var url = c.urlFor(kind === 'download' ? 'download' : 'page');
      if (!url) return { error: 'nothing to open' };
      return shell.call('updateOpen', { url: url }).then(function (r) {
        return r && r.ok === true ? { ok: true, url: url } : { error: (r && r.error) || 'not opened' };
      });
    });
  };
})();
