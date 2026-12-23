// rig_hostkit My Pads listing (lane N4): server.js walkPads' rules on small trees made in a temp folder (caps, links,
// depth, dot names, order, non-UTF-8 names), and the round trip the native app depends on: the listing's relative
// paths, handed to the core as drone files with rig_set_paths(e, NULL, dir), play the pad (a generated WAV) offline.
// pads-parity.test.mjs compares whole generated trees against server.js listPads byte for byte.
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include "doctest.h"
#include "js_json.h"
#include "pads.h"
#include "rig/rig_engine.h"
#include "rig/rig_hostkit.h"

using namespace rig::hostkit;

namespace {

struct TempDir {
  std::string path;
  TempDir() {
    char tmpl[] = "/tmp/rig hostkit n4 \xC3\x84-XXXXXX";  // a space and an Ä on purpose
    char *real = ::realpath(::mkdtemp(tmpl), nullptr);
    path = real;
    std::free(real);
  }
  ~TempDir() {
    std::error_code ec;
    std::filesystem::remove_all(std::filesystem::path(std::u8string(path.begin(), path.end())), ec);
    if (ec) MESSAGE("could not remove " << path);
  }
  static void mkdirs(const std::string &dir) {
    for (std::size_t i = 1; i <= dir.size(); ++i) {
      if (i == dir.size() || dir[i] == '/') ::mkdir(dir.substr(0, i).c_str(), 0755);
    }
  }
  std::string file(const std::string &rel, const std::string &body = "x") const {
    const std::string p = path + "/" + rel;
    mkdirs(p.substr(0, p.rfind('/')));
    std::ofstream(p, std::ios::binary) << body;
    return p;
  }
  void dir(const std::string &rel) const { mkdirs(path + "/" + rel); }
  void link(const std::string &target, const std::string &rel) const {
    const std::string p = path + "/" + rel;
    mkdirs(p.substr(0, p.rfind('/')));
    REQUIRE(::symlink(target.c_str(), p.c_str()) == 0);
  }
};

std::string take(char *s) {
  REQUIRE(s != nullptr);
  std::string out(s);
  rig_hostkit_free(s);
  return out;
}

std::string list(const std::string &dir) {
  return take(rig_hostkit_list_pads(dir.c_str()));
}

/** The listing's `path` values, in order. */
std::vector<std::string> rels(const std::string &json) {
  const ParseResult r = jsonParse(json);
  REQUIRE(r.ok);
  REQUIRE(r.value.type == JVal::Arr);
  std::vector<std::string> out;
  for (const JVal &e : r.value.arr) {
    REQUIRE(e.type == JVal::Obj);
    const JVal *p = e.get("path");
    REQUIRE(p != nullptr);
    out.push_back(p->str);
  }
  return out;
}

/** A 16-bit mono PCM WAV of a sine (generated: no sample audio is ever committed). */
std::string wav(double hz, double sec, int rate = 48000) {
  const auto n = static_cast<std::uint32_t>(sec * rate);
  std::string d;
  auto u32 = [&](std::uint32_t v) {
    for (int i = 0; i < 4; ++i) d.push_back(static_cast<char>((v >> (8 * i)) & 0xFF));
  };
  auto u16 = [&](std::uint16_t v) {
    d.push_back(static_cast<char>(v & 0xFF));
    d.push_back(static_cast<char>(v >> 8));
  };
  d += "RIFF";
  u32(36 + n * 2);
  d += "WAVEfmt ";
  u32(16);
  u16(1);
  u16(1);
  u32(static_cast<std::uint32_t>(rate));
  u32(static_cast<std::uint32_t>(rate) * 2);
  u16(2);
  u16(16);
  d += "data";
  u32(n * 2);
  for (std::uint32_t i = 0; i < n; ++i) {
    const double x = 0.5 * std::sin(2 * 3.141592653589793 * hz * i / rate);
    u16(static_cast<std::uint16_t>(static_cast<std::int16_t>(std::lround(x * 32767))));
  }
  return d;
}

/** |Goertzel| of `x` at `hz` (48 kHz), normalised per sample. */
double tone(const std::vector<float> &x, double hz) {
  const double w = 2 * 3.141592653589793 * hz / 48000, c = 2 * std::cos(w);
  double s1 = 0, s2 = 0;
  for (float v : x) {
    const double s = v + c * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return std::sqrt(s1 * s1 + s2 * s2 - c * s1 * s2) / static_cast<double>(x.size());
}

}  // namespace

TEST_SUITE("hostkit-pads") {
  TEST_CASE("server.js's rules: extensions, dot names, numeric order, nested rel paths, name = basename") {
    TempDir t;
    t.file("C.wav");
    t.file("pad 10.MP3");
    t.file("pad 2.m4a");
    t.file("notes.txt");
    t.file(".hidden.wav");
    t.file(".git/x.wav");
    t.file("Minor/Am.flac");
    t.file("Minor/Em.AIF");
    t.file("Minor/Bm.aiff");
    t.file("Minor/F#m.ogg");
    t.file("noext");
    t.file("a.wav.bak");
    t.dir("empty");
    const std::string got = list(t.path);
    CHECK(got ==
          R"([{"name":"C.wav","path":"C.wav"},{"name":"Am.flac","path":"Minor/Am.flac"},)"
          R"({"name":"Bm.aiff","path":"Minor/Bm.aiff"},{"name":"Em.AIF","path":"Minor/Em.AIF"},)"
          R"({"name":"F#m.ogg","path":"Minor/F#m.ogg"},{"name":"pad 2.m4a","path":"pad 2.m4a"},)"
          R"({"name":"pad 10.MP3","path":"pad 10.MP3"}])");
    CHECK(isPadFile("x.WaV"));
    CHECK_FALSE(isPadFile("x.wave"));
    CHECK_FALSE(isPadFile("wav"));
  }

  TEST_CASE("missing / not a folder / no folder") {
    TempDir t;
    CHECK(list(t.path + "/nope") == R"({"error":"missing"})");
    CHECK(list(t.file("f.wav")) == R"({"error":"missing"})");
    CHECK(list("") == "[]");
    CHECK(take(rig_hostkit_list_pads(nullptr)) == "[]");
    CHECK(list(t.path + "/empty-not-made") == R"({"error":"missing"})");
    t.dir("e");
    CHECK(list(t.path + "/e") == "[]");
    // a relative path resolves against the working directory, as path.resolve
    char cwd[4096];
    REQUIRE(::getcwd(cwd, sizeof cwd) != nullptr);
    REQUIRE(::chdir(t.path.c_str()) == 0);
    t.file("rel/D.wav");
    CHECK(list("rel") == R"([{"name":"D.wav","path":"D.wav"}])");
    CHECK(list("./rel/../rel/") == R"([{"name":"D.wav","path":"D.wav"}])");
    REQUIRE(::chdir(cwd) == 0);
  }

  TEST_CASE("depth: files 4 folders down are listed, 5 down are not") {
    TempDir t;
    t.file("a/b/c/d/four.wav");
    t.file("a/b/c/d/e/five.wav");
    t.file("a/b/c/three.wav");
    CHECK(rels(list(t.path)) == std::vector<std::string>{"a/b/c/d/four.wav", "a/b/c/three.wav"});
  }

  TEST_CASE("symlinks: followed inside the folder only, each real folder once, broken and looping ones skipped") {
    TempDir t;
    TempDir out;
    out.file("Outside.wav");
    out.file("odir/X.wav");
    t.file("real/G.wav");
    t.link(t.path + "/real/G.wav", "G link.wav");                // a file link inside: listed (by the link's name)
    t.link(t.path + "/real", "z dir link");                      // the same real folder again: walked once only
    t.link(out.path + "/Outside.wav", "out.wav");                // escapes: skipped
    t.link(out.path + "/odir", "odir");                          // escapes: skipped
    t.link(t.path + "/nothing.wav", "broken.wav");               // dangling: skipped
    t.link(t.path + "/loop", "loop");                            // ELOOP: skipped
    t.link(t.path, "real/up");                                   // the root again: already seen
    t.link("../real/G.wav", "sub/rel link.wav");                 // a relative link inside
    t.file("real/notes.txt");
    t.link(t.path + "/real/notes.txt", "notes.wav");             // a .wav name on a non-audio target: listed (1.x)
    CHECK(rels(list(t.path)) ==
          std::vector<std::string>{"G link.wav", "notes.wav", "real/G.wav", "sub/rel link.wav"});
    // a pad folder that is itself a link: its rel paths stay relative to the link
    out.link(t.path, "pads link");
    CHECK(rels(list(out.path + "/pads link")) == rels(list(t.path)));
  }

  TEST_CASE("caps: at most 2000 files, at most 5000 folders") {
    TempDir t;
    for (int i = 0; i < 2100; ++i) t.file("f/" + std::to_string(i) + ".wav", "");
    const std::vector<std::string> r = rels(list(t.path));
    CHECK(r.size() == kPadsMaxFiles);
    CHECK(r.front() == "f/0.wav");
    CHECK(r.back() == "f/1999.wav");  // numeric order: the first 2000 by number
    TempDir d;
    for (int i = 0; i < 5100; ++i) d.dir("d/" + std::to_string(i));
    d.file("d/4990/early.wav");  // the 4992nd folder visited (root, d, 0..4990): listed
    d.file("d/5050/late.wav");   // past the 5000th: not walked
    d.file("zz.wav");            // after d/ in the root: listed (the cap stops folder walks, not a loop's files)
    CHECK(rels(list(d.path)) == std::vector<std::string>{"d/4990/early.wav", "zz.wav"});
  }

  TEST_CASE("a name that is not UTF-8 lists as Node's readdir decodes it (U+FFFD), where the file system takes one") {
    TempDir t;
    const std::string bad = t.path + "/bad-\xFF\xFE.wav";
    {
      std::ofstream f(bad, std::ios::binary);
      if (!f) {
        // APFS (macOS CI) refuses names that are not valid UTF-8 (EILSEQ): nothing to list there
        MESSAGE("this file system refuses non-UTF-8 names (errno " << errno << "); case skipped");
        return;
      }
      f << "x";
    }
    t.file("C.wav");
    CHECK(list(t.path) ==
          "[{\"name\":\"bad-\xEF\xBF\xBD\xEF\xBF\xBD.wav\",\"path\":\"bad-\xEF\xBF\xBD\xEF\xBF\xBD.wav\"},"
          "{\"name\":\"C.wav\",\"path\":\"C.wav\"}]");
  }
}

TEST_SUITE("hostkit-core") {
  TEST_CASE("round trip: the listing's paths, with rig_set_paths(e, NULL, dir), play a pad file offline") {
    TempDir t;
    t.file("Keys/C pad Ä.wav", wav(1000, 3.0));  // a 1 kHz sine: no synth drone sound is there
    const std::string files = list(t.path);
    REQUIRE(files == R"([{"name":"C pad Ä.wav","path":"Keys/C pad Ä.wav"}])");
    auto render = [&](bool withDir) {
      rig_config cfg;
      rig_config_init(&cfg);
      cfg.mode = RIG_MODE_OFFLINE;
      cfg.sample_rate = 48000;
      const std::string app = std::string(RIG_REPO_DIR) + "/app";
      cfg.app_dir = app.c_str();
      rig_engine *e = rig_create(&cfg, nullptr);
      REQUIRE(e != nullptr);
      auto post = [&](const std::string &m) { rig_post(e, m.data(), m.size()); };
      post(R"({"v":1,"op":"hello","protocol":1,"id":1})");
      post(R"({"v":1,"op":"audio","action":"start","id":2})");
      if (withDir) REQUIRE(rig_set_paths(e, nullptr, t.path.c_str()) == RIG_OK);
      post(R"({"v":1,"op":"drone","files":)" + files + "}");
      post(R"({"v":1,"op":"drone","config":{"mode":"files","fade":0.1}})");
      post(R"({"v":1,"op":"drone","key":{"pc":0,"minor":false}})");
      std::vector<float> L(96000), R(96000), tail;
      for (std::size_t d = 0; d < L.size(); d += 1000) {
        float *q[2] = {L.data() + d, R.data() + d};
        REQUIRE(rig_offline_render(e, q, 2, 1000) == RIG_OK);
      }
      rig_destroy(e);
      tail.assign(L.begin() + 48000, L.end());  // the second second: faded in
      return tone(tail, 1000) / (tone(tail, 1100) + 1e-9);
    };
    const double played = render(true);
    const double unresolved = render(false);  // no pads dir: the relative path opens nothing
    MESSAGE("1 kHz over 1.1 kHz: with the pad folder " << played << ", without " << unresolved);
    CHECK(played > 20);
    CHECK(unresolved < 5);
  }
}
