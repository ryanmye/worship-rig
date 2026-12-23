#include "text.h"

#include <algorithm>

namespace rigplug::text {

namespace {
struct Range { char32_t lo, hi; };
constexpr Range kMarks[] = {
#include "marks.inc"
};
}  // namespace

std::u32string decode(std::string_view s) {
  std::u32string o;
  o.reserve(s.size());
  for (size_t i = 0; i < s.size();) {
    const auto c = static_cast<unsigned char>(s[i]);
    if (c < 0x80) {
      o += c;
      ++i;
      continue;
    }
    const size_t n = c >= 0xF0 ? 4 : c >= 0xE0 ? 3 : 2;
    char32_t cp = c & (0xFFu >> (n + 1));
    bool ok = c >= 0xC2 && c <= 0xF4 && i + n <= s.size();
    for (size_t k = 1; ok && k < n; ++k) {
      const auto d = static_cast<unsigned char>(s[i + k]);
      ok = (d & 0xC0) == 0x80;
      cp = (cp << 6) | (d & 0x3Fu);
    }
    if (ok && ((n == 3 && (cp < 0x800 || (cp >= 0xD800 && cp < 0xE000))) || (n == 4 && (cp < 0x10000 || cp > 0x10FFFF)))) ok = false;
    o += ok ? cp : U'\xFFFD';
    i += ok ? n : 1;
  }
  return o;
}

std::string encode(std::u32string_view s) {
  std::string o;
  for (const char32_t c : s) {
    if (c < 0x80) {
      o += static_cast<char>(c);
    } else if (c < 0x800) {
      o += static_cast<char>(0xC0 | (c >> 6));
      o += static_cast<char>(0x80 | (c & 0x3F));
    } else if (c < 0x10000) {
      o += static_cast<char>(0xE0 | (c >> 12));
      o += static_cast<char>(0x80 | ((c >> 6) & 0x3F));
      o += static_cast<char>(0x80 | (c & 0x3F));
    } else {
      o += static_cast<char>(0xF0 | (c >> 18));
      o += static_cast<char>(0x80 | ((c >> 12) & 0x3F));
      o += static_cast<char>(0x80 | ((c >> 6) & 0x3F));
      o += static_cast<char>(0x80 | (c & 0x3F));
    }
  }
  return o;
}

size_t length(std::string_view s) { return decode(s).size(); }

bool isBidiOrInvisible(char32_t v) {
  return v == 0x061C || v == 0x200B || v == 0x200E || v == 0x200F || (v >= 0x202A && v <= 0x202E) || (v >= 0x2060 && v <= 0x2064) ||
         (v >= 0x2066 && v <= 0x2069) || v == 0xFEFF || (v >= 0xFFF9 && v <= 0xFFFB) || (v >= 0xE0000 && v <= 0xE007F);
}
bool isControl(char32_t v) { return v < 0x20 || (v >= 0x7F && v <= 0x9F) || v == 0x2028 || v == 0x2029; }
bool isMark(char32_t v) {
  const auto it = std::upper_bound(std::begin(kMarks), std::end(kMarks), v, [](char32_t c, const Range &r) { return c < r.lo; });
  return it != std::begin(kMarks) && v <= std::prev(it)->hi;
}

std::string display(std::string_view s, int most) {
  const auto max = static_cast<size_t>(std::max(0, most));
  std::u32string out;
  bool lastSpace = true;
  int marks = 0;
  for (const char32_t u : decode(s)) {
    if (isBidiOrInvisible(u)) continue;
    if (isMark(u)) {
      if (++marks > 4) continue;
    } else {
      marks = 0;
    }
    if (isControl(u) || u == ' ') {
      if (!lastSpace) out += U' ';
      lastSpace = true;
    } else {
      out += u;
      lastSpace = false;
    }
  }
  while (!out.empty() && out.back() == ' ') out.pop_back();
  // a base with its marks counts as one, and is never cut apart
  const auto starts = [&out](size_t i) { return i == 0 || !(isMark(out[i]) || out[i] == 0x200D || out[i - 1] == 0x200D); };
  size_t n = 0;
  size_t cut = out.size();
  for (size_t i = 0; i < out.size(); ++i) {
    if (!starts(i)) continue;
    if (n + 1 == max) cut = i;
    ++n;
  }
  if (n > max) {
    out.resize(max ? cut : 0);
    out += U'\x2026';
  }
  return encode(out);
}

bool isPlain(std::string_view s, int min, int max) {
  const std::u32string t = decode(s);
  int marks = 0;
  for (const char32_t u : t) {
    if (isControl(u) || isBidiOrInvisible(u)) return false;
    marks = isMark(u) ? marks + 1 : 0;
    if (marks > 4) return false;
  }
  return t.size() >= static_cast<size_t>(min) && t.size() <= static_cast<size_t>(max);
}

std::u32string skeleton(std::string_view s) {
  std::u32string t = decode(s);
  std::erase_if(t, [](char32_t u) { return isControl(u) || isBidiOrInvisible(u) || isMark(u) || u == 0x200C || u == 0x200D; });
  return t;
}

std::string redact(std::string t, const std::vector<std::string> &secrets) {
  for (const auto &v : secrets) {
    if (length(v) < 4) continue;
    for (size_t at = 0; (at = t.find(v, at)) != std::string::npos; at += 9) t.replace(at, v.size(), "\xE2\x80\xA2\xE2\x80\xA2\xE2\x80\xA2");
  }
  const std::u32string all = skeleton(t);
  for (const auto &v : secrets) {
    if (length(v) < 4) continue;
    const std::u32string k = skeleton(v);
    if (k.size() >= 4 && all.find(k) != std::u32string::npos) {
      return "\xE2\x80\xA2\xE2\x80\xA2\xE2\x80\xA2 (hidden: it holds a secret setting)";
    }
  }
  return t;
}

bool isWord(std::string_view s, size_t max, std::string_view more) {
  return !s.empty() && s.size() <= max && std::all_of(s.begin(), s.end(), [more](char c) {
    return (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || more.find(c) != std::string_view::npos;
  });
}

}  // namespace rigplug::text
