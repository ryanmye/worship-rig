// The full remote's static route (D49; native/docs/lanes/REMOTE-FULL.md §4.10, §4.12, §9 step 4): which page or file
// a GET names, the allowlist of the app's folders and extensions it may serve, realpath containment, MIME types and
// cache headers. No sockets: remote_server.cpp moves the bytes (streaming, keep-alive) and keeps the v1 Host / Origin
// / limit rules; everything here is tested on plain values and a temporary tree (test_remote_static.cpp).
// Off unless the server has a static root and bus v2 is on: then `/` is the browser detector, `/basic/` the D34
// page, `/full/` the full page and `/v/<build>/<path>` a file of the app's bundle (app/ in the repo).
#pragma once
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>

namespace rig::hostkit::remote {

enum class StaticKind {
  None,       // not a static route (the API, /ws, favicon…), or a /v/ path of another build: 404 there
  Detector,   // `/`, `/index.html`: app/remote/detect.html (ES5: full page or basic page, §4.12)
  Basic,      // `/basic/`, `/basic/index.html`: the D34 page the server already holds (setPage)
  FullIndex,  // `/full/`, `/full/index.html`: app/remote/full/index.html with the build put in
  File,       // `/v/<build>/<rel>`: a file of the bundle (rel), cached for a year
  Redirect,   // `/basic`, `/full`: 301 to the same with a slash (the fragment stays with the browser)
};

struct StaticTarget {
  StaticKind kind = StaticKind::None;
  std::string rel;  // File: the app-relative path; Redirect: the Location
};

/** The detector and the full page's index (app-relative). */
inline constexpr std::string_view kDetectorRel = "remote/detect.html";
inline constexpr std::string_view kFullIndexRel = "remote/full/index.html";
/** What FullIndex replaces with the build in the index (every occurrence). */
inline constexpr std::string_view kBuildMark = "%RIG_BUILD%";
/** The largest file the route serves (the biggest today is controller.js, ~235 KB; fonts ~100 KB). */
inline constexpr std::uint64_t kStaticMaxFile = 8u * 1024 * 1024;
/** The largest page (detector, full index) read whole into memory. */
inline constexpr std::size_t kStaticMaxPage = 64 * 1024;

/** A build id for `/v/<build>/`: 1–32 of [A-Za-z0-9._-], not starting with '.'. */
bool validBuild(std::string_view build);

/** Which page or file `path` (the request target before '?', not decoded) names; `build` is the current one. */
StaticTarget staticRoute(std::string_view path, std::string_view build);

/**
 * REMOTE-FULL §4.10: an app-relative path the route may serve as a file (folders, denials and extensions matched
 * without regard to ASCII case: round 5 S5-3). Segments of [A-Za-z0-9_-] and '.', none empty, none starting with
 * '.' (no `..`, no dotfiles); ≤ 256 characters; extension js, css, woff2, svg or png; under
 * js/, themes/, fonts/, assets/, icons/ or remote/full/, or a root `styles*.css`; never samples/, js/engine/,
 * js/worklets/, js/engine-bridge/, js/native-shell/ or js/native-mini/ (the engine and the Mac's glue stay home).
 */
bool staticAllowed(std::string_view rel);

/** The Content-Type for an allowed path (by extension), or "" for anything else. */
std::string_view staticMime(std::string_view rel);

/**
 * A response head for the static route: the security headers every reply carries (nosniff, no referrer, no
 * framing), `cache` as Cache-Control, Content-Length `length`, keep-alive or close, then `extra` header lines.
 */
std::string staticHead(int code, std::string_view type, std::uint64_t length, std::string_view cache,
                       std::string_view extra, bool keepAlive);

/**
 * Round 5 N5-1: the CSP every served file carries (an SVG opened as a document runs no script, loads nothing and is
 * sandboxed away from the origin that holds the token; ignored for module scripts, styles and fonts).
 */
inline constexpr std::string_view kFileCsp =
    "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox\r\n";

/** The CSP of the full page (§4.10); `host` is the request's (allowed) Host header. */
std::string fullPageCsp(std::string_view host);

/** The bundle's files: a root folder resolved once, then realpath containment per request. Not thread-safe. */
class StaticFiles {
 public:
  /** The bundle's app/ folder; false (and off) when it is no folder. Empty = off. */
  bool setRoot(const std::string &dir);
  bool on() const { return !root_.empty(); }
  const std::string &root() const { return root_; }

  struct Opened {
    int fd = -1;  // O_RDONLY | O_CLOEXEC; the caller closes it
    std::uint64_t size = 0;
  };
  /**
   * Open an allowed file (staticAllowed): its realpath must lie inside the root's and, relative to it, be the
   * request's path byte for byte (round 5 S5-3: no symlinks, no case variants on APFS); a regular file ≤
   * kStaticMaxFile. nullopt when any of that fails (the server answers 404 and says nothing more).
   */
  std::optional<Opened> open(std::string_view rel) const;
  /** The detector or the full index (kDetectorRel / kFullIndexRel only), whole, ≤ kStaticMaxPage. */
  std::optional<std::string> readPage(std::string_view rel) const;

 private:
  std::optional<Opened> openReal(std::string_view rel, bool page) const;
  std::string root_;  // realpath, no trailing slash
};

}  // namespace rig::hostkit::remote
