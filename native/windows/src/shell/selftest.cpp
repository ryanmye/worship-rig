#include "selftest.h"

#include <windows.h>

#include <psapi.h>
#include <tlhelp32.h>

#include <yyjson.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <fstream>

#include "app.h"

namespace rigwin {

namespace {

constexpr const char *kMarker = "\xC3\x9C" "berlebt den Neustart \xE2\x99\xAA";  // "Überlebt den Neustart ♪"

/** Channels, rate, data bytes and the loudest sample (0..1) of a finished WAV; "" or what's wrong with it. */
std::string readWav(const fs::path &p, double *seconds, double *peak) {
  const auto f = readFile(p);
  if (!f) return "can't be read";
  const std::string &s = *f;
  const auto u = [&](size_t at, size_t n) {
    uint32_t v = 0;
    for (size_t k = 0; k < n && at + k < s.size(); ++k) v |= static_cast<uint32_t>(static_cast<unsigned char>(s[at + k])) << (8 * k);
    return v;
  };
  if (s.size() < 44 || s.compare(0, 4, "RIFF") != 0 || s.compare(8, 4, "WAVE") != 0) return "no WAV header";
  if (u(4, 4) + 8 != s.size()) return "the header says " + std::to_string(u(4, 4) + 8) + " bytes, the file has " + std::to_string(s.size());
  uint32_t ch = 0;
  uint32_t rate = 0;
  uint32_t bits = 0;
  for (size_t at = 12; at + 8 <= s.size();) {
    const uint32_t n = u(at + 4, 4);
    if (s.compare(at, 4, "fmt ") == 0) {
      ch = u(at + 10, 2);
      rate = u(at + 12, 4);
      bits = u(at + 22, 2);
    } else if (s.compare(at, 4, "data") == 0) {
      if (!ch || !rate || !bits) return "no format";
      if (at + 8 + n > s.size()) return "cut short";
      *seconds = static_cast<double>(n) / (ch * bits / 8) / rate;
      const size_t step = bits / 8;
      for (size_t i = at + 8; i + step <= at + 8 + n; i += step) {
        double v = 0;
        if (bits == 16) v = static_cast<int16_t>(u(i, 2)) / 32768.0;
        else if (bits == 24) v = static_cast<int32_t>(u(i, 3) << 8) / 2147483648.0;
        else if (bits == 32) {
          const uint32_t r = u(i, 4);
          float x;
          memcpy(&x, &r, 4);
          v = x;
        }
        *peak = std::max(*peak, std::fabs(v));
      }
      return "";
    }
    at += 8 + n + (n & 1);
  }
  return "no sound in it";
}

std::string num(double v, int digits = 3) {
  char b[48];
  snprintf(b, sizeof b, "%.*f", digits, v);
  return b;
}

std::string list(const std::vector<std::string> &v) {
  std::string s;
  for (size_t i = 0; i < v.size() && i < 12; ++i) s += (i ? "; " : "") + v[i];
  return s;
}

}  // namespace

std::string testTone(int seconds) {
  constexpr uint32_t rate = 44100;
  std::string d;
  for (uint32_t i = 0; i < rate * static_cast<uint32_t>(seconds); ++i) {
    const auto v = static_cast<int16_t>(12000 * std::sin(2 * 3.14159265358979 * 220 * i / rate));
    d += static_cast<char>(v & 0xFF);
    d += static_cast<char>((v >> 8) & 0xFF);
  }
  const auto u32 = [](uint32_t v) {
    std::string s(4, '\0');
    for (int k = 0; k < 4; ++k) s[static_cast<size_t>(k)] = static_cast<char>((v >> (8 * k)) & 0xFF);
    return s;
  };
  const auto u16 = [&](uint32_t v) { return u32(v).substr(0, 2); };
  return "RIFF" + u32(36 + static_cast<uint32_t>(d.size())) + "WAVEfmt " + u32(16) + u16(1) + u16(1) + u32(rate) +
         u32(rate * 2) + u16(2) + u16(16) + "data" + u32(static_cast<uint32_t>(d.size())) + d;
}

static std::string tone() { return testTone(1); }

// ---- inside a phase ------------------------------------------------------------------------------------------------

SelfTest::SelfTest(App &app) : app_(app), t_([this] { run(); }) {}
SelfTest::~SelfTest() { t_.join(); }

void SelfTest::row(const std::string &name, bool ok, const std::string &detail) {
  app_.log((ok ? "ok   " : "FAIL ") + name + ": " + detail);
  std::ofstream f(app_.launch_.out / P("rows-" + app_.launch_.phase + ".jsonl"), std::ios::binary | std::ios::app);
  f << obj({{"name", q(name)}, {"ok", ok ? "true" : "false"}, {"detail", q(detail)}}) << "\n";
}

bool SelfTest::ui(std::function<void()> f, int ms) {
  auto done = std::make_shared<std::promise<void>>();
  auto w = done->get_future();
  app_.post([f, done] {
    f();
    done->set_value();
  });
  return w.wait_for(std::chrono::milliseconds(ms)) == std::future_status::ready;
}

std::string SelfTest::js(const std::string &body, int ms, std::string *error) {
  struct Answer { std::string v = "null", e; };
  auto p = std::make_shared<std::promise<Answer>>();
  auto w = p->get_future();
  app_.post([this, body, ms, p] {
    app_.web_.ask(body, static_cast<unsigned>(ms), [p](std::string v, std::string e) { p->set_value({std::move(v), std::move(e)}); });
  });
  Answer a;
  if (w.wait_for(std::chrono::milliseconds(ms + 5000)) == std::future_status::ready) a = w.get();
  else a.e = "the app didn't answer";
  if (error) *error = a.e;
  return a.v;
}

bool SelfTest::until(std::function<bool()> f, int ms) {
  const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms);
  for (;;) {
    bool ok = false;
    ui([&ok, &f] { ok = f(); }, 60000);
    if (ok) return true;
    if (std::chrono::steady_clock::now() > end) return false;
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
  }
}

