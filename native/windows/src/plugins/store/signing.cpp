#include "signing.h"

#include <algorithm>
#include <cmath>
#include <mutex>

#include "../base/text.h"
#include "files.h"
#include "manifest.h"

extern "C" {
#include "monocypher-ed25519.h"
}

namespace rigplug {
namespace {

std::u16string units(std::string_view s) {
  std::u16string out;
  for (const char32_t c : text::decode(s)) {
    if (c < 0x10000) {
      out += static_cast<char16_t>(c);
    } else {
      out += static_cast<char16_t>(0xD800 + ((c - 0x10000) >> 10));
      out += static_cast<char16_t>(0xDC00 + ((c - 0x10000) & 0x3FF));
    }
  }
  return out;
}

void put(std::string_view s, std::string &out) {
  out += '"';
  for (const char ch : s) {
    const auto c = static_cast<unsigned char>(ch);
    switch (c) {
      case '"': out += "\\\""; break;
      case '\\': out += "\\\\"; break;
      case '\b': out += "\\b"; break;
      case '\f': out += "\\f"; break;
      case '\n': out += "\\n"; break;
      case '\r': out += "\\r"; break;
      case '\t': out += "\\t"; break;
      default:
        if (c < 0x20) {
          out += "\\u00";
          out += "0123456789abcdef"[c >> 4];
          out += "0123456789abcdef"[c & 15];
        } else {
          out += ch;
        }
    }
  }
  out += '"';
}

bool put(const J &v, std::string &out, int depth) {
  if (depth >= 64 || v.none()) return false;
  if (v.null()) {
    out += "null";
  } else if (v.isBool()) {
    out += v.yes() ? "true" : "false";
  } else if (v.isStr()) {
    put(v.str(), out);
  } else if (v.isNum()) {
    if (!v.isInt() || std::fabs(v.num()) > 9007199254740991.0) return false;
    out += std::to_string(static_cast<long long>(v.num()));
  } else if (v.isArr()) {
    out += '[';
    for (std::size_t i = 0; i < v.size(); ++i) {
      if (i) out += ',';
      if (!put(v.at(i), out, depth + 1)) return false;
    }
    out += ']';
  } else {
    std::vector<std::pair<std::u16string, const J::Field *>> f;
    for (const J::Field &x : v.fields()) f.emplace_back(units(x.first), &x);
    std::sort(f.begin(), f.end(), [](const auto &a, const auto &b) { return a.first < b.first; });
    out += '{';
    for (std::size_t i = 0; i < f.size(); ++i) {
      if (i) out += ',';
      put(f[i].second->first, out);
      out += ':';
      if (!put(f[i].second->second, out, depth + 1)) return false;
    }
    out += '}';
  }
  return true;
}

/** rig-2026-a signs; rig-2026-b is the offline spare. Another one takes an update of the app. */
constexpr std::pair<std::string_view, std::string_view> kPinned[] = {
    {"rig-2026-a", "x9wp6s0lHl/J1zwWHTNXeSqA3TgPe0kUqlxhe27xA0I="},
    {"rig-2026-b", "p58rGfwuQ66QXeuowsLkQCEdBRIaQNdcYkEHfP9DPJQ="},
};
std::mutex testLock;
std::map<std::string, std::string, std::less<>> testKeys;

}  // namespace

std::optional<std::string> canonicalJson(const J &v) {
  std::string out;
  if (!put(v, out, 0)) return std::nullopt;
  return out;
}

std::optional<std::string> unbase64(std::string_view s) {
  if (s.size() % 4) return std::nullopt;
  std::string out;
  std::uint32_t v = 0;
  for (std::size_t i = 0; i < s.size(); ++i) {
    const char c = s[i];
    const std::size_t left = s.size() - i;
    if (c == '=' && (left == 1 || (left == 2 && s[i + 1] == '='))) {
      out += static_cast<char>(v >> (left == 1 ? 10 : 4));
      if (left == 1) out += static_cast<char>(v >> 2);
      return out;
    }
    const std::size_t d =
        std::string_view("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/").find(c);
    if (d == std::string_view::npos) return std::nullopt;
    v = v << 6 | static_cast<std::uint32_t>(d);
    if (i % 4 == 3) {
      for (const int k : {16, 8, 0}) out += static_cast<char>(v >> k);
      v = 0;
    }
  }
  return out;
}

namespace keys {

bool pinned(std::string_view id) {
  return std::any_of(std::begin(kPinned), std::end(kPinned), [&](const auto &k) { return k.first == id; });
}

bool addTest(std::string_view spec) {
  const std::size_t c = spec.find(':');
  if (c == std::string_view::npos || c > 64 || !spec.starts_with("test-")) return false;
  const std::optional<std::string> raw = unbase64(spec.substr(c + 1));
  if (!raw || raw->size() != 32) return false;
  const std::lock_guard l(testLock);
  testKeys[std::string(spec.substr(0, c))] = *raw;
  return true;
}

void removeTests() {
  const std::lock_guard l(testLock);
  testKeys.clear();
}

std::string verify(std::string_view sig, std::string_view message, std::string_view keyId) {
  std::string key;
  for (const auto &[id, b64] : kPinned)
    if (id == keyId) key = unbase64(b64).value_or("");
  if (key.empty()) {
    const std::lock_guard l(testLock);
    if (const auto it = testKeys.find(keyId); it != testKeys.end()) key = it->second;
  }
  if (key.size() != 32)
    return "signed with a key this Worship Rig doesn't know (" + text::display(keyId, 64) + ")";
  const auto bytes = [](std::string_view s) { return reinterpret_cast<const std::uint8_t *>(s.data()); };
  return sig.size() == 64 && crypto_ed25519_check(bytes(sig), bytes(key), bytes(message), message.size()) == 0
             ? ""
             : "the signature doesn't match";
}

}  // namespace keys

Result<Signature> Signature::parse(std::string_view bytes) {
  const auto bad = [](const std::string &m) { return Error{"bad-signature", "SIGNATURE.json: " + m}; };
  if (bytes.size() > kMaxBytes) return bad("too large");
  const std::optional<J> o = J::parse(bytes);
  if (!o || !o->isObj()) return bad("not a JSON object");
  std::vector<std::string> extra;
  for (const J::Field &f : o->fields())
    if (f.first != "alg" && f.first != "keyId" && f.first != "files" && f.first != "sig") extra.push_back(f.first);
  if (!extra.empty()) return bad("unknown field " + *std::min_element(extra.begin(), extra.end()));
  if ((*o)["alg"].str() != "ed25519") return bad("alg must be ed25519");
  Signature s;
  s.keyId = (*o)["keyId"].str();
  if (s.keyId.empty() || s.keyId.size() > 64) return bad("no keyId");
  const J &files = (*o)["files"];
  if (!files.isObj() || !files.size()) return bad("no files");
  if (files.size() > files::kMaxFiles) return bad("too many files");
  for (const J::Field &f : files.fields()) {
    if (!validRelativePath(f.first) || f.first == kFile) return bad("bad path " + rigplug::quoted(f.first));
    if (!isHex64(f.second.str())) return bad("bad hash for " + f.first);
    s.files[f.first] = f.second.str();
  }
  std::vector<std::string> names;
  for (const auto &f : s.files) names.push_back(f.first);
  if (const auto clash = files::caseClash(names))
    return bad(clash->first + " and " + clash->second + " differ only in case");
  if (!s.files.contains("manifest.json")) return bad("manifest.json is not listed");
  const std::optional<std::string> sig = unbase64((*o)["sig"].str());
  if (!sig || sig->size() != 64) return bad("sig is not a base64 Ed25519 signature");
  s.sig = *sig;
  return s;
}

std::string Signature::verify(const std::string &id, const std::string &version) const {
  J f = J::obj();
  for (const auto &[p, h] : files) f.set(p, h);
  const std::optional<std::string> m = canonicalJson(J::obj({{"id", id}, {"version", version}, {"files", f}}));
  return m ? keys::verify(sig, *m, keyId) : "cannot encode";
}

}  // namespace rigplug
