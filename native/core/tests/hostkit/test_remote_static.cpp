// The full remote's static route (D49; REMOTE-FULL §4.10, §4.12, §6, §9 step 4): routes, the allowlist, realpath
// containment (`..`, dotfiles, symlinks into the engine or out of the bundle), MIME and cache headers on plain values
// and a temporary tree; then the real server over loopback: off unless v2 and a root are both set (with v2 off `/` is
// the basic page exactly as before), the detector at `/`, `/basic/`, `/full/` with the build put in, `/v/<build>/…`,
// HEAD, no Range, streaming past 256 KB, keep-alive, Host / Origin, the 24 / 6 caps and the static budget.
#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <unistd.h>

#include <chrono>
#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <random>
#include <string>
#include <thread>
#include <vector>

#include "doctest.h"
#include "remote_server.h"
#include "remote_static.h"
#include "rig/rig_hostkit.h"
#include "rig/rig_remote.h"

using namespace rig::hostkit::remote;

namespace {

std::int64_t msNow() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now().time_since_epoch())
      .count();
}

/** A temporary bundle: app/ with the pages, a few files, the engine, a dotfile, a big file and symlinks. */
struct Tree {
  std::string base, app;
  std::string big;  // the bytes of app/js/big.js
  bool caseInsensitive = false;  // the volume folds case (macOS APFS default)
  Tree() {
    char tmpl[] = "/tmp/rig-static-XXXXXX";
    const char *d = mkdtemp(tmpl);
    REQUIRE(d != nullptr);
    base = d;
    app = base + "/app";
    for (const char *sub : {"", "/remote", "/remote/full", "/js", "/js/views", "/js/engine", "/js/native-shell",
                            "/samples", "/themes", "/themes/sanctuary", "/fonts", "/dir.js", "/icons"}) {
      REQUIRE(mkdir((app + sub).c_str(), 0755) == 0);
    }
    write("remote/detect.html", "<!doctype html><script>/*detector*/</script>");
    write("remote/full/index.html",
          "<script type=\"module\" src=\"/v/%RIG_BUILD%/remote/full/main.js\"></script>"
          "<link rel=\"stylesheet\" href=\"/v/%RIG_BUILD%/remote/full/remote.css\">");
    write("remote/full/main.js", "export const x = 1;\n");
    write("remote/full/remote.css", "body{}\n");
    write("remote/index.html", "basic page file");
    write("js/store.js", "export const store = 1;\n");
    write("js/views/a.js", "export default 2;\n");
    write("js/engine/engine.js", "secret engine\n");
    write("js/native-shell/40-bus.js", "glue\n");
    write("js/.hidden.js", "dot\n");
    write("js/notes.md", "md\n");
    write("js/data.json", "{}\n");
    write("samples/piano.png", "png\n");
    write("styles.css", "a{}\n");
    write("styles-v6.css", "b{}\n");
    write("mini.css", "c{}\n");
    write("index.html", "the Mac's main page\n");
    write("themes/sanctuary/theme.css", "t{}\n");
    write("fonts/Rubik-var.woff2", std::string("wOF2\0\1", 6));
    write("icons/icon.svg", "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>");
    big.reserve(600 * 1024);
    for (std::size_t i = 0; i < 600 * 1024; ++i) big += static_cast<char>('a' + (i * 7 + i / 977) % 26);
    write("js/big.js", big);
    write("../outside.js", "outside the bundle\n");
    // symlinks: into the engine, out of the bundle, a symlinked page, and an allowed one inside (followed)
    REQUIRE(symlink((app + "/js/engine/engine.js").c_str(), (app + "/js/views/sneaky.js").c_str()) == 0);
    REQUIRE(symlink((base + "/outside.js").c_str(), (app + "/js/out.js").c_str()) == 0);
    REQUIRE(symlink((app + "/js/store.js").c_str(), (app + "/js/views/alias.js").c_str()) == 0);
    REQUIRE(symlink((app + "/js/engine").c_str(), (app + "/js/views/eng").c_str()) == 0);
    // round 5 S5-3: what APFS does to a case variant, played with a symlink: JS/ resolves to js/. On a
    // case-insensitive volume (the Mac's /tmp) JS already is js/ and the symlink can't be made: the same test then
    // runs against the real thing
    if (symlink((app + "/js").c_str(), (app + "/JS").c_str()) != 0) caseInsensitive = true;
  }
  ~Tree() {
    const std::string cmd = "rm -rf '" + base + "'";
    [[maybe_unused]] int rc = std::system(cmd.c_str());
  }
  void write(const std::string &rel, const std::string &bytes) const {
    std::ofstream f(app + "/" + rel, std::ios::binary);
    f << bytes;
  }
};

std::string readFd(int fd) {
  std::string s;
  char buf[4096];
  for (;;) {
    const ssize_t n = ::read(fd, buf, sizeof buf);
    if (n <= 0) break;
    s.append(buf, static_cast<std::size_t>(n));
  }
  ::close(fd);
  return s;
}

