#include "json.h"

#include <yyjson.h>

#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstdio>
#include <memory>

namespace rigplug {

namespace {
constexpr int kDepth = 512;
const J kNone;
const std::string kEmpty;

J from(yyjson_val *v, int depth, bool &bad) {
  if (depth > kDepth) {
    bad = true;
    return {};
  }
  switch (yyjson_get_type(v)) {
    case YYJSON_TYPE_NULL: return nullptr;
    case YYJSON_TYPE_BOOL: return yyjson_get_bool(v);
    case YYJSON_TYPE_NUM: return yyjson_get_num(v);
    case YYJSON_TYPE_STR: return std::string(yyjson_get_str(v), yyjson_get_len(v));
    case YYJSON_TYPE_ARR: {
      J a = J::arr();
      a.items().reserve(yyjson_arr_size(v));
      size_t i;
      size_t n;
      yyjson_val *x;
      yyjson_arr_foreach(v, i, n, x) {
        a.push(from(x, depth + 1, bad));
        if (bad) return {};
      }
      return a;
    }
    case YYJSON_TYPE_OBJ: {
      J o = J::obj();
      size_t i;
      size_t n;
      yyjson_val *k;
      yyjson_val *x;
      yyjson_obj_foreach(v, i, n, k, x) {
        o.set(std::string_view(yyjson_get_str(k), yyjson_get_len(k)), from(x, depth + 1, bad));
        if (bad) return {};
      }
      return o;
    }
    default: bad = true; return {};
  }
}
}  // namespace

J J::arr(std::vector<J> v) {
  J j;
  j.t_ = T::array;
  j.a_ = std::move(v);
  return j;
}
J J::obj(std::initializer_list<Field> f) {
  J j;
  j.t_ = T::object;
  for (const Field &x : f) j.set(x.first, x.second);
  return j;
}
J J::strings(const std::vector<std::string> &v) {
  J j = arr();
  for (const auto &s : v) j.push(s);
  return j;
}

std::optional<J> J::parse(std::string_view text) {
  const std::unique_ptr<yyjson_doc, void (*)(yyjson_doc *)> d(yyjson_read(text.data(), text.size(), 0), yyjson_doc_free);
  if (!d) return std::nullopt;
  bool bad = false;
  J j = from(yyjson_doc_get_root(d.get()), 1, bad);
  if (bad) return std::nullopt;
  return j;
}

bool J::isInt() const { return t_ == T::number && std::isfinite(n_) && n_ == std::floor(n_); }
int64_t J::whole(int64_t otherwise) const {
  return isInt() && std::fabs(n_) <= 9007199254740992.0 ? static_cast<int64_t>(n_) : otherwise;
}
const std::string &J::str() const { return t_ == T::string ? s_ : kEmpty; }

const J &J::operator[](std::string_view key) const {
  for (const Field &f : o_) {
    if (f.first == key) return f.second;
  }
  return kNone;
}
const J &J::at(size_t i) const { return i < a_.size() ? a_[i] : kNone; }

J &J::get(std::string_view key) {
  if (t_ == T::none) t_ = T::object;
  for (Field &f : o_) {
    if (f.first == key) return f.second;
  }
  o_.emplace_back(std::string(key), J(nullptr));
  return o_.back().second;
}
J &J::set(std::string_view key, J v) {
  if (v.none()) return remove(key);
  get(key) = std::move(v);
  return *this;
}
J &J::remove(std::string_view key) {
  std::erase_if(o_, [key](const Field &f) { return f.first == key; });
  return *this;
}
J &J::push(J v) {
  if (t_ == T::none) t_ = T::array;
  a_.push_back(std::move(v));
  return *this;
}

bool J::operator==(const J &o) const {
  if (t_ != o.t_) return false;
  switch (t_) {
    case T::boolean: return b_ == o.b_;
    case T::number: return n_ == o.n_;
    case T::string: return s_ == o.s_;
    case T::array: return a_ == o.a_;
    case T::object:
      return o_.size() == o.o_.size() && std::all_of(o_.begin(), o_.end(), [&o](const Field &f) { return o[f.first] == f.second; });
    default: return true;
  }
}

std::string quoted(std::string_view s) {
  std::string o = "\"";
  o.reserve(s.size() + 2);
  char b[8];
  for (size_t i = 0; i < s.size();) {
    const auto c = static_cast<unsigned char>(s[i]);
    if (c < 0x80) {
      if (c == '"' || c == '\\') {
        o += '\\';
        o += static_cast<char>(c);
      } else if (c < 0x20) {
        std::snprintf(b, sizeof b, "\\u%04x", c);
        o += b;
      } else {
        o += static_cast<char>(c);
      }
      ++i;
      continue;
    }
    const size_t n = c >= 0xF0 ? 4 : c >= 0xE0 ? 3 : 2;
    uint32_t cp = c & (0xFFu >> (n + 1));
    bool ok = c >= 0xC2 && c <= 0xF4 && i + n <= s.size();
    for (size_t k = 1; ok && k < n; ++k) {
      const auto d = static_cast<unsigned char>(s[i + k]);
      ok = (d & 0xC0) == 0x80;
      cp = (cp << 6) | (d & 0x3Fu);
    }
    if (ok && ((n == 3 && (cp < 0x800 || (cp >= 0xD800 && cp < 0xE000))) || (n == 4 && (cp < 0x10000 || cp > 0x10FFFF)))) ok = false;
    if (!ok) {
      o += "\xEF\xBF\xBD";
      ++i;
    } else {
      o.append(s.substr(i, n));
      i += n;
    }
  }
  return o + "\"";
}

std::string J::write(bool sort) const {
  std::string s;
  put(s, sort);
  return s;
}

void J::put(std::string &out, bool sort) const {
  switch (t_) {
    case T::none:
    case T::null: out += "null"; return;
    case T::boolean: out += b_ ? "true" : "false"; return;
    case T::number: {
      if (!std::isfinite(n_)) {
        out += "null";
        return;
      }
      char b[40];
      const auto r = isInt() && std::fabs(n_) < 1e15 ? std::to_chars(b, b + sizeof b, static_cast<int64_t>(n_)) : std::to_chars(b, b + sizeof b, n_);
      out.append(b, r.ptr);
      return;
    }
    case T::string: out += quoted(s_); return;
    case T::array: {
      out += '[';
      for (size_t i = 0; i < a_.size(); ++i) {
        if (i) out += ',';
        a_[i].put(out, sort);
      }
      out += ']';
      return;
    }
    case T::object: {
      std::vector<const Field *> f;
      f.reserve(o_.size());
      for (const Field &x : o_) f.push_back(&x);
      if (sort) std::sort(f.begin(), f.end(), [](const Field *a, const Field *b) { return a->first < b->first; });
      out += '{';
      for (size_t i = 0; i < f.size(); ++i) {
        if (i) out += ',';
        out += quoted(f[i]->first);
        out += ':';
        f[i]->second.put(out, sort);
      }
      out += '}';
      return;
    }
  }
}

}  // namespace rigplug
