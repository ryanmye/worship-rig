// rig-win-probe: what a tester runs and sends back. Lists the sound outputs and MIDI ports, opens the default output
// at each buffer size (silent: only zeros are played) and counts the callbacks that came too late.
//   rig-win-probe.exe [seconds per size, default 3]
#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <thread>

#include <windows.h>

#include "audio_driver.h"
#include "decode_mf.h"
#include "midi_api.h"

namespace {

struct Meter {
  std::uint32_t channels = 2;
  double bufferNs = 0;
  std::uint64_t last = 0;
  std::atomic<std::uint64_t> calls{0}, late{0}, worst{0};
  static void cb(void *ctx, float *out, std::uint32_t n) {
    auto *m = static_cast<Meter *>(ctx);
    std::memset(out, 0, sizeof(float) * n * m->channels);
    const std::uint64_t t = winio::nowNs(), gap = m->last ? t - m->last : 0;
    m->last = t;
    m->calls.fetch_add(1);
    if (static_cast<double>(gap) > m->bufferNs) m->late.fetch_add(1);
    if (gap > m->worst.load()) m->worst.store(gap);
  }
};

const char *word(winio::MidiOpen r) {
  switch (r) {
    case winio::MidiOpen::kOk: return "opens";
    case winio::MidiOpen::kBusy: return "in use by another program";
    case winio::MidiOpen::kGone: return "went away";
    default: return "won't open";
  }
}

}  // namespace

int main(int argc, char **argv) {
  SetConsoleOutputCP(CP_UTF8);
  const int seconds = std::clamp(argc > 1 ? std::atoi(argv[1]) : 3, 1, 60);
  std::printf("Worship Rig sound and MIDI check. It plays silence for about %d seconds. Send us everything below.\n\n",
              4 * seconds);
  auto audio = winio::makeWasapiDriver([](const std::string &s) { std::printf("%s\n", s.c_str()); });
  audio->init([] {});
  const auto outputs = audio->list();
  std::printf("Sound outputs: %zu\n", outputs.size());
  std::string def;
  for (const auto &o : outputs) {
    std::printf("  %s%s: %u outputs, %u Hz\n", o.name.c_str(), o.isDefault ? " (default)" : "", o.channels, o.rate);
    if (o.isDefault) def = o.id;
  }
  for (std::uint32_t frames : {64u, 128u, 256u, 512u}) {
    if (def.empty()) break;
    Meter m;
    winio::Opened got;
    std::string err;
    if (!audio->open({def, frames, RIG_MAX_OUTPUT_CHANNELS}, &Meter::cb, &m, &got, &err)) {
      std::printf("  buffer %u: %s\n", frames, err.c_str());
      continue;
    }
    m.channels = got.channels;
    m.bufferNs = got.bufferFrames / got.rate * 1e9;
    if (!audio->start(&err)) {
      audio->close();
      std::printf("  buffer %u: %s\n", frames, err.c_str());
      continue;
    }
    std::this_thread::sleep_for(std::chrono::seconds(seconds));
    const bool alive = audio->alive();
    audio->close();
    std::printf("  buffer %u: granted %u, device holds %u, %.1f ms to the ear, %s; %llu callbacks, %llu late, longest gap "
                "%.1f ms%s\n",
                frames, got.frames, got.bufferFrames, got.latencySec * 1000, got.mode.c_str(),
                static_cast<unsigned long long>(m.calls.load()), static_cast<unsigned long long>(m.late.load()),
                static_cast<double>(m.worst.load()) / 1e6, alive ? "" : "; IT STOPPED BY ITSELF");
  }
  audio->uninit();

  auto midi = winio::makeWinMmApi();
  midi->init([](std::string) {});
  winio::MidiIds ids;
  const auto in = midi->inputs(), out = midi->outputs();
  const auto inNames = ids.assign('i', in), outNames = ids.assign('o', out);
  std::printf("\nMIDI inputs: %zu\n", in.size());
  winio::EngineGate gate;  // never opened: nothing is played
  for (std::size_t i = 0; i < in.size(); ++i) {
    winio::MidiInPort port;
    port.gate = &gate;
    void *h = nullptr;
    std::string err;
    const auto r = midi->openIn(i, in[i], &port, &h, &err);
    if (r == winio::MidiOpen::kOk) midi->closeIn(h);
    std::printf("  %s [%s]: %s %s\n", inNames[i].name.c_str(), inNames[i].id.c_str(), word(r), err.c_str());
  }
  std::printf("MIDI outputs: %zu\n", out.size());
  for (const auto &n : outNames) std::printf("  %s [%s]\n", n.name.c_str(), n.id.c_str());
  midi->uninit();
  std::printf("\n.m4a files: %s\n", winio::decoderThere() ? "Windows can read them" : "Media Foundation is missing");
  DWORD pid = 0;
  if (GetConsoleProcessList(&pid, 1) == 1) {  // started with a double click: the window would close at once
    std::printf("\nSelect the text above, copy it, and press Enter to close.\n");
    std::getchar();
  }
  return 0;
}