/**
 * Whether this machine can bind `ip` (another loopback address than 127.0.0.1). Linux has all of 127/8 on lo;
 * macOS's lo0 has only 127.0.0.1 (bind fails EADDRNOTAVAIL), so the parts of a test that need a second address are
 * skipped there with a MESSAGE, and Linux keeps the full coverage.
 */
bool extraLoopback(const char *ip) {
  const int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (fd < 0) return false;
  sockaddr_in s{};
  s.sin_family = AF_INET;
  inet_pton(AF_INET, ip, &s.sin_addr);
  const bool ok = bind(fd, reinterpret_cast<sockaddr *>(&s), sizeof s) == 0;
  const int err = errno;
  ::close(fd);
  if (!ok) MESSAGE("no " << ip << " on this machine (bind: " << std::strerror(err) << "): that part is skipped");
  return ok;
}

int dialLoop(std::uint16_t port, const char *from = nullptr, int rcvbuf = 0) {
  const int fd = socket(AF_INET, SOCK_STREAM, 0);
  if (rcvbuf) setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &rcvbuf, sizeof rcvbuf);  // before connect: the window follows
  if (from) {
    sockaddr_in s{};
    s.sin_family = AF_INET;
    inet_pton(AF_INET, from, &s.sin_addr);
    REQUIRE(bind(fd, reinterpret_cast<sockaddr *>(&s), sizeof s) == 0);
  }
  sockaddr_in a{};
  a.sin_family = AF_INET;
  a.sin_port = htons(port);
  a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  REQUIRE(connect(fd, reinterpret_cast<sockaddr *>(&a), sizeof a) == 0);
  return fd;
}

void sendAll(int fd, const std::string &s) {
  std::size_t off = 0;
  while (off < s.size()) {
    const ssize_t n = send(fd, s.data() + off, s.size() - off, MSG_NOSIGNAL);
    if (n <= 0) return;
    off += static_cast<std::size_t>(n);
  }
}

/** Read until the peer closes or `ms` pass. */
std::string readAll(int fd, int ms = 3000) {
  std::string out;
  const std::int64_t end = msNow() + ms;
  char buf[65536];
  while (msNow() < end) {
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 20) <= 0) continue;
    const ssize_t n = recv(fd, buf, sizeof buf, 0);
    if (n <= 0) break;
    out.append(buf, static_cast<std::size_t>(n));
  }
  return out;
}

/** One response on a kept-alive socket: its head, then exactly Content-Length bytes (HEAD: none). */
std::string readResponse(int fd, bool head = false, int ms = 3000) {
  std::string out;
  const std::int64_t end = msNow() + ms;
  char buf[65536];
  std::size_t want = std::string::npos;
  while (msNow() < end) {
    const auto h = out.find("\r\n\r\n");
    if (h != std::string::npos && want == std::string::npos) {
      const auto cl = out.find("Content-Length: ");
      want = h + 4 + (head || cl == std::string::npos || cl > h ? 0 : std::stoull(out.substr(cl + 16)));
    }
    if (want != std::string::npos && out.size() >= want) break;
    pollfd p{fd, POLLIN, 0};
    if (poll(&p, 1, 20) <= 0) continue;
    const ssize_t n = recv(fd, buf, sizeof buf, 0);
    if (n <= 0) break;
    out.append(buf, static_cast<std::size_t>(n));
  }
  return out;
}

int status(const std::string &r) { return r.size() > 12 ? std::stoi(r.substr(9, 3)) : 0; }
std::string bodyOf(const std::string &r) {
  const auto i = r.find("\r\n\r\n");
  return i == std::string::npos ? "" : r.substr(i + 4);
}
bool has(const std::string &r, const std::string &s) { return r.find(s) != std::string::npos; }

std::string getReq(const std::string &path, const std::string &extra = "", const std::string &method = "GET",
                   const std::string &ver = "HTTP/1.1") {
  return method + " " + path + " " + ver + "\r\nHost: 127.0.0.1:8450\r\n" + extra + "\r\n";
}
/** A one-shot request that asks the server to close. */
std::string get1(std::uint16_t port, const std::string &path, const std::string &extra = "",
                 const std::string &method = "GET") {
  const int fd = dialLoop(port);
  sendAll(fd, getReq(path, "Connection: close\r\n" + extra, method));
  std::string r = readAll(fd);
  close(fd);
  return r;
}

struct Fixture {
  Server server{ServerHooks{}};
  Fixture(const Tree &t, bool v2, bool withStatic, const std::string &build = "b1") {
    server.setPage("<!doctype html><p>the basic page</p>");
    REQUIRE(server.setV2Enabled(v2));
    if (withStatic) REQUIRE(server.setStaticRoot(t.app, build));
    StartOptions o;
    o.bind = "127.0.0.1";
    o.anyPort = true;
    std::string err;
    REQUIRE(server.start(o, &err));
  }
  std::uint16_t port() { return server.port(); }
};

}  // namespace

