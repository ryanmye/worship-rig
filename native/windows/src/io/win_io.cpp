#include "win_io.h"

#include <algorithm>
#include <cstring>

#include "bridge/json_out.h"
#include "win_io_test.h"
#ifdef _WIN32
#include "decode_mf.h"
#endif

struct WinIo {
  WinIoOptions o;
  winio::AudioOut audio;
  winio::MidiIo midi;

  WinIo(const WinIoOptions &opt, std::unique_ptr<winio::AudioDriver> a, std::unique_ptr<winio::MidiApi> m,
        winio::AudioTimings at, winio::MidiTimings mt)
      : o(opt), audio(std::move(a), logger(opt), at), midi(std::move(m), logger(opt), mt) {}

  static winio::LogFn logger(const WinIoOptions &o) {
    if (!o.log) return nullptr;
    return [fn = o.log, ctx = o.log_ctx](const std::string &s) { fn(ctx, s.c_str()); };
  }
};

WinIo *win_io_create_over(const WinIoOptions &o, std::unique_ptr<winio::AudioDriver> a,
                          std::unique_ptr<winio::MidiApi> m, winio::AudioTimings at, winio::MidiTimings mt) {
  return new WinIo(o, std::move(a), std::move(m), at, mt);
}
winio::AudioOut &win_io_audio(WinIo *io) { return io->audio; }

WinIo *win_io_create(const WinIoOptions &o) {
  std::unique_ptr<winio::AudioDriver> a;
  std::unique_ptr<winio::MidiApi> m;
#ifdef _WIN32
  if (!o.null_audio) a = winio::makeWasapiDriver(WinIo::logger(o));
  if (!o.null_midi) m = winio::makeWinMmApi();
#endif
  if (!a) a = winio::makeNullAudioDriver();
  return win_io_create_over(o, std::move(a), std::move(m));
}

void win_io_fill_host(WinIo *io, rig_host *h) {
  h->user = io;
  h->audio_start_frames = [](void *u, const char *id, double latency, std::uint32_t ch, std::uint32_t frames) {
    static_cast<WinIo *>(u)->audio.start(id, latency, ch, frames);
  };
  h->audio_start = [](void *u, const char *id, double latency, std::uint32_t ch) {
    static_cast<WinIo *>(u)->audio.start(id, latency, ch, 0);
  };
  h->audio_stop = [](void *u) { static_cast<WinIo *>(u)->audio.stop(); };
  h->audio_list_devices = [](void *u, char *buf, std::size_t cap) -> std::size_t {
    const std::string j = static_cast<WinIo *>(u)->audio.devicesJson();
    if (buf && cap) {
      const std::size_t n = std::min(cap - 1, j.size());
      std::memcpy(buf, j.data(), n);
      buf[n] = '\0';
    }
    return j.size();
  };
  h->midi_listen = [](void *u, const char *ids) { static_cast<WinIo *>(u)->midi.listen(ids); };
  h->midi_send = [](void *u, const char *port, const std::uint8_t *b, std::size_t n, std::uint64_t ns) {
    static_cast<WinIo *>(u)->midi.send(port, b, n, ns);
  };
  h->host_time_ns = [](void *) { return winio::nowNs(); };
#ifdef _WIN32
  h->decode_file = [](void *u, const char *path, rig_decoded_audio *out) {
    std::string err;
    const int r = winio::decodeFile(path, out, &err);
    const WinIoOptions &o = static_cast<WinIo *>(u)->o;
    if (r != 0 && o.log) o.log(o.log_ctx, ("Sound file not read: " + std::string(path ? path : "?") + ": " + err).c_str());
    return r;
  };
  h->free_decoded = [](void *, rig_decoded_audio *a) { winio::freeDecoded(a); };
  h->stream_open = [](void *, const char *path, rig_stream_info *out) {
    std::string err;
    return winio::streamOpen(path, out, &err);  // quiet: a WAV is refused here on purpose
  };
  h->stream_read = [](void *, void *c, float *const *out, std::uint32_t n) { return winio::streamRead(c, out, n); };
  h->stream_seek = [](void *, void *c, std::uint64_t f) { return winio::streamSeek(c, f); };
  h->stream_close = [](void *, void *c) { winio::streamClose(c); };
#endif
}

void win_io_attach(WinIo *io, rig_engine *e) {
  if (!io || !e) return;
  io->audio.attach(e);
  io->midi.attach(e);
}

void win_io_detach(WinIo *io) {
  if (!io) return;
  io->midi.detach();
  io->audio.detach();
}

void win_io_destroy(WinIo *io) {
  win_io_detach(io);
  delete io;
}

std::string win_io_diag(WinIo *io) {
  if (!io) return "{}";
  rig::JsonOut j;
  j.begin().kvRaw("audio", io->audio.diagJson()).kvRaw("midi", io->midi.diagJson());
#ifdef _WIN32
  j.kvBool("m4aDecoder", winio::decoderThere());
#endif
  return j.end().take();
}
