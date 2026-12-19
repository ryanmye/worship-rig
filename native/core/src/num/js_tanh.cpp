// Math.tanh as Chromium 157 computes it on x86-64 Linux with an FMA CPU (the golden renders): V8 15.7 forwards
// Math.tanh to `std::tanh`, which there is glibc 2.39's fdlibm-derived tanh / expm1 built with -mfma -mavx2. This file
// is fdlibm 5.3's s_tanh.c and s_expm1.c (Sun notice below) with the arithmetic that build performs, written out:
//   - every multiply-add the compiler fuses is an explicit std::fma (12 in expm1, none in tanh; which ones is a fact
//     about the compiled code, read from `gcc -O2 -mfma -mavx2 -fdump-tree-widening_mul`, see README.md), and the file
//     is compiled with -ffp-contract=off, so any compiler and CPU (x86 without FMA, arm64) gives the same bits;
//   - expm1's rational kernel r1(z) = 1 + Q1 z + Q2 z^2 + Q3 z^3 + Q4 z^4 + Q5 z^5 (fdlibm's coefficients) is
//     evaluated by Estrin's scheme, (1 + Q1 z) + z^2 (Q2 + Q3 z) + z^4 (Q4 + Q5 z), one fma per step, instead of
//     fdlibm's Horner form, because that is the evaluation order of the golden machine's library: over 4.0e8
//     inputs Horner changes 14535 tanh values (14534 unfused) and Estrin without the fusions 46 (lane small2).
// LIC-F2 (lic-skeptic Q3): the Estrin lines were re-derived here from the polynomial and the IEEE operations, not
// carried over from glibc, so this file carries the Sun notice only (LICENSES.md "Third-party code"). Bit-identical to
// the previous port, which matched glibc ::tanh on 2e7 inputs and Chromium's Math.tanh on 1e5 dumped cases: 0 of
// 4.0e8 inputs differ (every high word of 2^-56 <= |x| < 23, both signs, three low words each, plus 2e7 random bit
// patterns; g++ 13 and clang 20), and this box's glibc ::tanh agrees on all of them. tests/num_tanh_test.cpp pins a
// digest of the bits.
//
// ====================================================
// Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
//
// Developed at SunPro, a Sun Microsystems, Inc. business.
// Permission to use, copy, modify, and distribute this
// software is freely granted, provided that this notice
// is preserved.
// ====================================================
#include <cmath>
#include <cstdint>
#include <cstring>

#include "num/js_math.h"

