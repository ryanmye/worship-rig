// The rules of a running plugin on Windows: what the Mac's own tests say (native/apple/tests/plugins/*.swift and the
// vectors beside them), run over src/plugins/run. Plain C++: any system.
#define DOCTEST_CONFIG_IMPLEMENT_WITH_MAIN
#include <doctest.h>

#include <cmath>
#include <fstream>
#include <limits>
#include <sstream>

#include "cards.h"
#include "disk.h"
#include "policy.h"
#include "session.h"
#include "text.h"
#include "user_sounds.h"

using namespace rigplug;
using Do = Out::Do;

namespace {

std::string slurp(const std::string &rel) {
  std::ifstream f(std::string(RIG_REPO) + "/" + rel, std::ios::binary);
  std::stringstream s;
  s << f.rdbuf();
  return s.str();
}
J json(const std::string &s) {
  const auto j = J::parse(s);
  REQUIRE_MESSAGE(j.has_value(), s);
  return *j;
}
J vectors(const char *name) { return json(slurp(std::string("native/apple/tests/plugins/") + name)); }

struct Spec {
  std::string perms = "{}", api = "1.0", kind = "integration", more = "{}";
};
std::shared_ptr<const Manifest> manifest(const Spec &x) {
  J o = json(R"({"id":"org.example.t","name":"T","version":"1.0.0","minRig":"2.0.0","entry":"main.js","author":"a","license":"MIT"})");
  o.set("api", x.api).set("kind", x.kind).set("permissions", json(x.perms));
  o.set(x.kind, x.kind == "importer" ? json(R"({"outputs":["samples"]})") : J::obj());
  if (o["permissions"].has("panel")) o.set("panel", json(R"({"title":"Ambient"})"));
  if (o["permissions"].has("window")) o.set("window", json(R"({"entry":"ui/window.html","title":"Lights","width":800,"height":500})"));
  const J more = json(x.more);
  for (const auto &[k, v] : more.fields()) o.set(k, v);
  auto m = Manifest::parse(o.dump(), "2.9.0");
  REQUIRE_MESSAGE(m, m.error().code << ": " << m.error().message << " " << o.dump());
  return std::make_shared<const Manifest>(std::move(*m));
}

const J kUp = J::obj({{"rtc", "undefined"}, {"wt", "undefined"}, {"md", "undefined"}, {"sp", "undefined"}});
std::set<std::string> kinds(std::initializer_list<std::set<std::string>> all) {
  std::set<std::string> s;
  for (const auto &x : all) s.insert(x.begin(), x.end());
  return s;
}

Session raw(const Spec &x, std::set<std::string> extra = {}, J settings = J::obj(), std::optional<int> stored = {}) {
  const auto m = manifest(x);
  Session::Start st;
  st.rigVersion = "2.9.0";
  st.extra = std::move(extra);
  st.settings = stored && *stored < m->settingsVersion ? settings : fitSettings(settings, *m);
  st.storedVersion = stored;
  return Session(m, Limits(), std::move(st));
}
Outs hello(Session &s, double now = 0) {
  return s.message(J::obj({{"v", 1}, {"t", "hello"}, {"api", s.manifest().api}, {"id", s.manifest().id}, {"version", "1.0.0"}}).dump(), now);
}
Session session(const Spec &x, std::set<std::string> extra = {}) {
  Session s = raw(x, std::move(extra));
  CHECK(s.up(kUp).empty());
  const Outs o = hello(s);
  REQUIRE(o.size() == 2);
  CHECK(o[0].value["t"].str() == "welcome");
  CHECK(o[0].value["api"].str() == "1.7");
  CHECK(o[1].what == Do::ready);
  return s;
}
std::string call(const J &id, const std::string &method, const std::string &args = "") {
  J m = J::obj({{"v", 1}, {"t", "call"}, {"id", id}, {"method", method}});
  if (!args.empty()) m.set("args", json(args));
  return m.dump();
}

const Out *find(const Outs &o, Do what) {
  for (const auto &x : o) if (x.what == what) return &x;
  return nullptr;
}
J sent(const Outs &o) { return find(o, Do::send) ? find(o, Do::send)->value : J(); }
/** The error code sent back; "" = none. */
std::string code(const Outs &o) {
  for (const auto &x : o) if (x.what == Do::send && x.value["t"].str() == "result" && !x.value["ok"].yes()) return x.value["error"]["code"].str();
  return "";
}
std::string value(const Outs &o) {
  for (const auto &x : o) if (x.what == Do::send && x.value["ok"].yes()) return x.value["value"].dump();
  return "-";
}
std::string went(const Outs &o) { return find(o, Do::hostCall) ? find(o, Do::hostCall)->name : ""; }
bool refused(const Outs &o, const char *c) { return find(o, Do::refused) && find(o, Do::refused)->text == c; }
std::string ended(const Outs &o) { return find(o, Do::end) ? find(o, Do::end)->text : ""; }
/** How many of `n` calls at one moment go on. */
int burst(Session &s, const std::string &method, const std::string &args, int n, double now, int from = 1000) {
  int k = 0;
  for (int i = 0; i < n; ++i) {
    if (went(s.message(call(from + i, method, args), now)) == method) ++k;
    s.answered(from + i);
  }
  return k;
}

}  // namespace

TEST_CASE("crashes: 1 s, 5 s, 30 s, and the third in ten minutes stops it") {
  CrashPolicy p{Limits()};
  CHECK(p.failed(0) == 1);
  CHECK(p.failed(2) == 5);
  CHECK(p.failed(8) == -1);
  CrashPolicy q{Limits()};
  q.failed(0);
  CHECK(q.failed(700) == 5);
  CHECK(q.failed(1400) == 30);
  CHECK(q.failed(1401) == 30);
  CHECK(q.failed(1402) == -1);
  q.reset();
  CHECK(q.failed(1403) == 1);
}

TEST_CASE("buckets, windows and the scheme's gate") {
  Bucket b({10, 10});
  int n = 0;
  for (int i = 0; i < 50; ++i) n += b.take(0);
  CHECK(n == 10);
  CHECK(!b.take(0.05));
  CHECK(b.take(0.1));
  EventWindow w(60);
  CHECK(w.add(0, 5) == 5);
  CHECK(w.add(59.9) == 6);
  CHECK(w.add(60) == 2);
  SchemeGate g{Limits()};
  for (int i = 0; i < 500; ++i) CHECK(g.allow("f" + std::to_string(i), 0));  // each listed file once: free
  n = 0;
  for (int i = 0; i < 300; ++i) n += g.allow("f1", 0);
  CHECK(n == 100);
  n = 0;
  for (int i = 0; i < 300; ++i) n += g.allow("", 1);
  CHECK(n == 20);
}

TEST_CASE("the page must have lost what it may not have") {
  Session s = raw({});
  CHECK(!ended(s.message(R"({"v":1,"t":"hello"})", 0)).empty());
  for (const char *k : {"rtc", "wt", "md", "sp"}) {
    Session x = raw({});
    J f = kUp;
    f.set(k, "function");
    CHECK(ended(x.up(f)).find(k) != std::string::npos);
    CHECK(hello(x).empty());
  }
  Session u = raw({});
  CHECK(!ended(u.up(J::obj())).empty());  // a silent check fails closed
  Session v = raw({});
  CHECK(!ended(v.up(J())).empty());
  CHECK(openFeatures(kUp, false).empty());
  CHECK(openFeatures(kUp, true).size() > 0);  // a window has more to lose
}

TEST_CASE("hello") {
  Session s = raw({});
  s.up(kUp);
  CHECK(refused(s.message(call(1, "rig.info"), 0), "invalid"));
  CHECK(!ended(s.message(R"({"v":1,"t":"hello","api":"1.0","id":"org.example.other","version":"1.0.0"})", 0)).empty());
  Session t = raw({});
  t.up(kUp);
  CHECK(!ended(t.message(R"({"v":1,"t":"hello","api":"1.1","id":"org.example.t","version":"1.0.0"})", 0)).empty());
  Session m = raw({});
  m.up(kUp);
  const Outs mm = m.message(R"({"v":1,"t":"hello","api":"1.0","id":"org.example.t","version":"1.0.1"})", 0);
  CHECK(sent(mm)["reason"].str() == "mismatch");
  CHECK(!ended(mm).empty());
  Session w = session({});
  CHECK(w.helloed());
  CHECK(refused(hello(w), "invalid"));
}

