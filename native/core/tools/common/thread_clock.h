// clock_gettime(CLOCK_THREAD_CPUTIME_ID, ...): what this thread has used of the CPU. Windows' own per-thread times move
// in 15.6 ms steps, so there it is the thread's cycle count over the time stamp counter's rate.
#pragma once
#include <ctime>

#if defined(_WIN32)
#include <intrin.h>

#include <chrono>

// as in <windows.h>, whose macros (`far`, `near`) the core's headers can't live with
extern "C" __declspec(dllimport) int __stdcall QueryThreadCycleTime(void *thread, unsigned long long *cycles);
extern "C" __declspec(dllimport) void *__stdcall GetCurrentThread(void);

#if !defined(CLOCK_THREAD_CPUTIME_ID)
#define CLOCK_THREAD_CPUTIME_ID 3
#endif

inline double rigCyclesPerSecond() {
  using Clock = std::chrono::steady_clock;
  const auto t0 = Clock::now();
  const unsigned long long c0 = __rdtsc();
  while (Clock::now() - t0 < std::chrono::milliseconds(50)) {
  }
  const unsigned long long c1 = __rdtsc();
  return static_cast<double>(c1 - c0) / std::chrono::duration<double>(Clock::now() - t0).count();
}

inline int rigThreadClock(struct timespec *ts) {
  static const double rate = rigCyclesPerSecond();
  unsigned long long cycles = 0;
  if (!QueryThreadCycleTime(GetCurrentThread(), &cycles)) return -1;
  const double s = static_cast<double>(cycles) / rate;
  ts->tv_sec = static_cast<std::time_t>(s);
  ts->tv_nsec = static_cast<long>((s - static_cast<double>(ts->tv_sec)) * 1e9);
  return 0;
}
#define clock_gettime(id, ts) rigThreadClock(ts)
#endif
