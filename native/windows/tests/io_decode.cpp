// .m4a: where the music starts and ends (built by hand, any system), and on Windows a file written by Windows' own
// encoder and read back: right rate, right length, not a frame off, whichever way the file says it.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <vector>

#include "io/files.h"
#include "io_apple_m4a.h"
#include "io_util.h"
#include "mp4_trim.h"
#include "sound_check.h"
#include "sound/sound_stream.h"

#ifdef _WIN32
#include <windows.h>
#include <objbase.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>

#include "decode_mf.h"
#endif

namespace {

using Bytes = std::string;

Bytes be(std::uint64_t v, int n) {
  Bytes s;
  for (int i = n - 1; i >= 0; --i) s += static_cast<char>(v >> (8 * i));
  return s;
}
Bytes box(const char *type, const Bytes &body) { return be(body.size() + 8, 4) + type + body; }
Bytes elst(std::int32_t start, std::uint32_t dur) {
  return box("edts", box("elst", be(0, 4) + be(1, 4) + be(dur, 4) + be(static_cast<std::uint32_t>(start), 4) + be(0x10000, 4)));
}
Bytes smpb(unsigned skip, unsigned fill, unsigned long long valid) {
  char t[128];
  std::snprintf(t, sizeof t, " 00000000 %08X %08X %016llX 00000000", skip, fill, valid);
  return box("udta", box("meta", be(0, 4) + box("ilst", box("----", box("mean", be(0, 4) + "com.apple.iTunes") +
                                                                       box("name", be(0, 4) + "iTunSMPB") +
                                                                       box("data", be(1, 4) + be(0, 4) + t)))));
}
Bytes header(std::uint32_t scale) { return be(0, 4) + be(0, 8) + be(scale, 4) + be(0, 4) + be(0, 4); }
Bytes trak(const Bytes &edts, std::uint32_t scale, std::uint32_t packets) {
  return box("trak", edts + box("mdia", box("mdhd", header(scale)) + box("hdlr", be(0, 8) + "soun" + be(0, 12)) +
                                            box("minf", box("stbl", box("stts", be(0, 4) + be(1, 4) + be(packets, 4) + be(1024, 4))))));
}

[[maybe_unused]] Bytes base64(const char *s) {
  Bytes out;
  std::uint32_t v = 0;
  int bits = 0;
  for (; *s && *s != '='; ++s) {
    const char *k = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    v = v << 6 | static_cast<std::uint32_t>(std::strchr(k, *s) - k);
    if ((bits += 6) >= 8) out += static_cast<char>(v >> (bits -= 8));
  }
  return out;
}

std::string tempFile(const char *name) {
  const auto dir = std::filesystem::temp_directory_path() / rig::io::toPath("rig io José");
  std::filesystem::create_directories(dir);
  return rig::io::fromPath(dir / rig::io::toPath(name));
}
void write(const std::string &path, const Bytes &b) {
  std::ofstream f(rig::io::toPath(path), std::ios::binary);
  f.write(b.data(), static_cast<std::streamsize>(b.size()));
}
winio::Mp4Trim trimOf(const Bytes &moov) {
  const std::string p = tempFile("trim.m4a");
  write(p, box("ftyp", "M4A ") + box("mdat", Bytes(100, 'x')) + box("moov", moov));
  return winio::readMp4Trim(p);
}

}  // namespace

