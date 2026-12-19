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
#include <initializer_list>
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

  // small2-skeptic: the digest canonicalises NaNs and samples the thresholds only through its stride, so the special
  // values and both neighbours of every branch threshold are pinned one by one (bits measured on the previous port,
  // g++ 13 and clang 20, = the re-derived file): |x| < 2^-55 returns x (subnormals too), expm1's 2^-54 cut, its
  // 0.5 ln2 / 1.5 ln2 reduction cuts (|x| = 0.25 ln2, 0.75 ln2), tanh's 1 and 22, two k = round(2|x| / ln2) cuts.
  TEST_CASE("js tanh: special values and both sides of every branch threshold (bits pinned)") {
    using rig::js::tanh;
    CHECK(bitsOf(tanh(0.0)) == 0x0000000000000000ULL);
    CHECK(bitsOf(tanh(-0.0)) == 0x8000000000000000ULL);
    CHECK(bitsOf(tanh(INFINITY)) == bitsOf(1.0));
    CHECK(bitsOf(tanh(-INFINITY)) == bitsOf(-1.0));
    for (std::uint64_t q : {0x7ff8000000000000ULL, 0xfff8000000000000ULL, 0x7ff0000000000001ULL, 0xfff4000000000123ULL,
                            0x7fffffffffffffffULL}) {
      CHECK(std::isnan(tanh(fromBits(q))));
    }
    const std::uint64_t pinned[][2] = {
        {0x3c7fffffffffffffULL, 0x3c7fffffffffffffULL},  // 0x1.fffffffffffffp-56
        {0xbc7fffffffffffffULL, 0xbc7fffffffffffffULL},  // -0x1.fffffffffffffp-56
        {0x3c80000000000000ULL, 0x3c80000000000000ULL},  // 0x1p-55
        {0xbc80000000000000ULL, 0xbc80000000000000ULL},  // -0x1p-55
        {0x3c80000000000001ULL, 0x3c80000000000001ULL},  // 0x1.0000000000001p-55
        {0xbc80000000000001ULL, 0xbc80000000000001ULL},  // -0x1.0000000000001p-55
        {0x3c8fffffffffffffULL, 0x3c8fffffffffffffULL},  // 0x1.fffffffffffffp-55
        {0xbc8fffffffffffffULL, 0xbc8fffffffffffffULL},  // -0x1.fffffffffffffp-55
        {0x3c90000000000000ULL, 0x3c90000000000000ULL},  // 0x1p-54
        {0xbc90000000000000ULL, 0xbc90000000000000ULL},  // -0x1p-54
        {0x3c90000000000001ULL, 0x3c90000000000002ULL},  // 0x1.0000000000001p-54
        {0xbc90000000000001ULL, 0xbc90000000000002ULL},  // -0x1.0000000000001p-54
        {0x3fc62e42fefa39eeULL, 0x3fc5f619980c4336ULL},  // 0x1.62e42fefa39eep-3
        {0xbfc62e42fefa39eeULL, 0xbfc5f619980c4336ULL},  // -0x1.62e42fefa39eep-3
        {0x3fc62e42fefa39efULL, 0x3fc5f619980c4337ULL},  // 0x1.62e42fefa39efp-3
        {0xbfc62e42fefa39efULL, 0xbfc5f619980c4337ULL},  // -0x1.62e42fefa39efp-3
        {0x3fc62e42fefa39f0ULL, 0x3fc5f619980c4337ULL},  // 0x1.62e42fefa39fp-3
        {0xbfc62e42fefa39f0ULL, 0xbfc5f619980c4337ULL},  // -0x1.62e42fefa39fp-3
        {0x3fe0a2b23f3bab72ULL, 0x3fde90df15b89be1ULL},  // 0x1.0a2b23f3bab72p-1
        {0xbfe0a2b23f3bab72ULL, 0xbfde90df15b89be1ULL},  // -0x1.0a2b23f3bab72p-1
        {0x3fe0a2b23f3bab73ULL, 0x3fde90df15b89be4ULL},  // 0x1.0a2b23f3bab73p-1
        {0xbfe0a2b23f3bab73ULL, 0xbfde90df15b89be4ULL},  // -0x1.0a2b23f3bab73p-1
        {0x3fe0a2b23f3bab74ULL, 0x3fde90df15b89be4ULL},  // 0x1.0a2b23f3bab74p-1
        {0xbfe0a2b23f3bab74ULL, 0xbfde90df15b89be4ULL},  // -0x1.0a2b23f3bab74p-1
        {0x3fefffffffffffffULL, 0x3fe85efab514f394ULL},  // 0x1.fffffffffffffp-1
        {0xbfefffffffffffffULL, 0xbfe85efab514f394ULL},  // -0x1.fffffffffffffp-1
        {0x3ff0000000000000ULL, 0x3fe85efab514f394ULL},  // 0x1p+0
        {0xbff0000000000000ULL, 0xbfe85efab514f394ULL},  // -0x1p+0
        {0x3ff0000000000001ULL, 0x3fe85efab514f395ULL},  // 0x1.0000000000001p+0
        {0xbff0000000000001ULL, 0xbfe85efab514f395ULL},  // -0x1.0000000000001p+0
        {0x3febb9d3beb8c86aULL, 0x3fe662c704e79f11ULL},  // 0x1.bb9d3beb8c86ap-1
        {0xbfebb9d3beb8c86aULL, 0xbfe662c704e79f11ULL},  // -0x1.bb9d3beb8c86ap-1
        {0x3febb9d3beb8c86bULL, 0x3fe662c704e79f12ULL},  // 0x1.bb9d3beb8c86bp-1
        {0xbfebb9d3beb8c86bULL, 0xbfe662c704e79f12ULL},  // -0x1.bb9d3beb8c86bp-1
        {0x3febb9d3beb8c86cULL, 0x3fe662c704e79f12ULL},  // 0x1.bb9d3beb8c86cp-1
        {0xbfebb9d3beb8c86cULL, 0xbfe662c704e79f12ULL},  // -0x1.bb9d3beb8c86cp-1
        {0x401c6b45d6b09a39ULL, 0x3feffffd2bec5330ULL},  // 0x1.c6b45d6b09a39p+2
        {0xc01c6b45d6b09a39ULL, 0xbfeffffd2bec5330ULL},  // -0x1.c6b45d6b09a39p+2
        {0x401c6b45d6b09a3aULL, 0x3feffffd2bec5330ULL},  // 0x1.c6b45d6b09a3ap+2
        {0xc01c6b45d6b09a3aULL, 0xbfeffffd2bec5330ULL},  // -0x1.c6b45d6b09a3ap+2
        {0x401c6b45d6b09a3bULL, 0x3feffffd2bec5330ULL},  // 0x1.c6b45d6b09a3bp+2
        {0xc01c6b45d6b09a3bULL, 0xbfeffffd2bec5330ULL},  // -0x1.c6b45d6b09a3bp+2
        {0x4035ffffffffffffULL, 0x3ff0000000000000ULL},  // 0x1.5ffffffffffffp+4
        {0xc035ffffffffffffULL, 0xbff0000000000000ULL},  // -0x1.5ffffffffffffp+4
        {0x4036000000000000ULL, 0x3ff0000000000000ULL},  // 0x1.6p+4
        {0xc036000000000000ULL, 0xbff0000000000000ULL},  // -0x1.6p+4
        {0x4036000000000001ULL, 0x3ff0000000000000ULL},  // 0x1.6000000000001p+4
        {0xc036000000000001ULL, 0xbff0000000000000ULL},  // -0x1.6000000000001p+4
        {0x0000000000000001ULL, 0x0000000000000001ULL},  // 0x0.0000000000001p-1022
        {0x8000000000000001ULL, 0x8000000000000001ULL},  // -0x0.0000000000001p-1022
        {0x000fffffffffffffULL, 0x000fffffffffffffULL},  // 0x0.fffffffffffffp-1022
        {0x800fffffffffffffULL, 0x800fffffffffffffULL},  // -0x0.fffffffffffffp-1022
        {0x0010000000000000ULL, 0x0010000000000000ULL},  // 0x1p-1022
        {0x8010000000000000ULL, 0x8010000000000000ULL},  // -0x1p-1022
        {0x7fefffffffffffffULL, 0x3ff0000000000000ULL},  // 0x1.fffffffffffffp+1023
        {0xffefffffffffffffULL, 0xbff0000000000000ULL},  // -0x1.fffffffffffffp+1023
    };
    for (const auto &p : pinned) {
      CAPTURE(p[0]);
      CHECK(bitsOf(tanh(fromBits(p[0]))) == p[1]);
    }
  }
}