TEST_CASE("rates: 200 at once, 100 too many suspend it") {
  Session s = session({});
  int accepted = 0, limited = 0;
  const Out *end = nullptr;
  Outs o;
  for (int i = 0; i < 400 && !end; ++i) {
    o = s.message(call(i, "rig.info"), 0);
    if (code(o) == "rate-limited") ++limited;
    else if (!sent(o).none()) ++accepted;
    end = find(o, Do::end);
  }
  CHECK(accepted == 199);
  CHECK(limited == 100);
  REQUIRE(end);
  CHECK(end->flag);
  CHECK(s.message(call("x", "rig.info"), 2).empty());
  Session d = session({});
  const Outs r = d.dropped(150, 0, 1);
  REQUIRE(find(r, Do::end));
  CHECK(find(r, Do::end)->flag);
}

TEST_CASE("bad messages: twenty in a minute end the run") {
  Session s = session({});
  const std::string big = R"({"v":1,"t":"log","text":")" + std::string(70000, 'x') + "\"}";
  int n = 0;
  Outs o;
  while (n < 25 && !find(o, Do::end)) {
    o = s.message(n % 3 == 0 ? "{not json" : n % 3 == 1 ? big : R"({"v":1,"t":"teleport"})", 1);
    ++n;
  }
  CHECK(n == 20);
  CHECK(!find(o, Do::end)->flag);
  Session v = session({});
  CHECK(refused(v.message(R"({"v":true,"t":"log","text":"x"})", 1), "invalid"));
}

TEST_CASE("permissions") {
  Session imp = session({R"({"read":[{"pick":"file","label":"x","types":[".pkg"]}],"write":["samples"]})", "1.0", "importer"});
  CHECK(code(imp.message(call(1, "rig.act", R"({"name":"panic"})"), 1)) == "unknown-method");
  CHECK(code(imp.message(call(2, "fs.open", R"({"h":"h1"})"), 1)) == "unknown-method");
  CHECK(code(imp.message(call(3, "convert", "{}"), 1)) == "no-permission");
  CHECK(code(imp.message(call(4, "shell.exec", "{}"), 1)) == "unknown-method");
  Session none = session({R"({"write":["samples"]})", "1.0", "importer"});
  Outs o;
  int n = 0;
  while (n < 25 && !find(o, Do::end)) o = none.message(call(++n, "fs.list", R"({"path":"/etc"})"), 1);
  CHECK(n == 20);
  Session r = session({R"({"read":["song"]})"}, {"rig.get", "rig.subscribe"});
  CHECK(went(r.message(call(1, "rig.get", R"({"what":"song"})"), 1)) == "rig.get");
  CHECK(code(r.message(call(2, "rig.get", R"({"what":"lock"})"), 2)) == "no-permission");
  CHECK(code(r.message(call(3, "rig.get", R"({"what":"moon"})"), 3)) == "invalid");
  CHECK(went(r.message(call(4, "rig.subscribe", R"({"topics":["song"]})"), 4)) == "rig.subscribe");
  CHECK(code(r.message(call(5, "rig.subscribe", R"({"topics":["song","song"]})"), 5)) == "invalid");
}

TEST_CASE("rig.act") {
  Session s = session({R"({"actions":["transposeBy","panic","cueSong"]})"});
  const Outs ok = s.message(call(1, "rig.act", R"({"name":"transposeBy","args":[1]})"), 1);
  REQUIRE(find(ok, Do::act));
  CHECK(find(ok, Do::act)->name == "transposeBy");
  CHECK(code(s.message(call(2, "rig.act", R"({"name":"selectSong"})"), 1)) == "no-permission");
  CHECK(code(s.message(call(3, "rig.act", R"({"name":"importJSON"})"), 1)) == "no-permission");
  CHECK(code(s.message(call(4, "rig.act", R"({"name":"panic","args":{"x":1}})"), 1)) == "invalid");
  const auto acts = [](Session &x, const char *args, int n, int from) {
    int k = 0;
    for (int i = 0; i < n; ++i) k += find(x.message(call(from + i, "rig.act", args), 3), Do::act) != nullptr;
    return k;
  };
  CHECK(acts(s, R"({"name":"transposeBy","args":[0]})", 15, 10) == 10);
  CHECK(acts(s, R"({"name":"panic"})", 8, 40) == 5);  // PANIC has its own
  Session h = session({R"({"actions":["cueSong"]})"});
  CHECK(acts(h, R"({"name":"cueSong","args":["s"]})", 8, 1) == 4);
  const std::pair<const char *, const char *> maps[] = {{"not-trusted", "no-permission"}, {"not-allowed", "no-permission"}, {"locked", "locked"},
                                                        {"mac-only", "mac-only"}, {"stale", "failed"}, {"<script>", "failed"}, {"wrong-pick", "failed"}};
  for (const auto &[raw, want] : maps) CHECK(code(s.actResult(1, J::obj({{"ok", false}, {"error", raw}}))) == want);
  CHECK(code(s.actResult(1, J())) == "timeout");
  CHECK(value(s.actResult(1, json(R"({"ok":true,"ret":3})"))) == "3");
  CHECK(Session::error(1, "bogus", "x")["error"]["code"].str() == "failed");
}

TEST_CASE("status, notices, logs, pings") {
  Session s = session({R"({"notify":true})"});
  const Outs n1 = s.message(call(1, "ui.notify", R"({"text":"hi"})"), 1);
  REQUIRE(find(n1, Do::notify));
  CHECK(find(n1, Do::notify)->text == "hi");
  CHECK(value(n1) == "null");
  CHECK(code(s.message(call(2, "ui.notify", R"({"text":"again"})"), 5)) == "rate-limited");
  CHECK(code(s.message(call(3, "ui.notify", "{\"text\":\"" + std::string(81, 'x') + "\"}"), 20)) == "invalid");
  Session q = session({});
  CHECK(code(q.message(call(1, "ui.notify", R"({"text":"hi"})"), 1)) == "no-permission");
  std::string lang;
  for (int i = 0; i < 2048; ++i) lang += "é";
  const Outs lo = q.message(R"({"v":1,"t":"log","level":"warn","text":")" + lang + "\"}", 1);
  REQUIRE(find(lo, Do::log));
  CHECK(find(lo, Do::log)->name == "warn");
  CHECK(text::length(find(lo, Do::log)->text) == 2048);
  CHECK(refused(q.message(R"({"v":1,"t":"log","level":"warn","text":")" + lang + "x\"}", 1), "invalid"));
  for (const char *bad : {R"({"v":1,"t":"log","text":"no level"})", R"({"v":1,"t":"log","level":"loud","text":"x"})", R"({"v":1,"t":"log","level":"info"})"}) {
    CHECK(!find(q.message(bad, 1), Do::log));
  }
  const J p1 = q.ping(10);
  CHECK(!q.pongOverdue(20));
  q.ping(15);
  CHECK(q.pongOverdue(25));
  q.message(J::obj({{"v", 1}, {"t", "pong"}, {"n", p1["n"]}}).dump(), 25);
  CHECK(q.pongOverdue(25));  // a pong for an older ping doesn't clear a newer one
  q.message(R"({"v":1,"t":"pong","n":2})", 25);
  CHECK(!q.pongOverdue(40));
  CHECK(refused(q.message(R"({"v":1,"t":"pong"})", 30), "invalid"));
  CHECK(!find(q.message(R"({"v":1,"t":"status","state":"ok","text":")" + std::string(81, 'x') + "\"}", 30), Do::status));
  const Outs st = q.message(R"({"v":1,"t":"status","state":"ok","text":")" + std::string(80, 'x') + "\"}", 30);
  REQUIRE(find(st, Do::status));
  CHECK(find(st, Do::status)->text.size() == 80);
  CHECK(refused(q.message(R"({"v":1,"t":"status","state":"idle"})", 30), "invalid"));
}