TEST_SUITE("io-decode") {
  TEST_CASE("run-in and length: iTunSMPB, else the edit list, else nothing; damaged files give nothing") {
    const Bytes mvhd = box("mvhd", header(600));
    auto t = trimOf(mvhd + trak("", 44100, 47) + smpb(2112, 1916, 44100));
    CHECK(t.found);
    CHECK(t.skip == 2112);
    CHECK(t.valid == 44100);
    CHECK(t.coded == 47 * 1024);
    CHECK(t.rate == 44100);
    t = trimOf(box("mvhd", header(44100)) + trak(elst(1024, 44100), 44100, 47));
    CHECK(t.skip == 1024);
    CHECK(t.valid == 44100);
    t = trimOf(mvhd + trak(elst(1024, 601), 44100, 47));  // 1/600 s: to the next frame up
    CHECK(t.valid == 44174);
    t = trimOf(mvhd + trak(elst(1024, 60000), 44100, 47));  // longer than the packets
    CHECK(t.valid == 47 * 1024 - 1024);
    CHECK_FALSE(trimOf(mvhd + trak(elst(-1, 600), 44100, 47)).found);
    CHECK_FALSE(trimOf(mvhd + trak("", 44100, 47)).found);
    CHECK_FALSE(trimOf(mvhd).found);
    CHECK_FALSE(trimOf(mvhd + trak(elst(900000, 600), 44100, 47)).found);
    CHECK_FALSE(winio::readMp4Trim(tempFile("not there.m4a")).found);
    const Bytes whole = box("moov", mvhd + trak(elst(1024, 600), 44100, 47) + smpb(2112, 1916, 44100));
    const std::string p = tempFile("cut.m4a");
    for (std::size_t n = 0; n < whole.size(); ++n) {  // every cut, and every byte wrong: no crash, no hang
      write(p, whole.substr(0, n));
      winio::readMp4Trim(p);
      Bytes bad = whole;
      bad[n] = static_cast<char>(0xFF);
      write(p, bad);
      winio::readMp4Trim(p);
    }
  }

  TEST_CASE("what is kept: trimmed here, or by the decoder already, also at twice the rate (HE-AAC)") {
    winio::Mp4Trim t{true, 2112, 44100, 47 * 1024, 44100};
    auto k = winio::keepOf(t, 47 * 1024, 44100);
    CHECK(k.first == 2112);
    CHECK(k.count == 44100);
    k = winio::keepOf(t, 47 * 1024 - 2112, 44100);  // the run-in is gone already
    CHECK(k.first == 0);
    CHECK(k.count == 44100);
    k = winio::keepOf(t, 44100, 44100);  // both ends
    CHECK(k.first == 0);
    CHECK(k.count == 44100);
    k = winio::keepOf({true, 1056, 22050, 24 * 1024, 22050}, 48 * 1024, 44100);
    CHECK(k.first == 2112);
    CHECK(k.count == 44100);
    k = winio::keepOf({}, 5000, 48000);
    CHECK(k.first == 0);
    CHECK(k.count == 5000);
    k = winio::keepOf(t, 100, 44100);  // a cut file
    CHECK(k.first + k.count <= 100);
  }

  TEST_CASE("may this file be a plugin's sound: the Mac's checks, order and words") {
    const auto le = [](std::uint64_t v, int n) {
      Bytes b;
      for (int i = 0; i < n; ++i) b += static_cast<char>(v >> (8 * i));
      return b;
    };
    const auto wav = [&](std::uint32_t rate, int ch, std::uint32_t frames) {
      const std::uint32_t bytes = frames * 2 * static_cast<std::uint32_t>(ch);
      return "RIFF" + le(36 + bytes, 4) + "WAVEfmt " + le(16, 4) + le(1, 2) + le(static_cast<unsigned>(ch), 2) + le(rate, 4) +
             le(rate * 2 * static_cast<unsigned>(ch), 4) + le(2 * static_cast<unsigned>(ch), 2) + le(16, 2) + "data" + le(bytes, 4) +
             Bytes(bytes, '\1');
    };
    const std::string p = tempFile("Klänge.wav");
    const auto of = [&](const Bytes &b, std::int64_t most = 64 << 20) {
      write(p, b);
      return win_io_check_sound(p, most);
    };
    const SoundCheck good = of(wav(44100, 2, 44100));
    CHECK(good.why == "");
    CHECK(good.frames == 44100);
    CHECK(good.rate == 44100);
    CHECK(good.channels == 2);
    CHECK(good.bytes == 44 + 44100 * 4);
    CHECK(win_io_check_sound(tempFile("no.wav"), 100).why == "it can’t be found");
    CHECK(win_io_check_sound(rig::io::fromPath(rig::io::toPath(p).parent_path()), 100).why == "it isn’t a file");
    CHECK(of("").why == "it is empty");
    CHECK(of(wav(44100, 2, 44100), 1 << 10).why == "it is over 0 MB");
    CHECK(of(wav(8000, 1, 1200000), 2 << 20).why == "it is over 2 MB");
    CHECK(of(Bytes(5000, 'x')).why == "it is damaged, or not a kind of audio file Worship Rig can play");
    CHECK(of(wav(48000, 4, 48000)).why == "it has 4 channels (only mono and stereo files can be used)");
    CHECK(of(wav(4000, 1, 48000)).why == "its sample rate is 4000 Hz (8000 to 192000 can be used)");
    CHECK(of(wav(200000, 1, 48000)).why == "its sample rate is 200000 Hz (8000 to 192000 can be used)");
    CHECK(of(wav(8000, 1, 900 * 8000)).why == "");
    CHECK(of(wav(8000, 1, 900 * 8000 + 1)).why == "it is over 15 minutes long");
    CHECK(of(wav(8000, 1, 399)).why == "it has no sound in it");
    CHECK(of(wav(8000, 1, 400)).why == "");
    const std::string m = tempFile("bought.m4a");
    write(m, Bytes((1 << 20) - 2, 'x') + "drms" + Bytes(100, 'x'));  // the word lies across two pieces
    CHECK(win_io_check_sound(m, 64 << 20).why == "it is copy-protected (DRM), so other apps can’t play it");
#ifdef _WIN32
    write(m, base64(kAppleM4a));
    const SoundCheck a = win_io_check_sound(m, 64 << 20);
    CHECK(a.why == "");
    CHECK(a.frames == 16000);
    CHECK(a.rate == 32000);
    CHECK(a.channels == 1);
    const std::string c = tempFile("bed.caf");
    write(c, Bytes(100, 'x'));
    CHECK(win_io_check_sound(c, 64 << 20).why.find("CAF") != std::string::npos);
#endif
  }

#ifdef _WIN32
  namespace {
  template <class T>
  struct P {
    T *p = nullptr;
    ~P() {
      if (p) p->Release();
    }
    T *operator->() const { return p; }
  };

  constexpr std::uint32_t kRate = 44100, kFrames = 44100;
  float music(std::size_t i, int ch, double rate = kRate) {  // a sweep: matches itself at one place only
    const double t = static_cast<double>(i) / rate;
    return static_cast<float>(0.4 * std::sin(6.283185307 * (200 + 1500 * t) * t) * (ch ? 0.5 : 1.0));
  }

  /** 1 s of the sweep through Windows' AAC encoder (or ALAC). "" = done, else what failed. */
  std::string encode(const std::string &path, const GUID &codec, UINT32 channels, std::uint32_t total = kFrames) {
    const auto lib = [](const wchar_t *n, const char *f) { return reinterpret_cast<void *>(GetProcAddress(LoadLibraryW(n), f)); };
    const auto createWriter = reinterpret_cast<decltype(&::MFCreateSinkWriterFromURL)>(lib(L"mfreadwrite.dll", "MFCreateSinkWriterFromURL"));
    const auto createType = reinterpret_cast<decltype(&::MFCreateMediaType)>(lib(L"mfplat.dll", "MFCreateMediaType"));
    const auto createSample = reinterpret_cast<decltype(&::MFCreateSample)>(lib(L"mfplat.dll", "MFCreateSample"));
    const auto createBuffer = reinterpret_cast<decltype(&::MFCreateMemoryBuffer)>(lib(L"mfplat.dll", "MFCreateMemoryBuffer"));
    if (!createWriter || !createType || !createSample || !createBuffer) return "no Media Foundation";
    P<IMFSinkWriter> w;
    if (FAILED(createWriter(rig::io::toPath(path).c_str(), nullptr, nullptr, &w.p))) return "no writer";
    P<IMFMediaType> out, in;
    createType(&out.p);
    createType(&in.p);
    for (IMFMediaType *t : {out.p, in.p}) {
      t->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
      t->SetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, kRate);
      t->SetUINT32(MF_MT_AUDIO_NUM_CHANNELS, channels);
      t->SetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
    }
    out->SetGUID(MF_MT_SUBTYPE, codec);
    if (IsEqualGUID(codec, MFAudioFormat_AAC)) out->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 24000);
    in->SetGUID(MF_MT_SUBTYPE, MFAudioFormat_PCM);
    in->SetUINT32(MF_MT_AUDIO_BLOCK_ALIGNMENT, 2 * channels);
    in->SetUINT32(MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 2 * channels * kRate);
    DWORD s = 0;
    if (FAILED(w->AddStream(out.p, &s))) return "no stream";
    if (FAILED(w->SetInputMediaType(s, in.p, nullptr))) return "no encoder";
    if (FAILED(w->BeginWriting())) return "no start";
    for (std::uint32_t at = 0; at < total; at += 4410) {
      P<IMFMediaBuffer> b;
      P<IMFSample> smp;
      const DWORD bytes = 4410 * 2 * channels;
      createBuffer(bytes, &b.p);
      createSample(&smp.p);
      BYTE *d = nullptr;
      b->Lock(&d, nullptr, nullptr);
      auto *v = reinterpret_cast<std::int16_t *>(d);
      for (std::uint32_t i = 0; i < 4410; ++i)
        for (UINT32 c = 0; c < channels; ++c) *v++ = static_cast<std::int16_t>(music(at + i, static_cast<int>(c)) * 32767);
      b->Unlock();
      b->SetCurrentLength(bytes);
      smp->AddBuffer(b.p);
      smp->SetSampleTime(static_cast<LONGLONG>(at) * 10000000 / kRate);
      smp->SetSampleDuration(1000000);
      if (FAILED(w->WriteSample(s, smp.p))) return "no write";
    }
    return FAILED(w->Finalize()) ? "no end" : "";
  }

  /** How many frames late the sweep is in `x`. */
  int lagOf(const float *x, std::uint64_t n, double rate = kRate) {
    int best = 0;
    double most = -1e9;
    for (int lag = -3000; lag <= 6000; ++lag) {
      double sum = 0;
      for (int i = 6000; i < 9000; ++i)
        if (i + lag >= 0 && static_cast<std::uint64_t>(i + lag) < n)
          sum += x[i + lag] * music(static_cast<std::size_t>(i), 0, rate);
      if (sum > most) {
        most = sum;
        best = lag;
      }
    }
    return best;
  }

  Bytes read(const std::string &path) {
    std::ifstream f(rig::io::toPath(path), std::ios::binary);
    return {std::istreambuf_iterator<char>(f), {}};
  }
  /** The file with an edit list and / or an iTunSMPB: the old moov becomes a "free" box, a new one goes at the end. */
  Bytes retag(Bytes f, const Bytes &edts, const Bytes &udta) {
    const auto size = [&](std::size_t at) {
      std::uint32_t v = 0;
      for (std::size_t i = 0; i < 4; ++i) v = v << 8 | static_cast<unsigned char>(f[at + i]);
      return std::size_t{v};
    };
    std::size_t at = 0;
    while (at + 8 <= f.size() && f.compare(at + 4, 4, "moov") != 0) {
      REQUIRE(size(at) >= 8);
      at += size(at);
    }
    REQUIRE(at + 8 <= f.size());
    const std::size_t end = at + size(at);
    Bytes moov;
    for (std::size_t i = at + 8; i < end; i += size(i)) {
      if (f.compare(i + 4, 4, "udta") == 0) continue;
      if (f.compare(i + 4, 4, "trak") != 0) {
        moov += f.substr(i, size(i));
        continue;
      }
      Bytes t;
      for (std::size_t k = i + 8; k < i + size(i); k += size(k)) {
        if (f.compare(k + 4, 4, "edts") == 0) continue;
        t += f.substr(k, size(k));
        if (f.compare(k + 4, 4, "tkhd") == 0) t += edts;
      }
      moov += box("trak", t);
    }
    f.replace(at + 4, 4, "free");
    return f + box("moov", moov + udta);
  }
  std::uint32_t movieScale(const Bytes &f) {
    const std::size_t at = f.find("mvhd");
    REQUIRE(at != Bytes::npos);
    std::uint32_t v = 0;
    for (std::size_t i = 0; i < 4; ++i) v = v << 8 | static_cast<unsigned char>(f[at + (f[at + 4] ? 24 : 16) + i]);
    return v;
  }
  }  // namespace

  struct Heard {
    std::uint64_t frames = 0;
    int lag = 0;
    double rate = 0;
    winio::DecodeInfo info;
  };
  Heard hear(const std::string &path, double rate, bool keepAll) {
    Heard h;
    h.info.keepAll = keepAll;
    rig_decoded_audio a{};
    std::string err;
    REQUIRE_MESSAGE(winio::decodeFile(path.c_str(), &a, &err, &h.info) == 0, err);
    h.frames = a.frames;
    h.rate = a.sample_rate;
    h.lag = lagOf(a.data[0], a.frames, rate);
    winio::freeDecoded(&a);
    CHECK(a.data == nullptr);
    return h;
  }
  bool haveDecoder() {
    if (winio::decoderThere()) return true;
    MESSAGE("NOT TESTED: this Windows has no Media Foundation");
    CHECK_MESSAGE(!std::getenv("RIG_NEED_MF"), "RIG_NEED_MF is set");
    return false;
  }

  TEST_CASE("a file as Apple's encoder writes it, by each way it can say where the music is: not a frame off") {
    if (!haveDecoder()) return;
    const Bytes f = base64(kAppleM4a);
    const auto dur = static_cast<std::uint32_t>(std::uint64_t{16000} * movieScale(f) / 32000);
    struct Way {
      std::string what;
      Bytes file;
      bool says;
    } ways[] = {{"iTunSMPB (as Apple's)", f, true},
                {"edit list (as others')", retag(f, elst(2112, dur), ""), true},
                {"both", retag(f, elst(2112, dur), smpb(2112, 320, 16000)), true},
                {"neither", retag(f, "", ""), false}};
    for (const Way &w : ways) {
      const std::string p = tempFile("Größe 音.m4a");
      write(p, w.file);
      const Heard all = hear(p, 32000, true), kept = hear(p, 32000, false);
      MESSAGE(w.what << ": the decoder gives " << all.frames << " frames from " << all.info.firstFrame << ", the music "
                     << all.lag << " late; kept " << kept.frames << ", " << kept.lag << " late");
      CHECK(kept.rate == 32000);
      if (!w.says) continue;
      CHECK(kept.lag == 0);
      CHECK(kept.frames == 16000);
    }
  }

  TEST_CASE("AAC written by Windows itself, read back") {
    if (!haveDecoder()) return;
    const HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    const std::string path = tempFile("windows.m4a");
    const std::string e = encode(path, MFAudioFormat_AAC, 2);
    REQUIRE_MESSAGE(e.empty(), e);
    const auto t = winio::readMp4Trim(path);
    const Heard h = hear(path, kRate, false);
    MESSAGE("Windows' own file: " << h.frames << " frames, " << h.lag << " late; it says found " << t.found << ", skip "
                                  << t.skip << ", music " << t.valid << ", packets " << t.coded);
    CHECK(h.rate == kRate);
    CHECK(h.frames >= kFrames);  // it names no end: the last packet's filling stays
    CHECK(h.frames <= kFrames + 2048);
    if (SUCCEEDED(com)) CoUninitialize();
  }

  TEST_CASE("ALAC: every sample as it was") {
    if (!haveDecoder()) return;
    const HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    const std::string path = tempFile("lossless.m4a");
    const std::string e = encode(path, MFAudioFormat_ALAC, 1);
    if (!e.empty()) {
      MESSAGE("NOT TESTED: Windows here writes no ALAC (" << e << ")");
    } else {
      rig_decoded_audio a{};
      std::string err;
      REQUIRE_MESSAGE(winio::decodeFile(path.c_str(), &a, &err) == 0, err);
      CHECK(a.channels == 1);
      CHECK(a.frames >= kFrames);  // whole packets: the file names no end
      float worst = 0;
      for (std::size_t i = 0; i < std::min<std::uint64_t>(a.frames, kFrames); ++i)
        worst = std::max(worst, std::fabs(a.data[0][i] - music(i, 0)));
      CHECK(worst < 1e-4f);
      winio::freeDecoded(&a);
      // with an end named, as Apple's files have it, it stops there
      const Bytes f = read(path);
      write(path, retag(f, elst(0, static_cast<std::uint32_t>(std::uint64_t{44000} * movieScale(f) / kRate)), ""));
      REQUIRE_MESSAGE(winio::decodeFile(path.c_str(), &a, &err) == 0, err);
      MESSAGE("ALAC with an end at 44000: " << a.frames << " frames");
      CHECK(std::llabs(static_cast<long long>(a.frames) - 44000) <= 50);
      winio::freeDecoded(&a);
    }
    if (SUCCEEDED(com)) CoUninitialize();
  }

  struct Open {
    rig_stream_info i{};
    std::string err;
    explicit Open(const std::string &path) {
      i.struct_size = sizeof i;
      if (winio::streamOpen(path.c_str(), &i, &err) != 0) i.cookie = nullptr;
    }
    ~Open() {
      if (i.cookie) winio::streamClose(i.cookie);
    }
    std::vector<float> read(std::size_t n) {
      std::vector<float> l(n), r(n);
      std::size_t got = 0;
      while (got < n) {
        float *p[2] = {l.data() + got, r.data() + got};
        const auto k = winio::streamRead(i.cookie, p, static_cast<std::uint32_t>(std::min<std::size_t>(n - got, 777)));
        CHECK(k >= 0);
        if (k <= 0) break;
        got += static_cast<std::size_t>(k);
      }
      l.resize(got);
      return l;
    }
  };

  TEST_CASE("a recording in pieces: the frames of the whole file, from wherever it is asked") {
    if (!haveDecoder()) return;
    const HRESULT com = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    struct File {
      std::string what, path, failed;
    } files[] = {{"Apple's M4A", tempFile("apple.m4a"), ""},
                 {"AAC", tempFile("long.m4a"), encode(tempFile("long.m4a"), MFAudioFormat_AAC, 2, 8 * kRate)},
                 {"ALAC", tempFile("long alac.m4a"), encode(tempFile("long alac.m4a"), MFAudioFormat_ALAC, 2, 4 * kRate)},
                 {"MP3", tempFile("long.mp3"), encode(tempFile("long.mp3"), MFAudioFormat_MP3, 2, 8 * kRate)},
                 {"FLAC", tempFile("long.flac"), encode(tempFile("long.flac"), MFAudioFormat_FLAC, 2, 4 * kRate)}};
    write(files[0].path, base64(kAppleM4a));
    for (const File &f : files) {
      if (!f.failed.empty()) {
        MESSAGE("NOT TESTED: Windows here writes no " << f.what << " (" << f.failed << ")");
        continue;
      }
      rig_decoded_audio a{};
      std::string err;
      REQUIRE_MESSAGE(winio::decodeFile(f.path.c_str(), &a, &err) == 0, f.what << ": " << err);
      const std::vector<float> whole(a.data[0], a.data[0] + a.frames);
      const std::uint32_t ch = a.channels;
      winio::freeDecoded(&a);
      Open s(f.path);
      REQUIRE_MESSAGE(s.i.cookie, f.what << ": " << s.err);
      CHECK(s.i.channels == ch);
      const auto all = s.read(whole.size() + 5000);
      CHECK(s.read(100).empty());  // the end stays the end
      float worst = 0;
      for (std::size_t i = 0; i < std::min(all.size(), whole.size()); ++i) worst = std::max(worst, std::fabs(all[i] - whole[i]));
      MESSAGE(f.what << ": says " << s.i.frames << " frames at " << s.i.sample_rate << " Hz, gives " << all.size()
                     << ", the whole file " << whole.size() << ", worst difference " << worst);
      CHECK(all.size() == whole.size());
      CHECK(worst < 1e-5f);
      if (f.path.find("m4a") != std::string::npos) CHECK(s.i.frames == whole.size());
      worst = 0;
      const std::size_t n = whole.size();
      for (std::size_t at : {std::size_t{0}, n / 2, n / 2 + 1, n / 2 + 100, std::size_t{1}, n - 700, std::size_t{1023}, n / 3, n / 3 - 50,
                             n - 1, std::size_t{0}}) {
        REQUIRE(winio::streamSeek(s.i.cookie, at) == 0);
        const auto x = s.read(500);
        CHECK(x.size() == std::min<std::size_t>(500, n - at));
        for (std::size_t i = 0; i < x.size(); ++i) worst = std::max(worst, std::fabs(x[i] - whole[at + i]));
      }
      MESSAGE(f.what << ": worst difference after a seek " << worst);
      CHECK(worst < 1e-4f);
      CHECK(winio::streamSeek(s.i.cookie, n + 100000) == 0);
      CHECK(s.read(10).empty());
    }
    if (SUCCEEDED(com)) CoUninitialize();
  }

  TEST_CASE("the engine loops an M4A as it loops the same sound in a WAV, over its seam") {
    if (!haveDecoder()) return;
    rig_host h{};
    h.struct_size = sizeof h;
    WinIoOptions o;
    o.null_audio = o.null_midi = true;
    WinIo *io = win_io_create(o);
    win_io_fill_host(io, &h);
    const std::string m4a = tempFile("bed.m4a"), wav = tempFile("bed.wav");
    write(m4a, base64(kAppleM4a));
    rig_decoded_audio a{};
    std::string err;
    REQUIRE(winio::decodeFile(m4a.c_str(), &a, &err) == 0);
    const auto le = [](std::uint32_t v, int n) {
      Bytes s;
      for (int i = 0; i < n; ++i) s += static_cast<char>(v >> (8 * i));
      return s;
    };
    const auto bytes = static_cast<std::uint32_t>(a.frames * 4);
    write(wav, "RIFF" + le(36 + bytes, 4) + "WAVEfmt " + le(16, 4) + le(3, 2) + le(1, 2) + le(32000, 4) + le(128000, 4) + le(4, 2) +
                   le(32, 2) + "data" + le(bytes, 4) + Bytes(reinterpret_cast<const char *>(a.data[0]), bytes));
    winio::freeDecoded(&a);
    rig::sound::SoundSpec sm, sw;
    sm.path = m4a;
    sw.path = wav;
    sm.loop = sw.loop = true;
    sm.outRate = sw.outRate = 48000;
    rig::sound::SoundStream x, y;
    REQUIRE_MESSAGE(x.open(sm, &h, &err), err);
    REQUIRE_MESSAGE(y.open(sw, &h, &err), err);
    CHECK(x.periodSec() == y.periodSec());
    float worst = 0;
    for (int k = 0; k < 60; ++k) {  // over two seconds of a third of a second's loop
      std::vector<float> p(2 * 2048), q(2 * 2048);
      REQUIRE(x.fill(p.data(), 2048) == 2048);
      REQUIRE(y.fill(q.data(), 2048) == 2048);
      for (std::size_t i = 0; i < p.size(); ++i) worst = std::max(worst, std::fabs(p[i] - q[i]));
    }
    MESSAGE("worst difference over the loops " << worst);
    CHECK(worst < 1e-4f);
    CHECK_FALSE(x.failed());
    win_io_destroy(io);
  }

  TEST_CASE("not a sound file, an empty one, none: an error in words, never a crash") {
    std::string err;
    rig_decoded_audio a{};
    const std::string p = tempFile("bad.m4a");
    for (const Bytes &b : {Bytes(), Bytes("hello"), Bytes(5000, '\0'), box("ftyp", "M4A isom") + Bytes(3000, 'x')}) {
      write(p, b);
      err.clear();
      CHECK(winio::decodeFile(p.c_str(), &a, &err) != 0);
      CHECK_FALSE(err.empty());
    }
    CHECK(winio::decodeFile(tempFile("not there.m4a").c_str(), &a, &err) != 0);
    CHECK(winio::decodeFile("\xFF\xFE", &a, &err) != 0);
    CHECK(winio::decodeFile(nullptr, &a, &err) != 0);
    CHECK(a.data == nullptr);
    winio::freeDecoded(&a);
    write(p, Bytes(3000, 'x'));
    Open s(p);
    CHECK(s.i.cookie == nullptr);
    CHECK_FALSE(s.err.empty());
  }
#endif
}