bool SelfTest::loaded(int count) {
  return until([this, count] { return app_.loads_ >= count && app_.pageLoaded_; }, 60000);
}

float SelfTest::loudest(int ms) {
  float top = 0;
  const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms);
  while (std::chrono::steady_clock::now() < end) {
    ui([this, &top] {
      rig_meters m{};
      m.struct_size = sizeof m;
      if (app_.engine_ && rig_get_meters(app_.engine_, &m) == RIG_OK) top = std::max({top, m.out_peak[0], m.out_peak[1]});
    });
    std::this_thread::sleep_for(std::chrono::milliseconds(10));
  }
  return top;
}

float SelfTest::play(const std::string &name, bool key) {
  js("const c = window.__rig.controller; c.panic(); c.perform.releaseAll(); await new Promise((r) => setTimeout(r, 2500));", 6000);
  const float before = loudest(300);
  std::string e;
  if (key) {  // the A key of the computer's keyboard, as a person would press it
    js("document.activeElement?.blur?.(); document.body.dispatchEvent(new KeyboardEvent('keydown', "
       "{code: 'KeyA', key: 'a', bubbles: true, cancelable: true}));", 5000, &e);
  } else {
    js("window.__rig.controller.perform.noteOn(60, 100);", 5000, &e);
  }
  const float top = loudest(1500);
  js(key ? "document.body.dispatchEvent(new KeyboardEvent('keyup', {code: 'KeyA', key: 'a', bubbles: true, cancelable: true}));"
         : "window.__rig.controller.perform.noteOff(60);", 5000);
  row(name, e.empty() && top > 0.001f && top > before * 1.5f,
      "loudest sample " + num(top, 4) + " after the key, " + num(before, 4) + " before" + (e.empty() ? "" : "; " + e));
  return top;
}

bool SelfTest::picture(const std::string &name) {
  auto p = std::make_shared<std::promise<bool>>();
  auto w = p->get_future();
  const fs::path file = app_.launch_.out / P(name + ".png");
  app_.post([this, p, file] { app_.web_.screenshot(file, [p](bool ok) { p->set_value(ok); }); });
  const bool ok = w.wait_for(std::chrono::seconds(20)) == std::future_status::ready && w.get();
  std::error_code ec;
  return ok && fs::file_size(file, ec) > 20000;
}

void SelfTest::quit() {
  app_.post([this] { app_.closing(); });
}

void SelfTest::run() {
  const std::string &p = app_.launch_.phase;
  if (p == "main") main();
  else if (p == "again") again();
  else if (p == "lost") lost();
  else if (p == "sound") sound();
  else if (p == "mac") mac();
  else if (p == "plugins") plugins();
  else if (p == "ambient-card") ambient();
  else if (p == "ambient") {
    ambient();
    store();
  }
  else if (p == "crash") {
    row("crash-start", loaded(1), "the page is up; now it ends badly on purpose");
    ui([] { *reinterpret_cast<volatile int *>(8) = 1; }, 5000);
    row("crash-crash", false, "it didn't");
  }
  quit();
}

bool SelfTest::boot(const std::string &name, std::string *out) {
  std::string e;
  const std::string r = js(R"JS(
    const end = Date.now() + 40000;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    while (!(window.__rig && window.__rig.ready) && Date.now() < end) await sleep(50);
    if (!window.__rig) return { why: 'no window.__rig' };
    await Promise.race([window.__rig.ready, sleep(Math.max(0, end - Date.now())).then(() => { throw new Error('not ready'); })]);
    const { store, engine } = window.__rig;
    const hello = await engine._hello;
    const st = store.get();
    return { engine: engine.constructor.name, hello, schema: st.schema, songs: st.songOrder.length, set: st.setlistOrder.length,
      current: st.settings.currentSongId, pristine: store.pristine, view: st.settings.view, load: store.loadInfo && store.loadInfo.status,
      agent: navigator.userAgent, visible: document.visibilityState, persisted: !!localStorage.length };
  )JS", 45000, &e);
  const Json j(r);
  const bool ok = e.empty() && jstr(j.root(), "engine") == "BridgeEngine";
  row(name, ok, e.empty() ? r.substr(0, 900) : e);
  if (out) *out = r;
  return ok;
}

