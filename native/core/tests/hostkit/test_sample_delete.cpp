// Lane DELSOUNDS: deleting My Samples sounds (src/hostkit/sample_delete.h) on small generated trees in a temp folder.
// The trash function here moves into another temp folder: nothing ever goes to the real Trash, and no real library is
// read (every root is a temp folder).
#include <sys/stat.h>
#include <unistd.h>

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

#include "doctest.h"
#include "js_json.h"
#include "rig/rig_hostkit.h"
#include "sample_delete.h"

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

/** A stand-in Trash: moves into <trash>/<n> <name>, records every call; `failOn` makes one path fail. */
struct FakeTrash {
  std::string dir;
  std::vector<std::string> calls;
  std::string failOn;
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

std::vector<std::string> strs(const JVal &arr, const char *key) {
  std::vector<std::string> out;
  for (const JVal &v : arr.arr) out.push_back(v.get(key)->str);
  return out;
}

}  // namespace

TEST_SUITE("hostkit-sample-delete") {
  TEST_CASE("the list: each sound, its pack, whether it can go alone") {
    Lib L;
    skPack(L.t, "Samples", "sunday-keys-piano", {"sk-church-grand", "sk-felt"});
    skPack(L.t, "Samples", "sunday-keys-pad", {"sk-warm-pad"});
    gbPack(L.t, "Samples", "yamaha-grand-piano");
    const JVal l = L.list();
    REQUIRE(l.get("instruments")->arr.size() == 4);
    const JVal *grand = inst(l, "user:sk-church-grand");
    REQUIRE(grand);
    CHECK(grand->get("pack")->str == "sunday-keys-piano");
    CHECK(grand->get("name")->str == "sk-church-grand (Sunday Keys)");
    CHECK(grand->get("alone")->b);
    CHECK(grand->get("blocked")->type == JVal::Null);
    CHECK(inst(l, "user:yamaha-grand-piano")->get("alone")->b);
    CHECK(inst(l, "user:sk-warm-pad")->get("alone")->b);
    for (const JVal &p : l.get("packs")->arr) CHECK_MESSAGE(p.get("whole")->b, p.get("slug")->str);
    CHECK(L.trash.calls.empty());
  }

  TEST_CASE("one sound inside a category pack: its folder to the Trash, the pack list rewritten without it") {
    Lib L;
    skPack(L.t, "Samples", "sunday-keys-piano", {"sk-church-grand", "sk-felt"});
    const std::string pack = L.root + "/sunday-keys-piano";
    const std::string before = slurp(pack + "/manifest.json");
    const JVal r = L.del(R"(["user:sk-church-grand"])");
    CHECK(r.get("ok")->b);
    REQUIRE(r.get("trashed")->arr.size() == 1);
    CHECK(nth(r.get("trashed"), 0).get("what")->str == "folder");
    CHECK(nth(r.get("trashed"), 0).get("path")->str == pack + "/sk-church-grand");
    // the folder (its manifest, .done.json, audio) and then the old pack manifest, in that order
    REQUIRE(L.trash.calls.size() == 2);
    CHECK(L.trash.calls[0] == pack + "/sk-church-grand");
    CHECK(L.trash.calls[1] == pack + "/manifest.json");
    CHECK(isThere(L.trash.dir + "/0 sk-church-grand/.done.json"));
    CHECK(isThere(L.trash.dir + "/0 sk-church-grand/v0-127/C4.m4a"));
    CHECK(slurp(L.trash.dir + "/1 manifest.json") == before);  // Put Back + Replace restores the old list
    CHECK_FALSE(isThere(pack + "/sk-church-grand"));
    CHECK(isThere(pack + "/sk-felt/v0-127/C4.m4a"));
    // the new list: the same form and keys, the other sound unchanged, pretty-printed; no temp file left
    const JVal m = parse(slurp(pack + "/manifest.json"));
    CHECK(m.get("note")->str == "made by batch-app");
    REQUIRE(m.get("instruments")->arr.size() == 1);
    CHECK(nth(m.get("instruments"), 0).get("id")->str == "sk-felt");
    CHECK(nth(m.get("instruments"), 0).get("gainTrim")->num == doctest::Approx(8.1));
    const std::string head = "{\n  \"note\": \"made by batch-app\",\n  \"instruments\": [\n";
    CHECK(slurp(pack + "/manifest.json").rfind(head, 0) == 0);
    std::vector<std::string> left;
    const std::string ls = "ls -A '" + pack + "'";
    FILE *p = ::popen(ls.c_str(), "r");
    char line[256];
    while (p && std::fgets(line, sizeof line, p)) left.emplace_back(line);
    if (p) ::pclose(p);
    CHECK(left == std::vector<std::string>{"manifest.json\n", "sk-felt\n"});
    CHECK(L.ids() == std::vector<std::string>{"sk-felt"});
  }

  TEST_CASE("the last sound of a pack, or all of them at once, takes the pack folder") {
    Lib L;
    skPack(L.t, "Samples", "sunday-keys-piano", {"sk-church-grand", "sk-felt"});
    skPack(L.t, "Samples", "sunday-keys-organ", {"sk-b3", "sk-pipe"});
    CHECK(L.del(R"(["sk-church-grand"])").get("ok")->b);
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
    skPack(L.t, "Samples", "sunday-keys-pad", {"sk-warm-pad"});
    const JVal r = L.del(R"(["user:yamaha-grand-piano","sk-warm-pad"])");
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
    // the old list could not go to the Trash: replaced anyway (the sound's folder is gone), and said so
    L.trash.failOn = L.root + "/sunday-keys-piano/manifest.json";
    const JVal r2 = L.del(R"(["sk-b"])");
    CHECK(r2.get("trashed")->arr.size() == 1);
    CHECK(nth(r2.get("errors"), 0).str.find("the old list could not be moved to the Trash") != std::string::npos);
    CHECK(L.ids() == std::vector<std::string>{"sk-a"});
  }

  TEST_CASE("jsonPretty is JSON.stringify(v, null, 2)") {
    const JVal v = parse(R"({"a":[1,2.5,{"b":null}],"c":{},"d":[],"e":"x\"y","f":true})");
    CHECK(jsonPretty(v) ==
          "{\n  \"a\": [\n    1,\n    2.5,\n    {\n      \"b\": null\n    }\n  ],\n  \"c\": {},\n  \"d\": [],\n"
          "  \"e\": \"x\\\"y\",\n  \"f\": true\n}");
  }
}
