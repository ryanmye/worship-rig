// The app's own updater (src/update): which releases it sees, what it accepts, and how it ends.
#include <deque>
#include <mutex>
#include <thread>

#include "doctest.h"
#include "kit.h"
#include "update.h"

using namespace kit;
using rigplug::J;

namespace {

J tagged(const std::string &tag, const std::string &setup = "Worship-Rig-Windows-x64-alpha-setup.exe", const std::string &bytes = "MZ setup",
          bool sums = true) {
  J a = J::arr({J::obj({{"name", setup}, {"size", bytes.size()}, {"digest", "sha256:" + rigplug::sha256(bytes)},
                        {"browser_download_url", "https://evil.example/x.exe"}})});
  if (sums) a.push(J::obj({{"name", "SHA256SUMS"}, {"size", 90}}));
  return J::obj({{"tag_name", tag}, {"prerelease", true}, {"draft", false}, {"html_url", "https://evil.example/"}, {"assets", a}});
}

struct Web final : rigplug::Net {
  std::mutex m;
  std::map<std::string, std::string> files;
  int gets = 0;
  rigplug::Answer get(const std::string &url, const std::string &, const std::string &, const Allowed &ok, std::size_t, int) override {
    const std::lock_guard l(m);
    ++gets;
    if (!ok(url) || !files.contains(url)) return {0, "", "no", ""};
    return {200, files[url], "", "59"};
  }
  std::string download(const std::string &url, const std::string &, const Allowed &ok, const fs::path &file, std::int64_t max, int,
                       const std::atomic<bool> &, const std::function<void(std::int64_t)> &bar) override {
    const std::lock_guard l(m);
    if (!ok(url)) return "refused";
    if (!files.contains(url)) return "HTTP 404";
    if (static_cast<std::int64_t>(files[url].size()) > max) return "it is larger than it should be";
    bar(static_cast<std::int64_t>(files[url].size()));
    return rigplug::disk::writeOver(file, files[url]);
  }
};

struct Up {
  Temp t;
  std::shared_ptr<Web> web = std::make_shared<Web>();
  std::mutex m;
  std::deque<std::function<void()>> todo;
  std::vector<std::string> opened;
  int closed = 0, checks = 0;
  rigup::Services s;
  std::optional<rigup::Updates> u;
  const std::string dl = std::string(rigup::kReleases) + "/download/windows-2.9.0-alpha.2/", name = "Worship-Rig-Windows-x64-alpha-setup.exe";

