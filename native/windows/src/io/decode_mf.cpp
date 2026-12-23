#include <windows.h>
#include <objbase.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>
#include <propidl.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <memory>
#include <new>
#include <string_view>
#include <vector>

#include "decode_mf.h"
#include "mp4_trim.h"

namespace winio {
namespace {

template <class T>
struct Com {
  T *p = nullptr;
  Com() = default;
  Com(const Com &) = delete;
  Com &operator=(const Com &) = delete;
  ~Com() { reset(); }
  void reset() {
    if (p) p->Release();
    p = nullptr;
  }
  T *operator->() const { return p; }
  explicit operator bool() const { return p != nullptr; }
};

/** Loaded by hand: a Windows "N" has no Media Foundation, and the app must start there all the same. */
struct Mf {
  decltype(&::MFCreateMediaType) createType = nullptr;
  decltype(&::MFCreateSourceReaderFromURL) createReader = nullptr;
  bool ok = false;
  Mf() {
    const HMODULE plat = LoadLibraryExW(L"mfplat.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    const HMODULE rw = LoadLibraryExW(L"mfreadwrite.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!plat || !rw) return;
    const auto get = [](HMODULE m, const char *n) { return reinterpret_cast<void *>(GetProcAddress(m, n)); };
    const auto startup = reinterpret_cast<decltype(&::MFStartup)>(get(plat, "MFStartup"));
    createType = reinterpret_cast<decltype(createType)>(get(plat, "MFCreateMediaType"));
    createReader = reinterpret_cast<decltype(createReader)>(get(rw, "MFCreateSourceReaderFromURL"));
    // Media Foundation's objects are used from whichever thread the engine works on. This keeps COM's multithreaded
    // apartment there for all of them, for as long as the app runs, without each thread having to ask.
    CO_MTA_USAGE_COOKIE cookie{};
    CoIncrementMTAUsage(&cookie);
    ok = startup && createType && createReader && SUCCEEDED(startup(MF_VERSION, MFSTARTUP_LITE));
  }
};
const Mf &mf() {
  static const Mf m;
  return m;
}

struct Planes {
  std::vector<float> ch[2];
  float *data[2] = {};
};

struct Format {
  UINT32 channels = 0, rate = 0, bits = 0;
  bool isFloat = false;
};

bool currentFormat(IMFSourceReader *r, Format *f) {
  Com<IMFMediaType> t;
  if (FAILED(r->GetCurrentMediaType(static_cast<DWORD>(MF_SOURCE_READER_FIRST_AUDIO_STREAM), &t.p)) || !t) return false;
  GUID sub{};
  if (FAILED(t->GetGUID(MF_MT_SUBTYPE, &sub))) return false;
  f->isFloat = IsEqualGUID(sub, MFAudioFormat_Float);
  if (!f->isFloat && !IsEqualGUID(sub, MFAudioFormat_PCM)) return false;
  t->GetUINT32(MF_MT_AUDIO_NUM_CHANNELS, &f->channels);
  t->GetUINT32(MF_MT_AUDIO_SAMPLES_PER_SECOND, &f->rate);
  t->GetUINT32(MF_MT_AUDIO_BITS_PER_SAMPLE, &f->bits);
  return f->channels >= 1 && f->channels <= 64 && f->rate >= 8000 && f->rate <= 384000 &&
         (f->bits == 32 || (!f->isFloat && (f->bits == 16 || f->bits == 24)));
}

float sampleAt(const BYTE *p, const Format &f) {
  if (f.isFloat) {
    float v;
    std::memcpy(&v, p, sizeof v);
    return v;
  }
  std::uint32_t u = 0;  // left-justified, so that the sign is where it belongs
  for (UINT32 i = 0; i < f.bits / 8; ++i) u |= std::uint32_t{p[i]} << (32 - f.bits + 8 * i);
  return static_cast<float>(static_cast<double>(static_cast<std::int32_t>(u)) / 2147483648.0);
}

std::string hex(HRESULT hr) {
  char b[24];
  std::snprintf(b, sizeof b, "0x%08lX", static_cast<unsigned long>(hr));
  return b;
}

/** An open file, its sound as float planes piece by piece, in the decoder's own pieces. */
class PcmSource {
 public:
  static constexpr DWORD kAudio = static_cast<DWORD>(MF_SOURCE_READER_FIRST_AUDIO_STREAM);

