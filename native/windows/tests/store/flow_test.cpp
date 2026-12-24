// Plugins whole: the page's calls against a catalogue and downloads made here, with a UI thread that is this test and
// runs that only note what they are told.
#include <chrono>
#include <deque>
#include <mutex>
#include <thread>

#include "autoupdate.h"
#include "doctest.h"
#include "kit.h"
#include "net.h"
#include "pack.h"
#include "store.h"

using namespace rigplug;
using namespace kit;

namespace {

/** Addresses with what is there; nothing else answers. */
struct FakeNet final : Net {
  std::mutex m;
  std::map<std::string, std::string> files;
  std::vector<std::string> asked;
  int gets = 0;
  void put(const std::string &url, std::string bytes) {
    const std::lock_guard l(m);
    files[url] = std::move(bytes);
  }
  Answer get(const std::string &url, const std::string &, const std::string &, const Allowed &allowed, std::size_t max, int) override {
    const std::lock_guard l(m);
    ++gets;
    if (!allowed(url)) return {0, "", "refused", ""};
    const auto it = files.find(url);
    if (it == files.end()) return {0, "", "the server could not be reached", ""};
    if (it->second.size() > max) return {0, "", "too large", ""};
    return {200, it->second, "", ""};
  }
  std::string download(const std::string &url, const std::string &, const Allowed &allowed, const fs::path &file, std::int64_t max,
                       int, const std::atomic<bool> &cancelled, const std::function<void(std::int64_t)> &progress) override {
    std::string bytes;
    {
      const std::lock_guard l(m);
      asked.push_back(url);
      if (!allowed(url)) return "refused";
      const auto it = files.find(url);
      if (it == files.end()) return "HTTP 404";
      bytes = it->second;
    }
    if (cancelled) return "cancelled";
    if (static_cast<std::int64_t>(bytes.size()) > max) return "it is larger than it should be";
    progress(static_cast<std::int64_t>(bytes.size()));
    return disk::writeOver(file, bytes);
  }
};

struct FakeRuns final : Runs {
  std::set<std::string> live_;
  std::vector<std::string> said;
  bool busy_ = false, paused_ = false;
  RunView view(const std::string &id) override {
    RunView v;
    v.state = live_.contains(id) ? "running" : "stopped";
    return v;
  }
  std::string start(const Installed &p, bool) override {
    live_.insert(p.id());
    said.push_back("start " + p.id() + " " + p.manifest->version);
    return "";
  }
  void stop(const std::string &id, const std::string &reason, std::function<void()> done) override {
    if (live_.erase(id)) said.push_back("stop " + id + " " + reason);
    done();
  }
  void forget(const std::string &) override {}
  bool live(const std::string &id) override { return live_.contains(id); }
  bool changing(const std::string &) override { return false; }
  bool busy(const std::string &) override { return busy_; }
  bool paused() override { return paused_; }
  void settingsChanged(const std::string &id, const J &all) override { said.push_back("settings " + id + " " + all.sorted()); }
  void packChanged(const std::string &id, const std::string &json) override { said.push_back("pack " + id + " " + json); }
  void instrumentsChanged() override {}
  void listChanged() override {}
};

const std::string kCat = "http://127.0.0.1:1/index.json", kHome = "http://127.0.0.1:1/";
const std::string kId = "org.example.flow";

struct App {
  Temp t;
  std::shared_ptr<FakeNet> net = std::make_shared<FakeNet>();
  FakeRuns runs;
  std::mutex m;
  std::deque<std::function<void()>> todo;
  std::multimap<std::chrono::steady_clock::time_point, std::function<void()>> timers;
  std::vector<std::string> page, logged, binned;
  bool quiet = false, updates = true;
  int rescans = 0, seq = 0;
  Services s;
  std::optional<Plugins> p;
  fs::path samples = t.p / "Samples", picked;

