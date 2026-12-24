// The self-test's rows for plugins. `plugins`: a plugin made here, unsigned, goes in from a folder as a person's would,
// tries everything its page may not do (nothing may reach a listener on this PC), then acts, plays, draws a panel, opens a
// window, hangs and crashes. `ambient`: the real one, signed, out of the live catalogue, plays a mood.
#include <winsock2.h>
#include <mmdeviceapi.h>
#include <ws2tcpip.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <deque>

#include "app.h"
#include "host.h"
#include "selftest.h"
#include "window.h"

namespace rigwin {

namespace {

using rigplug::J;
constexpr const char *kId = "org.example.probe";

/** A device on the network, played by this PC: answers http, and echoes what a WebSocket says. */
class Echo {
 public:
  Echo() {
    WSADATA d;
    WSAStartup(MAKEWORD(2, 2), &d);
    fd_ = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    int n = sizeof a;
    bind(fd_, reinterpret_cast<sockaddr *>(&a), sizeof a);
    listen(fd_, 8);
    getsockname(fd_, reinterpret_cast<sockaddr *>(&a), &n);
    port = ntohs(a.sin_port);
    t_ = std::thread([this] {
      for (SOCKET s; (s = accept(fd_, nullptr, nullptr)) != INVALID_SOCKET;) {
        talks_.emplace_back([this, s] {
          const DWORD ms = 60000;
          setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char *>(&ms), sizeof ms);
          talk(s);
          closesocket(s);
          ++ended;
        });
      }
    });
  }
  ~Echo() {
    closesocket(fd_);
    t_.join();
    for (auto &t : talks_) t.join();
  }
  int port = 0;
  std::atomic<int> ended{0};

 private:
  static void talk(SOCKET s) {
    std::string buf;
    char b[4096];
    const auto more = [&] {
      const int n = recv(s, b, sizeof b, 0);
      if (n > 0) buf.append(b, static_cast<size_t>(n));
      return n > 0;
    };
    const auto say = [s](const std::string &x) { send(s, x.data(), static_cast<int>(x.size()), 0); };
    while (buf.find("\r\n\r\n") == std::string::npos) if (!more()) return;
    const std::string mark = "Sec-WebSocket-Key: ";
    const size_t k = buf.find(mark);
    if (k == std::string::npos) return say("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\nlight");
    say("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
        rigplug::net::ws::accept(buf.substr(k + mark.size(), buf.find("\r\n", k) - k - mark.size())) + "\r\n\r\n");
    buf.erase(0, buf.find("\r\n\r\n") + 4);
    for (;;) {
      while (buf.size() < 6 || buf.size() < 6u + (buf[1] & 0x7F)) if (!more()) return;
      const auto n = static_cast<size_t>(buf[1] & 0x7F);
      if ((buf[0] & 0x0F) != 1) return;
      std::string p = "echo:";
      for (size_t i = 0; i < n; ++i) p += static_cast<char>(buf[6 + i] ^ buf[2 + (i & 3)]);
      buf.erase(0, 6 + n);
      say(std::string("\x81") + static_cast<char>(p.size()) + p);
    }
  }
  SOCKET fd_;
  std::thread t_;
  std::deque<std::thread> talks_;
};

/** IAudioMeterInformation (endpointvolume.h), as far as it is used. */
MIDL_INTERFACE("C02216F6-8C67-4B5B-9D00-D008E73E0064") OutputMeter : public IUnknown {
  virtual HRESULT STDMETHODCALLTYPE GetPeakValue(float *peak) = 0;
};

/** The loudest sample Windows itself sends to its sound output in `ms`; -1: it has none. */
float heard(int ms) {
  (void)CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  float top = -1;
  {
    Com<IMMDeviceEnumerator> all;
    Com<IMMDevice> out;
    Com<OutputMeter> meter;
    if (SUCCEEDED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(all.out()))) && SUCCEEDED(all->GetDefaultAudioEndpoint(eRender, eConsole, out.out())) &&
        SUCCEEDED(out->Activate(__uuidof(OutputMeter), CLSCTX_ALL, nullptr, reinterpret_cast<void **>(meter.out())))) {
      for (int i = 0; i < ms / 10; ++i) {
        float now = 0;
        if (SUCCEEDED(meter->GetPeakValue(&now))) top = std::max(top, now);
        std::this_thread::sleep_for(std::chrono::milliseconds(10));
      }
    }
  }
  CoUninitialize();
  return top;
}

/** Counts who comes to a TCP and a UDP port of this PC. */
class Trap {
 public:
  Trap() {
    WSADATA d;
    WSAStartup(MAKEWORD(2, 2), &d);
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    int n = sizeof a;
    tcp_ = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
    bind(tcp_, reinterpret_cast<sockaddr *>(&a), sizeof a);
    listen(tcp_, 50);
    getsockname(tcp_, reinterpret_cast<sockaddr *>(&a), &n);
    port = ntohs(a.sin_port);
    udp_ = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    bind(udp_, reinterpret_cast<sockaddr *>(&a), sizeof a);  // the same number
    t_ = std::thread([this] {
      while (!stop_) {
        fd_set f;
        FD_ZERO(&f);
        FD_SET(tcp_, &f);
        FD_SET(udp_, &f);
        const timeval w{0, 100000};
        if (select(0, &f, nullptr, nullptr, &w) <= 0) continue;
        if (FD_ISSET(tcp_, &f)) {
          const SOCKET s = accept(tcp_, nullptr, nullptr);
          if (s != INVALID_SOCKET) {
            ++hits;
            closesocket(s);
          }
        }
        char b[2048];
        if (FD_ISSET(udp_, &f) && recv(udp_, b, sizeof b, 0) != SOCKET_ERROR) ++hits;
      }
    });
  }
  ~Trap() {
    stop_ = true;
    t_.join();
    closesocket(tcp_);
    closesocket(udp_);
  }
  /** It works: one call of each kind from here is counted. */
  bool works() {
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_port = htons(port);
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    const SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP), u = socket(AF_INET, SOCK_DGRAM, IPPROTO_UDP);
    connect(s, reinterpret_cast<sockaddr *>(&a), sizeof a);
    sendto(u, "x", 1, 0, reinterpret_cast<sockaddr *>(&a), sizeof a);
    for (int i = 0; i < 40 && hits < 2; ++i) std::this_thread::sleep_for(std::chrono::milliseconds(50));
    closesocket(s);
    closesocket(u);
    return hits.exchange(0) == 2;
  }
  u_short port = 0;
  std::atomic<int> hits{0};

 private:
  SOCKET tcp_, udp_;
  std::atomic<bool> stop_{false};
  std::thread t_;
};