TEST_SUITE("hostkit-remote-static") {
  TEST_CASE("routes: the detector, /basic/, /full/, /v/<build>/…; redirects; other builds and paths are not static") {
    CHECK(staticRoute("/", "b1").kind == StaticKind::Detector);
    CHECK(staticRoute("/index.html", "b1").kind == StaticKind::Detector);
    CHECK(staticRoute("/basic/", "b1").kind == StaticKind::Basic);
    CHECK(staticRoute("/basic/index.html", "b1").kind == StaticKind::Basic);
    CHECK(staticRoute("/full/", "b1").kind == StaticKind::FullIndex);
    CHECK(staticRoute("/full/index.html", "b1").kind == StaticKind::FullIndex);
    const StaticTarget r = staticRoute("/full", "b1");
    CHECK(r.kind == StaticKind::Redirect);
    CHECK(r.rel == "/full/");
    CHECK(staticRoute("/basic", "b1").rel == "/basic/");
    const StaticTarget f = staticRoute("/v/b1/js/store.js", "b1");
    CHECK(f.kind == StaticKind::File);
    CHECK(f.rel == "js/store.js");
    CHECK(staticRoute("/v/b0/js/store.js", "b1").kind == StaticKind::None);  // another build: 404, never these bytes
    CHECK(staticRoute("/v/b1/js/engine/engine.js", "b1").kind == StaticKind::None);
    CHECK(staticRoute("/v/b1", "b1").kind == StaticKind::None);
    CHECK(staticRoute("/v/b1/", "b1").kind == StaticKind::None);
    for (const char *p : {"/ws", "/api/pair", "/api/state", "/api/cmd", "/favicon.ico", "/js/store.js", "/full/x.js",
                          "/basic/x", "//", "/v//js/store.js"}) {
      CHECK_MESSAGE(staticRoute(p, "b1").kind == StaticKind::None, p);
    }
    CHECK(validBuild("2.1.0-b17"));
    CHECK(validBuild("dev"));
    for (const char *b : {"", ".x", "a/b", "a b", "a%2e", "012345678901234567890123456789012"}) {
      CHECK_MESSAGE(!validBuild(b), b);
    }
  }

  TEST_CASE("the allowlist: folders and extensions; never the engine, worklets, bridge, native glue or samples") {
    for (const char *ok : {"js/store.js", "js/views/v6/perform.js", "js/shared/remote-ops.js", "remote/full/main.js",
                           "remote/full/remote.css", "themes/sanctuary-v2/theme.css", "themes/ember/grain.png",
                           "fonts/Rubik-var.woff2", "assets/mark.svg", "icons/icon.svg", "styles.css",
                           "styles-v6-edit.css", "js/controller.js", "js/presets.js", "js/remote-host.js"}) {
      CHECK_MESSAGE(staticAllowed(ok), ok);
    }
    for (const char *no : {"", "js", "js/", "/js/store.js", "js//store.js", "js/./store.js", "js/../styles.css",
                           "../app/js/store.js", "js/.hidden.js", ".git/config", "js/engine/engine.js",
                           "js/worklets/x.js", "js/engine-bridge/bridge-engine.js", "js/native-shell/40-bus.js",
                           "js/native-mini/mini.js", "samples/manifest.json", "samples/piano.png",
                           "js/engine/gain-trims.json", "js/views/edit/CONTRACT.md", "index.html", "mini.html",
                           "mini.css", "remote/index.html", "remote/detect.html", "remote/full/index.html",
                           "remote/basic/index.html", "fonts/OFL-Rubik.txt", "js/data.json", "package.json",
                           "js/store.js%00", "js/store%2ejs", "js\\store.js", "js/store.js?x", "js/st ore.js",
                           "themes/README.md", "js/x.mjs", "other/a.js",
                           // round 5 S5-3: case variants of the denied folders (APFS would open them)
                           "js/Engine/engine.js", "JS/ENGINE/x.js", "js/Native-Shell/40-bus.js",
                           "js/WORKLETS/x.js", "js/Engine-Bridge/b.js", "js/native-MINI/m.js", "Samples/p.png",
                           "Remote/index.html", "REMOTE/basic/x.js", "Styles.html"}) {
      CHECK_MESSAGE(!staticAllowed(no), no);
    }
    // the allowlist itself ignores case too (the open then insists on the exact name: see the files case)
    CHECK(staticAllowed("JS/store.js"));
    CHECK(staticAllowed("js/store.JS"));
    CHECK(staticMime("a.SVG") == "image/svg+xml");
    CHECK(!staticAllowed(std::string(300, 'a') + ".js"));
    CHECK(staticMime("js/a.js") == "text/javascript; charset=utf-8");
    CHECK(staticMime("a.css") == "text/css; charset=utf-8");
    CHECK(staticMime("fonts/a.woff2") == "font/woff2");
    CHECK(staticMime("a.svg") == "image/svg+xml");
    CHECK(staticMime("a.png") == "image/png");
    CHECK(staticMime("a.html").empty());
    CHECK(staticMime("js.d/a").empty());
  }

  TEST_CASE("fuzz-style: random targets never crash and never name a file outside the allowlist") {
    std::mt19937 rng(1234);
    const std::string alphabet = "abjs./_-%v0123\\~:A";
    for (int i = 0; i < 20000; ++i) {
      std::string p = "/v/b1/";
      const int n = static_cast<int>(rng() % 40);
      for (int k = 0; k < n; ++k) p += alphabet[rng() % alphabet.size()];
      const StaticTarget t = staticRoute(p, "b1");
      if (t.kind == StaticKind::File) {
        CHECK(staticAllowed(t.rel));
        CHECK(t.rel.find("..") == std::string::npos);
        CHECK(t.rel.find("/.") == std::string::npos);
      }
    }
  }

  TEST_CASE("head: security headers, keep-alive or close, the cache line; the full page's CSP") {
    const std::string h = staticHead(200, "text/css; charset=utf-8", 42, "no-cache", "X-A: 1\r\n", true);
    CHECK(h.rfind("HTTP/1.1 200 OK\r\n", 0) == 0);
    CHECK(has(h, "Content-Length: 42\r\n"));
    CHECK(has(h, "Cache-Control: no-cache\r\n"));
    CHECK(has(h, "X-Content-Type-Options: nosniff\r\n"));
    CHECK(has(h, "X-Frame-Options: DENY\r\n"));
    CHECK(has(h, "Connection: keep-alive\r\n"));
    CHECK(has(h, "X-A: 1\r\n"));
    CHECK(h.size() >= 4);
    CHECK(h.substr(h.size() - 4) == "\r\n\r\n");
    CHECK(has(staticHead(404, "", 0, "no-store", {}, false), "Connection: close\r\n"));
    CHECK(has(staticHead(301, "", 0, "no-store", {}, false), "301 Moved Permanently"));
    const std::string csp = fullPageCsp("192.168.1.20:8450");
    CHECK(has(csp, "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; "
                   "img-src 'self' data: blob:; connect-src 'self' ws://192.168.1.20:8450; base-uri 'none'; "
                   "form-action 'none'; frame-ancestors 'none'"));
  }

  TEST_CASE("files: realpath containment; symlinks into the engine or out of the bundle refused; regular files only") {
    Tree t;
    StaticFiles s;
    CHECK(!s.on());
    CHECK(!s.open("js/store.js"));
    CHECK(!s.setRoot(t.app + "/nope"));
    CHECK(!s.setRoot(t.app + "/styles.css"));  // a file, not a folder
    REQUIRE(s.setRoot(t.app + "/"));
    CHECK(s.on());
    auto o = s.open("js/store.js");
    REQUIRE(o);
    CHECK(o->size == 24);
    CHECK(readFd(o->fd) == "export const store = 1;\n");
    // round 5 S5-3: the opened name must be the requested one byte for byte: no symlink (even to an allowed file
    // inside) and no case variant (on APFS JS/store.js would open js/store.js; here it does not exist at all)
    CHECK(!s.open("js/views/alias.js"));
    CHECK(!s.open("JS/store.js"));
    CHECK(!s.open("js/STORE.js"));
    CHECK(!s.open("js/views/sneaky.js"));      // → js/engine/engine.js
    CHECK(!s.open("js/views/eng/engine.js"));  // a folder symlink into the engine
    CHECK(!s.open("js/out.js"));               // → outside the bundle
    CHECK(!s.open("js/engine/engine.js"));
    CHECK(!s.open("js/.hidden.js"));
    CHECK(!s.open("dir.js"));        // not allowed (a root .js), and a folder anyway
    CHECK(!s.open("js/missing.js"));
    CHECK(!s.open("js/notes.md"));
    CHECK(!s.open("samples/piano.png"));
    CHECK(!s.open("remote/full/index.html"));  // pages only through readPage
    // a file past kStaticMaxFile (sparse: nothing is written)
    {
      const int fd = ::open((t.app + "/js/huge.js").c_str(), O_WRONLY | O_CREAT, 0644);
      REQUIRE(fd >= 0);
      REQUIRE(ftruncate(fd, static_cast<off_t>(kStaticMaxFile + 1)) == 0);
      ::close(fd);
    }
    CHECK(!s.open("js/huge.js"));
    const auto d = s.readPage(kDetectorRel);
    REQUIRE(d);
    CHECK(*d == "<!doctype html><script>/*detector*/</script>");
    CHECK(s.readPage(kFullIndexRel));
    CHECK(!s.readPage("remote/index.html"));
    CHECK(!s.readPage("js/store.js"));
    // a page that is a symlink elsewhere is refused (its realpath is not the page's path)
    REQUIRE(::unlink((t.app + "/remote/detect.html").c_str()) == 0);
    REQUIRE(symlink((t.app + "/index.html").c_str(), (t.app + "/remote/detect.html").c_str()) == 0);
    CHECK(!s.readPage(kDetectorRel));
    s.setRoot({});
    CHECK(!s.on());
  }
}

