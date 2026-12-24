// store_tool: the store's rules for scripts (test/unit/plugins/windows-store.test.mjs), in the words of the Mac's
// plugin-unit: the same questions, so the two can be compared answer by answer.
//   --classify <cases.json>       [{rig, doc}] -> [{ok, code?, field?, message?}]
//   --sign-vectors <file>         {keyId, pub, vectors: [{value, sig}], signature, sigId, sigVersion, catalogue}
//   --zip <file.zip>              {ok, files} or {ok: false, message}
//   --net <file>                  [{what: get|file, url, max, retries?, to?, cancelMs?}] -> [{status, body, why}] through
//                                 the system's network, redirects only within the first address's server (Windows only)
//   --install <file.zip> <root>   a published package: unpacked, checked as the catalogue's, installed under <root> and
//                                 loaded again; its sounds are not decoded here. {ok, id, version, signed, files, ms}
#include <cstdio>
#include <chrono>
#include <iostream>
#include <thread>

#include "catalog.h"
#include "disk.h"
#include "installs.h"
#include "manifest.h"
#include "net.h"
#include "signing.h"
#include "zip.h"

using namespace rigplug;

namespace {
J file(const char *p) {
  const std::filesystem::path f = disk::path(p);
  const std::filesystem::path dir = f.has_parent_path() ? f.parent_path() : std::filesystem::path(".");
  const auto s = disk::read(dir, disk::utf8(f.filename()), 256 << 20);
  return s ? J::parse(*s).value_or(J()) : J();
}
}  // namespace

int main(int argc, char **argv) {
  const std::string what = argc > 2 ? argv[1] : "";
  J out;
  if (what == "--classify") {
    out = J::arr();
    const J cases = file(argv[2]);
    for (const J &c : cases.items()) {
      const Result<Manifest> m = Manifest::parse(c["doc"].dump(), c["rig"].str());
      out.push(m ? J::obj({{"ok", true}})
                 : J::obj({{"ok", false}, {"code", m.error().code}, {"field", refusedField()},
                           {"message", m.error().message}}));
    }
  } else if (what == "--sign-vectors") {
    const J v = file(argv[2]);
    out = J::obj({{"key", keys::addTest(v["keyId"].str() + ":" + v["pub"].str())}, {"vectors", J::arr()}});
    for (const J &x : v["vectors"].items()) {
      const auto c = canonicalJson(x["value"]);
      const auto sig = unbase64(x["sig"].str());
      out.get("vectors").push(J::obj({{"canonical", c.value_or("")}, {"valid", c && sig && keys::verify(*sig, *c, v["keyId"].str()).empty()}}));
    }
    const Result<Signature> s = Signature::parse(v["signature"].str());
    out.set("signature", s ? s->verify(v["sigId"].str(), v["sigVersion"].str()) : s.error().message);
    const Result<Catalog> c = Catalog::parse(v["catalogue"].str(), "http://127.0.0.1:1");
    out.set("catalogue", c ? "" : c.error().message);
  } else if (what == "--zip") {
    const auto z = zip::scan(disk::path(argv[2]));
    out = J::obj({{"ok", static_cast<bool>(z)}});
    if (z) {
      out.set("files", J::arr());
      for (const zip::Item &i : *z) out.get("files").push(i.name);
    } else {
      out.set("message", z.error().message);
    }
  } else if (what == "--net") {
    const std::shared_ptr<Net> net = systemNet();
    if (!net) return 3;
    const J asks = file(argv[2]);
    out = J::arr();
    for (const J &a : asks.items()) {
      const std::string url = a["url"].str(), home = hosts::origin(url);
      const auto allowed = [&](const std::string &u) { return hosts::origin(u) == home; };
      const auto max = a["max"].whole(1 << 20);
      if (a["what"].str() == "get") {
        const Answer r = net->get(url, "store_tool", "application/json", allowed, static_cast<std::size_t>(max), 5);
        out.push(J::obj({{"status", r.status}, {"body", r.body}, {"why", r.why}, {"rate", r.rateRemaining}}));
        continue;
      }
      std::atomic<bool> cancelled{false};
      std::thread stop;
      if (a.has("cancelMs"))
        stop = std::thread([&] {
          std::this_thread::sleep_for(std::chrono::milliseconds(a["cancelMs"].whole()));
          cancelled = true;
        });
      std::int64_t last = 0;
      const std::filesystem::path to = disk::path(a["to"].str());
      const std::string why = net->download(url, "store_tool", allowed, to, max, static_cast<int>(a["retries"].whole()), cancelled,
                                            [&](std::int64_t got) { last = got; });
      if (stop.joinable()) stop.join();
      out.push(J::obj({{"why", why}, {"got", last}, {"sha", disk::hash(to.parent_path(), disk::utf8(to.filename()), max).value_or("")}}));
    }
  } else if (what == "--install" && argc > 3) {
    Services s;
    s.root = disk::path(argv[3]);
    s.persist = false;
    s.rigVersion = "2.9.0";
    s.checkSound = [](const std::filesystem::path &p, std::int64_t) -> Result<SoundInfo> {
      return SoundInfo{1, disk::look(p).size, 48000, 2};
    };
    Writer w(nullptr);
    Installs i(s, w);
    const auto t = std::chrono::steady_clock::now();
    const auto ms = [&] { return std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t).count(); };
    const auto no = [&](const std::string &why) { out = J::obj({{"ok", false}, {"message", why}}); };
    const std::filesystem::path zip = disk::path(argv[2]), work = i.root / ".work-tool";
    const auto items = zip::scan(zip);
    const std::string bad = items ? zip::unpack(zip, *items, work) : items.error().message;
    const double unpacked = ms();
    const Result<Staged> st = bad.empty() ? i.stage(work, true) : Result<Staged>(Error{"x", bad});
    const double staged = ms();
    const Result<Installed> p = st ? i.commit(*st, "catalogue") : Result<Installed>(st.error());
    disk::remove(work);
    if (!p) {
      no(p.error().message);
    } else {
      const double before = ms();
      const Result<Installed> again = i.load(p->id());
      out = J::obj({{"ok", static_cast<bool>(again)}, {"id", p->id()}, {"version", p->manifest->version}, {"signed", again && again->isSigned},
                    {"keyId", p->keyId}, {"files", p->files.size()}, {"sounds", p->manifest->sounds.size()},
                    {"ms", J::obj({{"unpack", unpacked}, {"stage", staged - unpacked}, {"load", ms() - before}})}});
    }
  } else {
    return 2;
  }
  std::cout << out.dump() << "\n";
}