  explicit App(bool persist = false) {
    s.root = t.p / "Plugins";
    s.persist = persist;
    s.rigVersion = "2.9.0";
    s.userAgent = "test";
    s.net = net;
    s.testCatalogue = kCat;
    s.testDownloads = kHome;
    s.post = [this](std::function<void()> f) {
      const std::lock_guard l(m);
      todo.push_back(std::move(f));
    };
    s.later = [this](int ms, std::function<void()> f) {
      timers.emplace(std::chrono::steady_clock::now() + std::chrono::milliseconds(ms), std::move(f));
    };
    s.page = [this](const std::string &fn, const std::string &args) { page.push_back(fn + args); };
    s.askPage = [this](const std::string &, const std::string &, std::function<void(std::string)> f) {
      s.post([this, f] { f(quiet ? "true" : "false"); });
    };
    s.log = [this](const std::string &l) {
      const std::lock_guard g(m);
      logged.push_back(l);
    };
    s.pickFolder = [this](std::function<void(fs::path)> f) { f(picked); };
    s.recycle = [this](const fs::path &d) {
      const std::lock_guard l(m);
      binned.push_back(disk::utf8(d.filename()));
      disk::remove(d);
      return std::string();
    };
    s.sampleRoots = [this] { return std::vector<fs::path>{samples}; };
    s.rescanSamples = [this] { ++rescans; };
    s.updatesEnabled = [this] { return updates; };
    begin();
  }
  ~App() { p.reset(); }
  void begin() {
    p.reset();
    p.emplace(s, runs);
    p->launch(false);
  }
  /** Runs what was posted until `ok`, or 10 s. */
  bool until(const std::function<bool()> &ok) {
    const auto end = std::chrono::steady_clock::now() + std::chrono::seconds(10);
    while (!ok()) {
      std::function<void()> f;
      {
        const std::lock_guard l(m);
        if (!todo.empty()) {
          f = std::move(todo.front());
          todo.pop_front();
        }
      }
      if (f) {
        f();
        continue;
      }
      if (!timers.empty() && timers.begin()->first <= std::chrono::steady_clock::now()) {
        f = std::move(timers.begin()->second);
        timers.erase(timers.begin());
        f();
        continue;
      }
      if (std::chrono::steady_clock::now() > end) return false;
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    return true;
  }
  void rest(int ms = 80) {
    const auto end = std::chrono::steady_clock::now() + std::chrono::milliseconds(ms);
    until([&] { return std::chrono::steady_clock::now() > end; });
  }
  J call(const std::string &method, const J &body = J::obj()) {
    std::optional<std::string> a;
    p->handle(method, body, [&](std::string r) { a = std::move(r); });
    REQUIRE_MESSAGE(until([&] { return a.has_value(); }), method);
    return *J::parse(*a);
  }
  J id(const std::string &i = kId) { return J::obj({{"id", i}}); }
  J row(const std::string &i = kId) {
    const J l = call("pluginList");
    for (const J &x : l["plugins"].items())
      if (x["id"].str() == i) return x;
    return J();
  }
  bool logs(const std::string &part) {
    const std::lock_guard l(m);
    return std::any_of(logged.begin(), logged.end(), [&](const std::string &x) { return has(x, part); });
  }

  /** A signed package at its address; its catalogue entry. */
  J publish(const std::string &version, const J &perms = notify(), const J &more = J::obj(), const std::string &i = kId) {
    const fs::path d = t.p / "made";
    folder(d, i, version, perms);
    J o = *J::parse(slurp(d / "manifest.json"));
    for (const J::Field &f : more.fields()) o.set(f.first, f.second.null() ? J() : f.second);
    write(d / "manifest.json", o.dump());
    if (o["kind"].str() == "content") {
      fs::remove(d / "main.js");
      disk::remove(d / "lib");
    }
    sign(d, i, version);
    std::vector<Entry> e;
    const files::Listing l = *files::list(d);
    for (const std::string &f : l.files) e.push_back({f, slurp(disk::join(d, f))});
    const std::string zip = rawZip(e), url = kHome + i + "-" + version + ".zip";
    net->put(url, zip);
    J r = entry(i, version, "2.0.0", url);
    r.set("zip", J::obj({{"url", url}, {"sha256", sha256(zip)}, {"size", zip.size()}}));
    if (o.has("soundPack"))
      r.set("kind", o["kind"]).set("soundPack", J::obj({{"name", o["soundPack"]["name"]}, {"version", o["soundPack"]["version"]}, {"size", o["soundPack"]["size"]}}));
    return r;
  }
  void serve(std::vector<J> plugins, const J &revoked = J::arr(), std::vector<J> packs = {}) {
    J c = catalog(std::move(plugins), ++seq, revoked);
    if (!packs.empty()) c.set("packs", J::arr(std::move(packs)));
    net->put(kCat, signCatalog(c));
  }
  J refresh() { return call("pluginCatalog", J::obj({{"refresh", true}})); }
  void allow(const std::string &i = kId) {
    const J r = row(i);
    REQUIRE(call("pluginApprove", J::obj({{"id", i}, {"version", r["version"]}, {"permissions", r["permissions"]}}))["ok"].yes());
  }
};

/** A folder of sounds as `soundPack` names it, and its zip. */
struct Sounds {
  std::map<std::string, std::string> files;
  std::string zip, url;
  explicit Sounds(App &a, const std::string &what = "ding", const std::string &version = "1.0.0")
      : files{{"manifest.json", R"({"instruments":[{"id":"bell-)" + what + R"(","layers":[{"dir":"bell"}]}]})"}, {"bell/C4.wav", what}},
        url(kHome + "sounds-" + version + ".zip"), version_(version) {
    std::vector<Entry> e;
    for (const auto &[k, v] : files) e.push_back({"Test sounds/" + k, v});
    zip = rawZip(e);
    a.net->put(url, zip);
  }
  J spec(const J &earlier = J::arr()) const {
    pack::Files f;
    std::size_t n = 0;
    for (const auto &[k, v] : files) f[k].sha = sha256(v), n += v.size();
    return J::obj({{"name", "Test sounds"}, {"version", version_}, {"files", pack::digest(f)}, {"bytes", n}, {"earlier", earlier},
                   {"url", url}, {"sha256", sha256(zip)}, {"size", zip.size()}});
  }

