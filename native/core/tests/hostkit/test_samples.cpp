// rig_hostkit My Samples scanner (lane N2): its rules on small trees made in a temp folder, and the round trip the
// native app depends on: hostkit writes the merged manifest under a path with spaces and non-ASCII, the core reads it
// (rig_config.user_manifest, then rig_set_paths after a rescan) and a `user:` sampler sounds a generated WAV offline.
// Expected texts were produced by server.js (Node 22); samples-parity.test.mjs compares whole generated trees.
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#include "doctest.h"
#include "fs_node.h"
#include "js_json.h"
#include "rig/rig_engine.h"
#include "rig/rig_hostkit.h"
#include "patches.h"  // kUserPacksMax
#include "samples.h"

using namespace rig::hostkit;

namespace {

struct TempDir {
  std::string path;
  TempDir() {
    char tmpl[] = "/tmp/rig hostkit n2 \xC3\x84-XXXXXX";  // a space and an Ä on purpose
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
  std::string file(const std::string &rel, const std::string &body) const {
    const std::string p = path + "/" + rel;
    mkdirs(p.substr(0, p.rfind('/')));
    std::ofstream(p, std::ios::binary) << body;
    return p;
  }
};

std::string take(char *s) {
  REQUIRE(s != nullptr);
  std::string out(s);
  rig_hostkit_free(s);
  return out;
}

std::string q(const std::string &s) {
  std::string o;
  jsonQuote(s, o);
  return o;
}

JVal parse(const std::string &s) {
  const ParseResult r = jsonParse(s);
  REQUIRE(r.ok);
  return r.value;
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

/** An offline engine; its events are kept. */
struct Eng {
  rig_engine *e = nullptr;
  std::vector<std::string> msgs;
  std::string user;
  Eng(const std::string &appDir, const std::string &manifest, std::uint32_t cacheMb = 0) : user(manifest) {
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.mode = RIG_MODE_OFFLINE;
    cfg.sample_rate = 48000;
    cfg.cache_mb = cacheMb;  // HALFMEM: 0 = the desktop profile's 700 MB
    cfg.app_dir = appDir.c_str();
    cfg.user_manifest = user.empty() ? nullptr : user.c_str();
    cfg.on_event = [](void *u, const char *j, size_t n) { static_cast<Eng *>(u)->msgs.emplace_back(j, n); };
    cfg.event_user = this;
    e = rig_create(&cfg, nullptr);
    REQUIRE(e != nullptr);
    post(R"({"v":1,"op":"hello","protocol":1,"id":1})");
    post(R"({"v":1,"op":"audio","action":"start","id":2})");
  }
  ~Eng() { rig_destroy(e); }
  Eng(const Eng &) = delete;
  Eng &operator=(const Eng &) = delete;
  void post(const std::string &m) { rig_post(e, m.data(), m.size()); }
  /** The reply to `get instruments` (reload: re-read the manifest), as text. */
  std::string instruments(bool reload) {
    msgs.clear();
    post(std::string(R"({"v":1,"op":"get","what":"instruments","id":3)") + (reload ? R"(,"reload":true})" : "}"));
    std::string all;
    for (const auto &m : msgs) all += m;
    return all;
  }
  /** Prepare + commit a one-slot patch with sampler `id`; then a note, rendered: the peak of |left|. */
  float play(const std::string &id) {
    msgs.clear();
    post(R"({"v":1,"op":"prepare","id":5,"patch":{"slots":[{"instrument":{"type":"sampler","id":)" + q(id) +
         R"(},"gain":1}]}})");
    long token = -1;
    for (const auto &r : msgs) {
      const auto p = r.find("\"token\":");
      if (p != std::string::npos) token = std::strtol(r.c_str() + p + 8, nullptr, 10);
    }
    REQUIRE(token >= 0);
    post(R"({"v":1,"op":"commit","id":6,"token":)" + std::to_string(token) + R"(,"when":0})");
    post(R"({"v":1,"op":"play","id":7,"e":"on","n":60,"vel":100,"when":0.05})");
    std::vector<float> L(48000), R(48000);
    float *p[2] = {L.data(), R.data()};
    for (std::size_t d = 0; d < L.size(); d += 1000) {
      float *q2[2] = {p[0] + d, p[1] + d};
      REQUIRE(rig_offline_render(e, q2, 2, 1000) == RIG_OK);
    }
    float peak = 0;
    for (float x : L) peak = std::max(peak, std::fabs(x));
    return peak;
  }
  /** Prepare + commit a patch of sampler slots `ids` (no sends); true when committed. */
  void song(const std::vector<std::string> &ids) {
    msgs.clear();
    std::string slots;
    for (const auto &id : ids)
      slots += (slots.empty() ? "" : ",") + std::string(R"({"instrument":{"type":"sampler","id":)") + q(id) +
               R"(},"gain":1,"highNote":127,"sends":{"reverb":0,"delay":0,"chorus":0}})";
    post(R"({"v":1,"op":"prepare","id":5,"patch":{"slots":[)" + slots + "]}}");
    long token = -1;
    for (const auto &r : msgs) {
      const auto p = r.find("\"token\":");
      if (p != std::string::npos) token = std::strtol(r.c_str() + p + 8, nullptr, 10);
    }
    REQUIRE(token >= 0);
    post(R"({"v":1,"op":"commit","id":6,"token":)" + std::to_string(token) + R"(,"when":0})");
  }
  /** The text of every event and reply since the last clear. */
  std::string all() const {
    std::string s;
    for (const auto &m : msgs) s += m;
    return s;
  }
  /** A number from `get stats` (e.g. "capRefused", "decodedMB"); the events so far are kept (the post flushes the
   *  queued ones). */
  double stat(const char *key) {
    post(R"({"v":1,"op":"get","what":"stats","id":8})");
    const std::string s = all(), k = std::string("\"") + key + "\":";
    const auto p = s.rfind(k);
    REQUIRE(p != std::string::npos);
    return std::strtod(s.c_str() + p + k.size(), nullptr);
  }
  /** Sampler `id` alone; `notes` start at 0.05 s + 10 ms apart, vel 80, held; `sec` rendered: L then R. */
  std::vector<float> chord(const std::string &id, const std::vector<int> &notes, double sec) {
    song({id});
    for (std::size_t i = 0; i < notes.size(); ++i)
      post(R"({"v":1,"op":"play","id":7,"e":"on","n":)" + std::to_string(notes[i]) + R"(,"vel":80,"when":)" +
           std::to_string(0.05 + 0.01 * static_cast<double>(i)) + "}");
    const auto n = static_cast<std::size_t>(sec * 48000);
    std::vector<float> L(n), R(n);
    for (std::size_t d = 0; d < n; d += 4800) {
      float *q2[2] = {L.data() + d, R.data() + d};
      REQUIRE(rig_offline_render(e, q2, 2, static_cast<std::uint32_t>(std::min<std::size_t>(4800, n - d))) == RIG_OK);
    }
    L.insert(L.end(), R.begin(), R.end());
    return L;
  }
  /** Prepare + commit sampler `id` alone, hold note 60 from 0.05 s (never released), render `sec`: the left channel. */
  std::vector<float> hold(const std::string &id, double sec) {
    msgs.clear();
    post(R"({"v":1,"op":"prepare","id":5,"patch":{"slots":[{"instrument":{"type":"sampler","id":)" + q(id) +
         R"(},"gain":1,"sends":{"reverb":0,"delay":0,"chorus":0}}]}})");
    long token = -1;
    for (const auto &r : msgs) {
      const auto p = r.find("\"token\":");
      if (p != std::string::npos) token = std::strtol(r.c_str() + p + 8, nullptr, 10);
    }
    REQUIRE(token >= 0);
    post(R"({"v":1,"op":"commit","id":6,"token":)" + std::to_string(token) + R"(,"when":0})");
    post(R"({"v":1,"op":"play","id":7,"e":"on","n":60,"vel":100,"when":0.05})");
    const auto n = static_cast<std::size_t>(sec * 48000);
    std::vector<float> L(n), R(n);
    for (std::size_t d = 0; d < n; d += 4800) {
      float *q2[2] = {L.data() + d, R.data() + d};
      REQUIRE(rig_offline_render(e, q2, 2, static_cast<std::uint32_t>(std::min<std::size_t>(4800, n - d))) == RIG_OK);
    }
    return L;
  }
};

/** HALFMEM: a 32-bit float stereo WAV at `rate` (values off the 16-bit grid, a rate the engine resamples): a decaying
 *  tone with harmonics plus a little deterministic noise, L and R different. Generated, never committed. */
std::string wavF32(double sec, int rate) {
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
  u32(36 + n * 8);
  d += "WAVEfmt ";
  u32(16);
  u16(3);  // WAVE_FORMAT_IEEE_FLOAT
  u16(2);
  u32(static_cast<std::uint32_t>(rate));
  u32(static_cast<std::uint32_t>(rate) * 8);
  u16(8);
  u16(32);
  d += "data";
  u32(n * 8);
  std::uint32_t seed = 12345;
  for (std::uint32_t i = 0; i < n; ++i) {
    const double t = static_cast<double>(i) / rate, w = 2 * 3.141592653589793 * 261.63 * t, env = std::exp(-1.5 * t);
    seed = seed * 1664525u + 1013904223u;
    const double noise = (static_cast<double>(seed >> 8) / 16777216.0 - 0.5) * 0.01;
    const float l = static_cast<float>(env * (0.45 * std::sin(w) + 0.15 * std::sin(3 * w + 0.3)) + noise);
    const float r = static_cast<float>(env * (0.4 * std::sin(w + 0.2) + 0.12 * std::sin(5 * w)) - noise);
    for (float v : {l, r}) {
      std::uint32_t b;
      std::memcpy(&b, &v, 4);
      u32(b);
    }
  }
  return d;
}

/** RMS of `d` over [a, b) seconds at 48 kHz, in dB (-inf for digital silence). */
double rmsDb(const std::vector<float> &d, double a, double b) {
  const auto i0 = static_cast<std::size_t>(a * 48000), i1 = std::min(d.size(), static_cast<std::size_t>(b * 48000));
  double s = 0;
  for (std::size_t i = i0; i < i1; ++i) s += static_cast<double>(d[i]) * d[i];
  const double r = std::sqrt(s / static_cast<double>(std::max<std::size_t>(1, i1 - i0)));
  return r > 0 ? 20 * std::log10(r) : -INFINITY;
}

std::string appDir() {
  return std::string(RIG_REPO_DIR) + "/app";
}

}  // namespace

TEST_SUITE("hostkit-samples") {
  TEST_CASE("a pack with spaces and non-ASCII: absolute paths, the summary, the manifest file") {
    TempDir t;
    const std::string root = t.path + "/My Samples \xC3\x9C";  // Ü
    t.file("My Samples \xC3\x9C/Grand \xC3\xA9 Piano/manifest.json",
           R"({"instruments":[{"id":"grand","name":"Grand","ext":"wav","notes":["C4",60],"dir":"ignored",
               "layers":[{"vel":[0,63],"dir":"soft"},{"vel":[64,127],"dir":"./loud//"},{"files":{"C4":"f/C4 x.wav",
               "60":"f/60.wav","__proto__":"p.wav","D4":"../out.wav"}},{}]},
              {"id":"bare","layers":[{}]}]})");
    const std::string pack = root + "/Grand \xC3\xA9 Piano";
    const std::string mf = t.path + "/state/user-samples.json";
    const JVal sum = parse(take(rig_hostkit_scan_samples(("[" + q(root) + "]").c_str(), mf.c_str())));
    CHECK(sum.get("count")->num == 2);
    CHECK(sum.get("written")->b);
    CHECK(sum.get("manifest")->str == mf);
    std::string s;
    jsonStringify(*sum.get("instruments"), s);
    CHECK(s == R"([{"id":"grand","name":"Grand","pack":"Grand é Piano"},)"
               R"({"id":"bare","name":"bare","pack":"Grand é Piano"}])");
    s.clear();
    jsonStringify(*sum.get("packs"), s);
    CHECK(s == "[{\"slug\":\"Grand \xC3\xA9 Piano\",\"dir\":" + q(pack) + ",\"count\":2}]");

