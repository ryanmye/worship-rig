// Where the music starts and ends in an .m4a. An AAC encoder puts a run-in (Apple: 2112 frames) before the first note
// and fills the last packet up; the file says how much. The Mac's decoder leaves both out, and loops and sample starts
// depend on that, so Windows' has to as well.
#pragma once
#include <cstdint>
#include <string>

namespace winio {

struct Mp4Trim {
  bool found = false;      // the file says where its music is
  std::uint64_t skip = 0;  // frames before the music
  std::uint64_t valid = 0; // frames of music
  std::uint64_t coded = 0; // frames in the packets, run-in and filling included (0 = not known)
  double rate = 0;         // the rate these count at
};

/** Reads iTunSMPB, else the sound track's edit list. Not an MP4, or a damaged one: found = false. UTF-8 path. */
Mp4Trim readMp4Trim(const std::string &path);

/** What to keep of `got` decoded frames: [first, first + count). Works out whether the decoder has trimmed already. */
struct Keep {
  std::uint64_t first = 0, count = 0;
};
Keep keepOf(const Mp4Trim &t, std::uint64_t got, double rate);

}  // namespace winio
