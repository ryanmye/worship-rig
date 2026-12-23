// rig_replay: play a list of timed bridge messages through the offline engine and say what it cost (LEAN, D94).
//   rig_replay --messages FILE --app APPDIR [--samples MANIFEST] [--seconds N] [--skip N] [--sr N] [--wav OUT.wav]
//              [--cache-mb N] [--hard-mb N] [--repeat N] [--f32 1]
// FILE: one JSON object a line, {"t": seconds, "m": {bridge message}}, by time; a message is posted up to a tenth of a
// second ahead of its t. tools/lean/ambient-messages.mjs writes one for a mood of the Ambient plugin.
// Prints one JSON line: render CPU (this thread's own time, so a busy Mac doesn't count) as a share of one core, the
// worst tenth of a second, the time spent on messages, and the engine's `stats`.
// --repeat plays the whole span that often without writing anything: long enough for `sample <pid>` to look at.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <iostream>
#include <string>
#include <utility>
#include <vector>

#include <time.h>

#include "../common/thread_clock.h"
#include "io/wav.h"
#include "rig/rig_engine.h"
#include "yyjson.h"

#ifdef __APPLE__
#include <AudioToolbox/AudioToolbox.h>
#endif

namespace {

double cpuSec() {
  timespec ts{};
  clock_gettime(CLOCK_THREAD_CPUTIME_ID, &ts);
  return static_cast<double>(ts.tv_sec) + static_cast<double>(ts.tv_nsec) * 1e-9;
}

struct Sink {
  std::vector<std::string> warned;
  std::string stats;
};
void onEvent(void *user, const char *json, size_t len) {
  auto *s = static_cast<Sink *>(user);
  const std::string m(json, len);
  if (m.find("\"decodedMB\"") != std::string::npos) s->stats = m;
  if (m.find("\"ok\":false") != std::string::npos && m.find("\"error\"") != std::string::npos) s->warned.push_back(m);
  if (m.find("\"ev\":\"warn\"") != std::string::npos) s->warned.push_back(m);
}

#ifdef __APPLE__
// The Mac's decoder, as the app's (native/apple Sources/Audio/rig_apple_audio.c): AAC can't be read without it.
struct Stream {
  ExtAudioFileRef f = nullptr;
  uint32_t ch = 0;
};
int openFile(void *, const char *path, rig_stream_info *out) {
  CFURLRef url = CFURLCreateFromFileSystemRepresentation(nullptr, reinterpret_cast<const UInt8 *>(path),
                                                         static_cast<CFIndex>(std::strlen(path)), false);
  if (!url) return -1;
  ExtAudioFileRef f = nullptr;
  const OSStatus st = ExtAudioFileOpenURL(url, &f);
  CFRelease(url);
  if (st != noErr) return -1;
  AudioStreamBasicDescription src{}, cf{};
  UInt32 sz = sizeof src;
  SInt64 frames = 0;
  bool ok = ExtAudioFileGetProperty(f, kExtAudioFileProperty_FileDataFormat, &sz, &src) == noErr;
  sz = sizeof frames;
  ok = ok && ExtAudioFileGetProperty(f, kExtAudioFileProperty_FileLengthFrames, &sz, &frames) == noErr && frames > 0;
  cf.mSampleRate = src.mSampleRate;
  cf.mFormatID = kAudioFormatLinearPCM;
  cf.mFormatFlags = static_cast<AudioFormatFlags>(kAudioFormatFlagsNativeFloatPacked) |
                    static_cast<AudioFormatFlags>(kAudioFormatFlagIsNonInterleaved);
  cf.mBytesPerPacket = cf.mBytesPerFrame = 4;
  cf.mFramesPerPacket = 1;
  cf.mChannelsPerFrame = src.mChannelsPerFrame >= 2 ? 2 : 1;
  cf.mBitsPerChannel = 32;
  ok = ok && ExtAudioFileSetProperty(f, kExtAudioFileProperty_ClientDataFormat, sizeof cf, &cf) == noErr;
  if (!ok) {
    ExtAudioFileDispose(f);
    return -1;
  }
  out->sample_rate = src.mSampleRate;
  out->channels = cf.mChannelsPerFrame;
  out->frames = static_cast<uint64_t>(frames);
  out->cookie = new Stream{f, cf.mChannelsPerFrame};
  return 0;
}
int64_t readFile(void *, void *cookie, float *const *out, uint32_t frames) {
  auto *s = static_cast<Stream *>(cookie);
  struct {
    AudioBufferList list;
    AudioBuffer second;
  } b;
  b.list.mNumberBuffers = s->ch;
  for (uint32_t c = 0; c < s->ch; ++c) {
    AudioBuffer *x = &b.list.mBuffers[0] + c;
    x->mNumberChannels = 1;
    x->mDataByteSize = frames * static_cast<UInt32>(sizeof(float));
    x->mData = out[c];
  }
  UInt32 n = frames;
  return ExtAudioFileRead(s->f, &n, &b.list) == noErr ? static_cast<int64_t>(n) : -1;
}
int seekFile(void *, void *cookie, uint64_t frame) {
  return ExtAudioFileSeek(static_cast<Stream *>(cookie)->f, static_cast<SInt64>(frame)) == noErr ? 0 : -1;
}
void closeFile(void *, void *cookie) {
  auto *s = static_cast<Stream *>(cookie);
  ExtAudioFileDispose(s->f);
  delete s;
}
int decodeFile(void *, const char *path, rig_decoded_audio *out) {
  rig_stream_info in{};
  if (openFile(nullptr, path, &in) != 0) return -1;
  auto **planes = new float *[in.channels];
  for (uint32_t c = 0; c < in.channels; ++c) planes[c] = new float[in.frames];
  uint64_t done = 0;
  while (done < in.frames) {
    float *at[2] = {planes[0] + done, in.channels > 1 ? planes[1] + done : nullptr};
    const int64_t n = readFile(nullptr, in.cookie, at, static_cast<uint32_t>(std::min<uint64_t>(16384, in.frames - done)));
    if (n <= 0) break;
    done += static_cast<uint64_t>(n);
  }
  closeFile(nullptr, in.cookie);
  out->sample_rate = in.sample_rate;
  out->channels = in.channels;
  out->frames = done;
  out->data = planes;
  return done ? 0 : -1;
}
void freeDecoded(void *, rig_decoded_audio *a) {
  for (uint32_t c = 0; c < a->channels; ++c) delete[] a->data[c];
  delete[] a->data;
  a->data = nullptr;
}
#endif

struct Msg {
  double t = 0;
  std::string json;
};

bool load(const std::string &path, std::vector<Msg> &out) {
  std::ifstream f(path);
  if (!f) return false;
  for (std::string line; std::getline(f, line);) {
    if (line.empty()) continue;
    yyjson_doc *d = yyjson_read(line.data(), line.size(), 0);
    yyjson_val *r = d ? yyjson_doc_get_root(d) : nullptr, *m = r ? yyjson_obj_get(r, "m") : nullptr;
    if (!m) {
      yyjson_doc_free(d);
      return false;
    }
    size_t n = 0;
    char *s = yyjson_val_write(m, 0, &n);
    out.push_back({yyjson_get_num(yyjson_obj_get(r, "t")), std::string(s, n)});
    std::free(s);
    yyjson_doc_free(d);
  }
  return true;
}

}  // namespace