void SelfTest::main() {
  std::string e;
  std::string r;
  UINT dpi = 0;
  ui([&] { dpi = GetDpiForWindow(app_.hwnd_); });
  row("window", dpi > 0, "a window at " + std::to_string(dpi) + " dpi, " + windowsVersion() + ", WebView2 " + WebView::runtime());
  if (!loaded(1)) {
    std::string asked;
    ui([&] { asked = list(app_.asked_); });
    row("page", false, "rig://app/index.html didn't load; " + asked);
    return;
  }
  row("page", true, "rig://app/index.html loaded");
  if (!boot("boot", &r)) return;
  const Json b(r);
  yyjson_val *hello = jget(b.root(), "hello");
  row("bridge-hello", jnum(hello, "protocol") == 1, jtext(hello).substr(0, 500));
  row("songs", jnum(b.root(), "schema") == 2 && jnum(b.root(), "songs") >= 5,
      num(jnum(b.root(), "songs"), 0) + " songs in the library, " + num(jnum(b.root(), "set"), 0) + " setlists");

  r = js(R"JS(
    const i = await window.rig.getInfo();
    return { shell: window.rig.shell, platform: window.rig.platform, version: i.version, licences: (i.licenses || []).length,
      menu: window.__rigShell.menuReady(), webMidi: navigator.requestMIDIAccess && !!navigator.requestMIDIAccess.nativeMidi,
      mac: ['garageBandScan', 'audioUnits'].filter((k) => k in window.rig),
      updates: (await window.rig.getUpdateStatus()).state };
  )JS", 10000, &e);
  {
    const Json j(r);
    row("shell", jstr(j.root(), "platform") == "windows" && jstr(j.root(), "version") == appVersion() && jbool(j.root(), "menu") &&
                     jbool(j.root(), "webMidi") && yyjson_arr_size(jget(j.root(), "mac")) == 0 &&
                     jstr(j.root(), "updates") == "unsupported", e.empty() ? r : e);
  }

  uint64_t f0 = 0;
  uint64_t f1 = 0;
  const auto frames = [this](uint64_t *f) {
    rig_meters m{};
    m.struct_size = sizeof m;
    if (rig_get_meters(app_.engine_, &m) == RIG_OK) *f = m.frames;
  };
  until([&] { frames(&f0); return f0 > 0; }, 20000);
  ui([&] { frames(&f0); });
  std::this_thread::sleep_for(std::chrono::seconds(1));
  std::string diag;
  ui([&] { frames(&f1); diag = win_io_diag(app_.io_); });
  row("audio", f1 - f0 > 40000 && f1 - f0 < 60000, std::to_string(f1 - f0) + " frames in a second; " + diag.substr(0, 400));

  js("await window.__rig.controller.packsReady; const c = window.__rig.controller; const end = Date.now() + 40000;"
     "while (!c.status.ready && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return c.status.ready;", 45000);
  feel();
  play("note-key", true);
  picture("perform");

  r = js(R"JS(
    const { store, controller } = window.__rig;
    const from = store.get().settings.currentSongId;
    await controller.nextSong();
    const end = Date.now() + 15000;
    while ((store.get().settings.currentSongId === from || controller._debug().appliedId === from) && Date.now() < end) {
      await new Promise((r) => setTimeout(r, 50));
    }
    const to = store.get().settings.currentSongId;
    return { from, to, applied: controller._debug().appliedId };
  )JS", 20000, &e);
  {
    const Json j(r);
    const std::string to = jstr(j.root(), "to");
    row("song-switch", !to.empty() && to != jstr(j.root(), "from") && to == jstr(j.root(), "applied"), e.empty() ? r : e);
  }
  play("note-next-song", false);

  // what the page's own buttons call: Save twice, back to the first, then the second over one bar (2 s at 120)
  r = js(R"JS(
    const { store, controller } = window.__rig;
    const scenes = controller.scenes;
    const id = store.get().settings.currentSongId;
    const song = () => store.getSong(id);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const heard = () => scenes.shown(song()).patch.slots[0].gain;
    store.set(`songs.${id}.tempo`, 120);
    store.set(`songs.${id}.patch.slots.0.gain`, 0.2);
    await wait(300);
    const one = scenes.save(0, { name: 'Leise' });
    scenes.go(null);
    await wait(900);
    store.set(`songs.${id}.patch.slots.0.gain`, 0.9);
    await wait(300);
    const two = scenes.save(1, { name: 'Laut', comeIn: { bars: 1 } });
    scenes.go(0);
    await wait(1200);
    const low = heard();
    scenes.go(1);
    await wait(900);
    const midway = heard();
    await wait(2500);
    return { one, two, saved: (song().scenes || []).map((x) => x.name), playing: scenes.state().n, low, midway, high: heard() };
  )JS", 20000, &e);
  {
    const Json j(r);
    const double low = jnum(j.root(), "low");
    const double mid = jnum(j.root(), "midway");
    const double high = jnum(j.root(), "high");
    row("snapshots", yyjson_arr_size(jget(j.root(), "saved")) == 2 && jnum(j.root(), "playing") == 1 && low < 0.25 && high > 0.85 &&
                         mid > low + 0.05 && mid < high - 0.05, e.empty() ? r : e);
  }

  js("window.__rig.controller.panic(); await new Promise((r) => setTimeout(r, 2500));", 6000);
  const float quiet = loudest(300);
  r = js(R"JS(
    const { store, controller } = window.__rig;
    const id = store.get().settings.currentSongId;
    const was = store.getSong(id).drone.mode;
    if (was === 'off') await controller.handleCommand({ v: 1, type: 'droneToggle' });
    await new Promise((r) => setTimeout(r, 3000));
    return { was, now: store.getSong(id).drone.mode };
  )JS", 10000, &e);
  const float drone = loudest(500);
  js("await window.__rig.controller.handleCommand({ v: 1, type: 'droneToggle' }); await new Promise((r) => setTimeout(r, 3000));", 8000);
  row("drone", drone > 0.001f, "loudest sample " + num(drone, 4) + " with the drone on, " + num(quiet, 4) + " before; " + (e.empty() ? r : e));

  r = js("const s = await window.__rig.controller.record(); await new Promise((r) => setTimeout(r, 800));"
         "window.__rig.controller.perform.noteOn(64, 110); await new Promise((r) => setTimeout(r, 1500));"
         "window.__rig.controller.perform.noteOff(64); const st = window.__rigShell.recordingState();"
         "const e = await window.__rig.controller.record(); return { state: st, start: s, end: e };", 25000, &e);
  {
    fs::path wav;
    std::error_code ec;
    for (fs::recursive_directory_iterator it(app_.paths_.recordings, ec), end; !ec && it != end; it.increment(ec)) {
      if (it->path().extension() == ".wav") wav = it->path();
    }
    double sec = 0;
    double peak = 0;
    const std::string why = wav.empty() ? "no file" : readWav(wav, &sec, &peak);
    const std::string shown = js("const p = " + q(U(wav)) + "; return window.rig.revealFile(p.replaceAll('\\\\', '/'));", 5000);
    row("recording", why.empty() && sec > 1.5 && peak > 0.001 && shown.find("\"ok\":true") != std::string::npos,
        why + " " + U(wav.filename()) + ", " + num(sec, 2) + " s, loudest " + num(peak, 4) + "; Explorer: " + shown + "; " + (e.empty() ? r.substr(0, 400) : e));
  }

  r = js(R"JS(
    const text = 'Lied é ü — ♪\n{"schema":2}\n';
    const a = await window.rig.saveText('Lied é: "1"?.json', text);
    const el = document.createElement('a');
    el.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
    el.download = 'Klick ü.json';
    document.body.append(el);
    el.click();
    el.remove();
    await new Promise((r) => setTimeout(r, 1000));
    return a;
  )JS", 10000, &e);
  {
    const fs::path dir = app_.paths_.data / "Saves";
    const auto one = readFile(dir / P("Lied \xC3\xA9- -1--.json"));
    const auto two = readFile(dir / P("Klick \xC3\xBC.json"));
    row("save-file", one && two && *one == *two && one->size() > 20, (e.empty() ? r : e) + (two ? "" : "; the download link wrote nothing"));
  }

  js("window.open('https://github.com/ryanmye/worship-rig'); await new Promise((r) => setTimeout(r, 300));"
     "setTimeout(() => { location.href = 'https://example.com/'; }, 0);", 5000);
  std::this_thread::sleep_for(std::chrono::milliseconds(700));
  js("setTimeout(() => { location.href = 'file:///C:/Windows/win.ini'; }, 0);", 5000);
  std::this_thread::sleep_for(std::chrono::milliseconds(700));
  r = js("return { here: location.href, up: !!window.__rig };", 5000, &e);
  std::vector<std::string> opened;
  ui([&] { opened = app_.opened_; });
  const auto has = [&](const std::string &u) { return std::find(opened.begin(), opened.end(), u) != opened.end(); };
  row("links", has("https://github.com/ryanmye/worship-rig") && has("https://example.com/") && r.find("rig://app/index.html") != std::string::npos &&
                   r.find("true") != std::string::npos, "to the browser: " + list(opened) + "; the page: " + (e.empty() ? r : e));

  r = js(R"JS(
    const get = async (u, h) => { const x = await fetch(u, { headers: h || {} }); return x.status + ' ' + (await x.arrayBuffer()).byteLength; };
    return { part: await get('/index.html', { Range: 'bytes=0-99' }), health: await get('/api/health'), secure: isSecureContext, origin: location.origin };
  )JS", 10000, &e);
  row("addresses", r.find("\"206 100\"") != std::string::npos && r.find("\"secure\":true") != std::string::npos && r.find("\"origin\":\"rig://app\"") != std::string::npos,
      e.empty() ? r : e);

  const fs::path pads = app_.paths_.data / P("Pads \xC3\x9C");
  writeFile(pads / P("Fl\xC3\xA4" "che - Eb.wav"), tone());
  writeFile(pads / "Warm C.wav", tone());
  writeFile(pads / "notes.txt", "x");
  r = js("const f = await window.rig.choosePadFolder(); const l = await window.rig.listPads();"
         "return { name: f.name, files: l.map((x) => x.name), root: (await window.rig.getInfo()).padsRoot };", 10000, &e);
  row("pads", r.find("\"Fl\xC3\xA4" "che - Eb.wav\"") != std::string::npos && r.find("Warm C.wav") != std::string::npos && r.find("notes.txt") == std::string::npos,
      e.empty() ? r : e);

  const fs::path pack = app_.paths_.samples / P("Tr\xC3\xB6" "ten");
  writeFile(pack / "samples" / P("Tr\xC3\xB6te C4.wav"), tone());
  writeFile(pack / "manifest.json", R"({"version":1,"instruments":[{"id":"selftest-horn","name":"Tröte","category":"Test",)"
            R"("loop":false,"release":0.3,"layers":[{"dir":"samples","hiVel":127,"files":{"60":"Tröte C4.wav"}}]}]})");
  r = js(R"JS(
    const { store, controller } = window.__rig;
    const scan = await controller.rescanUserSamples();
    const direct = await window.rig.rescanUserSamples();
    const id = store.get().settings.currentSongId;
    store.set(`songs.${id}.patch.slots.0.instrument`, { type: 'sampler', id: 'user:selftest-horn' });
    await new Promise((r) => setTimeout(r, 2500));
    return { count: direct.count, errors: direct.errors, names: (direct.instruments || []).map((i) => i.name), slot: store.getSong(id).patch.slots[0].instrument };
  )JS", 25000, &e);
  {
    const Json j(r);
    row("my-samples", jnum(j.root(), "count") == 1 && yyjson_arr_size(jget(j.root(), "errors")) == 0, e.empty() ? r : e);
  }
  play("my-samples-note", false);

  r = js("const d = await window.rig.copyDetails(); return d.text;", 10000, &e);
  {
    const Json j(r);
    const std::string t = yyjson_is_str(j.root()) ? yyjson_get_str(j.root()) : "";
    wchar_t home[512] = L"";
    GetEnvironmentVariableW(L"USERPROFILE", home, 512);
    std::string low = t;
    std::string h = narrow(home);
    for (std::string *s : {&low, &h}) std::transform(s->begin(), s->end(), s->begin(), [](unsigned char c) { return static_cast<char>(c < 128 ? tolower(c) : c); });
    writeFile(app_.launch_.out / "details.txt", t);
    row("copy-details", t.find("WebView2") != std::string::npos && t.find("Last log lines") != std::string::npos && !h.empty() && low.find(h) == std::string::npos && low.find("\\users\\") == std::string::npos && low.find("/users/") == std::string::npos,
        std::to_string(t.size()) + " bytes, no user folder in them; " + e);
  }

  r = js(R"JS(
    const { store } = window.__rig;
    const id = store.get().settings.currentSongId;
    store.set(`songs.${id}.name`, )JS" + q(kMarker) + R"JS();
    const w = await window.rig.backupNow(store.exportJSON({ pretty: false }));
    const l = await window.rig.latestBackup();
    return { wrote: w.path || w.error, same: l.path === w.path, via: l.via, marker: (l.text || '').includes()JS" + q(kMarker) + R"JS() };
  )JS", 10000, &e);
  row("backup", r.find("\"same\":true") != std::string::npos && r.find("\"marker\":true") != std::string::npos, e.empty() ? r : e);

  js("document.querySelector('#view-switch button:nth-of-type(2), #view-switch [role=radio]:nth-of-type(2)')?.click(); await new Promise((r) => setTimeout(r, 1500));", 5000);
  const bool p2 = picture("edit");
  js("document.getElementById('btn-settings').click(); await new Promise((r) => setTimeout(r, 1500));", 5000);
  const bool p3 = picture("settings");
  r = js(R"JS(
    const bad = /.{0,40}(\u2318|\u2325|\u2303|Finder|[Mm]enu.bar|macOS|this Mac|your Mac|Mac app|System Settings|Trash).{0,40}/g;
    const found = [];
    const fine = 'and Audio Units (they only exist on the Mac).'; // Settings › About, what Windows doesn't have
    const look = (where) => {
      const texts = [document.body.innerText, ...[...document.querySelectorAll('[title]')].map((e) => e.title)];
      for (const t of texts) for (const m of t.replace(fine, '').matchAll(bad)) found.push(where + ': ' + m[0]);
    };
    const tabs = [...document.querySelectorAll('[data-testid=settings-nav] [role=tab]')];
    for (const t of tabs) {
      t.click();
      await new Promise((r) => setTimeout(r, 400));
      look(t.textContent.trim());
    }
    return { tabs: tabs.map((t) => t.textContent.trim()), found: [...new Set(found)] };
  )JS", 20000, &e);
  const bool p4 = picture("settings-about");
  row("pictures", p2 && p3 && p4, "perform, edit, settings, settings-about (.png)");
  {
    const Json j(r);
    yyjson_val *found = jget(j.root(), "found");
    row("words", yyjson_is_arr(found) && yyjson_arr_size(found) == 0 && yyjson_arr_size(jget(j.root(), "tabs")) >= 5, e.empty() ? r : e);
  }
  js("window.__rig.ctx.closeSettings(); window.__rig.ctx.setView('perform');", 5000);

  remote();
  desk();
  files();

  std::vector<std::string> errors;
  std::vector<std::string> bad;
  ui([&] { errors = app_.pageErrors_; bad = app_.badHttp_; });
  row("console", errors.empty(), errors.empty() ? "no error in the page" : list(errors));
  row("requests", bad.empty(), bad.empty() ? "every address answered" : list(bad));

  // the page's process dies: the app silences it, loads it again, and the songs are still there
  int loads = 0;
  ui([&] {
    loads = app_.loads_;
    app_.web_.devtools("Page.crash", "{}");
  });
  const bool back = until([&] { return app_.failedPages_ == 1 && app_.loads_ > loads; }, 40000);
  row("page-crash", back, back ? "the page's process was ended; the app loaded it again" : "no new page after a crash");
  if (back && boot("page-crash-boot", &r)) {
    js("const c = window.__rig.controller; const end = Date.now() + 30000;"
       "while (!c.status.ready && Date.now() < end) await new Promise((r) => setTimeout(r, 100));", 35000);
    play("page-crash-note", true);
  }
}