TEST_CASE("the small calls and the ids") {
  Session s = session({R"({"notify":true,"actions":["go"]})"});
  const J info = sent(s.message(call(1, "rig.info", "{}"), 1))["value"];
  CHECK(info["rig"].str() == "2.9.0");
  CHECK(info["api"].str() == "1.7");
  CHECK(info["methods"].dump().find("rig.act") != std::string::npos);
  CHECK(value(s.message(call(2, "status.set", R"({"state":"warning","text":"x"})"), 1)) == "null");
  CHECK(code(s.message(call(3, "status.set", R"({"state":"busy"})"), 1)) == "invalid");
  const Outs g = s.message(call(6, "storage.get", R"({"key":"a b/é"})"), 1);
  REQUIRE(find(g, Do::storageGet));
  CHECK(find(g, Do::storageGet)->name == "a b/é");
  CHECK(code(s.message(call(7, "storage.get", "{}"), 1)) == "invalid");
  CHECK(code(s.message(call(8, "storage.get", "{\"key\":\"" + std::string(129, 'k') + "\"}"), 1)) == "invalid");
  const Outs del = s.message(call(9, "storage.set", R"({"key":"a","value":null})"), 1);
  REQUIRE(find(del, Do::storageSet));
  CHECK(find(del, Do::storageSet)->value.null());
  CHECK(code(s.message(call(10, "storage.set", R"({"key":"a"})"), 1)) == "invalid");
  CHECK(code(s.message(call(11, "settings.migrate", "{}"), 1)) == "unknown-method");
  const Outs a = s.message(call(13, "rig.act", R"({"name":"go"})"), 1);
  REQUIRE(find(a, Do::act));
  CHECK(find(a, Do::act)->value.dump() == "[]");
  CHECK(code(s.message(call(14, "settings.get", "[1]"), 1)) == "invalid");
  // ids: 1-64 printable ASCII characters or 0..2^53-1, each once at a time
  for (const char *bad : {"-1", "1.5", "9007199254740992", "true", "\"\"", "\"é\"", "\"a b\"", "\"a\\n\"", "null"}) {
    CHECK_MESSAGE(refused(s.message(std::string(R"({"v":1,"t":"call","method":"settings.get","id":)") + bad + "}", 1), "invalid"), bad);
  }
  Session i = session({});
  CHECK(value(i.message(call(9007199254740991.0, "settings.get"), 1)) == "{}");
  CHECK(value(i.message(call(std::string(64, '~'), "settings.get"), 1)) == "{}");
  CHECK(refused(i.message(call(std::string(65, '~'), "settings.get"), 1), "invalid"));
  CHECK(value(i.message(R"({"v":1,"t":"call","id":20,"method":"settings.get","later":1})", 1)) == "{}");
  // a result nobody asked for, and one that was
  CHECK(refused(s.message(R"({"v":1,"t":"result","id":"rig.99","ok":true,"value":1})", 1), "invalid"));
  const J hc = s.call("importer.scan", json(R"({"roots":["h1"]})"));
  const std::string answer = R"({"v":1,"t":"result","id":")" + hc["id"].str() + R"(","ok":true,"value":{}})";
  const Outs hr = s.message(answer, 1);
  REQUIRE(find(hr, Do::hostResult));
  CHECK(find(hr, Do::hostResult)->name == "importer.scan");
  CHECK(s.message(answer, 1).empty());  // late: no misbehaviour
}

TEST_CASE("a feature's answer may be waited for once, and 256 at once") {
  Session s = session({R"({"songs":true})", "1.4"}, songs::kMethods);
  CHECK(went(s.message(call(1, "songs.list", "{}"), 1)) == "songs.list");
  CHECK(refused(s.message(call(1, "songs.list", "{}"), 1), "invalid"));
  CHECK(went(s.message(call("1", "songs.list", "{}"), 1)) == "songs.list");  // "1" is another id
  s.answered(1);
  CHECK(went(s.message(call(1, "songs.list", "{}"), 1)) == "songs.list");
}

TEST_CASE("settings.migrate before welcome") {
  const char *form = R"({"settingsVersion":2,"settings":[{"key":"seconds","type":"number","label":"S","min":1,"max":10,"default":5},
      {"key":"mode","type":"choice","label":"M","choices":[{"value":"a","label":"A"},{"value":"b","label":"B"}]}]})";
  const auto start = [&](J values, std::optional<int> v) {
    Session s = raw({"{}", "1.0", "integration", form}, {}, std::move(values), v);
    s.up(kUp);
    return s;
  };
  Session a = start(J::obj(), {});
  Outs o = hello(a);
  CHECK(sent(o)["t"].str() == "welcome");
  CHECK(sent(o)["settings"]["seconds"].num() == 5);
  Session b = start(json(R"({"seconds":50,"mode":"b","x":1})"), 2);
  o = hello(b);
  CHECK(sent(o)["settings"].sorted() == R"({"mode":"b","seconds":5})");
  Session c = start(json(R"({"secs":3})"), 1);
  o = hello(c);
  CHECK(sent(o)["method"].str() == "settings.migrate");
  CHECK(sent(o)["args"].sorted() == R"({"from":1,"to":2,"values":{"secs":3}})");
  CHECK(find(o, Do::migrating));
  CHECK(!find(o, Do::ready));
  CHECK(code(c.message(call(1, "settings.get"), 0.5)) == "invalid");
  o = c.message(R"({"v":1,"t":"result","id":"rig.migrate","ok":true,"value":{"values":{"seconds":3,"mode":"z"}}})", 1);
  REQUIRE(find(o, Do::storeSettings));
  CHECK(find(o, Do::storeSettings)->value.sorted() == R"({"seconds":3})");
  CHECK(sent(o)["t"].str() == "welcome");
  CHECK(find(o, Do::ready));
  CHECK(value(c.message(call(2, "settings.get"), 1)) == R"({"seconds":3})");
  // a failed one: what fits, defaults for the rest, nothing stored
  Session f = start(json(R"({"seconds":7,"mode":"q"})"), 1);
  hello(f);
  o = f.message(R"({"v":1,"t":"result","id":"rig.migrate","ok":false,"error":{"code":"failed","message":"x"}})", 1);
  CHECK(!find(o, Do::storeSettings));
  CHECK(sent(o)["settings"].sorted() == R"({"seconds":7})");
  Session t = start(J::obj(), 1);
  hello(t);
  CHECK(sent(t.migrateTimedOut())["t"].str() == "welcome");
  CHECK(t.migrateTimedOut().empty());
  Session d = start(json(R"({"seconds":2})"), 3);
  CHECK(sent(hello(d))["t"].str() == "welcome");
}

TEST_CASE("a secret never reaches a log or a status") {
  Session s = raw({"{}", "1.0", "integration", R"({"settings":[{"key":"token","type":"secret","label":"T"}]})"}, {}, json(R"({"token":"hunter22"})"), 1);
  s.up(kUp);
  hello(s);
  const Outs o = s.message(R"({"v":1,"t":"log","level":"info","text":"my hunter22 leaks"})", 1);
  REQUIRE(find(o, Do::log));
  CHECK(find(o, Do::log)->text.find("hunter22") == std::string::npos);
  s.settingsChanged(json(R"({"token":"another1"})"));
  CHECK(find(s.message(R"({"v":1,"t":"log","level":"info","text":"another1 hunter22"})", 1), Do::log)->text.find("another1") == std::string::npos);
}

TEST_CASE("what goes to the plugin has a size") {
  Session s = session({});
  std::string note;
  CHECK(s.wire(J::obj({{"t", "event"}, {"name", "x"}, {"data", std::string(70000, 'x')}}), note).empty());
  CHECK(!note.empty());
  const std::string w = s.wire(s.ok(7, std::string(70000, 'x')), note);
  CHECK(json(w)["error"]["code"].str() == "too-large");
  CHECK(json(w)["id"].num() == 7);
}