 private:
  std::string version_;
};

}  // namespace

TEST_SUITE("store-flow") {
  TEST_CASE("from the catalogue: installed off, allowed, running; updated at a quiet moment, and only then") {
    App a;
    a.serve({a.publish("1.0.0")});
    a.updates = false;
    J v = a.refresh();
    CHECK(v["off"].yes());
    CHECK(v["error"]["code"].str() == "off");
    CHECK(a.net->gets == 0);  // off is off: not one request
    a.updates = true;
    v = a.refresh();
    REQUIRE(v["available"].size() == 1);
    CHECK(v["available"].at(0)["state"].str() == "install");
    const J in = a.call("pluginInstallAvailable", a.id());
    REQUIRE_MESSAGE(in["ok"].yes(), in.dump());
    CHECK_FALSE(a.row()["enabled"].yes());
    CHECK(a.row()["autoUpdate"].yes());
    CHECK(a.row()["updatesFrom"].str() == "catalogue");
    CHECK(a.call("pluginSetEnabled", J::obj({{"id", kId}, {"on", true}}))["error"].str() == "needs approval");
    CHECK(a.p->start(kId, true) == "not enabled");
    CHECK_FALSE(a.call("pluginApprove", J::obj({{"id", kId}, {"version", "1.0.0"}, {"permissions", J::obj()}}))["ok"].yes());
    a.allow();
    CHECK(a.p->start(kId, true).empty());
    CHECK(a.call("pluginInstallAvailable", a.id())["code"].str() == "installed");

    a.serve({a.publish("1.1.0")});
    a.refresh();
    a.rest();
    CHECK(a.row()["version"].str() == "1.0.0");
    CHECK(a.row()["update"]["pending"].yes());
    a.quiet = true;
    a.runs.busy_ = true;  // it plays
    a.refresh();
    a.rest();
    CHECK(a.row()["version"].str() == "1.0.0");
    a.runs.busy_ = false;
    a.p->handle("pluginSetAutoUpdate", J::obj({{"id", kId}, {"on", false}}), [](std::string) {});
    a.rest();
    CHECK(a.row()["update"]["pending"].isBool());
    CHECK_FALSE(a.row()["update"]["pending"].yes());
    CHECK(a.row()["version"].str() == "1.0.0");
    a.p->handle("pluginSetAutoUpdate", J::obj({{"id", kId}, {"on", true}}), [](std::string) {});
    REQUIRE(a.until([&] { return a.logs("updated to 1.1.0"); }));
    a.rest();
    const J r = a.row();
    CHECK(r["version"].str() == "1.1.0");
    CHECK(r["enabled"].yes());
    CHECK(r["state"].str() == "running");  // as it was
    CHECK(r["lastUpdate"]["version"].str() == "1.1.0");
    CHECK(a.runs.said == std::vector<std::string>{"start " + kId + " 1.0.0", "stop " + kId + " reload", "start " + kId + " 1.1.0"});
    CHECK(std::count_if(a.page.begin(), a.page.end(), [](const std::string &x) { return x.starts_with("pluginUpdated"); }) == 1);
    CHECK(disk::names(a.s.root / kId)->size() == 2);  // 1.1.0 and its record: nothing half done is left
  }

  TEST_CASE("an update that asks for more waits for the user; what isn't as signed never comes in") {
    App a;
    a.quiet = true;
    a.serve({a.publish("1.0.0")});
    a.refresh();
    a.call("pluginInstallAvailable", a.id());
    a.allow();
    const J more = J::obj({{"notify", true}, {"actions", J::arr({"panic"})}});
    a.serve({a.publish("1.1.0", more)});
    a.refresh();
    REQUIRE(a.until([&] { return a.logs("asks for more"); }));
    CHECK(a.row()["version"].str() == "1.0.0");
    CHECK(a.row()["update"]["needsApproval"].yes());
    CHECK(a.call("pluginInstallAvailable", a.id())["ok"].yes());
    CHECK_FALSE(a.row()["enabled"].yes());
    CHECK(a.row()["approved"].dump() == R"({"notify":true})");  // the sheet asks for what is new

    a.call("pluginSetAutoUpdate", J::obj({{"id", kId}, {"on", false}}));  // no download of its own in between
    J e = a.publish("1.2.0");
    a.net->put(e["zip"]["url"].str(), "something else");
    a.serve({e});
    a.refresh();
    CHECK(a.call("pluginInstallAvailable", a.id())["code"].str() == "checksum");
    e = a.publish("1.2.0");
    J other = a.publish("1.2.0", notify(), J::obj(), "org.example.other");
    e.set("zip", other["zip"]);  // a signed package, but another plugin's
    a.serve({e});
    a.refresh();
    CHECK(has(a.call("pluginInstallAvailable", a.id())["error"].str(), "the package is org.example.other"));
    CHECK(a.row()["version"].str() == "1.1.0");
    a.net->put(kCat, signCatalog(catalog({}, 1)));
    CHECK(a.refresh()["error"]["code"].str() == "rollback");
    a.net->put(kCat, signCatalog(catalog({}, 99), kit::other));
    CHECK(a.refresh()["error"]["code"].str() == "bad-signature");
    CHECK(a.call("pluginCatalog")["available"].size() == 1);  // the last good one stands
  }

  TEST_CASE("withdrawn: stopped, off, and refused from everywhere; removed whole") {
    App a;
    a.serve({a.publish("1.0.0")});
    a.refresh();
    a.call("pluginInstallAvailable", a.id());
    a.allow();
    a.p->start(kId, true);
    a.serve({}, J::arr({J::obj({{"id", kId}, {"versions", J::arr({"1.0.0", "0.9.0"})}})}));
    a.refresh();
    const J r = a.row();
    CHECK(r["revoked"].yes());
    CHECK_FALSE(r["enabled"].yes());
    CHECK(has(r["blocked"].str(), "withdrawn"));
    CHECK(a.runs.live_.empty());
    CHECK(has(a.call("pluginSetEnabled", J::obj({{"id", kId}, {"on", true}}))["error"].str(), "withdrawn"));
    CHECK(a.call("pluginRemove", a.id())["ok"].yes());
    CHECK(a.row().none());
    folder(a.t.p / "own", kId, "0.9.0");
    a.picked = a.t.p / "own";
    CHECK(a.call("pluginInstallFromFolder")["code"].str() == "revoked");
    a.picked = fs::path();
    CHECK(a.call("pluginInstallFromFolder")["cancelled"].yes());
  }

  TEST_CASE("what was kept: the yes, the catalogue and its withdrawals, over a restart without a network") {
    App a(true);
    a.s.testCatalogue.clear();  // only a real catalogue is kept
    a.s.testDownloads.clear();
    a.s.testKey = unit.spec("test-unit");
    a.net->put(Catalog::kUrl, signCatalog(catalog({entry(kId, "1.0.0")}, 5, J::arr({J::obj({{"id", kId}, {"versions", J::arr({"0.5.0"})}})}))));
    a.begin();
    folder(a.t.p / "own", kId, "0.4.0");
    a.picked = a.t.p / "own";
    REQUIRE(a.call("pluginInstallFromFolder")["ok"].yes());
    CHECK(a.row()["fromFolder"].yes());
    CHECK(a.row()["canReload"].yes());
    CHECK(a.row()["autoUpdate"].isBool());
    CHECK_FALSE(a.row()["autoUpdate"].yes());  // a folder's switch is off by itself
    a.allow();
    CHECK(a.refresh()["seq"].num() == 5);
    CHECK(a.call("pluginCatalog")["available"].at(0)["state"].str() == "folder");
    CHECK(a.call("pluginInstallAvailable", a.id())["code"].str() == "origin");
    a.p->quit();
    a.net->files.clear();
    a.runs.live_.clear();
    a.begin();
    CHECK(a.runs.live_.contains(kId));  // enabled ones start with the app
    CHECK(a.call("pluginCatalog")["seq"].num() == 5);
    folder(a.t.p / "own", kId, "0.5.0");
    CHECK(a.call("pluginReload", a.id())["code"].str() == "revoked");
    folder(a.t.p / "own", "org.example.other");
    CHECK(a.call("pluginReload", a.id())["code"].str() == "other-plugin");
  }

  TEST_CASE("an unsigned plugin's folder: with its switch on, a newer version that has settled goes in") {
    const double was = autoupdate::FolderWatch::settle;
    autoupdate::FolderWatch::settle = 0.1;
    App a;
    a.quiet = true;
    folder(a.t.p / "own", kId, "1.0.0");
    a.picked = a.t.p / "own";
    a.call("pluginInstallFromFolder");
    a.allow();
    folder(a.t.p / "own", kId, "1.1.0", notify(), "newer();");
    a.refresh();
    a.rest(300);
    CHECK(a.row()["version"].str() == "1.0.0");
    CHECK(a.call("pluginSetAutoUpdate", J::obj({{"id", kId}, {"on", true}}))["ok"].yes());
    CHECK(a.until([&] { return a.logs("updated to 1.1.0"); }));
    CHECK(a.row()["enabled"].yes());
    CHECK(a.row()["updatesFrom"].str() == "folder");
    autoupdate::FolderWatch::settle = was;
  }

  TEST_CASE("sounds that come with a plugin: asked for, fetched, in My Samples; kept up to date; to the Recycle Bin") {
    App a;
    a.call("pluginWatch", J::obj({{"on", true}}));
    const Sounds one(a);
    const J api = J::obj({{"api", "1.6"}, {"soundPack", one.spec()}});
    a.serve({a.publish("1.0.0", notify(), api)});
    a.refresh();
    REQUIRE(a.call("pluginInstallAvailable", a.id())["ok"].yes());
    CHECK(a.row()["soundPack"]["state"].str() == "missing");
    CHECK(a.row()["soundPack"]["wanted"].null());
    CHECK(a.row()["soundPack"]["can"].yes());
    a.rest();
    CHECK_FALSE(fs::exists(a.samples / "Test sounds"));  // nothing is fetched unasked
    const J r = a.row();
    a.call("pluginApprove", J::obj({{"id", kId}, {"version", "1.0.0"}, {"permissions", r["permissions"]}, {"sounds", true}}));
    REQUIRE(a.until([&] { return a.rescans == 1; }));
    a.rest();
    CHECK(slurp(a.samples / "Test sounds/bell/C4.wav") == "ding");
    CHECK(a.row()["soundPack"]["state"].str() == "ready");
    CHECK(disk::names(a.samples) == std::vector<std::string>{"Test sounds"});  // no work folder is left
    const J ids = a.call("pluginPackInstruments", a.id());
    CHECK(ids["known"].yes());
    CHECK(ids["ids"].dump() == R"(["bell-ding"])");

    // the next version brings other sounds: both go in at once
    a.p->start(kId, true);
    const Sounds two(a, "dong", "1.1.0");
    a.serve({a.publish("1.1.0", notify(), J::obj({{"api", "1.6"}, {"soundPack", two.spec()}}))});
    a.quiet = true;
    a.refresh();
    REQUIRE(a.until([&] { return a.rescans == 2; }));
    a.rest();
    CHECK(a.row()["version"].str() == "1.1.0");
    CHECK(slurp(a.samples / "Test sounds/bell/C4.wav") == "dong");
    CHECK(a.row()["soundPack"]["state"].str() == "ready");

    // the user's hand in it: left alone, and only their word replaces it
    write(a.samples / "Test sounds/bell/D4.wav", "mine");
    a.call("pluginInstrumentsChanged");
    a.rest();
    CHECK(a.row()["soundPack"]["state"].str() == "changed");
    a.call("pluginPackGet", a.id());
    a.rest();
    CHECK(slurp(a.samples / "Test sounds/bell/D4.wav") == "mine");
    a.call("pluginPackReplace", a.id());
    REQUIRE(a.until([&] { return a.rescans == 3; }));
    CHECK(a.binned == std::vector<std::string>{"Test sounds"});
    a.rest();
    CHECK_FALSE(fs::exists(a.samples / "Test sounds/bell/D4.wav"));
    CHECK(a.call("pluginRemove", J::obj({{"id", kId}, {"sounds", true}}))["ok"].yes());
    CHECK(a.binned.size() == 2);
    CHECK_FALSE(fs::exists(a.samples / "Test sounds"));
  }

  TEST_CASE("sounds: gone from the address, no room, another folder's names") {
    App a;
    const Sounds one(a);
    a.serve({a.publish("1.0.0", notify(), J::obj({{"api", "1.6"}, {"soundPack", one.spec()}}))});
    a.refresh();
    a.call("pluginInstallAvailable", a.id());
    a.allow();
    const auto why = [&] {
      a.call("pluginPackGet", a.id());
      a.rest();
      return a.row()["soundPack"]["why"].str();
    };
    a.net->put(one.url, "cut");
    CHECK(has(why(), "isn’t what was signed"));
    a.net->files.erase(one.url);
    CHECK(has(why(), "404"));
    a.net->put(one.url, one.zip);
    const std::int64_t was = pack::floor;
    pack::floor = 1ll << 60;
    CHECK(has(why(), "enough room"));
    pack::floor = was;
    write(a.samples / "Mine/manifest.json", R"({"instruments":[{"id":"bell-ding","layers":[{"dir":"x"}]}]})");
    write(a.samples / "Mine/x/C4.wav", "another recording");
    CHECK(has(why(), "your folder “Mine” has 1 other sound"));
    disk::remove(a.samples / "Mine");
    CHECK(why().empty());
    CHECK(a.row()["soundPack"]["state"].str() == "ready");
    CHECK(disk::names(a.samples) == std::vector<std::string>{"Test sounds"});
  }

  TEST_CASE("More sounds: a sound pack by itself, and only its sounds") {
    App a;
    const Sounds one(a);
    const J more = J::obj({{"api", "1.7"}, {"kind", "content"}, {"entry", nullptr}, {"integration", nullptr}, {"soundPack", one.spec()}});
    a.serve({}, J::arr(), {a.publish("1.0.0", J::obj(), more, "org.example.grand")});
    const J v = a.refresh();
    REQUIRE_MESSAGE(v["packs"].size() == 1, v.dump());
    CHECK(v["available"].size() == 0);
    const J in = a.call("pluginInstallAvailable", a.id("org.example.grand"));
    REQUIRE_MESSAGE(in["ok"].yes(), in.dump());
    REQUIRE(a.until([&] { return a.rescans == 1; }));
    CHECK(slurp(a.samples / "Test sounds/bell/C4.wav") == "ding");
    CHECK(a.p->start("org.example.grand", true) == "a sound pack runs no code");
  }

  TEST_CASE("a plugin's own sounds are each looked at once, all of them, and one bad one refuses it") {
    App a;
    std::atomic<int> looked{0};
    a.s.checkSound = [&](const fs::path &p, std::int64_t) -> Result<SoundInfo> {
      ++looked;
      if (slurp(p) == "bad") return Error{"invalid", "it is damaged"};
      return SoundInfo{480, 3, 48000, 1};
    };
    a.begin();
    a.picked = a.t.p / "own";
    folder(a.picked, kId);
    J m = *J::parse(slurp(a.picked / "manifest.json")), list = J::arr();
    for (int i = 0; i < 40; ++i) {
      const std::string n = std::to_string(i);
      list.push(J::obj({{"id", "s" + n}, {"file", "s/" + n + ".wav"}, {"label", n}}));
      write(a.picked / "s" / (n + ".wav"), "ok" + n);
    }
    write(a.picked / "manifest.json", m.set("api", "1.6").set("sounds", list).set("permissions", J::obj({{"sounds", true}})).dump());
    REQUIRE(a.call("pluginInstallFromFolder")["ok"].yes());
    CHECK(looked == 40);
    CHECK(a.p->load(kId)->sounds.size() == 40);
    CHECK(a.p->load(kId)->sounds.at("s39").rate == 48000);
    write(a.picked / "s/33.wav", "bad");
    CHECK(has(a.call("pluginReload", a.id())["error"].str(), "the sound s/33.wav can’t be used: it is damaged"));
    CHECK(a.p->load(kId));  // the one that was there stays
  }

  TEST_CASE("the settings form: saved, sent to the run, and never a secret back") {
    App a;
    a.serve({a.publish("1.0.0", notify(), *J::parse(R"({"settings":[{"key":"n","type":"number","label":"N","default":1},
      {"key":"pw","type":"secret","label":"P","required":true}]})"))});
    a.refresh();
    a.call("pluginInstallAvailable", a.id());
    a.allow();
    CHECK(has(a.p->start(kId, true), "fill in its settings first: P"));
    CHECK(a.call("pluginSetSettings", *J::parse(R"({"id":"org.example.flow","values":{"pw":"x"}})"))["key"].str() == "pw");
    CHECK(a.call("pluginSetSettings", *J::parse(R"({"id":"org.example.flow","values":{"n":4},"secrets":{"pw":"hush"}})"))["ok"].yes());
    CHECK(a.runs.said.back() == "settings " + kId + R"( {"n":4,"pw":"hush"})");
    const J v = a.call("pluginSettings", a.id());
    CHECK(v.dump().find("hush") == std::string::npos);
    CHECK(v["secrets"]["pw"].yes());
    CHECK(a.p->start(kId, true).empty());
    CHECK(a.p->settings(*a.p->load(kId))["pw"].str() == "hush");
    a.runs.paused_ = true;
    CHECK(a.p->start(kId, true) == "Pause all plugins is on");
  }
}