void SelfTest::again() {
  std::string e;
  std::string r;
  if (!loaded(1)) return row("restart-page", false, "no page after the restart");
  if (!boot("restart-boot")) return;
  r = js("const s = window.__rig.store.get(); return Object.values(s.songs).map((x) => x.name);", 5000, &e);
  row("library-survives", r.find(kMarker) != std::string::npos,
      r.find(kMarker) != std::string::npos ? "the renamed song is there after closing and starting again" : (e.empty() ? r.substr(0, 400) : e));
  js("const c = window.__rig.controller; const end = Date.now() + 30000;"
     "while (!c.status.ready && Date.now() < end) await new Promise((r) => setTimeout(r, 100));", 35000);
  play("restart-note", true);
  std::string pads;
  ui([&] { pads = U(app_.pads_); });
  row("pads-survive", pads.find("Pads ") != std::string::npos, pads);

  wchar_t exe[2048];
  GetModuleFileNameW(nullptr, exe, 2048);
  std::wstring cmd = L"\"" + std::wstring(exe) + L"\" --data-root \"" + app_.launch_.root.wstring() + L"\"";
  STARTUPINFOW si{};
  si.cb = sizeof si;
  PROCESS_INFORMATION pi{};
  bool ended = false;
  if (CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &si, &pi)) {
    ended = WaitForSingleObject(pi.hProcess, 20000) == WAIT_OBJECT_0;
    if (!ended) TerminateProcess(pi.hProcess, 1);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
  }
  int seen = 0;
  ui([&] { seen = app_.activations_; });
  row("second-start", ended && seen == 1, ended ? "the second start ended and asked this one to come forward " + std::to_string(seen) + "x"
                                                : "the second start stayed");

  // two page crashes within a minute: words, not a loop
  for (int i = 1; i <= 2; ++i) {
    int loads = 0;
    ui([&] {
      loads = app_.loads_;
      app_.web_.devtools("Page.crash", "{}");
    });
    until([&] { return app_.failedPages_ == i && app_.loads_ > loads; }, 40000);
    std::this_thread::sleep_for(std::chrono::milliseconds(500));
  }
  r = js("return document.body.innerText;", 5000, &e);
  row("page-crash-twice", r.find("Your songs are saved") != std::string::npos || r.find("your songs are saved") != std::string::npos, e.empty() ? r.substr(0, 200) : e);
  js("document.querySelector('a').click();", 5000);
  std::this_thread::sleep_for(std::chrono::seconds(1));
  boot("page-crash-link");
}

