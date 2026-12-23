// For the tests: a WinIo over fake sound and MIDI systems.
#pragma once
#include "audio_out.h"
#include "midi_io.h"
#include "win_io.h"

WinIo *win_io_create_over(const WinIoOptions &, std::unique_ptr<winio::AudioDriver>, std::unique_ptr<winio::MidiApi>,
                          winio::AudioTimings = {}, winio::MidiTimings = {});
winio::AudioOut &win_io_audio(WinIo *);
