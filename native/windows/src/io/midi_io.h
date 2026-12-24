// MIDI in and out for the engine: finds ports, keeps the wanted ones open, sends on time. Platform-free (the MIDI
// system is a MidiApi).
//
// Threads: one looks for ports (each second, and at once on a device notice) and opens and closes inputs; each output
// that is played has one that owns it and waits for each message's time (WinMM knows no time stamps). The engine's control
// thread only fills queues.
#pragma once
#include <cstdint>
#include <memory>
#include <string>

#include "midi_api.h"

namespace winio {

struct MidiTimings {  // ms
  int poll = 1000;
  int retry = 3000;  // a port another program holds
  int giveUp = 8000;  // detach() leaves a driver that doesn't close behind
};

class MidiIo {
 public:
  /** `api` null = no MIDI at all: the engine is told of an empty list. */
  MidiIo(std::unique_ptr<MidiApi> api, LogFn log, MidiTimings t = {});
  ~MidiIo();
  /** The ports are reported to `e` right after, then on every change. */
  void attach(rig_engine *e);
  /** Closes every port, after what is due within a quarter of a second has gone out; no engine call after it returns. */
  void detach();
  /** rig_host.midi_listen: open exactly these inputs. Returns at once. */
  void listen(const char *idsJson);
  /** rig_host.midi_send: `ns` 0 or past = now. Returns at once. */
  void send(const char *portId, const std::uint8_t *bytes, std::size_t n, std::uint64_t ns);
  std::string diagJson();

 private:
  struct Impl;
  std::shared_ptr<Impl> d_;
};

}  // namespace winio