TEST_CASE("play") {
  Session none = session({R"({"read":["song"]})", "1.1"}, play::kMethods);
  CHECK(code(none.message(call(1, "play.start", "{}"), 1)) == "no-permission");
  const auto playing = [](const char *api) { return session({R"({"play":true})", api}, play::kMethods); };
  Session s = playing("1.1");
  CHECK(went(s.message(call(1, "play.start", "{}"), 1)) == "play.start");
  s.answered(1);
  int n = 10;
  for (const char *a : {R"({"events":[]})", R"({})", R"({"events":[{"at":0,"note":60,"vel":97,"dur":1}]})", R"({"events":[{"at":0,"note":20,"vel":60,"dur":1}]})",
                        R"({"events":[{"at":0,"note":60.5,"vel":60,"dur":1}]})", R"({"events":[{"at":-1,"note":60,"vel":60,"dur":1}]})",
                        R"({"events":[{"at":0,"note":60,"vel":60,"dur":61}]})", R"({"events":[{"at":0,"note":60,"vel":60,"dur":0.01}]})",
                        R"({"events":[{"at":0,"note":60,"vel":true,"dur":1}]})", R"({"events":[{"at":0,"note":60,"vel":60,"dur":1,"slot":2}]})",
                        R"({"events":[{"at":0,"note":60,"vel":60,"dur":1,"place":16}]})", R"({"events":[{"at":0,"note":60,"vel":60,"dur":1,"place":-1}]})",
                        R"({"events":[{"at":0,"note":60,"vel":60,"dur":1,"place":1.5}]})", R"({"events":[{"at":0,"note":60,"vel":60,"dur":1,"place":"1"}]})"}) {
    const Outs o = s.message(call(n, "play.notes", a), 2 + n * 0.3);
    CHECK_MESSAGE(code(o) == "invalid", a);
    CHECK(went(o).empty());
    ++n;
  }
  const auto many = [](int k, const char *e) {
    std::string x = "{\"events\":[";
    for (int i = 0; i < k; ++i) x += std::string(i ? "," : "") + e;
    return x + "]}";
  };
  CHECK(code(s.message(call(50, "play.notes", many(65, R"({"at":1,"note":60,"vel":60,"dur":1})")), 20)) == "too-large");
  CHECK(went(s.message(call(51, "play.notes", many(64, R"({"at":1,"note":60,"vel":96,"dur":60})")), 21)) == "play.notes");
  CHECK(went(s.message(call(52, "play.notes", R"({"events":[{"at":1,"note":60,"vel":60,"dur":1,"place":0},{"at":1,"note":62,"vel":60,"dur":1,"place":15}]})"), 22)) == "play.notes");
  const char *faded = R"({"events":[{"at":1,"note":60,"vel":60,"dur":1,"fade":0},{"at":1,"note":62,"vel":60,"dur":9,"place":2,"fade":7.5}]})";
  CHECK(code(s.message(call(53, "play.notes", faded), 23)) == "invalid");  // 1.3's
  Session s3 = playing("1.3");
  CHECK(went(s3.message(call(1, "play.notes", faded), 1)) == "play.notes");
  double t = 2;
  for (const char *f : {"-0.1", "8.1", "true", "\"2\"", "null"}) {
    CHECK_MESSAGE(code(s3.message(call(100 + t, "play.notes", std::string(R"({"events":[{"at":0,"note":60,"vel":60,"dur":1,"fade":)") + f + "}]}"), t)) == "invalid", f);
    ++t;
  }
  const char *lv = R"({"level":0.4,"secs":20,"place":1,"cut":2500})";
  CHECK(code(s.message(call(54, "play.level", lv), 30)) == "invalid");
  CHECK(went(s3.message(call(2, "play.level", lv), 30)) == "play.level");
  t = 40;
  for (const char *a : {R"({"level":1.51,"secs":1})", R"({"level":-0.1,"secs":1})", R"({"level":true,"secs":1})", R"({"secs":1})", R"({"level":1})",
                        R"({"level":1,"secs":0.04})", R"({"level":1,"secs":61})", R"({"level":1,"secs":1,"place":16})", R"({"level":1,"secs":1,"place":1.5})",
                        R"({"level":1,"secs":1,"cut":999})", R"({"level":1,"secs":1,"cut":"2000"})"}) {
    CHECK_MESSAGE(code(s3.message(call(200 + t, "play.level", a), t)) == "invalid", a);
    ++t;
  }
  CHECK(burst(s3, "play.level", lv, 6, 80) == 4);
  Session b = playing("1.1");
  CHECK(burst(b, "play.notes", R"({"events":[{"at":0.5,"note":60,"vel":60,"dur":2}]})", 12, 5) == 8);
  CHECK(burst(b, "play.start", "{}", 6, 5, 2000) == 4);
  b.stopSent();
  CHECK(code(b.message(call(300, "play.start", "{}"), 9)) == "stopped");
  // 1.7's two
  CHECK(!play::check("play.start", json(R"({"away":0.4})"), 7));
  CHECK(play::check("play.start", json(R"({"away":0.4})"), 6)->code == "invalid");
  CHECK(play::check("play.start", json(R"({"away":6})"), 7)->code == "invalid");
  CHECK(!play::check("play.level", json(R"({"level":1,"secs":1,"room":0.5})"), 7));
  CHECK(play::check("play.level", json(R"({"level":1,"secs":1,"room":0.5})"), 6)->code == "invalid");
  CHECK(play::check("play.level", json(R"({"level":1,"secs":1,"room":1.5})"), 7)->code == "invalid");
  // play.start's answer: only what is known of the page's
  const auto caps = [](const char *p) { return play::startAnswer(json(p))["caps"]; };
  const J a1 = play::startAnswer(json(R"({"now":0,"places":true,"extra":"x"})"));
  CHECK(a1.fields().size() == 2);
  CHECK(a1["caps"]["places"].yes());
  CHECK(a1["caps"]["placeMax"].num() == 15);
  CHECK(a1["caps"]["velMax"].num() == 96);
  CHECK(a1["caps"]["eventsPerCall"].num() == 64);
  CHECK(a1["caps"]["fadeMax"].num() == 8);
  CHECK(a1["caps"]["level"].dump() == "false");
  CHECK(caps(R"({"level":true})")["level"].yes());
  CHECK(caps(R"({"room":true})")["room"].yes());
  CHECK(caps(R"({"surround":{"mode":"headphones","x":1}})")["surround"].sorted() == R"({"mode":"headphones","spots":16})");
  CHECK(!caps(R"({"surround":{"mode":"loud"}})").has("surround"));
}

TEST_CASE("play: who hears of PANIC and Fade out") {
  using Map = std::map<std::string, int64_t>;
  PlayRuns r;
  CHECK(r.everyone("panic", "").empty());
  r.started("a", 1);
  r.started("b", 7);
  r.closed("b");
  CHECK(r.playing() == Map{{"a", 1}});
  CHECK(r.everyone("panic", "a") == Map{{"b", 7}});
  CHECK(r.everyone("fade", "") == Map{{"a", 1}, {"b", 7}});
  CHECK(r.everyone("player", "").empty());
  CHECK(r.everyone("", "").empty());
  CHECK(!r.ended("b"));
  CHECK(r.everyone("panic", "") == Map{{"a", 1}});
  CHECK(r.ended("a"));
  r.started("c", 2);
  r.closed("c");
  CHECK(r.reloaded() == Map{{"c", 2}});
  CHECK(r.reloaded().empty());
}

