// store_tool: the store's rules for scripts (test/unit/plugins/windows-store.test.mjs), in the words of the Mac's
// plugin-unit: the same questions, so the two can be compared answer by answer.
//   --classify <cases.json>       [{rig, doc}] -> [{ok, code?, field?, message?}]
//   --sign-vectors <file>         {keyId, pub, vectors: [{value, sig}], signature, sigId, sigVersion, catalogue}
//   --zip <file.zip>              {ok, files} or {ok: false, message}
#include <cstdio>
#include <iostream>

#include "catalog.h"
#include "disk.h"
#include "manifest.h"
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
  } else {
    return 2;
  }
  std::cout << out.dump() << "\n";
}
