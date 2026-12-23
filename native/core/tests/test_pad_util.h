// A made pad for the fade-in and plugin-level tests: 441 Hz (a period is 100 frames), full after 60 ms, served from a
// temporary app dir as the sampler "test-pad".
#pragma once
#include <cmath>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include <unistd.h>

#include "io/wav.h"
#include "test_model_util.h"

namespace padtest {

using t13::kSR;
inline constexpr double kSampleSec = 11;

/** <tmp>/samples/manifest.json with the made pad as "test-pad" (one layer, C4). */
struct PadApp {
  std::filesystem::path dir;
  PadApp() {
    dir = std::filesystem::temp_directory_path() / ("rig-pad-" + std::to_string(::getpid()));
    std::filesystem::create_directories(dir / "samples" / "pad");
    const auto n = static_cast<std::size_t>(kSampleSec * kSR);
    std::vector<float> x(n);
    for (std::size_t i = 0; i < n; ++i)
      x[i] = static_cast<float>(0.25 * std::min(1.0, static_cast<double>(i) / (0.06 * kSR)) *
                                std::sin(2 * M_PI * static_cast<double>(i) / 100));
    REQUIRE(rig::io::writeWavF32((dir / "samples" / "pad" / "C4.wav").generic_string(), {x}, kSR));
    std::ofstream(dir / "samples" / "manifest.json")
        << R"({"instruments":[{"id":"test-pad","name":"Test Pad","category":"pad","ext":"wav","release":0.12,)"
        << R"("gainTrim":0,"layers":[{"vel":[0,127],"dir":")" << (dir / "samples" / "pad").generic_string()
        << R"(","notes":["C4"]}]}]})";
  }
  ~PadApp() {
    std::error_code ec;
    std::filesystem::remove_all(dir, ec);
  }
};

inline std::string pad(const std::string &extra = "") {
  return t13::slot("sampler", "test-pad", 1, extra);
}

}  // namespace padtest
