// The sound output: opens what the engine asks for, follows Windows' default, and goes on by itself when a device goes
// away, comes back, changes its rate or sleeps. Platform-free (the sound system is an AudioDriver), so all of it is
// tested without a sound card.
//
// Threads: start / stop come from the engine's device thread, attach / detach from the app; everything that touches the
// device runs on one thread of its own. The render callback only de-interleaves and calls rig_render.
#pragma once
#include <memory>
#include <string>

#include "audio_driver.h"

namespace winio {

struct AudioTimings {  // ms
  int tick = 250;         // how often a running stream is looked at
  int stall = 4000;       // no callback for this long = the stream is dead, whatever Windows says (a Bluetooth
                          // headset may take a second or two to wake)
  int settle = 100;       // device notices come in bursts
  int retry = 500, retryMax = 3000;  // while there is nothing to play on
  int steady = 3000;      // a stream that ends sooner than this, three times running, isn't opened at once again
  int giveUp = 8000;      // detach() leaves a driver that doesn't close behind
};

class AudioOut {
 public:
  AudioOut(std::unique_ptr<AudioDriver> driver, LogFn log, AudioTimings t = {});
  ~AudioOut();

  void attach(rig_engine *e);
  /** Closes the device; no engine call after it returns. Later calls of anything are harmless. */
  void detach();

  /** rig_host.audio_start_frames: returns at once, the result goes to rig_host_audio_started / _state. */
  void start(const char *deviceId, double latencySec, std::uint32_t channels, std::uint32_t frames);
  /** rig_host.audio_stop: returns when the last render call is done. */
  void stop();
  std::string devicesJson();
  /** One JSON object for the diagnostics. */
  std::string diagJson();

  /** The data callback; public for the allocation test. prepare() must have run. */
  void render(float *interleaved, std::uint32_t frames);
  void prepare(std::uint32_t channels, double rate, std::uint32_t bufferFrames, double latencySec);

 private:
  struct Impl;
  std::shared_ptr<Impl> d_;
};

}  // namespace winio