TEST_CASE("surround: the Mac's vectors and the user's own hand") {
  int n = 0;
  const J doc = vectors("surround-vectors.json");
  for (const J &c : doc["cases"].items()) {
    const std::string method = c["method"].str();
    const J &a = c["args"];
    const auto check = [&](int minor) {
      return method == "surround.set" ? surround::check(a) : method.rfind("sounds.", 0) == 0 ? sounds::check(method, a, minor) : play::check(method, a, minor);
    };
    const Refusal why = check(4);
    CHECK_MESSAGE((why ? why->code : "ok") == c["expect"].str(), c["name"].str() << ": " << (why ? why->message : ""));
    if (!why && method != "surround.set") CHECK_MESSAGE((check(3) && check(3)->code == "invalid"), c["name"].str());
    ++n;
  }
  CHECK(n > 50);
  const auto extra = kinds({play::kMethods, sounds::kMethods, {"surround.set", "panel.set"}});
  Session s = session({R"({"play":true})", "1.4"}, extra), snd = session({R"({"sounds":true})", "1.4"}, extra);
  Session old = session({R"({"play":true,"panel":true})", "1.3"}, extra), none = session({R"({"read":["song"]})", "1.4"}, extra);
  const char *spots = R"({"spots":[{"id":"a","az":-62}]})", *head = R"({"mode":"headphones"})";
  CHECK(burst(s, "play.spots", spots, 12, 1) == 8);
  CHECK(code(snd.message(call(1, "play.spots", spots), 1)) == "no-permission");
  CHECK(code(s.message(call(20, "surround.set", head), 10)) == "refused");
  s.userInput(11);
  CHECK(went(s.message(call(21, "surround.set", head), 12.5)) == "surround.set");
  CHECK(code(s.message(call(22, "surround.set", head), 13)) == "refused");
  s.windowInput(14);
  CHECK(went(s.message(call(23, "surround.set", head), 14.5)) == "surround.set");
  s.userInput(20);
  CHECK(code(s.message(call(24, "surround.set", head), 22.5)) == "refused");
  snd.userInput(30);
  CHECK(went(snd.message(call(3, "surround.set", head), 30)) == "surround.set");
  none.userInput(1);
  CHECK(code(none.message(call(1, "surround.set", head), 1)) == "no-permission");
  old.userInput(1);
  CHECK(code(old.message(call(1, "surround.set", head), 1)) == "invalid");
  CHECK(s.surroundEvent("speakers")["data"].dump() == R"({"mode":"speakers"})");
  CHECK(!snd.surroundEvent("off").none());
  CHECK(old.surroundEvent("off").none());
  CHECK(none.surroundEvent("off").none());
  CHECK(code(old.message(call(2, "panel.set", R"({"items":[{"type":"surround"}]})"), 2)) == "invalid");
}

TEST_CASE("sounds") {
  Session none = session({"{}", "1.2"}, sounds::kMethods);
  int n = 0;
  for (const auto &x : sounds::kMethods) CHECK(code(none.message(call(++n, x, R"({"id":"rain","gain":1})"), 1)) == "no-permission");
  CHECK(none.event("sounds", "sounds.changed", J::obj()).none());
  const auto open = [] { return session({R"({"sounds":true})", "1.2"}, sounds::kMethods); };
  Session s = open();
  double t = 0;
  const auto go = [&](const char *m, const char *a) {
    t += 5;
    const Outs o = s.message(call(++n, m, a), t);
    s.answered(n);
    return o;
  };
  const std::pair<const char *, const char *> good[] = {
      {"sounds.list", "{}"}, {"sounds.play", R"({"id":"rain"})"}, {"sounds.stop", "{}"},
      {"sounds.play", R"({"id":"u-1f","gain":0,"fade":30,"offset":900,"loop":false,"room":1,"later":2})"},
      {"sounds.set", R"({"id":"rain","gain":0.5})"}, {"sounds.set", R"({"id":"rain","room":0})"}, {"sounds.stop", R"({"id":"rain","fade":0})"},
      {"sounds.remove", R"({"id":"u-1f"})"}};
  for (const auto &[m, a] : good) CHECK_MESSAGE(went(go(m, a)) == m, a);
  const std::pair<const char *, const char *> bad[] = {
      {"sounds.play", "{}"}, {"sounds.play", R"({"id":7})"}, {"sounds.play", R"({"id":"../x"})"}, {"sounds.play", R"({"id":"rain","gain":1.1})"},
      {"sounds.play", R"({"id":"rain","gain":true})"}, {"sounds.play", R"({"id":"rain","fade":31})"}, {"sounds.play", R"({"id":"rain","offset":-1})"},
      {"sounds.play", R"({"id":"rain","loop":1})"}, {"sounds.play", R"({"id":"rain","room":"some"})"}, {"sounds.set", R"({"id":"rain"})"},
      {"sounds.set", R"({"gain":1})"}, {"sounds.stop", R"({"id":""})"}, {"sounds.remove", "{}"}};
  for (const auto &[m, a] : bad) CHECK_MESSAGE(code(go(m, a)) == "invalid", a);
  CHECK(code(s.message(call(200, "sounds.import", "{}"), 500)) == "refused");
  s.userInput(510);
  CHECK(went(s.message(call(201, "sounds.import", "{}"), 511.9)) == "sounds.import");
  s.answered(201);
  CHECK(code(s.message(call(202, "sounds.import", "{}"), 511.95)) == "refused");
  s.windowInput(520);
  CHECK(went(s.message(call(203, "sounds.import", "{}"), 521)) == "sounds.import");
  s.windowInput(530);
  CHECK(code(s.message(call(204, "sounds.import", "{}"), 532.1)) == "refused");
  Session b1 = open(), b2 = open(), b3 = open();
  CHECK(burst(b1, "sounds.play", R"({"id":"rain"})", 60, 5) == 12);
  CHECK(burst(b2, "sounds.set", R"({"id":"rain","gain":1})", 60, 5) == 40);
  CHECK(burst(b3, "sounds.list", "{}", 60, 5) == 6);
  CHECK(s.event("sounds", "sounds.stopped", json(R"({"reason":"panic"})"))["name"].str() == "sounds.stopped");
  s.stopSent();
  CHECK(code(s.message(call(300, "sounds.play", R"({"id":"rain"})"), 600)) == "stopped");
  CHECK(s.event("sounds", "sounds.changed", J::obj()).none());
}

TEST_CASE("songs: the Mac's vectors and force") {
  int n = 0;
  const J doc = vectors("songs-vectors.json");
  for (const J &v : doc.items()) {
    const Refusal got = songs::check(v["method"].str(), v["args"], 7);
    CHECK_MESSAGE((got ? got->code : "") == v["code"].str(), v["why"].str() << ": " << (got ? got->message : "fine"));
    ++n;
  }
  CHECK(n > 60);
  for (const char *song : {R"({"halfMemory":true,"places":[{"instrument":[{"kind":"pad"}]}]})", R"({"places":[{"instrument":[{"kind":"pad"}],"reach":[36,84]}]})"}) {
    const J a = J::obj({{"name", "x"}, {"song", json(song)}});
    CHECK(songs::check("songs.make", a, 5)->code == "invalid");
    CHECK(!songs::check("songs.make", a, 6));
  }
  const char *make = R"({"name":"Cavern","song":{"places":[{"instrument":[{"kind":"pad"}]}]}})";
  const char *force = R"({"name":"Cavern","force":true,"song":{"places":[{"instrument":[{"kind":"pad"}]}]}})";
  Session s = session({R"({"songs":true})", "1.4"}, songs::kMethods);
  n = 0;
  const auto go = [&](const char *a, double now) {
    const Outs o = s.message(call(++n, "songs.make", a), now);
    return went(o).empty() ? code(o) : "ok";
  };
  CHECK(go(make, 1) == "ok");
  CHECK(go(R"({"name":"x","song":{"places":[]}})", 5) == "invalid");
  CHECK(go(force, 10) == "refused");
  s.userInput(20);
  CHECK(go(force, 21.9) == "ok");
  CHECK(go(force, 22) == "refused");
  s.windowInput(30);
  CHECK(go(force, 31) == "ok");
  s.userInput(40);
  CHECK(go(force, 42.1) == "refused");
  s.userInput(50);
  CHECK(go(make, 50.5) == "ok");
  CHECK(go(force, 51) == "ok");
  Session b = session({R"({"songs":true})", "1.4"}, songs::kMethods);
  CHECK(burst(b, "songs.make", make, 8, 5) == 4);
  CHECK(burst(b, "instruments.find", "{}", 20, 6, 3000) == 16);
  Session none = session({R"({"notify":true})", "1.4"}, songs::kMethods);
  for (const auto &m : songs::kMethods) CHECK(code(none.message(call(++n, m, "{}"), 1)) == "no-permission");
}

