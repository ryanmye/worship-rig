#include "update.h"

#include <algorithm>
#include <cmath>
#include <thread>

#include "disk.h"
#include "catalog.h"
#include "manifest.h"

namespace rigup {

namespace disk = rigplug::disk;
using rigplug::compareVersions;
using rigplug::lower;
using Clock = std::chrono::steady_clock;

namespace {

constexpr std::int64_t kSetupMax = 1ll << 30;
constexpr std::size_t kListMax = 8 << 20, kSumsMax = 64 << 10, kCacheMax = 16 << 10;

/** "windows-2.9.0-alpha.2" -> "2.9.0-alpha.2"; "" = not one of ours. */
std::string versionOf(const std::string &tag) {
  if (!tag.starts_with(kTag)) return "";
  const std::string v = tag.substr(std::string_view(kTag).size());
  return v.size() <= 60 && v.find('+') == std::string::npos && rigplug::validSemver(v) ? v : "";
}

bool isSetup(const std::string &n) {
  return n.starts_with("Worship-Rig-Windows-x64") && n.ends_with("-setup.exe") && n.size() <= 80 &&
         n.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._") == std::string::npos;
}

const J &asset(const J &release, const std::function<bool(const std::string &)> &is) {
  static const J none;
  for (const J &a : release["assets"].items())
    if (is(a["name"].str())) return a;
  return none;
}

/** Every published Windows release in it that can be installed. */
std::optional<std::vector<const J *>> ours(const J &all) {
  if (!all.isArr()) return std::nullopt;
  std::vector<const J *> out;
  for (const J &r : all.items())
    if (!versionOf(r["tag_name"].str()).empty() && !r["draft"].yes() && !asset(r, isSetup).none() &&
        !asset(r, [](const std::string &n) { return n == "SHA256SUMS"; }).none())
      out.push_back(&r);
  return out;
}

std::string at(const std::string &tag, const std::string &name) { return std::string(kReleases) + "/download/" + tag + "/" + name; }

bool api(const std::string &u) { return u.starts_with("https://api.github.com/"); }
bool files(const std::string &u) { return rigplug::hosts::allowed(u, ""); }

}  // namespace

J windowsReleases(const std::string &body) {
  const std::optional<J> all = J::parse(body);
  const auto mine = all ? ours(*all) : std::nullopt;
  if (!mine) return J();
  J out = J::arr();
  for (const J *r : *mine) {
    const std::string &tag = (*r)["tag_name"].str();
    const J &a = asset(*r, isSetup);
    out.push(J::obj({{"tag_name", versionOf(tag)}, {"draft", false}, {"prerelease", false},
                     {"html_url", std::string(kReleases) + "/tag/" + tag},
                     {"assets", J::arr({J::obj({{"name", kSetup}, {"browser_download_url", at(tag, a["name"].str())}})})}}));
  }
  return out;
}

std::optional<Release> pick(const std::string &body, const std::string &current, std::string *error) {
  const std::optional<J> all = J::parse(body);
  const auto mine = all ? ours(*all) : std::nullopt;
  if (!mine) {
    *error = "bad-response";
    return std::nullopt;
  }
  const std::string line = current.substr(0, current.find('.') + 1);
  std::optional<Release> best;
  for (const J *r : *mine) {
    const std::string &tag = (*r)["tag_name"].str(), v = versionOf(tag);
    if (!v.starts_with(line) || compareVersions(v, best ? best->version : current) != 1) continue;
    const J &a = asset(*r, isSetup);
    Release n;
    n.version = v;
    n.tag = tag;
    n.setup = a["name"].str();
    n.setupUrl = at(tag, n.setup);
    n.sumsUrl = at(tag, "SHA256SUMS");
    n.size = a["size"].whole();
    const std::string d = lower(a["digest"].str());
    if (d.starts_with("sha256:") && rigplug::isHex64(d.substr(7))) n.digest = d.substr(7);
    best = n;
  }
  if (!best) *error = "no-release";
  return best;
}

std::string sumOf(const std::string &sums, const std::string &name) {
  std::string found;
  for (std::string l : rigplug::split(sums, '\n')) {
    if (l.ends_with('\r')) l.pop_back();
    if (l.size() < 67 || l[64] != ' ' || (l[65] != ' ' && l[65] != '*') || l.substr(66) != name) continue;
    const std::string h = lower(l.substr(0, 64));
    if (!rigplug::isHex64(h) || (!found.empty() && found != h)) return "";
    found = h;
  }
  return found;
}

bool openable(const std::string &url) {
  const std::string_view base = kReleases;
  if (!url.starts_with(base) || url.size() > 2048 || (url.size() > base.size() && url[base.size()] != '/')) return false;
  const std::string rest = url.substr(base.size());
  return rest.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._/") == std::string::npos &&
         rest.find("..") == std::string::npos && rest.find("/./") == std::string::npos;
}

Updates::Updates(Services s) : s_(std::move(s)) {
  if (!s_.net) s_.net = rigplug::systemNet();
  state_ = J::obj({{"state", "idle"}});
  if (!s_.persist) return;
  if (const auto c = disk::read(s_.local, "update-check.json", kCacheMax)) cache_ = *c;
  if (const auto r = disk::read(s_.local, "update-result.txt", 4096)) {  // the setup's line, once
    const std::string line = r->substr(0, r->find_first_of("\r\n")), what = line.substr(0, line.find(' '));
    if (what == "ok" || what == "failed")
      lastInstall_ = J::obj({{"result", what}, {"detail", line.size() > what.size() ? line.substr(what.size() + 1, 300) : ""}});
    disk::remove(s_.local / "update-result.txt");
    if (s_.log) s_.log("update: the last one says: " + line.substr(0, 300));
  }
  // the setup that brought this version, or one that came to nothing
  std::thread([p = s_.local / "Update"] { disk::remove(p); }).detach();
}

Updates::~Updates() { *stop_ = true; }

const std::vector<std::string> &Updates::methods() {
  static const std::vector<std::string> m = {"updateInfo", "updateSetEnabled", "updateFetch", "updateSaveCache", "updateOpen",
                                             "updateInstall", "updateInstallStatus"};
  return m;
}

std::string Updates::place() const {
  if (!s_.supported || !s_.net) return "unsupported";
  if (!disk::look(s_.exeDir / "unins000.exe").there) return "zip";
  const fs::path probe = s_.exeDir / disk::path(".rig-" + disk::unique());
  if (!disk::writeNew(probe, "x").empty()) return "not-writable";
  disk::remove(probe);
  return "ok";
}

J Updates::info() {
  J o = J::obj({{"current", s_.version}, {"arch", "windows-x64"}, {"supported", s_.supported && s_.net != nullptr}, {"feed", false}});
  if (!cache_.empty()) o.set("cache", cache_);
  const std::string p = place();
  o.set("install", J::obj({{"ok", p == "ok"}, {"reason", p}}));
  if (!lastInstall_.none()) o.set("lastInstall", lastInstall_);
  if (cache_.empty()) o.set("launchDelayMs", 5 * 60 * 1000);  // a first launch has other things to do
  return o;
}

void Updates::handle(const std::string &m, const J &body, const std::function<void(std::string)> &reply) {
  const auto no = [&](const char *why) { reply(J::obj({{"error", why}}).dump()); };
  if (m == "updateInfo") return reply(info().dump());
  if (m == "updateInstallStatus") return reply(state_.dump());
  if (m == "updateInstall") return reply(install().dump());
  if (m == "updateFetch") return fetch(reply);
  if (m == "updateSetEnabled") {
    if (!body["on"].isBool()) return no("expected a boolean");
    enabled_ = body["on"].yes();
    return reply(J::obj({{"ok", true}, {"enabled", enabled_}}).dump());
  }
  if (m == "updateSaveCache") {
    const std::string &c = body["cache"].str();
    const auto o = J::parse(c);
    if (c.size() > kCacheMax || !o || !o->isObj()) return no("the cache is not a small JSON object");
    cache_ = c;
    if (s_.persist) disk::writeOver(s_.local / "update-check.json", c);
    return reply(R"({"ok":true})");
  }
  if (m == "updateOpen") {
    const std::string &url = body["url"].str();
    if (!openable(url)) return no("not a release page of Worship Rig");
    if (s_.openWeb) s_.openWeb(url);
    return reply(J::obj({{"ok", true}, {"url", url}}).dump());
  }
  no("unknown method");
}

void Updates::list(const Got &done) {
  recent_.push_back(Clock::now());
  std::thread([live = std::weak_ptr(alive_), n = s_.net, agent = s_.userAgent, post = s_.post, done] {
    auto a = std::make_shared<rigplug::Answer>(n->get(kApi, agent, "application/vnd.github+json", api, kListMax, 15));
    post([live, a, done] {
      if (!live.expired()) done(*a);
    });
  }).detach();
}

void Updates::fetch(const std::function<void(std::string)> &reply) {
  const auto no = [&](const char *why) { reply(J::obj({{"error", why}}).dump()); };
  if (!s_.supported || !s_.net) return no("unsupported");
  if (!enabled_) return no("off");  // off is off: not one request
  if (fetching_) return no("a check is already running");
  const auto now = Clock::now();
  while (!recent_.empty() && now - recent_.front() > std::chrono::hours(1)) recent_.pop_front();
  if (!recent_.empty() && (now - recent_.back() < std::chrono::seconds(60) || recent_.size() >= 10))
    return reply(lastAnswer_.empty() ? R"({"error":"too soon"})" : lastAnswer_);
  fetching_ = true;
  if (s_.onCheck) s_.onCheck();
  list([this, reply](const rigplug::Answer &a) {
    fetching_ = false;
    J o;
    if (!a.status) {
      o = J::obj({{"error", "offline"}, {"detail", a.why}});
    } else {
      const J mine = a.status == 200 ? windowsReleases(a.body) : J();
      o = J::obj({{"status", a.status}, {"body", mine.none() ? "" : mine.dump()}});
      if (!a.rateRemaining.empty()) o.set("rateRemaining", a.rateRemaining);
    }
    lastAnswer_ = o.dump();
    reply(lastAnswer_);
  });
}

// ---- one click ----------------------------------------------------------------------------------------------------

void Updates::set(const std::string &state, J more) {
  if (state_.has("version") && !more.has("version")) more.set("version", state_["version"]);
  state_ = std::move(more.set("state", state));
}

void Updates::fail(const std::string &error, const std::string &detail) {
  if (s_.log) s_.log("update: failed: " + error + " " + detail);
  busy_ = false;
  ready_.clear();
  if (!work_.empty()) std::thread([w = work_] { disk::remove(w); }).detach();
  work_.clear();
  set("failed", J::obj({{"error", error}, {"detail", detail}}));
}

J Updates::install() {
  if (busy_) return state_;
  if (const std::string p = place(); p != "ok") {
    state_ = J::obj({{"state", "failed"}, {"error", "location"}, {"detail", p}});
    return state_;
  }
  busy_ = true;
  state_ = J::obj({{"state", "checking"}});
  list([this](const rigplug::Answer &a) {
    if (a.status != 200) return fail("offline", a.status ? "HTTP " + std::to_string(a.status) : a.why);
    std::string why;
    const auto r = pick(a.body, s_.version, &why);
    if (!r) return fail(why, "");
    download(*r);
  });
  return state_;
}

void Updates::download(const Release &r) {
  work_ = s_.local / "Update" / disk::path(disk::unique());
  std::error_code ec;
  fs::create_directories(work_, ec);
  if (const std::int64_t free = disk::freeBytes(s_.local); free >= 0 && free < 3 * std::max<std::int64_t>(r.size, 100 << 20) + (500ll << 20))
    return fail("disk", std::to_string(free >> 20) + " MB free");
  if (s_.log) s_.log("update: downloading " + r.tag);
  set("downloading", J::obj({{"version", r.version}}));
  std::thread([this, live = std::weak_ptr(alive_), n = s_.net, agent = s_.userAgent, post = s_.post, r, work = work_, stop = stop_] {
    Clock::time_point last{};
    std::string why = n->download(r.sumsUrl, agent, files, work / "SHA256SUMS", kSumsMax, 2, *stop, [](std::int64_t) {});
    if (why.empty())
      why = n->download(r.setupUrl, agent, files, work / "setup.exe", r.size > 0 ? std::min(r.size, kSetupMax) : kSetupMax, 4, *stop,
                        [&](std::int64_t got) {
                          if (Clock::now() - last < std::chrono::milliseconds(200)) return;
                          last = Clock::now();
                          post([this, live, got, total = r.size, v = r.version] {
                            if (live.expired() || state_["state"].str() != "downloading") return;
                            J s = J::obj({{"version", v}, {"received", got}});
                            if (total > 0) s.set("total", total).set("progress", static_cast<double>(got) / static_cast<double>(total));
                            set("downloading", s);
                          });
                        });
    post([this, live, why, r] {
      if (live.expired()) return;
      if (!why.empty()) return fail("download", why);
      set("verifying");
      verify(r);
    });
  }).detach();
}

void Updates::verify(const Release &r) {
  std::thread([this, live = std::weak_ptr(alive_), post = s_.post, r, work = work_] {
    const std::string want = sumOf(disk::read(work, "SHA256SUMS", kSumsMax).value_or(""), r.setup);
    const std::string is = disk::hash(work, "setup.exe", kSetupMax).value_or("");
    const auto head = disk::look(work / "setup.exe");
    std::string why;
    if (want.empty()) why = "not-listed";
    else if (!r.digest.empty() && r.digest != want) why = "digest-disagrees";
    else if (is != want) why = "mismatch";
    else if (r.size > 0 && head.size != r.size) why = "size";
    post([this, live, why, work] {
      if (live.expired()) return;
      if (!why.empty()) return fail("checksum", why);
      ready_ = work / "setup.exe";
      set("restarting");
      if (s_.log) s_.log("update: the setup is ready; closing");
      if (s_.close) s_.close();
    });
  }).detach();
}

void Updates::closeRefused() {
  if (!ready_.empty()) fail("quit-cancelled", "");
}

std::string Updates::setupCommand(unsigned long pid) const {
  if (ready_.empty()) return "";
  return "\"" + disk::utf8(ready_) + "\" /SILENT /SUPPRESSMSGBOXES /NORESTART /SP- /RIGUPDATE=1 /RIGPID=" + std::to_string(pid) +
         " /LOG=\"" + disk::utf8(s_.local / "logs" / "update-setup.log") + "\"";
}

}  // namespace rigup