  bool open(const char *path, std::string *err) {
    const auto fail = [&](const std::string &why) {
      *err = why;
      return false;
    };
    if (!mf().ok) return fail("this Windows has no Media Foundation (install the Media Feature Pack)");
    const int wn = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, nullptr, 0);
    if (wn <= 1) return fail("the file name isn't UTF-8");
    std::vector<wchar_t> wide(static_cast<std::size_t>(wn));
    MultiByteToWideChar(CP_UTF8, 0, path, -1, wide.data(), wn);
    std::replace(wide.begin(), wide.end(), L'/', L'\\');
    HRESULT hr = mf().createReader(wide.data(), nullptr, &r_.p);
    if (FAILED(hr) || !r_) return fail("Windows can't read this file (" + hex(hr) + ")");
    r_->SetStreamSelection(static_cast<DWORD>(MF_SOURCE_READER_ALL_STREAMS), FALSE);
    if (FAILED(r_->SetStreamSelection(kAudio, TRUE))) return fail("there is no sound in it");
    // float first (the AAC decoder gives it), else integers (ALAC)
    hr = E_FAIL;
    for (const GUID &sub : {MFAudioFormat_Float, MFAudioFormat_PCM}) {
      Com<IMFMediaType> t;
      if (FAILED(mf().createType(&t.p))) return fail("out of memory");
      t->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
      t->SetGUID(MF_MT_SUBTYPE, sub);
      hr = r_->SetCurrentMediaType(kAudio, nullptr, t.p);
      if (SUCCEEDED(hr)) break;
    }
    if (FAILED(hr)) return fail("Windows has no decoder for it (" + hex(hr) + ")");
    if (!currentFormat(r_.p, &f_)) return fail("its decoder gives a format the rig doesn't take");
    first_ = f_;
    return true;
  }

  const Format &format() const { return first_; }

  /** Its length by its header, in frames; 0 = not known. */
  std::uint64_t headerFrames() {
    PROPVARIANT v;
    PropVariantInit(&v);
    std::uint64_t t = 0;  // 100 ns
    if (SUCCEEDED(r_->GetPresentationAttribute(static_cast<DWORD>(MF_SOURCE_READER_MEDIASOURCE), MF_PD_DURATION, &v)) &&
        v.vt == VT_UI8)
      t = v.uhVal.QuadPart;
    PropVariantClear(&v);
    return static_cast<std::uint64_t>(std::llround(static_cast<double>(t) * first_.rate / 1e7));
  }

  /** Appends the next piece to `to` (`ch` planes; more in the file are left out) and gives its time by the file. */
  enum class Got { kFrames, kEnd, kError };
  Got next(std::vector<float> *to, UINT32 ch, std::int64_t *atFrame, std::string *err) {
    while (!end_) {
      DWORD flags = 0;
      LONGLONG time = 0;  // 100 ns
      Com<IMFSample> s;
      const HRESULT hr = r_->ReadSample(kAudio, 0, nullptr, &flags, &time, &s.p);
      if (FAILED(hr) || (flags & MF_SOURCE_READERF_ERROR)) {
        *err = "it can't be decoded (" + hex(hr) + ")";
        return Got::kError;
      }
      if (flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED) {
        if (!currentFormat(r_.p, &f_)) {
          *err = "its format changes to one the rig doesn't take";
          return Got::kError;
        }
        if (f_.rate != first_.rate || f_.channels != first_.channels) {
          if (given_) {
            *err = "its format changes in the middle";
            return Got::kError;
          }
          first_ = f_;  // HE-AAC: the decoder knows its real rate with the first packet
        }
      }
      if (flags & MF_SOURCE_READERF_ENDOFSTREAM) end_ = true;
      if (!s) continue;
      Com<IMFMediaBuffer> b;
      BYTE *p = nullptr;
      DWORD n = 0;
      if (FAILED(s->ConvertToContiguousBuffer(&b.p)) || !b || FAILED(b->Lock(&p, nullptr, &n))) continue;
      const std::size_t sample = f_.bits / 8, frame = sample * f_.channels, frames = n / frame;
      for (UINT32 c = 0; c < std::min<UINT32>(ch, f_.channels); ++c) {
        std::vector<float> &v = to[c];
        const std::size_t at = v.size();
        v.resize(at + frames);
        for (std::size_t i = 0; i < frames; ++i) v[at + i] = sampleAt(p + i * frame + c * sample, f_);
      }
      b->Unlock();
      if (!frames) continue;
      given_ = true;
      if (atFrame) *atFrame = std::llround(static_cast<double>(time) * first_.rate / 1e7);
      return Got::kFrames;
    }
    return Got::kEnd;
  }

