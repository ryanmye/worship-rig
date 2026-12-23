// io/files.h: every file the core opens, whatever the folder is called (UTF-8, and on Windows either slash, a drive and
// more than 260 characters).
#include <unistd.h>

#include <filesystem>
#include <string>
#include <vector>

#include "doctest.h"
#include "io/files.h"
#include "io/wav.h"
#include "samples/decode.h"

using namespace rig;

TEST_SUITE("files") {
  TEST_CASE("a WAV goes out and comes back in a folder with accents, Hangul and a long path") {
    const std::filesystem::path top =
        std::filesystem::temp_directory_path() / ("rig_files_" + std::to_string(::getpid()));
    std::string dir = io::fromPath(top) + "/Jos\xC3\xA9 \xED\x95\x9C\xEA\xB8\x80";
    for (int i = 0; i < 6; ++i) dir += "/" + std::string(50, static_cast<char>('a' + i));
#if defined(_WIN32)
    std::filesystem::create_directories(LR"(\\?\)" + io::toPath(dir).make_preferred().native());
#else
    std::filesystem::create_directories(io::toPath(dir));
#endif
    const std::vector<std::vector<float>> ch{{0.5f, -0.25f, 0.125f}};
    const std::string path = dir + "/C4 \xC3\xBC.wav";
    std::string err;
    REQUIRE(io::writeWavF32(path, ch, 48000, &err));
    io::WavData w;
    REQUIRE(io::readWav(path, w, &err));
    CHECK(w.ch == ch);
    CHECK(samples::decodeFile(path, nullptr).ok());
#if defined(_WIN32)
    std::string back = path;
    for (char &c : back) c = c == '/' ? '\\' : c;
    CHECK(io::readWav(back, w, &err));
    CHECK(io::cleanPath(back) == path);
    std::error_code ec;
    std::filesystem::remove_all(LR"(\\?\)" + top.native(), ec);
#else
    CHECK(io::cleanPath("a\\b") == "a\\b");
    std::filesystem::remove_all(top);
#endif
  }

  TEST_CASE("what counts as a whole path") {
    CHECK(io::isAbsolute("/pads/C.wav"));
    CHECK_FALSE(io::isAbsolute("pads/C.wav"));
    CHECK_FALSE(io::isAbsolute(""));
#if defined(_WIN32)
    CHECK(io::isAbsolute("C:/pads/C.wav"));
    CHECK(io::isAbsolute("//nas/pads/C.wav"));
#else
    CHECK_FALSE(io::isAbsolute("C:/pads/C.wav"));
#endif
  }
}
