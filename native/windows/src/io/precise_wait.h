// Waiting for a moment on the host clock, or for a wake-up, whichever is first.
#pragma once
#include <cstdint>
#include <memory>

namespace winio {

class PreciseWait {
 public:
  PreciseWait();
  ~PreciseWait();
  /** Any thread. A wake() before the wait counts. */
  void wake();
  /** Until `ns` (nowNs time; UINT64_MAX = no moment) or wake(). About half a millisecond exact on Windows 10+. */
  void until(std::uint64_t ns);

 private:
  struct Impl;
  std::unique_ptr<Impl> d_;
};

/** The calling thread goes before others (MIDI clock out). */
void raiseThread();

}  // namespace winio
