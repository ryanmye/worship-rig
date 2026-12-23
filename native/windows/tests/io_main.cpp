// The io tests' main, and an operator new that counts what the audio thread asks for (it must be nothing).
#define DOCTEST_CONFIG_IMPLEMENT
#include "doctest.h"

#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <new>

#include "io_util.h"
#include "runtime/rt_guard.h"

std::atomic<long> g_rtAllocs{0};

void *operator new(std::size_t n) {
  if (rig::rt::inRender()) ++g_rtAllocs;
  if (void *p = std::malloc(n ? n : 1)) return p;
  throw std::bad_alloc();
}
void *operator new[](std::size_t n) { return operator new(n); }
void operator delete(void *p) noexcept { std::free(p); }
void operator delete[](void *p) noexcept { std::free(p); }
void operator delete(void *p, std::size_t) noexcept { std::free(p); }
void operator delete[](void *p, std::size_t) noexcept { std::free(p); }

int main(int argc, char **argv) {
  std::setvbuf(stdout, nullptr, _IONBF, 0);  // a run that is cut off still says how far it got
  return doctest::Context(argc, argv).run();
}
