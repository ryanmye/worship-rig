// rig_hostkit My Samples scanner (lane N2): its rules on small trees made in a temp folder, and the round trip the
// native app depends on: hostkit writes the merged manifest under a path with spaces and non-ASCII, the core reads it
// (rig_config.user_manifest, then rig_set_paths after a rescan) and a `user:` sampler sounds a generated WAV offline.
// Expected texts were produced by server.js (Node 22); samples-parity.test.mjs compares whole generated trees.
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#include "doctest.h"
#include "js_json.h"
#include "rig/rig_engine.h"
#include "rig/rig_hostkit.h"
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
    const std::string cmd = "rm -rf '" + path + "'";
    if (std::system(cmd.c_str()) != 0) MESSAGE("could not remove " << path);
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
  Eng(const std::string &appDir, const std::string &manifest) : user(manifest) {
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.mode = RIG_MODE_OFFLINE;
    cfg.sample_rate = 48000;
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
};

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
