// What the core asks of Windows' scheduler, behind plain functions: <windows.h> has macros named `far` and `near`, which
// other headers here use as names.
#pragma once
#if defined(_WIN32)
namespace rig::win {

/** This thread works in the background (below the control loop and the audio thread), or no longer. [any] */
void background(bool on);

/** Windows' timers count in 15.6 ms steps unless somebody asks: 1 ms ones while one of these lives. */
struct FineTimers {
  FineTimers();
  ~FineTimers();
  FineTimers(const FineTimers &) = delete;
  FineTimers &operator=(const FineTimers &) = delete;
};

}  // namespace rig::win
#endif
