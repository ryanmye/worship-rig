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
  std::string encode(const std::string &path, const GUID &codec, UINT32 channels) {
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
    for (std::uint32_t at = 0; at < kFrames; at += 4410) {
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
  Bytes base64(const char *s) {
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
      const char *what;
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
      MESSAGE(w.what << ": the decoder gives " << all.frames << " frames from " << all.info.firstSec * 1000 << " ms, the music "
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
  }
#endif
}