TEST_SUITE("hostkit-remote-static-server") {
  TEST_CASE("off: v2 off (root or not) or no root, `/` is the basic page exactly as before; nothing else is served") {
    Tree t;
    for (int mode = 0; mode < 3; ++mode) {
      const bool v2 = mode == 1, withStatic = mode == 0;  // v2 off + a root; v2 on + no root; neither
      Fixture f(t, v2, withStatic);
      CAPTURE(mode);
      CHECK(!f.server.fullOn());
      CHECK(f.server.maxClients() == Server::kMaxClients);
      CHECK(f.server.maxClientsPerIp() == Server::kMaxClientsPerIp);
      const std::string r = get1(f.port(), "/");
      CHECK(status(r) == 200);
      CHECK(bodyOf(r) == "<!doctype html><p>the basic page</p>");
      CHECK(has(r, "Cache-Control: no-store\r\n"));
      CHECK(has(r, "Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline';"));
      for (const char *p : {"/basic/", "/full/", "/full", "/v/b1/js/store.js", "/v/b1/styles.css"}) {
        CHECK_MESSAGE(status(get1(f.port(), p)) == 404, p);
      }
    }
    Fixture f(t, false, false);
    CHECK(!f.server.setStaticRoot(t.app, "b1"));  // running: refused
  }

  TEST_CASE("on: the detector at /, the basic page at /basic/, the full index with its build, files under /v/") {
    Tree t;
    Fixture f(t, true, true, "2.1.0-b7");
    CHECK(f.server.fullOn());
    std::string r = get1(f.port(), "/");
    CHECK(status(r) == 200);
    CHECK(bodyOf(r) == "<!doctype html><script>/*detector*/</script>");
    CHECK(has(r, "Cache-Control: no-store\r\n"));
    CHECK(has(r, "script-src 'unsafe-inline'"));
    CHECK(bodyOf(get1(f.port(), "/index.html")) == "<!doctype html><script>/*detector*/</script>");
    r = get1(f.port(), "/basic/");
    CHECK(status(r) == 200);
    CHECK(bodyOf(r) == "<!doctype html><p>the basic page</p>");
    r = get1(f.port(), "/basic");
    CHECK(status(r) == 301);
    CHECK(has(r, "Location: /basic/\r\n"));
    r = get1(f.port(), "/full");
    CHECK(status(r) == 301);
    CHECK(has(r, "Location: /full/\r\n"));
    r = get1(f.port(), "/full/");
    CHECK(status(r) == 200);
    CHECK(bodyOf(r) == "<script type=\"module\" src=\"/v/2.1.0-b7/remote/full/main.js\"></script>"
                       "<link rel=\"stylesheet\" href=\"/v/2.1.0-b7/remote/full/remote.css\">");
    CHECK(has(r, "Cache-Control: no-cache\r\n"));
    CHECK(has(r, "script-src 'self'; style-src 'self' 'unsafe-inline';"));
    CHECK(has(r, "connect-src 'self' ws://127.0.0.1:8450;"));
    r = get1(f.port(), "/v/2.1.0-b7/js/store.js");
    CHECK(status(r) == 200);
    CHECK(bodyOf(r) == "export const store = 1;\n");
    CHECK(has(r, "Content-Type: text/javascript; charset=utf-8\r\n"));
    CHECK(has(r, "Cache-Control: public, max-age=31536000, immutable\r\n"));
    CHECK(has(r, "X-Content-Type-Options: nosniff\r\n"));
    CHECK(status(get1(f.port(), "/v/2.1.0-b7/styles.css")) == 200);
    CHECK(has(get1(f.port(), "/v/2.1.0-b7/fonts/Rubik-var.woff2"), "Content-Type: font/woff2\r\n"));
    CHECK(has(get1(f.port(), "/v/2.1.0-b7/themes/sanctuary/theme.css"), "text/css"));
    CHECK(bodyOf(get1(f.port(), "/v/2.1.0-b7/js/store.js?cache=1")) == "export const store = 1;\n");
    for (const char *p : {"/v/2.1.0-b6/js/store.js", "/v/2.1.0-b7/js/engine/engine.js", "/v/2.1.0-b7/js/.hidden.js",
                          "/v/2.1.0-b7/js/../styles.css", "/v/2.1.0-b7/js/%2e%2e/styles.css",
                          "/v/2.1.0-b7/js/views/sneaky.js", "/v/2.1.0-b7/js/out.js",
                          "/v/2.1.0-b7/js/native-shell/40-bus.js", "/v/2.1.0-b7/samples/piano.png",
                          "/v/2.1.0-b7/remote/index.html", "/v/2.1.0-b7/remote/full/index.html",
                          "/v/2.1.0-b7/index.html", "/v/2.1.0-b7/mini.css", "/v/2.1.0-b7/js/missing.js",
                          "/js/store.js", "/remote/full/main.js"}) {
      CHECK_MESSAGE(status(get1(f.port(), p)) == 404, p);
    }
    // GET and HEAD only: anything else is the v1 routes' (404 here)
    CHECK(status(get1(f.port(), "/v/2.1.0-b7/js/store.js", "", "POST")) == 404);
    CHECK(status(get1(f.port(), "/v/2.1.0-b7/js/store.js", "", "OPTIONS")) == 405);
    // round 5 N5-1: files carry a CSP that sandboxes them as documents (an SVG with script runs nothing)
    r = get1(f.port(), "/v/2.1.0-b7/icons/icon.svg");
    CHECK(status(r) == 200);
    CHECK(has(r, "Content-Type: image/svg+xml\r\n"));
    CHECK(has(r, "Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox\r\n"));
    CHECK(has(get1(f.port(), "/v/2.1.0-b7/js/store.js"), "sandbox\r\n"));
    // round 5 S5-3: a case variant resolves to another name: 404 (on APFS, JS/store.js would open js/store.js)
    CHECK(status(get1(f.port(), "/v/2.1.0-b7/JS/store.js")) == 404);
    CHECK(status(get1(f.port(), "/v/2.1.0-b7/js/Engine/engine.js")) == 404);
    // HEAD: the length, no body
    r = get1(f.port(), "/v/2.1.0-b7/js/store.js", "", "HEAD");
    CHECK(status(r) == 200);
    CHECK(has(r, "Content-Length: 24\r\n"));
    CHECK(bodyOf(r).empty());
    CHECK(bodyOf(get1(f.port(), "/", "", "HEAD")).empty());
    // no Range: the whole file, 200
    r = get1(f.port(), "/v/2.1.0-b7/js/store.js", "Range: bytes=0-3\r\n");
    CHECK(status(r) == 200);
    CHECK(bodyOf(r) == "export const store = 1;\n");
    // the API is unchanged next to it
    CHECK(status(get1(f.port(), "/favicon.ico")) == 204);
    CHECK(status(get1(f.port(), "/api/state")) == 401);
  }

  TEST_CASE("on: Host (DNS rebinding) and Origin (cross-site) as v1; the detector missing falls back to the basic "
            "page") {
    Tree t;
    Fixture f(t, true, true);
    const auto at = [&](const std::string &raw) {
      const int fd = dialLoop(f.port());
      sendAll(fd, raw);
      std::string r = readAll(fd);
      close(fd);
      return r;
    };
    CHECK(status(at("GET / HTTP/1.1\r\nHost: evil.example:8450\r\nConnection: close\r\n\r\n")) == 403);
    CHECK(status(at("GET /v/b1/js/store.js HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n")) == 403);
    CHECK(status(at("GET /v/b1/js/store.js HTTP/1.1\r\nHost: mac.local:8450\r\nConnection: close\r\n\r\n")) == 200);
    CHECK(status(get1(f.port(), "/v/b1/js/store.js", "Origin: http://evil.example\r\n")) == 403);
    CHECK(status(get1(f.port(), "/v/b1/js/store.js", "Origin: null\r\n")) == 403);
    CHECK(status(get1(f.port(), "/v/b1/js/store.js", "Origin: http://127.0.0.1:8450\r\n")) == 200);
    CHECK(status(get1(f.port(), "/full/", "Origin: http://evil.example\r\n")) == 403);
    REQUIRE(::unlink((t.app + "/remote/detect.html").c_str()) == 0);
    CHECK(bodyOf(get1(f.port(), "/")) == "<!doctype html><p>the basic page</p>");
    REQUIRE(::unlink((t.app + "/remote/full/index.html").c_str()) == 0);
    CHECK(status(get1(f.port(), "/full/")) == 404);
  }

  TEST_CASE("on: a 600 KB file streams whole to a slow reader (past the 256 KB out cap); keep-alive; close") {
    Tree t;
    Fixture f(t, true, true);
    // a reader that waits before reading: the server must hold at most a chunk, not drop it for a full queue
    int fd = dialLoop(f.port(), nullptr, 4096);
    sendAll(fd, getReq("/v/b1/js/big.js"));
    std::this_thread::sleep_for(std::chrono::milliseconds(600));
    std::string r = readResponse(fd, false, 8000);
    CAPTURE(bodyOf(r).size());
    CHECK(status(r) == 200);
    CHECK(has(r, "Content-Length: 614400\r\n"));
    CHECK(has(r, "Connection: keep-alive\r\n"));
    CHECK(bodyOf(r).size() == t.big.size());
    CHECK((bodyOf(r) == t.big));
    // the same socket serves the next requests (a page load is ~150–200 files over a few sockets)
    for (const char *p : {"/v/b1/js/store.js", "/full/", "/v/b1/styles.css", "/v/b1/js/nope.js", "/"}) {
      sendAll(fd, getReq(p));
      r = readResponse(fd);
      CHECK_MESSAGE(status(r) == (std::string(p) == "/v/b1/js/nope.js" ? 404 : 200), p);
      CHECK(has(r, "Connection: keep-alive\r\n"));
    }
    sendAll(fd, getReq("/v/b1/js/store.js", {}, "HEAD"));
    r = readResponse(fd, true);
    CHECK(status(r) == 200);
    CHECK(bodyOf(r).empty());
    // a non-static request on it is v1's: answered, then closed
    sendAll(fd, getReq("/api/state"));
    r = readAll(fd, 2000);
    CHECK(status(r) == 401);
    CHECK(has(r, "Connection: close\r\n"));
    close(fd);
    // Connection: close and HTTP/1.0 close after the reply (a file too)
    fd = dialLoop(f.port());
    sendAll(fd, getReq("/v/b1/js/big.js", "Connection: close\r\n"));
    r = readAll(fd, 5000);  // ends because the server closes
    CHECK((bodyOf(r) == t.big));
    CHECK(has(r, "Connection: close\r\n"));
    close(fd);
    fd = dialLoop(f.port());
    sendAll(fd, getReq("/v/b1/js/store.js", "", "GET", "HTTP/1.0"));
    r = readAll(fd, 2000);
    CHECK(bodyOf(r) == "export const store = 1;\n");
    CHECK(has(r, "Connection: close\r\n"));
    close(fd);
  }

  TEST_CASE("on: an idle kept-alive socket closes after ~5 s; a half-sent next request is answered when complete") {
    Tree t;
    Fixture f(t, true, true);
    const int fd = dialLoop(f.port());
    sendAll(fd, getReq("/v/b1/js/store.js"));
    CHECK(status(readResponse(fd)) == 200);
    const std::string next = getReq("/v/b1/styles.css");
    sendAll(fd, next.substr(0, 10));
    std::this_thread::sleep_for(std::chrono::milliseconds(300));
    sendAll(fd, next.substr(10));
    const std::string r = readResponse(fd);
    CHECK(status(r) == 200);
    CHECK(bodyOf(r) == "a{}\n");
    const std::int64_t t0 = msNow();
    CHECK(readAll(fd, 9000).empty());  // closed by the server, nothing sent
    const std::int64_t took = msNow() - t0;
    CHECK(took >= 4500);
    CHECK(took < 8000);
    close(fd);
  }

  TEST_CASE("on: caps are 24 / 6; idle kept-alive sockets make room, a socket mid-file does not") {
    Tree t;
    Fixture f(t, true, true);
    CHECK(f.server.maxClients() == Server::kMaxClientsFull);
    CHECK(f.server.maxClientsPerIp() == Server::kMaxClientsPerIpFull);
    CHECK(Server::kMaxClientsFull == 24);
    CHECK(Server::kMaxClientsPerIpFull == 6);
    // six kept-alive sockets from one address, each served once and idle now (a second loopback address)
    if (extraLoopback("127.0.0.7")) {
      std::vector<int> fds;
      for (int i = 0; i < 6; ++i) {
        const int fd = dialLoop(f.port(), "127.0.0.7");
        sendAll(fd, getReq("/v/b1/js/store.js"));
        CHECK(status(readResponse(fd)) == 200);
        fds.push_back(fd);
      }
      // a 7th from the same address is served: the oldest idle one made room
      int seventh = dialLoop(f.port(), "127.0.0.7");
      sendAll(seventh, getReq("/v/b1/js/store.js", "Connection: close\r\n"));
      CHECK(status(readAll(seventh, 2000)) == 200);
      close(seventh);
      CHECK(readAll(fds[0], 300).empty());  // evicted (closed, nothing sent)
      for (int fd : fds) close(fd);
      std::this_thread::sleep_for(std::chrono::milliseconds(400));  // reaped
    }
    if (extraLoopback("127.0.0.8")) {
      // six sockets each mid-way through a 6 MB file (past any kernel send buffer: tcp_wmem tops out at 4 MB; tiny
      // receive buffers, nobody reading): none is evicted, so the 7th is refused (closed without a reply), and the
      // first file still arrives whole once it is read
      std::string huge;
      huge.reserve(6u << 20);
      for (std::size_t i = 0; i < (6u << 20); ++i) huge += static_cast<char>('A' + (i * 13 + i / 4093) % 26);
      t.write("js/huge6.js", huge);
      std::vector<int> fds;
      for (int i = 0; i < 6; ++i) {
        const int fd = dialLoop(f.port(), "127.0.0.8", 4096);
        sendAll(fd, getReq("/v/b1/js/huge6.js"));
        fds.push_back(fd);
      }
      std::this_thread::sleep_for(std::chrono::milliseconds(400));
      // round 7: the 7th goes into the control-plane reserve, where a static GET gets 503 Retry-After: 2
      const int seventh = dialLoop(f.port(), "127.0.0.8");
      sendAll(seventh, getReq("/v/b1/js/store.js", "Connection: close\r\n"));
      const std::string r7 = readAll(seventh, 800);
      CHECK(status(r7) == 503);
      CHECK(has(r7, "Retry-After: 2\r\n"));
      close(seventh);
      for (std::size_t i = 1; i < fds.size(); ++i) close(fds[i]);
      const std::string r = readResponse(fds[0], false, 30000);
      CAPTURE(bodyOf(r).size());
      CHECK((bodyOf(r) == huge));
      close(fds[0]);
    }
  }

  TEST_CASE("on: static GETs have their own budget (a page load), the API keeps v1's 30/s") {
    Tree t;
    Fixture f(t, true, true);
    const int fd = dialLoop(f.port());
    int ok = 0;
    for (int i = 0; i < 300; ++i) {  // twice v1's burst of 60 and more, on one socket
      sendAll(fd, getReq("/v/b1/js/store.js"));
      ok += status(readResponse(fd)) == 200 ? 1 : 0;
    }
    CHECK(ok == 300);
    close(fd);
    CHECK(status(get1(f.port(), "/api/state")) == 401);  // not 429: the static GETs did not spend v1's bucket
    // past the static burst (800; switch-on A: it was 400) they are refused 429 like any request
    const int fd2 = dialLoop(f.port());
    int limited = 0;
    for (int i = 0; i < 2400; ++i) {
      sendAll(fd2, getReq("/v/b1/js/store.js"));
      const std::string r = readResponse(fd2);
      if (status(r) == 429) {
        ++limited;
        break;  // a 429 closes the socket (respond)
      }
    }
    CHECK(limited == 1);
    close(fd2);
  }

  TEST_CASE("switch-on A: two cache-less full page loads back to back fit the static budget; a document over it gets "
            "a page that retries, never raw JSON") {
    Tree t;
    Fixture f(t, true, true);
    // a page load with no HTTP cache (Private Browsing; WebKit CI): measured 285 requests (2 documents, 141 warm-up
    // fetches, then 116 scripts, 23 stylesheets and 3 fonts from the module loader); twice, as fast as the server
    // answers, over one kept-alive socket
    const int fd = dialLoop(f.port());
    int ok = 0, limited = 0;
    for (int load = 0; load < 2; ++load) {
      for (int i = 0; i < 285; ++i) {
        sendAll(fd, getReq(i == 0 ? "/full/" : "/v/b1/js/store.js"));
        const int st = status(readResponse(fd));
        ok += st == 200 ? 1 : 0;
        limited += st == 429 ? 1 : 0;
      }
    }
    CHECK(ok == 570);
    CHECK(limited == 0);
    close(fd);
    // spend the rest of the budget, then the document: an HTML page that says so and reloads, with Retry-After
    // (the budget refills 1 a request every ~8 ms: a document right after the drain, tried again if it raced one)
    auto drain = [&] {
      const int fd2 = dialLoop(f.port());
      std::string last;
      for (int i = 0; i < 2400; ++i) {
        sendAll(fd2, getReq("/v/b1/js/store.js"));
        last = readResponse(fd2);
        if (status(last) == 429) break;
      }
      close(fd2);
      return last;
    };
    const std::string file429 = drain();
    CHECK(status(file429) == 429);
    CHECK(file429.find("application/json") != std::string::npos);  // a file keeps the plain 429
    CHECK(file429.find("Retry-After: 1") != std::string::npos);
    for (const char *doc : {"/full/", "/", "/basic/"}) {
      CAPTURE(doc);
      std::string r;
      for (int k = 0; k < 5 && status(r) != 429; ++k) {
        drain();
        r = get1(f.port(), doc);
      }
      CHECK(status(r) == 429);
      CHECK(r.find("Content-Type: text/html") != std::string::npos);
      CHECK(r.find("Retry-After: 2") != std::string::npos);
      CHECK(r.find("<meta http-equiv=\"refresh\" content=\"2\">") != std::string::npos);
      CHECK(r.find("Busy, retrying") != std::string::npos);
      CHECK(r.find("rate-limited") == std::string::npos);
    }
    CHECK(Server::kStaticBurst == 800);
  }

  TEST_CASE("C API: rig_remote_set_static before start only; the route follows v2") {
    Tree t;
    rig_remote *r = rig_remote_create(nullptr, nullptr, nullptr);
    REQUIRE(r);
    CHECK(rig_remote_set_static(r, (t.app + "/missing").c_str(), "b1") == 0);
    CHECK(rig_remote_set_static(r, t.app.c_str(), "bad/build") == 0);
    CHECK(rig_remote_set_static(r, t.app.c_str(), "b1") == 1);
    CHECK(rig_remote_set_static(r, nullptr, nullptr) == 1);  // off again
    CHECK(rig_remote_set_static(r, t.app.c_str(), "b1") == 1);
    CHECK(rig_remote_set_v2(r, 1, nullptr, nullptr) == 1);
    const char page[] = "basic";
    rig_remote_set_page(r, page, sizeof page - 1);
    char *err = nullptr;
    const int port = rig_remote_start(r, 0, &err);
    rig_hostkit_free(err);
    REQUIRE(port > 0);
    CHECK(rig_remote_set_static(r, t.app.c_str(), "b2") == 0);  // running
    CHECK(bodyOf(get1(static_cast<std::uint16_t>(port), "/")) == "<!doctype html><script>/*detector*/</script>");
    CHECK(bodyOf(get1(static_cast<std::uint16_t>(port), "/basic/")) == "basic");
    rig_remote_stop(r);
    rig_remote_destroy(r);
  }
}