void SelfTest::lost() {
  std::string asked;
  if (!loaded(1) || !boot("lost-boot")) return;
  const bool offered = until([this] { return !app_.asked_.empty(); }, 70000);
  ui([&] { asked = list(app_.asked_); });
  std::string r;
  for (int i = 0; i < 40; ++i) {
    r = js("return Object.values(window.__rig.store.get().songs).map((x) => x.name);", 5000);
    if (r.find(kMarker) != std::string::npos) break;
    std::this_thread::sleep_for(std::chrono::milliseconds(250));
  }
  row("lost-library", offered && r.find(kMarker) != std::string::npos,
      "the page's storage was deleted; asked: " + asked + (r.find(kMarker) != std::string::npos ? "; the songs came back from the backup" : "; the songs didn't come back"));
}

/** A new PC, and the library a Mac exported: Settings › Import…, every song and set as it was, and it plays. */
void SelfTest::mac() {
  std::string e;
  if (!loaded(1) || !boot("mac-boot")) return;
  const auto file = readFile(app_.launch_.macLibrary);
  if (!file) return row("mac-library", false, "no file at " + U(app_.launch_.macLibrary));
  const std::string r = js("const text = " + q(*file) + R"JS(;
    const { store, ctx, controller } = window.__rig;
    ctx.openSettings('backups');
    await new Promise((r) => setTimeout(r, 800));
    const input = document.querySelector('input[type=file][aria-label="Import library file"]');
    const files = new DataTransfer();
    files.items.add(new File([text], 'Worship Rig library.json', { type: 'application/json' }));
    input.files = files.files;
    input.dispatchEvent(new Event('change'));
    const there = JSON.parse(text);
    const same = (k) => JSON.stringify(store.get()[k]) === JSON.stringify(there[k]);
    const end = Date.now() + 10000;
    while (!same('songOrder') && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    ctx.closeSettings();
    const id = there.songOrder[0];
    controller.selectSong(id);
    while (controller._debug().appliedId !== id && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
    const s = store.getSong(id);
    return { songs: same('songs'), order: same('songOrder'), sets: same('setlists'), playing: controller._debug().appliedId === id,
      name: s.name, sounds: s.patch.slots.length, snapshots: (s.scenes || []).map((x) => x.name) };
  )JS", 30000, &e);
  const Json j(r);
  row("mac-library", jbool(j.root(), "songs") && jbool(j.root(), "order") && jbool(j.root(), "sets") && jbool(j.root(), "playing"), e.empty() ? r : e);
  js("await new Promise((r) => setTimeout(r, 2000));", 5000);
  play("mac-library-note", true);
}

/** Windows' own sound, as people get it: with a card it plays, without one the page says so. */
void SelfTest::sound() {
  std::string e;
  if (!loaded(1) || !boot("sound-boot")) return;
  js("const c = window.__rig.controller; const end = Date.now() + 40000;"
     "while (!c.status.ready && Date.now() < end) await new Promise((r) => setTimeout(r, 100));", 45000);
  std::this_thread::sleep_for(std::chrono::seconds(2));
  std::string diag;
  ui([&] { diag = win_io_diag(app_.io_); });
  const Json d(diag);
  yyjson_val *audio = jget(d.root(), "audio");
  const size_t outputs = yyjson_arr_size(jget(audio, "outputs"));
  const std::string head = js("return document.getElementById('audio-text').textContent + ' | ' + document.getElementById('audio-led').className;", 5000, &e);
  const std::string said = js("return [...document.querySelectorAll('body *')].filter((x) => !x.children.length && /[Ss]ound|output/.test(x.textContent)"
                              " && x.closest('[class*=toast], [class*=banner]')).map((x) => x.textContent.trim()).slice(0, 5);", 5000, &e);
  picture(outputs ? "sound-card" : "no-sound-card");
  const bool okay = head.find("Sound OK") != std::string::npos;
  if (!outputs) {
    const bool free = js("return document.getElementById('overlay-start').hidden;", 5000, &e) == "true";
    row("no-sound-card", !okay && free && said.find("No sound output. Plug in") != std::string::npos, std::string(free ? "" : "A PAGE LIES OVER THE APP; ") + "no output on this machine; the top bar: " + head + "; the page: " + said + "; " + diag.substr(0, 500));
    return;
  }
  row("sound-card", okay && jbool(audio, "running") && jstr(audio, "driver") != "none", "the top bar: " + head + "; " + diag.substr(0, 700));
  uint64_t f0 = 0;
  uint64_t f1 = 0;
  const auto frames = [this](uint64_t *f) {
    rig_meters m{};
    m.struct_size = sizeof m;
    if (rig_get_meters(app_.engine_, &m) == RIG_OK) *f = m.frames;
  };
  ui([&] { frames(&f0); });
  std::this_thread::sleep_for(std::chrono::seconds(2));
  ui([&] { frames(&f1); });
  const double rate = jnum(audio, "rate", 48000);
  const double got = static_cast<double>(f1 - f0) / 2;
  row("sound-card-clock", got > rate * 0.9 && got < rate * 1.1, num(got, 0) + " frames a second at " + num(rate, 0) + " Hz");
  play("sound-card-note", true);
}

/** What it costs: how long until the songs are ready, the memory, and the processor while nobody plays. */
void SelfTest::feel(const std::string &name) {
  FILETIME born{};
  FILETIME x{};
  FILETIME now{};
  GetProcessTimes(GetCurrentProcess(), &born, &x, &x, &x);
  GetSystemTimeAsFileTime(&now);
  const auto n64 = [](const FILETIME &f) { return (static_cast<uint64_t>(f.dwHighDateTime) << 32) | f.dwLowDateTime; };
  const double ready = static_cast<double>(n64(now) - n64(born)) / 1e7;
  // the app and the browser processes under it
  const auto family = [] {
    std::vector<DWORD> v = {GetCurrentProcessId()};
    const HANDLE s = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
    for (size_t i = 0; i < v.size(); ++i) {
      PROCESSENTRY32W p{};
      p.dwSize = sizeof p;
      for (BOOL more = Process32FirstW(s, &p); more; more = Process32NextW(s, &p)) {
        if (p.th32ParentProcessID == v[i] && std::find(v.begin(), v.end(), p.th32ProcessID) == v.end()) v.push_back(p.th32ProcessID);
      }
    }
    CloseHandle(s);
    return v;
  };
  struct Use { double own = 0, all = 0, cpu = 0, ownCpu = 0; size_t processes = 0; };
  const auto use = [&] {
    Use u;
    for (const DWORD id : family()) {
      const HANDLE h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ, FALSE, id);
      if (!h) continue;
      PROCESS_MEMORY_COUNTERS_EX m{};
      GetProcessMemoryInfo(h, reinterpret_cast<PROCESS_MEMORY_COUNTERS *>(&m), sizeof m);
      FILETIME c{};
      FILETIME k{};
      FILETIME t{};
      GetProcessTimes(h, &c, &c, &k, &t);
      CloseHandle(h);
      const double mb = static_cast<double>(m.PrivateUsage) / 1048576;
      const double sec = static_cast<double>(n64(k) + n64(t)) / 1e7;
      u.all += mb;
      u.cpu += sec;
      ++u.processes;
      if (id == GetCurrentProcessId()) {
        u.own = mb;
        u.ownCpu = sec;
      }
    }
    return u;
  };
  const Use a = use();
  std::this_thread::sleep_for(std::chrono::seconds(10));
  const Use b = use();
  row(name, true, "songs ready " + num(ready, 1) + " s after the start; memory " + num(b.all, 0) + " MB in " + std::to_string(b.processes) +
                        " processes, the app itself " + num(b.own, 0) + " MB; processor at rest " + num((b.cpu - a.cpu) * 10, 1) +
                        "% of one core, the app itself " + num((b.ownCpu - a.ownCpu) * 10, 1) + "%");
}

// ---- the conductor -------------------------------------------------------------------------------------------------

static DWORD phase(const std::string &name, const fs::path &out, const fs::path &root, const fs::path &macLibrary, DWORD seconds) {
  wchar_t exe[2048];
  GetModuleFileNameW(nullptr, exe, 2048);
  std::wstring cmd = L"\"" + std::wstring(exe) + L"\" --self-test-phase " + wide(name) + L" --out \"" + out.wstring() +
                     L"\" --data-root \"" + root.wstring() + L"\" --mac-library \"" + macLibrary.wstring() + L"\"";
  STARTUPINFOW si{};
  si.cb = sizeof si;
  PROCESS_INFORMATION pi{};
  const HANDLE job = CreateJobObjectW(nullptr, nullptr);
  if (!CreateProcessW(nullptr, cmd.data(), nullptr, nullptr, FALSE, CREATE_SUSPENDED, nullptr, nullptr, &si, &pi)) return 9001;
  AssignProcessToJobObject(job, pi.hProcess);  // a hung phase goes with its browser
  ResumeThread(pi.hThread);
  DWORD code = 9002;
  if (WaitForSingleObject(pi.hProcess, seconds * 1000) == WAIT_OBJECT_0) GetExitCodeProcess(pi.hProcess, &code);
  else TerminateJobObject(job, 9002);
  WaitForSingleObject(pi.hProcess, 5000);
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  CloseHandle(job);
  return code;
}

int runSelfTest(const fs::path &out0, const std::string &only, const fs::path &macLibrary) {
  std::error_code ec;
  const fs::path out = fs::absolute(out0, ec);
  fs::create_directories(out, ec);
  const fs::path root = fs::temp_directory_path(ec) / P("Rig Jos\xC3\xA9 \xC3\x91" "and\xC3\xBA \xE9\x9F\xB3 " + std::to_string(GetCurrentProcessId()));
  std::vector<std::string> rows;
  int failed = 0;
  std::string txt;
  const auto add = [&](const std::string &json) {
    const Json j(json);
    const bool ok = jbool(j.root(), "ok");
    rows.push_back(json);
    if (!ok) ++failed;
    txt += (ok ? "ok    " : "FAIL  ") + jstr(j.root(), "name") + ": " + jstr(j.root(), "detail") + "\r\n";
  };
  const auto own = [&](const std::string &name, bool ok, const std::string &detail) {
    add(obj({{"name", q(name)}, {"ok", ok ? "true" : "false"}, {"detail", q(detail)}}));
  };
  const auto run = [&](const std::string &name, DWORD seconds) {
    const ULONGLONG t0 = GetTickCount64();
    // the Mac's library goes into an empty app, and so do the plugins
    const bool fresh = name == "mac" || name == "plugins" || name.rfind("ambient", 0) == 0;
    const DWORD code = phase(name, out, fresh ? root / P(name) : root, fs::absolute(macLibrary, ec), seconds);
    if (const auto t = readFile(out / P("rows-" + name + ".jsonl"))) {
      size_t at = 0;
      while (at < t->size()) {
        const size_t e = std::min(t->find('\n', at), t->size());
        if (e > at) add(t->substr(at, e - at));
        at = e + 1;
      }
    }
    const std::string took = num(static_cast<double>(GetTickCount64() - t0) / 1000, 1) + " s";
    if (name != "crash") own(name + "-closed", code == 0, (code == 9002 ? "stopped after " + took + ": it hung" : "ended with " + std::to_string(code) + " after " + took));
    return code;
  };
  const Paths p = makePaths({}, {}, {}, {}, root);
  if (only.empty()) {
    run("main", 420);
    int backups = 0;
    for (fs::directory_iterator it(p.backups, ec), end; !ec && it != end; it.increment(ec)) ++backups;
    own("backup-on-disk", backups >= 1, std::to_string(backups) + " backups in the backups folder after closing");
    run("again", 300);
    fs::remove_all(p.web, ec);
    own("storage-deleted", !ec && !fs::exists(p.web, ec), "the page's storage folder was deleted on purpose");
    run("lost", 180);
    const DWORD c = run("crash", 120);
    const auto note = readFile(p.logs / "crash.txt");
    own("crash-note", c != 0 && c != 9002 && note && note->find("c0000005") != std::string::npos && note->find("Worship Rig.exe+0x") != std::string::npos,
        note ? note->substr(0, 300) : "no note");
    if (note) writeFile(out / "crash.txt", *note);
  }
  if (only.empty() || only == "plugins") run("plugins", 420);
  if (only == "ambient-card") run("ambient-card", 140);  // through Windows' own sound
  if (only == "ambient") run("ambient", 1700);  // it goes online: only when asked for
  if (!macLibrary.empty() && (only.empty() || only == "mac")) run("mac", 180);
  if (only.empty() || only == "sound") run("sound", 180);
  for (const char *n : {"plugins", "ambient", "ambient-card"}) {
    const fs::path log = makePaths({}, {}, {}, {}, root / P(n)).logs / "Worship Rig.log";
    if (fs::exists(log, ec)) fs::copy_file(log, out / P(std::string(n) + ".log"), fs::copy_options::overwrite_existing, ec);
  }
  for (const char *f : {"Worship Rig.log", "Worship Rig.1.log"}) fs::copy_file(p.logs / f, out / f, fs::copy_options::overwrite_existing, ec);
  fs::remove_all(root, ec);

  txt += "\r\n" + std::to_string(rows.size() - static_cast<size_t>(failed)) + " of " + std::to_string(rows.size()) + " rows passed\r\n";
  writeFile(out / "self-test.txt", txt);
  writeFile(out / "self-test.json", obj({{"version", q(appVersion())}, {"windows", q(windowsVersion())}, {"webview2", q(WebView::runtime())},
                                         {"passed", failed ? "false" : "true"}, {"failed", std::to_string(failed)}, {"rows", arr(rows)}}));
  return failed ? 1 : 0;
}

}  // namespace rigwin
