// Replaces global operator new/delete so that an allocation made inside a render scope (the audio thread rule of
// ARCHITECTURE 3.2) is counted; tests assert the counter stays 0. With RIG_ALLOC_ABORT=1 it aborts instead.
#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <new>

#include "runtime/rt_guard.h"

namespace rigtest {
long g_rtAllocs = 0;
// DRONESPEED review M1: the bytes this thread asked operator new for while g_tlTrackBytes is set (an upper bound of
// what it held at once: a test compares a worker function's own memory count with it)
// RED 1de5273a: file-local, reached only through the functions below. GCC 15's UBSan reported "store to null
// pointer of type 'bool'" when test_drone_speed.cpp wrote the extern thread_local directly (Linux sanitizers job).
static thread_local bool g_tlTrackBytes = false;
static thread_local std::size_t g_tlBytes = 0;
void trackBytes(bool on) { g_tlTrackBytes = on; }
void resetTrackedBytes() { g_tlBytes = 0; }
std::size_t trackedBytes() { return g_tlBytes; }
}

static void count(std::size_t n) {
  if (rigtest::g_tlTrackBytes) rigtest::g_tlBytes += n;
  if (rig::rt::inRender()) {
    ++rigtest::g_rtAllocs;
    if (std::getenv("RIG_ALLOC_ABORT")) {
      std::fprintf(stderr, "allocation on the audio thread (%zu bytes)\n", n);
      std::abort();
    }
  }
}

static void *trapAlloc(std::size_t n) {
  count(n);
  void *p = std::malloc(n ? n : 1);
  if (!p) throw std::bad_alloc();
  return p;
}

// DRONESPEED skeptic N4: the over-aligned forms (a type aligned past __STDCPP_DEFAULT_NEW_ALIGNMENT__) are counted
// too; posix_memalign's memory is released with free, as malloc's
static void *trapAlignedAlloc(std::size_t n, std::align_val_t al) {
  count(n);
  void *p = nullptr;
  const std::size_t a = std::max(static_cast<std::size_t>(al), sizeof(void *));
#if defined(_WIN32)
  p = _aligned_malloc(n ? n : 1, a);
  if (!p) throw std::bad_alloc();
#else
  if (posix_memalign(&p, a, n ? n : 1) != 0 || !p) throw std::bad_alloc();
#endif
  return p;
}
static void alignedFree(void *p) {
#if defined(_WIN32)
  _aligned_free(p);
#else
  std::free(p);
#endif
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
void *operator new(std::size_t n, std::align_val_t al) {
  return trapAlignedAlloc(n, al);
}
void *operator new[](std::size_t n, std::align_val_t al) {
  return trapAlignedAlloc(n, al);
}
void *operator new(std::size_t n, std::align_val_t al, const std::nothrow_t &) noexcept {
  try {
    return trapAlignedAlloc(n, al);
  } catch (...) {
    return nullptr;
  }
}
void *operator new[](std::size_t n, std::align_val_t al, const std::nothrow_t &) noexcept {
  try {
    return trapAlignedAlloc(n, al);
  } catch (...) {
    return nullptr;
  }
}
void operator delete(void *p, std::align_val_t) noexcept {
  alignedFree(p);
}
void operator delete[](void *p, std::align_val_t) noexcept {
  alignedFree(p);
}
void operator delete(void *p, std::size_t, std::align_val_t) noexcept {
  alignedFree(p);
}
void operator delete[](void *p, std::size_t, std::align_val_t) noexcept {
  alignedFree(p);
}