TEST_CASE("keys: only with the permission, only what belongs there") {
  const char *bundle = R"({"now":5,"playing":false,"notes":[{"note":60,"vel":70,"at":1.5,"dur":2.25}]})";
  Session s = session({R"({"keys":true})", "1.7"}, {"keys.listen"});
  CHECK(went(s.message(call(1, "keys.listen", R"({"on":true})"), 1)) == "keys.listen");
  CHECK(code(s.message(call(2, "keys.listen", R"({"on":1})"), 2)) == "invalid");
  Session without = session({R"({"play":true})", "1.7"}, {"keys.listen"});
  CHECK(code(without.message(call(1, "keys.listen", R"({"on":true})"), 1)) == "no-permission");
  CHECK(without.keysEvent("keys.notes", json(bundle)).none());
  const J d = s.keysEvent("keys.notes", json(R"({"now":5,"playing":false,"keyboard":"Roland","pedal":true,"notes":[{"note":60,"vel":70,"at":1.5,"dur":2.25,"port":"a"}]})"))["data"];
  CHECK(d == json(bundle));
  const std::pair<const char *, double> odd[] = {{"note", 128}, {"vel", 0}, {"at", -1}, {"dur", 601}};
  for (const auto &[k, v] : odd) {
    J x = json(bundle);
    x.get("notes").items()[0].set(k, v);
    CHECK_MESSAGE(s.keysEvent("keys.notes", x).none(), k);
  }
  J many = json(bundle);
  while (many["notes"].size() < 65) many.get("notes").push(J(many["notes"].at(0)));
  CHECK(s.keysEvent("keys.notes", many).none());
  CHECK(s.keysEvent("keys.pedal", json(bundle)).none());
  CHECK(!s.keysEvent("keys.forget", json(R"({"reason":"song"})")).none());
  CHECK(s.keysEvent("keys.forget", json(R"({"reason":"x"})")).none());
  s.stopSent();
  CHECK(s.keysEvent("keys.notes", json(bundle)).none());
}

TEST_CASE("the panel: the Mac's vectors") {
  const J doc = vectors("panel-vectors.json");
  const auto has = [](const J &got, const J &want) {
    for (const auto &[k, v] : want.fields()) if (!(got[k] == v)) return false;
    return true;
  };
  for (const J &c : doc["cases"].items()) {
    J clean;
    const Refusal r = PanelModel::check(c["items"], clean);
    CHECK_MESSAGE((r ? r->code : "ok") == (c["expect"].isStr() ? c["expect"].str() : c["expect"]["code"].str()), c["name"].str() << ": " << (r ? r->message : ""));
    if (r) continue;
    PanelModel m;
    REQUIRE(!m.set(J::obj({{"items", c["items"]}})));
    for (size_t i = 0; i < c["clean"].size(); ++i) {
      const J &want = c["clean"].at(i);
      const J by = want.has("id") ? m.find(want["id"].str()) : J();
      const J got = by.none() ? clean.at(i) : by;
      CHECK_MESSAGE(has(got, want), c["name"].str() << ": " << got.dump() << " wanted " << want.dump());
    }
  }
  const auto based = [&] {
    PanelModel m;
    REQUIRE(!m.set(J::obj({{"items", doc["updateBase"]}})));
    return m;
  };
  for (const J &c : doc["updates"].items()) {
    PanelModel m = based();
    const J before = m.items();
    J args = J::obj({{"id", c["id"].none() ? J(nullptr) : c["id"]}, {"props", c["props"].none() ? J(nullptr) : c["props"]}});
    const Refusal r = m.update(args);
    CHECK_MESSAGE((r ? r->code : "ok") == (c["expect"].isStr() ? c["expect"].str() : c["expect"]["code"].str()), c["name"].str());
    if (r) CHECK_MESSAGE(m.items() == before, c["name"].str());
    else CHECK_MESSAGE(has(m.find(c["id"].str()), c["clean"]), c["name"].str());
  }
  for (const J &c : doc["inputs"].items()) {
    PanelModel m = based();
    const J got = m.input(c["id"].str(), c["value"]);
    CHECK_MESSAGE((c["expect"].isObj() ? got == c["expect"] : got.none()), c["name"].str() << ": " << got.dump());
  }
}

TEST_CASE("the panel in a run") {
  const std::set<std::string> extra = {"panel.set", "panel.update", "settings.set"};
  Session none = session({"{}", "1.1"}, extra);
  int n = 0;
  for (const auto &m : extra) CHECK(code(none.message(call(++n, m, R"({"items":[]})"), 1)) == "no-permission");
  CHECK(none.panelShown(true).none());
  const auto open = [&](const char *api) { return session({R"({"panel":true})", api}, extra); };
  Session s = open("1.1");
  CHECK(went(s.message(call(1, "panel.set", "{\"items\":[{\"type\":\"toggle\",\"id\":\"rain\",\"label\":\"Rain\xE2\x80\xAE\",\"value\":false},{\"type\":\"status\",\"id\":\"st\",\"text\":\"Ready\"}]}"), 1)) == "panel.set");
  CHECK(s.panel().items().at(0)["label"].str() == "Rain");
  Outs o = s.message(call(2, "panel.set", R"({"items":[{"type":"video"}]})"), 1);
  CHECK(code(o) == "invalid");
  CHECK(went(o).empty());
  CHECK(s.panel().items().size() == 2);
  CHECK(went(s.message(call(3, "panel.update", R"({"id":"rain","props":{"value":true}})"), 1)) == "panel.update");
  CHECK(s.panel().items().at(0)["value"].yes());
  CHECK(code(s.message(call(4, "panel.update", R"({"id":"nope","props":{"value":true}})"), 1)) == "invalid");
  const J ev = s.panelInput("rain", false, 2);
  CHECK(ev["name"].str() == "panel.input");
  CHECK(ev["data"].sorted() == R"({"id":"rain","value":false})");
  CHECK(s.panelInput("rain", "yes", 2).none());
  CHECK(s.panelInput("st", J(), 2).none());
  CHECK(s.panelShown(true)["data"].dump() == R"({"shown":true})");
  Session r = open("1.1");
  CHECK(burst(r, "panel.set", R"({"items":[{"type":"status","id":"st","text":"x"}]})", 5, 5) == 4);
  CHECK(burst(r, "panel.update", R"({"id":"st","props":{"text":"1"}})", 41, 20) == 40);
  r.message(call(1, "panel.set", R"({"items":[{"type":"button","id":"b","label":"B"}]})"), 30);
  n = 0;
  for (int i = 0; i < 40; ++i) n += !r.panelInput("b", J(), 31).none();
  CHECK(n == 30);
  // mini is API 1.5's, more than 24 options 1.6's
  const char *mini = R"({"items":[{"type":"row","items":[{"type":"button","id":"b","label":"B","mini":true}]}]})";
  Session m4 = open("1.4"), m5 = open("1.5"), m6 = open("1.6");
  CHECK(code(m4.message(call(1, "panel.set", mini), 1)) == "invalid");
  CHECK(went(m5.message(call(1, "panel.set", mini), 1)) == "panel.set");
  CHECK(code(m4.message(call(2, "panel.update", R"({"id":"b","props":{"mini":true}})"), 1)) == "invalid");
  J options = J::arr();
  for (int i = 0; i < 48; ++i) options.push(J::obj({{"value", "v" + std::to_string(i)}, {"label", "Mood " + std::to_string(i)}}));
  const std::string mood = J::obj({{"items", J::arr({J::obj({{"type", "choice"}, {"id", "m"}, {"options", options}, {"value", "v47"}})})}}).dump();
  CHECK(code(m5.message(call(3, "panel.set", mood), 2)) == "invalid");
  CHECK(went(m6.message(call(3, "panel.set", mood), 2)) == "panel.set");
}

