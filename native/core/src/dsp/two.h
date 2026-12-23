// LEAN (D94): two doubles side by side, a left and a right (NEON or SSE2). Each lane does what the scalar operation does,
// so a loop written with it gives the scalar loop's bits.
#pragma once

namespace rig::wa {

#if defined(__GNUC__) || defined(__clang__)
using Two = double __attribute__((vector_size(16)));
using TwoF = float __attribute__((vector_size(8)));
inline Two rounded(Two v) {
  return __builtin_convertvector(__builtin_convertvector(v, TwoF), Two);
}
inline Two both(double a, double b) {
  return Two{a, b};
}
#else
struct Two {
  double v[2];
  double operator[](int i) const { return v[i]; }
  friend Two operator+(Two a, Two b) { return {{a.v[0] + b.v[0], a.v[1] + b.v[1]}}; }
  friend Two operator-(Two a, Two b) { return {{a.v[0] - b.v[0], a.v[1] - b.v[1]}}; }
  friend Two operator*(Two a, Two b) { return {{a.v[0] * b.v[0], a.v[1] * b.v[1]}}; }
};
inline Two rounded(Two v) {
  return {{static_cast<float>(v.v[0]), static_cast<float>(v.v[1])}};
}
inline Two both(double a, double b) {
  return {{a, b}};
}
#endif
/** To float and back, as a filter's output is rounded inside its recursion. */
inline double rounded(double v) {
  return static_cast<float>(v);
}

}  // namespace rig::wa
