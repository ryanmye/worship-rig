// The plugin store's rules (native/windows/src/plugins/store), case by case as the Mac's (native/apple/tests/plugins/
// signing.swift, autoupdate.swift, pack.swift). Keys are made here, for this run.
#include <algorithm>
#include <filesystem>
#include <fstream>

#include "autoupdate.h"
#include "catalog.h"
#include "doctest.h"
#include "grants.h"
#include "installs.h"
#include "pack.h"
#include "sha256.h"
#include "signing.h"
#include "zip.h"

extern "C" {
#include "miniz.h"
#include "monocypher-ed25519.h"
}

using namespace rigplug;

namespace {

struct Key {
  std::uint8_t secret[64], open[32];
  explicit Key(std::uint8_t first) {
    std::uint8_t seed[32];
    for (int i = 0; i < 32; ++i) seed[i] = static_cast<std::uint8_t>(first + 7 * i);
    crypto_ed25519_key_pair(secret, open, seed);
  }
  std::string sign(const std::string &m) const {
    std::uint8_t s[64];
    crypto_ed25519_sign(s, secret, reinterpret_cast<const std::uint8_t *>(m.data()), m.size());
    return base64({reinterpret_cast<const char *>(s), 64});
  }
  std::string spec(const std::string &id) const { return id + ":" + base64({reinterpret_cast<const char *>(open), 32}); }
};
const Key unit(1), other(99);

struct Temp {
  fs::path p;
  Temp() : p(fs::temp_directory_path() / disk::path("rig störe " + disk::unique())) {
    fs::create_directories(p);
    keys::addTest(unit.spec("test-unit"));
  }
  ~Temp() { disk::remove(p); }
};

void write(const fs::path &p, const std::string &s) {
  fs::create_directories(p.parent_path());
  std::ofstream(p, std::ios::binary) << s;
}
std::string slurp(const fs::path &p) {
  std::ifstream f(p, std::ios::binary);
  return {std::istreambuf_iterator<char>(f), {}};
}
J notify() { return J::obj({{"notify", true}}); }

/** A small plugin's folder; `main` changes its code. */
void folder(const fs::path &d, const std::string &id, const std::string &version = "1.0.0", const J &perms = notify(),
            const std::string &main = "import './lib/x.js';\n") {
  disk::remove(d);
  write(d / "manifest.json",
        J::obj({{"api", "1.0"}, {"id", id}, {"name", "Signed"}, {"version", version}, {"kind", "integration"},
                {"minRig", "2.0.0"}, {"entry", "main.js"}, {"author", "a"}, {"license", "MIT"}, {"permissions", perms},
                {"integration", J::obj()}}).dump());
  write(d / "main.js", main);
  write(d / "lib/x.js", "export const x = 1;\n");
}
void sign(const fs::path &d, const std::string &id, const std::string &version = "1.0.0", const Key &key = unit,
          const std::string &keyId = "test-unit") {
  J files = J::obj();
  const files::Listing l = *files::list(d);
  for (const std::string &f : l.files)
    if (f != Signature::kFile) files.set(f, sha256(slurp(disk::join(d, f))));
  const std::string m = *canonicalJson(J::obj({{"id", id}, {"version", version}, {"files", files}}));
  write(d / Signature::kFile, J::obj({{"alg", "ed25519"}, {"keyId", keyId}, {"files", files}, {"sig", key.sign(m)}}).dump());
}
std::string signCatalog(J o, const Key &key = unit) {
  o.set("sig", key.sign(*canonicalJson(o)));
  return o.dump();
}
J entry(const std::string &id, const std::string &version, const std::string &minRig = "2.0.0",
        const std::string &url = "https://github.com/a/b/releases/download/v1/x.zip") {
  return J::obj({{"id", id}, {"name", "SetFlow"}, {"version", version}, {"minRig", minRig}, {"description", "Follow SetFlow"},
                 {"kind", "integration"},
                 {"zip", J::obj({{"url", url}, {"sha256", std::string(64, 'a')}, {"size", 1234}})},
                 {"permissionsSummary", J::arr({"Connect to SetFlow on your network"})}});
}
J catalog(std::vector<J> plugins, int seq = 3, J revoked = J::arr()) {
  return J::obj({{"seq", seq}, {"generated", "2026-12-19T10:00:00Z"}, {"keyId", "test-unit"},
                 {"plugins", J::arr(std::move(plugins))}, {"revoked", revoked}});
}
J release(const std::string &version, const std::string &minRig, char sha = 'b', int size = 99) {
  return J::obj({{"version", version}, {"minRig", minRig},
                 {"zip", J::obj({{"url", "https://github.com/a/b/releases/download/v" + version + "/x.zip"},
                                 {"sha256", std::string(64, sha)}, {"size", size}})}});
}

struct Entry {
  std::string name, data;
  int mode = -1;
};
/** A stored zip written by hand, so it can hold names and types no tool makes. */
std::string rawZip(const std::vector<Entry> &entries) {
  std::string out, cd;
  const auto le = [](std::string &s, std::uint32_t v, int n) {
    for (int i = 0; i < n; ++i) s += static_cast<char>(v >> (8 * i));
  };
  for (const Entry &e : entries) {
    const auto crc = static_cast<std::uint32_t>(
        mz_crc32(MZ_CRC32_INIT, reinterpret_cast<const unsigned char *>(e.data.data()), e.data.size()));
    const auto size = static_cast<std::uint32_t>(e.data.size()), at = static_cast<std::uint32_t>(out.size());
    const auto n = static_cast<std::uint32_t>(e.name.size());
    le(out, 0x04034B50, 4), le(out, 20, 2), le(out, 0, 8), le(out, crc, 4), le(out, size, 4), le(out, size, 4);
    le(out, n, 2), le(out, 0, 2);
    out += e.name + e.data;
    le(cd, 0x02014B50, 4), le(cd, e.mode < 0 ? 20 : 3 << 8 | 20, 2), le(cd, 20, 2), le(cd, 0, 8), le(cd, crc, 4);
    le(cd, size, 4), le(cd, size, 4), le(cd, n, 2), le(cd, 0, 8);
    le(cd, static_cast<std::uint32_t>(std::max(e.mode, 0)) << 16, 4), le(cd, at, 4);
    cd += e.name;
  }
  const auto at = static_cast<std::uint32_t>(out.size()), count = static_cast<std::uint32_t>(entries.size());
  out += cd;
  le(out, 0x06054B50, 4), le(out, 0, 4), le(out, count, 2), le(out, count, 2);
  le(out, static_cast<std::uint32_t>(cd.size()), 4), le(out, at, 4), le(out, 0, 2);
  return out;
}

/** A store in a temporary folder. */
struct Store {
  Temp t;
  Services s;
  Writer w{nullptr};
  std::optional<Installs> i;
  fs::path src = t.p / "src";
  explicit Store(const std::string &rig = "2.0.0") {
    s.root = t.p / "Plugins";
    s.rigVersion = rig;
    i.emplace(s, w);
  }
  Staged stage(const std::string &id, const std::string &version, bool isSigned, const J &perms = notify()) {
    folder(src, id, version, perms, "hello();");
    if (isSigned) sign(src, id, version);
    const Result<Staged> r = i->stage(src);
    REQUIRE_MESSAGE(static_cast<bool>(r), r.error().message);
    return *r;
  }
  std::string refusal(bool requireSigned = false) {
    const Result<Staged> r = i->stage(src, requireSigned);
    if (r) Installs::discard(*r);
    return r ? "" : r.error().message;
  }
};
bool has(const std::string &s, const std::string &part) {
  return part.empty() ? s.empty() : s.find(part) != std::string::npos;
}

}  // namespace

