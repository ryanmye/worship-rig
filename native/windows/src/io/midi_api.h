// What MidiIo needs from a MIDI system: Windows' (WinMM), or a test's.
#pragma once
#include <atomic>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <memory>
#include <string>
#include <vector>

#include "io_common.h"

namespace winio {

struct MidiPortInfo {
  std::string name;        // as Windows gives it (at most 31 characters)
  std::string path;        // the device's interface path; "" when the driver has none
  unsigned mid = 0, pid = 0;  // manufacturer and product numbers
};

enum class MidiOpen { kOk, kBusy, kGone, kFailed };

/** One input: what the driver's callback is handed. Lives until MidiIo is gone, so a late callback finds it. */
struct MidiInPort {
  std::string id;
  EngineGate *gate = nullptr;
  std::atomic<bool> listening{false};
  std::atomic<std::uint64_t> messages{0}, ignored{0};
};

/** WinMM's callback messages (mmsystem.h), here so that the tests need no Windows. */
enum : unsigned { kMimOpen = 0x3C1, kMimClose = 0x3C2, kMimData = 0x3C3, kMimLongData = 0x3C4, kMimError = 0x3C5,
                  kMimLongError = 0x3C6, kMimMoreData = 0x3CC };

/**
 * The body of midiInProc: a complete short message goes to rig_midi_in with the time it arrived; anything else is
 * counted and dropped. No lock, no allocation. SysEx never gets here as data: no buffer is ever given to the driver.
 */
void onMidiIn(MidiInPort *p, unsigned msg, std::uint32_t packed);

/** Bytes of a channel, common or real-time message by its status byte; 0 for SysEx and undefined ones. */
std::size_t midiLength(std::uint8_t status);

/** The complete messages in `bytes` (running status filled in, SysEx whole, real-time ones on their own). */
std::vector<std::vector<std::uint8_t>> splitMidi(const std::uint8_t *bytes, std::size_t n);

/** Handles are opaque. All but `changed` is called from MidiIo's two threads (inputs from one, outputs from the other).
 */
class MidiApi {
 public:
  virtual ~MidiApi() = default;
  /** `changed(path)`: something came ("" ) or the device at `path` went (any thread; it only sets a flag). */
  virtual void init(std::function<void(std::string)> changed) = 0;
  virtual void uninit() = 0;
  virtual std::vector<MidiPortInfo> inputs() = 0;
  virtual std::vector<MidiPortInfo> outputs() = 0;
  /** Opens port `index` of the last inputs() if it is still `want`; messages go to onMidiIn(p, ...). */
  virtual MidiOpen openIn(std::size_t index, const MidiPortInfo &want, MidiInPort *p, void **h, std::string *err) = 0;
  virtual void closeIn(void *h) = 0;
  virtual MidiOpen openOut(std::size_t index, const MidiPortInfo &want, void **h, std::string *err) = 0;
  virtual void closeOut(void *h) = 0;
  /** One complete message, now. */
  virtual bool send(void *h, const std::uint8_t *bytes, std::size_t n) = 0;
};

#ifdef _WIN32
std::unique_ptr<MidiApi> makeWinMmApi();
#endif

/**
 * Stable ids and names for ports that Windows only numbers. The id comes from the name and the product numbers, so it
 * is the same after a restart and in another USB socket; of several with the same name each has a number of its own, by
 * interface path, and keeps it while the app runs, whichever is unplugged.
 */
class MidiIds {
 public:
  struct Named {
    std::string id, name;
  };
  /** `kind`: 'i' or 'o' (the engine keeps inputs and outputs in one table). */
  std::vector<Named> assign(char kind, const std::vector<MidiPortInfo> &ports);

 private:
  struct Known {
    std::string key, path;
    unsigned n;
  };
  std::vector<Known> known_;
};

}  // namespace winio
