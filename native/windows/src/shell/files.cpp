#include "files.h"

#include <yyjson.h>

#include <algorithm>
#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <fstream>
#include <system_error>

namespace rigwin {

fs::path P(std::string_view utf8) {
  return fs::path(std::u8string(reinterpret_cast<const char8_t *>(utf8.data()), utf8.size()));
}

std::string U(const fs::path &p) {
  try {
    const std::u8string s = p.u8string();
    return std::string(reinterpret_cast<const char *>(s.data()), s.size());
  } catch (const std::exception &) {
    return "?";  // a name Windows allows and UTF-8 can't hold (a lone surrogate)
  }
}

std::optional<std::string> readFile(const fs::path &p, uintmax_t maxBytes) {
  std::error_code ec;
  if (!fs::is_regular_file(p, ec)) return std::nullopt;
  const uintmax_t size = fs::file_size(p, ec);
  if (ec || size > maxBytes) return std::nullopt;
  std::ifstream in(p, std::ios::binary);
  if (!in) return std::nullopt;
  std::string s(static_cast<size_t>(size), '\0');
  in.read(s.data(), static_cast<std::streamsize>(s.size()));
  if (static_cast<uintmax_t>(in.gcount()) != size) return std::nullopt;
  return s;
}

std::string writeFile(const fs::path &p, std::string_view bytes) {
  static std::atomic<unsigned> counter{0};
  std::error_code ec;
  fs::create_directories(p.parent_path(), ec);
  if (ec) return "can't make the folder: " + ec.message();
  fs::path tmp = p;
  tmp += P(".tmp" + std::to_string(counter++));
  {
    std::ofstream out(tmp, std::ios::binary | std::ios::trunc);
    if (!out) return "can't write there";
    out.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
    out.close();
    if (!out) {
      fs::remove(tmp, ec);
      return "can't write there (is the disk full?)";
    }
  }
  fs::rename(tmp, p, ec);
  if (ec) {
    const std::string why = ec.message();
    fs::remove(tmp, ec);
    return "can't replace the file: " + why;
  }
  return "";
}

// ---- JSON ----------------------------------------------------------------------------------------------------------

std::string q(std::string_view s) {
  std::string o = "\"";
  char b[8];
  for (size_t i = 0; i < s.size();) {
    const auto c = static_cast<unsigned char>(s[i]);
    if (c < 0x80) {
      if (c == '"' || c == '\\') {
        o += '\\';
        o += static_cast<char>(c);
      } else if (c < 0x20 || c == 0x7f) {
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
      if ((d & 0xC0) != 0x80) ok = false;
      cp = (cp << 6) | (d & 0x3Fu);
    }
    if (ok && ((n == 3 && (cp < 0x800 || (cp >= 0xD800 && cp < 0xE000))) || (n == 4 && (cp < 0x10000 || cp > 0x10FFFF)))) {
      ok = false;
    }
    if (!ok) {
      o += "\xEF\xBF\xBD";
      ++i;
      continue;
    }
    if (cp == 0x2028 || cp == 0x2029) {  // these texts are also pasted into scripts
      std::snprintf(b, sizeof b, "\\u%04x", static_cast<unsigned>(cp));
      o += b;
    } else {
      o.append(s.substr(i, n));
    }
    i += n;
  }
  return o + "\"";
}

std::string obj(const std::vector<std::pair<std::string, std::string>> &kv) {
  std::string o = "{";
  for (const auto &[k, v] : kv) o += (o.size() > 1 ? "," : "") + q(k) + ":" + v;
  return o + "}";
}

std::string arr(const std::vector<std::string> &v) {
  std::string o = "[";
  for (const auto &x : v) o += (o.size() > 1 ? "," : "") + x;
  return o + "]";
}

std::string err(std::string_view why) { return obj({{"error", q(why)}}); }

Json::Json(std::string_view text) {
  doc_ = yyjson_read(text.data(), text.size(), 0);
  root_ = doc_ ? yyjson_doc_get_root(doc_) : nullptr;
}
Json::~Json() { yyjson_doc_free(doc_); }

yyjson_val *jget(yyjson_val *o, const char *key) { return yyjson_is_obj(o) ? yyjson_obj_get(o, key) : nullptr; }
std::string jstr(yyjson_val *o, const char *key, std::string_view otherwise) {
  yyjson_val *v = jget(o, key);
  return yyjson_is_str(v) ? std::string(yyjson_get_str(v), yyjson_get_len(v)) : std::string(otherwise);
}
bool jbool(yyjson_val *o, const char *key, bool otherwise) {
  yyjson_val *v = jget(o, key);
  return yyjson_is_bool(v) ? yyjson_get_bool(v) : otherwise;
}
double jnum(yyjson_val *o, const char *key, double otherwise) {
  yyjson_val *v = jget(o, key);
  return yyjson_is_num(v) ? yyjson_get_num(v) : otherwise;
}
std::string jtext(yyjson_val *v) {
  if (!v) return "null";
  size_t n = 0;
  char *s = yyjson_val_write(v, 0, &n);
  if (!s) return "null";
  std::string o(s, n);
  std::free(s);
  return o;
}

// ---- paths ---------------------------------------------------------------------------------------------------------

Paths makePaths(const fs::path &exeDir, const fs::path &roaming, const fs::path &local, const fs::path &music,
                const fs::path &root) {
  Paths p;
  const fs::path name = P("Worship Rig");
  p.exeDir = exeDir;
  p.app = exeDir / "app";
  p.docs = exeDir / "docs";
  p.licenses = exeDir / "Licenses";
  const fs::path r = root.empty() ? roaming : root / "Roaming";
  const fs::path l = root.empty() ? local : root / "Local";
  const fs::path m = root.empty() ? music : root / "Music";
  p.data = r / name;
  p.backups = p.data / "backups";
  p.manifest = p.data / "user-samples.json";
  p.local = l / name;
  p.web = p.local / "WebView2";
  p.logs = p.local / "Logs";
  p.recordings = m / name;
  p.samples = p.recordings / "Samples";
  return p;
}

// ---- rig://app -----------------------------------------------------------------------------------------------------

static int hex(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

std::optional<std::string> appPath(std::string_view url) {
  constexpr std::string_view origin = "rig://app";
  if (url.substr(0, origin.size()) != origin) return std::nullopt;
  url.remove_prefix(origin.size());
  if (!url.empty() && url[0] != '/' && url[0] != '?' && url[0] != '#') return std::nullopt;  // rig://apple/
  url = url.substr(0, url.find_first_of("?#"));
  std::string p;
  for (size_t i = 0; i < url.size(); ++i) {
    if (url[i] == '%') {
      const int a = i + 2 < url.size() ? hex(url[i + 1]) : -1;
      const int b = i + 2 < url.size() ? hex(url[i + 2]) : -1;
      if (a < 0 || b < 0) return std::nullopt;
      p += static_cast<char>(a * 16 + b);
      i += 2;
    } else {
      p += url[i];
    }
  }
  if (p.empty() || p.back() == '/') p += p.empty() ? "/index.html" : "index.html";
  return p;
}

static std::string lower(std::string s) {
  for (char &c : s) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c + 32);
  }
  return s;
}

static bool reservedName(const std::string &segment) {
  const std::string s = lower(segment.substr(0, segment.find('.')));
  if (s == "con" || s == "prn" || s == "aux" || s == "nul" || s == "conin$" || s == "conout$") return true;
  return s.size() == 4 && (s.rfind("com", 0) == 0 || s.rfind("lpt", 0) == 0) && s[3] >= '0' && s[3] <= '9';
}

bool safePath(std::string_view path) {
  if (path.empty() || path[0] != '/' || path.size() > 1024) return false;
  if (path.find("..") != std::string_view::npos) return false;
  for (const char c : path) {
    if (static_cast<unsigned char>(c) < 0x20 || c == 0x7f || c == '\\' || c == ':' || c == '*' || c == '?' || c == '"' ||
        c == '<' || c == '>' || c == '|') {
      return false;
    }
  }
  size_t at = 1;
  while (at <= path.size()) {
    const size_t end = std::min(path.find('/', at), path.size());
    const std::string seg(path.substr(at, end - at));
    if (seg.empty() || seg.back() == '.' || seg.back() == ' ' || reservedName(seg)) return false;
    at = end + 1;
  }
  return true;
}

static std::optional<size_t> number(std::string_view s) {
  if (s.empty() || s.size() > 15) return std::nullopt;
  size_t n = 0;
  for (const char c : s) {
    if (c < '0' || c > '9') return std::nullopt;
    n = n * 10 + static_cast<size_t>(c - '0');
  }
  return n;
}

std::optional<std::pair<size_t, size_t>> parseRange(std::string_view h, size_t size) {
  if (h.substr(0, 6) != "bytes=" || size == 0) return std::nullopt;
  h.remove_prefix(6);
  const size_t dash = h.find('-');
  if (dash == std::string_view::npos) return std::nullopt;
  const auto a = number(h.substr(0, dash));
  const auto b = number(h.substr(dash + 1));
  if (!b && dash + 1 < h.size()) return std::nullopt;  // several ranges, or no number
  if (dash == 0) {
    if (!b || *b == 0) return std::nullopt;
    return std::pair{size - std::min(size, *b), size - 1};
  }
  if (!a || *a >= size) return std::nullopt;
  const size_t hi = b ? std::min(*b, size - 1) : size - 1;
  if (hi < *a) return std::nullopt;
  return std::pair{*a, hi};
}

std::string patchedMain(std::string s) {
  static const std::string needle = "import { AudioEngine } from './engine/index.js';";
  const size_t at = s.find(needle);
  if (at != std::string::npos) s.replace(at, needle.size(), "import { AudioEngine } from './engine-bridge/select.js';");
  return s;
}

Response text(int status, std::string_view body, std::string_view type) {
  Response r;
  r.status = status;
  r.type = type;
  r.body = body;
  return r;
}

bool inside(const fs::path &target, const fs::path &dir) {
  std::error_code ec;
  const fs::path t = fs::weakly_canonical(target, ec);
  if (ec) return false;
  const fs::path d = fs::weakly_canonical(dir, ec);
  if (ec) return false;
  auto i = t.begin();
  for (auto j = d.begin(); j != d.end(); ++j, ++i) {
    if (j->empty() && std::next(j) == d.end()) break;  // a trailing separator
    if (i == t.end() || *i != *j) return false;
  }
  return i != t.end();
}

static const std::map<std::string, std::string> &types() {
  static const std::map<std::string, std::string> m = {
      {".html", "text/html; charset=utf-8"}, {".js", "text/javascript; charset=utf-8"},
      {".mjs", "text/javascript; charset=utf-8"}, {".css", "text/css; charset=utf-8"},
      {".json", "application/json"}, {".svg", "image/svg+xml"}, {".png", "image/png"}, {".woff2", "font/woff2"},
      {".ico", "image/x-icon"}, {".md", "text/plain; charset=utf-8"}, {".txt", "text/plain; charset=utf-8"},
      {".mp3", "audio/mpeg"}, {".wav", "audio/wav"}, {".webmanifest", "application/manifest+json"},
  };
  return m;
}

Response serveFile(const Paths &paths, const std::string &path, const std::string &range) {
  if (!safePath(path)) return text(404, "not found");
  const bool doc = path.rfind("/docs/", 0) == 0 && path.size() > 9 && path.substr(path.size() - 3) == ".md";
  const fs::path root = doc ? paths.docs : paths.app;
  const fs::path file = root / P(path.substr(doc ? 6 : 1));
  if (!inside(file, root)) return text(404, "not found");
  auto body = readFile(file);
  if (!body) return text(404, "not found");
  Response r;
  if (path == "/js/main.js") *body = patchedMain(std::move(*body));
  const auto t = types().find(lower(U(file.extension())));
  r.type = t == types().end() ? "application/octet-stream" : t->second;
  r.extra.push_back({"Accept-Ranges", "bytes"});
  const auto part = range.empty() ? std::nullopt : parseRange(range, body->size());
  if (part) {
    r.status = 206;
    r.extra.push_back({"Content-Range", "bytes " + std::to_string(part->first) + "-" + std::to_string(part->second) + "/" +
                                            std::to_string(body->size())});
    r.body = body->substr(part->first, part->second - part->first + 1);
  } else {
    r.body = std::move(*body);
  }
  return r;
}

std::string headerLines(const Response &r) {
  std::string h = "Content-Type: " + r.type + "\r\nContent-Length: " + std::to_string(r.body.size()) +
                  "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff";
  for (const auto &[k, v] : r.extra) h += "\r\n" + k + ": " + v;
  return h;
}

std::string documentStart(const fs::path &appDir, std::string_view bridge, std::string_view config,
                          std::string_view after, std::vector<std::string> *problems) {
  constexpr const char *sep = "\n;\n";
  std::string s = std::string(bridge) + sep + "window.__rigShellConfig = " + std::string(config) + ";";
  const fs::path dir = appDir / "js" / "native-shell";
  std::vector<fs::path> names;
  std::error_code ec;
  for (fs::directory_iterator it(dir, ec), end; !ec && it != end; it.increment(ec)) {
    if (it->path().extension() == ".js") names.push_back(it->path());
  }
  std::sort(names.begin(), names.end());
  if (names.empty() && problems) problems->push_back("no scripts in " + U(dir));
  for (const auto &n : names) {
    const auto t = readFile(n);
    if (t) s += sep + ("// " + U(n.filename())) + "\n" + *t;
    else if (problems) problems->push_back("can't read " + U(n));
  }
  return s + sep + std::string(after);
}

// ---- time ----------------------------------------------------------------------------------------------------------

std::string localTime(const char *format, int64_t t) {
  const std::time_t now = t < 0 ? std::time(nullptr) : static_cast<std::time_t>(t);
  std::tm tm{};
#ifdef _WIN32
  localtime_s(&tm, &now);
#else
  localtime_r(&now, &tm);
#endif
  char b[64];
  return std::string(b, std::strftime(b, sizeof b, format, &tm));
}

static int64_t epoch(fs::file_time_type t) {  // file clocks differ; the distance to now is the same in both
  const auto age = std::chrono::duration_cast<std::chrono::milliseconds>(fs::file_time_type::clock::now() - t).count();
  const auto now = std::chrono::duration_cast<std::chrono::milliseconds>(
                       std::chrono::system_clock::now().time_since_epoch()).count();
  return now - age;
}

// ---- backups -------------------------------------------------------------------------------------------------------

namespace backups {

static bool digits(std::string_view s) {
  return !s.empty() && std::all_of(s.begin(), s.end(), [](char c) { return c >= '0' && c <= '9'; });
}

/** rig-YYYYMMDD-HHMMSS[-n].json */
static bool rotationName(std::string_view n) {
  if (n.size() < 24 || n.substr(0, 4) != "rig-" || n.substr(n.size() - 5) != ".json") return false;
  const std::string_view s = n.substr(4, n.size() - 9);
  if (!digits(s.substr(0, 8)) || s[8] != '-' || s.size() < 15 || !digits(s.substr(9, 6))) return false;
  return s.size() == 15 || (s[15] == '-' && digits(s.substr(16)));
}

struct Entry {
  fs::path path;
  fs::file_time_type time;
};

static std::vector<Entry> list(const fs::path &dir, bool unreadable) {
  std::vector<Entry> v;
  std::error_code ec;
  for (fs::directory_iterator it(dir, ec), end; !ec && it != end; it.increment(ec)) {
    const std::string n = U(it->path().filename());
    const bool mine = unreadable ? n.rfind("rig-unreadable-", 0) == 0 && n.size() > 20 && n.substr(n.size() - 5) == ".json"
                                 : rotationName(n);
    std::error_code e2;
    if (mine) v.push_back({it->path(), it->last_write_time(e2)});
  }
  // files of one moment (Windows' clock ticks coarsely): by the name's own time, then its number, "-10" after "-9"
  std::sort(v.begin(), v.end(), [](const Entry &a, const Entry &b) {
    if (a.time != b.time) return a.time > b.time;
    const std::string x = U(a.path.stem());
    const std::string y = U(b.path.stem());
    const int day = x.compare(0, 19, y, 0, 19);
    if (day != 0) return day > 0;
    return x.size() != y.size() ? x.size() > y.size() : x > y;
  });
  return v;
}

bool isLibrary(std::string_view text) {
  if (text.substr(0, 3) == "\xEF\xBB\xBF") return false;  // the page refuses a BOM as well
  const Json j(text);
  yyjson_val *o = j.root();
  if (!yyjson_is_obj(o) || jstr(o, "kind") == "song") return false;
  yyjson_val *songs = jget(o, "songs");
  if (!yyjson_is_obj(songs) && !yyjson_is_arr(songs) && jstr(o, "kind") != "library") return false;
  yyjson_val *schema = jget(o, "schema");
  return !schema || (yyjson_is_num(schema) && yyjson_get_num(schema) <= kMaxSchema);
}

std::string write(const fs::path &dir, std::string_view text, bool unreadable, std::string now) {
  if (text.empty() || text.size() > kMaxBytes) return err("backup too large or empty");
  if (now.empty()) now = localTime("%Y%m%d-%H%M%S");
  const std::string base = (unreadable ? "rig-unreadable-" : "rig-") + now;
  std::error_code ec;
  fs::path p = dir / P(base + ".json");
  for (int i = 1; fs::exists(p, ec); ++i) p = dir / P(base + "-" + std::to_string(i) + ".json");
  const std::string why = writeFile(p, text);
  if (!why.empty()) return err(why);
  const auto all = list(dir, unreadable);
  for (size_t i = unreadable ? kKeepUnreadable : kKeepLibrary; i < all.size(); ++i) fs::remove(all[i].path, ec);
  return obj({{"path", q(U(p))}});
}

std::optional<Found> latest(const fs::path &dir) {
  for (const Entry &e : list(dir, false)) {
    auto t = readFile(e.path, kMaxBytes);
    if (t && isLibrary(*t)) return Found{e.path, std::move(*t), static_cast<double>(epoch(e.time))};
  }
  return std::nullopt;
}

std::string payload(const Found &f, std::string_view via) {
  // the {"origin":"…" tag the page puts first
  constexpr std::string_view head = "{\"origin\":\"";
  std::string origin = "null";
  if (f.text.rfind(head, 0) == 0) {
    const size_t end = f.text.find('"', head.size());
    if (end != std::string::npos && end < 200) origin = q(f.text.substr(head.size(), end - head.size()));
  }
  return obj({{"path", q(U(f.path))}, {"origin", origin}, {"savedAt", std::to_string(static_cast<int64_t>(f.savedAtMs))},
              {"via", q(via)}, {"text", q(f.text)}});
}

}  // namespace backups

// ---- log -----------------------------------------------------------------------------------------------------------

static constexpr size_t kRecent = 200;

void Log::open(const fs::path &dir, size_t cap, int keep) {
  const std::lock_guard<std::mutex> l(m_);
  std::error_code ec;
  fs::create_directories(dir, ec);
  file_ = dir / "Worship Rig.log";
  cap_ = cap;
  keep_ = keep;
  const auto n = fs::file_size(file_, ec);
  size_ = ec ? 0 : static_cast<size_t>(n);
}

void Log::rotate() {
  std::error_code ec;
  const auto old = [&](int i) { return file_.parent_path() / P("Worship Rig." + std::to_string(i) + ".log"); };
  fs::remove(old(keep_), ec);
  for (int i = keep_ - 1; i >= 1; --i) fs::rename(old(i), old(i + 1), ec);
  fs::rename(file_, old(1), ec);
  if (ec) fs::remove(file_, ec);
  size_ = 0;
}

void Log::line(std::string_view s) {
  std::string t = localTime("%Y-%m-%d %H:%M:%S ") + std::string(s.substr(0, 4000));
  for (char &c : t) {
    if (c == '\n' || c == '\r') c = ' ';
  }
  const std::lock_guard<std::mutex> l(m_);
  if (recent_.size() < kRecent) recent_.push_back(t);
  else recent_[at_] = t;
  at_ = (at_ + 1) % kRecent;
  if (file_.empty()) return;
  if (size_ > cap_) rotate();
  std::ofstream out(file_, std::ios::binary | std::ios::app);
  if (!out) return;
  out << t << "\r\n";
  size_ += t.size() + 2;
}

std::vector<std::string> Log::last(size_t n) {
  const std::lock_guard<std::mutex> l(m_);
  std::vector<std::string> v;
  const size_t have = recent_.size();
  n = std::min(n, have);
  for (size_t i = have - n; i < have; ++i) v.push_back(recent_[(have < kRecent ? i : (at_ + i) % kRecent)]);
  return v;
}

// ---- details -------------------------------------------------------------------------------------------------------

/** Every place `what` appears (ASCII case ignored, "\" "/" and "\\" alike when it is a path) → `with`. */
static std::string replaced(const std::string &s, const std::string &what, const std::string &with, bool path) {
  if (what.size() < 2) return s;
  const auto low = [](char c) { return c >= 'A' && c <= 'Z' ? static_cast<char>(c + 32) : c; };
  const auto word = [](char c) {
    const auto u = static_cast<unsigned char>(c);
    return (u >= '0' && u <= '9') || (u >= 'a' && u <= 'z') || (u >= 'A' && u <= 'Z') || u >= 0x80 || u == '_';
  };
  std::string o;
  for (size_t i = 0; i < s.size();) {
    size_t a = i;
    size_t b = 0;
    while (b < what.size() && a < s.size()) {
      const bool slash = path && (what[b] == '\\' || what[b] == '/');
      if (slash ? (s[a] != '\\' && s[a] != '/') : low(s[a]) != low(what[b])) break;
      if (slash && s[a] == '\\' && a + 1 < s.size() && s[a + 1] == '\\') ++a;  // escaped in JSON
      ++a;
      ++b;
    }
    const bool whole = b == what.size() && (path || i == 0 || !word(s[i - 1])) && (a >= s.size() || !word(s[a]));
    if (whole) {
      o += with;
      i = a;
    } else {
      o += s[i++];
    }
  }
  return o;
}

/** "C:\Users\<anyone>" in every spelling, the short one Windows makes (RUNNER~1) too → "%USERPROFILE%". */
static std::string noProfiles(const std::string &s) {
  const auto slashes = [&s](size_t at) {  // how many \ or / there are
    size_t n = 0;
    while (at + n < s.size() && (s[at + n] == '\\' || s[at + n] == '/')) ++n;
    return n;
  };
  std::string o;
  for (size_t i = 0; i < s.size();) {
    const char d = s[i];
    const bool drive = ((d >= 'A' && d <= 'Z') || (d >= 'a' && d <= 'z')) && i + 1 < s.size() && s[i + 1] == ':';
    const size_t one = drive ? slashes(i + 2) : 0;
    const size_t users = i + 2 + one;
    if (one && one <= 2 && lower(s.substr(users, 5)) == "users") {
      const size_t two = slashes(users + 5);
      const size_t name = users + 5 + two;
      const size_t end = std::min(s.find_first_of("\\/:*?\"<>|\r\n", name), s.size());
      if (two && two <= 2 && end > name && lower(s.substr(name, end - name)) != "public") {
        o += "%USERPROFILE%";
        i = end;
        continue;
      }
    }
    o += s[i++];
  }
  return o;
}

std::string redact(std::string t, const std::string &profile, const std::string &user, const std::string &computer) {
  t = noProfiles(replaced(t, profile, "%USERPROFILE%", true));  // the first: a profile that isn't under \Users
  t = replaced(t, user, "(user)", false);
  return replaced(t, computer, "(computer)", false);
}

std::string fileName(std::string_view wanted, std::string_view otherwise) {
  std::string s;
  for (const char c : wanted.substr(0, 180)) {
    const bool bad = static_cast<unsigned char>(c) < 0x20 || c == 0x7f || std::string_view("\\/:*?\"<>|").find(c) != std::string_view::npos;
    s += bad ? '-' : c;
  }
  while (!s.empty() && (static_cast<unsigned char>(s.back()) & 0xC0) == 0x80 && wanted.size() > 180) s.pop_back();
  if (wanted.size() > 180 && !s.empty() && static_cast<unsigned char>(s.back()) >= 0xC0) s.pop_back();
  while (!s.empty() && (s.back() == '.' || s.back() == ' ')) s.pop_back();
  while (!s.empty() && s.front() == ' ') s.erase(0, 1);
  if (s.empty()) return std::string(otherwise);
  return reservedName(s) ? "_" + s : s;
}

}  // namespace rigwin