TEST_SUITE("store") {
  TEST_CASE("SHA-256: FIPS vectors, and in pieces") {
    CHECK(sha256("") == "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    CHECK(sha256("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    CHECK(sha256(std::string(1000000, 'a')) == "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
    for (std::size_t n : {55, 56, 63, 64, 65, 127, 128, 200}) {
      const std::string s(n, 'q');
      Sha256 h;
      for (std::size_t i = 0; i < n; i += 7) h.add(std::string_view(s).substr(i, 7));
      CHECK(h.hex() == sha256(s));
    }
  }

  TEST_CASE("canonical JSON has no fractions and nothing past 2^53 - 1") {
    CHECK(canonicalJson(*J::parse(R"({"t":true,"one":1,"f":1.0,"n":-3})")) == R"({"f":1,"n":-3,"one":1,"t":true})");
    CHECK_FALSE(canonicalJson(*J::parse(R"({"x":1.5})")));
    CHECK_FALSE(canonicalJson(*J::parse(R"({"x":9007199254740992})")));
    CHECK_FALSE(canonicalJson(J::obj({{"x", std::nan("")}})));
  }

  TEST_CASE("keys: pinned ones by name only, test ones only as test-") {
    CHECK(keys::pinned("rig-2026-a"));
    CHECK(keys::pinned("rig-2026-b"));
    CHECK_FALSE(keys::pinned("test-unit"));
    CHECK_FALSE(keys::addTest(unit.spec("rig-2026-a")));
    CHECK_FALSE(keys::addTest(unit.spec("evil")));
    CHECK_FALSE(keys::addTest("test-short:AAAA"));
    REQUIRE(keys::addTest(unit.spec("test-unit")));
    const std::string sig = *unbase64(unit.sign("m"));
    CHECK(keys::verify(sig, "m", "test-unit").empty());
    CHECK(has(keys::verify(sig, "n", "test-unit"), "doesn't match"));
    CHECK(has(keys::verify(sig, "m", "rig-2026-a"), "doesn't match"));
    CHECK(has(keys::verify(sig, "m", "test-nobody"), "doesn't know"));
    std::string bent = sig;
    bent[40] ^= 1;
    CHECK(has(keys::verify(bent, "m", "test-unit"), "doesn't match"));
  }

  TEST_CASE("a signed install, its checks at every load, and every refusal before one") {
    Store s("2.1.0");
    const std::string id = "com.ryanmye.signed";
    folder(s.src, id);
    CHECK(has(s.refusal(), "reserved"));
    CHECK(has(s.refusal(true), "not signed"));
    folder(s.src, "org.example.free");
    auto free = s.i->commit(*s.i->stage(s.src), "folder");
    REQUIRE(free);
    CHECK_FALSE(free->isSigned);
    CHECK_FALSE(s.i->load("org.example.free")->isSigned);

    folder(s.src, id);
    sign(s.src, id);
    auto p = s.i->commit(*s.i->stage(s.src, true), "catalogue");
    REQUIRE(p);
    CHECK(p->keyId == "test-unit");
    CHECK(p->files.size() == 3);
    const fs::path dir = s.s.root / id / "1.0.0";
    CHECK(fs::exists(dir / Signature::kFile));
    CHECK_FALSE(readFile(*p, Signature::kFile));  // never served
    CHECK(s.i->fromCatalogue(id));
    CHECK_FALSE(s.i->source(id));
    CHECK(s.i->load(id)->isSigned);
    CHECK(readFile(*p, "main.js"));
    CHECK(checkedPath(*p, "main.js"));
    CHECK_FALSE(readFile(*p, "../installed.json"));
    CHECK_FALSE(readFile(*p, "main.js", 3));
    write(dir / "main.js", "evil();\n");
    CHECK_FALSE(readFile(*p, "main.js"));
    CHECK_FALSE(checkedPath(*p, "main.js"));

    const fs::path rec = s.s.root / id / "installed.json";
    const std::string was = slurp(rec);
    J o = *J::parse(was);
    o.get("files").set("extra.js", std::string(64, '0'));
    write(rec, o.dump());
    CHECK(s.i->load(id).error().code == "bad-signature");
    write(rec, was);
    keys::removeTests();
    CHECK(has(s.i->load(id).error().message, "doesn't know"));
    CHECK(s.i->list().size() == 1);
    CHECK(s.i->problems().size() == 1);
    keys::addTest(unit.spec("test-unit"));

    const auto refused = [&](const char *what, const char *want, auto prep) {
      CAPTURE(what);
      folder(s.src, id, "1.1.0");
      sign(s.src, id, "1.1.0");
      prep();
      const std::string why = s.refusal(true);
      CHECK_MESSAGE((!why.empty() && has(why, want)), why);
    };
    const auto edit = [&](auto f) {
      J x = *J::parse(slurp(s.src / Signature::kFile));
      f(x);
      write(s.src / Signature::kFile, x.dump());
    };
    refused("a changed file", "doesn't match its signed hash", [&] { write(s.src / "main.js", "changed();\n"); });
    refused("an unlisted file", "extra.js is not listed", [&] { write(s.src / "extra.js", "x"); });
    refused("a file missing", "lib/x.js is listed but missing", [&] { fs::remove(s.src / "lib/x.js"); });
    refused("a dot file", "dot files", [&] { write(s.src / ".DS_Store", "x"); });
    refused("a link", "symbolic link", [&] { fs::create_symlink("main.js", s.src / "link.js"); });
    refused("another key under a known id", "doesn't match", [&] { sign(s.src, id, "1.1.0", other); });
    refused("an unknown key", "doesn't know", [&] { sign(s.src, id, "1.1.0", other, "test-other"); });
    refused("signed for another version", "doesn't match", [&] { sign(s.src, id, "1.0.9"); });
    refused("an unknown field", "unknown field", [&] { edit([](J &x) { x.set("note", "x"); }); });
    refused("a path with ..", "bad path", [&] { edit([](J &x) { x.get("files").set("../x.js", std::string(64, '0')); }); });
  }

  TEST_CASE("folders: names, size, links and case") {
    Temp t;
    const fs::path d = t.p / "f";
    folder(d, "org.example.f");
    CHECK(files::list(d)->files.size() == 3);
    write(d / "über.js", "x");
    CHECK(has(files::list(d).error().message, "not allowed"));
    fs::remove(d / "über.js");
    write(d / "__MACOSX/x", "x");
    CHECK(has(files::list(d).error().message, "__MACOSX"));
    disk::remove(d / "__MACOSX");
    const fs::path out = t.p / "out";
    fs::create_directories(out);
    write(out / "secret.js", "s");
    fs::create_directory_symlink(out, d / "linked");
    CHECK(has(files::list(d).error().message, "symbolic link"));
    CHECK_FALSE(disk::read(d, "linked/secret.js", 100));  // never through a link, at any part of the path
    CHECK(files::caseClash({"A.js", "a.js"}));
    CHECK_FALSE(files::caseClash({"a.js", "b.js"}));
  }

  TEST_CASE("zip: what a package may not hold, and what is unpacked") {
    Temp t;
    const fs::path f = t.p / "t.zip";
    const auto scan = [&](const std::vector<Entry> &e) {
      write(f, rawZip(e));
      return zip::scan(f);
    };
    const auto ok = scan({{"manifest.json", "x", 0100644}, {"lib/", "", 040755}, {"lib/a.js", "abc"}});
    REQUIRE(ok);
    CHECK(ok->size() == 2);
    CHECK(zip::unpack(f, *ok, t.p / "out").empty());
    CHECK(slurp(t.p / "out/lib/a.js") == "abc");
    const std::vector<std::tuple<std::vector<Entry>, const char *>> bad = {
        {{{"../evil.js", "x"}}, "'..'"},          {{{"a/../../evil.js", "x"}}, "'..'"},
        {{{"/etc/evil", "x"}}, "absolute"},       {{{"a\\b.js", "x"}}, "backslash"},
        {{{"C:/evil.js", "x"}}, "not allowed"},   {{{"a.js:stream", "x"}}, "not allowed"},
        {{{"link.js", "/etc/passwd", 0120777}}, "symbolic link"},
        {{{"__MACOSX/._a", "x"}}, "__MACOSX"},    {{{".DS_Store", "x"}}, "dot file"},
        {{{".git/config", "x"}}, "dot file"},     {{{"p", "x", 010644}}, "special file"},
        {{{"A.js", "x"}, {"a.js", "x"}}, "differ only in case"}, {{{"a.js", "x"}, {"a.js", "x"}}, "twice"},
        {{{"é.js", "x"}}, "non-ASCII"}};
    for (const auto &[e, want] : bad) {
      const auto r = scan(e);
      REQUIRE_FALSE(r);
      CHECK_MESSAGE(has(r.error().message, want), r.error().message);
    }
    write(f, "not a zip at all, just text");
    CHECK_FALSE(zip::scan(f));
    // its bytes aren't the ones the directory speaks of
    std::string z = rawZip({{"a.js", "abc"}});
    z[30 + 4] = 'X';
    write(f, z);
    CHECK(has(zip::unpack(f, *zip::scan(f), t.p / "o2"), "damaged"));
    z = rawZip({{"a.js", "abc"}});
    z[30] = 'b';  // another name where the file is
    write(f, z);
    CHECK(has(zip::unpack(f, *zip::scan(f), t.p / "o3"), "damaged"));
  }

  TEST_CASE("the published vectors: a zip rigp made, unpacked, staged and installed") {
    const fs::path v = fs::path(RIG_REPO) / "native/apple/tests/plugins/sign-vectors";
    const J o = *J::parse(slurp(v / "vectors.json"));
    REQUIRE(keys::addTest(o["key"]["keyId"].str() + ":" + o["key"]["publicKey"].str()));
    for (const J &c : o["canonical"].items()) CHECK(canonicalJson(c["value"]) == c["canonical"].str());
    const J &s = o["signature"];
    const fs::path f = v / s["zip"].str();
    CHECK(disk::hash(v, s["zip"].str(), 1 << 20) == s["zipSha256"].str());
    const auto items = zip::scan(f);
    REQUIRE(items);
    Store st("2.1.0");
    keys::addTest(o["key"]["keyId"].str() + ":" + o["key"]["publicKey"].str());
    REQUIRE(zip::unpack(f, *items, st.t.p / "w").empty());
    const auto staged = st.i->stage(st.t.p / "w", true);
    REQUIRE_MESSAGE(static_cast<bool>(staged), staged.error().message);
    CHECK(st.i->commit(*staged, "catalogue")->isSigned);
  }

  TEST_CASE("the catalogue: signature first, then every field; hosts; seq") {
    Temp t;
    const std::string id = "com.ryanmye.setflow", good = signCatalog(catalog({entry(id, "1.0.0", "2.1.0")}));
    const auto c = Catalog::parse(good);
    REQUIRE_MESSAGE(static_cast<bool>(c), c.error().message);
    CHECK(c->seq == 3);
    CHECK(c->pick(id, "2.1.0")->size == 1234);
    J o = *J::parse(good);
    o.set("seq", 4);
    CHECK(Catalog::parse(o.dump()).error().code == "bad-signature");
    o.remove("sig");
    CHECK(Catalog::parse(o.dump()).error().code == "bad-signature");
    CHECK(Catalog::parse(signCatalog(catalog({}), other)).error().code == "bad-signature");
    for (const char *u : {"http://github.com/x.zip", "https://evil.example/x.zip", "https://github.com.evil.example/x.zip",
                          "https://github.com:8443/x.zip", "https://u:p@github.com/x.zip", "http://127.0.0.1:8999/x.zip",
                          "https://.githubusercontent.com/x", "https://evilgithubusercontent.com/x", "ftp://github.com/x",
                          "file:///etc/passwd", "https://github.com\\@evil.example/x", "https://github.com%2eevil.example/x"}) {
      CAPTURE(u);
      CHECK_FALSE(Catalog::parse(signCatalog(catalog({entry("org.a.b", "1.0.0", "2.0.0", u)}))));
      CHECK_FALSE(hosts::allowed(u, ""));
    }
    for (const char *u : {"https://objects.githubusercontent.com/x/y.zip", "https://GitHub.com/x", "https://github.com:443/x"})
      CHECK(hosts::allowed(u, ""));
    CHECK(hosts::allowed("http://127.0.0.1:8999/a.zip", "http://127.0.0.1:8999"));
    CHECK_FALSE(hosts::allowed("http://127.0.0.1:9000/a.zip", "http://127.0.0.1:8999"));
    CHECK_FALSE(hosts::allowed("https://github.com/x", "http://127.0.0.1:8999"));
    CHECK_FALSE(Catalog::parse(signCatalog(catalog({entry("org.a.b", "1.0")}))));
    CHECK_FALSE(Catalog::parse(signCatalog(catalog({entry("org.a.b", "1.0.0", "2.1")}))));
    CHECK_FALSE(Catalog::parse(signCatalog(catalog({entry("Org.A", "1.0.0")}))));
    CHECK_FALSE(Catalog::parse(signCatalog(catalog({entry("org.a.b", "1.0.0"), entry("org.a.b", "1.1.0")}))));
    J later = catalog({entry("org.a.b", "1.0.0")});
    later.set("future", J::obj({{"anything", 1}}));
    CHECK(Catalog::parse(signCatalog(later)));

    const auto seq = [](int n, std::vector<J> p = {entry("org.a.b", "1.0.0")}) {
      return *Catalog::parse(signCatalog(catalog(std::move(p), n)));
    };
    const Catalog c5 = seq(5);
    CHECK_FALSE(Catalog::accept(c5, std::nullopt, ""));
    CHECK(Catalog::accept(seq(4), 5, c5.digest).code == "rollback");
    CHECK_FALSE(Catalog::accept(c5, 5, c5.digest));
    CHECK(Catalog::accept(seq(5, {}), 5, c5.digest).code == "rollback");
    CHECK_FALSE(Catalog::accept(seq(6), 5, c5.digest));
  }

  TEST_CASE("the catalogue: which release each Rig takes") {
    Temp t;
    const std::string id = "org.a.b";
    const auto parse = [&](const J &newer, std::vector<std::string> gone = {}, J large = J()) {
      J e = entry(id, "1.0.1", "2.1.0");
      e.set("newer", newer).set("large", large);
      return Catalog::parse(signCatalog(
          catalog({e}, 3, J::arr({J::obj({{"id", id}, {"versions", J::strings(gone)}})}))));
    };
    const J two = J::arr({release("1.10.0", "2.3.0", 'd', 4), release("1.1.0", "2.2.0", 'c', 3)});
    const auto brief = [&](const Catalog &c, const std::string &rig, const std::string &have = "") {
      const J rows = c.offers(have.empty() ? std::map<std::string, std::string>() : std::map<std::string, std::string>{{id, have}}, {}, rig);
      const J &r = rows.at(0);
      return r["version"].str() + " " + r["minRig"].str() + " " + r["state"].str();
    };
    const auto c = parse(two);
    REQUIRE_MESSAGE(static_cast<bool>(c), c.error().message);
    CHECK(brief(*c, "2.1.2") == "1.0.1 2.1.0 install");
    CHECK(brief(*c, "2.2.9") == "1.1.0 2.2.0 install");
    CHECK(brief(*c, "2.3.0") == "1.10.0 2.3.0 install");
    CHECK(brief(*c, "2.0.2") == "1.0.1 2.1.0 needs-rig");
    CHECK(brief(*c, "2.2.0", "1.0.1") == "1.1.0 2.2.0 update");
    CHECK(brief(*c, "2.2.0", "1.10.0") == "1.1.0 2.2.0 older");
    CHECK(c->offers({{id, "1.0.1"}}, {id}, "2.2.0").at(0)["state"].str() == "folder");
    CHECK(c->pick(id, "2.3.0")->sha256 == std::string(64, 'd'));
    CHECK(c->pick(id, "2.3.0")->permissions.empty());  // never an older release's summary
    CHECK(c->pick(id, "2.3.0")->description == "Follow SetFlow");
    CHECK(c->update(id, "1.0.1", "2.2.0")->version == "1.1.0");
    CHECK_FALSE(c->update(id, "1.0.1", "2.1.2"));
    CHECK_FALSE(c->installCheck(id, "", false, "2.2.0"));
    CHECK(c->installCheck(id, "1.1.0", false, "2.2.0").code == "installed");
    CHECK(c->installCheck(id, "1.10.0", false, "2.2.0").code == "downgrade");
    CHECK(c->installCheck(id, "1.0.1", true, "2.2.0").code == "origin");
    CHECK(c->installCheck("org.a.none", "", false, "2.2.0").code == "not-found");
    CHECK(has(c->installCheck(id, "", false, "2.0.2").message, "needs Worship Rig 2.1.0 "));

    CHECK(brief(*parse(two, {"1.1.0"}), "2.2.0") == "1.0.1 2.1.0 install");
    CHECK_FALSE(parse(two, {"1.1.0"})->update(id, "1.1.0", "2.2.0"));
    CHECK(brief(*parse(two, {"1.0.1"}), "2.1.2") == "1.1.0 2.2.0 needs-rig");
    CHECK(parse(two, {"1.0.1", "1.1.0", "1.10.0"})->offers({}, {}, "2.3.0").size() == 0);
    CHECK(parse(two, {"1.0.1", "1.1.0", "1.10.0"})->installCheck(id, "", false, "2.3.0").code == "revoked");
    const auto big = parse(two, {}, J::arr({release("2.0.0", "2.8.0", 'e', 160 << 20)}));
    CHECK(brief(*big, "2.8.0", "1.10.0") == "2.0.0 2.8.0 update");
    CHECK(brief(*big, "2.7.0") == "1.10.0 2.3.0 install");
    CHECK_FALSE(parse(two, {}, J::arr({release("1.10.0", "2.8.0")})));
    CHECK_FALSE(parse(two, {}, J::arr({release("2.0.0", "2.8.0", 'e', 265 << 20)})));
    J nine = J::arr();
    for (int i = 1; i < 10; ++i) nine.push(release("1." + std::to_string(i) + ".0", "2.2.0"));
    for (const J &bad : {J("x"), J(nullptr), nine, J::arr({"1.1.0"}), J::arr({release("1.0.1", "2.2.0")}),
                         J::arr({release("1.0.0", "2.2.0")}), J::arr({release("1.1.0", "2.2.0"), release("1.1.0+b", "2.3.0")}),
                         J::arr({release("1.1", "2.2.0")}), J::arr({release("1.1.0", "2.2")})}) {
      const auto r = parse(bad);
      REQUIRE_FALSE(r);
      CHECK_MESSAGE(r.error().message.starts_with("plugins[0].newer"), r.error().message);
    }
    CHECK(compareVersions("1.0.0-rc.2", "1.0.0-rc.10") == -1);
    CHECK(compareVersions("1.0.0-1", "1.0.0-a") == -1);
    CHECK(compareVersions("1.0.0-a", "1.0.0-a.1") == -1);
    CHECK(compareVersions("1.0.0-a+x", "1.0.0-a+y") == 0);
    CHECK(compareVersions("2.10.0", "2.9.5") == 1);
  }

  TEST_CASE("the catalogue: sound packs have a list of their own") {
    Temp t;
    const auto pack = [](const std::string &id, const J &group, const J &label) {
      J e = entry(id, "1.0.0", "2.9.0");
      e.set("kind", "content").set("soundPack", J::obj({{"name", "Grand"}, {"version", "1.0.0"}, {"size", 112000000}}));
      return e.set("group", group).set("label", label);
    };
    const auto parse = [](std::vector<J> packs) {
      J d = catalog({entry("com.ryanmye.setflow", "1.0.0")});
      d.set("packs", J::arr(std::move(packs)));
      return Catalog::parse(signCatalog(d));
    };
    const auto c = parse({pack("org.example.z", "grand", "Full"), pack("org.example.a", "grand", "Small")});
    REQUIRE_MESSAGE(static_cast<bool>(c), c.error().message);
    const J rows = c->packOffers({{"org.example.a", "1.0.0"}}, "2.9.0");
    REQUIRE(rows.size() == 2);
    CHECK(rows.at(0)["label"].str() == "Full");
    CHECK(rows.at(1)["state"].str() == "installed");
    CHECK(c->offers({}, {}, "2.9.0").size() == 1);
    CHECK(c->packOffers({}, "2.8.0").size() == 0);
    CHECK_FALSE(parse({entry("org.example.p", "1.0.0")}));
    CHECK_FALSE(parse({pack("org.example.z", "grand", J())}));
    CHECK_FALSE(parse({pack("com.ryanmye.setflow", J(), J())}));
  }

  TEST_CASE("updates by themselves: from where, and the last word") {
    using namespace autoupdate;
    CHECK(route(true, true, true, false, false) == Route::catalogue);
    CHECK(route(true, false, true, true, true) == Route::catalogue);
    CHECK(route(true, false, true, false, true) == Route::none);
    CHECK(route(true, false, false, true, true) == Route::none);
    CHECK(route(false, false, true, true, true) == Route::folder);
    CHECK(route(false, false, true, true, false) == Route::none);
    CHECK(route(false, true, true, true, true) == Route::none);
    CHECK(on(Route::catalogue, {}));
    CHECK_FALSE(on(Route::folder, {}));
    CHECK_FALSE(on(Route::catalogue, false));

    Store s;
    const std::string id = "org.example.auto", sid = "org.example.autosigned";
    const Installed free = *s.i->commit(s.stage(id, "1.1.0", false), "folder");
    const Installed own = *s.i->commit(s.stage(sid, "1.1.0", true), "catalogue");
    const auto verdict = [&](const Installed &now, const std::string &i, const std::string &v, bool sg, Route r,
                             const J &perms = notify(), const J &approved = notify(), bool gone = false,
                             const std::string &kind = "integration") {
      const Staged n = s.stage(i, v, sg, perms);
      const Verdict x = check(now, n, r, approved, kind, gone);
      Installs::discard(n);
      return x;
    };
    const J more = J::obj({{"notify", true}, {"actions", J::arr({"panic"})}});
    CHECK(verdict(free, id, "1.2.0", false, Route::folder).what == Verdict::install);
    CHECK(verdict(free, id, "1.2.0", false, Route::folder, J::obj()).what == Verdict::install);
    CHECK(verdict(own, sid, "1.2.0", true, Route::catalogue).what == Verdict::install);
    CHECK(verdict(free, id, "1.2.0", false, Route::folder, more).what == Verdict::ask);
    CHECK(verdict(own, sid, "1.2.0", true, Route::catalogue, more).what == Verdict::ask);
    CHECK(verdict(free, id, "1.2.0", false, Route::folder, notify(), notify(), false, "content").what == Verdict::ask);
    CHECK(verdict(free, id, "1.2.0", false, Route::folder, notify(), J()).what == Verdict::ask);
    CHECK(verdict(own, sid, "1.2.0", true, Route::catalogue, notify(), J()).what == Verdict::install);
    CHECK(has(verdict(free, "org.example.other", "1.2.0", false, Route::folder).why, "not org.example.auto"));
    CHECK(has(verdict(own, sid, "1.2.0", false, Route::folder).why, "not signed"));
    CHECK(has(verdict(free, id, "1.2.0", false, Route::catalogue).why, "not signed"));
    CHECK(has(verdict(free, id, "1.0.9", false, Route::folder).why, "not above"));
    CHECK(has(verdict(free, id, "1.1.0-rc.1", false, Route::folder).why, "not above"));
    CHECK(has(verdict(free, id, "1.2.0", false, Route::folder, notify(), notify(), true).why, "withdrawn"));

    const auto ex = [](std::vector<std::pair<std::string, std::string>> l) {
      J a = J::arr();
      for (const auto &[n, w] : l) a.push(J::obj({{"name", n}, {"label", w}}));
      return J::obj({{"notify", true}, {"exports", a}});
    };
    const J had = ex({{"next", "Next"}, {"stop", "Stop"}}), now = ex({{"next", "Next mood"}, {"rain", "Rain"}, {"train", "Train"}});
    CHECK(verdict(own, sid, "1.2.0", true, Route::catalogue, now, had).what == Verdict::install);
    CHECK(verdict(free, id, "1.2.0", false, Route::folder, now, had).what == Verdict::ask);
    CHECK(verdict(free, id, "1.2.0", true, Route::catalogue, now, had).what == Verdict::ask);
    const grants::ExportChange x = grants::exportChange(had, now);
    CHECK(x.added == 2);
    CHECK(x.gone.dump() == R"([{"name":"stop","label":"Stop"}])");
    // read entries count by their place: an importer's picks are bound to it
    CHECK_FALSE(grants::covers(*J::parse(R"({"read":["a","b"]})"), *J::parse(R"({"read":["b","a"]})")));
    CHECK(grants::covers(*J::parse(R"({"actions":["a","b"]})"), *J::parse(R"({"actions":["b"]})")));
    CHECK(grants::added(*J::parse(R"({"write":["pads"]})"), *J::parse(R"({"write":["pads"],"quotaGB":5})")).dump() ==
          R"({"quotaGB":5})");
  }

  TEST_CASE("updates keep what is the user's; origins never mix") {
    Store s;
    const std::string id = "org.example.follows";
    REQUIRE(s.i->commit(s.stage(id, "1.0.0", true), "folder"));
    CHECK_FALSE(s.i->fromCatalogue(id));
    CHECK(s.i->source(id));
    s.i->approve(id, notify(), "integration");
    s.i->setEnabled(id, true);
    s.i->set(id, "playUnder", true);
    CHECK(s.i->storageSet(id, "k", "kept", 1 << 18).empty());
    CHECK(s.i->storageSet(id, "big", std::string(1 << 18, 'x'), 1 << 18) == "too-large");
    s.w.flush();
    write(s.s.root / id / ".sounds/rain.wav", "rain");
    CHECK(s.i->commit(s.stage(id, "1.1.0", false), "catalogue").error().code == "origin");
    CHECK(s.i->load(id)->manifest->version == "1.0.0");
    REQUIRE(s.i->commit(s.stage(id, "1.1.0", true), "catalogue"));
    const Installed p = *s.i->load(id);
    CHECK(p.manifest->version == "1.1.0");
    CHECK_FALSE(p.enabled);
    CHECK(s.i->fromCatalogue(id));
    CHECK_FALSE(s.i->source(id));
    CHECK(s.i->approved(id)["notify"].yes());
    CHECK(s.i->flag(id, "playUnder") == true);
    CHECK(s.i->storage(id)["k"].str() == "kept");
    CHECK(slurp(s.s.root / id / "data.json") == R"({"k":"kept"})");
    CHECK(slurp(s.s.root / id / ".sounds/rain.wav") == "rain");
    CHECK(s.i->of(id)["updated"]["version"].str() == "1.1.0");
    CHECK(s.i->of(id)["updated"]["at"].num() > 1e12);
    CHECK(s.i->commit(s.stage(id, "1.2.0", true), "folder").error().code == "origin");

    // a second store on the same folder reads what the first wrote
    s.w.flush();
    Installs again(s.s, s.w);
    CHECK(again.approved(id)["notify"].yes());
    CHECK(again.storage(id)["k"].str() == "kept");

    const std::string was = "org.example.wassigned";
    REQUIRE(s.i->commit(s.stage(was, "1.0.0", true), "folder"));
    s.i->approve(was, notify(), "integration");
    s.i->set(was, "auto", true);
    REQUIRE(s.i->commit(s.stage(was, "1.1.0", false), "folder"));
    CHECK(s.i->approved(was).none());
    CHECK_FALSE(s.i->flag(was, "auto"));

    s.i->revokedCheck = [](const std::string &, const std::string &v) { return v == "6.6.6"; };
    CHECK(s.i->commit(s.stage(was, "6.6.6", false), "folder").error().code == "revoked");
    s.i->set(was, "revoked", "1.1.0");
    CHECK(has(s.i->blocked(*s.i->load(was)), "withdrawn"));

    CHECK(s.i->remove(id).empty());
    CHECK_FALSE(fs::exists(s.s.root / id));
    CHECK(s.i->of(id).none());
    CHECK(s.i->storageSet(id, "k", 1, 100) == "stopped");
    CHECK(s.i->storage(id).size() == 0);
  }

  TEST_CASE("settings: fitted, merged, and a secret never in the open") {
    Store s;
    const J fields = *J::parse(R"([{"key":"host","type":"lan-host","label":"H","required":true},
      {"key":"n","type":"number","label":"N","min":1,"max":9,"default":3,"off":true},
      {"key":"pw","type":"secret","label":"Password"},{"key":"m","type":"choice","label":"M","choices":
      [{"value":"a","label":"A"},{"value":"b","label":"B"}],"default":"a"}])");
    folder(s.src, "org.example.set");
    J o = *J::parse(slurp(s.src / "manifest.json"));
    o.set("settings", fields).set("permissions", *J::parse(R"({"net":[{"proto":"ws","host":"$setting:host","port":80,"scope":"lan"}]})"));
    write(s.src / "manifest.json", o.dump());
    const Installed p = *s.i->commit(*s.i->stage(s.src), "folder");
    const Manifest &m = *p.manifest;
    CHECK(pinnedSettings(m) == std::set<std::string>{"host"});
    CHECK(form::missing(fitSettings(J(), m), m) == std::vector<std::string>{"H"});
    CHECK(fitSettings(*J::parse(R"({"n":99,"m":"b","gone":1})"), m).sorted() == R"({"m":"b","n":3})");
    auto r = mergeSettings(J(), *J::parse(R"({"host":"10.0.0.2","pw":"hunter22","n":null})"), {}, m, true);
    REQUIRE_FALSE(r.error);
    s.i->setSettings(p.id(), r.values, m);
    s.w.flush();
    CHECK(s.i->settings(p.id())["pw"].str() == "hunter22");
    CHECK(slurp(s.s.root / ".state.json").find("hunter22") == std::string::npos);
    const J v = form::view(s.i->settings(p.id()), m);
    CHECK(v["secrets"]["pw"].yes());
    CHECK(v["values"]["pw"].none());
    CHECK(v["values"]["n"].null());
    CHECK(mergeSettings(J(), *J::parse(R"({"pw":"x"})"), {}, m).error->key == "pw");  // a plugin can't set one
    CHECK(mergeSettings(J(), *J::parse(R"({"host":"a b"})"), {}, m).error->key == "host");
    CHECK(mergeSettings(J(), *J::parse(R"({"x":1})"), {}, m).error->key == "x");
    CHECK_FALSE(mergeSettings(r.values, *J::parse(R"({"pw":null})"), {"host"}, m, true).values.has("host"));
  }

  TEST_CASE("a folder looked at: what is there, on its way, and still what was added") {
    Store s;
    const std::string id = "org.example.looked";
    CHECK_FALSE(files::lookAt(s.src));
    folder(s.src, id);
    sign(s.src, id);
    const auto a = files::lookAt(s.src);
    REQUIRE(a);
    CHECK(a->files.size() == 4);
    CHECK(files::lookAt(s.src) == a);
    CHECK(files::namesIn(s.src)->version == "1.0.0");
    const Installed p = *s.i->commit(*s.i->stage(s.src), "folder");
    using autoupdate::untouched;
    CHECK(untouched(p, s.src));
    CHECK(untouched(p, std::nullopt));
    CHECK(untouched(p, s.t.p / "gone"));
    write(s.src / ".DS_Store", "");
    CHECK(untouched(p, s.src));
    write(s.src / "main.js", "hello(); ");
    CHECK_FALSE(untouched(p, s.src));
    folder(s.src, id);
    write(s.src / "new.js", "x");
    CHECK_FALSE(untouched(p, s.src));
    folder(s.src, "org.example.another");
    CHECK(untouched(p, s.src));
    write(p.dir / "main.js", "evil();");
    CHECK_FALSE(untouched(p, std::nullopt));
    folder(s.src, id, "1.1.0");
    for (const char *n : {".main.js.icloud", "blob.bin.part", ".x.tmp", "big.WAV.download"}) {
      write(s.src / n, "");
      CHECK_FALSE(files::lookAt(s.src)->waiting.empty());
      fs::remove(s.src / n);
    }
    CHECK(files::lookAt(s.src)->waiting.empty());
  }

  TEST_CASE("when a newer version in a folder is taken") {
    using autoupdate::FolderWatch;
    using Step = FolderWatch::Step;
    const std::map<std::string, std::int64_t> installed = {{"manifest.json", 10}, {"main.js", 20}, {"lib/x.js", 30}};
    const auto look = [](std::map<std::string, std::int64_t> sizes, std::string waiting = "") {
      files::Look l;
      l.waiting = std::move(waiting);
      for (const auto &[k, v] : sizes) l.files[k].size = v;
      return l;
    };
    const files::Look full = look({{"manifest.json", 10}, {"main.js", 25}, {"lib/x.js", 30}}),
                      later = look({{"manifest.json", 10}, {"main.js", 25}, {"lib/x.js", 31}});
    FolderWatch w;
    const auto step = [&](const std::optional<files::Look> &l, double t, const char *v = "1.1.0") {
      return w.look(l, files::Names{"org.example.w", v}, "org.example.w", "1.0.0", installed, t);
    };
    CHECK(step(full, 0) == Step::again);
    CHECK(w.wait == 30);
    CHECK(step(full, 12) == Step::again);
    CHECK(step(full, 30) == Step::take);
    w = {};
    step(full, 0);
    CHECK(step(later, 29) == Step::again);
    CHECK(w.wait == 30);
    CHECK(step(look({{"main.js", 25}}, "main.js is not on this PC"), 60) == Step::later);
    CHECK(step(std::nullopt, 80) == Step::later);
    step(look({{"manifest.json", 11}, {"main.js", 25}}), 100);
    CHECK(w.wait == 600);  // a file is missing
    step(look({{"manifest.json", 11}, {"main.js", 20}, {"lib/x.js", 30}}), 200);
    CHECK(w.wait == 600);  // only the manifest is new
    for (const char *v : {"1.0.0", "0.9.0", "1.0.0-rc.1"}) CHECK(step(full, 300, v) == Step::nothing);
    w = {};
    w.settled = full;
    CHECK(step(full, 0) == Step::later);
    CHECK(step(later, 1) == Step::again);
  }

  // ---- sound packs

  using Tree = std::map<std::string, std::string>;
  const Tree v1 = {{"manifest.json", "{\"instruments\":[1]}"}, {"CREDITS.md", "by us"}, {"bell/v0/C4.wav", "ding"}};
  const Tree v2 = {{"manifest.json", "{\"instruments\":[1,2]}"}, {"CREDITS.md", "by us"}, {"bell/v0/C4.wav", "ding"}, {"gong/v0/C2.wav", "dong"}};
  std::string digestOf(const Tree &t) {
    pack::Files f;
    for (const auto &[k, v] : t) f[k].sha = sha256(v);
    return pack::digest(f);
  }
  void plant(const fs::path &d, const Tree &t) {
    for (const auto &[k, v] : t) write(d / k, v);
  }
  PackSpec spec(const Tree &t = v2, const std::string &version = "2.0.0", const Tree &earlier = v1) {
    PackSpec s;
    s.name = "Test sounds";
    s.version = version;
    s.files = digestOf(t);
    s.bytes = 40;
    s.earlier = {digestOf(earlier)};
    return s;
  }

  TEST_CASE("sound pack: whose folder is it") {
    using pack::Found;
    CHECK(pack::digest({{"a.txt", {0, 0, sha256("a")}}, {"b/c.md", {0, 0, sha256("c")}},
                        {"manifest.json", {0, 0, sha256(R"({"instruments":[1]})")}}}) ==
          "5449edfa9c3501e431187780f883a2f7e09dabbadefd606254baf3cced8f2e5c");  // rigp's
    for (const char *f : {"a/C4.m4a", "manifest.json", "CREDITS.md", "a/pack.json"}) CHECK(pack::allowed(f));
    for (const char *f : {"a/run.sh", "a/x", "songs/a.json", "Songs/a.json", "pack.json", "x.html", "a.wav/x", "x.exe"})
      CHECK_FALSE(pack::allowed(f));
    Temp t;
    const fs::path d = t.p / "Test sounds";
    CHECK(pack::look(d, spec(), {}).found == Found::none);
    plant(d, v2);
    write(d / ".DS_Store", "x");
    write(d / "desktop.ini", "x");
    const pack::Look now = pack::look(d, spec(), {});
    CHECK(now.found == Found::current);
    REQUIRE(now.record);
    CHECK(now.record->files.size() == 4);
    CHECK(pack::Record::parse(now.record->json()) == now.record);
    CHECK(pack::untouched(*now.record));
    Tree v3 = v2;
    v3["bell/v0/C4.wav"] = "ting";
    CHECK(pack::look(d, spec(v3, "3.0.0", {}), now.record).found == Found::older);
    CHECK(pack::look(d, spec(v3, "3.0.0", v2), {}).found == Found::older);
    CHECK(pack::look(d, spec(v3, "3.0.0", {}), {}).found == Found::changed);
    CHECK(pack::look(d, spec(v3, "1.9.0", {}), now.record).found == Found::current);
    write(d / "bell/v0/D4.wav", "mine");
    CHECK(pack::look(d, spec(), now.record).found == Found::changed);
    CHECK_FALSE(pack::untouched(*now.record));
    fs::remove(d / "bell/v0/D4.wav");
    CHECK(pack::look(d, spec(), now.record).found == Found::current);
    write(d / "gong/v0/C2.wav", "DONG!");
    CHECK(pack::look(d, spec(), now.record).found == Found::changed);
    disk::remove(d);
    fs::create_directories(d);
    CHECK(pack::look(d, spec(), {}).found == Found::older);
    disk::remove(d);
    plant(t.p / "Elsewhere", v1);
    fs::create_directory_symlink(t.p / "Elsewhere", d);
    CHECK(pack::look(d, spec(), {}).found == Found::changed);
  }

  TEST_CASE("sound pack: a zip, checked and unpacked, into place and back") {
    Temp t;
    const fs::path samples = t.p / "Samples";
    const auto zipOf = [](const Tree &f, const std::string &dir = "Test sounds", std::vector<Entry> more = {}) {
      std::vector<Entry> e;
      for (const auto &[k, v] : f) e.push_back({dir + "/" + k, v, 0100600});
      e.insert(e.end(), more.begin(), more.end());
      return rawZip(e);
    };
    const auto unpack = [&](const std::string &bytes, const Tree &f = v2, std::string sha = "", int more = 0) {
      const fs::path work = *pack::makeWork(samples);
      write(work / "sounds.zip", bytes);
      PackSpec s = spec(f);
      s.sha256 = sha.empty() ? sha256(bytes) : sha;
      s.size = static_cast<std::int64_t>(bytes.size()) + more;
      return std::pair{pack::unpack(work / "sounds.zip", s, work), work};
    };
    const auto [good, work] = unpack(zipOf(v2));
    REQUIRE_MESSAGE(static_cast<bool>(good), good.error().message);
    const fs::path to = samples / "Test sounds";
    CHECK(pack::place(good->dir, to, work).empty());
    CHECK(slurp(to / "gong/v0/C2.wav") == "dong");
    CHECK(unpack(zipOf(v2), v2, std::string(64, '0')).first.error().code == "checksum");
    CHECK(unpack(zipOf(v2), v2, "", 1).first.error().code == "checksum");
    CHECK(unpack(zipOf(v1)).first.error().code == "checksum");
    CHECK(unpack(zipOf(v2, "Other")).first.error().code == "invalid");
    for (const Entry &e : {Entry{"Test sounds/../x.wav", "x"}, Entry{"Test sounds/run.sh", "x"}, Entry{"Test sounds/songs/a.json", "x"},
                           Entry{"x.wav", "x"}, Entry{"Test sounds/l.wav", "x", 0120777}, Entry{"Test sounds/.x.wav", "x"}})
      CHECK(unpack(zipOf(v2, "Test sounds", {e})).first.error().code == "invalid");
    CHECK(unpack(zipOf(v2, "Test sounds", {{"Test sounds/extra/C4.wav", "x"}})).first.error().code == "checksum");

    // the old one goes aside, the new one in; with nothing to put there, what is there stays
    const auto [older, w2] = unpack(zipOf(v1), v1);
    CHECK(pack::place(older->dir, to, w2).empty());
    CHECK(pack::digest(*pack::contents(to)) == digestOf(v1));
    CHECK_FALSE(pack::place(t.p / "gone", to, w2).empty());
    CHECK(pack::digest(*pack::contents(to)) == digestOf(v1));

    // a quit between the two moves: the old folder comes back; nothing else of the user's is touched
    const fs::path w3 = *pack::makeWork(samples);
    fs::create_directories(w3 / "old-x");
    fs::rename(to, w3 / "old-x/Test sounds");
    write(samples / "Mine/a.wav", "x");
    write(samples / ".rig-pack-notes/a.wav", "x");
    pack::leftovers(samples);
    CHECK(disk::names(samples) == std::vector<std::string>{".rig-pack-notes", "Mine", "Test sounds"});
    CHECK(pack::digest(*pack::contents(to)) == digestOf(v1));
    CHECK(pack::room(100, 1ll << 40).empty());
    CHECK(pack::room(100, -1).empty());
    CHECK(has(pack::room(310000000, 900000000), "310 MB"));
  }

  TEST_CASE("sound pack: beside the plugin, and the folder the user chose") {
    Temp t;
    plant(t.p, {{"Down/Amb/manifest.json", R"({"api":"1.6","kind":"integration"})"}, {"Down/Test sounds/manifest.json", R"({"instruments":[1]})"},
                {"Two/A/manifest.json", R"({"api":"1.6"})"}, {"Two/B/manifest.json", R"({"api":"1.6"})"}});
    CHECK(pack::pluginFolder(t.p / "Down/Amb")->filename() == "Amb");
    CHECK(pack::pluginFolder(t.p / "Down")->filename() == "Amb");
    CHECK(has(pack::pluginFolder(t.p / "Down/Test sounds").error().message, "folder of sounds"));
    CHECK(pack::pluginFolder(t.p / "Two")->filename() == "Two");
    const fs::path from = t.p / "Beside/Test sounds";
    plant(from, v2);
    write(from / ".DS_Store", "x");
    const auto r = pack::copy(from, spec(), *pack::makeWork(t.p));
    REQUIRE(r);
    REQUIRE(*r);
    CHECK((*r)->files.size() == 4);
    CHECK_FALSE(fs::exists((*r)->dir / ".DS_Store"));
    write(from / "bell/v0/C4.wav", "Ding");
    CHECK_FALSE(pack::copy(from, spec(), *pack::makeWork(t.p)));
  }
}
