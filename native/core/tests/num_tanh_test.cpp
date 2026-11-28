// LIC-F2 (lane small2): src/num/js_tanh.cpp was re-derived from fdlibm (expm1's polynomial evaluated by Estrin's
// scheme written out from the polynomial, not carried over from glibc). Its bits must not move: the golden renders and
// tests/num_math_test.cpp's Chromium vectors depend on them. This pins a digest of rig::js::tanh over a fixed input
// set (every 16th high word of the non-trivial domain, both signs, plus random bit patterns), measured on the
// previous port: before it was deleted, a transient case here found 0 of 384,239,887 inputs (every high word)
// different between the two files (src/num/README.md, CONTRACT_CHANGES "small2"). Any change to a single output bit
// changes the digest. Runs on every ctest platform (Linux g++ / clang, macOS arm64 in CI), so it also checks the
// explicit-fma port's bits there.
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>

#include "doctest.h"
#include "num/js_math.h"

namespace {

std::uint64_t bitsOf(double d) {
  std::uint64_t b;
  std::memcpy(&b, &d, sizeof b);
  return b;
}
double fromBits(std::uint64_t b) {
  double d;
  std::memcpy(&d, &b, sizeof d);
  return d;
}
std::uint64_t splitmix(std::uint64_t &s) {
  std::uint64_t z = (s += 0x9e3779b97f4a7c15ULL);
  z = (z ^ (z >> 30)) * 0xbf58476d1ce4e5b9ULL;
  z = (z ^ (z >> 27)) * 0x94d049bb133111ebULL;
  return z ^ (z >> 31);
}

/**
 * Calls f(x) for: every `stride`-th high word of 2^-56 <= |x| < 23 (where tanh calls expm1), both signs, low words 0,
 * all ones and one random; then `randoms` random bit patterns (NaN, inf, subnormal, huge); then the edge values.
 */
template <class F>
std::uint64_t forEachInput(std::uint64_t stride, std::uint64_t randoms, F &&f) {
  std::uint64_t s = 0x5eed2026, n = 0;
  for (std::uint64_t hi = 0x3c700000; hi < 0x40370000; hi += stride) {
    for (std::uint64_t sign = 0; sign < 2; ++sign) {
      const std::uint64_t h = (hi | (sign << 31)) << 32;
      f(fromBits(h));
      f(fromBits(h | 0xffffffffULL));
      f(fromBits(h | (splitmix(s) & 0xffffffffULL)));
      n += 3;
    }
  }
  for (std::uint64_t i = 0; i < randoms; ++i, ++n) f(fromBits(splitmix(s)));
  const double edges[] = {0.0, -0.0, INFINITY, -INFINITY, 22.0, -22.0, 1.0, -1.0, 0x1p-55, -0x1p-55, 0x1p-1074,
                          -0x1p-1074, 0x1.fffffffffffffp1023, 0.5 * 0.6931471805599453, 1.5 * 0.6931471805599453};
  for (double x : edges) {
    f(x);
    ++n;
  }
  return n;
}

/** FNV-1a over the output bits; every NaN counts as one canonical NaN (payload propagation is not what is pinned). */
struct Digest {
  std::uint64_t h = 0xcbf29ce484222325ULL;
  void add(double y) {
    const std::uint64_t b = std::isnan(y) ? 0x7ff8000000000000ULL : bitsOf(y);
    for (int i = 0; i < 8; ++i) h = (h ^ ((b >> (8 * i)) & 0xff)) * 0x100000001b3ULL;
  }
};

}  // namespace

TEST_SUITE("num") {
  TEST_CASE("js tanh: output bits pinned (digest over every 16th high word + 1e6 random patterns)") {
    Digest d;
    const std::uint64_t n = forEachInput(16, 1000000, [&](double x) { d.add(rig::js::tanh(x)); });
    CHECK(n == 24765007);  // 3960832 high words x 2 signs x 3 + 1e6 + 15 edges
    char hex[32];
    std::snprintf(hex, sizeof hex, "%016llx", static_cast<unsigned long long>(d.h));
    CHECK(std::string(hex) == "912465f63785a669");  // measured on the previous port (lane small2), = re-derived
  }
}
