#include "mp4_trim.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <fstream>
#include <vector>

#include "io/files.h"

namespace winio {
namespace {

struct Span {
  const std::uint8_t *p = nullptr;
  std::size_t n = 0;
  explicit operator bool() const { return p != nullptr; }
};

std::uint32_t be32(const std::uint8_t *p) {
  return std::uint32_t{p[0]} << 24 | std::uint32_t{p[1]} << 16 | std::uint32_t{p[2]} << 8 | p[3];
}
std::uint64_t be64(const std::uint8_t *p) { return std::uint64_t{be32(p)} << 32 | be32(p + 4); }

/** Calls fn(type, body) for each box in `s` until it returns true. */
template <class F>
void boxes(Span s, F fn) {
  std::size_t at = 0;
  while (s.n - at >= 8) {
    std::uint64_t size = be32(s.p + at);
    std::size_t head = 8;
    if (size == 1 && s.n - at >= 16) {
      size = be64(s.p + at + 8);
      head = 16;
    } else if (size == 0) {
      size = s.n - at;
    }
    if (size < head || size > s.n - at) return;
    if (fn(reinterpret_cast<const char *>(s.p + at + 4), Span{s.p + at + head, static_cast<std::size_t>(size) - head}))
      return;
    at += static_cast<std::size_t>(size);
  }
}

Span child(Span s, const char *type) {
  Span out;
  if (s)
    boxes(s, [&](const char *t, Span b) {
      if (std::memcmp(t, type, 4) != 0) return false;
      out = b;
      return true;
    });
  return out;
}

/** Timescale of an mvhd / mdhd (version 0 or 1). */
std::uint32_t timescale(Span h) {
  if (h.n >= 24 && h.p[0] == 0) return be32(h.p + 12);
  if (h.n >= 36 && h.p[0] == 1) return be32(h.p + 20);
  return 0;
}

/** The moov box, wherever it is in the file. */
std::vector<std::uint8_t> moovOf(const std::string &path) {
  std::vector<std::uint8_t> m;
  std::ifstream f(rig::io::toPath(path), std::ios::binary);
  std::uint8_t h[16];
  std::uint64_t at = 0;
  for (int i = 0; f && i < 4096; ++i) {
    f.seekg(static_cast<std::streamoff>(at));
    if (!f.read(reinterpret_cast<char *>(h), 8)) break;
    std::uint64_t size = be32(h), head = 8;
    if (size == 1) {
      if (!f.read(reinterpret_cast<char *>(h + 8), 8)) break;
      size = be64(h + 8);
      head = 16;
    }
    if (std::memcmp(h + 4, "moov", 4) == 0) {
      if (size < head || size > (64u << 20)) break;
      m.resize(static_cast<std::size_t>(size - head));
      if (!f.read(reinterpret_cast<char *>(m.data()), static_cast<std::streamsize>(m.size()))) m.clear();
      break;
    }
    if (size < head || at + size < at) break;  // 0 = to the end of the file: no moov after it
    at += size;
  }
  return m;
}

/** " 00000000 00000840 000001CA 00000000003F31F6 ...": version, run-in, filling, music. */
bool parseSmpb(Span meta, std::uint64_t *skip, std::uint64_t *valid) {
  bool ok = false;
  // an MP4 "meta" has 4 bytes of version before its boxes, a QuickTime one hasn't
  Span ilst = meta.n > 4 ? child({meta.p + 4, meta.n - 4}, "ilst") : Span{};
  if (!ilst) ilst = child(meta, "ilst");
  if (!ilst) return false;
  boxes(ilst, [&](const char *t, Span b) {
    if (std::memcmp(t, "----", 4) != 0) return false;
    const Span name = child(b, "name"), data = child(b, "data");
    if (name.n != 12 || std::memcmp(name.p + 4, "iTunSMPB", 8) != 0 || data.n <= 8) return false;
    const std::string s(reinterpret_cast<const char *>(data.p + 8), data.n - 8);
    unsigned v = 0, pre = 0, post = 0;
    unsigned long long n = 0;
    if (std::sscanf(s.c_str(), " %x %x %x %llx", &v, &pre, &post, &n) == 4 && n) {
      *skip = pre;
      *valid = n;
      ok = true;
    }
    return true;
  });
  return ok;
}

}  // namespace

Mp4Trim readMp4Trim(const std::string &path) {
  Mp4Trim t;
  const std::vector<std::uint8_t> file = moovOf(path);
  if (file.empty()) return t;
  const Span moov{file.data(), file.size()};
  const std::uint32_t movieScale = timescale(child(moov, "mvhd"));
  Span trak;
  boxes(moov, [&](const char *ty, Span b) {
    if (std::memcmp(ty, "trak", 4) != 0) return false;
    const Span hdlr = child(child(b, "mdia"), "hdlr");
    if (hdlr.n < 12 || std::memcmp(hdlr.p + 8, "soun", 4) != 0) return false;
    trak = b;
    return true;
  });
  if (!trak) return t;
  const Span mdia = child(trak, "mdia");
  const std::uint32_t scale = timescale(child(mdia, "mdhd"));
  if (!scale) return t;
  t.rate = scale;
  if (const Span stts = child(child(child(mdia, "minf"), "stbl"), "stts"); stts.n >= 8) {
    const std::size_t n = std::min<std::size_t>(be32(stts.p + 4), (stts.n - 8) / 8);
    for (std::size_t i = 0; i < n; ++i)
      t.coded += std::uint64_t{be32(stts.p + 8 + 8 * i)} * be32(stts.p + 12 + 8 * i);
  }
  const Span udta = child(moov, "udta"), trackUdta = child(trak, "udta");
  for (const Span u : {udta, trackUdta}) {
    if (const Span meta = child(u, "meta"); meta && !t.found) t.found = parseSmpb(meta, &t.skip, &t.valid);
  }
  if (!t.found) {
    const Span elst = child(child(trak, "edts"), "elst");
    if (elst.n >= 8 && movieScale) {
      const bool v1 = elst.p[0] == 1;
      const std::size_t each = v1 ? 20 : 12, n = std::min<std::size_t>(be32(elst.p + 4), (elst.n - 8) / each);
      for (std::size_t i = 0; i < n && !t.found; ++i) {
        const std::uint8_t *e = elst.p + 8 + each * i;
        const std::uint64_t dur = v1 ? be64(e) : be32(e);
        const std::int64_t start = v1 ? static_cast<std::int64_t>(be64(e + 8))
                                      : static_cast<std::int32_t>(be32(e + 4));
        if (start < 0 || !dur) continue;  // an empty edit
        t.skip = static_cast<std::uint64_t>(start);
        // rounded up: a movie scale of 600 or 1000 a second can't name the frame, and a few frames of filling do less
        // harm than a loop cut short
        t.valid = static_cast<std::uint64_t>(std::ceil(static_cast<double>(dur) * scale / movieScale - 1e-6));
        t.found = t.valid > 0;
      }
    }
  }
  if (t.found && t.coded && t.skip + t.valid > t.coded) {
    if (t.skip >= t.coded) return Mp4Trim{};  // nonsense
    t.valid = t.coded - t.skip;
  }
  return t;
}

Keep keepOf(const Mp4Trim &t, std::uint64_t got, double rate) {
  if (!t.found || !t.valid || t.rate <= 0 || rate <= 0) return {0, got};
  const auto at = [&](std::uint64_t f) {
    return t.rate == rate ? f : static_cast<std::uint64_t>(std::llround(static_cast<double>(f) * rate / t.rate));
  };
  const std::uint64_t skip = at(t.skip), valid = at(t.valid), coded = at(t.coded);
  std::uint64_t first = skip;
  // the decoder has left the run-in out already when it gives as much less than the packets hold
  if (skip && coded && got + skip <= coded + skip / 2) first = 0;
  if (skip && !coded && got < skip + valid) first = 0;
  if (first >= got) first = 0;
  return {first, std::min(valid, got - first)};
}

}  // namespace winio