  /** The next piece begins at `frame` or before it (at a packet). */
  bool seek(std::uint64_t frame) {
    PROPVARIANT v;
    PropVariantInit(&v);
    v.vt = VT_I8;
    v.hVal.QuadPart = static_cast<LONGLONG>(static_cast<double>(frame) * 1e7 / first_.rate);
    end_ = false;
    return SUCCEEDED(r_->SetCurrentPosition(GUID_NULL, v));
  }

 private:
  Com<IMFSourceReader> r_;
  Format f_, first_;
  bool end_ = false, given_ = false;
};

int decode(const char *path, rig_decoded_audio *out, std::string *err, DecodeInfo *info) {
  PcmSource src;
  if (!src.open(path, err)) return -1;
  const Mp4Trim trim = readMp4Trim(path);
  auto planes = std::make_unique<Planes>();
  const UINT32 keepCh = std::min<UINT32>(src.format().channels, 2);
  if (trim.coded && trim.coded < (std::uint64_t{1} << 32))
    for (UINT32 c = 0; c < keepCh; ++c) planes->ch[c].reserve(static_cast<std::size_t>(trim.coded) + 4096);
  std::int64_t at = 0;
  for (;;) {
    const bool begins = planes->ch[0].empty();
    const auto g = src.next(planes->ch, keepCh, &at, err);
    if (g == PcmSource::Got::kError && begins) return -1;
    if (g != PcmSource::Got::kFrames) break;  // the Mac keeps what it could read of a damaged file as well
    if (begins && info) info->firstFrame = at;
  }
  const std::uint64_t got = planes->ch[0].size();
  if (!got) {
    *err = "there is no sound in it";
    return -1;
  }
  const double rate = src.format().rate;
  const Keep k = info && info->keepAll ? Keep{0, got} : keepOf(trim, got, rate);
  if (info) info->got = got;
  for (UINT32 c = 0; c < keepCh; ++c) planes->data[c] = planes->ch[c].data() + k.first;
  out->struct_size = sizeof *out;
  out->sample_rate = rate;
  out->channels = keepCh;
  out->frames = k.count;
  out->data = planes->data;
  out->host_cookie = planes.release();
  return 0;
}

/**
 * A file read in pieces (rig_host.stream_*). Frame 0 is the music's first, as decodeFile gives it. A seek is exact:
 * in an MP4, whose table names every packet, it begins some packets early (AAC needs the ones before) and throws away
 * up to the frame; elsewhere (MP3 with a rate that changes, FLAC, .aac) Windows guesses where a time is, so the file is
 * read again from its start: a loop's seam is near it.
 */
class Stream {
 public:
  bool open(const char *path, std::string *err) {
    if (!src_.open(path, err)) return false;
    const Mp4Trim t = readMp4Trim(path);
    // the first piece now: an HE-AAC file only then tells its real rate, and a file that can't be decoded shows it
    ch_ = std::min<UINT32>(src_.format().channels, 2);
    const auto g = src_.next(pend_, 2, nullptr, err);
    if (g == PcmSource::Got::kError) return false;
    if (g == PcmSource::Got::kEnd) {
      *err = "there is no sound in it";
      return false;
    }
    channels = src_.format().channels;
    ch_ = std::min<UINT32>(channels, 2);
    rate = src_.format().rate;
    const auto here = [&](std::uint64_t f) {
      return static_cast<std::uint64_t>(std::llround(static_cast<double>(f) * rate / (t.rate > 0 ? t.rate : rate)));
    };
    exact_ = t.coded > 0;
    skip_ = t.found ? here(t.skip) : 0;
    frames = t.found ? here(t.valid) : t.coded ? here(t.coded) : src_.headerFrames();
    raw_ = pend_[0].size();
    return seek(0);
  }

  std::int64_t read(float *const *out, std::uint32_t n) {
    std::uint32_t done = 0;
    while (done < n) {
      if (exact_ && frames && at_ >= frames) break;  // the filling after the music
      if (pendAt_ >= pend_[0].size()) {
        const int g = more();
        if (g < 0) return done ? static_cast<std::int64_t>(done) : -1;
        if (!g) break;
        continue;
      }
      std::size_t k = std::min<std::size_t>(n - done, pend_[0].size() - pendAt_);
      if (exact_ && frames) k = static_cast<std::size_t>(std::min<std::uint64_t>(k, frames - at_));
      for (UINT32 c = 0; c < ch_; ++c) std::memcpy(out[c] + done, pend_[c].data() + pendAt_, k * sizeof(float));
      pendAt_ += k;
      at_ += k;
      done += static_cast<std::uint32_t>(k);
    }
    return done;
  }

