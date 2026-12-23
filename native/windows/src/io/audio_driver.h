// What AudioOut needs from a sound system: Windows' (WASAPI, through miniaudio), the silent one, or a test's.
#pragma once
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "io_common.h"

namespace winio {

struct OutputInfo {
  std::string id, name;
  std::uint32_t channels = 2;
  std::uint32_t rate = 0;  // the rate Windows runs it at
  bool isDefault = false;
};

struct OpenRequest {
  std::string id;            // an id of list()
  std::uint32_t frames = 128;  // the buffer the player asked for
  std::uint32_t maxChannels = 2;
};

struct Opened {
  std::string name, mode;      // mode: how Windows runs the stream, for the diagnostics
  double rate = 48000;
  std::uint32_t channels = 2;
  std::uint32_t frames = 128;        // the period granted: what one render call gets
  std::uint32_t bufferFrames = 256;  // what the device holds; the sound gaps when no callback comes for this long
  double latencySec = 0;             // first frame rendered -> heard, as far as Windows says
};

/** Everything but `changed` runs on AudioOut's own thread, one call at a time. */
class AudioDriver {
 public:
  using Render = void (*)(void *ctx, float *interleaved, std::uint32_t frames);
  virtual ~AudioDriver() = default;
  /** `changed`: a device came, went, or is the new default (any thread; it only sets a flag). */
  virtual void init(std::function<void()> changed) = 0;
  virtual void uninit() = 0;
  virtual std::vector<OutputInfo> list() = 0;
  /** Opens but does not start: the engine hears the rate before the first render call. False = `err` in words. */
  virtual bool open(const OpenRequest &r, Render fn, void *ctx, Opened *out, std::string *err) = 0;
  virtual bool start(std::string *err) = 0;
  /** False once the stream has ended by itself (unplugged, reset by Windows). */
  virtual bool alive() = 0;
  /** No render call runs or follows once it has returned. */
  virtual void close() = 0;
  virtual const char *name() const = 0;
};

/**
 * The engine's channels into the device's, by number: output 3 is output 3, whatever loudspeaker Windows takes it for.
 * A mono device gets left and right together; what one side has more of is silent or left out. No allocation.
 */
void fitChannels(const float *in, std::uint32_t inChannels, float *out, std::uint32_t outChannels, std::uint32_t frames);

std::unique_ptr<AudioDriver> makeNullAudioDriver();
#ifdef _WIN32
std::unique_ptr<AudioDriver> makeWasapiDriver(LogFn log);
#endif

}  // namespace winio
