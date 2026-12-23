// What audio and MIDI share: the clock, the way to the engine, the log.
#pragma once
#include <atomic>
#include <chrono>
#include <cstdint>
#include <functional>
#include <string>
#include <thread>

#include "rig/rig_engine.h"

namespace winio {

/** Host clock in ns: QueryPerformanceCounter on Windows. The one clock of rig_render, rig_midi_in and midi_send. */
std::uint64_t nowNs();

using LogFn = std::function<void(const std::string &)>;

/**
 * The engine, for callbacks that arrive on threads Windows owns (audio, MIDI, device notices). enter() gives the engine
 * or null and must be paired with leave(); shut() returns when every caller has left, and nobody gets in after it: the
 * engine may be destroyed then, even if a driver calls back later. enter / leave never block (audio thread).
 */
class EngineGate {
 public:
  void open(rig_engine *e) { engine_.store(e); }
  rig_engine *enter() {
    inside_.fetch_add(1);
    rig_engine *e = engine_.load();
    if (!e) inside_.fetch_sub(1);
    return e;
  }
  void leave() { inside_.fetch_sub(1); }
  void shut() {
    engine_.store(nullptr);
    while (inside_.load() != 0) std::this_thread::sleep_for(std::chrono::milliseconds(1));
  }

 private:
  std::atomic<rig_engine *> engine_{nullptr};
  std::atomic<int> inside_{0};
};

/** `if (EngineCall e{gate}) rig_xxx(e.get(), ...)`. */
class EngineCall {
 public:
  explicit EngineCall(EngineGate &g) : g_(g), e_(g.enter()) {}
  ~EngineCall() {
    if (e_) g_.leave();
  }
  EngineCall(const EngineCall &) = delete;
  EngineCall &operator=(const EngineCall &) = delete;
  explicit operator bool() const { return e_ != nullptr; }
  rig_engine *get() const { return e_; }

 private:
  EngineGate &g_;
  rig_engine *e_;
};

}  // namespace winio