TEST_CASE("settings.set from a panel") {
  const char *form = R"({"settings":[
    {"key":"mood","type":"choice","label":"Mood","choices":[{"value":"rain","label":"Rain"},{"value":"night","label":"Night"}],"default":"rain"},
    {"key":"level","type":"number","label":"Level","min":0,"max":1,"default":0.5},{"key":"on","type":"bool","label":"On","default":true},
    {"key":"note","type":"text","label":"Note"},{"key":"host","type":"lan-host","label":"Host"},{"key":"addr","type":"text","label":"Address"},
    {"key":"token","type":"secret","label":"Token"},{"key":"need","type":"text","label":"Need","required":true}]})";
  const Spec spec{R"({"panel":true,"net":[{"proto":"ws","host":"$setting:addr","port":5280,"scope":"lan"}]})", "1.1", "integration", form};
  const auto m = manifest(spec);
  const auto check = [&](const std::string &v, J &set, std::vector<std::string> &unset) { return checkSettingsSet(json("{\"values\":" + v + "}"), *m, set, unset); };
  J set;
  std::vector<std::string> unset;
  CHECK(!check(R"({"mood":"night","level":0.2,"on":false,"note":null})", set, unset));
  CHECK(set.size() == 3);
  CHECK(unset == std::vector<std::string>{"note"});
  const std::pair<const char *, const char *> bad[] = {
      {R"({"zz":1})", "not a setting"}, {R"({"mood":"sun"})", "doesn't fit"}, {R"({"level":2})", "doesn't fit"}, {R"({"on":"yes"})", "doesn't fit"},
      {R"({"host":"10.0.0.2"})", "network grant"}, {R"({"addr":"evil.example"})", "network grant"}, {R"({"token":"x"})", "secret"},
      {R"({"need":null})", "required"}, {"{}", "1 to 32"}};
  for (const auto &[v, word] : bad) {
    J a;
    std::vector<std::string> b;
    const Refusal r = check(v, a, b);
    REQUIRE_MESSAGE(r, v);
    CHECK(r->code == "invalid");
    CHECK_MESSAGE(r->message.find(word) != std::string::npos, r->message);
  }
  Session s = session(spec, {"settings.set"});
  CHECK(code(s.message(call(1, "settings.set", R"({"values":{"mood":"night","host":"10.0.0.9"}})"), 1)) == "invalid");
  CHECK(went(s.message(call(2, "settings.set", R"({"values":{"mood":"night"}})"), 1)) == "settings.set");
  CHECK(burst(s, "settings.set", R"({"values":{"on":true}})", 9, 10) == 8);
}

TEST_CASE("the panel's tab") {
  using K = Manifest::Kind;
  const auto i = [](const char *st, K k, const char *blocked, bool paused, bool missing) { return panelTab(st, k, blocked, paused, missing, true); };
  CHECK(i("running", K::integration, "", false, false).state == "running");
  CHECK(!i("running", K::integration, "", false, false).canStart);
  CHECK(i("stopped", K::integration, "", false, false).canStart);
  CHECK(i("failed", K::integration, "", false, false).canStart);
  CHECK(!i("suspended", K::integration, "", false, false).canStart);
  CHECK(!i("stopped", K::integration, "", true, false).canStart);
  CHECK(!i("stopped", K::integration, "", false, true).canStart);
  CHECK(!i("stopped", K::integration, "withdrawn", false, false).canStart);
  CHECK(i("restarting", K::integration, "", false, false).state == "starting");
}

TEST_CASE("the window: when it may open, where, and what goes through it") {
  const std::set<std::string> extra = {"window.open", "window.close", "window.send"};
  CHECK(windowTitle("Li\xE2\x80\xAEghts\n") == "Lights (plugin)");
  Session none = session({"{}", "1.2"}, extra);
  int n = 0;
  for (const auto &m : extra) CHECK(code(none.message(call(++n, m, R"({"data":1})"), 1)) == "no-permission");
  const auto open = [&] { return session({R"({"window":true})", "1.2"}, extra); };
  Session s = open();
  CHECK(code(s.message(call(1, "window.open", "{}"), 1)) == "refused");
  s.userInput(10);
  CHECK(went(s.message(call(2, "window.open", "{}"), 11.9)) == "window.open");
  CHECK(code(s.message(call(3, "window.open", "{}"), 11.95)) == "refused");
  s.userInput(20);
  CHECK(code(s.message(call(4, "window.open", "{}"), 22.1)) == "refused");
  s.windowInput(25);
  CHECK(code(s.message(call(5, "window.open", "{}"), 25.1)) == "refused");  // its own window's clicks open no window
  CHECK(went(s.message(call(6, "window.close", "{}"), 30)) == "window.close");
  CHECK(code(s.message(call(7, "window.send", "{}"), 30)) == "invalid");
  CHECK(went(s.message(call(8, "window.send", R"({"data":null})"), 30)) == "window.send");
  Session b = open(), c = open();
  CHECK(burst(b, "window.send", R"({"data":1})", 150, 5) == 120);
  CHECK(burst(c, "window.close", "{}", 6, 5) == 4);
  c.stopSent();
  c.userInput(9);
  CHECK(code(c.message(call(400, "window.open", "{}"), 9)) == "stopped");

  // where it opens (y runs down here: the Mac's numbers mirrored)
  const Box main{0, 0, 1440, 860}, side{1440, 0, 1000, 700}, least{0, 0, 320, 268}, size{0, 0, 800, 528};
  const auto place = [&](std::optional<Box> saved, std::vector<Box> screens) { return windowPlace(saved, size, least, screens); };
  const auto same = [](const Box &p, const Box &q) { return p.x == q.x && p.y == q.y && p.w == q.w && p.h == q.h; };
  CHECK(same(place({}, {main, side}), {320, 166, 800, 528}));
  CHECK(same(place(Box{1500, 50, 600, 400}, {main, side}), {1500, 50, 600, 400}));
  const Box gone = place(Box{1500, 50, 600, 400}, {main});
  CHECK(gone.w == 600);
  CHECK(gone.x + gone.w / 2 == 720);
  CHECK(same(place(Box{-300, 700, 600, 400}, {main}), {0, 460, 600, 400}));
  CHECK(same(place(Box{10, 10, 5000, 4000}, {main}), main));
  CHECK(place(Box{10, 10, 5, 5}, {main}).w == 320);
  CHECK(place(Box{0, 0, std::numeric_limits<double>::infinity(), 5}, {main}).w == 800);
  CHECK(place({}, {}).w == 800);

  // the relay's bounds
  WindowQueue q;
  for (n = 0; q.add(10); ++n) {}
  CHECK(n == 120);
  q.taken(10);
  CHECK(q.add(10));
  CHECK(!q.add(10));
  WindowQueue big;
  for (n = 0; big.add(60000); ++n) {}
  CHECK(n == 69);
  const Limits l;
  WindowInbox in(l);
  CHECK(!in.take("", 0));
  const size_t most = static_cast<size_t>(l.maxMessageBytes) - WindowInbox::wrap();
  const std::string fits = "\"" + std::string(most - 2, 'x') + "\"";
  CHECK(!in.take(fits + " ", 0));
  CHECK(in.take(fits, 0));
  CHECK(WindowInbox::event(fits).size() == static_cast<size_t>(l.maxMessageBytes));
  in.taken(fits.size());
  n = 0;
  for (int i = 0; i < 200; ++i) {
    if (!in.take("1", 1)) continue;
    in.taken(1);
    ++n;
  }
  CHECK(n == 120);
  WindowInbox hung(l);
  n = 0;
  for (int i = 0; i < 1000; ++i) n += hung.take("1", i);
  CHECK(n == 120);
  const J ev = json(WindowInbox::event(R"({"a":[1,"}}"]})"));
  CHECK(ev["name"].str() == "window.message");
  CHECK(ev["data"]["data"].has("a"));
  for (const char *bad : {R"(1}},"name":"play.stopped","x":{"y":{"z":1)", "{", "1 2", "undefined", ""}) CHECK_MESSAGE(WindowInbox::event(bad).empty(), bad);
}

TEST_CASE("setlist") {
  Session s = session({R"({"setlist":true})", "1.1"}, {"setlist.set", "setlist.undo"});
  CHECK(code(s.message(call(1, "setlist.set", "{}"), 1)) == "invalid");
  CHECK(went(s.message(call(2, "setlist.undo", "{}"), 1)) == "setlist.undo");
  Session none = session({"{}", "1.1"}, {"setlist.set"});
  CHECK(code(none.message(call(1, "setlist.set", "{}"), 1)) == "no-permission");
}

