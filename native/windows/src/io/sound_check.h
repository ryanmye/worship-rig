// Is this file a recording Rig can play: decoded whole once, in pieces, nothing kept. The Mac's RigSoundCheck
// (RigPluginSoundPolicy.swift), its checks in its order and its words.
#pragma once
#include <cstdint>
#include <string>

struct SoundCheck {
  std::string why;  // "" = fine; else in words that go on after the file's name: "it is ..."
  std::int64_t frames = 0, bytes = 0;
  double rate = 0;
  int channels = 0;
};

/** Never on the main thread: 15 minutes take about a second. Any other thread, several at once. UTF-8 path. */
SoundCheck win_io_check_sound(const std::string &path, std::int64_t maxBytes);