  bool seek(std::uint64_t frame) {
    const std::uint64_t want = frame + skip_;  // counted from the first packet
    const std::uint64_t have = raw_ - pend_[0].size();
    at_ = frame;
    if (want >= have && want <= raw_) {  // inside the piece at hand
      pendAt_ = static_cast<std::size_t>(want - have);
      return true;
    }
    if (!exact_ && want > raw_) return forward(want);
    const std::uint64_t from = exact_ && want > kBefore ? want - kBefore : 0;
    if (jump(from) && raw_ - pend_[0].size() <= want) return forward(want);
    return jump(0) && forward(want);  // it landed too late: the long way
  }

  double rate = 0;
  std::uint32_t channels = 0;  // of the file
  std::uint64_t frames = 0;

 private:
  static constexpr std::uint64_t kBefore = 8192;  // four packets of HE-AAC, eight of AAC

  /** The next piece into pend_: 1, 0 at the end, -1. */
  int more() {
    for (auto &p : pend_) p.clear();
    pendAt_ = 0;
    std::string err;
    switch (src_.next(pend_, ch_, nullptr, &err)) {
      case PcmSource::Got::kFrames:
        raw_ += pend_[0].size();
        return 1;
      case PcmSource::Got::kEnd:
        return 0;
      default:
        return -1;
    }
  }
  bool jump(std::uint64_t from) {
    for (auto &p : pend_) p.clear();
    pendAt_ = 0;
    std::string err;
    std::int64_t at = 0;
    if (!src_.seek(from) || src_.next(pend_, ch_, &at, &err) != PcmSource::Got::kFrames) return false;
    if (!from) at = 0;
    raw_ = static_cast<std::uint64_t>(std::max<std::int64_t>(at, 0)) + pend_[0].size();
    return true;
  }
  bool forward(std::uint64_t want) {
    while (raw_ < want) {
      const int g = more();
      if (g < 0) return false;
      if (!g) break;  // past the end: the next read says so
    }
    const std::uint64_t have = raw_ - pend_[0].size();
    pendAt_ = static_cast<std::size_t>(std::min<std::uint64_t>(want > have ? want - have : 0, pend_[0].size()));
    return true;
  }

  PcmSource src_;
  std::vector<float> pend_[2];
  std::size_t pendAt_ = 0;
  std::uint64_t raw_ = 0;  // frames from the first packet to the end of pend_
  std::uint64_t at_ = 0;   // the next frame read() gives, of the music
  std::uint64_t skip_ = 0;
  UINT32 ch_ = 1;
  bool exact_ = false;
};

template <class T, class F>
T guarded(T bad, std::string *err, F f) {
  try {
    return f();
  } catch (const std::bad_alloc &) {
    *err = "there isn't enough memory for it";
  } catch (const std::exception &e) {
    *err = e.what();
  }
  return bad;
}

}  // namespace

int decodeFile(const char *path, rig_decoded_audio *out, std::string *err, DecodeInfo *info) {
  if (!path || !*path || !out) return -1;
  return guarded(-1, err, [&] { return decode(path, out, err, info); });
}

void freeDecoded(rig_decoded_audio *a) {
  if (!a || !a->host_cookie) return;
  delete static_cast<Planes *>(a->host_cookie);
  a->host_cookie = nullptr;
  a->data = nullptr;
}

bool decoderThere() { return mf().ok; }

int streamOpen(const char *path, rig_stream_info *out, std::string *err) {
  if (!path || !*path || !out) return -1;
  const std::string_view p(path);
  if (p.size() > 4 && (p.substr(p.size() - 4) == ".wav" || p.substr(p.size() - 4) == ".WAV")) {
    *err = "the engine reads WAV itself";
    return -1;
  }
  return guarded(-1, err, [&] {
    auto s = std::make_unique<Stream>();
    if (!s->open(path, err)) return -1;
    out->channels = s->channels;
    out->sample_rate = s->rate;
    out->frames = s->frames;
    if (s->channels > 2) {
      *err = "it has " + std::to_string(s->channels) + " channels (only mono and stereo files can be used)";
      return -1;
    }
    out->cookie = s.release();
    return 0;
  });
}
std::int64_t streamRead(void *cookie, float *const *out, std::uint32_t frames) {
  std::string err;
  return guarded(std::int64_t{-1}, &err, [&] { return static_cast<Stream *>(cookie)->read(out, frames); });
}
int streamSeek(void *cookie, std::uint64_t frame) {
  std::string err;
  return guarded(-1, &err, [&] { return static_cast<Stream *>(cookie)->seek(frame) ? 0 : -1; });
}
void streamClose(void *cookie) { delete static_cast<Stream *>(cookie); }

}  // namespace winio