TEST_CASE("the person's own sounds") {
  const fs::path dir = fs::temp_directory_path() / ("rig-run-" + disk::unique());
  const fs::path base = dir / "org.example.t", mine = base / ".sounds";
  fs::create_directories(dir);
  const auto file = [&](const char *name, size_t bytes) {
    const fs::path p = dir / disk::path(name);
    CHECK(disk::writeNew(p, std::string(bytes, 'x')) == "");
    return p;
  };
  // decoding is win_io_check_sound's, with tests of its own; here the size says how long it is
  UserSounds st(mine, [](const fs::path &p, std::int64_t) -> Result<SoundInfo> {
    const auto n = disk::look(p).size;
    if (n < 10) return Error{"invalid", "it is damaged, or not a recording"};
    return SoundInfo{n * 100, n, 100, 1};
  });
  const auto why = [&](const fs::path &p, UserSounds::Room r = {}) {
    if (r.free < 0) r.free = 1ll << 40;
    const auto s = st.add(p, r);
    return s ? "" : s.error().message;
  };
  const fs::path sea = file("See bei Nacht ♪.wav", 12);
  CHECK(why(sea).find("removed") != std::string::npos);
  CHECK(!fs::exists(base));
  fs::create_directories(base);
  CHECK(why(sea) == "");
  CHECK(why(file("clap.WAV", 11 - 1)) == "");
  auto l = st.list();
  REQUIRE(l.size() == 2);
  CHECK(l[0].label == "See bei Nacht ♪");
  CHECK(sounds::validId(l[0].id));
  CHECK(l[0].id.rfind("u-", 0) == 0);
  CHECK(l[0].loop());  // 12 s
  CHECK(st.there(l[0]));
  CHECK(UserSounds::used(l) == 22);
  const auto files = [&] { return disk::names(mine)->size(); };
  const size_t before = files();
  CHECK(why(sea, {30}).find("remove one first") != std::string::npos);
  CHECK(why(sea, {1 << 20, 5}).find("MB") != std::string::npos);
  CHECK(why(sea, {1 << 20, 100, 2ll << 30}).find("almost full") != std::string::npos);
  CHECK(why(file("junk.wav", 1)).find("damaged") != std::string::npos);
  CHECK(why(file("junk.txt", 20)).find("isn’t a WAV") != std::string::npos);
  CHECK(why(file("song.m4p", 20)).find("copy-protected") != std::string::npos);
  CHECK(why(dir / "none.wav").find("can’t be found") != std::string::npos);
  CHECK(files() == before);
  disk::remove(st.path(l[0]));
  CHECK(!st.there(l[0]));
  CHECK(st.list().size() == 2);
  CHECK(st.remove(l[0].id));
  CHECK(!st.remove(l[0].id));
  CHECK(st.list().size() == 1);
  // an index somebody edited names nothing outside
  CHECK(disk::writeOver(mine / "index.json", R"([{"id":"u-1","label":"x","file":"../installed.json","frames":1,"rate":1,"channels":1,"bytes":1}])") == "");
  CHECK(st.list().empty());
  disk::remove(dir);
}

TEST_CASE("the card on the phones") {
  const auto ids = [](const J &items) {
    std::string s;
    for (const J &x : cards::pick(items)) s += (s.empty() ? "" : " ") + x["id"].str();
    return s;
  };
  // Ambient 1.0's panel: status, the main button, texts, the mood, more choices, sliders, rows
  J panel = json(R"([{"type":"status","id":"status"},{"type":"button","id":"toggle","label":"Stop","style":"primary"},{"type":"text","id":"chord"},
    {"type":"choice","id":"mood"},{"type":"choice","id":"key"},{"type":"slider","id":"pad"},{"type":"slider","id":"bells"},
    {"type":"row","items":[{"type":"button","id":"mutate","label":"Mutate"}]}])");
  CHECK(ids(panel) == "status toggle mood pad");
  CHECK(ids(json(R"([{"type":"row","items":[{"type":"toggle","id":"t"}]},{"type":"button","id":"p","style":"primary"}])")) == "p");
  CHECK(ids(json(R"([{"type":"row","items":[{"type":"toggle","id":"t"}]}])")) == "t");
  panel.items()[2].set("mini", true);
  panel.items()[6].set("mini", true);
  CHECK(ids(panel) == "chord bells");
  CHECK(ids(J::arr()).empty());

  cards::Phones c;
  const auto now = [&] {
    std::string s;
    for (const auto &e : c.list()) s += (s.empty() ? "" : " ") + e.id + ":" + cards::name(e.play) + (e.open ? "+" : "");
    return s;
  };
  using Ids = std::vector<std::string>;
  c.able = {"amb", "bed"};
  CHECK(now() == "");
  CHECK(c.can() == Ids{"amb", "bed"});
  c.open = {"amb"};
  CHECK(now() == "amb:stopped+");
  c.plays.heard("bed", true, "");
  c.plays.heard("amb", true, "");
  CHECK(now() == "amb:playing+ bed:playing");
  c.plays.heard("amb", true, "player");  // its notes stopped, its rain goes on
  CHECK(now() == "amb:playing+ bed:playing");
  c.plays.heard("amb", false, "");
  CHECK(now() == "amb:paused+ bed:playing");
  c.plays.heard("amb", false, "panic");
  c.open = {};
  CHECK(now() == "bed:playing");
  CHECK(c.can() == Ids{"bed", "amb"});
  c.plays.heard("bed", false, "");
  CHECK(now() == "");
  c.open = {"amb", "old"};
  c.able = {"bed"};
  CHECK(now() == "");
  CHECK(c.gone() == Ids{"amb", "old"});
  c.saw(7);
  c.saw(5);
  CHECK(c.ack == 7);
  for (const char *x : {"a", "b", "d", "e"}) c.plays.heard(x, true, "");
  CHECK(c.can() == Ids{"e", "d", "b"});

  // a press on a phone, and that it never counts as the person's at the PC
  const std::pair<const char *, const char *> gated[] = {{"window.open", "{}"}, {"sounds.import", "{}"}, {"surround.set", R"({"mode":"headphones"})"},
      {"soundPack.get", "{}"}, {"songs.make", R"({"name":"C","force":true,"song":{"places":[{"instrument":[{"kind":"pad"}]}]}})"}};
  std::set<std::string> extra = {"panel.set"};
  for (const auto &[m, a] : gated) extra.insert(m);
  const std::string pack = R"({"soundPack":{"name":"T sounds","version":"1.0.0","files":")" + std::string(64, 'a') + R"(","bytes":1}})";
  const auto open = [&] {
    Session s = session({R"({"panel":true,"window":true,"sounds":true,"songs":true,"play":true})", "1.6", "integration", pack}, extra);
    s.message(call(1, "panel.set", R"({"items":[{"type":"status","id":"s","text":"x"},{"type":"button","id":"go","label":"Stop","style":"primary","pressed":true},
      {"type":"slider","id":"pad","label":"Pad","min":0,"max":1,"value":0.5},{"type":"slider","id":"other","label":"O","min":0,"max":1,"value":0.5}]})"), 0.1);
    return s;
  };
  Session s = open();
  CHECK(!s.phoneInput("go", J(), true, 1).none());
  CHECK(s.phoneInput("go", J(), false, 1).none());
  CHECK(!s.phoneInput("go", J(), J(), 1).none());
  CHECK(s.phoneInput("pad", 2, J(), 1)["data"]["value"].num() == 1);
  CHECK(s.phoneInput("other", 0.1, J(), 1).none());
  CHECK(s.phoneInput("s", J(), J(), 1).none());
  CHECK(!cards::same(json(R"({"type":"button","label":"Stop"})"), "Start"));
  CHECK(cards::same(json(R"({"type":"button","label":"Stop"})"), "Stop"));
  for (const auto &[m, a] : gated) {
    Session t = open();
    CHECK(!t.phoneInput("go", J(), true, 5).none());
    CHECK_MESSAGE(code(t.message(call(10, m, a), 5.1)) == "refused", m);
    t.userInput(6);
    CHECK_MESSAGE(went(t.message(call(11, m, a), 6.1)) == m, m);
  }
}
