// The shell's window-free part: what the page may read, the backups, the log, what "Copy details" gives away.
#define DOCTEST_CONFIG_IMPLEMENT_WITH_MAIN
#include <doctest.h>

#include <chrono>
#include <fstream>
#include <thread>

#include "files.h"

using namespace rigwin;

namespace {
struct Temp {
  fs::path dir;
  Temp() {
    static int n = 0;
    dir = fs::temp_directory_path() / P("rig shell é 音 " + std::to_string(std::chrono::steady_clock::now().time_since_epoch().count()) + std::to_string(n++));
    fs::create_directories(dir);
  }
  ~Temp() {
    std::error_code ec;
    fs::remove_all(dir, ec);
  }
};
const std::string kLibrary = R"({"origin":"rig://app","schema":2,"songs":{"a":{"name":"Ä"}}})";
size_t count(const fs::path &d) {
  size_t n = 0;
  for (const auto &e : fs::directory_iterator(d)) {
    (void)e;
    ++n;
  }
  return n;
}
}  // namespace

TEST_SUITE("win-shell") {
  TEST_CASE("addresses: ours, and nothing that only looks like it") {
    CHECK(appPath("rig://app/index.html") == "/index.html");
    CHECK(appPath("rig://app") == "/index.html");
    CHECK(appPath("rig://app/") == "/index.html");
    CHECK(appPath("rig://app/js/a%20b.js?x=1#y") == "/js/a b.js");
    CHECK(appPath("rig://app/%2e%2e/secret") == "/../secret");  // decoded, then refused by safePath
    CHECK_FALSE(appPath("rig://apple/index.html"));
    CHECK_FALSE(appPath("rig://app:80/index.html"));
    CHECK_FALSE(appPath("rig://app@evil/index.html"));
    CHECK_FALSE(appPath("https://app/index.html"));
    CHECK_FALSE(appPath("rig://app/%zz"));
  }

  TEST_CASE("safePath: Windows' own ways out of a folder are refused") {
    for (const char *ok : {"/index.html", "/js/views/v6/edit/edit.js", "/a b/ü.js", "/.well"}) CHECK_MESSAGE(safePath(ok), ok);
    for (const char *no : {"", "index.html", "/../x", "/a/../../x", "/a\\..\\x", "/C:/Windows/win.ini", "/a.js:stream", "//server/share",
                           "/con", "/js/NUL.js", "/com1", "/x/lpt9.txt", "/a.", "/a ", "/a./b", "/a\nb", "/a?b", "/a*"}) {
      CHECK_FALSE_MESSAGE(safePath(no), no);
    }
  }

  TEST_CASE("ranges") {
    using R = std::pair<size_t, size_t>;
    CHECK(parseRange("bytes=0-99", 1000) == R{0, 99});
    CHECK(parseRange("bytes=900-", 1000) == R{900, 999});
    CHECK(parseRange("bytes=-100", 1000) == R{900, 999});
    CHECK(parseRange("bytes=-5000", 1000) == R{0, 999});
    CHECK(parseRange("bytes=0-5000", 1000) == R{0, 999});
    for (const char *no : {"bytes=1000-", "bytes=5-4", "bytes=-", "bytes=-0", "bytes=a-b", "items=0-1", "bytes=0-1,3-4", ""}) CHECK_FALSE_MESSAGE(parseRange(no, 1000), no);
    CHECK_FALSE(parseRange("bytes=0-", 0));
  }

  TEST_CASE("the real app folder: files, types, main.js on the bridge") {
    const fs::path repo = P(RIG_REPO);
    Paths p;
    p.app = repo / "app";
    p.docs = repo / "docs";
    const Response i = serveFile(p, "/index.html", "");
    CHECK(i.status == 200);
    CHECK(i.type == "text/html; charset=utf-8");
    CHECK(i.body.find("<title>Worship Rig</title>") != std::string::npos);
    const Response m = serveFile(p, "/js/main.js", "");
    CHECK(m.body.find("'./engine-bridge/select.js'") != std::string::npos);
    CHECK(m.body.find("from './engine/index.js'") == std::string::npos);
    const Response r = serveFile(p, "/index.html", "bytes=0-9");
    CHECK(r.status == 206);
    CHECK(r.body == "<!doctype ");
    CHECK(headerLines(r).find("Content-Range: bytes 0-9/") != std::string::npos);
    CHECK(serveFile(p, "/docs/architecture.md", "").status == 200);
    CHECK(serveFile(p, "/docs/architecture.html", "").status == 404);
    CHECK(serveFile(p, "/nothing.js", "").status == 404);
    CHECK(serveFile(p, "/js", "").status == 404);
    CHECK(serveFile(p, "/../package.json", "").status == 404);
    std::vector<std::string> problems;
    const std::string s = documentStart(p.app, "BRIDGE", "{\"platform\":\"windows\"}", "AFTER", &problems);
    CHECK(problems.empty());
    CHECK(s.find("BRIDGE") == 0);
    CHECK(s.find("__rigShellConfig") < s.find("// 00-core.js"));
    CHECK(s.find("// 00-core.js") < s.find("// 10-library.js"));
    CHECK(s.rfind("AFTER") == s.size() - 5);
  }

  TEST_CASE("a link out of the folder is not followed") {
    const Temp t;
    fs::create_directories(t.dir / "app");
    writeFile(t.dir / "secret.txt", "s");
    std::error_code ec;
    fs::create_symlink(t.dir / "secret.txt", t.dir / "app" / "link.txt", ec);
    if (ec) return;  // Windows wants a right for that
    Paths p;
    p.app = t.dir / "app";
    CHECK(serveFile(p, "/link.txt", "").status == 404);
  }

  TEST_CASE("JSON text survives anything a person can type or a file can hold") {
    CHECK(q("a\"b\\c\n\x01") == "\"a\\\"b\\\\c\\u000a\\u0001\"");
    CHECK(q("José 音 \xF0\x9F\x8E\xB9") == "\"José 音 \xF0\x9F\x8E\xB9\"");
    CHECK(q("\xFF\xC3") == "\"\xEF\xBF\xBD\xEF\xBF\xBD\"");
    CHECK(q("\xED\xA0\x80") == "\"\xEF\xBF\xBD\xEF\xBF\xBD\xEF\xBF\xBD\"");  // a surrogate in UTF-8
    CHECK(q("\xE2\x80\xA8") == "\"\\u2028\"");
    const Json j(obj({{"k", q("José\n")}, {"n", "2"}, {"b", "true"}}));
    CHECK(jstr(j.root(), "k") == "José\n");
    CHECK(jnum(j.root(), "n") == 2);
    CHECK(jbool(j.root(), "b"));
    CHECK(jstr(j.root(), "none", "x") == "x");
    CHECK(Json("{").root() == nullptr);
  }

  TEST_CASE("backups: ten are kept, the newest good one is offered") {
    const Temp t;
    const fs::path d = t.dir / "backups";
    for (int i = 0; i < 13; ++i) {
      const std::string r = backups::write(d, kLibrary, false, "20261223-1000" + std::string(i < 10 ? "0" : "") + std::to_string(i));
      CHECK(r.find("\"path\"") != std::string::npos);
    }
    CHECK(count(d) == 10);
    CHECK(fs::exists(d / "rig-20261223-100012.json"));  // the thirteenth
    CHECK_FALSE(fs::exists(d / "rig-20261223-100000.json"));
    for (int i = 0; i < 10; ++i) backups::write(d, kLibrary, false, "20261223-100012");
    CHECK(fs::exists(d / "rig-20261223-100012-10.json"));
    // copied files can all have one time: then the names decide, and a number is a number
    const auto same = fs::last_write_time(d / "rig-20261223-100012-10.json");
    for (const auto &e : fs::directory_iterator(d)) fs::last_write_time(e.path(), same);
    CHECK(backups::latest(d)->path.filename() == "rig-20261223-100012-10.json");
    // a cut-off file, a song file, a newer app's: skipped
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    backups::write(d, kLibrary.substr(0, 30), false, "20261224-000000");
    backups::write(d, R"({"kind":"song","songs":{}})", false, "20261224-000001");
    backups::write(d, R"({"schema":3,"songs":{}})", false, "20261224-000002");
    backups::write(d, "\xEF\xBB\xBF" + kLibrary, false, "20261224-000003");
    writeFile(d / "notes.json", kLibrary);
    const auto f = backups::latest(d);
    REQUIRE(f);
    CHECK(f->path.filename() == "rig-20261223-100012-10.json");
    const Json j(backups::payload(*f, "backups"));
    CHECK(jstr(j.root(), "origin") == "rig://app");
    CHECK(jstr(j.root(), "text") == kLibrary);
    CHECK(jstr(j.root(), "via") == "backups");
    CHECK(jnum(j.root(), "savedAt") > 1.7e12);
    CHECK(backups::write(d, "", false).find("error") != std::string::npos);
    CHECK_FALSE(backups::latest(t.dir / "none"));
    for (int i = 0; i < 8; ++i) backups::write(d, "x", true);
    size_t bad = 0;
    for (const auto &e : fs::directory_iterator(d)) bad += U(e.path().filename()).rfind("rig-unreadable-", 0) == 0;
    CHECK(bad == 5);
  }

  TEST_CASE("the log turns over and keeps its last lines") {
    const Temp t;
    Log l;
    l.open(t.dir / "Logs", 2000, 2);
    for (int i = 0; i < 300; ++i) l.line("line " + std::to_string(i) + "\nwith a break");
    CHECK(count(t.dir / "Logs") == 3);
    CHECK(fs::file_size(l.file()) < 2200);
    const auto v = l.last(3);
    REQUIRE(v.size() == 3);
    CHECK(v[2].find("line 299 with a break") != std::string::npos);
    CHECK(v[0].find("line 297") != std::string::npos);
    CHECK(l.last(1000).size() == 200);
  }

  TEST_CASE("Copy details names nobody") {
    const std::string home = "C:\\Users\\José Ñ";
    const std::string s = redact("c:/users/José ñ/Music C:\\\\Users\\\\José Ñ\\\\x C:\\Users\\José Ñ\\y by José Ñ on DESK-1, desk-10", home, "José Ñ", "DESK-1");
    CHECK(s.find("C:\\Users") == std::string::npos);
    CHECK(s.find("%USERPROFILE%\\\\x") != std::string::npos);
    CHECK(s.find("by (user) on (computer), desk-10") != std::string::npos);
    CHECK(redact("maximum", "C:\\Users\\max", "max", "") == "maximum");  // a name inside a word is a word
    CHECK(redact("D:\\Leute\\maxine D:\\Leute\\max\\x", "D:\\Leute\\max", "", "") == "D:\\Leute\\maxine %USERPROFILE%\\x");
    // the short name Windows gives a long one, in a log line, in JSON, and at the end of a line
    const std::string log = "a C:\\Users\\RUNNER~1\\AppData\\x \"C:\\\\Users\\\\RUNNER~1\\\\y\" c:/users/runner~1/z\r\nC:\\Users\\Jo Ann\r\nend";
    CHECK(redact(log, "C:\\Users\\runneradmin", "runneradmin", "") ==
          "a %USERPROFILE%\\AppData\\x \"%USERPROFILE%\\\\y\" %USERPROFILE%/z\r\n%USERPROFILE%\r\nend");
    CHECK(redact("C:\\Users\\Public\\a C:\\Usersx\\b", "", "", "") == "C:\\Users\\Public\\a C:\\Usersx\\b");
  }

  TEST_CASE("file names Windows can have") {
    CHECK(fileName("Worship Rig library 2026-12-23.json") == "Worship Rig library 2026-12-23.json");
    CHECK(fileName("Song: \"1/2\"?.json") == "Song- -1-2--.json");
    CHECK(fileName("CON.json") == "_CON.json");
    CHECK(fileName("song. ") == "song");
    CHECK(fileName("") == "Worship Rig");
    CHECK(fileName("..\\..\\x") == "..-..-x");
  }

  TEST_CASE("files are written whole, in folders that weren't there") {
    const Temp t;
    const fs::path f = t.dir / P("neu ü") / "a.json";
    CHECK(writeFile(f, "eins").empty());
    CHECK(writeFile(f, "zwei").empty());
    CHECK(readFile(f) == "zwei");
    CHECK(count(f.parent_path()) == 1);
    CHECK_FALSE(readFile(t.dir / "none"));
    CHECK_FALSE(readFile(f, 2));
    writeFile(t.dir / "file", "x");
    CHECK_FALSE(writeFile(t.dir / "file" / "b.json", "x").empty());
    CHECK(inside(f, t.dir));
    CHECK_FALSE(inside(t.dir / P("neu ü") / ".." / ".." / "x", t.dir));
    CHECK_FALSE(inside(t.dir, t.dir));
  }
}
