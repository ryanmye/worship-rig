// Lane small2: the engine reports the release version from native/VERSION (not the T00 "0.1.0-skeleton"), in the
// format rig_engine.h documents, and the hello reply carries the same string.
#include <fstream>
#include <string>

#include "doctest.h"
#include "helpers.h"
#include "rig/rig_engine.h"

TEST_SUITE("version") {
  TEST_CASE("rig_version_string is 'worship-rig-core <native/VERSION> (<git>)'") {
    std::ifstream f(RIG_REPO_DIR "/native/VERSION");
    REQUIRE(f.good());
    std::string v;
    std::getline(f, v);
    // CMake strips the line too (string(STRIP)): a CRLF checkout on Windows must not fail here
    while (!v.empty() && (v.back() == '\r' || v.back() == ' ' || v.back() == '\t')) v.pop_back();
    REQUIRE(!v.empty());
    const std::string s = rig_version_string();
    const std::string head = "worship-rig-core " + v + " (";
    CHECK(s.rfind(head, 0) == 0);
    CHECK(s.size() > head.size() + 1);
    CHECK(s.back() == ')');
    CHECK(s.find("skeleton") == std::string::npos);
  }

  TEST_CASE("the hello reply's engine field is rig_version_string") {
    rigtest::OfflineEngine eng;
    const std::string r = eng.call(R"({"v":1,"op":"hello","protocol":1,"app":"t","id":1})");
    CHECK(r.find(std::string("\"engine\":\"") + rig_version_string() + "\"") != std::string::npos);
  }
}
