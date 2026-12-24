// Lane DELSOUNDS: deleting My Samples sounds (src/hostkit/sample_delete.h) on small generated trees in a temp folder.
// The trash function here moves into another temp folder: nothing ever goes to the real Trash, and no real library is
// read (every root is a temp folder).
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <functional>
#include <iterator>
#include <string>
#include <vector>

#include "doctest.h"
#include "js_json.h"
#include "rig/rig_hostkit.h"
#include "sample_delete.h"
#if defined(_WIN32)
#include "posix_files_win.h"
#endif

using namespace rig::hostkit;

namespace {

struct Tmp {
  std::string path;
  Tmp() {
    char tmpl[] = "/tmp/rig delsounds \xC3\x84-XXXXXX";  // a space and an Ä on purpose
    char *real = ::realpath(::mkdtemp(tmpl), nullptr);
    path = real;
    std::free(real);
  }
  ~Tmp() {
    std::error_code ec;
    std::filesystem::remove_all(path, ec);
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
  std::string dir(const std::string &rel) const {
    mkdirs(path + "/" + rel);
    return path + "/" + rel;
  }
};

bool isThere(const std::string &p) {
  struct stat st;
  return ::lstat(p.c_str(), &st) == 0;
}

std::string slurp(const std::string &p) {
  std::ifstream f(p, std::ios::binary);
  return std::string(std::istreambuf_iterator<char>(f), {});
}

std::string take(char *s) {
  REQUIRE(s != nullptr);
  std::string out(s);
  rig_hostkit_free(s);
  return out;
}

JVal parse(const std::string &s) {
  const ParseResult r = jsonParse(s);
  REQUIRE_MESSAGE(r.ok, s);
  return r.value;
}

std::string q(const std::string &s) {
  std::string o;
  jsonQuote(s, o);
  return o;
}

/** A stand-in Trash: moves into <trash>/<n> <name>, records every call; `failOn` makes one path fail; `after` runs
 *  after each move (a race: another process changing the folder between two steps). */
struct FakeTrash {
  std::string dir;
  std::vector<std::string> calls;
  std::string failOn;
  std::function<void(const std::string &)> after;
  int n = 0;
  static int fn(const char *path, char *err, size_t cap, void *user) {
    auto *t = static_cast<FakeTrash *>(user);
    t->calls.push_back(path);
    if (t->failOn == path) {
      std::snprintf(err, cap, "%s", "the disk said no");
      return 1;
    }
    const std::string p(path);
    const std::string to = t->dir + "/" + std::to_string(t->n++) + " " + p.substr(p.rfind('/') + 1);
    if (::rename(path, to.c_str()) != 0) {
      std::snprintf(err, cap, "%s", std::strerror(errno));
      return 1;
    }
    if (t->after) t->after(p);
    return 0;
  }
};

/** One converted instrument: `<pack>/<slug>/manifest.json`, `.done.json` and a layer folder with one file. */
std::string skInstrument(const Tmp &t, const std::string &root, const std::string &pack, const std::string &slug) {
  const std::string inst = R"({"id":)" + q(slug) + R"(,"name":)" + q(slug + " (Sunday Keys)") +
                           R"(,"ext":"m4a","layers":[{"vel":[0,127],"dir":)" + q(slug + "/v0-127") +
                           R"(,"notes":["C4"]}],"gainTrim":8.1,"maxSec":15})";
  t.file(root + "/" + pack + "/" + slug + "/manifest.json", R"({"instruments":[)" + inst + "]}");
  t.file(root + "/" + pack + "/" + slug + "/.done.json", R"({"slug":)" + q(slug) + "}");
  t.file(root + "/" + pack + "/" + slug + "/v0-127/C4.m4a", "audio");
  return inst;
}

/** A category pack of `slugs` (the converter's layout), with one extra top-level key the rewrite must keep. */
void skPack(const Tmp &t, const std::string &root, const std::string &pack, const std::vector<std::string> &slugs) {
  std::string list;
  for (const std::string &s : slugs) list += (list.empty() ? "" : ",") + skInstrument(t, root, pack, s);
  t.file(root + "/" + pack + "/manifest.json", R"({"note":"made by batch-app","instruments":[)" + list + "]}");
}

/** A GarageBand import: one instrument, layer folders at the pack's top level. */
void gbPack(const Tmp &t, const std::string &root, const std::string &slug) {
  t.file(root + "/" + slug + "/manifest.json",
         R"({"instruments":[{"id":)" + q(slug) + R"(,"name":"GB","ext":"mp3","layers":[{"vel":[0,64],"dir":"v0-64",)"
         R"("notes":["C4"]},{"vel":[65,127],"dir":"v65-127","notes":["C4"]}]}]})");
  t.file(root + "/" + slug + "/v0-64/C4.mp3", "a");
  t.file(root + "/" + slug + "/v65-127/C4.mp3", "b");
}

struct Lib {
  Tmp t;
  std::string root, rootsJson;
  FakeTrash trash;
  Lib() {
    root = t.dir("Samples");
    rootsJson = "[" + q(root) + "]";
    trash.dir = t.dir("Trash");
  }
  JVal list(const std::string &protect = "null") {
    return parse(take(rig_hostkit_deletable_samples(rootsJson.c_str(), protect.c_str())));
  }
  JVal del(const std::string &idsJson, const std::string &protect = "null") {
    return parse(take(rig_hostkit_trash_samples(rootsJson.c_str(), idsJson.c_str(), protect.c_str(), FakeTrash::fn,
                                                &trash)));
  }
  std::vector<std::string> ids() {
    std::vector<std::string> out;
    const JVal s = parse(take(rig_hostkit_scan_samples(rootsJson.c_str(), nullptr)));
    for (const JVal &i : s.get("instruments")->arr) out.push_back(i.get("id")->str);
    return out;
  }
};

const JVal *inst(const JVal &list, const std::string &id) {
  for (const JVal &i : list.get("instruments")->arr) {
    if (i.get("id")->str == id) return &i;
  }
  FAIL("no instrument " << id);
  return nullptr;
}

/** unsafeTarget's answer as text ("ok" for nullptr) */
std::string why(const char *w) {
  return w ? w : "ok";
}

/** arr[i], or the test case fails (not a crash) */
const JVal &nth(const JVal *arr, std::size_t i) {
  REQUIRE(arr != nullptr);
  REQUIRE(arr->arr.size() > i);
  return arr->arr[i];
}

/** `ls -A`, one name per entry */
std::vector<std::string> ls(const std::string &dir) {
  std::vector<std::string> out;
  std::error_code ec;
  for (const auto &e : std::filesystem::directory_iterator(dir, ec)) out.push_back(e.path().filename().string());
  std::sort(out.begin(), out.end());
  return out;
}

bool isLink(const std::string &p) {
  struct stat st;
  return ::lstat(p.c_str(), &st) == 0 && S_ISLNK(st.st_mode);
}

/** Whether names under `dir` match case-insensitively (APFS' default; a case-sensitive volume skips those checks). */
bool caseInsensitive(const Tmp &t) {
  t.dir("CaseProbe");
  return isThere(t.path + "/caseprobe");
}

/** A pack `slug` whose sounds `ids` each sit in the folder `dirs[i]` (array form). */
void dirPack(const Tmp &t, const std::string &slug, const std::vector<std::string> &ids,
             const std::vector<std::string> &dirs, bool mkdirs = true) {
  std::string list;
  for (std::size_t i = 0; i < ids.size(); ++i) {
    list += (list.empty() ? "" : ",") + std::string(R"({"id":)") + q(ids[i]) +
            R"(,"ext":"wav","layers":[{"dir":)" + q(dirs[i]) + R"(,"notes":["C4"]}]})";
    if (mkdirs) t.file("Samples/" + slug + "/" + dirs[i] + "/C4.wav", "a");
  }
  t.file("Samples/" + slug + "/manifest.json", R"({"instruments":[)" + list + "]}");
}

/** RewriteOps for the tests: each call may run `before` first (another process acting in between); `exfat` makes
 *  the exclusive rename and the hard link fail as on exFAT (ENOTSUP). Installed for one scope by UseOps. */
struct TestOps {
  static inline bool exfat = false;
  static inline std::function<void(const char *op, const char *from, const char *to)> before;
  static int renameExcl(int dfd, const char *from, const char *to) {
    if (before) before("renameExcl", from, to);
    if (exfat) {
      errno = ENOTSUP;
      return -1;
    }
#ifdef __APPLE__
    return ::renameatx_np(dfd, from, dfd, to, RENAME_EXCL);
#elif defined(_WIN32)
    return rigposix::renameExcl(dfd, from, to);
#else
    // Linux CI: like realRenameExcl, no RENAME_EXCL here, so the code falls back to linkat (c96f510c ubuntu build).
    (void)dfd, (void)from, (void)to;
    errno = ENOTSUP;
    return -1;
#endif
  }
  static int link(int dfd, const char *from, const char *to) {
    if (before) before("link", from, to);
    if (exfat) {
      errno = ENOTSUP;
      return -1;
    }
    return ::linkat(dfd, from, dfd, to, 0);
  }
  static int rename(int dfd, const char *from, const char *to) {
    if (before) before("rename", from, to);
    return ::renameat(dfd, from, dfd, to);
  }
};
const RewriteOps kTestOps{TestOps::renameExcl, TestOps::link, TestOps::rename};
struct UseOps {
  const RewriteOps *prev;
  explicit UseOps(bool exfat) {
    TestOps::exfat = exfat;
    TestOps::before = nullptr;
    prev = setRewriteOpsForTest(&kTestOps);
  }
  ~UseOps() {
    setRewriteOpsForTest(prev);
    TestOps::before = nullptr;
    TestOps::exfat = false;
  }
};

std::vector<std::string> strs(const JVal &arr, const char *key) {
  std::vector<std::string> out;
  for (const JVal &v : arr.arr) out.push_back(v.get(key)->str);
  return out;
}

}  // namespace

TEST_SUITE("hostkit-sample-delete") {
  TEST_CASE("the list: each sound, its pack, whether it can go alone") {
    Lib L;
    skPack(L.t, "Samples", "sunday-keys-piano", {"sk-demo-grand", "sk-felt"});
    skPack(L.t, "Samples", "sunday-keys-pad", {"sk-demo-pad"});
    gbPack(L.t, "Samples", "yamaha-grand-piano");
    const JVal l = L.list();
    REQUIRE(l.get("instruments")->arr.size() == 4);
    const JVal *grand = inst(l, "user:sk-demo-grand");
    REQUIRE(grand);
    CHECK(grand->get("pack")->str == "sunday-keys-piano");
    CHECK(grand->get("name")->str == "sk-demo-grand (Sunday Keys)");
    CHECK(grand->get("alone")->b);
    CHECK(grand->get("blocked")->type == JVal::Null);
    CHECK(inst(l, "user:yamaha-grand-piano")->get("alone")->b);
    CHECK(inst(l, "user:sk-demo-pad")->get("alone")->b);
    for (const JVal &p : l.get("packs")->arr) CHECK_MESSAGE(p.get("whole")->b, p.get("slug")->str);
    CHECK(L.trash.calls.empty());
  }

  TEST_CASE("one sound inside a category pack: its folder to the Trash, the pack list rewritten without it") {
    Lib L;
    skPack(L.t, "Samples", "sunday-keys-piano", {"sk-demo-grand", "sk-felt"});
    const std::string pack = L.root + "/sunday-keys-piano";
    const std::string before = slurp(pack + "/manifest.json");
    const JVal r = L.del(R"(["user:sk-demo-grand"])");
    CHECK(r.get("ok")->b);
    REQUIRE(r.get("trashed")->arr.size() == 1);
    CHECK(nth(r.get("trashed"), 0).get("what")->str == "folder");
    CHECK(nth(r.get("trashed"), 0).get("path")->str == pack + "/sk-demo-grand");
    // the folder (its manifest, .done.json, audio) and then the old pack manifest, in that order
    REQUIRE(L.trash.calls.size() == 2);
    CHECK(L.trash.calls[0] == pack + "/sk-demo-grand");
    CHECK(L.trash.calls[1] == pack + "/manifest.json");
    CHECK(isThere(L.trash.dir + "/0 sk-demo-grand/.done.json"));
    CHECK(isThere(L.trash.dir + "/0 sk-demo-grand/v0-127/C4.m4a"));
    CHECK(slurp(L.trash.dir + "/1 manifest.json") == before);  // Put Back + Replace restores the old list
    CHECK_FALSE(isThere(pack + "/sk-demo-grand"));
    CHECK(isThere(pack + "/sk-felt/v0-127/C4.m4a"));
    // the new list: the same form and keys, the other sound unchanged, pretty-printed; no temp file left
    const JVal m = parse(slurp(pack + "/manifest.json"));
    CHECK(m.get("note")->str == "made by batch-app");
    REQUIRE(m.get("instruments")->arr.size() == 1);
    CHECK(nth(m.get("instruments"), 0).get("id")->str == "sk-felt");
    CHECK(nth(m.get("instruments"), 0).get("gainTrim")->num == doctest::Approx(8.1));
    const std::string head = "{\n  \"note\": \"made by batch-app\",\n  \"instruments\": [\n";
    CHECK(slurp(pack + "/manifest.json").rfind(head, 0) == 0);
    CHECK(ls(pack) == std::vector<std::string>{"manifest.json", "sk-felt"});
    CHECK(L.ids() == std::vector<std::string>{"sk-felt"});
  }

  TEST_CASE("the last sound of a pack, or all of them at once, takes the pack folder") {
    Lib L;
    skPack(L.t, "Samples", "sunday-keys-piano", {"sk-demo-grand", "sk-felt"});
    skPack(L.t, "Samples", "sunday-keys-organ", {"sk-b3", "sk-pipe"});
    CHECK(L.del(R"(["sk-demo-grand"])").get("ok")->b);
    const JVal r = L.del(R"(["sk-felt"])");
    CHECK(r.get("ok")->b);
    CHECK(nth(r.get("trashed"), 0).get("what")->str == "pack");
    CHECK_FALSE(isThere(L.root + "/sunday-keys-piano"));
    const JVal both = L.del(R"(["user:sk-pipe","user:sk-b3"])");
    CHECK(both.get("ok")->b);
    CHECK(strs(*both.get("trashed"), "what") == std::vector<std::string>{"pack", "pack"});
    CHECK_FALSE(isThere(L.root + "/sunday-keys-organ"));
    REQUIRE_FALSE(L.trash.calls.empty());
    CHECK(L.trash.calls.back() == L.root + "/sunday-keys-organ");
    CHECK(L.ids().empty());
  }

  TEST_CASE("a GarageBand import and a plain one-instrument pack delete their pack folder") {
    Lib L;
    gbPack(L.t, "Samples", "yamaha-grand-piano");
    skPack(L.t, "Samples", "sunday-keys-pad", {"sk-demo-pad"});
    const JVal r = L.del(R"(["user:yamaha-grand-piano","sk-demo-pad"])");
    CHECK(r.get("ok")->b);
    CHECK(L.trash.calls == std::vector<std::string>{L.root + "/yamaha-grand-piano", L.root + "/sunday-keys-pad"});
    CHECK(isThere(L.trash.dir + "/0 yamaha-grand-piano/v65-127/C4.mp3"));
    CHECK(L.ids().empty());
  }

  TEST_CASE("ids only: unknown ids, factory ids and paths are refused, and nothing is trashed") {
    Lib L;
    gbPack(L.t, "Samples", "mine");
    L.t.file("outside/victim.txt", "keep");
    const JVal r = L.del(R"(["piano-salamander","factory:x","../outside","/etc","user:../../outside",")" + L.t.path +
                         R"(/outside","user:","",null,7])");
    CHECK_FALSE(r.get("ok")->b);
    CHECK(r.get("trashed")->arr.empty());
    CHECK(r.get("refused")->arr.size() == 6);
    for (const JVal &x : r.get("refused")->arr) CHECK(x.get("why")->str == "not found in My Samples");
    CHECK(L.trash.calls.empty());
    CHECK(isThere(L.t.path + "/outside/victim.txt"));
    CHECK(isThere(L.root + "/mine/manifest.json"));
    // nothing asked: not ok, nothing done
    CHECK_FALSE(L.del("[]").get("ok")->b);
    CHECK_FALSE(L.del("not json").get("ok")->b);
    CHECK(L.trash.calls.empty());
  }

  TEST_CASE("safety: a sound folder that is a link out of My Samples is refused; its target is untouched") {
    Lib L;
    skPack(L.t, "Samples", "sunday-keys-piano", {"sk-felt"});
    // a second sound whose folder is a link to a folder outside the root
    L.t.file("elsewhere/precious/v0-127/C4.m4a", "keep");
    REQUIRE(::symlink((L.t.path + "/elsewhere/precious").c_str(),
                      (L.root + "/sunday-keys-piano/sk-linked").c_str()) == 0);
    L.t.file("Samples/sunday-keys-piano/manifest.json",
             R"({"instruments":[{"id":"sk-felt","ext":"m4a","layers":[{"dir":"sk-felt/v0-127","notes":["C4"]}]},)"
             R"({"id":"sk-linked","ext":"m4a","layers":[{"dir":"sk-linked/v0-127","notes":["C4"]}]}]})");
    const JVal l = L.list();
    CHECK_FALSE(inst(l, "user:sk-linked")->get("alone")->b);
    const JVal r = L.del(R"(["sk-linked"])");
    CHECK_FALSE(r.get("ok")->b);
    REQUIRE(r.get("refused")->arr.size() == 1);
    CHECK(nth(r.get("refused"), 0).get("why")->str.find("is a link") != std::string::npos);
    CHECK(L.trash.calls.empty());
    CHECK(isThere(L.t.path + "/elsewhere/precious/v0-127/C4.m4a"));
    CHECK(parse(slurp(L.root + "/sunday-keys-piano/manifest.json")).get("instruments")->arr.size() == 2);
  }

  TEST_CASE("safety: a layer path with '..' never makes a sound's folder; a pack folder linked from outside is not "
            "a pack") {
    Lib L;
    L.t.file("Samples/p/manifest.json",
             R"({"instruments":[{"id":"a","ext":"wav","layers":[{"dir":"a/v1","notes":["C4"]},)"
             R"({"dir":"a/../../outside","notes":["C4"]}]},)"
             R"({"id":"b","ext":"wav","layers":[{"dir":"b","notes":["C4"]}]}]})");
    L.t.dir("Samples/p/a/v1");
    L.t.dir("Samples/p/b");
    L.t.file("outside/x.wav", "keep");
    // a pack folder that is a link to a folder outside the root (the scan skips it with an error line)
    L.t.file("ext/linked/manifest.json",
             R"({"instruments":[{"id":"ext","ext":"wav","layers":[{"dir":"v","notes":["C4"]}]}]})");
    REQUIRE(::symlink((L.t.path + "/ext/linked").c_str(), (L.root + "/linked").c_str()) == 0);
    const JVal r = L.del(R"(["a","ext"])");
    CHECK_FALSE(r.get("ok")->b);
    REQUIRE(r.get("refused")->arr.size() == 2);
    // an unknown id is refused while the ids are read, before any pack is looked at
    CHECK(strs(*r.get("refused"), "id") == std::vector<std::string>{"user:ext", "user:a"});
    CHECK(nth(r.get("refused"), 0).get("why")->str == "not found in My Samples");
    CHECK(nth(r.get("refused"), 1).get("why")->str ==
          "its files are not in a folder of their own: delete the whole pack (p) instead");
    CHECK(L.trash.calls.empty());
    CHECK(isThere(L.root + "/p/a/v1"));
    CHECK(isThere(L.t.path + "/outside/x.wav"));
    CHECK(isThere(L.t.path + "/ext/linked/manifest.json"));
  }

  TEST_CASE("safety: a pack folder that is a link inside the root is never trashed whole") {
    Lib L;
    gbPack(L.t, "Samples", "real");
    REQUIRE(::symlink((L.root + "/real").c_str(), (L.root + "/alias").c_str()) == 0);  // 'alias' sorts first
    const JVal l = L.list();
    CHECK(inst(l, "user:real")->get("pack")->str == "alias");
    CHECK(inst(l, "user:real")->get("blocked")->str == "the pack folder is a link");
    const JVal r = L.del(R"(["real"])");
    CHECK_FALSE(r.get("ok")->b);
    CHECK(L.trash.calls.empty());
    CHECK(isThere(L.root + "/real/v0-64/C4.mp3"));
  }

  TEST_CASE("safety: protected folders (the pad folder, the app) are never trashed, nor anything holding them") {
    Lib L;
    skPack(L.t, "Samples", "sunday-keys-pad", {"sk-a", "sk-b"});
    gbPack(L.t, "Samples", "gb");
    const std::string pads = L.t.dir("Samples/gb/My Pads");  // a pad folder chosen inside a pack
    const std::string protect = "[" + q(pads) + "," + q(L.root + "/sunday-keys-pad/sk-a") + "]";
    const JVal l = L.list(protect);
    CHECK(inst(l, "user:gb")->get("blocked")->str == "a protected folder");
    CHECK_FALSE(inst(l, "user:sk-a")->get("alone")->b);
    CHECK(inst(l, "user:sk-b")->get("alone")->b);
    const JVal r = L.del(R"(["gb","sk-a"])", protect);
    CHECK_FALSE(r.get("ok")->b);
    CHECK(r.get("refused")->arr.size() == 2);
    CHECK(L.trash.calls.empty());
    CHECK(isThere(pads));
    CHECK(isThere(L.root + "/sunday-keys-pad/sk-a/v0-127/C4.m4a"));
  }

  TEST_CASE("unsafeTarget: only plain folders strictly inside a root by their real path") {
    Tmp t;
    const std::string root = t.dir("R");
    t.dir("R/p/f");
    t.file("R/p/manifest.json", "{}");
    t.dir("out");
    REQUIRE(::symlink((t.path + "/out").c_str(), (root + "/lnk").c_str()) == 0);
    t.dir("out/inner");
    const std::vector<std::string> roots{root}, none;
    CHECK(unsafeTarget(root + "/p", true, roots, none) == nullptr);
    CHECK(unsafeTarget(root + "/p/f", true, roots, none) == nullptr);
    CHECK(unsafeTarget(root + "/p/manifest.json", false, roots, none) == nullptr);
    CHECK(why(unsafeTarget(root, true, roots, none)) == "it holds a My Samples folder");
    CHECK(why(unsafeTarget(t.path, true, roots, none)) == "it holds a My Samples folder");
    CHECK(why(unsafeTarget(t.path + "/out", true, roots, none)) == "outside the My Samples folders");
    CHECK(why(unsafeTarget(root + "/p/../p", true, roots, none)) == "not a plain path");
    CHECK(why(unsafeTarget(root + "/p/./f", true, roots, none)) == "not a plain path");
    CHECK(why(unsafeTarget(root + "/p/", true, roots, none)) == "not a plain path");
    CHECK(why(unsafeTarget("p/f", true, roots, none)) == "not an absolute path");
    CHECK(why(unsafeTarget(root + "/lnk", true, roots, none)) == "is a link");
    CHECK(why(unsafeTarget(root + "/lnk/inner", true, roots, none)) == "a link above it leads elsewhere");
    CHECK(why(unsafeTarget(root + "/nope", true, roots, none)) == "not found");
    CHECK(why(unsafeTarget(root + "/p/manifest.json", true, roots, none)) == "not a folder");
    CHECK(why(unsafeTarget(root + "/p", true, roots, {root + "/p/f"})) == "a protected folder");
    CHECK(why(unsafeTarget(root + "/p/f", true, roots, {root + "/p"})) == "a protected folder");
    CHECK(why(unsafeTarget(root + "/p", true, {}, none)) == "outside the My Samples folders");
  }

  TEST_CASE("a pack that also holds songs/ is never trashed whole; its last sound takes only its folder and list") {
    Lib L;
    skPack(L.t, "Samples", "mine", {"sk-a", "sk-b"});
    L.t.file("Samples/mine/songs/set.json", "[]");
    CHECK(inst(L.list(), "user:sk-a")->get("alone")->b);
    const JVal r = L.del(R"(["sk-a","sk-b"])");
    CHECK(r.get("ok")->b);
    CHECK(strs(*r.get("trashed"), "what") == std::vector<std::string>{"folder", "folder"});
    CHECK(isThere(L.root + "/mine/songs/set.json"));
    CHECK_FALSE(isThere(L.root + "/mine/manifest.json"));  // no list left: the old one is in the Trash
    REQUIRE_FALSE(L.trash.calls.empty());
    CHECK(L.trash.calls.back() == L.root + "/mine/manifest.json");
    CHECK(L.ids().empty());
  }

  TEST_CASE("sounds sharing a folder go only together (the whole pack); the other forms keep their form") {
    Lib L;
    // top-level array form; a and b share 'shared/'
    L.t.file("Samples/arr/manifest.json",
             R"([{"id":"a","ext":"wav","layers":[{"dir":"shared/a","notes":["C4"]}]},)"
             R"({"id":"b","ext":"wav","layers":[{"dir":"shared/b","notes":["C4"]}]},)"
             R"({"id":"c","ext":"wav","layers":[{"files":{"C4":"c/C4.wav","D4":"c/x/D4.wav"}}]}])");
    L.t.dir("Samples/arr/shared/a");
    L.t.dir("Samples/arr/shared/b");
    L.t.dir("Samples/arr/c/x");
    // object-map form, ids from the keys, dir defaulting to the id
    L.t.file("Samples/map/manifest.json",
             R"({"v":2,"instruments":{"m1":{"ext":"wav","layers":[{"notes":["C4"]}]},)"
             R"("m2":{"ext":"wav","layers":[{"notes":["C4"]}]}}})");
    L.t.dir("Samples/map/m1");
    L.t.dir("Samples/map/m2");
    const JVal l = L.list();
    CHECK_FALSE(inst(l, "user:a")->get("alone")->b);
    CHECK(inst(l, "user:c")->get("alone")->b);
    CHECK(inst(l, "user:m2")->get("alone")->b);
    const JVal r = L.del(R"(["a","c","m2"])");
    CHECK_FALSE(r.get("ok")->b);
    CHECK(strs(*r.get("refused"), "id") == std::vector<std::string>{"user:a"});
    CHECK(nth(r.get("refused"), 0).get("why")->str ==
          "its folder is shared with other sounds of the pack: delete the whole pack (arr) instead");
    const JVal arr = parse(slurp(L.root + "/arr/manifest.json"));
    REQUIRE(arr.type == JVal::Arr);
    CHECK(strs(arr, "id") == std::vector<std::string>{"a", "b"});
    const JVal map = parse(slurp(L.root + "/map/manifest.json"));
    CHECK(map.get("v")->num == 2);
    REQUIRE(map.get("instruments")->type == JVal::Obj);
    REQUIRE(map.get("instruments")->obj.size() == 1);
    CHECK(map.get("instruments")->obj[0].first == "m1");
    CHECK(isThere(L.root + "/map/m1"));
    CHECK_FALSE(isThere(L.root + "/map/m2"));
    // a and b together: the whole pack
    const JVal ab = L.del(R"(["a","b"])");
    CHECK(ab.get("ok")->b);
    CHECK_FALSE(isThere(L.root + "/arr"));
    CHECK(L.ids() == std::vector<std::string>{"m1"});
  }

  TEST_CASE("a Trash that fails: the sound stays, its list is not rewritten; no trash function: nothing happens") {
    Lib L;
    skPack(L.t, "Samples", "sunday-keys-piano", {"sk-a", "sk-b"});
    const std::string before = slurp(L.root + "/sunday-keys-piano/manifest.json");
    L.trash.failOn = L.root + "/sunday-keys-piano/sk-a";
    const JVal r = L.del(R"(["sk-a"])");
    CHECK_FALSE(r.get("ok")->b);
    CHECK(nth(r.get("refused"), 0).get("why")->str == "could not be moved to the Trash");
    CHECK(nth(r.get("errors"), 0).str.find("the disk said no") != std::string::npos);
    CHECK(slurp(L.root + "/sunday-keys-piano/manifest.json") == before);
    CHECK(L.trash.calls.size() == 1);
    const JVal none = parse(take(rig_hostkit_trash_samples(L.rootsJson.c_str(), R"(["sk-b"])", nullptr, nullptr,
                                                           nullptr)));
    CHECK_FALSE(none.get("ok")->b);
    CHECK(isThere(L.root + "/sunday-keys-piano/sk-b"));
  }

  TEST_CASE("S2: the old list can't go to the Trash: nothing is written over it, no temp file is left") {
    Lib L;
    skPack(L.t, "Samples", "sunday-keys-piano", {"sk-a", "sk-b"});
    const std::string pack = L.root + "/sunday-keys-piano";
    const std::string before = slurp(pack + "/manifest.json");
    L.trash.failOn = pack + "/manifest.json";
    const JVal r = L.del(R"(["sk-b"])");
    CHECK_FALSE(r.get("ok")->b);
    CHECK(strs(*r.get("trashed"), "what") == std::vector<std::string>{"folder"});  // the folder did go
    REQUIRE(r.get("errors")->arr.size() == 1);
    CHECK(nth(r.get("errors"), 0).str ==
          "sunday-keys-piano/manifest.json: the list still names sk-b (it could not be moved to the Trash: the disk "
          "said no)");
    CHECK(slurp(pack + "/manifest.json") == before);
    CHECK(ls(pack) == std::vector<std::string>{"manifest.json", "sk-a"});
    // the last sound of a pack that can't go whole (songs/ beside it): its list is kept too, never emptied
    skPack(L.t, "Samples", "mine", {"solo"});
    L.t.file("Samples/mine/songs/set.json", "[]");
    const std::string mine = slurp(L.root + "/mine/manifest.json");
    L.trash.failOn = L.root + "/mine/manifest.json";
    const JVal r2 = L.del(R"(["solo"])");
    CHECK(strs(*r2.get("trashed"), "what") == std::vector<std::string>{"folder"});
    CHECK(nth(r2.get("errors"), 0).str.find("mine/manifest.json: the list still names solo") == 0);
    CHECK(slurp(L.root + "/mine/manifest.json") == mine);
  }

  TEST_CASE("S2: a manifest.json that is a link is never replaced; its target is untouched") {
    Lib L;
    L.t.file("elsewhere/p.json",
             R"({"instruments":[{"id":"a","ext":"wav","layers":[{"dir":"a","notes":["C4"]}]},)"
             R"({"id":"b","ext":"wav","layers":[{"dir":"b","notes":["C4"]}]}]})");
    const std::string target = slurp(L.t.path + "/elsewhere/p.json");
    L.t.file("Samples/p/a/C4.wav", "a");
    L.t.file("Samples/p/b/C4.wav", "b");
    REQUIRE(::symlink((L.t.path + "/elsewhere/p.json").c_str(), (L.root + "/p/manifest.json").c_str()) == 0);
    REQUIRE(L.ids() == std::vector<std::string>{"a", "b"});  // the scan follows the link
    // R2-N1: known before anything goes: listed blocked, refused, the sound's folder stays
    CHECK(inst(L.list(), "user:a")->get("blocked")->str == "its pack's list can't be changed (is a link)");
    const JVal r = L.del(R"(["a"])");
    CHECK_FALSE(r.get("ok")->b);
    CHECK(nth(r.get("refused"), 0).get("why")->str == "its pack's list can't be changed (is a link)");
    CHECK(isLink(L.root + "/p/manifest.json"));
    CHECK(slurp(L.t.path + "/elsewhere/p.json") == target);
    CHECK(ls(L.root + "/p") == std::vector<std::string>{"a", "b", "manifest.json"});
    CHECK(L.trash.calls.empty());
  }

  TEST_CASE("S2: the pack folder swapped for a link mid-delete: nothing is written outside My Samples") {
    // before the rewrite (after the sound's folder went): the re-check refuses
    {
      Lib L;
      dirPack(L.t, "p", {"a", "b"}, {"a", "b"});
      const std::string outside = L.t.file("OUTSIDE/manifest.json", "PRECIOUS OUTSIDE FILE");
      L.trash.after = [&](const std::string &p) {
        if (p != L.root + "/p/a") return;
        REQUIRE(::rename((L.root + "/p").c_str(), (L.t.path + "/moved").c_str()) == 0);
        REQUIRE(::symlink((L.t.path + "/OUTSIDE").c_str(), (L.root + "/p").c_str()) == 0);
      };
      const JVal r = L.del(R"(["a"])");
      CHECK_FALSE(r.get("ok")->b);
      CHECK(nth(r.get("errors"), 0).str == "p/manifest.json: the list still names a (is a link)");
      CHECK(slurp(outside) == "PRECIOUS OUTSIDE FILE");
      CHECK(ls(L.t.path + "/OUTSIDE") == std::vector<std::string>{"manifest.json"});
      CHECK(L.trash.calls.size() == 1);
    }
    // after the old list went to the Trash: the new one goes into the folder that was checked (by descriptor), not
    // through the link
    {
      Lib L;
      dirPack(L.t, "p", {"a", "b"}, {"a", "b"});
      const std::string outside = L.t.file("OUTSIDE/manifest.json", "PRECIOUS OUTSIDE FILE");
      L.trash.after = [&](const std::string &p) {
        if (p != L.root + "/p/manifest.json") return;
        REQUIRE(::rename((L.root + "/p").c_str(), (L.t.path + "/moved").c_str()) == 0);
        REQUIRE(::symlink((L.t.path + "/OUTSIDE").c_str(), (L.root + "/p").c_str()) == 0);
      };
      const JVal r = L.del(R"(["a"])");
      CHECK(slurp(outside) == "PRECIOUS OUTSIDE FILE");
      CHECK(ls(L.t.path + "/OUTSIDE") == std::vector<std::string>{"manifest.json"});
      const JVal moved = parse(slurp(L.t.path + "/moved/manifest.json"));
      CHECK(strs(*moved.get("instruments"), "id") == std::vector<std::string>{"b"});
      CHECK(ls(L.t.path + "/moved") == std::vector<std::string>{"b", "manifest.json"});
    }
  }

  TEST_CASE("R2-N1: a pack folder that can't be written: listed blocked, refused, nothing trashed") {
    Lib L;
    dirPack(L.t, "p", {"a", "b"}, {"a", "b"});
#if defined(_WIN32)
    const auto allow = [&](const char *how) { return std::system(("icacls \"" + L.root + "/p\" " + how + " >nul").c_str()); };
    REQUIRE(allow("/deny *S-1-1-0:(WD,AD)") == 0);
#else
    REQUIRE(::chmod((L.root + "/p").c_str(), 0555) == 0);
#endif
    const JVal l = L.list();
    const JVal r = L.del(R"(["a"])");
#if defined(_WIN32)
    REQUIRE(allow("/remove:d *S-1-1-0") == 0);
#else
    REQUIRE(::chmod((L.root + "/p").c_str(), 0755) == 0);
#endif
    CHECK(inst(l, "user:a")->get("blocked")->str == "its pack's list can't be changed (the pack folder is read-only)");
    CHECK(nth(r.get("refused"), 0).get("why")->str ==
          "its pack's list can't be changed (the pack folder is read-only)");
    CHECK(L.trash.calls.empty());
    CHECK(ls(L.root + "/p") == std::vector<std::string>{"a", "b", "manifest.json"});
  }

  TEST_CASE("R2-S1: a volume without RENAME_EXCL or hard links (exFAT): the list is rewritten, never lost") {
    Lib L;
    UseOps ops(true);
    skPack(L.t, "Samples", "sunday-keys-piano", {"sk-a", "sk-b"});
    const std::string pack = L.root + "/sunday-keys-piano";
    const JVal r = L.del(R"(["sk-a"])");
    CHECK(r.get("ok")->b);
    CHECK(r.get("errors")->arr.empty());
    CHECK(L.trash.calls == std::vector<std::string>{pack + "/sk-a", pack + "/manifest.json"});
    CHECK(ls(pack) == std::vector<std::string>{"manifest.json", "sk-b"});
    CHECK(L.ids() == std::vector<std::string>{"sk-b"});
  }

  TEST_CASE("R2-S1, R2-N2: a manifest.json put back by another writer after the old one went is never replaced; "
            "the new list is kept beside it") {
    for (const bool exfat : {false, true}) {
      CAPTURE(exfat);
      Lib L;
      UseOps ops(exfat);
      skPack(L.t, "Samples", "sunday-keys-piano", {"sk-a", "sk-b"});
      const std::string pack = L.root + "/sunday-keys-piano";
      L.trash.after = [&](const std::string &p) {
        if (p == pack + "/manifest.json") L.t.file("Samples/sunday-keys-piano/manifest.json", "WRITER");
      };
      const JVal r = L.del(R"(["sk-a"])");
      CHECK_FALSE(r.get("ok")->b);
      CHECK(nth(r.get("errors"), 0).str ==
            "sunday-keys-piano/manifest.json: a manifest.json went to the Trash, but the new list could not be put in "
            "its place (File exists); the new list is kept as sunday-keys-piano/manifest.json.new: check the pack "
            "folder");
      CHECK(slurp(pack + "/manifest.json") == "WRITER");
      const JVal kept = parse(slurp(pack + "/manifest.json.new"));
      CHECK(strs(*kept.get("instruments"), "id") == std::vector<std::string>{"sk-b"});
      CHECK(ls(pack) == std::vector<std::string>{"manifest.json", "manifest.json.new", "sk-b"});
    }
  }

  TEST_CASE("R2-N2: the pack folder replaced by another real folder mid-rewrite: nothing in it is trashed") {
    Lib L;
    UseOps ops(false);
    dirPack(L.t, "p", {"a", "b"}, {"a", "b"});
    const std::string before = slurp(L.root + "/p/manifest.json");
    bool swapped = false;
    TestOps::before = [&](const char *, const char *, const char *) {
      if (swapped) return;
      swapped = true;
      REQUIRE(::rename((L.root + "/p").c_str(), (L.root + "/p-old").c_str()) == 0);
      L.t.file("Samples/p/manifest.json", "NEW FOLDER");
    };
    const JVal r = L.del(R"(["a"])");
    CHECK(swapped);
    CHECK_FALSE(r.get("ok")->b);
    CHECK(nth(r.get("errors"), 0).str == "p/manifest.json: the list still names a (the pack folder changed meanwhile)");
    CHECK(slurp(L.root + "/p/manifest.json") == "NEW FOLDER");
    CHECK(L.trash.calls == std::vector<std::string>{L.root + "/p/a"});
    CHECK(slurp(L.root + "/p-old/manifest.json") == before);
    CHECK(ls(L.root + "/p-old") == std::vector<std::string>{"b", "manifest.json"});
  }

  TEST_CASE("S1: object-map form: an entry's own id wins over its key, as in the scan, for the list, the match and "
            "the rewrite") {
    Lib L;
    L.t.file("Samples/m/manifest.json",
             R"({"instruments":{"a":{"id":"b","name":"Bee","ext":"wav","layers":[{"dir":"X","notes":["C4"]}]},)"
             R"("b":{"id":"zzz","name":"Zed","ext":"wav","layers":[{"dir":"Y","notes":["C4"]}]},)"
             R"("c":{"name":"Cee","ext":"wav","layers":[{"notes":["C4"]}]}}})");
    L.t.file("Samples/m/X/C4.wav", "x");
    L.t.file("Samples/m/Y/C4.wav", "y");
    L.t.file("Samples/m/c/C4.wav", "c");
    REQUIRE(L.ids() == std::vector<std::string>{"b", "zzz", "c"});
    const JVal l = L.list();
    CHECK(inst(l, "user:b")->get("name")->str == "Bee");
    CHECK(inst(l, "user:b")->get("alone")->b);
    CHECK(inst(l, "user:zzz")->get("alone")->b);
    const JVal r = L.del(R"(["user:b"])");
    CHECK(r.get("ok")->b);
    CHECK(strs(*r.get("trashed"), "path") == std::vector<std::string>{L.root + "/m/X"});
    CHECK_FALSE(isThere(L.root + "/m/X"));
    CHECK(isThere(L.root + "/m/Y/C4.wav"));
    const JVal m = parse(slurp(L.root + "/m/manifest.json"));
    REQUIRE(m.get("instruments")->type == JVal::Obj);
    REQUIRE(m.get("instruments")->obj.size() == 2);
    CHECK(m.get("instruments")->obj[0].first == "b");  // Zed's entry, still under its key
    CHECK(m.get("instruments")->obj[1].first == "c");
    CHECK(L.ids() == std::vector<std::string>{"zzz", "c"});
    // a non-string own id makes the entry unusable: never matched by its key
    L.t.file("Samples/n/manifest.json",
             R"({"instruments":{"k":{"id":7,"ext":"wav","layers":[{"dir":"K","notes":["C4"]}]},)"
             R"("j":{"ext":"wav","layers":[{"dir":"J","notes":["C4"]}]}}})");
    L.t.file("Samples/n/K/C4.wav", "k");
    L.t.file("Samples/n/J/C4.wav", "j");
    const JVal r2 = L.del(R"(["k","j"])");
    CHECK(strs(*r2.get("refused"), "id") == std::vector<std::string>{"user:k"});
    CHECK(strs(*r2.get("trashed"), "path") == std::vector<std::string>{L.root + "/n/J"});
    CHECK(isThere(L.root + "/n/K/C4.wav"));
  }

  TEST_CASE("N1: folder names compare as the disk does (case, NFC/NFD): songs/, shared folders, spelling") {
    Lib L;
    // NFD on disk, NFC in the list: APFS finds it, the real path differs; refused with its own reason
    dirPack(L.t, "u", {"u1", "u2"}, {"\xC3\x9C", "v"}, false);
    L.t.file("Samples/u/U\xCC\x88/C4.wav", "u");
    L.t.file("Samples/u/v/C4.wav", "v");
    if (isThere(L.root + "/u/\xC3\x9C")) {
      const JVal r = L.del(R"(["u1"])");
      CHECK(nth(r.get("refused"), 0).get("why")->str ==
            "its folder's name is spelled differently on disk (case or accents): delete the whole pack (u) instead");
      CHECK(isThere(L.root + "/u/U\xCC\x88/C4.wav"));
    } else {
      MESSAGE("this volume tells NFC from NFD: the spelling check is skipped");
    }
    if (!caseInsensitive(L.t)) {
      MESSAGE("a case-sensitive volume: the case checks are skipped");
      return;
    }
    // a patch pack's songs folder named in another case
    dirPack(L.t, "pp", {"x", "y"}, {"Songs", "y"});
    L.t.file("Samples/pp/Songs/set.json", "[]");
    const JVal r1 = L.del(R"(["x"])");
    CHECK(nth(r1.get("refused"), 0).get("why")->str ==
          "its files are in the pack's songs folder: delete the whole pack (pp) instead");
    CHECK(isThere(L.root + "/pp/Songs/set.json"));
    // two sounds naming one folder in two cases
    dirPack(L.t, "pc", {"p1", "p2"}, {"Piano", "piano"}, false);
    L.t.file("Samples/pc/Piano/C4.wav", "p");
    CHECK_FALSE(inst(L.list(), "user:p1")->get("alone")->b);
    const JVal r2 = L.del(R"(["p1"])");
    CHECK(nth(r2.get("refused"), 0).get("why")->str ==
          "its folder is shared with other sounds of the pack: delete the whole pack (pc) instead");
    CHECK(isThere(L.root + "/pc/Piano/C4.wav"));
    // the list in one case, the disk in another
    dirPack(L.t, "pd", {"d1", "d2"}, {"felt", "d2"}, false);
    L.t.file("Samples/pd/Felt/C4.wav", "f");
    L.t.file("Samples/pd/d2/C4.wav", "d");
    const JVal r3 = L.del(R"(["d1"])");
    CHECK(nth(r3.get("refused"), 0).get("why")->str ==
          "its folder's name is spelled differently on disk (case or accents): delete the whole pack (pd) instead");
    CHECK(L.trash.calls.empty());
  }

  TEST_CASE("N2: the list says what the delete does: the last sound of a pack with songs/ can be deleted") {
    Lib L;
    skPack(L.t, "Samples", "mine", {"solo"});
    L.t.file("Samples/mine/songs/set.json", "[]");
    const JVal l = L.list();
    CHECK(inst(l, "user:solo")->get("alone")->b);
    CHECK(inst(l, "user:solo")->get("blocked")->type == JVal::Null);
    const JVal r = L.del(R"(["solo"])");
    CHECK(r.get("ok")->b);
    CHECK(L.trash.calls == std::vector<std::string>{L.root + "/mine/solo", L.root + "/mine/manifest.json"});
    CHECK(isThere(L.root + "/mine/songs/set.json"));
    // a sound at the pack's top level in such a pack can't go at all: listed blocked, refused alike
    L.t.file("Samples/top/manifest.json",
             R"({"instruments":[{"id":"t","ext":"wav","layers":[{"files":{"C4":"C4.wav"}}]}]})");
    L.t.file("Samples/top/C4.wav", "t");
    L.t.file("Samples/top/songs/set.json", "[]");
    const JVal l2 = L.list();
    CHECK(inst(l2, "user:t")->get("blocked")->str == "the pack folder also holds songs (songs/)");
    CHECK(nth(L.del(R"(["t"])").get("refused"), 0).get("why")->str == "the pack folder also holds songs (songs/)");
  }

  TEST_CASE("N3: a sound whose folder is already gone goes alone: only its entry leaves the list") {
    Lib L;
    skPack(L.t, "Samples", "sunday-keys-pad", {"sk-a", "sk-b", "sk-c"});
    const std::string pack = L.root + "/sunday-keys-pad";
    REQUIRE(std::filesystem::remove_all(pack + "/sk-a") > 0);
    const JVal l = L.list();
    CHECK(inst(l, "user:sk-a")->get("alone")->b);
    CHECK(inst(l, "user:sk-a")->get("missing")->b);
    CHECK(inst(l, "user:sk-a")->get("blocked")->type == JVal::Null);
    CHECK_FALSE(inst(l, "user:sk-b")->get("missing")->b);
    const JVal r = L.del(R"(["sk-a"])");
    CHECK(r.get("ok")->b);
    CHECK(strs(*r.get("trashed"), "what") == std::vector<std::string>{"list"});
    CHECK(L.trash.calls == std::vector<std::string>{pack + "/manifest.json"});
    CHECK(L.ids() == std::vector<std::string>{"sk-b", "sk-c"});
    CHECK(isThere(pack + "/sk-b/v0-127/C4.m4a"));
  }

  TEST_CASE("jsonPretty is JSON.stringify(v, null, 2)") {
    const JVal v = parse(R"({"a":[1,2.5,{"b":null}],"c":{},"d":[],"e":"x\"y","f":true})");
    CHECK(jsonPretty(v) ==
          "{\n  \"a\": [\n    1,\n    2.5,\n    {\n      \"b\": null\n    }\n  ],\n  \"c\": {},\n  \"d\": [],\n"
          "  \"e\": \"x\\\"y\",\n  \"f\": true\n}");
  }
}