    std::ifstream in(mf, std::ios::binary);
    const std::string file((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    const JVal m = parse(file);
    const JVal &g = m.get("instruments")->arr[0];
    s.clear();
    jsonStringify(g, s);
    // inst.dir is dropped (a layer without its own dir takes it); `files` keeps its JS order (index keys first),
    // "__proto__" and "../" are not kept
    CHECK(s == R"({"id":"grand","name":"Grand","ext":"wav","notes":["C4",60],"layers":[{"vel":[0,63],"dir":)" +
                   q(pack + "/soft") + R"(},{"vel":[64,127],"dir":)" + q(pack + "/loud") +
                   R"(},{"files":{"60":)" + q(pack + "/f/60.wav") + R"(,"C4":)" + q(pack + "/f/C4 x.wav") +
                   R"(}},{"dir":)" + q(pack + "/ignored") + R"(}],"pack":"Grand é Piano"})");
    CHECK(m.get("instruments")->arr[1].get("layers")->arr[0].get("dir")->str == pack + "/bare");
    CHECK(m.get("kind")->str == "user-samples");
  }

  TEST_CASE("server.js's messages: S5 checks, duplicates, links out, bad JSON, no list") {
    TempDir t;
    const std::string a = t.path + "/A", b = t.path + "/B";
    t.file("A/S5/manifest.json",
           R"({"instruments":[{"id":"e","ext":"w/v","layers":[{}]},{"id":"n","notes":["H9"],"layers":[{"dir":"x"},)"
           R"({"dir":"y","notes":["C4"]}]},{"id":"z","layers":[]},{"layers":[{}]},5]})");
    t.file("A/Dup/manifest.json", R"([{"id":"one","layers":[{}]},{"id":"one","layers":[{}]}])");
    t.file("B/Dup/manifest.json", "[]");
    t.file("A/Bad/manifest.json", R"({"instruments":[{"id":"x",}]})");
    t.file("A/NoList/manifest.json", "{}");
    t.file("out/P/manifest.json", "[]");
    REQUIRE(::symlink((t.path + "/out/P").c_str(), (a + "/Link").c_str()) == 0);
    const JVal sum = parse(take(rig_hostkit_scan_samples(("[" + q(a) + "," + q(b) + "]").c_str(), nullptr)));
    std::vector<std::string> errs;
    for (const JVal &e : sum.get("errors")->arr) errs.push_back(e.str);
    const std::vector<std::string> want = {
        a + "/Bad/manifest.json: Expected double-quoted property name in JSON at position 26 (line 1 column 27)",
        "Dup: instrument id \"one\" is already used by another pack; skipped",
        a + "/Link: is a link to a folder outside My Samples (" + t.path +
            "/out/P); skipped. Move the folder here instead.",
        a + "/NoList/manifest.json: no instrument list (expected \"instruments\": [...]); skipped",
        "S5: instrument \"e\": \"ext\"/\"format\" must be a plain file extension such as \"wav\"; skipped",
        "S5: instrument \"n\" layer 1: \"ext\" must be a plain file extension and \"notes\" note names (C4, Db4) or "
        "MIDI numbers; layer skipped",
        "S5: instrument \"z\" has no usable layers; skipped",
        "S5: instrument (no id) has no usable layers; skipped",
        "S5: instrument (no id) has no usable layers; skipped",
        b + "/Dup: a pack named \"Dup\" was already found in an earlier folder; skipped",
    };
    CHECK(errs == want);
    CHECK(sum.get("count")->num == 2);  // one (Dup), n (layer 2)
    CHECK(sum.get("manifest")->type == JVal::Null);
  }

  TEST_CASE("lone surrogates: a name keeps its escape in the route body, the core's file gets U+FFFD") {
    CHECK(coreSafeJson(R"({"a":"x\ud800y","b":"\\ud800","c":"\udfff\u00e9"})") ==
          R"({"a":"x\ufffdy","b":"\\ud800","c":"\ufffd\u00e9"})");
    TempDir t;
    t.file("R/P/manifest.json", R"([{"id":"s","name":"half \udc00","layers":[{}]},{"id":"t","dir":"a\ud800",)"
                                R"("layers":[{}]}])");
    const std::string roots = "[" + q(t.path + "/R") + "]";
    const std::string route = take(rig_hostkit_user_samples_manifest_json(roots.c_str()));
    CHECK(route.find(R"("name":"half \udc00")") != std::string::npos);
    CHECK(route.find(R"("id":"t")") == std::string::npos);  // samples.h: a rel with one is unsafe (server.js throws)
    const std::string mf = t.path + "/m.json";
    take(rig_hostkit_scan_samples(roots.c_str(), mf.c_str()));
    std::ifstream in(mf, std::ios::binary);
    const std::string file((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>());
    CHECK(file == coreSafeJson(route));
    CHECK(file.find(R"("name":"half \ufffd")") != std::string::npos);
  }

  TEST_CASE("the manifest write: a folder that cannot be made is reported, not thrown") {
    TempDir t;
    t.file("plain file", "x");
    std::string err;
    CHECK_FALSE(writeFileAtomic(t.path + "/plain file/sub/m.json", "{}", &err));
    CHECK(err.rfind("mkdir ", 0) == 0);
    CHECK(writeFileAtomic(t.path + "/new dir/deeper/m.json", "{}", &err));
    const JVal sum = parse(take(rig_hostkit_scan_samples("[]", (t.path + "/plain file/m.json").c_str())));
    CHECK_FALSE(sum.get("written")->b);
    CHECK(sum.get("writeError")->str.rfind("open ", 0) == 0);
  }
}

TEST_SUITE("hostkit-core") {
  TEST_CASE("round trip: a manifest under spaces / non-ASCII plays a user: sampler; a rescan adds a pack live") {
    TempDir t;
    // 漢; n2-skeptic: '#' and '%' too (the core joins file paths: it must not read them as a URL)
    const std::string root = t.path + "/Music/Worship Rig/Samples \xE6\xBC\xA2 #1 50%";
    t.file("Music/Worship Rig/Samples \xE6\xBC\xA2 #1 50%/Keys \xC3\x9C/piano soft/C4.wav", wav(261.63, 0.6));
    t.file("Music/Worship Rig/Samples \xE6\xBC\xA2 #1 50%/Keys \xC3\x9C/manifest.json",
           R"({"instruments":[{"id":"keys-\u00fc","name":"Keys \u00dc","ext":"wav","layers":[{"dir":"piano soft",)"
           R"("notes":["C4"]}]}]})");
    const std::string roots = "[" + q(root) + "]";
    const std::string mf = t.path + "/Application Support/Worship Rig Native/user-samples.json";
    const JVal sum = parse(take(rig_hostkit_scan_samples(roots.c_str(), mf.c_str())));
    REQUIRE(sum.get("written")->b);
    REQUIRE(sum.get("count")->num == 1);

    Eng e(appDir(), mf);
    const std::string list = e.instruments(false);
    CHECK(list.find("\"user:keys-\xC3\xBC\"") != std::string::npos);
    // the entry tools/build-engine-api.mjs would write for it (sampler.js normalizeManifest with idPrefix 'user:',
    // group 'My Samples', release 0.15; instruments.js _all), after the last factory sampler, before the synths
    const std::string entry =
        "{\"decodeOpts\":null,\"gainTrimDb\":0,\"group\":\"My Samples\",\"hidden\":false,\"layers\":1,"
        "\"name\":\"Keys \xC3\x9C\",\"params\":[{\"curve\":\"log\",\"default\":0.15,\"key\":\"release\","
        "\"label\":\"Release (\xCF\x84)\",\"max\":1.5,\"min\":0.02,\"unit\":\"s\"},{\"curve\":\"lin\","
        "\"default\":1,\"key\":\"tone\",\"label\":\"Tone\",\"max\":1,\"min\":0,\"unit\":\"lin\"}],"
        "\"range\":[60,60],\"ref\":{\"id\":\"user:keys-\xC3\xBC\",\"type\":\"sampler\"},\"samples\":1}";
    const std::size_t at = list.find(entry);
    if (at == std::string::npos) MESSAGE(list.substr(list.find("\"My Samples\"") - 80, 600));
    CHECK(at != std::string::npos);
    CHECK(list.rfind("\"type\":\"sampler\"", at) < at);
    CHECK(list.find("\"type\":\"sampler\"", at + entry.size()) == std::string::npos);
    CHECK(list.find("\"type\":\"synth\"") > at);
    const float peak = e.play("user:keys-\xC3\xBC");
    MESSAGE("user: sampler peak " << peak);
    CHECK(peak > 0.01f);

    // a second pack after launch: rescan to the same file, rig_set_paths, `get instruments {reload}` (the bridge's
    // reloadManifests): listed and sounding without a restart
    t.file("Music/Worship Rig/Samples \xE6\xBC\xA2 #1 50%/Late Pack/c/C4.wav", wav(523.25, 0.6));
    t.file("Music/Worship Rig/Samples \xE6\xBC\xA2 #1 50%/Late Pack/manifest.json",
           R"([{"id":"late","ext":"wav","layers":[{"dir":"c","notes":[60]}]}])");
    CHECK(e.instruments(false).find("\"user:late\"") == std::string::npos);
    const JVal again = parse(take(rig_hostkit_scan_samples(roots.c_str(), mf.c_str())));
    REQUIRE(again.get("count")->num == 2);
    REQUIRE(rig_set_paths(e.e, mf.c_str(), nullptr) == RIG_OK);
    CHECK(e.instruments(true).find("\"user:late\"") != std::string::npos);
    CHECK(e.play("user:late") > 0.01f);
    CHECK(e.play("user:keys-\xC3\xBC") > 0.01f);
  }

  TEST_CASE("CONVFIX: 900 converted packs are all scanned; past kUserPacksMax one error line says so") {
    TempDir t;
    auto pack = [&](std::size_t i) {
      char slug[16];
      std::snprintf(slug, sizeof slug, "sk-%04zu", i);
      t.file(std::string("S/") + slug + "/manifest.json",
             std::string(R"({"instruments":[{"id":")") + slug + R"(","ext":"m4a","maxSec":30,"layers":[{"vel":[0,127],)"
             R"("dir":"v0-127","notes":["C4"]}]}]})");
    };
    for (std::size_t i = 0; i < 900; ++i) pack(i);
    const std::string roots = "[" + q(t.path + "/S") + "]";
    const std::string mf = t.path + "/m.json";
    const JVal sum = parse(take(rig_hostkit_scan_samples(roots.c_str(), mf.c_str())));
    CHECK(sum.get("count")->num == 900);  // was 500: the scan stopped there without a word
    CHECK(sum.get("errors")->arr.empty());
    CHECK(sum.get("instruments")->arr.back().get("id")->str == "sk-0899");
    Eng e(appDir(), mf);
    const std::string list = e.instruments(false);
    CHECK(list.find(R"("id":"user:sk-0899")") != std::string::npos);
    CHECK(list.find(R"("decodeOpts":{"maxSec":30})") != std::string::npos);

    for (std::size_t i = 900; i < kUserPacksMax + 2; ++i) pack(i);
    const std::string twice = "[" + q(t.path + "/S") + "," + q(t.path + "/S") + "]";
    const JVal over = parse(take(rig_hostkit_scan_samples(twice.c_str(), nullptr)));
    CHECK(over.get("count")->num == static_cast<double>(kUserPacksMax));
    char first[16];
    std::snprintf(first, sizeof first, "sk-%04zu", kUserPacksMax);
    REQUIRE(over.get("errors")->arr.size() == 1);  // once, although a second root follows
    const std::string line = t.path + "/S/" + first + ": more than " + std::to_string(kUserPacksMax) +
                             " packs in My Samples; this folder and the ones after it were not read";
    CHECK(over.get("errors")->arr[0].str == line);
  }

  TEST_CASE("CONVFIX: a user: sampler holds to its manifest maxSec (20 / 30 / 60 s) in the core; none: 16 s") {
    // One generated 40 s WAV (C4, constant level), four instruments on it. JS reference: sampler.js normalizeManifest
    // + processSample (cap = maxSec, 1 s fade-out at the cap; none: 16 s at/below C4). Not committed: written here.
    TempDir t;
    // a file per instrument: a legacy-cap request takes a long variant of the same file as its stand-in (BufferCache
    // adoptLong, as the web cache), which would hide the 16 s cap here
    const std::string tone = wav(261.63, 40);
    for (const char *d : {"a20", "a30", "a60", "leg"}) t.file(std::string("S/Long/") + d + "/C4.wav", tone);
    auto L = [](const char *dir) {
      return std::string(R"("ext":"wav","layers":[{"vel":[0,127],"dir":")") + dir + R"(","notes":["C4"]}]})";
    };
    t.file("S/Long/manifest.json", R"({"instruments":[{"id":"cap20","maxSec":20,)" + L("a20") +
                                       R"(,{"id":"cap30","category":"pad","maxSec":30,)" + L("a30") +
                                       R"(,{"id":"cap60","maxSec":60,)" + L("a60") +
                                       R"(,{"id":"legacy","category":"piano",)" + L("leg") + "]}");
    const std::string mf = t.path + "/m.json";
    const JVal sum = parse(take(rig_hostkit_scan_samples(("[" + q(t.path + "/S") + "]").c_str(), mf.c_str())));
    REQUIRE(sum.get("count")->num == 4);
    Eng e(appDir(), mf);
    struct Case {
      const char *id;
      double cap;  // s after the note-on (0.05 s) at which the sample ends
    };
    for (const Case c : {Case{"user:cap20", 20}, Case{"user:cap30", 30}, Case{"user:legacy", 16}}) {
      const std::vector<float> d = e.hold(c.id, c.cap + 2);
      const double held = rmsDb(d, 2, 3), beforeFade = rmsDb(d, c.cap - 1.6, c.cap - 1.1),
                   after = rmsDb(d, c.cap + 0.5, c.cap + 1.5);
      MESSAGE(std::string(c.id) << ": 2 s " << held << " dB, " << c.cap - 1.6 << " s " << beforeFade << " dB, "
                                << c.cap + 0.5 << " s " << after << " dB");
      CHECK(held > -40);
      CHECK(std::fabs(beforeFade - held) < 1.0);  // still at full level a second before the cap (no early cut)
      CHECK(after < held - 80);                   // over at the cap
    }
    const std::vector<float> d = e.hold("user:cap60", 39);
    MESSAGE("user:cap60: 38 s " << rmsDb(d, 38, 38.9) << " dB");
    CHECK(std::fabs(rmsDb(d, 38, 38.9) - rmsDb(d, 2, 3)) < 1.0);  // 60 s cap: the whole 40 s file plays
  }

  TEST_CASE("HALFMEM: storage int16 passes through the merged manifest; renders within 1 LSB of float32") {
    // The same float WAV (44.1 kHz stereo, off the 16-bit grid, resampled to 48 kHz) under two instruments, float32
    // and int16 storage. Notes: 60 (rate 1 after the decode's resample: the fast path), 55 / 64 / 79 (linear
    // interpolation; 79 reaches the end of the 1.2 s buffer at rate 2.5: end-of-buffer extrapolation), held.
    TempDir t;
    const std::string tone = wavF32(1.2, 44100);
    t.file("S/Eq/f/C4.wav", tone);
    t.file("S/Eq/h/C4.wav", tone);
    auto L = [](const char *dir) {
      return std::string(R"("ext":"wav","layers":[{"vel":[0,127],"dir":")") + dir + R"(","notes":["C4"]}]})";
    };
    t.file("S/Eq/manifest.json", R"({"instruments":[{"id":"f32","storage":"float32",)" + L("f") +
                                     R"(,{"id":"i16","storage":"int16",)" + L("h") + "]}");
    const std::string mf = t.path + "/m.json";
    const JVal sum = parse(take(rig_hostkit_scan_samples(("[" + q(t.path + "/S") + "]").c_str(), mf.c_str())));
    REQUIRE(sum.get("count")->num == 2);
    {  // hostkit's merged manifest keeps the field as written (server.js rewriteUserInstrument: ...rest)
      std::ifstream in(mf, std::ios::binary);
      const JVal m = parse(std::string((std::istreambuf_iterator<char>(in)), std::istreambuf_iterator<char>()));
      CHECK(m.get("instruments")->arr[0].get("storage")->str == "float32");
      CHECK(m.get("instruments")->arr[1].get("storage")->str == "int16");
    }
    const std::vector<int> notes = {60, 55, 64, 79};
    auto render = [&](const char *id, double *mb) {
      Eng e(appDir(), mf);
      std::vector<float> d = e.chord(id, notes, 1.5);
      if (mb) *mb = e.stat("decodedMB");
      return d;
    };
    double mbF = 0, mbH = 0;
    const std::vector<float> f = render("user:f32", &mbF), f2 = render("user:f32", nullptr),
                             h = render("user:i16", &mbH);
    REQUIRE(f.size() == h.size());
    double maxRef = 0, maxDiff = 0, maxDiffF = 0, sig = 0, err = 0;
    for (std::size_t i = 0; i < f.size(); ++i) {
      const double a = f[i], b = h[i];
      maxRef = std::max(maxRef, std::fabs(a));
      maxDiff = std::max(maxDiff, std::fabs(a - b));
      maxDiffF = std::max(maxDiffF, std::fabs(a - static_cast<double>(f2[i])));
      sig += a * a;
      err += (a - b) * (a - b);
    }
    const double snr = 10 * std::log10(sig / std::max(err, 1e-300));
    MESSAGE("float32 vs int16: peak " << maxRef << ", max |diff| " << maxDiff << " = " << maxDiff * 32768
                                      << " LSB16, SNR " << snr << " dB; decodedMB " << mbF << " vs " << mbH);
    CHECK(maxRef > 0.1);         // it sounds
    CHECK(maxDiffF == 0);        // the float32 render is deterministic: every difference below is the storage
    CHECK(maxDiff > 0);          // int16 really was used
    CHECK(maxDiff <= 1.0 / 32768);  // at most 1 LSB of a 16-bit signal
    CHECK(snr > 80);
    CHECK(mbH == doctest::Approx(mbF / 2).epsilon(0.1));  // stats round to 0.1 MB
  }

  TEST_CASE("HALFMEM: a switch between two heavy songs: float32 passes the hard cap (refused), int16 fits") {
    // Cache 4 MB soft / 6 MB hard (the desktop ratio, 1.5x). Four instruments of one 9.5 s mono 48 kHz file each:
    // 1.74 MB float32, 0.87 MB int16. Song A (a1, a2) plays; preparing song B (b1, b2) keeps A referenced: float32
    // needs 6.96 MB and b2 is refused (silent), int16 needs 3.48 MB.
    for (const bool int16 : {false, true}) {
      INFO("int16 " << int16);
      TempDir t;
      const std::string tone = wav(261.63, 9.5);
      std::string list;
      for (const char *d : {"a1", "a2", "b1", "b2"}) {
        t.file(std::string("S/Heavy/") + d + "/C4.wav", tone);
        list += std::string(list.empty() ? "" : ",") + R"({"id":")" + d + R"(",)" +
                (int16 ? R"("storage":"int16",)" : "") + R"("ext":"wav","layers":[{"vel":[0,127],"dir":")" + d +
                R"(","notes":["C4"]}]})";
      }
      t.file("S/Heavy/manifest.json", R"({"instruments":[)" + list + "]}");
      const std::string mf = t.path + "/m.json";
      take(rig_hostkit_scan_samples(("[" + q(t.path + "/S") + "]").c_str(), mf.c_str()));
      Eng e(appDir(), mf, 4);
      e.song({"user:a1", "user:a2"});
      e.post(R"({"v":1,"op":"play","id":7,"e":"on","n":60,"vel":100,"when":0.05})");
      std::vector<float> L(4800), R(4800);
      float *p[2] = {L.data(), R.data()};
      REQUIRE(rig_offline_render(e.e, p, 2, 4800) == RIG_OK);
      e.song({"user:b1", "user:b2"});
      const double refused = e.stat("capRefused"), mb = e.stat("decodedMB"), hard = e.stat("hardCapMB");
      const std::string events = e.all();
      MESSAGE(std::string(int16 ? "int16" : "float32") << ": capRefused " << refused << ", decodedMB " << mb << " of "
                                             << hard << " hard");
      CHECK(hard == doctest::Approx(6));
      if (int16) {
        CHECK(refused == 0);
        CHECK(events.find("sample cache full") == std::string::npos);
        CHECK(mb == doctest::Approx(3.5).epsilon(0.05));
      } else {
        CHECK(refused >= 1);
        CHECK(events.find("sample cache full") != std::string::npos);
      }
    }
  }

  TEST_CASE("a name with a lone surrogate does not cost the core the whole manifest") {
    TempDir t;
    t.file("S/P/k/C4.wav", wav(261.63, 0.3));
    t.file("S/P/manifest.json", R"([{"id":"odd","name":"half \udc00","ext":"wav","layers":[{"dir":"k",)"
                                R"("notes":["C4"]}]}])");
    const std::string mf = t.path + "/m.json";
    take(rig_hostkit_scan_samples(("[" + q(t.path + "/S") + "]").c_str(), mf.c_str()));
    Eng e(appDir(), mf);
    CHECK(e.instruments(false).find("\"user:odd\"") != std::string::npos);
  }
}
