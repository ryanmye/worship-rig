// T06: the "cache" service behind the Model: manifests (factory + My Samples), gain trims, estimate / preload /
// sampleStatus, byte accounting against the JS engine for the factory songs (tools/golden/decode-dump/
// cache-vectors.mjs), memory pressure, rate change.
#include <algorithm>
#include <atomic>
#include <chrono>
#include <map>
#include <random>
#include <cstdio>
#include <cstdlib>
#include <thread>
#include <filesystem>
#include <unistd.h>

#include "api/registry.h"
#include "doctest.h"
#include "model/model.h"
#include "samples/cache_service.h"
#include "samples_util.h"

using namespace samplestest;
using rig::samples::CacheServiceImpl;

namespace {

class TestSink final : public rig::CommandSink {
 public:
  bool send(rig::Command) override { return true; }
  rig::TimeBase timeBase() const override { return {}; }
  void emit(std::string &&json) override { events.push_back(std::move(json)); }
  void at(double, std::function<void(double)>) override {}
  std::vector<std::string> events;
  bool saw(const char *needle) const {
    for (const auto &e : events)
      if (e.find(needle) != std::string::npos) return true;
    return false;
  }
};

struct Env {
  rig_config cfg;
  TestSink sink;
  std::unique_ptr<rig::Model> model;
  CacheServiceImpl *svc = nullptr;
  explicit Env(const std::string &app = RIG_REPO_DIR "/app", const std::string &user = {}, double sr = 44100,
               rig_mode mode = RIG_MODE_OFFLINE, std::uint32_t cacheMb = 0,
               rig_sample_storage storage = RIG_SAMPLES_DEFAULT) {
    rig::ensureModulesRegistered();
    rig_config_init(&cfg);
    cfg.sample_storage = storage;  // halfmem-skeptic N2
    cfg.cache_mb = cacheMb;  // review F2 stress: a small cap so the hard cap refuses decodes
    cfg.mode = mode;  // Lane F2: realtime = decodes on the pool, integrated by svc->pump() (the control loop's)
    cfg.sample_rate = sr;
    rig::UnitEnv env;
    env.sampleRate = sr;
    env.config = &cfg;
    model = std::make_unique<rig::Model>(sink, env);
    svc = static_cast<CacheServiceImpl *>(model->service<rig::CacheService>());
    REQUIRE(svc != nullptr);
    rig::EnginePaths p;
    p.appDir = app;
    p.userManifest = user;
    model->setPaths(p);
  }
};

std::string tmpDir(const char *name) {
  auto p = std::filesystem::temp_directory_path() / (std::string("rig_t06_") + std::to_string(::getpid()) + name);
  std::filesystem::remove_all(p);
  std::filesystem::create_directories(p);
  return p.generic_string();
}
void writeText(const std::string &path, const std::string &text) {
  if (std::FILE *f = std::fopen(path.c_str(), "wb")) {
    std::fwrite(text.data(), 1, text.size(), f);
    std::fclose(f);
  }
}
void writeTone(const std::string &path, double hz, double sr = 44100, std::size_t n = 4410) {
  std::vector<std::vector<float>> ch(1, std::vector<float>(n));
  for (std::size_t i = 0; i < n; ++i)
    ch[0][i] = static_cast<float>(0.5 * std::sin(2 * 3.14159265358979323846 * hz * static_cast<double>(i) / sr));
  rig::io::writeWavF32(path, ch, sr);
}
yyjson_doc *parse(const std::string &json) {
  return yyjson_read(json.c_str(), json.size(), 0);
}

}  // namespace