int main(int argc, char **argv) {
  std::string messages, app, samples, wav;
  double seconds = 60, skip = 0, sr = 48000;
  uint32_t cacheMb = 0, hardMb = 0;
  int repeat = 1;
  bool f32 = false;
  for (int i = 1; i + 1 < argc; i += 2) {
    const std::string a = argv[i], v = argv[i + 1];
    if (a == "--messages") messages = v;
    else if (a == "--app") app = v;
    else if (a == "--samples") samples = v;
    else if (a == "--seconds") seconds = std::atof(v.c_str());
    else if (a == "--skip") skip = std::atof(v.c_str());  // not measured, not written: the music's first seconds
    else if (a == "--sr") sr = std::atof(v.c_str());
    else if (a == "--wav") wav = v;
    else if (a == "--cache-mb") cacheMb = static_cast<uint32_t>(std::atoi(v.c_str()));
    else if (a == "--hard-mb") hardMb = static_cast<uint32_t>(std::atoi(v.c_str()));
    else if (a == "--f32") f32 = v == "1";  // every sample at 32 bits, whatever its manifest or the song says
    else if (a == "--repeat") repeat = std::atoi(v.c_str());
    else {
      std::fprintf(stderr, "unknown option %s (see the head of tools/rig_replay/main.cpp)\n", a.c_str());
      return 2;
    }
  }
  std::vector<Msg> msgs;
  if (messages.empty() || app.empty() || !load(messages, msgs)) {
    std::fprintf(stderr, "--messages FILE and --app APPDIR are needed\n");
    return 2;
  }
  for (int turn = 0; turn < std::max(1, repeat); ++turn) {
    Sink sink;
    rig_host host{};
    host.struct_size = sizeof host;
#ifdef __APPLE__
    host.decode_file = decodeFile;
    host.free_decoded = freeDecoded;
    host.stream_open = openFile;
    host.stream_read = readFile;
    host.stream_seek = seekFile;
    host.stream_close = closeFile;
#endif
    rig_config cfg;
    rig_config_init(&cfg);
    cfg.mode = RIG_MODE_OFFLINE;
    cfg.sample_rate = sr;
    cfg.seed = 1;
    cfg.app_dir = app.c_str();
    cfg.user_manifest = samples.empty() ? nullptr : samples.c_str();
    cfg.cache_mb = cacheMb;
    if (f32) cfg.sample_storage = RIG_SAMPLES_F32;
    cfg.cache_hard_mb = hardMb;
    cfg.on_event = onEvent;
    cfg.event_user = &sink;
    cfg.host = &host;
    rig_status st{};
    rig_engine *e = rig_create(&cfg, &st);
    if (!e) {
      std::fprintf(stderr, "rig_create: %s\n", rig_status_string(st));
      return 1;
    }
    const auto post = [&](const std::string &m) { rig_post(e, m.data(), m.size()); };
    post(R"({"v":1,"op":"hello","protocol":1})");
    constexpr uint32_t kChunk = 128 * 8;
    const long from = std::lround(skip * sr / kChunk), chunks = from + std::lround(seconds * sr / kChunk);
    std::vector<std::vector<float>> all(2);
    std::vector<float> l(kChunk), r(kChunk);
    float *out[2] = {l.data(), r.data()};
    double render = 0, posting = 0, worst = 0, tenth = 0, tenthAudio = 0, loading = 0;
    double voices = 0, voicesMax = 0;
    std::size_t next = 0;
    for (long c = 0; c < chunks; ++c) {
      const double t = static_cast<double>(c) * kChunk / sr, a = cpuSec();
      for (; next < msgs.size() && msgs[next].t <= t + 0.1; ++next) post(msgs[next].json);
      const double b = cpuSec();
      rig_offline_render(e, out, 2, kChunk);
      const double d = cpuSec() - b;
      if (c == 0) loading = b - a;  // the song and its samples
      if (c < from) continue;
      posting += b - a;
      render += d;
      tenth += d;
      tenthAudio += kChunk / sr;
      if (tenthAudio >= 0.1) worst = std::max(worst, tenth / tenthAudio), tenth = tenthAudio = 0;
      rig_meters m{};
      m.struct_size = sizeof m;
      rig_get_meters(e, &m);
      voices += m.voices;
      voicesMax = std::max(voicesMax, static_cast<double>(m.voices));
      if (!wav.empty()) {
        all[0].insert(all[0].end(), l.begin(), l.end());
        all[1].insert(all[1].end(), r.begin(), r.end());
      }
    }
    post(R"({"v":1,"op":"get","id":99,"what":"stats"})");
    const double n = static_cast<double>(chunks - from), sec = n * kChunk / sr;
    std::printf("{\"seconds\":%.1f,\"renderPct\":%.3f,\"worstPct\":%.2f,\"messagesPct\":%.3f,\"loadSec\":%.2f,"
                "\"voices\":%.1f,\"voicesMax\":%.0f,\"warnings\":%zu,\"stats\":%s}\n",
                sec, 100 * render / sec, 100 * worst, 100 * posting / sec, loading, voices / n, voicesMax,
                sink.warned.size(), sink.stats.empty() ? "null" : sink.stats.c_str());
    std::fflush(stdout);
    for (std::size_t i = 0; turn == 0 && i < std::min<std::size_t>(sink.warned.size(), 5); ++i)
      std::fprintf(stderr, "%s\n", sink.warned[i].c_str());
    if (turn == 0 && !wav.empty()) {
      std::string err;
      if (!rig::io::writeWavF32(wav, all, sr, &err)) std::fprintf(stderr, "%s\n", err.c_str());
    }
    rig_destroy(e);
  }
  return 0;
}
