// SHA-256 (FIPS 180-4).
#pragma once
#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace rigplug {

class Sha256 {
 public:
  void add(const void *data, std::size_t n);
  void add(std::string_view s) { add(s.data(), s.size()); }
  /** 64 lowercase hex; the object is spent. */
  std::string hex();

 private:
  void block(const unsigned char *p);
  std::uint32_t h_[8] = {0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
  unsigned char buf_[64] = {};
  std::uint64_t n_ = 0;
};

inline std::string sha256(std::string_view s) {
  Sha256 h;
  h.add(s);
  return h.hex();
}

}  // namespace rigplug
