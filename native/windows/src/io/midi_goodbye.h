// MIDIOUT on quitting: the notes that other synths still hold end before the ports close. The engine's `midi close` runs
// on its control thread and hands the last messages to win_io, whose detach sends them; so the app waits for the answer.
#pragma once
#include <chrono>
#include <condition_variable>
#include <mutex>
#include <string_view>

#include "rig/rig_engine.h"

namespace winio {

class MidiGoodbye {
 public:
  void ask(rig_engine *e) {
    static constexpr std::string_view kClose = R"({"v":1,"op":"midi","action":"close","id":4503599627370001})";
    const bool posted = e && rig_post(e, kClose.data(), kClose.size()) == RIG_OK;
    std::lock_guard<std::mutex> lk(mu_);
    asked_ = posted;
  }
  /** Every event of the engine from ask() on, from its own thread. */
  void saw(std::string_view event) {
    if (event.find("\"re\":4503599627370001") == std::string_view::npos) return;
    std::lock_guard<std::mutex> lk(mu_);
    done_ = true;
    cv_.notify_all();
  }
  /** True: whatever the synths are owed is with win_io. At most `ms`. */
  bool wait(int ms) {
    std::unique_lock<std::mutex> lk(mu_);
    return asked_ && cv_.wait_for(lk, std::chrono::milliseconds(ms), [this] { return done_; });
  }

 private:
  std::mutex mu_;
  std::condition_variable cv_;
  bool asked_ = false, done_ = false;
};

}  // namespace winio
