// Sound packs a person brings into My Samples (src/files/bring.h); on Windows also the real Recycle Bin.
#define DOCTEST_CONFIG_IMPLEMENT_WITH_MAIN
#include <doctest.h>

#include "bring.h"
#include "pack.h"
#include "store/kit.h"
#if defined(_WIN32)
#include <windows.h>

#include <shellapi.h>

#include "recycle.h"
#endif

using namespace rigwin;
using kit::slurp;
using kit::write;
using rigplug::J;
namespace fs = std::filesystem;
namespace disk = rigplug::disk;

namespace {

const std::atomic<bool> go{false};

std::string list(const std::string &id, const std::string &dir = "v1") {
  return R"({"instruments":[{"id":")" + id + R"(","name":"N","ext":"wav","layers":[{"dir":")" + dir + R"(","notes":["C4"]}]}]})";
}
void makePack(const fs::path &d, const std::string &id, const std::string &audio = "sound") {
  write(d / "manifest.json", list(id));
  write(d / "v1" / "C4.wav", audio);
}
std::vector<std::string> in(const fs::path &d) { return disk::names(d).value_or(std::vector<std::string>()); }

struct Home {
  kit::Temp t;
  fs::path samples = t.p / disk::path("Musik é") / "Samples", bin = t.p / "Bin";
  bool yes = false;
  int asked = 0;
  std::string binSays;
  Home() { rigplug::pack::floor = 0; }
  bring::Tools tools() {
    return {[this](const std::string &) { return ++asked, yes; },
            [this](const fs::path &p) {
              if (!binSays.empty()) return binSays;
              fs::create_directories(bin);
              return disk::move(p, bin / (std::to_string(in(bin).size()) + p.filename().string()));
            }};
  }
  std::vector<bring::Did> bring(const fs::path &p) {
    const bring::Seen s = bring::look(p, samples, go);
    CHECK_MESSAGE(s.why.empty(), s.why);
    std::vector<bring::Did> d;
    for (const bring::Pack &x : s.packs) d.push_back(bring::put(x, samples, tools(), go));
    return d;
  }
};

}  // namespace