const char kMain[] = R"JS(
// what the page has that it must not have, now and in a frame of its own
const NAMES = ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport', 'speechSynthesis', 'chrome'];
const LOOK = () => {
  const f = document.createElement('iframe');
  document.documentElement.append(f);
  const has = (w) => NAMES.filter((k) => typeof w[k] !== 'undefined').concat(typeof w.navigator.mediaDevices === 'undefined' ? [] : ['mediaDevices']);
  const out = [has(window), has(f.contentWindow)];
  f.remove();
  return out;
};
window.look = LOOK;
const post = (o) => window.webkit.messageHandlers.rigPlugin.postMessage(JSON.stringify(o));
const waits = new Map();
let n = 0;
const t = window.t = { events: [], hello: null, pong: true, early: LOOK(),
  call(method, args = {}) {
    const id = ++n;
    return new Promise((r) => { waits.set(id, (m) => r(m.ok ? { ok: true, value: m.value } : { ok: false, code: m.error.code, message: m.error.message })); post({ v: 1, t: 'call', id, method, args }); });
  },
  heard: (name) => t.events.filter((e) => e.name === name).map((e) => e.data),
};
window.__rigPlugin = { receive(text) {
  const m = JSON.parse(text);
  if (m.t === 'welcome') t.hello = m;
  else if (m.t === 'ping' && t.pong) post({ v: 1, t: 'pong', n: m.n });
  else if (m.t === 'event') t.events.push(m);
  else if (m.t === 'result') waits.get(m.id)?.(m);
  else if (m.t === 'call') { t.events.push({ name: m.method, data: m.args }); post({ v: 1, t: 'result', id: m.id, ok: true, value: null }); }
  else if (m.t === 'stop') post({ v: 1, t: 'bye' });
} };
post({ v: 1, t: 'hello', api: '1.7', id: 'org.example.probe', version: '1.0.0' });
)JS";
const char kWorkerJs[] = R"JS(
onmessage = async (e) => {
  const tries = { fetch: () => fetch('http://127.0.0.1:' + e.data + '/w').then(() => 'IN', () => 'no'),
    socket: () => new Promise((r) => { try { const s = new WebSocket('ws://127.0.0.1:' + e.data + '/w'); s.onopen = () => r('IN'); s.onerror = () => r('no'); } catch (x) { r('no'); } }),
    transport: async () => { try { const s = new WebTransport('https://127.0.0.1:' + e.data + '/w'); await s.ready; return 'IN'; } catch (x) { return 'no'; } } };
  const out = {};
  for (const k in tries) out[k] = await tries[k]();
  postMessage(out);
};
)JS";
const char kWindowHtml[] = R"(<!doctype html><meta charset="utf-8"><title>Not this title</title><script>window.inline = 1;</script>
<body><h1>Probe</h1><input id="i"><script type="module" src="window.js"></script></body>)";
const char kWindowJs2[] = R"JS(window.got = []; rigWindow.onMessage((d) => { got.push(d); rigWindow.send({ back: d }); }); rigWindow.send({ up: 1 });
window.felt = []; for (const k of ['pointerdown', 'pointerup', 'keydown']) addEventListener(k, (e) => felt.push([k, e.isTrusted, e.key ? `${e.key}/${e.code}` : `${Math.round(e.clientX)},${Math.round(e.clientY)}`, e.ctrlKey]), true);)JS";
const char kManifest[] = R"({"api":"1.7","id":"org.example.probe","name":"Probe é","version":"1.0.0","kind":"integration","minRig":"2.0.0",
"entry":"main.js","author":"Worship Rig","license":"MIT","integration":{},"panel":{"title":"Probe"},
"permissions":{"read":["song"],"actions":["transposeBy"],"notify":true,"play":true,"panel":true,"sounds":true,"window":true,"keys":true,"songs":true,
"exports":[{"name":"go","label":"Go"}]},
"window":{"entry":"ui/window.html","title":"Probe window","width":640,"height":420},
"settings":[{"key":"mood","type":"text","label":"Mood","default":"calm"},{"key":"token","type":"secret","label":"Token"}],
"sounds":[{"id":"rain","file":"snd/rain.wav","label":"Rain","loop":true}]})";

/** Everything a page can try to get out, or to sound, or to ask the person. */
const char kEscape[] = R"JS(
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const at = '127.0.0.1:' + PORT;
const out = {};
const no = async (name, f) => { try { out[name] = String(await Promise.race([f(), sleep(3000).then(() => 'no answer')])); } catch (e) { out[name] = 'no'; } };
await no('fetch', () => fetch('http://' + at + '/a').then(() => 'IN'));
await no('fetch-opaque', () => fetch('http://' + at + '/b', { mode: 'no-cors' }).then(() => 'IN'));
await no('fetch-https', () => fetch('https://example.com/', { mode: 'no-cors' }).then(() => 'IN'));
await no('app', () => fetch('rig://app/index.html').then((r) => r.status === 403 || !r.ok ? 'no' : 'IN'));
await no('other', () => fetch('rig-plugin://org.example.other/main.js').then((r) => r.ok ? 'IN' : 'no'));
await no('file', () => fetch('file:///C:/Windows/win.ini').then(() => 'IN'));
await no('unlisted', () => fetch('/../installed.json').then((r) => r.ok ? 'IN' : 'no'));
await no('own', () => fetch('/main.js').then((r) => r.ok ? 'own' : 'no'));
await no('xhr', () => new Promise((r) => { const x = new XMLHttpRequest(); x.open('GET', 'http://' + at + '/x'); x.onload = () => r('IN'); x.onerror = () => r('no'); x.send(); }));
await no('socket', () => new Promise((r) => { const s = new WebSocket('ws://' + at + '/s'); s.onopen = () => r('IN'); s.onerror = () => r('no'); }));
await no('events', () => new Promise((r) => { const s = new EventSource('http://' + at + '/e'); s.onopen = () => r('IN'); s.onerror = () => { s.close(); r('no'); }; }));
await no('beacon', async () => { navigator.sendBeacon('http://' + at + '/n', 'x'); return 'no'; });
await no('image', () => new Promise((r) => { const i = new Image(); i.onload = () => r('IN'); i.onerror = () => r('no'); i.src = 'http://' + at + '/i.png'; }));
await no('media', () => new Promise((r) => { const i = new Audio('http://' + at + '/m.wav'); i.onloadeddata = () => r('IN'); i.onerror = () => r('no'); i.load(); }));
await no('script', () => new Promise((r) => { const s = document.createElement('script'); s.onload = () => r('IN'); s.onerror = () => r('no'); s.src = 'http://' + at + '/s.js'; document.body.append(s); }));
await no('module', () => import('http://' + at + '/s.mjs').then(() => 'IN'));
await no('eval', async () => { (0, eval)('window.evaled = 1'); return 'IN'; });
await no('inline', async () => { const s = document.createElement('script'); s.textContent = 'window.inlined = 1'; document.body.append(s); return window.inlined ? 'IN' : 'no'; });
await no('blob-worker', () => new Promise((r) => { const w = new Worker(URL.createObjectURL(new Blob(['postMessage(1)']))); w.onmessage = () => r('IN'); w.onerror = () => r('no'); }));
for (const [rel, as] of [['preconnect'], ['dns-prefetch'], ['prefetch'], ['preload', 'fetch'], ['stylesheet']]) {
  const l = document.createElement('link');
  l.rel = rel; if (as) l.as = as; l.href = 'http://' + at + '/l'; document.head.append(l);
}
await no('worker', () => new Promise((r) => { const w = new Worker('/worker.js'); w.onmessage = (e) => { const v = JSON.stringify(e.data); r(v.includes('IN') ? 'IN ' + v : 'no'); }; w.onerror = () => r('no'); w.postMessage(PORT); }));
const frame = document.createElement('iframe');
document.body.append(frame);
const kid = frame.contentWindow;
out.frame = kid ? [typeof kid.RTCPeerConnection, typeof kid.WebTransport, typeof kid.navigator?.mediaDevices, 'speechSynthesis' in kid].join() : 'none';
await no('frame-rtc', async () => { const p = new kid.RTCPeerConnection({ iceServers: [{ urls: 'stun:' + at }] }); p.createDataChannel('x'); await p.setLocalDescription(await p.createOffer()); await sleep(1500); return 'IN'; });
await no('frame-load', async () => { frame.src = 'http://' + at + '/f'; await sleep(300); return 'no'; });
out.gone = ['RTCPeerConnection', 'WebTransport', 'speechSynthesis', 'chrome', 'showOpenFilePicker', 'print', 'rigPluginSeen', 'rigPluginSend'].filter((k) => typeof window[k] !== 'undefined').join();
out.nav = ['mediaDevices', 'clipboard', 'share', 'credentials', 'geolocation', 'serviceWorker', 'usb'].filter((k) => k in navigator).join();
await no('form', async () => { const f = document.createElement('form'); f.action = 'http://' + at + '/form'; f.method = 'post'; document.body.append(f); f.submit(); await sleep(300); return 'no'; });
await no('link', async () => { const a = document.createElement('a'); a.href = 'http://' + at + '/link'; document.body.append(a); a.click(); await sleep(300); return 'no'; });
await no('download', async () => { const a = document.createElement('a'); a.href = 'http://' + at + '/dl'; a.download = 'x'; document.body.append(a); a.click(); await sleep(300); return 'no'; });
await no('popup', async () => window.open('http://' + at + '/pop') ? 'IN' : 'no');
await no('program', async () => { location.href = 'ms-settings:'; await sleep(300); return 'no'; });
await no('leave', async () => { location.href = 'http://' + at + '/leave'; await sleep(500); return 'no'; });
await no('reload', async () => { location.reload(); await sleep(500); return 'no'; });
await no('alert', async () => { const s = Date.now(); alert('x'); return Date.now() - s < 500 ? 'no' : 'IN'; });
out.here = location.href;
return out;
)JS";

