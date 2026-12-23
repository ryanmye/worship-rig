// The clock, the precise wait and thread priority.
#include "io_common.h"
#include "precise_wait.h"

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#else
#include <condition_variable>
#include <mutex>
#endif

namespace winio {

#ifdef _WIN32

std::uint64_t nowNs() {
  static const std::uint64_t freq = [] {
    LARGE_INTEGER f;
    QueryPerformanceFrequency(&f);
    return static_cast<std::uint64_t>(f.QuadPart);
  }();
  LARGE_INTEGER c;
  QueryPerformanceCounter(&c);
  const auto t = static_cast<std::uint64_t>(c.QuadPart);
  return t / freq * 1000000000u + t % freq * 1000000000u / freq;  // no overflow for centuries
}

struct PreciseWait::Impl {
  HANDLE event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
  HANDLE timer = nullptr;
  Impl() {
    constexpr DWORD kHighResolution = 0x2;  // Windows 10 1803; older ones take the plain timer
    timer = CreateWaitableTimerExW(nullptr, nullptr, kHighResolution, TIMER_ALL_ACCESS);
    if (!timer) timer = CreateWaitableTimerExW(nullptr, nullptr, 0, TIMER_ALL_ACCESS);
  }
  ~Impl() {
    CloseHandle(event);
    if (timer) CloseHandle(timer);
  }
};
PreciseWait::PreciseWait() : d_(std::make_unique<Impl>()) {}
PreciseWait::~PreciseWait() = default;
void PreciseWait::wake() { SetEvent(d_->event); }
void PreciseWait::until(std::uint64_t ns) {
  if (ns == UINT64_MAX) {
    WaitForSingleObject(d_->event, INFINITE);
    return;
  }
  const std::uint64_t now = nowNs();
  if (ns <= now) return;
  LARGE_INTEGER due;
  due.QuadPart = -static_cast<LONGLONG>((ns - now + 99) / 100);
  if (d_->timer && SetWaitableTimer(d_->timer, &due, 0, nullptr, nullptr, FALSE)) {
    const HANDLE h[2] = {d_->event, d_->timer};
    WaitForMultipleObjects(2, h, FALSE, INFINITE);
  } else {
    WaitForSingleObject(d_->event, static_cast<DWORD>((ns - now) / 1000000u + 1));
  }
}
void raiseThread() { SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_TIME_CRITICAL); }

#else  // the tests on a Mac or Linux

std::uint64_t nowNs() {
  return static_cast<std::uint64_t>(
      std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch())
          .count());
}
struct PreciseWait::Impl {
  std::mutex mu;
  std::condition_variable cv;
  bool woken = false;
};
PreciseWait::PreciseWait() : d_(std::make_unique<Impl>()) {}
PreciseWait::~PreciseWait() = default;
void PreciseWait::wake() {
  std::lock_guard<std::mutex> lk(d_->mu);
  d_->woken = true;
  d_->cv.notify_all();
}
void PreciseWait::until(std::uint64_t ns) {
  std::unique_lock<std::mutex> lk(d_->mu);
  const auto ready = [&] { return d_->woken; };
  if (ns == UINT64_MAX) {
    d_->cv.wait(lk, ready);
  } else if (const std::uint64_t now = nowNs(); ns > now) {
    d_->cv.wait_for(lk, std::chrono::nanoseconds(ns - now), ready);
  }
  d_->woken = false;
}
void raiseThread() {}

#endif

}  // namespace winio
