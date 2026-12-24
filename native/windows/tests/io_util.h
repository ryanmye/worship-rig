// Test helpers: an engine whose events are collected, and a log.
#pragma once
#include <atomic>
#include <chrono>
#include <mutex>
#include <string>
#include <thread>

#include "doctest.h"
#include "midi_goodbye.h"
#include "rig/rig_engine.h"
#include "win_io_test.h"

extern std::atomic<long> g_rtAllocs;

template <class F>
bool eventually(F f, int ms = 5000) {
  const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms);
  while (std::chrono::steady_clock::now() < end) {
    if (f()) return true;
    std::this_thread::sleep_for(std::chrono::milliseconds(2));
  }
  return f();
}

struct Lines {
  std::mutex mu;
  std::string all;
  std::size_t mark = 0;
  void add(const char *s, std::size_t n) {
    std::lock_guard<std::mutex> lk(mu);
    all.append(s, n);
    all += '\n';
  }
  /** Forget what came so far. */
  void clear() {
    std::lock_guard<std::mutex> lk(mu);
    mark = all.size();
  }
  std::string text() {
    std::lock_guard<std::mutex> lk(mu);
    return all.substr(mark);
  }
  bool has(const std::string &s) { return text().find(s) != std::string::npos; }
  bool waitFor(const std::string &s, int ms = 5000) {
    const bool ok = eventually([&] { return has(s); }, ms);
    if (!ok) MESSAGE("never came: " << s << "\nin:\n" << text().substr(0, 3000));
    return ok;
  }
  int count(const std::string &s) {
    const std::string t = text();
    int n = 0;
    for (std::size_t i = t.find(s); i != std::string::npos; i = t.find(s, i + s.size())) ++n;
    return n;
  }
};

inline winio::AudioTimings quickAudio() { return {10, 150, 5, 20, 60, 40, 8000}; }
inline winio::MidiTimings quickMidi() { return {20, 40, 8000}; }

/** WinIo plus an engine wired as the shell wires them. */
struct Rig {
  Lines events, log;
  winio::MidiGoodbye bye;
  WinIo *io = nullptr;
  rig_engine *e = nullptr;
  rig_host host{};

  static WinIoOptions options(Lines *log) {
    WinIoOptions o;
    o.log = [](void *c, const char *s) { static_cast<Lines *>(c)->add(s, std::char_traits<char>::length(s)); };
    o.log_ctx = log;
    return o;
  }
  Rig(std::unique_ptr<winio::AudioDriver> a, std::unique_ptr<winio::MidiApi> m, winio::AudioTimings t = quickAudio(),
      winio::MidiTimings mt = quickMidi())
      : Rig(win_io_create_over(options(&log), std::move(a), std::move(m), t, mt)) {}
  explicit Rig(WinIo *w) : io(w) {
    host.struct_size = sizeof host;
    win_io_fill_host(io, &host);
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.mode = RIG_MODE_REALTIME;
    cfg.seed = 7;
    cfg.on_event = [](void *u, const char *j, std::size_t n) {
      static_cast<Rig *>(u)->events.add(j, n);
      static_cast<Rig *>(u)->bye.saw({j, n});
    };
    cfg.event_user = this;
    cfg.host = &host;
    e = rig_create(&cfg, nullptr);
    REQUIRE(e);
    win_io_attach(io, e);
    post(R"({"v":1,"op":"hello","protocol":1,"id":1})");
    REQUIRE(events.waitFor("\"re\":1"));
  }
  ~Rig() { close(); }
  void close() {
    win_io_detach(io);
    if (e) rig_destroy(e);
    e = nullptr;
    win_io_destroy(io);
    io = nullptr;
  }
  void post(const std::string &m) { REQUIRE(rig_post(e, m.data(), m.size()) == RIG_OK); }
  void start(const std::string &more = "") {
    post(R"({"v":1,"op":"audio","action":"start","id":2)" + more + "}");
  }
};