namespace rig::js {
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
/** fdlibm __HI(x): the sign, exponent and top 20 fraction bits. */
std::uint32_t hiWord(double d) { return static_cast<std::uint32_t>(bitsOf(d) >> 32); }
/** fdlibm __LO(x): the low 32 fraction bits. */
std::uint32_t loWord(double d) { return static_cast<std::uint32_t>(bitsOf(d)); }
/** fdlibm `__HI(y) += k << 20`: add k to the biased exponent (y is normal and stays normal or overflows to inf). */
double addToExponent(double y, std::int32_t k) {
  const std::uint64_t step = static_cast<std::uint64_t>(static_cast<std::uint32_t>(k) << 20) << 32;
  return fromBits(bitsOf(y) + step);
}
/** A double from its high word, low word 0 (fdlibm `__HI(t) = v` on t = 1.0, whose low word is 0). */
double withHiWord(std::uint32_t hi) { return fromBits(static_cast<std::uint64_t>(hi) << 32); }

// fdlibm s_expm1.c constants (the hex is fdlibm's own comment)
constexpr double one = 1.0, huge = 1.0e+300, tiny = 1.0e-300;
constexpr double o_threshold = 7.09782712893383973096e+02;  // 0x40862E42 FEFA39EF
constexpr double ln2_hi = 6.93147180369123816490e-01;       // 0x3fe62e42 fee00000
constexpr double ln2_lo = 1.90821492927058770002e-10;       // 0x3dea39ef 35793c76
constexpr double invln2 = 1.44269504088896338700e+00;       // 0x3ff71547 652b82fe
constexpr double Q1 = -3.33333333333331316428e-02;          // BFA11111 111110F4
constexpr double Q2 = 1.58730158725481460165e-03;           // 3F5A01A0 19FE5585
constexpr double Q3 = -7.93650757867487942473e-05;          // BF14CE19 9EAADBB7
constexpr double Q4 = 4.00821782732936239552e-06;           // 3ED0CFCA 86E65239
constexpr double Q5 = -2.01099218183624371326e-07;          // BE8AFDB7 6E09C32D

/** expm1(x) = e^x - 1: fdlibm 5.3 s_expm1.c, fused as the golden machine's build (see the file comment). */
double expm1Fdlibm(double x) {
  const std::uint32_t xsb = hiWord(x) & 0x80000000u;  // sign of x
  const std::uint32_t hx = hiWord(x) & 0x7fffffffu;   // high word of |x|

  // filter out huge and non-finite argument
  if (hx >= 0x4043687Au) {    // |x| >= 56 ln2
    if (hx >= 0x40862E42u) {  // |x| >= 709.78...
      if (hx >= 0x7ff00000u) {
        if (((hx & 0xfffffu) | loWord(x)) != 0) return x + x;  // NaN
        return xsb == 0 ? x : -1.0;                             // exp(+-inf) - 1 = {inf, -1}
      }
      if (x > o_threshold) return huge * huge;  // overflow
    }
    if (xsb != 0) return tiny - one;  // x < -56 ln2: -1 with inexact (fdlibm's `x + tiny < 0` always holds here)
  }

  // argument reduction: x = k ln2 + (hi - lo), |hi - lo| <= 0.5 ln2; c corrects the rounding of hi - lo
  double hi, lo, c = 0.0;
  std::int32_t k;
  if (hx > 0x3fd62e42u) {    // |x| > 0.5 ln2
    if (hx < 0x3FF0A2B2u) {  // and |x| < 1.5 ln2: k = +-1
      if (xsb == 0) {
        hi = x - ln2_hi;
        lo = ln2_lo;
        k = 1;
      } else {
        hi = x + ln2_hi;
        lo = -ln2_lo;
        k = -1;
      }
    } else {
      k = static_cast<std::int32_t>(invln2 * x + (xsb == 0 ? 0.5 : -0.5));  // truncation = round to nearest k
      const double tk = k;
      hi = std::fma(-tk, ln2_hi, x);  // x - tk * ln2_hi (the product is exact: ln2_hi has 21 trailing zero bits)
      lo = tk * ln2_lo;
    }
    const double r = hi - lo;
    c = (hi - r) - lo;
    x = r;
  } else if (hx < 0x3c900000u) {  // |x| < 2^-54: expm1(x) = x (rounded), with inexact when x != 0
    const double t = huge + x;
    return x - (t - (huge + x));
  } else {
    k = 0;
  }

  // x is now in the primary range |x| <= 0.5 ln2. With z = x^2 / 2 (hxs), fdlibm's rational approximation is
  // expm1(x) = x - (x e - z) for k = 0, e = z (r1 - t) / (6 - x t), t = 3 - r1 x / 2, r1 = r1(z) the degree-5
  // polynomial above. r1 by Estrin: p01 = 1 + Q1 z, p23 = Q2 + Q3 z, p45 = Q4 + Q5 z, then p01 + z^2 p23 + z^4 p45
  // summed left to right, each multiply-add rounded once.
  const double hfx = 0.5 * x;
  const double z = x * hfx;
  const double z2 = z * z;
  const double z4 = z2 * z2;
  const double p01 = std::fma(z, Q1, one);
  const double p23 = std::fma(z, Q3, Q2);
  const double p45 = std::fma(z, Q5, Q4);
  const double r1 = std::fma(z4, p45, std::fma(z2, p23, p01));
  double t = std::fma(-hfx, r1, 3.0);                   // 3 - r1 hfx
  double e = z * ((r1 - t) / std::fma(-t, x, 6.0));     // z (r1 - t) / (6 - x t)
  if (k == 0) return x - std::fma(x, e, -z);           // x - (x e - z); c is 0
  e = std::fma(e - c, x, -c);                           // x (e - c) - c
  e -= z;
  if (k == -1) return std::fma(x - e, 0.5, -0.5);      // 0.5 (x - e) - 0.5
  if (k == 1) {
    if (x < -0.25) return -2.0 * (e - (x + 0.5));
    return std::fma(x - e, 2.0, one);                   // 1 + 2 (x - e)
  }
  // scale by 2^k: e^x - 1 = 2^k (1 - (e - x)) - 1
  if (k <= -2 || k > 56) {  // the -1 is negligible or the subtraction is exact enough: return exp(x) - 1 directly
    const double y = addToExponent(one - (e - x), k);
    return y - one;
  }
  if (k < 20) {
    t = withHiWord(0x3ff00000u - (0x200000u >> k));  // 1 - 2^-k
    return addToExponent(t - (e - x), k);
  }
  t = withHiWord(static_cast<std::uint32_t>((0x3ff - k) << 20));  // 2^-k
  double y = x - (e + t);
  y += one;
  return addToExponent(y, k);
}

}  // namespace

double tanh(double x) {
  constexpr double two = 2.0;
  const std::uint32_t jx = hiWord(x);
  const std::uint32_t ix = jx & 0x7fffffffu;
  const bool negative = (jx & 0x80000000u) != 0;

  double z;
  if (ix >= 0x7ff00000u) {          // x is inf or NaN
    if (!negative) return one / x + one;  // tanh(+inf) = 1, tanh(+NaN) = NaN
    return one / x - one;                 // tanh(-inf) = -1, tanh(-NaN) = NaN
  }
  if (ix < 0x40360000u) {  // |x| < 22
    if ((ix | loWord(x)) == 0) return x;      // +-0
    if (ix < 0x3c800000u) return x * (one + x);  // |x| < 2^-55: x, with inexact
    if (ix >= 0x3ff00000u) {                     // |x| >= 1: 1 - 2 / (e^{2|x|} + 1)
      const double t = expm1Fdlibm(two * std::fabs(x));
      z = one - two / (t + two);
    } else {  // (e^{2|x|} - 1) / (e^{2|x|} + 1) through expm1(-2|x|)
      const double t = expm1Fdlibm(-two * std::fabs(x));
      z = -t / (t + two);
    }
  } else {
    z = one - tiny;  // |x| >= 22: +-1 with inexact
  }
  return negative ? -z : z;
}

}  // namespace rig::js