TEST_SUITE("win-files") {
  TEST_CASE("a folder: copied, read, and nothing but what belongs in a pack") {
    Home h;
    const fs::path from = h.t.p / disk::path("Flügel é");
    makePack(from, "grand");
    write(from / "setup.exe", "MZ");
    write(from / ".DS_Store", "x");
    write(from / "README.txt", "mine");
    const auto d = h.bring(from);
    REQUIRE(d.size() == 1);
    CHECK_MESSAGE(d[0].how == bring::Did::added, d[0].why);
    CHECK(d[0].sounds == 1);
    CHECK(slurp(h.samples / disk::path("Flügel é") / "v1" / "C4.wav") == "sound");
    CHECK(in(h.samples / disk::path("Flügel é")) == std::vector<std::string>{"README.txt", "manifest.json", "v1"});
    CHECK(in(h.samples) == std::vector<std::string>{"Flügel é"});  // no work folder stays
    CHECK(bring::said(d) == "“Flügel é” is in My Samples: 1 sound. 1 other file in it was not copied.");
    CHECK(slurp(from / "v1" / "C4.wav") == "sound");  // the person's own stays

    const auto again = h.bring(from);
    CHECK(again[0].how == bring::Did::same);
    CHECK(h.asked == 0);
    CHECK(bring::said(again) == "“Flügel é” is in My Samples already.");
  }

  TEST_CASE("another one under the same name: only when asked, and the old one goes to the Recycle Bin whole") {
    Home h;
    makePack(h.samples / "Pad", "pad", "old");
    makePack(h.t.p / "new" / "Pad", "pad", "newer");
    CHECK(h.bring(h.t.p / "new" / "Pad")[0].how == bring::Did::kept);
    CHECK(slurp(h.samples / "Pad" / "v1" / "C4.wav") == "old");
    h.yes = true;
    h.binSays = "it has no room";
    const auto no = h.bring(h.t.p / "new" / "Pad");
    CHECK(no[0].why == "the folder that is there stayed: it has no room");
    CHECK(slurp(h.samples / "Pad" / "v1" / "C4.wav") == "old");
    h.binSays.clear();
    const auto d = h.bring(h.t.p / "new" / "Pad");
    CHECK(d[0].how == bring::Did::replaced);
    CHECK(slurp(h.samples / "Pad" / "v1" / "C4.wav") == "newer");
    CHECK(slurp(h.bin / "0Pad" / "v1" / "C4.wav") == "old");
    CHECK(in(h.samples) == std::vector<std::string>{"Pad"});
    CHECK(bring::said(d) == "“Pad” is in My Samples: 1 sound. The one before is in the Recycle Bin.");
  }

  TEST_CASE("a whole My Samples from another computer: every pack in it, one level or two down") {
    Home h;
    const fs::path from = h.t.p / "Worship Rig";
    makePack(from / "Samples" / "A", "a");
    makePack(from / "Samples" / "B", "b");
    write(from / "Samples" / "B" / "inner" / "manifest.json", list("inner"));  // a list inside a pack is none of its own
    write(from / "Samples" / "Songs only" / "songs" / "one.json",
          R"({"app":"worship-rig","kind":"song","schema":2,"song":{"name":"One","patch":{"slots":[]}}})");
    write(from / "take 1.wav", "a recording");
    const auto d = h.bring(from);
    REQUIRE(d.size() == 3);
    for (const auto &x : d) CHECK_MESSAGE(x.how == bring::Did::added, x.name << ": " << x.why);
    CHECK(in(h.samples) == std::vector<std::string>{"A", "B", "Songs only"});
    CHECK(d[2].songs);
    CHECK(bring::said(d) == "3 packs are in My Samples: 2 sounds and songs.");
    CHECK(bring::look(h.samples / "A", h.samples, go).why == "it is in My Samples already. Rescan finds what is new there");
  }

  TEST_CASE("a zip: Finder's own files passed over, the folder in it or the zip's name") {
    Home h;
    const std::vector<kit::Entry> body = {{"Grand/manifest.json", list("g")}, {"Grand/v1/C4.wav", "a"}, {"__MACOSX/Grand/._C4.wav", "x"},
                                          {"Grand/.DS_Store", "x"}, {"Grand/run.bat", "x"}};
    write(h.t.p / "a.zip", kit::rawZip(body));
    const auto d = h.bring(h.t.p / "a.zip");
    REQUIRE(d.size() == 1);
    CHECK_MESSAGE(d[0].how == bring::Did::added, d[0].why);
    CHECK(d[0].left == 1);
    CHECK(in(h.samples / "Grand") == std::vector<std::string>{"manifest.json", "v1"});
    write(h.t.p / disk::path("Tiefer Baß.zip"), kit::rawZip({{"manifest.json", list("t", "Töne")}, {"Töne/C4.wav", "b"}}));
    CHECK(h.bring(h.t.p / disk::path("Tiefer Baß.zip"))[0].how == bring::Did::added);
    CHECK(slurp(h.samples / disk::path("Tiefer Baß") / disk::path("Töne") / "C4.wav") == "b");
  }

  TEST_CASE("a zip that would write elsewhere, or is damaged, brings nothing") {
    Home h;
    for (const std::string name : {"../out/manifest.json", "/manifest.json", "a\\b/manifest.json", "p/aux.json", "p/C:x.wav", "p/end./x.wav"}) {
      CAPTURE(name);
      write(h.t.p / "bad.zip", kit::rawZip({{"p/manifest.json", list("p")}, {name, "x"}}));
      const auto s = bring::look(h.t.p / "bad.zip", h.samples, go);
      CHECK(s.packs.empty());
      CHECK(s.why.find("add the folder") != std::string::npos);
    }
    write(h.t.p / "link.zip", kit::rawZip({{"p/manifest.json", list("p")}, {"p/v1", "/etc", 0120777}}));
    CHECK(bring::look(h.t.p / "link.zip", h.samples, go).packs.empty());
    std::string z = kit::rawZip({{"p/manifest.json", list("p")}, {"p/v1/C4.wav", "a sound of some length"}});
    z[z.find("a sound")] = 'b';
    write(h.t.p / "bits.zip", z);
    const auto d = h.bring(h.t.p / "bits.zip");
    CHECK(d[0].how == bring::Did::refused);
    CHECK(d[0].why == "p/v1/C4.wav is damaged");
    CHECK(in(h.samples).empty());
  }

  TEST_CASE("what isn't a pack is said, and leaves nothing behind") {
    Home h;
    write(h.t.p / "pads" / "C.wav", "a");
    CHECK(bring::look(h.t.p / "pads", h.samples, go).pads);
    write(h.t.p / "empty" / "x.txt", "a");
    CHECK(bring::look(h.t.p / "empty", h.samples, go).why == "there is no sound pack in it (a folder with a manifest.json and its sounds)");
    write(h.t.p / "loose.zip", kit::rawZip({{"C.wav", "a"}}));
    CHECK(bring::look(h.t.p / "loose.zip", h.samples, go).why == "it holds sounds but no manifest.json, which says how they make an instrument");
    write(h.t.p / "a.pdf", "a");
    CHECK(bring::look(h.t.p / "a.pdf", h.samples, go).why == "that is neither a folder nor a zip");
    CHECK(bring::look(h.t.p / "gone", h.samples, go).why == "it is no longer there");
    kit::folder(h.t.p / "plug", "org.example.x");
    CHECK(h.bring(h.t.p / "plug")[0].why == "that is a plugin: add it in Settings › Plugins");
    write(h.t.p / "broken" / "manifest.json", "{");
    CHECK(h.bring(h.t.p / "broken")[0].how == bring::Did::refused);
    write(h.t.p / "half" / "manifest.json", list("half", "nowhere"));
    CHECK(h.bring(h.t.p / "half")[0].how == bring::Did::refused);
    CHECK(in(h.samples).empty());
  }

  TEST_CASE("a sound another pack has under the same id: said, or refused when it is all there is") {
    Home h;
    makePack(h.samples / "Mine", "a");
    makePack(h.t.p / "Copy", "a");
    CHECK(h.bring(h.t.p / "Copy")[0].why == "My Samples has this sound already, in another folder");
    write(h.t.p / "Two" / "manifest.json", R"({"instruments":[{"id":"a","ext":"wav","layers":[{"dir":"v1","notes":["C4"]}]},)"
                                           R"({"id":"b","ext":"wav","layers":[{"dir":"v1","notes":["C4"]}]}]})");
    write(h.t.p / "Two" / "v1" / "C4.wav", "s");
    const auto d = h.bring(h.t.p / "Two");
    CHECK(d[0].how == bring::Did::added);
    CHECK(bring::said(d) == "“Two” is in My Samples: 2 sounds. 1 sound doesn’t show, because another pack has the same.");
  }

  TEST_CASE("the app closes in the middle: nothing half stays") {
    Home h;
    makePack(h.t.p / "P", "p");
    const auto s = bring::look(h.t.p / "P", h.samples, go);
    const std::atomic<bool> stop{true};
    CHECK(bring::put(s.packs[0], h.samples, h.tools(), stop).how == bring::Did::refused);
    CHECK(in(h.samples).empty());
  }

#if defined(_WIN32)
  TEST_CASE("the real Recycle Bin: a folder with a long path goes there whole; what can't go stays") {
    kit::Temp t;
    const fs::path d = t.p / disk::path("Zu löschen é");
    write(d / "a" / "x.wav", "x");
    SHQUERYRBINFO before{}, after{};
    before.cbSize = after.cbSize = sizeof before;
    SHQueryRecycleBinW(nullptr, &before);
    const std::string why = recycle(disk::deep(d));
    CHECK_MESSAGE(why.empty(), why);
    CHECK_FALSE(disk::look(d).there);
    SHQueryRecycleBinW(nullptr, &after);
    MESSAGE("in the Bin: " << before.i64NumItems << " -> " << after.i64NumItems);
    CHECK(after.i64NumItems == before.i64NumItems + 1);
    CHECK_FALSE(recycle(t.p / "not there").empty());
    // held by somebody: it stays, all of it
    const fs::path held = t.p / "held";
    write(held / "a.wav", "a");
    write(held / "b.wav", "b");
    const HANDLE f = CreateFileW((held / "b.wav").c_str(), GENERIC_READ, 0, nullptr, OPEN_EXISTING, 0, nullptr);
    const std::string stays = recycle(held);
    CloseHandle(f);
    CHECK_FALSE(stays.empty());
    MESSAGE("held: " << stays);
    CHECK(disk::look(held / "a.wav").there);
  }
#endif
}