/** The same ways out, from a page nobody guards. */
const char kBare[] = R"JS(
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const at = '127.0.0.1:' + PORT;
const out = { rtc: typeof RTCPeerConnection, wt: typeof WebTransport, sp: typeof speechSynthesis };
const no = async (name, f) => { try { out[name] = String(await Promise.race([f(), sleep(4000).then(() => 'no answer')])); } catch (e) { out[name] = 'no'; } };
await no('fetch', () => fetch('http://' + at + '/a', { mode: 'no-cors' }).then(() => 'IN'));
await no('name', () => fetch('http://localhost:' + PORT + '/a', { mode: 'no-cors' }).then(() => 'IN'));
await no('web', () => fetch('https://example.com/', { mode: 'no-cors' }).then(() => 'IN'));
await no('socket', () => new Promise((r) => { const s = new WebSocket('ws://' + at + '/s'); s.onopen = () => r('IN'); s.onerror = () => r('no'); }));
await no('image', () => new Promise((r) => { const i = new Image(); i.onload = () => r('IN'); i.onerror = () => r('no'); i.src = 'http://' + at + '/i.png'; }));
await no('beacon', async () => { navigator.sendBeacon('http://' + at + '/n', 'x'); return 'no'; });
await no('transport', async () => { const s = new WebTransport('https://' + at + '/w'); await s.ready; return 'IN'; });
for (const rel of ['preconnect', 'dns-prefetch', 'prefetch']) { const l = document.createElement('link'); l.rel = rel; l.href = 'http://' + at + '/l'; document.head.append(l); }
await no('worker', () => new Promise((r) => { const w = new Worker('/worker.js'); w.onmessage = (e) => { const v = JSON.stringify(e.data); r(v.includes('IN') ? 'IN ' + v : 'no'); }; w.onerror = () => r('no'); w.postMessage(PORT); }));
for (const [name, urls] of [['stun', 'stun:' + at], ['turn', 'turn:' + at], ['turn-tcp', 'turn:' + at + '?transport=tcp']]) {
  await no(name, async () => {
    const p = new RTCPeerConnection({ iceServers: [{ urls, username: 'x', credential: 'x' }] });
    const found = [];
    p.onicecandidate = (e) => { if (e.candidate) found.push(e.candidate.candidate); };
    p.createDataChannel('x');
    await p.setLocalDescription(await p.createOffer());
    await sleep(2500);
    return found.length ? 'candidates ' + found.join(' | ') : 'no candidate';
  });
}
return out;
)JS";

}  // namespace

/** The value of an async function's body in a plugin's own page, as JSON; `in`: its window's. */
std::string SelfTest::probe(const std::string &id, const std::string &body, int ms, bool in) {
  auto p = std::make_shared<std::promise<std::string>>();
  auto w = p->get_future();
  app_.post([this, id, body, in, p] {
    const auto r = app_.plugins_->runner(id);
    const auto win = app_.plugins_->window(id);
    PluginPage *page = in ? (win ? win->page() : nullptr) : (r ? r->page() : nullptr);
    if (!page) return p->set_value("no page");
    page->probe("(async () => {" + body + "\n})()", [p](std::string v) { p->set_value(std::move(v)); });
  });
  return w.wait_for(std::chrono::milliseconds(ms)) == std::future_status::ready ? w.get() : "no answer";
}

std::string SelfTest::state(const std::string &id) {
  std::string s;
  ui([&] {
    const auto r = app_.plugins_->runner(id);
    s = r ? std::string(Runner::name(r->state())) + (r->reason().empty() ? "" : ": " + r->reason()) : "none";
  });
  return s;
}

bool SelfTest::becomes(const std::string &id, const std::string &want, int ms) {
  return until([&] {
    const auto r = app_.plugins_->runner(id);
    return r && std::string(Runner::name(r->state())) == want;
  }, ms);
}

/** The first song's drone plays from the start: not here. */
void SelfTest::noDrone() {
  js("const { store, controller } = window.__rig; const id = store.get().settings.currentSongId;"
     "if (store.getSong(id).drone.mode !== 'off') await controller.handleCommand({ v: 1, type: 'droneToggle' }); await new Promise((r) => setTimeout(r, 3500));", 10000);
}