  explicit Up(bool installed = true) {
    s.version = "2.9.0-alpha.1";
    s.exeDir = t.p / "app";
    s.local = t.p / "local";
    s.net = web;
    s.post = [this](std::function<void()> f) {
      const std::lock_guard l(m);
      todo.push_back(std::move(f));
    };
    s.openWeb = [this](const std::string &x) { opened.push_back(x); };
    s.close = [this] { ++closed; };
    s.onCheck = [this] { ++checks; };
    write(s.exeDir / "Worship Rig.exe", "MZ");
    if (installed) write(s.exeDir / "unins000.exe", "MZ");
    list(J::arr({tagged("v3.0.0"), tagged("v2.9.5"), tagged("windows-2.9.0-alpha.2"), tagged("windows-2.9.0-alpha.1")}));
    web->files[dl + name] = "MZ setup";
    web->files[dl + "SHA256SUMS"] = rigplug::sha256("MZ setup") + "  " + name + "\n" + std::string(64, 'a') + "  other.zip\n";
    u.emplace(s);
  }
  ~Up() { u.reset(); }
  void list(const J &l) { web->files[rigup::kApi] = l.dump(); }
  bool until(const std::function<bool()> &ok) {
    for (int i = 0; i < 5000; ++i) {
      if (ok()) return true;
      std::function<void()> f;
      {
        const std::lock_guard l(m);
        if (!todo.empty()) f = std::move(todo.front()), todo.pop_front();
      }
      if (f) f();
      else std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
    return false;
  }
  J call(const char *method, const J &body = J::obj()) {
    std::optional<std::string> a;
    u->handle(method, body, [&](std::string r) { a = std::move(r); });
    REQUIRE(until([&] { return a.has_value(); }));
    return *J::parse(*a);
  }
  J install() {
    call("updateInstall");
    J s2;
    REQUIRE(until([&] {
      s2 = call("updateInstallStatus");
      return s2["state"].str() == "failed" || s2["state"].str() == "restarting";
    }));
    return s2;
  }
};

}  // namespace

TEST_SUITE("update") {
  TEST_CASE("only windows- releases, whole ones, by their version; the Mac's are not seen") {
    std::string why;
    const auto pick = [&](const J &l, const char *now = "2.9.0-alpha.1") {
      why.clear();
      const auto r = rigup::pick(l.dump(), now, &why);
      return r ? r->version : why;
    };
    CHECK(pick(J::arr({tagged("v3.0.0"), tagged("v2.9.9"), tagged("2.9.9")})) == "no-release");
    CHECK(pick(J::arr({tagged("windows-2.9.0-alpha.2"), tagged("windows-2.9.0-alpha.10")})) == "2.9.0-alpha.10");
    CHECK(pick(J::arr({tagged("windows-2.9.0"), tagged("windows-2.9.0-alpha.10")})) == "2.9.0");
    CHECK(pick(J::arr({tagged("windows-2.9.0-alpha.1"), tagged("windows-2.8.0")})) == "no-release");
    CHECK(pick(J::arr({tagged("windows-3.0.0")})) == "no-release");  // another line
    CHECK(pick(J::arr({tagged("windows-2.9.0-alpha.2", "Worship-Rig-arm64.dmg")})) == "no-release");
    CHECK(pick(J::arr({tagged("windows-2.9.0-alpha.2", rigup::kSetup, "x", false)})) == "no-release");
    CHECK(pick(J::arr({tagged("windows-2.9.0-alpha.2/../x")})) == "no-release");
    CHECK(pick(J::arr({tagged("windows-2.9.0-alpha.2").set("draft", true)})) == "no-release");
    CHECK(pick(J::obj({{"message", "Not Found"}})) == "bad-response");
    const auto r = *rigup::pick(J::arr({tagged("windows-2.9.0-alpha.2")}).dump(), "2.9.0-alpha.1", &why);
    CHECK(r.setupUrl == std::string(rigup::kReleases) + "/download/windows-2.9.0-alpha.2/Worship-Rig-Windows-x64-alpha-setup.exe");  // not the list's
    const J page = rigup::windowsReleases(J::arr({tagged("v3.0.0"), tagged("windows-2.9.0-alpha.2")}).dump());
    REQUIRE(page.size() == 1);
    CHECK(page.at(0)["tag_name"].str() == "2.9.0-alpha.2");
    CHECK_FALSE(page.at(0)["prerelease"].yes());
    CHECK(page.at(0)["assets"].at(0)["name"].str() == rigup::kSetup);
    CHECK(rigup::openable(page.at(0)["html_url"].str()));
  }

  TEST_CASE("SHA256SUMS, and what the browser may open") {
    const std::string h(64, 'b');
    CHECK(rigup::sumOf(h + "  a.exe\r\n" + h + " *b.exe\n", "a.exe") == h);
    CHECK(rigup::sumOf(h + "  a.exe\r\n" + h + " *b.exe\n", "b.exe") == h);
    CHECK(rigup::sumOf(h + "  a.exe\n", "exe").empty());
    CHECK(rigup::sumOf(h + "  a.exe\n" + std::string(64, 'c') + "  a.exe\n", "a.exe").empty());
    CHECK(rigup::openable(rigup::kReleases));
    CHECK(rigup::openable(std::string(rigup::kReleases) + "/tag/windows-2.9.0"));
    for (const char *u : {"https://github.com/ryanmye/worship-rig", "https://github.com/ryanmye/worship-rig/releasesx",
                          "https://github.com/ryanmye/worship-rig/releases/../../evil", "https://github.com/evil/releases",
                          "https://github.com/ryanmye/worship-rig/releases?x", "http://github.com/ryanmye/worship-rig/releases", ""})
      CHECK_FALSE(rigup::openable(u));
  }

  TEST_CASE("off is off; on asks at most once a minute; the page's own memory of it is kept") {
    Up a;
    CHECK(a.call("updateFetch")["error"].str() == "off");
    CHECK(a.web->gets == 0);
    CHECK_FALSE(a.u->enabled());
    a.call("updateSetEnabled", J::obj({{"on", true}}));
    const J r = a.call("updateFetch");
    CHECK(r["status"].num() == 200);
    CHECK(r["rateRemaining"].str() == "59");
    CHECK(J::parse(r["body"].str())->size() == 2);
    CHECK(a.checks == 1);
    CHECK(a.call("updateFetch") == r);  // the last answer again
    CHECK(a.web->gets == 1);
    CHECK(a.call("updateInfo")["launchDelayMs"].num() == 300000);
    CHECK(a.call("updateSaveCache", J::obj({{"cache", "nope"}})).has("error"));
    CHECK(a.call("updateSaveCache", J::obj({{"cache", R"({"latest":"2.9.0-alpha.2"})"}}))["ok"].yes());
    a.u.emplace(a.s);
    CHECK(a.call("updateInfo")["cache"].str() == R"({"latest":"2.9.0-alpha.2"})");
    CHECK(a.call("updateOpen", J::obj({{"url", "https://evil.example/"}})).has("error"));
    CHECK(a.opened.empty());
  }

  TEST_CASE("one click: downloaded, checked, closed, and the setup is the last thing") {
    Up a;
    CHECK(a.u->setupCommand(7).empty());
    const J s = a.install();
    CHECK(s["state"].str() == "restarting");
    CHECK(s["version"].str() == "2.9.0-alpha.2");
    CHECK(a.closed == 1);
    const std::string c = a.u->setupCommand(1234);
    CHECK(has(c, "setup.exe\" /SILENT"));
    CHECK(has(c, "/RIGPID=1234"));
    a.u->closeRefused();  // a recording: the user stays
    CHECK(a.u->setupCommand(1234).empty());
    CHECK(a.call("updateInstallStatus")["error"].str() == "quit-cancelled");
    CHECK(a.install()["state"].str() == "restarting");  // and may try again
  }

  TEST_CASE("nothing is installed when it isn't what the release says, or can't be") {
    Up a;
    a.web->files[a.dl + a.name] = "MZ sEtup";
    CHECK(a.install()["error"].str() == "checksum");
    a.web->files[a.dl + a.name] = "MZ setup, and more";
    CHECK(a.install()["error"].str() == "download");
    a.web->files[a.dl + a.name] = "MZ setup";
    a.web->files[a.dl + "SHA256SUMS"] = std::string(64, 'a') + "  " + a.name + "\n";
    CHECK(a.install()["detail"].str() == "digest-disagrees");
    a.web->files[a.dl + "SHA256SUMS"] = "";
    CHECK(a.install()["detail"].str() == "not-listed");
    a.list(J::arr({tagged("windows-2.9.0-alpha.1")}));
    CHECK(a.install()["error"].str() == "no-release");
    a.web->files.clear();
    CHECK(a.install()["error"].str() == "offline");
    CHECK(a.closed == 0);
    Up zip(false);
    CHECK(zip.call("updateInfo")["install"]["reason"].str() == "zip");
    CHECK(zip.install()["detail"].str() == "zip");
    CHECK(zip.web->gets == 0);
  }

  TEST_CASE("what the setup said is told once") {
    Up a;
    write(a.s.local / "update-result.txt", "ok 2.9.0-alpha.2\r\n");
    a.u.emplace(a.s);
    CHECK(a.call("updateInfo")["lastInstall"].dump() == R"({"result":"ok","detail":"2.9.0-alpha.2"})");
    a.u.emplace(a.s);
    CHECK(a.call("updateInfo")["lastInstall"].none());
  }
}