TEST_SUITE("samples_service") {
  TEST_CASE("gainTrimsAndRegistry: factory manifest, manifest gainTrim in dB, gain-trims.json") {
    Env e;
    const auto &reg = e.svc->registry();
    CHECK(reg.size() == 23);
    std::size_t files = 0;
    for (const auto &kv : reg.all())
      for (const auto &L : kv.second.layers) files += L.samples.size();
    CHECK(files == 1999);
    const auto *sal = reg.find("salamander-piano");
    REQUIRE(sal);
    CHECK(sal->group == "Piano");
    CHECK(sal->gainTrimDb == doctest::Approx(9.3));
    CHECK(sal->maxSec == 30);  // piano defaults to the long cap
    CHECK(sal->decodeOpts.hasMaxMonoLoss);
    CHECK(sal->decodeOpts.maxMonoLossDb == 3);
    CHECK(sal->undampedFrom == 90);
    CHECK(sal->layers.size() == 3);
    CHECK(sal->layers[0].lo == 0);
    CHECK(sal->layers[0].hi == 52);
    CHECK(sal->layers[0].samples.front().midi == 21);  // A0
    CHECK(sal->layers[0].samples.front().url == std::string(RIG_REPO_DIR) + "/app/samples/salamander-piano/v4/A0.mp3");
    const auto *rh = reg.find("ep-rhodes");
    REQUIRE(rh);
    CHECK(rh->group == "Electric Piano");
    CHECK(rh->maxSec == 30);
    CHECK(rh->undampedFrom == -1);
    CHECK(rh->release == doctest::Approx(0.12).epsilon(1.0));  // from the manifest (clamped), never the user default
    const auto *vb = reg.find("vibes");
    REQUIRE(vb);
    CHECK(vb->group == "Mallets & Bells");
    CHECK(vb->maxSec == 0);
    CHECK_FALSE(vb->hasDecodeOpts);
    // gain-trims.json agrees with the file
    yyjson_doc *doc = yyjson_read_file(RIG_REPO_DIR "/app/js/engine/gain-trims.json", 0, nullptr, nullptr);
    REQUIRE(doc);
    yyjson_val *root = yyjson_doc_get_root(doc);
    CHECK(reg.gainTrims().droneTrim == doctest::Approx(yyjson_get_num(yyjson_obj_get(root, "droneTrim"))));
    yyjson_val *synth = yyjson_obj_get(root, "synth");
    CHECK(reg.gainTrims().synth.size() == yyjson_obj_size(synth));
    CHECK(reg.gainTrims().synth.at("warm-pad") == doctest::Approx(yyjson_get_num(yyjson_obj_get(synth, "warm-pad"))));
    CHECK(reg.gainTrims().organ.count("church") == 1);
    yyjson_doc_free(doc);
    // the cache units read through UnitEnv::cache
    CHECK(e.model->env().cache == e.svc->bufferCache());
  }

  TEST_CASE("manifest guards: clamps, forms, note names, user defaults (round2-engine m3)") {
    const std::string json = R"({"instruments":{
      "trim6":{"name":"Trim 6","category":"piano","ext":"wav","gainTrim":6,
        "layers":[{"vel":[0,127],"dir":"d","notes":["C4","c#4",61.4,"Db9"]}]},
      "hot":{"gainTrim":40,"release":5,"maxSec":0.5,"undampedFrom":200,
        "layers":[{"files":{"A4":"x/a.wav","C5":"/abs/c.wav"}}]},
      "off":{"category":"piano","maxSec":null,"undampedFrom":false,"layers":[{"notes":["A4"]}]},
      "nolayers":{"layers":[]}, "bad":{"id":"bad"}}})";
    yyjson_doc *doc = parse(json);
    REQUIRE(doc);
    std::vector<std::string> warns;
    rig::samples::NormalizeOptions o;
    o.warn = [&](const std::string &w) { warns.push_back(w); };
    auto defs = rig::samples::normalizeManifest(yyjson_doc_get_root(doc), "/m/dir/manifest.json", o);
    REQUIRE(defs.size() == 3);  // nolayers / bad skipped
    const auto &t = defs[0];
    CHECK(t.id == "trim6");
    CHECK(t.gainTrimDb == 6);
    CHECK(t.undampedFrom == 90);
    CHECK(t.maxSec == 30);
    // notes: C4 = 60, c#4 = 61, 61.4 rounds to 61, Db9 (= 1 + 12*10 = 121... outside? Db9 = 109+... valid) sorted by
    // midi
    REQUIRE(t.layers[0].samples.size() >= 3);
    CHECK(t.layers[0].samples[0].midi == 60);
    CHECK(t.layers[0].samples[0].url == "/m/dir/d/C4.wav");
    CHECK(t.layers[0].samples[1].midi == 61);
    const auto &h = defs[1];
    CHECK(h.id == "hot");
    CHECK(h.gainTrimDb == 30);
    CHECK(h.release == 1.5);
    CHECK(h.maxSec == 1);  // clamped into [1, 60]
    CHECK(h.undampedFrom == 128);
    CHECK(h.layers[0].samples[0].url == "/m/dir/x/a.wav");
    CHECK(h.layers[0].samples[1].url == "/abs/c.wav");
    CHECK(warns.size() == 2);  // release and gainTrim clamps
    const auto &f = defs[2];
    CHECK(f.maxSec == 0);  // explicit null switches the default off
    CHECK(f.undampedFrom == -1);
    yyjson_doc_free(doc);
    // user manifests (secondary): no piano defaults, group 'My Samples', release 0.15
    doc = parse(R"([{"id":"k","category":"piano","layers":[{"notes":["C4"]}]}])");
    rig::samples::NormalizeOptions u;
    u.idPrefix = "user:";
    u.group = "My Samples";
    u.defaultRelease = rig::samples::kUserReleaseDefault;
    u.secondary = true;
    auto ud = rig::samples::normalizeManifest(yyjson_doc_get_root(doc), "/u/manifest.json", u);
    REQUIRE(ud.size() == 1);
    CHECK(ud[0].id == "user:k");
    CHECK(ud[0].group == "My Samples");
    CHECK(ud[0].release == doctest::Approx(0.15));
    CHECK(ud[0].maxSec == 0);
    CHECK(ud[0].undampedFrom == -1);
    yyjson_doc_free(doc);
    int midi = 0;
    CHECK(rig::samples::parseNoteName(" Bb3 ", midi));
    CHECK(midi == 58);
    CHECK_FALSE(rig::samples::parseNoteName("H4", midi));
    CHECK_FALSE(rig::samples::parseNoteName("G10", midi));  // 127 + 1: outside MIDI range
    CHECK(rig::samples::parseNoteName("G9", midi));
    CHECK(midi == 127);
    CHECK(rig::samples::parseNoteName("C-1", midi));
    CHECK(midi == 0);
  }

  TEST_CASE("HALFMEM: manifest storage int16 / float32 / absent; any other value warns once and stays float32") {
    const std::string json = R"([
      {"id":"half","storage":"int16","layers":[{"notes":["C4"]}]},
      {"id":"full","storage":"float32","layers":[{"notes":["C4"]}]},
      {"id":"plain","layers":[{"notes":["C4"]}]},
      {"id":"upper","storage":"INT16","layers":[{"notes":["C4"]}]},
      {"id":"num","storage":16,"layers":[{"notes":["C4"]}]},
      {"id":"nul","storage":null,"layers":[{"notes":["C4"]}]},
      {"id":"half2","storage":"int16","maxSec":20,"layers":[{"notes":["C4"]}]}])";
    yyjson_doc *doc = parse(json);
    REQUIRE(doc);
    std::vector<std::string> warns;
    rig::samples::NormalizeOptions o;
    o.idPrefix = "user:";
    o.secondary = true;
    o.warn = [&](const std::string &w) { warns.push_back(w); };
    auto defs = rig::samples::normalizeManifest(yyjson_doc_get_root(doc), "/u/p/manifest.json", o);
    yyjson_doc_free(doc);
    REQUIRE(defs.size() == 7);
    std::map<std::string, const rig::samples::SamplerDef *> by;
    for (const auto &d : defs) by[d.id] = &d;
    CHECK(by["user:half"]->decodeOpts.storeInt16);
    CHECK(by["user:half2"]->decodeOpts.storeInt16);
    CHECK(by["user:half2"]->decodeOpts.maxSec == 20);
    for (const char *id : {"user:full", "user:plain", "user:upper", "user:num", "user:nul"}) {
      INFO(id);
      CHECK_FALSE(by[id]->decodeOpts.storeInt16);
    }
    // storage alone does not make decodeOpts non-null: the instrument catalogue stays what the web registry lists
    CHECK_FALSE(by["user:half"]->hasDecodeOpts);
    // one warning for the whole manifest, naming the bad entries
    REQUIRE(warns.size() == 1);
    CHECK(warns[0].find("\"storage\"") != std::string::npos);
    CHECK(warns[0].find("upper") != std::string::npos);
    CHECK(warns[0].find("num") != std::string::npos);
    CHECK(warns[0].find("nul") != std::string::npos);
    CHECK(warns[0].find("float32") != std::string::npos);
    // a factory-style (primary) manifest may use it too
    doc = parse(R"({"instruments":[{"id":"f","category":"piano","storage":"int16","layers":[{"notes":["C4"]}]}]})");
    rig::samples::NormalizeOptions p;
    auto fd = rig::samples::normalizeManifest(yyjson_doc_get_root(doc), "/f/manifest.json", p);
    yyjson_doc_free(doc);
    REQUIRE(fd.size() == 1);
    CHECK(fd[0].decodeOpts.storeInt16);
    CHECK(fd[0].decodeOpts.maxSec == 30);
  }

  TEST_CASE("USERKIND: the list says a pack's category where it names no group") {
    const std::string dir = tmpDir("_userkind");
    writeTone(dir + "/k_C4.wav", 261.6);
    const std::string manifest = dir + "/manifest.json", rest = R"(,"layers":[{"files":{"C4":"k_C4.wav"}}]})";
    writeText(manifest, R"([{"id":"a","category":"Pad")" + rest + R"(,{"id":"b","category":"pad","group":"Box / Pianos")" + rest +
                            R"(,{"id":"c")" + rest + "]");
    Env e(RIG_REPO_DIR "/app", manifest);
    const std::string all = e.svc->userCatalogueJson();
    CHECK(all.find(R"({"category":"pad",)") == 0);
    CHECK(all.find("category", 5) == std::string::npos);
    CHECK(all.find(R"("group":"Box / Pianos")") != std::string::npos);
  }

  TEST_CASE("HALFMEM: a My Samples rescan that turns storage int16 on: estimates and new decodes at 2 bytes") {
    const std::string dir = tmpDir("_halfmem");
    writeTone(dir + "/k_C4.wav", 261.6);  // 4410 frames, mono
    const std::string manifest = dir + "/manifest.json";
    const std::string entry = R"("id":"k","layers":[{"files":{"C4":"k_C4.wav"}}])";
    writeText(manifest, "[{" + entry + "}]");
    Env e(RIG_REPO_DIR "/app", manifest);
    auto &c = e.svc->cache();
    const std::string url = e.svc->registry().find("user:k")->layers[0].samples[0].url;
    CHECK(c.estimateBytes({url}).bytes == doctest::Approx(1.75 * 1024 * 1024));  // unknown: the default, float32
    writeText(manifest, R"([{"storage":"int16",)" + entry + "}]");
    REQUIRE(e.svc->reloadManifests());
    const auto *d = e.svc->registry().find("user:k");
    REQUIRE(d);
    CHECK(d->decodeOpts.storeInt16);
    CHECK(c.estimateBytes({url}).bytes == doctest::Approx(0.875 * 1024 * 1024));  // before any decode
    const rig::SampleBuffer *b = nullptr;
    c.requestJob({url, 60, d->decodeOpts}, 1, false, [&](const rig::SampleBuffer *x) { b = x; });
    REQUIRE(b);
    CHECK(b->i16[0] != nullptr);
    CHECK(b->bytes == b->frames * 2);
    CHECK(c.estimateBytes({url}).bytes == doctest::Approx(static_cast<double>(b->bytes)));
    std::filesystem::remove_all(dir);
  }

  // halfmem-skeptic S1 (the reviewer's proof, kept as the fix test): pinJobs_ kept the DecodeOpts of the preload that
  // pinned a sample. A rescan that turned "storage":"int16" on did not refresh them, so the next rewarm decoded the
  // pinned sample float32 again (and its requestJob reset sources_ to float32 for the estimates).
  TEST_CASE("HALFMEM review S1: a rewarm after a rescan to int16 decodes the pinned sample int16") {
    const std::string dir = tmpDir("_halfmem_rewarm");
    writeTone(dir + "/k_C4.wav", 261.6);
    const std::string manifest = dir + "/manifest.json";
    const std::string entry = R"("id":"k","layers":[{"files":{"C4":"k_C4.wav"}}])";
    writeText(manifest, "[{" + entry + "}]");
    Env e(RIG_REPO_DIR "/app", manifest);
    auto &c = e.svc->cache();
    yyjson_doc *P = parse(R"([{"slots":[{"instrument":{"type":"sampler","id":"user:k"}},null,null,null]}])");
    e.svc->preload(yyjson_doc_get_root(P), "replace");  // pins user:k's sample; pinJobs_ = float32 opts
    const std::string url = e.svc->registry().find("user:k")->layers[0].samples[0].url;
    REQUIRE(c.has(url));
    writeText(manifest, R"([{"storage":"int16",)" + entry + "}]");
    REQUIRE(e.svc->reloadManifests());  // drops the unreferenced float32 buffer; the pin stays
    CHECK_FALSE(c.has(url));
    CHECK(c.estimateBytes({url}).bytes == doctest::Approx(0.875 * 1024 * 1024));  // declared int16
    rig::PatchSpec ps;
    std::string err;
    REQUIRE(rig::parsePatch(yyjson_arr_get_first(yyjson_doc_get_root(P)), ps, &err));
    e.svc->onCommit(ps, 0);  // rewarmPins: the pinned sample comes back
    REQUIRE(c.has(url));
    const rig::SampleBuffer *b = c.acquire(url);
    REQUIRE(b);
    MESSAGE("rewarmed buffer: " << std::string(b->i16[0] ? "int16" : "float32") << ", " << b->bytes << " bytes for "
                                << b->frames << " frames");
    CHECK(b->i16[0] != nullptr);                // the instrument now says int16
    CHECK(b->bytes == b->frames * b->channels * 2);
    c.release(b, 0);
    CHECK(c.bytesPerSampleOf(url) == 2);        // sources_ still says int16 after the rewarm
    yyjson_doc_free(P);
    std::filesystem::remove_all(dir);
  }

  TEST_CASE("halfmem-skeptic S1: a rescan that changes maxSec re-keys the playing instrument's pinned long variant") {
    const std::string dir = tmpDir("_halfmem_maxsec");
    writeTone(dir + "/k_C4.wav", 261.6, 44100, 30 * 44100);  // 30 s: longer than every cap below
    const std::string manifest = dir + "/manifest.json";
    const std::string entry = R"("id":"k","layers":[{"files":{"C4":"k_C4.wav"}}])";
    writeText(manifest, R"([{"maxSec":20,)" + entry + "}]");
    Env e(RIG_REPO_DIR "/app", manifest);
    auto &c = e.svc->cache();
    auto &live = e.model->patchMut().slots[0];  // the playing song uses it: pinned at its long cap
    live.present = true;
    live.instType = "sampler";
    live.instId = "user:k";
    yyjson_doc *P = parse(R"([{"slots":[{"instrument":{"type":"sampler","id":"user:k"}},null,null,null]}])");
    e.svc->preload(yyjson_doc_get_root(P), "replace");
    const std::string url = e.svc->registry().find("user:k")->layers[0].samples[0].url;
    REQUIRE(c.has(url + "#max=20"));
    CHECK(c.pins().count(url + "#max=20"));
    writeText(manifest, R"([{"maxSec":25,)" + entry + "}]");
    REQUIRE(e.svc->reloadManifests());
    CHECK_FALSE(c.has(url + "#max=20"));
    rig::PatchSpec ps;
    std::string err;
    REQUIRE(rig::parsePatch(yyjson_arr_get_first(yyjson_doc_get_root(P)), ps, &err));
    e.svc->onCommit(ps, 0);  // rewarmPins
    CHECK_FALSE(c.has(url + "#max=20"));
    REQUIRE(c.has(url + "#max=25"));
    CHECK(c.pins().count(url + "#max=25"));
    CHECK_FALSE(c.pins().count(url + "#max=20"));
    const rig::SampleBuffer *b = c.peek(url + "#max=25");
    REQUIRE(b);
    MESSAGE("rewarmed after maxSec 20 -> 25: " << static_cast<double>(b->frames) / 44100 << " s");
    CHECK(static_cast<double>(b->frames) / 44100 == doctest::Approx(25).epsilon(0.01));
    yyjson_doc_free(P);
    std::filesystem::remove_all(dir);
  }

  TEST_CASE("halfmem-skeptic N2: rig_config sample_storage F32 keeps a storage:int16 instrument float32") {
    const std::string dir = tmpDir("_halfmem_f32");
    writeTone(dir + "/k_C4.wav", 261.6);
    const std::string manifest = dir + "/manifest.json";
    writeText(manifest, R"([{"id":"k","storage":"int16","layers":[{"files":{"C4":"k_C4.wav"}}]}])");
    for (const auto st : {RIG_SAMPLES_DEFAULT, RIG_SAMPLES_F32, RIG_SAMPLES_I16}) {
      INFO("sample_storage " << static_cast<int>(st));
      Env e(RIG_REPO_DIR "/app", manifest, 44100, RIG_MODE_OFFLINE, 0, st);
      const auto *d = e.svc->registry().find("user:k");
      REQUIRE(d);
      const rig::SampleBuffer *b = nullptr;
      e.svc->cache().requestJob({d->layers[0].samples[0].url, 60, d->decodeOpts}, 1, false,
                                [&](const rig::SampleBuffer *x) { b = x; });
      REQUIRE(b);
      CHECK((b->i16[0] != nullptr) == (st != RIG_SAMPLES_F32));
    }
    std::filesystem::remove_all(dir);
  }

  TEST_CASE("HALFMEM: the factory manifest uses no storage field (fixtures and goldens stay float32)") {
    rig::samples::SampleRegistry reg;
    reg.loadFactory(std::string(RIG_REPO_DIR) + "/app", nullptr);
    REQUIRE(reg.size() > 0);
    for (const auto &kv : reg.all()) {
      INFO(kv.first);
      CHECK_FALSE(kv.second.decodeOpts.storeInt16);
    }
  }

  TEST_CASE("userManifests / guards: My Samples reload keeps entries on failure, drops them when not served") {
    const std::string dir = tmpDir("_user");
    writeTone(dir + "/keys_C4.wav", 261.6);
    writeTone(dir + "/keys_A4.wav", 440);
    const std::string manifest = dir + "/manifest.json";
    writeText(manifest,
              R"({"instruments":[{"id":"test-keys","name":"Keys",
        "layers":[{"files":{"C4":"keys_C4.wav","A4":"keys_A4.wav"}}]},
      {"id":"harp","widthDefault":0.5,"release":0.3,"layers":[{"notes":["C4"],"dir":"missing"}]}]})");
    Env e(RIG_REPO_DIR "/app", manifest);
    const auto &reg = e.svc->registry();
    CHECK(reg.userCount() == 2);
    const auto *k = reg.find("user:test-keys");
    REQUIRE(k);
    CHECK(k->group == "My Samples");
    CHECK(k->release == doctest::Approx(0.15));
    CHECK(reg.find("user:harp")->widthDefault == 0.5);
    CHECK(reg.find("user:harp")->release == doctest::Approx(0.3));
    CHECK(reg.find("test-keys") == nullptr);  // never collides with factory ids
    // decode one user sample for real; fail the missing one
    auto &c = e.svc->cache();
    const std::string uC4 = k->layers[0].samples[0].url, uHarp = reg.find("user:harp")->layers[0].samples[0].url;
    const rig::SampleBuffer *held = nullptr;
    c.requestJob({uC4, 60, {}}, 1, true, [&](const rig::SampleBuffer *b) { held = b; });
    c.requestJob({uHarp, 60, {}}, 1, false, [&](const rig::SampleBuffer *b) { CHECK(b == nullptr); });
    REQUIRE(held);
    CHECK(c.failed(uHarp));
    CHECK(e.sink.saw("Sample missing or undecodable"));
    // a malformed manifest is a FAILED reload: entries stay, the cache is left alone, a warning goes out
    writeText(manifest, "{ not json");
    CHECK_FALSE(e.svc->reloadManifests());
    CHECK(reg.userCount() == 2);
    CHECK(c.failed(uHarp));
    CHECK(e.sink.saw("My Samples reload failed"));
    // a good manifest again: failure marks of user urls are cleared, referenced buffers stay
    writeText(manifest, R"({"instruments":[{"id":"test-keys","layers":[{"files":{"C4":"keys_C4.wav"}}]}]})");
    CHECK(e.svc->reloadManifests());
    CHECK(reg.userCount() == 1);
    CHECK_FALSE(c.failed(uHarp));
    CHECK(c.has(uC4));  // referenced by a "live instrument"
    // not served any more (file gone): the user entries go; unreferenced buffers drop
    c.release(held, 0);
    std::filesystem::remove(manifest);
    CHECK(e.svc->reloadManifests());
    CHECK(reg.userCount() == 0);
    CHECK_FALSE(c.has(uC4));
    // rig_set_paths re-reads the user manifest
    writeText(manifest, R"({"instruments":[{"id":"again","layers":[{"files":{"C4":"keys_C4.wav"}}]}]})");
    rig::EnginePaths p;
    p.userManifest = manifest;
    e.model->setPaths(p);
    CHECK(reg.find("user:again") != nullptr);
    std::filesystem::remove_all(dir);
  }

  TEST_CASE("byte accounting: estimate equals the JS engine's for the factory songs (JS cache-vectors)") {
    yyjson_doc *doc = yyjson_read_file((dumpDir() + "/cache-vectors.json").c_str(), 0, nullptr, nullptr);
    if (!doc) {
      MESSAGE("cache-vectors not generated (node tools/golden/decode-dump/cache-vectors.mjs): skipped");
      return;
    }
    yyjson_val *root = yyjson_doc_get_root(doc);
    yyjson_val *songs = yyjson_obj_get(root, "songs");
    Env e;
    auto &c = e.svc->cache();
    // estimate of the patches of `which` songs (all when empty) as the service computes it
    auto estimateOf = [&](const std::vector<std::size_t> &which) {
      std::string body = "[";
      std::size_t i, n, k = 0;
      yyjson_val *s;
      yyjson_arr_foreach(songs, i, n, s) {
        if (!which.empty() && std::find(which.begin(), which.end(), i) == which.end()) continue;
        char *txt = yyjson_val_write(yyjson_obj_get(s, "patch"), 0, nullptr);
        body += (k++ ? "," : "") + std::string(txt);
        std::free(txt);
      }
      yyjson_doc *pd = parse(body + "]");
      std::string out = e.svc->estimate(yyjson_doc_get_root(pd));
      yyjson_doc_free(pd);
      return out;
    };
    int compared = 0;
    auto check = [&](const std::string &got, yyjson_val *want, const std::string &what) {
      yyjson_doc *g = parse(got);
      REQUIRE(g);
      yyjson_val *gr = yyjson_doc_get_root(g);
      INFO(what << ": " << got);
      CHECK(num(gr, "mb") == doctest::Approx(num(want, "mb")).epsilon(1e-12));
      CHECK(yyjson_get_bool(yyjson_obj_get(gr, "exact")) == yyjson_get_bool(yyjson_obj_get(want, "exact")));
      CHECK(num(gr, "samples") == num(want, "samples"));
      CHECK(num(gr, "capMB") == num(want, "capMB"));
      yyjson_doc_free(g);
      ++compared;
    };
    std::size_t i, n;
    yyjson_val *s;
    // 1. nothing decoded: every sample at the 1.75 MB default (float32 storage, 700 MB cap)
    yyjson_arr_foreach(songs, i, n, s)
        check(estimateOf({i}), yyjson_obj_get(s, "fresh"), std::string("fresh ") + str(s, "id"));
    check(estimateOf({}), yyjson_obj_get(yyjson_obj_get(root, "all"), "fresh"),
          "fresh, all songs (shared samples once)");
    // 2. the JS cache decoded three songs: replay exactly those sizes through a fake decoder, then compare the
    //    estimates again (exact for decoded keys, folder mean for their siblings, default for the rest)
    std::map<std::string, std::uint64_t> sizes;
    {
      std::size_t k, kn;
      yyjson_val *key, *val;
      yyjson_obj_foreach(yyjson_obj_get(root, "sizes"), k, kn, key, val)
          sizes[std::string(RIG_REPO_DIR) + "/app" + yyjson_get_str(key)] =
              static_cast<std::uint64_t>(yyjson_get_num(val));
    }
    c.setLoader([&sizes](const rig::samples::LoadRequest &rq) {
      rig::samples::LoadOutcome o;
      rig::samples::Processed p;
      p.channels = 1;
      p.frames = static_cast<std::size_t>(sizes.at(rq.url) / 4);
      p.ch[0].assign(p.frames, 0.0f);
      p.natural = p.frames;
      o.buffer = rig::samples::makeStored(p, rq.engineRate, rq.storage);
      o.status = rig::samples::LoadOutcome::Status::Ok;
      return o;
    });
    c.setCapBytes(100000ull * 1024 * 1024);
    for (const auto &kv : sizes) c.requestJob({kv.first, 60, {}}, 1, false, nullptr);
    CHECK(c.entryCount() == sizes.size());
    c.setCapBytes(700ull * 1024 * 1024);  // the JS default (cacheMB 700); 611 MB are held, nothing is evicted
    CHECK(c.entryCount() == sizes.size());
    yyjson_arr_foreach(songs, i, n, s)
        check(estimateOf({i}), yyjson_obj_get(s, "after"), std::string("after ") + str(s, "id"));
    check(estimateOf({}), yyjson_obj_get(yyjson_obj_get(root, "all"), "after"), "after, all songs");
    std::printf("\n== byte accounting: %d JS estimates reproduced exactly (mb, exact, samples, capMB)\n", compared);
    CHECK(compared == 2 * static_cast<int>(yyjson_arr_size(songs)) + 2);
    yyjson_doc_free(doc);
  }

  TEST_CASE("preload end to end (offline, real MP3s): pins, status, estimate, stored bytes vs the JS cache") {
    const std::string app = std::string(RIG_REPO_DIR) + "/app";
    const std::string dir = tmpDir("_mini");
    std::string files;
    for (const char *n : {"A1", "A2", "A3", "A4"})
      files += std::string(files.empty() ? "" : ",") + "\"" + n + "\":\"" + app + "/samples/ep-rhodes/" + n + ".mp3\"";
    writeText(dir + "/manifest.json", R"({"instruments":[{"id":"mini","layers":[{"files":{)" + files + "}}]}]}");
    Env e(app, dir + "/manifest.json");
    yyjson_doc *pd = parse(R"([{"slots":[{"instrument":{"type":"sampler","id":"user:mini"}},null,null,null]}])");
    const yyjson_val *patches = yyjson_doc_get_root(pd);
    CHECK_FALSE(e.svc->estimate(patches).find("\"exact\":true") != std::string::npos);
    const std::string reply = e.svc->preload(patches, "auto");
    yyjson_doc *rd = parse(reply);
    REQUIRE(rd);
    CHECK(num(yyjson_doc_get_root(rd), "deferred") == 0);
    CHECK(num(yyjson_doc_get_root(rd), "decodedMB") > 0);
    CHECK(num(yyjson_doc_get_root(rd), "pinnedMB") == doctest::Approx(num(yyjson_doc_get_root(rd), "decodedMB")));
    CHECK(e.sink.saw("\"phase\":\"preload\""));
    auto &c = e.svc->cache();
    CHECK(c.entryCount() == 4);
    CHECK(c.pins().size() == 4);  // auto with <= 2 patches = add
    CHECK(e.svc->sampleStatus(patches) == R"({"loaded":[true],"failed":[false],"first":[true]})");
    CHECK(e.svc->estimate(patches).find("\"exact\":true") != std::string::npos);
    // stored bytes against what the JS cache holds for the same files (cache-vectors `sizes`)
    yyjson_doc *vd = yyjson_read_file((dumpDir() + "/cache-vectors.json").c_str(), 0, nullptr, nullptr);
    if (vd) {
      yyjson_val *sz = yyjson_obj_get(yyjson_doc_get_root(vd), "sizes");
      std::printf("\n== stored bytes, native vs JS (44.1 kHz, float32): file, native, JS\n");
      for (const char *n : {"A1", "A2", "A3", "A4"}) {
        const std::string url = app + "/samples/ep-rhodes/" + n + ".mp3";
        const double js = num(sz, (std::string("/samples/ep-rhodes/") + n + ".mp3").c_str(), -1);
        const double nat = c.sizes().at(url);
        std::printf("%-6s %10.0f %10.0f  diff %+.0f\n", n, nat, js, nat - js);
        CHECK(js > 0);
        CHECK(std::fabs(nat - js) <= 4 * 16);  // an onset flipping by a few frames moves the start, nothing else
      }
      yyjson_doc_free(vd);
    }
    yyjson_doc_free(rd);
    yyjson_doc_free(pd);
    std::filesystem::remove_all(dir);
  }

  TEST_CASE("preload under a hard cap defers, then rewarmPins brings the pinned samples back") {
    const std::string dir = tmpDir("_defer");
    auto manifest = [&](const char *id, const char *tag) {
      return std::string("{\"id\":\"") + id + "\",\"layers\":[{\"files\":{\"C4\":\"" + tag + "1.wav\",\"D4\":\"" + tag +
             "2.wav\",\"E4\":\"" + tag + "3.wav\"}}]}";
    };
    writeText(dir + "/manifest.json", "{\"instruments\":[" + manifest("a", "a") + "," + manifest("b", "b") + "]}");
    Env e(RIG_REPO_DIR "/app", dir + "/manifest.json");
    auto &c = e.svc->cache();
    c.setLoader([](const rig::samples::LoadRequest &rq) {
      rig::samples::LoadOutcome o;
      rig::samples::Processed p;
      p.channels = 1;
      p.frames = 2560;  // 10 KiB
      p.ch[0].assign(p.frames, 0.1f);
      p.natural = p.frames;
      o.buffer = rig::samples::makeStored(p, rq.engineRate, rq.storage);
      o.status = rig::samples::LoadOutcome::Status::Ok;
      return o;
    });
    c.setCapBytes(45 * 1024);
    auto patchOf = [&](const char *id) {
      yyjson_doc *d = parse(std::string("[{\"slots\":[{\"instrument\":{\"type\":\"sampler\",\"id\":\"user:") + id +
                            "\"}},null,null,null]}]");
      return d;
    };
    yyjson_doc *A = patchOf("a"), *B = patchOf("b");
    e.svc->preload(yyjson_doc_get_root(A), "replace");
    CHECK(c.bytes() == 30 * 1024);
    // song A plays: protect = its buffers (what commit does)
    rig::PatchSpec pa, pb;
    std::string err;
    REQUIRE(rig::parsePatch(yyjson_arr_get_first(yyjson_doc_get_root(A)), pa, &err));
    REQUIRE(rig::parsePatch(yyjson_arr_get_first(yyjson_doc_get_root(B)), pb, &err));
    e.svc->onCommit(pa, 0);
    CHECK(c.hasProtect());
    // B warms next to it: room for one sample only; the other two are deferred (A is pinned and protected)
    const std::string reply = e.svc->preload(yyjson_doc_get_root(B), "add");
    CHECK(reply.find("\"deferred\":2") != std::string::npos);
    CHECK(c.bytes() == 40 * 1024);
    CHECK(c.pins().size() == 6);
    // the setlist moves on: A is unpinned and B is the song that plays; the re-warm decodes B's missing samples,
    // pushing unpinned A out (LRU) but never B's own buffers
    c.unpin(e.svc->sampleJobs({pa}).keys);
    e.svc->onCommit(pb, 1);
    for (const auto &k : e.svc->sampleJobs({pb}).keys) CHECK(c.has(k));
    CHECK(c.bytes() <= 45 * 1024);
    CHECK(c.evictedPinned() == 0);
    yyjson_doc_free(A);
    yyjson_doc_free(B);
    std::filesystem::remove_all(dir);
  }

  // O-AW-4 (ENGINE_CONTRACT 6.5 `load`, review S-cue-go S3 / R7): the core pushes `load {phase:'samples'}` itself.
  TEST_CASE("O-AW-4: samples events after a preload (before its preload event) and after a rewarm of deferred pins") {
    const std::string dir = tmpDir("_samplesev");
    auto manifest = [&](const char *id, const char *tag) {
      return std::string("{\"id\":\"") + id + "\",\"layers\":[{\"files\":{\"C4\":\"" + tag + "1.wav\",\"D4\":\"" + tag +
             "2.wav\",\"E4\":\"" + tag + "3.wav\"}}]}";
    };
    writeText(dir + "/manifest.json", "{\"instruments\":[" + manifest("a", "a") + "," + manifest("b", "b") + "]}");
    Env e(RIG_REPO_DIR "/app", dir + "/manifest.json");
    auto &c = e.svc->cache();
    c.setLoader([](const rig::samples::LoadRequest &rq) {
      rig::samples::LoadOutcome o;
      rig::samples::Processed p;
      p.channels = 1;
      p.frames = 2560;  // 10 KiB
      p.ch[0].assign(p.frames, 0.1f);
      p.natural = p.frames;
      o.buffer = rig::samples::makeStored(p, rq.engineRate, rq.storage);
      o.status = rig::samples::LoadOutcome::Status::Ok;
      return o;
    });
    c.setCapBytes(45 * 1024);
    auto at = [&](const char *needle, std::size_t from = 0) {
      for (std::size_t i = from; i < e.sink.events.size(); ++i)
        if (e.sink.events[i].find(needle) != std::string::npos) return static_cast<long>(i);
      return -1L;
    };
    auto patchOf = [&](const char *id) {
      return parse(std::string("[{\"slots\":[{\"instrument\":{\"type\":\"sampler\",\"id\":\"user:") + id +
                   "\"}},{\"instrument\":{\"type\":\"synth\",\"id\":\"warm-pad\"}},null,null]}]");
    };
    yyjson_doc *A = patchOf("a"), *B = patchOf("b");
    // a song with no sampler sends none (nothing to report)
    yyjson_doc *S = parse(R"([{"slots":[{"instrument":{"type":"synth","id":"warm-pad"}},null,null,null]}])");
    e.svc->preload(yyjson_doc_get_root(S), "none");
    CHECK(at("\"phase\":\"samples\"") == -1);
    CHECK(at("\"phase\":\"preload\"") >= 0);
    e.sink.events.clear();

    e.svc->preload(yyjson_doc_get_root(A), "replace");
    const long evA = at("\"phase\":\"samples\"");
    REQUIRE(evA >= 0);
    CHECK(e.sink.events[static_cast<std::size_t>(evA)] ==
          R"({"v":1,"ev":"load","phase":"samples","loaded":{"user:a":true},"first":{"user:a":true}})");  // the contract 6.5 shape, ids only
    CHECK(evA < at("\"phase\":\"preload\""));  // before the `preload` event (and so before the reply)
    // the event says what `get sampleStatus` says
    CHECK(e.svc->sampleStatus(yyjson_doc_get_root(A)) == R"({"loaded":[true],"failed":[false],"first":[true]})");
    e.sink.events.clear();

    rig::PatchSpec pa, pb;
    std::string err;
    REQUIRE(rig::parsePatch(yyjson_arr_get_first(yyjson_doc_get_root(A)), pa, &err));
    REQUIRE(rig::parsePatch(yyjson_arr_get_first(yyjson_doc_get_root(B)), pb, &err));
    e.svc->onCommit(pa, 0);
    // A has nothing to re-warm: no event from that commit's rewarm pass
    CHECK(at("\"phase\":\"samples\"") == -1);
    // B: room for one sample only, two deferred -> B reads false (as sampleStatus does)
    const std::string reply = e.svc->preload(yyjson_doc_get_root(B), "add");
    CHECK(reply.find("\"deferred\":2") != std::string::npos);
    const long evB = at("\"phase\":\"samples\"");
    REQUIRE(evB >= 0);
    CHECK(e.sink.events[static_cast<std::size_t>(evB)].find(R"("loaded":{"user:b":false})") != std::string::npos);
    CHECK(e.svc->sampleStatus(yyjson_doc_get_root(B)) == R"({"loaded":[false],"failed":[false],"first":[false]})");
    e.sink.events.clear();
    // the setlist moves on (review S-cue-go R7: a pinned decode deferred at the cache cap): the rewarm pass that
    // decodes B's missing samples ends with a samples event for the pinned samplers, B now true
    c.unpin(e.svc->sampleJobs({pa}).keys);
    e.svc->onCommit(pb, 1);
    for (const auto &k : e.svc->sampleJobs({pb}).keys) CHECK(c.has(k));
    const long evR = at("\"phase\":\"samples\"");
    REQUIRE(evR >= 0);
    const std::string &rw = e.sink.events[static_cast<std::size_t>(evR)];
    MESSAGE("rewarm event: " << rw);
    CHECK(rw.find("\"user:b\":true") != std::string::npos);
    CHECK(rw.find("\"user:a\":") != std::string::npos);  // every pinned sampler of the set, read now
    CHECK(at("\"phase\":\"samples\"", static_cast<std::size_t>(evR) + 1) == -1);  // one event per pass
    yyjson_doc_free(A);
    yyjson_doc_free(B);
    yyjson_doc_free(S);
    std::filesystem::remove_all(dir);
  }

  // Lane F2 (O-AW-F2, review F1 open item 1): eviction, trim and rate changes report the samplers they change.
  // Offline Env: the Engine calls emitSampleChanges once per control tick (after each offline post); here by hand.
  struct F2 {
    std::string dir;
    std::unique_ptr<Env> e;
    std::vector<yyjson_doc *> docs;
    explicit F2(const char *tag, rig_mode mode = RIG_MODE_OFFLINE) : dir(tmpDir(tag)) {
      std::string list;
      for (const char *id : {"a", "b", "c", "d", "p"}) {
        if (!list.empty()) list += ",";
        list += std::string("{\"id\":\"") + id + "\",\"layers\":[{\"files\":{\"C4\":\"" + id + "1.wav\",\"D4\":\"" +
                id + "2.wav\",\"E4\":\"" + id + "3.wav\"}}]}";
      }
      writeText(dir + "/manifest.json", "{\"instruments\":[" + list + "]}");
      e = std::make_unique<Env>(RIG_REPO_DIR "/app", dir + "/manifest.json", 44100, mode);
      e->svc->cache().setLoader([](const rig::samples::LoadRequest &rq) {
        rig::samples::LoadOutcome o;
        rig::samples::Processed p;
        p.channels = 1;
        p.frames = 2560;  // 10 KiB float32 per sample, 30 KiB per instrument
        p.ch[0].assign(p.frames, 0.1f);
        p.natural = p.frames;
        o.buffer = rig::samples::makeStored(p, rq.engineRate, rq.storage);
        o.status = rig::samples::LoadOutcome::Status::Ok;
        return o;
      });
    }
    ~F2() {
      for (yyjson_doc *d : docs) yyjson_doc_free(d);
      std::filesystem::remove_all(dir);
    }
    F2(const F2 &) = delete;
    F2 &operator=(const F2 &) = delete;
    const yyjson_val *song(const char *id) {
      docs.push_back(parse(std::string(R"([{"slots":[{"instrument":{"type":"sampler","id":"user:)") + id +
                           R"("}},null,null,null]}])"));
      return yyjson_doc_get_root(docs.back());
    }
    std::vector<std::string> samples() const {
      std::vector<std::string> out;
      for (const auto &v : e->sink.events)
        if (v.find("\"phase\":\"samples\"") != std::string::npos) out.push_back(v);
      return out;
    }
    /** Decode every sample of sampler `id` outside a preload (as a sampler unit's own load does). */
    void decode(const char *id, int priority = 1) {
      const auto *def = e->svc->registry().find(std::string("user:") + id);
      REQUIRE(def != nullptr);
      for (const auto &L : def->layers)
        for (const auto &smp : L.samples)
          e->svc->cache().requestJob({smp.url, smp.midi, def->decodeOpts}, priority, false, nullptr);
    }
    /** One control tick's samples events (cleared before). */
    std::vector<std::string> tick() {
      e->sink.events.clear();
      e->svc->emitSampleChanges();
      return samples();
    }
  };
  std::string samplesEv(const char *loaded) {
    return std::string(R"({"v":1,"ev":"load","phase":"samples","loaded":)") + loaded + ",\"first\":" + loaded + "}";  // (NEXTSONG: few samples = all are first notes)
  }

  TEST_CASE("Lane F2: eviction at the cache cap reports only the evicted sampler, once, in the next tick") {
    F2 f("_f2evict");
    auto &c = f.e->svc->cache();
    c.setCapBytes(75 * 1024);
    f.e->svc->preload(f.song("p"), "add");  // pinned: never an eviction victim
    f.e->svc->preload(f.song("a"), "none");
    CHECK(f.tick().empty());  // nothing left the cache yet
    CHECK(f.e->svc->sampleStatus(f.song("c")) == R"({"loaded":[false],"failed":[false],"first":[false]})");  // c known: false
    f.e->sink.events.clear();
    // b's three decodes push two of a's (LRU, unpinned) out: its preload says b, the tick after it says a
    f.e->svc->preload(f.song("b"), "none");
    REQUIRE(f.samples().size() == 1);
    CHECK(f.samples()[0] == samplesEv(R"({"user:b":true})"));
    const auto t = f.tick();
    REQUIRE(t.size() == 1);
    CHECK(t[0] == samplesEv(R"({"user:a":false})"));  // not p (pinned, held), not b, not c (unchanged false)
    CHECK(f.e->svc->sampleStatus(f.song("a")) == R"({"loaded":[false],"failed":[false],"first":[false]})");  // the event's truth
    CHECK(f.tick().empty());  // said once
    // a sampler the shim was never told about is never named, even when its buffers go: d decoded by hand, then
    // pushed out by a's re-decode (d unpinned, older)
    f.decode("d");
    f.e->sink.events.clear();
    f.e->svc->preload(f.song("a"), "none");
    REQUIRE(f.samples().size() == 1);
    CHECK(f.samples()[0] == samplesEv(R"({"user:a":true})"));
    const auto t2 = f.tick();  // a's decodes evicted b's samples (and d's): b only, d unknown
    REQUIRE(t2.size() == 1);
    CHECK(t2[0] == samplesEv(R"({"user:b":false})"));
  }

  TEST_CASE("Lane F2: memory pressure reports the trimmed samplers in one event; a trim that changes nothing sends "
            "none") {
    F2 f("_f2mem");
    f.e->svc->preload(f.song("p"), "add");
    f.e->svc->preload(f.song("a"), "none");
    f.e->svc->preload(f.song("b"), "none");
    CHECK(f.tick().empty());
    f.e->model->memoryPressure(1);  // unpinned buffers go: a and b, in one event; p stays
    auto t = f.tick();
    REQUIRE(t.size() == 1);
    CHECK(t[0] == samplesEv(R"({"user:a":false,"user:b":false})"));
    f.e->model->memoryPressure(1);  // nothing left to trim: no event
    CHECK(f.tick().empty());
    f.e->model->memoryPressure(2);  // critical: pins beyond the current song go too (no song plays here)
    t = f.tick();
    REQUIRE(t.size() == 1);
    CHECK(t[0] == samplesEv(R"({"user:p":false})"));
    CHECK(f.e->svc->cache().pins().size() == 3);  // the pins stay (a later re-warm decodes them again)
  }

  TEST_CASE("Lane F2: a rate change reports the samplers it unloaded, then each one a new-rate decode brings back") {
    // realtime mode without an Engine: decodes run on the pool and land when svc->pump() integrates them (the
    // control loop's pumpCache), so a decode can be in flight across ticks
    F2 f("_f2rate", RIG_MODE_REALTIME);
    auto &c = f.e->svc->cache();
    auto settle = [&] {
      for (int i = 0; i < 20000 && c.inflight(); ++i) {
        if (f.e->svc->pump() == 0) std::this_thread::sleep_for(std::chrono::milliseconds(1));
      }
      REQUIRE(c.inflight() == 0);
    };
    f.e->svc->preload(f.song("a"), "add");
    f.e->svc->preload(f.song("b"), "add");
    CHECK(f.e->svc->sampleStatus(f.song("c")) == R"({"loaded":[false],"failed":[false],"first":[false]})");
    f.decode("d");
    settle();
    CHECK(f.tick().empty());
    // the rate change; in the same control call a's unit asks for its samples again at the new rate (as
    // SongGraph::onRateChanged rebuilds a pending plan's samplers right after the services' onRateChanged)
    f.e->svc->onRateChanged(48000);
    f.decode("a", 0);
    REQUIRE(c.inflight() > 0);
    auto t = f.tick();
    REQUIRE(t.size() == 1);
    CHECK(t[0] == samplesEv(R"({"user:a":false,"user:b":false})"));  // c was false already; d was never reported
    // a's decodes land on a later tick: re-read, reported once
    settle();
    t = f.tick();
    REQUIRE(t.size() == 1);
    CHECK(t[0] == samplesEv(R"({"user:a":true})"));
    CHECK(c.engineRate() == 48000);
    CHECK(f.tick().empty());
    // the watch ended with the last decode in flight: a later ordinary decode is the preload's / prepare's to report
    f.decode("c");
    settle();
    CHECK(f.tick().empty());
    // and a rate change with nothing in flight: one event, the watch ends at once
    f.e->svc->onRateChanged(44100);
    t = f.tick();
    REQUIRE(t.size() == 1);
    CHECK(t[0] == samplesEv(R"({"user:a":false})"));  // b false already, c decoded but last reported false
    f.decode("b");
    settle();
    CHECK(f.tick().empty());
  }

  // Review F2 (skeptic; K1/K2): a seeded random walk over everything that changes a sampler's `loaded`: preloads
  // with each pin mode, one-sampler sampleStatus, soft-cap changes, memory pressure 1 and 2, rate changes with a
  // rebuilt unit's decodes in flight, low resource, the playing song + protect, the hard cap refusing decodes, a
  // sampler with a permanently failing sample and one whose every sample fails, My Samples rescans that clear failure
  // marks or change the manifest, a unit holding decoded buffers across a rate change. A shim model applies every
  // event and answer; after each step's ticks every sampler the core told the shim about must read the truth,
  // computed here from the cache's own lookups (not statusOf), and each tick event must name only known ids whose
  // value moved.
  void f2Stress(rig_mode mode, std::uint32_t seed0, int seeds, int steps) {
    if (const char *n = std::getenv("RIG_F2_STRESS_SEEDS")) seeds = std::max(1, std::atoi(n));  // longer local runs
    const char *ids[] = {"a", "b", "c", "d", "e", "f", "g", "h"};
    const std::string dir = tmpDir(mode == RIG_MODE_REALTIME ? "_f2stress_rt" : "_f2stress_off");
    // variant 1 (a rescan after an edit): h is gone and e has a 4th sample
    auto writeManifest = [&](int variant) {
      std::string list;
      for (const char *id : ids) {
        if (variant && id[0] == 'h') continue;
        if (!list.empty()) list += ",";
        list += std::string("{\"id\":\"") + id + "\",\"layers\":[{\"files\":{\"C4\":\"" + id + "1.wav\",\"D4\":\"" +
                id + "2.wav\",\"E4\":\"" + id + "3.wav\"" +
                (variant && id[0] == 'e' ? std::string(",\"F4\":\"e4.wav\"") : std::string()) + "}}]}";
      }
      writeText(dir + "/manifest.json", "{\"instruments\":[" + list + "]}");
    };
    int failures = 0;
    long tickEvents = 0, otherEvents = 0, falseNow = 0, failedNow = 0, refused = 0;
    for (std::uint32_t seed = seed0; seed < seed0 + static_cast<std::uint32_t>(seeds) && failures < 3; ++seed) {
      std::mt19937 rng(seed);
      auto pick = [&](int n) { return static_cast<int>(rng() % static_cast<std::uint32_t>(n)); };
      // 1 MB cap: hard cap 1.5 MB, pin budget 1.27 MB; 8 samplers x 3 samples x 160 KiB = 3.75 MB
      int variant = 0;
      writeManifest(variant);
      Env e(RIG_REPO_DIR "/app", dir + "/manifest.json", 44100, mode, 1);
      auto &c = e.svc->cache();
      auto fixed = std::make_shared<std::atomic<bool>>(false);
      c.setLoader([fixed](const rig::samples::LoadRequest &rq) {
        rig::samples::LoadOutcome o;
        const std::string base = std::filesystem::path(rq.url).filename().generic_string();
        if (!fixed->load() && (base == "f2.wav" || base[0] == 'g')) {
          // a partial decode failure (f's 2nd sample) and a sampler whose every sample fails (g: reads settled)
          o.status = rig::samples::LoadOutcome::Status::Permanent;
          o.error = "bad file";
          return o;
        }
        rig::samples::Processed p;
        p.channels = 1;
        p.frames = 40960;
        p.ch[0].assign(p.frames, 0.1f);
        p.natural = p.frames;
        o.buffer = rig::samples::makeStored(p, rq.engineRate, rq.storage);
        o.status = rig::samples::LoadOutcome::Status::Ok;
        return o;
      });
      std::vector<yyjson_doc *> docs;
      auto songs = [&](const std::vector<int> &which) {
        std::string j = "[";
        for (std::size_t i = 0; i < which.size(); ++i)
          j += std::string(i ? "," : "") + R"({"slots":[{"instrument":{"type":"sampler","id":"user:)" +
               ids[which[i]] + R"("}},null,null,null]})";
        docs.push_back(parse(j + "]"));
        return yyjson_doc_get_root(docs.back());
      };
      std::map<std::string, bool> shim, shimFirst;  // NEXTSONG (D91): `first` is part of the last word
      std::string where;
      auto applyLoaded = [&](const std::string &ev, bool isTick) {
        yyjson_doc *d = parse(ev);
        yyjson_val *ld = yyjson_obj_get(yyjson_doc_get_root(d), "loaded"), *fi = yyjson_obj_get(yyjson_doc_get_root(d), "first");
        std::size_t i, n;
        yyjson_val *k, *v;
        yyjson_obj_foreach(ld, i, n, k, v) {
          const std::string id = yyjson_get_str(k);
          const bool val = yyjson_get_bool(v), first = yyjson_get_bool(yyjson_obj_get(fi, id.c_str()));
          if (val && !first) ++failures;
          if (isTick) {
            auto it = shim.find(id);
            if (it == shim.end() || (it->second == val && shimFirst[id] == first)) {
              ++failures;
              MESSAGE("seed " << seed << " " << where << ": tick event names " << id
                              << (it == shim.end() ? " (never reported)" : " (unchanged)"));
            }
          }
          shim[id] = val;
          shimFirst[id] = first;
        }
        yyjson_doc_free(d);
      };
      auto drainEvents = [&](bool isTick) {
        int n = 0;
        for (const auto &ev : e.sink.events)
          if (ev.find("\"phase\":\"samples\"") != std::string::npos) {
            applyLoaded(ev, isTick);
            ++n;
            ++(isTick ? tickEvents : otherEvents);
          }
        e.sink.events.clear();
        return n;
      };
      auto tick = [&] {
        e.sink.events.clear();
        e.svc->emitSampleChanges();
        if (drainEvents(true) > 1) {
          ++failures;
          MESSAGE("seed " << seed << " " << where << ": more than one samples event in a tick");
        }
      };
      auto truth = [&](const std::string &id) {
        const auto *def = e.svc->registry().find(id);
        if (!def) return true;
        for (const auto &L : def->layers)
          for (const auto &smp : L.samples)
            if (!c.has(smp.url) && c.longOf(smp.url).empty() && !c.failed(smp.url)) return false;
        return true;
      };
      double rate = 44100;
      std::vector<const rig::SampleBuffer *> held;
      for (int step = 0; step < steps && failures < 3; ++step) {
        const int op = pick(14);
        where = "step " + std::to_string(step) + " op " + std::to_string(op);
        switch (op) {
          case 0:
          case 1:
          case 2: {  // preload of 1-3 songs, any pin mode
            std::vector<int> w;
            for (int k = 1 + pick(3); k > 0; --k) w.push_back(pick(8));
            const char *pins[] = {"add", "none", "replace", "auto"};
            e.svc->preload(songs(w), pins[pick(4)]);
            break;
          }
          case 3: {  // the shim's own sampleStatus round for one sampler
            const int i = pick(8);
            const std::string r = e.svc->sampleStatus(songs({i}));
            shim[std::string("user:") + ids[i]] = r.rfind(R"({"loaded":[true])", 0) == 0;
            break;
          }
          case 4: {
            const std::uint64_t caps[] = {300 * 1024, 600 * 1024, 1024 * 1024};
            c.setCapBytes(caps[pick(3)]);
            break;
          }
          case 5:
            e.model->memoryPressure(1 + pick(2));
            break;
          case 6: {  // rate change; half the time a rebuilt unit asks again at the new rate in the same turn
            rate = rate == 44100 ? 48000 : 44100;
            e.svc->onRateChanged(rate);
            if (pick(2)) {
              const auto *def = e.svc->registry().find(std::string("user:") + ids[pick(8)]);
              if (def)
                for (const auto &L : def->layers)
                  for (const auto &smp : L.samples)
                    c.requestJob({smp.url, smp.midi, def->decodeOpts}, 0, false, nullptr);
            }
            break;
          }
          case 7:
            e.svc->setLowResource(pick(2) == 0);
            break;
          case 8: {  // the playing song changes (commit: protect + low-resource pins + rewarm)
            auto &live = e.model->patchMut().slots[0];
            live.present = pick(4) != 0;
            live.instType = "sampler";
            live.instId = std::string("user:") + ids[pick(8)];
            e.svc->onCommit(e.model->patch(), 0);
            break;
          }
          case 9: {  // a switch's protect set (playing + incoming), or none
            if (pick(3) == 0) {
              c.protect(nullptr, 0);
            } else {
              rig::PatchSpec in;
              in.slots[0].present = true;
              in.slots[0].instType = "sampler";
              in.slots[0].instId = std::string("user:") + ids[pick(8)];
              e.svc->protectSwitch(&e.model->patch(), &in);
            }
            break;
          }
          case 10:  // My Samples rescan; sometimes the bad file was fixed meanwhile, sometimes the manifest changed
            if (pick(2)) fixed->store(!fixed->load());
            if (pick(2)) writeManifest(variant ^= 1);
            e.svc->reloadManifests();
            break;
          case 11:
            e.svc->rewarmPins();
            break;
          case 12: {  // a playing unit holds (or lets go of) buffers already decoded: referenced = never evicted,
                      // and a rate change moves them to stale_ (no decode here: acquire takes held buffers only)
            if (pick(3) == 0) {
              for (const auto *b : held) c.release(b, 0);
              held.clear();
            } else {
              const auto *def = e.svc->registry().find(std::string("user:") + ids[pick(8)]);
              if (def)
                for (const auto &L : def->layers)
                  for (const auto &smp : L.samples)
                    if (const auto *b = c.acquire(smp.url)) held.push_back(b);
            }
            break;
          }
          default:  // an idle tick
            break;
        }
        drainEvents(false);
        // control turns until nothing is in flight: pump (integrate decodes), then the tick
        for (int guard = 0; guard < 20000; ++guard) {
          const std::size_t n = e.svc->pump();
          drainEvents(false);  // preload / rewarm completions emit from pump
          tick();
          if (!c.inflight()) break;
          if (n == 0) std::this_thread::sleep_for(std::chrono::microseconds(200));
        }
        tick();
        for (const auto &kv : shim) falseNow += !kv.second;
        failedNow += c.failed(dir + "/f2.wav");
        for (const auto &kv : shim)
          if (kv.second != truth(kv.first)) {
            ++failures;
            MESSAGE("seed " << seed << " " << where << ": " << kv.first << " shim " << kv.second << " truth "
                            << !kv.second);
          }
      }
      refused += c.capRefused();
      for (const auto *b : held) c.release(b, 0);
      for (yyjson_doc *d : docs) yyjson_doc_free(d);
    }
    std::filesystem::remove_all(dir);
    MESSAGE("F2 stress: " << tickEvents << " tick events, " << otherEvents << " other samples events, " << falseNow
                          << " known-false readings, f2 failed at " << failedNow << " steps, " << refused
                          << " hard-cap refusals");
    CHECK(failures == 0);
  }

  TEST_CASE("review F2: seeded stress, offline: every known sampler converges to the truth after each step") {
    f2Stress(RIG_MODE_OFFLINE, 1, 60, 150);
  }

  TEST_CASE("review F2: seeded stress, realtime (decodes on the pool, in flight across ticks)") {
    f2Stress(RIG_MODE_REALTIME, 1001, 25, 120);
  }

  TEST_CASE("live instruments are keyed at their long cap, others at the legacy cap (sustain pin budget)") {
    Env e;
    yyjson_doc *pd = parse(R"([{"slots":[{"instrument":{"type":"sampler","id":"salamander-piano"}},null,null,null]}])");
    auto cold = e.svc->sampleJobs({});  // no patches: nothing
    CHECK(cold.keys.empty());
    rig::PatchSpec p;
    std::string err;
    REQUIRE(rig::parsePatch(yyjson_arr_get_first(yyjson_doc_get_root(pd)), p, &err));
    auto legacy = e.svc->sampleJobs({p});
    REQUIRE(legacy.keys.size() == 90);
    CHECK(legacy.keys[0].find("#max=") == std::string::npos);
    CHECK(legacy.jobs[0].opts.maxSec == 0);
    CHECK(legacy.jobs[0].opts.hasMaxMonoLoss);  // maxMonoLossDb 3 stays
    // the playing song uses the instrument: a long key (maxSec 30 as the JS key suffix)
    auto &live = e.model->patchMut().slots[0];
    live.present = true;
    live.instType = "sampler";
    live.instId = "salamander-piano";
    auto lng = e.svc->sampleJobs({p});
    CHECK(lng.keys[0].size() == legacy.keys[0].size() + 7);
    CHECK(lng.keys[0].find("#max=30") != std::string::npos);
    CHECK(lng.jobs[0].opts.maxSec == 30);
    // protect keys hold both caps of the instrument
    auto prot = e.svc->protectKeys({&p});
    CHECK(prot.size() == 180 + 0);  // 90 legacy + 90 long
    yyjson_doc_free(pd);
  }

  TEST_CASE("memory pressure, low resource and rate change through the service") {
    const std::string dir = tmpDir("_mem");
    writeText(dir + "/manifest.json",
              R"({"instruments":[{"id":"s","layers":[{"files":{"C4":"s1.wav","D4":"s2.wav"}}]}]})");
    Env e(RIG_REPO_DIR "/app", dir + "/manifest.json", 44100);
    auto &c = e.svc->cache();
    c.setLoader([](const rig::samples::LoadRequest &rq) {
      rig::samples::LoadOutcome o;
      rig::samples::Processed p;
      p.channels = 2;
      p.frames = 1000;
      p.ch[0].assign(p.frames, 0.1f);
      p.ch[1].assign(p.frames, 0.1f);
      p.natural = p.frames;
      o.buffer = rig::samples::makeStored(p, rq.engineRate, rq.storage);
      o.status = rig::samples::LoadOutcome::Status::Ok;
      return o;
    });
    yyjson_doc *pd = parse(R"([{"slots":[{"instrument":{"type":"sampler","id":"user:s"}},null,null,null]}])");
    e.svc->preload(yyjson_doc_get_root(pd), "add");
    c.requestJob({dir + "/extra.wav", 60, {}}, 1, false, nullptr);
    CHECK(c.entryCount() == 3);
    e.model->memoryPressure(1);  // Model forwards to services; the pinned song stays
    CHECK(c.entryCount() == 2);
    CHECK(e.sink.saw("memory pressure"));
    e.model->memoryPressure(2);  // critical: pins beyond the current song go too (none is protected here)
    CHECK(c.entryCount() == 0);
    CHECK(c.pins().size() == 2);  // pins stay
    // stats fields mirror _debugStats (decodedMB, pinnedMB, referencedMB, capMB; one decimal)
    const std::string st = e.svc->statsFields();
    CHECK(st.find("\"capMB\":700") != std::string::npos);
    CHECK(st.find("\"decodedMB\":0") != std::string::npos);
    // rate change: stale buffers leave the lookup path
    e.svc->preload(yyjson_doc_get_root(pd), "add");
    CHECK(c.entryCount() == 2);
    e.model->service<rig::CacheService>()->onRateChanged(48000);
    CHECK(c.engineRate() == 48000);
    CHECK(c.entryCount() == 0);
    // low resource: pins follow the playing song only, restored (plus the current) on leaving
    auto &live = e.model->patchMut().slots[0];
    live.present = true;
    live.instType = "sampler";
    live.instId = "user:s";
    c.pinAdd({"/other/pin.mp3"});
    e.svc->setLowResource(true);
    CHECK(c.pins().size() == 2);
    CHECK_FALSE(c.pins().count("/other/pin.mp3"));
    e.svc->setLowResource(false);
    CHECK(c.pins().count("/other/pin.mp3"));
    yyjson_doc_free(pd);
    std::filesystem::remove_all(dir);
  }

  TEST_CASE("pcmOverride: Chromium-decoded PCM through the engine's own load path equals the JS processSample") {
    Dump d;
    if (!d.ok()) {
      MESSAGE("decode-dump not generated: skipped");
      return;
    }
    Env e;
    e.svc->setPcmOverride(dumpDir());
    const auto *sal = e.svc->registry().find("salamander-piano");
    REQUIRE(sal);
    const std::string url = std::string(RIG_REPO_DIR) + "/app/samples/salamander-piano/v4/A4.mp3";  // MIDI 69
    rig::samples::SampleJob job{url, 69, sal->decodeOpts};
    const rig::SampleBuffer *b = nullptr;
    e.svc->cache().requestJob(job, 1, false, [&](const rig::SampleBuffer *x) { b = x; });
    REQUIRE(b);
    rig::io::WavData ref;
    REQUIRE(readDump("proc/salamander-piano__v4__A4.def.wav", ref));
    REQUIRE(b->channels == ref.ch.size());
    REQUIRE(b->frames == ref.frames());
    double mx = 0;
    for (std::size_t c = 0; c < b->channels; ++c)
      for (std::size_t i = 0; i < b->frames; ++i)
        mx = std::max(mx, std::fabs(static_cast<double>(b->f32[c][i]) - static_cast<double>(ref.ch[c][i])));
    std::printf("\n== pcmOverride salamander v4/A4: native engine buffer vs JS processSample: max abs %.3e\n", mx);
    CHECK(mx == 0.0);
    // without the hook the native decoder is used: close, but not bit-identical (decoder + onset)
    Env plain;
    const rig::SampleBuffer *p = nullptr;
    plain.svc->cache().requestJob(job, 1, false, [&](const rig::SampleBuffer *x) { p = x; });
    REQUIRE(p);
    CHECK(p->channels == b->channels);
  }

  TEST_CASE("realtime mode: decodes run on the worker pool, results are integrated by pump() on the control thread") {
    const std::string dir = tmpDir("_rt");
    std::string files;
    const char *names[] = {"C3", "Db3", "D3", "Eb3", "E3", "F3", "Gb3", "G3", "Ab3", "A3", "Bb3", "B3"};
    for (int i = 0; i < 12; ++i)
      files += std::string(i ? "," : "") + "\"" + names[i] + "\":\"s" + std::to_string(i) + ".wav\"";
    writeText(dir + "/manifest.json", R"({"instruments":[{"id":"w","layers":[{"files":{)" + files + "}}]}]}");
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.mode = RIG_MODE_REALTIME;
    cfg.decode_threads = 2;
    cfg.sample_rate = 44100;
    rig::ensureModulesRegistered();
    TestSink sink;
    rig::UnitEnv env;
    env.sampleRate = 44100;
    env.config = &cfg;
    rig::Model model(sink, env);
    auto *svc = static_cast<CacheServiceImpl *>(model.service<rig::CacheService>());
    REQUIRE(svc != nullptr);
    rig::EnginePaths p;
    p.appDir = RIG_REPO_DIR "/app";
    p.userManifest = dir + "/manifest.json";
    model.setPaths(p);
    std::atomic<int> wakes{0};
    std::atomic<std::thread::id> worker{};
    svc->setWake([&] { ++wakes; });
    svc->cache().setLoader([&](const rig::samples::LoadRequest &rq) {
      worker = std::this_thread::get_id();
      std::this_thread::sleep_for(std::chrono::milliseconds(2));
      rig::samples::LoadOutcome o;
      if (rq.url.find("s7.wav") != std::string::npos) {
        o.status = rig::samples::LoadOutcome::Status::Permanent;
        o.error = "corrupt";
        return o;
      }
      rig::samples::Processed pr;
      pr.channels = 1;
      pr.frames = 1024;
      pr.ch[0].assign(pr.frames, 0.2f);
      pr.natural = pr.frames;
      o.buffer = rig::samples::makeStored(pr, rq.engineRate, rq.storage);
      o.status = rig::samples::LoadOutcome::Status::Ok;
      return o;
    });
    yyjson_doc *pd = parse(R"([{"slots":[{"instrument":{"type":"sampler","id":"user:w"}},null,null,null]}])");
    std::string reply;
    svc->preloadAsync(yyjson_doc_get_root(pd), "add", [&](std::string j) { reply = std::move(j); });
    CHECK(reply.empty());  // nothing is integrated before the control thread pumps
    for (int i = 0; i < 5000 && reply.empty(); ++i) {
      if (svc->pump() == 0) std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    REQUIRE_FALSE(reply.empty());
    CHECK(worker.load() != std::this_thread::get_id());  // decoded off the control thread
    CHECK(wakes.load() >= 11);
    CHECK(svc->cache().entryCount() == 11);
    CHECK(svc->sampleStatus(yyjson_doc_get_root(pd)) == R"({"loaded":[true],"failed":[true],"first":[true]})");
    CHECK(sink.saw("corrupt"));
    yyjson_doc_free(pd);
    std::filesystem::remove_all(dir);
  }
}