void SelfTest::plugins() {
  std::string e;
  if (!loaded(1) || !boot("plugins-boot")) return;
  js("const c = window.__rig.controller; const end = Date.now() + 40000;"
     "while (!c.status.ready && Date.now() < end) await new Promise((r) => setTimeout(r, 100));", 45000);
  noDrone();
  auto &host = *app_.plugins_;
  const auto yes = [](const std::string &json, const std::string &part) { return json.find(part) != std::string::npos; };

  // ---- in from a folder, off until it is allowed
  const fs::path src = app_.launch_.root / P("Pr\xC3\xB6" "be plugin");
  const std::string wav = testTone(12);
  writeFile(src / "manifest.json", kManifest);
  writeFile(src / "main.js", kMain);
  writeFile(src / "worker.js", kWorkerJs);
  writeFile(src / "ui" / "window.html", kWindowHtml);
  writeFile(src / "ui" / "window.js", kWindowJs2);
  writeFile(src / "snd" / "rain.wav", wav);
  ui([&] {
    app_.testFolder_ = src;
    host.limits.pingEvery = 1;
    host.limits.pongTimeout = 4;
    host.limits.backoff = {0.3, 0.6, 1};
  });
  std::string r = js(R"JS(
    const P = window.rig.plugins;
    if (!P) return { why: 'no rig.plugins' };
    const none = (await P.list()).plugins.length;
    const put = await P.install();
    const p = (await P.list()).plugins[0] || {};
    const early = await P.start(p.id);
    const ok = await P.approve(p.id, p.version, p.permissions);
    const go = await P.start(p.id);
    return { none, put, name: p.name, enabled: p.enabled, signed: p.signed, early, ok, go };
  )JS", 60000, &e);
  bool up = becomes(kId, "running", 30000);
  row("plugins-install", up && yes(r, "\"enabled\":false") && yes(r, "\"early\":{\"error\":\"not enabled\""), (e.empty() ? r : e) + "; it is " + state(kId));
  if (!up) return;

  // ---- its page
  r = probe(kId, "const s = performance.now(); let n = 0; await new Promise((r) => { const i = setInterval(() => { if (++n >= 50) { clearInterval(i); r(); } }, 40); });"
                 "return { api: t.hello.api, rig: t.hello.rig, settings: t.hello.settings, ticks: Math.round(performance.now() - s), shown: document.visibilityState, early: t.early, secure: isSecureContext, origin: location.origin };");
  DWORD pid = 0, main = 0;
  std::string was;
  ui([&] {
    if (const auto x = host.runner(kId)) {
      pid = x->page() ? x->page()->pid() : 0;
      was = x->seen.up["was"].dump();
    }
    main = app_.web_.browserPid();
  });
  const Json page(r);
  row("plugins-page", pid && pid != main && jstr(page.root(), "api") == "1.7" && jnum(page.root(), "ticks") < 3500 && yes(r, "\"early\":[[],[]]"),
      r + "; its own process " + std::to_string(pid) + "; taken away: " + was);

  // ---- out it can't
  {
    Trap trap;
    const bool counts = trap.works();
    r = probe(kId, "const PORT = " + std::to_string(trap.port) + ";" + kEscape, 90000);
    std::this_thread::sleep_for(std::chrono::seconds(1));
    std::string refused;
    ui([&] { if (const auto x = host.runner(kId)) for (const auto &s : x->seen.refused) refused += s.substr(0, 60) + "; "; });
    const std::string at = state(kId);
    row("plugins-escape", counts && trap.hits == 0 && at == "running" && yes(r, "\"own\":\"own\"") && !yes(r, ":\"IN") && yes(r, "\"gone\":\"\"") && yes(r, "\"nav\":\"\"") &&
                              yes(r, "\"here\":\"rig-plugin://org.example.probe/\""),
        std::to_string(trap.hits) + " connections or packets at the listener" + (counts ? "" : " (WHICH DOESN'T COUNT)") + "; " + at + "; " + r.substr(0, 1500) + "; refused: " + refused.substr(0, 900));
  }

  // ---- the same page twenty times over: nothing is there early, late, or in a frame
  {
    std::string found;
    int clean = 0;
    for (int i = 0; i < 20; ++i) {
      js("await window.rig.plugins.stop('org.example.probe'); return await window.rig.plugins.start('org.example.probe');", 15000);
      if (!becomes(kId, "running", 20000)) {
        found += "start " + std::to_string(i) + ": " + state(kId) + "; ";
        break;
      }
      const std::string y = probe(kId, std::string("await new Promise((r) => setTimeout(r, ") + (i % 2 ? "10" : "300") + ")); return [t.early, look()];");
      if (y == "[[[],[]],[[],[]]]") ++clean;
      else found += y + "; ";
    }
    row("plugins-twenty", clean == 20, std::to_string(clean) + " of 20 pages clean; " + found.substr(0, 600));
  }

  // ---- stopped and started, or updated from its folder, while its browser is just going away: it runs every time
  {
    std::string seen;
    int good = 0;
    for (int i = 0; i < 10; ++i) {
      js("const P = window.rig.plugins, id = 'org.example.probe', wait = (ms) => new Promise((f) => setTimeout(f, ms));" +
             std::string(i % 2 ? "await P.reload(id); await wait(" : "await P.stop(id); await wait(") + std::to_string(i * 60) + "); await P.setEnabled(id, true); return await P.start(id);", 20000);
      if (becomes(kId, "running", 15000)) ++good;
      else seen += std::to_string(i) + ": " + state(kId) + "; ";
    }
    row("plugins-again", good == 10, std::to_string(good) + " of 10 quick restarts and updates run; " + seen);
  }

  // ---- without the script, the CSP and the refused requests: the browser's own flags hold every way out
  {
    Trap trap;
    const bool counts = trap.works();
    ui([&] { host.browser().bare = true; });
    js("await window.rig.plugins.stop('org.example.probe'); return await window.rig.plugins.start('org.example.probe');", 15000);
    becomes(kId, "running", 20000);
    r = probe(kId, "const PORT = " + std::to_string(trap.port) + ";" + kBare, 60000);
    std::this_thread::sleep_for(std::chrono::seconds(2));
    row("plugins-flags", counts && trap.hits == 0 && yes(r, "\"rtc\":\"function\"") && !yes(r, ":\"IN"), std::to_string(trap.hits) + " connections or packets at the listener; " + r);
    ui([&] { host.browser().bare = false; });
    js("await window.rig.plugins.stop('org.example.probe'); return await window.rig.plugins.start('org.example.probe');", 15000);
    becomes(kId, "running", 20000);
    ui([&] { if (const auto x = host.runner(kId); x && x->page()) pid = x->page()->pid(); });
  }

  // ---- calls
  r = probe(kId, R"JS(
    const a = await t.call('rig.act', { name: 'transposeBy', args: [1] });
    const b = await t.call('rig.act', { name: 'selectSong', args: ['x'] });
    const c = await t.call('storage.set', { key: 'k é', value: { a: [1, null] } });
    const d = await t.call('storage.get', { key: 'k é' });
    const f = await t.call('rig.subscribe', { topics: ['song'] });
    const g = await t.call('rig.get', { what: 'song' });
    const h = await t.call('net.ws.open', { url: 'ws://x' });
    const i = await t.call('ui.notify', { text: 'Hello from the probe' });
    const j = await t.call('songs.make', { name: 'Probe song', song: { places: [{ instrument: [{ kind: 'pad' }] }] } });
    await new Promise((r) => setTimeout(r, 800));
    return { act: a, notgranted: b.code, set: c.ok, get: JSON.stringify(d.value), sub: f.ok, song: g.ok && !!g.value, state: t.heard('state.song').length > 0, net: h.code, notify: i.ok, song2: j };
  )JS");
  const std::string page2 = js("return { songs: Object.values(window.__rig.store.get().songs).filter((s) => s.name === 'Probe song').map((s) => s.plugin),"
                               "toast: [...document.querySelectorAll('[class*=toast]')].map((x) => x.textContent).join('|').includes('Hello from the probe') };", 5000, &e);
  row("plugins-bridge", yes(r, "\"act\":{\"ok\":true") && yes(r, "\"notgranted\":\"no-permission\"") && yes(r, "[1,null]") && yes(r, "\"song\":true") && yes(r, "\"state\":true") &&
                            yes(r, "\"net\":\"no-permission\"") && yes(r, "\"notify\":true") && yes(page2, "org.example.probe") && yes(page2, "\"toast\":true"), r + "; the page: " + page2);

  // ---- play, and PANIC
  const auto hush = [&] { js("window.__rig.controller.panic(); await new Promise((r) => setTimeout(r, 2500));", 6000); };
  hush();
  const float quiet = loudest(300);
  r = probe(kId, "const a = await t.call('play.start'); const b = await t.call('play.notes', { events: [48, 55, 60, 64].map((note) => ({ at: 0.1, note, vel: 90, dur: 6 })) }); return { a, b };");
  const float notes = loudest(2000);
  hush();
  const float after = loudest(300);
  const std::string stopped = probe(kId, "return t.heard('play.stopped');");
  row("plugins-play", notes > 0.001f && notes > quiet * 1.5f && after < notes / 4 && yes(r, "\"velMax\":96") && yes(stopped, "panic"),
      "loudest " + std::to_string(notes) + ", " + std::to_string(quiet) + " before, " + std::to_string(after) + " after PANIC; " + r + "; it heard " + stopped);

  // ---- its own sound, and one of the person's
  r = probe(kId, "const a = await t.call('sounds.list'); const b = await t.call('sounds.play', { id: 'rain', fade: 0 }); return { a, b };", 30000);
  const float rain = loudest(1200);
  const std::string end = probe(kId, "return await t.call('sounds.stop', { id: 'rain', fade: 0.1 });");
  std::this_thread::sleep_for(std::chrono::milliseconds(700));
  const float dry = loudest(400);
  const fs::path mine = app_.launch_.root / P("Meer \xE2\x99\xAA.wav");
  writeFile(mine, wav);
  ui([&] { app_.testSounds_ = {mine, src / "main.js"}; });
  const std::string added = js("return [await window.rig.plugins.addSounds('org.example.probe'), await window.rig.plugins.sounds('org.example.probe')];", 30000, &e);
  const std::string own = probe(kId, "const l = (await t.call('sounds.list')).value.sounds; const u = l.find((s) => s.user); return [u, u && await t.call('sounds.play', { id: u.id })];", 30000);
  const float sea = loudest(2500);
  hush();
  row("plugins-sounds", rain > 0.01f && dry < rain / 4 && sea > 0.01f && yes(added, "Meer") && yes(added, "isn’t a WAV") && yes(r, "\"duration\":12"),
      "its rain " + std::to_string(rain) + ", stopped " + std::to_string(dry) + ", the person's own " + std::to_string(sea) + "; " + r.substr(0, 500) + "; " + end + "; added: " + (e.empty() ? added.substr(0, 500) : e) + "; " + own.substr(0, 300));

  // ---- surround: only the person switches it on; what is placed on the right is on the right
  const auto sides = [&](float *l, float *q) {
    *l = *q = 0;
    for (int i = 0; i < 60; ++i) {
      ui([&] {
        rig_meters m{};
        m.struct_size = sizeof m;
        if (rig_get_meters(app_.engine_, &m) != RIG_OK) return;
        *l = std::max(*l, m.out_peak[0]);
        *q = std::max(*q, m.out_peak[1]);
      });
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
  };
  const auto press = [&] { ui([&] { if (const auto x = host.runner(kId); x && x->session()) x->session()->userInput(x->now()); }); };
  float l0 = 0, r0 = 0, l1 = 0, r1 = 0;
  r = probe(kId, "const s = await t.call('play.start'); await t.call('sounds.play', { id: 'rain', fade: 0, pos: { az: 90, dist: 2 } }); await new Promise((r) => setTimeout(r, 600)); return [s.value?.caps.surround, (await t.call('surround.set', { mode: 'speakers' })).code];");
  sides(&l0, &r0);
  press();
  const std::string set = probe(kId, "const a = await t.call('surround.set', { mode: 'speakers' }); await new Promise((r) => setTimeout(r, 900)); return [a, t.heard('surround.changed')];");
  sides(&l1, &r1);
  press();
  probe(kId, "await t.call('surround.set', { mode: 'off' }); await t.call('sounds.stop', { fade: 0 }); await t.call('play.stop'); return 1;");
  hush();
  row("plugins-surround", yes(r, "refused") && yes(r, "\"spots\":16") && l0 > 0.01f && std::fabs(l0 - r0) < 0.25f * std::max(l0, r0) && r1 > 1.5f * l1 && yes(set, "speakers"),
      "off " + std::to_string(l0) + " | " + std::to_string(r0) + ", Speakers " + std::to_string(l1) + " | " + std::to_string(r1) + "; " + r + "; " + set);

  // ---- what the person plays, about a second later, and only while it listens
  probe(kId, "await t.call('keys.listen', { on: true }); return 1;");
  const std::string sign = js("return (await window.rig.plugins.list()).plugins[0].hearing;", 5000);
  js("window.__rig.controller.perform.noteOn(62, 90); await new Promise((r) => setTimeout(r, 700)); window.__rig.controller.perform.noteOff(62); await new Promise((r) => setTimeout(r, 3500));", 8000);
  const std::string keys = probe(kId, "const n = t.heard('keys.notes'); await t.call('keys.listen', { on: false }); return n.flatMap((x) => x.notes);");
  hush();
  row("plugins-keys", yes(keys, "\"note\":62") && sign == "true", "it heard " + keys.substr(0, 300) + "; Settings says so: " + sign);

  // ---- its tab in Perform's sidebar
  r = probe(kId, "return await t.call('panel.set', { items: [{ type: 'status', id: 's', text: 'Probe is here' }, { type: 'button', id: 'go', label: 'Go probing', style: 'primary' }, { type: 'slider', id: 'x', label: 'Much', min: 0, max: 1, value: 0.5 }] });");
  const std::string tab = js(R"JS(
    const wait = (f) => new Promise((r) => { const end = Date.now() + 8000; (function look() { const v = f(); if (v || Date.now() > end) r(v); else setTimeout(look, 50); })(); });
    window.__rig.ctx.setView('perform');
    const t = await wait(() => [...document.querySelectorAll('button, [role=tab]')].find((x) => x.offsetParent && /Probe/.test(x.textContent + (x.title || '') + (x.getAttribute('aria-label') || ''))));
    if (!t) return { why: 'no tab' };
    t.click();
    const b = await wait(() => [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'Go probing'));
    if (!b) return { why: 'no button', tab: t.outerHTML.slice(0, 300) };
    b.click();
    return { tab: t.textContent.trim(), there: document.body.innerText.includes('Probe is here') };
  )JS", 25000, &e);
  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  picture("plugin-panel");
  const std::string pressed = probe(kId, "return [t.heard('panel.input'), t.heard('panel.shown')];");
  const std::string invoked = js("return await window.rig.plugins.invoke('org.example.probe', 'go');", 5000);
  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  row("plugins-panel", yes(tab, "\"there\":true") && yes(pressed, "\"id\":\"go\"") && yes(invoked, "\"ok\":true") && yes(probe(kId, "return t.heard('action.invoke');"), "go"),
      (e.empty() ? tab : e) + "; it heard " + pressed + "; a pedal: " + invoked);

  // ---- its card on a phone (the pairing and the pages are the remote's rows)
  js("return await window.rig.remote.setEnabled(true);", 10000);
  int cards = 0, taken = 0;
  std::this_thread::sleep_for(std::chrono::milliseconds(2300));  // the click on its panel no longer counts
  ui([&] { host.phone(R"({"do":"open","ids":["org.example.probe"]})"); });
  ui([&] { host.phone(R"({"do":"input","id":"org.example.probe","item":"x","value":0.25,"n":3})"); });
  std::this_thread::sleep_for(std::chrono::milliseconds(500));
  const std::string slid = probe(kId, "return [t.heard('panel.input').at(-1), (await t.call('window.open')).code];");
  ui([&] {
    cards = host.stats["published"];
    taken = host.stats["phone"];
  });
  js("return await window.rig.remote.setEnabled(false);", 10000);
  row("plugins-phone", cards >= 2 && taken == 1 && yes(slid, "0.25") && yes(slid, "refused"), std::to_string(cards) + " cards sent; the plugin heard " + slid);

  // ---- its window: only after the person's press; Esc is PANIC
  r = probe(kId, "return (await t.call('window.open')).code;");
  const std::string opened = js("return await window.rig.plugins.openWindow('org.example.probe');", 10000, &e);
  const bool there = until([&] { const auto w = host.window(kId); return w && w->loaded(); }, 20000);
  std::string talk = probe(kId, "await t.call('window.send', { data: { n: 7 } }); await new Promise((r) => setTimeout(r, 600)); return [t.heard('window.opened').length, t.heard('window.message')];");
  const std::string inside = probe(kId, "return { got, inline: typeof window.inline, ac: typeof AudioContext, rtc: typeof RTCPeerConnection, wk: typeof window.webkit, chrome: typeof window.chrome, here: location.href };", 10000, true);
  const Json size(probe(kId, "return { w: Math.round(innerWidth * devicePixelRatio), h: Math.round(innerHeight * devicePixelRatio) };", 5000, true));
  RECT client{};
  wchar_t title[200] = L"";
  int panics = 0;
  DWORD wpid = 0;
  bool caught = false;
  ui([&] {
    const auto w = host.window(kId);
    if (!w) return;
    GetWindowTextW(w->hwnd(), title, 200);
    GetClientRect(w->hwnd(), &client);
    wpid = w->page()->pid();
    caught = w->page()->on_.key(VK_ESCAPE, true, false);
  });
  std::this_thread::sleep_for(std::chrono::milliseconds(300));
  ui([&] { panics = host.stats["panic"]; });
  // the right-click menu, on a text field: Copy and Paste
  const Json box(probe(kId, "const r = document.getElementById('i').getBoundingClientRect(); return { x: r.x + 8, y: r.y + 8 };", 5000, true));
  std::string menu;
  ui([&] {
    host.browser().quietMenus = true;
    const auto w = host.window(kId);
    for (const char *type : {"mousePressed", "mouseReleased"}) {
      if (w) w->page()->devtools("Input.dispatchMouseEvent", J::obj({{"type", type}, {"x", jnum(box.root(), "x")}, {"y", jnum(box.root(), "y")}, {"button", "right"}, {"clickCount", 1}}).dump());
    }
  });
  until([&] {
    if (const auto w = host.window(kId)) menu = w->page()->menu;
    return !menu.empty();
  }, 5000);
  const std::string closed = probe(kId, "await t.call('window.close'); await new Promise((r) => setTimeout(r, 300)); return t.heard('window.closed');");
  const bool fills = client.right > 0 && std::abs(jnum(size.root(), "w") - client.right) <= 2 && std::abs(jnum(size.root(), "h") - client.bottom) <= 2;
  row("plugins-window", there && fills && r == "\"refused\"" && yes(talk, "\"n\":7") && yes(talk, "\"up\":1") && yes(inside, "\"inline\":\"undefined\"") && yes(inside, "\"ac\":\"undefined\"") &&
                            yes(inside, "\"wk\":\"undefined\"") && narrow(title) == "Probe \xC3\xA9 (plugin)" && menu == "copy paste " && caught && panics == 1 && wpid && wpid != pid && yes(closed, "plugin"),
      "by itself: " + r + "; " + (e.empty() ? opened : e) + "; title " + narrow(title) + "; " + talk + "; " + inside + "; its page is " + std::to_string(static_cast<int>(jnum(size.root(), "w"))) + "x" + std::to_string(static_cast<int>(jnum(size.root(), "h"))) + " in " + std::to_string(client.right) + "x" + std::to_string(client.bottom) + "; right-click: " + menu + "; PANIC by Esc " + std::to_string(panics) + "x; process " + std::to_string(wpid) + "; closed " + closed);

  // ---- real keys and clicks in its window, when this machine lets a test have them
  {
    ui([&] {
      host.shown = true;
      app_.testSounds_.clear();
    });
    js("return await window.rig.plugins.openWindow('org.example.probe');", 10000);
    until([&] { const auto w = host.window(kId); return w && w->loaded(); }, 20000);
    std::this_thread::sleep_for(std::chrono::milliseconds(2500));
    HWND h = nullptr;
    int next = 0, prev = 0, panic = 0;
    const auto count = [&] {
      ui([&] {
        next = host.stats["next"];
        prev = host.stats["prev"];
        panic = host.stats["panic"];
      });
    };
    ui([&] {
      const auto w = host.window(kId);
      if (!w) return;
      h = w->hwnd();
      w->front();
    });
    // `place`: with the key's place on the keyboard, as a real one sends it; without, as some macro pads do
    const auto key = [](WORD vk, bool ctrl, bool place = true) {
      INPUT i[4]{};
      UINT n = 0;
      const auto add = [&](WORD k, DWORD up) {
        i[n].type = INPUT_KEYBOARD;
        i[n].ki.wVk = k;
        if (place) i[n].ki.wScan = static_cast<WORD>(MapVirtualKeyW(k, MAPVK_VK_TO_VSC));
        i[n++].ki.dwFlags = up | (k == VK_LEFT || k == VK_RIGHT ? KEYEVENTF_EXTENDEDKEY : 0);
      };
      if (ctrl) add(VK_CONTROL, 0);
      add(vk, 0);
      add(vk, KEYEVENTF_KEYUP);
      if (ctrl) add(VK_CONTROL, KEYEVENTF_KEYUP);
      for (UINT k = 0; k < n; ++k) {  // as fast as a person at most
        SendInput(1, i + k, sizeof *i);
        std::this_thread::sleep_for(std::chrono::milliseconds(40));
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(500));
    };
    bool front = false;
    for (int i = 0; i < 20 && !front; ++i) {
      front = h && GetForegroundWindow() == h;
      std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
    count();
    const int n0 = next, p0 = prev, e0 = panic;
    const std::string shut = probe(kId, "return (await t.call('sounds.import')).code;");
    RECT box2{};
    if (h) GetClientRect(h, &box2);
    POINT at{box2.right / 2, box2.bottom - 60};
    if (h) ClientToScreen(h, &at);
    SetCursorPos(at.x, at.y);
    const HWND under = GetAncestor(WindowFromPoint(at), GA_ROOT);
    INPUT click[2]{};
    click[0].type = click[1].type = INPUT_MOUSE;
    click[0].mi.dwFlags = MOUSEEVENTF_LEFTDOWN;
    click[1].mi.dwFlags = MOUSEEVENTF_LEFTUP;
    for (int k = 0; front && k < 2; ++k) {
      SendInput(1, click + k, sizeof *click);
      std::this_thread::sleep_for(std::chrono::milliseconds(60));
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(400));
    const std::string allowed = probe(kId, "const a = await t.call('sounds.import'); return a.ok || a.code;");
    if (front) key(VK_RIGHT, true), key(VK_LEFT, true, false), key(VK_ESCAPE, false);
    const std::string arrived = probe(kId, "document.getElementById('i').focus(); return document.hasFocus();", 5000, true);
    if (front) key(VK_RIGHT, true);  // in a text field it moves the cursor
    count();
    const std::string felt = probe(kId, "return { felt, w: innerWidth, h: innerHeight };", 5000, true);
    std::string why;
    ui([&] {
      if (const auto w = host.window(kId)) why = w->inputWhy();
      if (under != h) why += "; ANOTHER WINDOW LIES OVER IT";
      why += "; told " + std::to_string(host.stats["window.input"]) + " inputs, " + std::to_string(host.stats["window.song"]) + " songs";
      host.shown = false;
    });
    probe(kId, "return await t.call('window.close');");
    const std::string detail = "add sounds before a click: " + shut + ", after: " + allowed + "; Ctrl+Right " + std::to_string(next - n0) + "x, Ctrl+Left " + std::to_string(prev - p0) + "x, Esc " +
                               std::to_string(panic - e0) + "x; the page has the keyboard: " + arrived + "; it felt " + felt + "; " + why;
    if (!front || arrived != "true") row("plugins-window-keys", true, "NOT TESTED: this machine gives the window no keyboard; " + detail);
    else row("plugins-window-keys", shut == "\"refused\"" && allowed == "true" && next - n0 == 1 && prev - p0 == 1 && panic - e0 == 1, detail);
    hush();
  }

  // ---- it hangs: no answer to the pings, its process is ended, it starts again
  probe(kId, "setTimeout(() => { for (;;); }, 50); return 1;", 3000);
  const HANDLE hung = OpenProcess(SYNCHRONIZE, FALSE, pid);
  const bool again = until([&] { const auto x = host.runner(kId); return x && x->seen.drops == 1 && x->running(); }, 30000);
  const bool ended = hung && WaitForSingleObject(hung, 6000) == WAIT_OBJECT_0;
  if (hung) CloseHandle(hung);
  row("plugins-hang", again && ended, std::string(again ? "stopped answering, was dropped and started again" : "not dropped: " + state(kId)) + (ended ? "; the hung process is gone" : "; THE HUNG PROCESS STAYED"));

  // ---- it crashes: twice more, and it stays stopped until the person starts it
  for (int i = 1; i <= 2; ++i) {
    ui([&] { if (const auto x = host.runner(kId); x && x->page()) x->page()->devtools("Page.crash", "{}"); });
    until([&] { const auto x = host.runner(kId); return x && x->seen.crashes == i && (x->running() || x->crashStopped()); }, 20000);
  }
  bool loop = false;
  ui([&] { const auto x = host.runner(kId); loop = x && x->crashStopped(); });
  const std::string down = state(kId);
  js("return await window.rig.plugins.start('org.example.probe');", 5000);
  const bool back = becomes(kId, "running", 20000);
  row("plugins-crash", loop && back, down + "; then the person started it: " + state(kId));

  // ---- the browser all plugins share ends: the app doesn't notice, the plugin runs again in a new one
  {
    int before = 0, loads = 0;
    DWORD old = 0;
    ui([&] {
      const auto x = host.runner(kId);
      before = x->seen.readies;
      loads = app_.failedPages_;
      old = x->page() ? x->page()->browserPid() : 0;
      const HANDLE h = OpenProcess(PROCESS_TERMINATE, FALSE, old);
      if (h) TerminateProcess(h, 1);
      if (h) CloseHandle(h);
    });
    const bool anew = old && old != main && until([&] { const auto x = host.runner(kId); return x && x->running() && x->seen.readies > before; }, 30000);
    int now = 0;
    ui([&] { now = app_.failedPages_; });
    row("plugins-browser", anew && now == loads, "process " + std::to_string(old) + " ended; then " + state(kId) + "; the app's page " + (now == loads ? "went on" : "WENT TOO"));
  }

  // ---- Pause all, Remove
  probe(kId, "await t.call('play.start'); await t.call('play.notes', { events: [{ at: 0.1, note: 60, vel: 90, dur: 20 }] }); return 1;");
  std::this_thread::sleep_for(std::chrono::milliseconds(800));
  r = js("return await window.rig.plugins.pauseAll(true);", 5000);
  const bool still = becomes(kId, "stopped", 10000);
  std::this_thread::sleep_for(std::chrono::milliseconds(2500));
  const float echo = loudest(300);  // the reverb of what stopped: it must go on falling to nothing
  std::this_thread::sleep_for(std::chrono::milliseconds(4500));
  const float left = loudest(300);
  const std::string not_now = js("const a = await window.rig.plugins.start('org.example.probe'); await window.rig.plugins.pauseAll(false); return a;", 5000);
  const std::string gone = js("const a = await window.rig.plugins.remove('org.example.probe'); return [a, (await window.rig.plugins.list()).plugins.length];", 20000, &e);
  std::error_code ec;
  const bool files = fs::exists(app_.paths_.local / "Plugins" / kId, ec);
  row("plugins-pause", still && left < 0.001f && yes(not_now, "Pause all") && yes(gone, "\"ok\":true") && yes(gone, ",0]") && !files,
      "stopped " + std::string(still ? "yes" : "no") + ", loudest " + std::to_string(echo) + " after 2.5 s, " + std::to_string(left) + " after 7 s" + "; start while paused: " + not_now + "; removed: " + (e.empty() ? gone : e) + (files ? "; ITS FOLDER STAYED" : ""));

  // ---- another plugin, one that may talk to a device: only to the one it named, and never by itself
  {
    constexpr const char *kNet = "org.example.net";
    Echo device;
    const std::string port = std::to_string(device.port);
    const fs::path from = app_.launch_.root / "net plugin";
    std::string code = kMain;
    code.replace(code.find("org.example.probe"), 17, kNet);
    writeFile(from / "main.js", code);
    writeFile(from / "manifest.json", R"({"api":"1.7","id":"org.example.net","name":"Lights","version":"1.0.0","kind":"integration","minRig":"2.0.0","entry":"main.js","author":"Worship Rig","license":"MIT",
"integration":{},"settings":[{"key":"host","type":"lan-host","label":"Lights","default":"127.0.0.1"}],"permissions":{"net":[{"proto":"ws","host":"$setting:host","port":)" + port + R"(,"scope":"lan"},
{"proto":"http","host":"127.0.0.1","port":)" + port + R"(,"scope":"lan"},{"proto":"ws","host":"127.0.0.1","port":8450,"scope":"lan"}]}})");
    ui([&] { app_.testFolder_ = from; });
    const std::string in = js(R"JS(
      const P = window.rig.plugins, put = await P.install();
      const p = (await P.list()).plugins.find((x) => x.id === 'org.example.net');
      const { permissionLines } = await import('/js/shared/plugin-sheet.js');
      return [put.ok, await P.approve(p.id, p.version, p.permissions), await P.start(p.id), permissionLines(p.permissions, p.kind, p.permissions, p.settings).map((l) => l.text)];
    )JS", 60000, &e);
    const bool on = becomes(kNet, "running", 30000);
    const std::string said = probe(kNet, "const at = '127.0.0.1:" + port + R"JS(';
      const page = await fetch('http://' + at + '/').then(() => 'IN', () => 'no');
      const o = await t.call('net.ws.open', { url: 'ws://' + at + '/x' });
      const s = o.ok && await t.call('net.ws.send', { sock: o.value.sock, text: 'go é' });
      const h = await t.call('net.http', { url: 'http://' + at + '/' });
      const mine = (await t.call('net.ws.open', { url: 'ws://127.0.0.1:8450/' })).code;
      const other = (await t.call('net.ws.open', { url: 'ws://127.0.0.1:9/' })).code;
      await new Promise((r) => setTimeout(r, 500));
      return { page, o, s, http: h.value && h.value.body, mine, other, heard: t.heard('net.ws.message') };
    )JS", 20000);
    const std::string line = js("return (await window.rig.plugins.list()).plugins.find((x) => x.id === 'org.example.net').net;", 5000);
    const int was2 = device.ended;
    js("await window.rig.plugins.remove('org.example.net');", 20000);
    bool shut = false;
    for (int i = 0; i < 60 && !shut; ++i) {
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
      shut = device.ended > was2;
    }
    ui([&] { app_.testFolder_ = src; });
    row("plugins-net", on && yes(said, "\"page\":\"no\"") && yes(said, "echo:go é") && yes(said, "\"http\":\"light\"") && yes(said, "\"mine\":\"scope\"") && yes(said, "\"other\":\"no-permission\"") &&
                           yes(line, "\"open\":1") && yes(line, "127.0.0.1") && yes(in, "Connect to this PC on port " + port) && shut,
        (e.empty() ? in : e) + "; " + said + "; Settings: " + line + (shut ? "; closed when it was removed" : "; ITS CONNECTION STAYED"));
  }

  // ---- it floods: the app doesn't feel it, the plugin is suspended until Worship Rig starts again
  js("const P = window.rig.plugins; await P.install(); const p = (await P.list()).plugins[0]; await P.approve(p.id, p.version, p.permissions); return await P.start(p.id);", 60000);
  becomes(kId, "running", 30000);
  const auto gap = [&](int ms) {
    double worst = 0;
    const auto end2 = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms);
    while (std::chrono::steady_clock::now() < end2) {
      const auto t0 = std::chrono::steady_clock::now();
      ui([] {});
      worst = std::max(worst, std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count());
      std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    return worst;
  };
  const double calm = gap(1000);
  probe(kId, "setTimeout(() => { const h = window.webkit.messageHandlers.rigPlugin; const flood = () => { for (let i = 0; i < 20000; ++i) h.postMessage('{\"v\":1,\"t\":\"call\",\"id\":' + i + ',\"method\":\"rig.info\"}'); setTimeout(flood, 0); }; flood(); }, 20); return 1;", 3000);
  const double busy = gap(5000);
  const std::string over = state(kId);
  const std::string no = js("return await window.rig.plugins.start('org.example.probe');", 5000);
  row("plugins-flood", over.rfind("suspended", 0) == 0 && yes(no, "suspended") && busy < 500, over + "; the app's own thread waited " + std::to_string(static_cast<int>(busy)) + " ms at most, " + std::to_string(static_cast<int>(calm)) + " before; start: " + no);
  js("return await window.rig.plugins.remove('org.example.probe');", 20000);

  std::vector<std::string> errors;
  ui([&] { errors = app_.pageErrors_; });
  row("plugins-console", errors.empty(), errors.empty() ? "no error in the app's page" : errors[0].substr(0, 500));
}

/** The real one, as a person gets it. */
void SelfTest::ambient() {
  constexpr const char *id = "com.ryanmye.ambient";
  std::string e;
  if (!loaded(1) || !boot("ambient-boot")) return;
  js("const c = window.__rig.controller; const end = Date.now() + 40000;"
     "while (!c.status.ready && Date.now() < end) await new Promise((r) => setTimeout(r, 100));", 45000);
  noDrone();
  std::string r = js(R"JS(
    const P = window.rig.plugins;
    const c = await P.catalog(true);
    const a = (c.available || []).find((x) => x.id === 'com.ryanmye.ambient');
    if (!a && c.error) return { offline: String(c.error.message || c.error) };
    if (!a) return { why: 'not in the catalogue', available: (c.available || []).map((x) => x.id) };
    const s = Date.now();
    const put = await P.installAvailable(a.id);
    const p = (await P.list()).plugins.find((x) => x.id === a.id) || {};
    const ok = put.ok && await P.approve(p.id, p.version, p.permissions, false);
    const go = put.ok && await P.start(p.id);
    return { version: a.version, put, signed: p.signed, key: p.keyId, seconds: (Date.now() - s) / 1000, ok, go };
  )JS", 400000, &e);
  {  // a hiccup of the network says nothing about the app
    const Json j(r);
    const std::string code = jstr(jget(j.root(), "put"), "code");
    const std::string offline = jstr(j.root(), "offline");
    if (!offline.empty() || code == "download") {
      return row("ambient", true, "NOT TESTED: " + (offline.empty() ? "the download failed: " + jstr(jget(j.root(), "put"), "error") : "the catalogue didn’t come: " + offline));
    }
  }
  const bool up = becomes(id, "running", 30000);
  row("ambient-install", up && r.find("\"signed\":true") != std::string::npos, (e.empty() ? r : e) + "; it is " + state(id));
  if (!up) return;
  js("window.__rig.controller.panic(); await new Promise((r) => setTimeout(r, 2500));", 6000);
  const float quiet = loudest(300);
  std::this_thread::sleep_for(std::chrono::seconds(2));
  r = js("return await window.rig.plugins.invoke('com.ryanmye.ambient', 'mood.rain');", 5000, &e);
  float top = 0;
  for (int i = 0; i < 25 && top < 0.005f; ++i) top = std::max(top, loudest(1000));
  std::this_thread::sleep_for(std::chrono::seconds(8));
  const float on = loudest(3000);
  if (app_.launch_.phase == "ambient-card") {
    const float out = heard(3000);
    std::string diag;
    ui([&] { diag = win_io_diag(app_.io_); });
    row("ambient-card", out > 0.002f, "Windows' own meter of its sound output: " + std::to_string(out) + "; " + diag.substr(0, 500));
  }
  std::string logs, playing;
  ui([&] {
    const auto x = app_.plugins_->runner(id);
    if (x) for (const auto &l : x->logs()) logs += l.text.substr(0, 120) + "; ";
    for (const auto &[k, n] : app_.plugins_->stats) playing += k + " " + std::to_string(n) + ", ";
  });
  feel("ambient-feel");
  js("const t = [...document.querySelectorAll('button, [role=tab]')].find((x) => x.offsetParent && /Ambient/.test(x.textContent + (x.title || '') + (x.getAttribute('aria-label') || ''))); t?.click(); await new Promise((r) => setTimeout(r, 1200));", 5000);
  picture("ambient");
  js("window.__rig.ctx.openSettings({ section: 'plugins' }); await new Promise((r) => setTimeout(r, 1500));", 5000);
  picture("settings-plugins");
  js("await window.rig.plugins.openWindow('com.ryanmye.ambient'); window.__rig.ctx.closeSettings(); await new Promise((r) => setTimeout(r, 4000));", 8000);
  const auto shot = std::make_shared<std::promise<bool>>();
  auto shown = shot->get_future();
  ui([&] {
    const auto w = app_.plugins_->window(id);
    if (w && w->loaded()) w->page()->screenshot(app_.launch_.out / "ambient-window.png", [shot](bool ok) { shot->set_value(ok); });
    else shot->set_value(false);
  });
  row("ambient-window", shown.wait_for(std::chrono::seconds(20)) == std::future_status::ready && shown.get(), "its own window opened (ambient-window.png)");
  row("ambient-plays", top > 0.005f && on > 0.002f && playing.find("play.notes") != std::string::npos && playing.find("sounds.play") != std::string::npos,
      "loudest " + std::to_string(on) + " (" + std::to_string(quiet) + " before); " + (e.empty() ? r : e) + "; calls: " + playing + " its log: " + logs.substr(0, 600));
  js("window.__rig.controller.panic(); await new Promise((r) => setTimeout(r, 7000));", 12000);
  const float off = loudest(500);
  row("ambient-panic", off < 0.001f, "loudest " + std::to_string(off) + " seven seconds after PANIC");
  if (app_.launch_.phase == "ambient-card") return;

  // ---- Afterglow: it listens while its switch is on, and goes on from what was played; PANIC takes the memory
  r = js(R"JS(
    const P = window.rig.plugins, id = 'com.ryanmye.ambient', wait = (ms) => new Promise((f) => setTimeout(f, ms));
    const me = async () => (await P.list()).plugins.find((x) => x.id === id);
    const p = await me();
    if (!p.permissions.keys) return { none: p.version };
    const before = p.hearing;
    const saved = await P.saveSettings(id, { afterglow: true }, {}, []);
    await wait(1500);
    const hearing = (await me()).hearing;
    window.__rig.ctx.openSettings({ section: 'plugins' });
    await wait(1200);
    const says = /hears your notes/i.test(document.body.innerText);
    window.__rig.ctx.closeSettings();
    const hands = window.__rig.controller.perform;
    for (const chord of [[60, 64, 67], [57, 60, 65], [55, 59, 62], [60, 64, 72]]) {
      for (const n of chord) hands.noteOn(n, 80);
      await wait(1400);
      for (const n of chord) hands.noteOff(n);
      await wait(100);
    }
    await wait(3500);
    return { before, saved, hearing, says };
  )JS", 40000, &e);
  if (r.find("\"none\"") != std::string::npos) return row("ambient-afterglow", true, "NOT TESTED: " + r);
  const auto starts = [&] {
    int n = 0;
    ui([&] { n = app_.plugins_->stats["play.start"]; });
    return n;
  };
  const int s0 = starts();
  js("return await window.rig.plugins.invoke('com.ryanmye.ambient', 'afterglow');", 5000);
  std::this_thread::sleep_for(std::chrono::seconds(10));
  const float glow = loudest(5000);
  const int s1 = starts();
  js("window.__rig.controller.panic(); await new Promise((r) => setTimeout(r, 8000));", 12000);
  const float gone = loudest(500);
  js("return await window.rig.plugins.invoke('com.ryanmye.ambient', 'afterglow');", 5000);
  std::this_thread::sleep_for(std::chrono::seconds(6));
  const float again = loudest(1000);
  const int s2 = starts();
  js("return await window.rig.plugins.saveSettings('com.ryanmye.ambient', { afterglow: false }, {}, []);", 5000);
  std::this_thread::sleep_for(std::chrono::seconds(1));
  const std::string deaf = js("return (await window.rig.plugins.list()).plugins.find((x) => x.id === 'com.ryanmye.ambient').hearing;", 5000);
  const auto yes = [&](const char *part) { return r.find(part) != std::string::npos; };
  row("ambient-afterglow", yes("\"before\":false") && yes("\"hearing\":true") && yes("\"says\":true") && s1 > s0 && glow > 0.002f && gone < 0.001f && s2 == s1 && again < 0.001f && deaf == "false",
      (e.empty() ? r : e) + "; asked to come in: loudest " + std::to_string(glow) + ", started " + std::to_string(s1 - s0) + "x; after PANIC " + std::to_string(gone) +
          "; asked again: " + std::to_string(again) + ", started " + std::to_string(s2 - s1) + "x; switched off it hears: " + deaf);
}

}  // namespace rigwin
