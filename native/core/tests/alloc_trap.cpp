// Replaces global operator new/delete so that an allocation made inside a render scope (the audio thread rule of
// ARCHITECTURE 3.2) is counted; tests assert the counter stays 0. With RIG_ALLOC_ABORT=1 it aborts instead.
#include <cstdio>
#include <cstdlib>
#include <new>

#include "runtime/rt_guard.h"

namespace rigtest {
long g_rtAllocs = 0;
// DRONESPEED review M1: the bytes this thread asked operator new for while g_tlTrackBytes is set (an upper bound of
// what it held at once: a test compares a worker function's own memory count with it)
thread_local bool g_tlTrackBytes = false;
thread_local std::size_t g_tlBytes = 0;
}

static void *trapAlloc(std::size_t n) {
  if (rigtest::g_tlTrackBytes) rigtest::g_tlBytes += n;
  if (rig::rt::inRender()) {
    ++rigtest::g_rtAllocs;
    if (std::getenv("RIG_ALLOC_ABORT")) {
      std::fprintf(stderr, "allocation on the audio thread (%zu bytes)\n", n);
      std::abort();
    }
  }
  void *p = std::malloc(n ? n : 1);
  if (!p) throw std::bad_alloc();
  return p;
}

void *operator new(std::size_t n) {
  return trapAlloc(n);
}
void *operator new[](std::size_t n) {
  return trapAlloc(n);
}
void *operator new(std::size_t n, const std::nothrow_t &) noexcept {
  try {
    return trapAlloc(n);
  } catch (...) {
    return nullptr;
  }
}
void *operator new[](std::size_t n, const std::nothrow_t &) noexcept {
  try {
    return trapAlloc(n);
  } catch (...) {
    return nullptr;
  }
}
void operator delete(void *p) noexcept {
  std::free(p);
}
void operator delete[](void *p) noexcept {
  std::free(p);
}
void operator delete(void *p, std::size_t) noexcept {
  std::free(p);
}
void operator delete[](void *p, std::size_t) noexcept {
  std::free(p);
}
