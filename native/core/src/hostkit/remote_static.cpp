// The full remote's static route (D49; REMOTE-FULL §4.10, §4.12). See remote_static.h.
#include "remote_static.h"

#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <array>
#include <climits>
#include <cstdlib>

#include "remote_net.h"

namespace rig::hostkit::remote {

namespace {

bool segChar(char c) {
  return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-'
         || c == '.';
}

std::string_view extOf(std::string_view rel) {
  const std::size_t slash = rel.rfind('/');
  const std::size_t dot = rel.rfind('.');
  if (dot == std::string_view::npos || (slash != std::string_view::npos && dot < slash)) return {};
  return rel.substr(dot + 1);
}

bool startsWith(std::string_view s, std::string_view p) { return s.substr(0, p.size()) == p; }

/** Round 5 S5-3: APFS is case-insensitive, so every folder / deny / extension match ignores ASCII case. */
std::string lower(std::string_view s) {
  std::string o(s);
  for (char &c : o) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  return o;
}

/**
 * Round 5 S5-3: every segment of `rel` is spelled exactly so in its folder's listing (readdir, byte for byte). On a
 * case-insensitive volume (APFS) `JS/store.js` resolves to js/store.js; whether realpath(3) reports the on-disk case
 * there is not something to rely on, the listing is.
 */
bool exactOnDisk(const std::string &root, std::string_view rel) {
  std::string dir = root;
  std::size_t start = 0;
  for (;;) {
    const std::size_t end = rel.find('/', start);
    const std::string seg(rel.substr(start, end == std::string_view::npos ? std::string_view::npos : end - start));
    DIR *d = ::opendir(dir.c_str());
    if (!d) return false;
    bool found = false;
    while (const dirent *e = ::readdir(d)) {
      if (seg == e->d_name) {
        found = true;
        break;
      }
    }
    ::closedir(d);
    if (!found) return false;
    if (end == std::string_view::npos) return true;
    dir += "/" + seg;
    start = end + 1;
  }
}

/** realpath(3) as a string, or "" when it does not resolve. */
std::string realOf(const std::string &p) {
  char buf[PATH_MAX];
  if (!::realpath(p.c_str(), buf)) return {};
  return buf;
}

// REMOTE-FULL §4.10: never the engine, its worklets, the native bridge or the Mac shell's glue (and samples/ is not
// in the allowlist at all)
constexpr std::array<std::string_view, 5> kDenied = {"js/engine/", "js/worklets/", "js/engine-bridge/",
                                                     "js/native-shell/", "js/native-mini/"};
constexpr std::array<std::string_view, 5> kFolders = {"js/", "themes/", "fonts/", "assets/", "icons/"};

}  // namespace

bool validBuild(std::string_view b) {
  if (b.empty() || b.size() > 32 || b[0] == '.') return false;
  for (char c : b) {
    if (!segChar(c)) return false;
  }
  return true;
}

StaticTarget staticRoute(std::string_view path, std::string_view build) {
  if (path == "/" || path == "/index.html") return {StaticKind::Detector, {}};
  if (path == "/basic/" || path == "/basic/index.html") return {StaticKind::Basic, {}};
  if (path == "/full/" || path == "/full/index.html") return {StaticKind::FullIndex, {}};
  if (path == "/basic") return {StaticKind::Redirect, "/basic/"};
  if (path == "/full") return {StaticKind::Redirect, "/full/"};
  constexpr std::string_view v = "/v/";
  if (startsWith(path, v)) {
    const std::string_view rest = path.substr(v.size());
    const std::size_t slash = rest.find('/');
    // another build's file (a page cached from before an update): 404, never this build's bytes under its name
    if (slash == std::string_view::npos || rest.substr(0, slash) != build || !validBuild(build)) return {};
    const std::string_view rel = rest.substr(slash + 1);
    if (!staticAllowed(rel)) return {};
    return {StaticKind::File, std::string(rel)};
  }
  return {};
}

bool staticAllowed(std::string_view rel) {
  if (rel.empty() || rel.size() > 256) return false;
  std::size_t start = 0, segs = 0;
  for (;;) {
    const std::size_t end = rel.find('/', start);
    const std::size_t len = end == std::string_view::npos ? std::string_view::npos : end - start;
    const std::string_view seg = rel.substr(start, len);
    if (seg.empty() || seg[0] == '.') return false;  // `//`, `..`, `.`, dotfiles
    for (char c : seg) {
      if (!segChar(c)) return false;
    }
    ++segs;
    if (end == std::string_view::npos) break;
    start = end + 1;
  }
  if (staticMime(rel).empty() || segs > 12) return false;
  const std::string lc = lower(rel);  // round 5 S5-3: js/Engine/… is js/engine/… on APFS
  for (std::string_view d : kDenied) {
    if (startsWith(lc, d)) return false;
  }
  if (segs == 1) return startsWith(lc, "styles") && lower(extOf(rel)) == "css";  // the app's root stylesheets
  if (startsWith(lc, "remote/")) return startsWith(lc, "remote/full/");  // not the basic page or the detector
  for (std::string_view f : kFolders) {
    if (startsWith(lc, f)) return true;
  }
  return false;
}

std::string_view staticMime(std::string_view rel) {
  const std::string e = lower(extOf(rel));
  if (e == "js") return "text/javascript; charset=utf-8";
  if (e == "css") return "text/css; charset=utf-8";
  if (e == "woff2") return "font/woff2";
  if (e == "svg") return "image/svg+xml";
  if (e == "png") return "image/png";
  return {};
}

std::string staticHead(int code, std::string_view type, std::uint64_t length, std::string_view cache,
                       std::string_view extra, bool keepAlive) {
  std::string r = "HTTP/1.1 " + std::to_string(code) + " " + httpReason(code) + "\r\n";
  if (!type.empty()) r += "Content-Type: " + std::string(type) + "\r\n";
  r += "Content-Length: " + std::to_string(length) + "\r\n";
  r += "Cache-Control: " + std::string(cache) + "\r\n";
  r += "X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nX-Frame-Options: DENY\r\n";
  r += keepAlive ? "Connection: keep-alive\r\nKeep-Alive: timeout=5\r\n" : "Connection: close\r\n";
  r.append(extra.data(), extra.size());
  r += "\r\n";
  return r;
}

std::string fullPageCsp(std::string_view host) {
  // §4.10: modules and styles from this host only (views set inline styles), fonts and images from here, the
  // WebSocket to this host, nothing framed or posted elsewhere
  return "Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
         "font-src 'self'; img-src 'self' data: blob:; connect-src 'self' ws://" + std::string(host)
         + "; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\r\n";
}

bool StaticFiles::setRoot(const std::string &dir) {
  root_.clear();
  if (dir.empty()) return true;
  std::string r = realOf(dir);
  struct stat st {};
  if (r.empty() || ::stat(r.c_str(), &st) != 0 || !S_ISDIR(st.st_mode)) return false;
  while (r.size() > 1 && r.back() == '/') r.pop_back();
  root_ = r;
  return true;
}

std::optional<StaticFiles::Opened> StaticFiles::openReal(std::string_view rel, bool page) const {
  if (root_.empty()) return std::nullopt;
  const bool ok = page ? (rel == kDetectorRel || rel == kFullIndexRel) : staticAllowed(rel);
  if (!ok) return std::nullopt;
  const std::string real = realOf(root_ + "/" + std::string(rel));
  // containment: inside the root's realpath, and the resolved path is itself one the route may serve (a symlink
  // from js/views/ into js/engine/, or out of the bundle, is refused)
  if (real.size() <= root_.size() + 1 || real.compare(0, root_.size(), root_) != 0 || real[root_.size()] != '/') {
    return std::nullopt;
  }
  const std::string_view realRel = std::string_view(real).substr(root_.size() + 1);
  // round 5 S5-3: the resolved path must be the request's, byte for byte: no case variant on a case-insensitive
  // volume (APFS: js/Engine/x.js opens js/engine/x.js) and no symlink at all, so the allowlist is checked on the
  // name that was actually opened
  if (realRel != rel || !(page || staticAllowed(realRel)) || !exactOnDisk(root_, rel)) return std::nullopt;
  const int fd = ::open(real.c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
  if (fd < 0) return std::nullopt;
  struct stat st {};
  if (::fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size < 0
      || static_cast<std::uint64_t>(st.st_size) > kStaticMaxFile) {
    ::close(fd);
    return std::nullopt;
  }
  return Opened{fd, static_cast<std::uint64_t>(st.st_size)};
}

std::optional<StaticFiles::Opened> StaticFiles::open(std::string_view rel) const { return openReal(rel, false); }

std::optional<std::string> StaticFiles::readPage(std::string_view rel) const {
  const auto o = openReal(rel, true);
  if (!o) return std::nullopt;
  std::optional<std::string> out;
  if (o->size <= kStaticMaxPage) {
    std::string s(static_cast<std::size_t>(o->size), '\0');
    std::size_t got = 0;
    while (got < s.size()) {
      const ssize_t n = ::read(o->fd, s.data() + got, s.size() - got);
      if (n <= 0) break;
      got += static_cast<std::size_t>(n);
    }
    if (got == s.size()) out = std::move(s);
  }
  ::close(o->fd);
  return out;
}

}  // namespace rig::hostkit::remote
