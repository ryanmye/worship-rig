#include <windows.h>
#include <objbase.h>
#include <mfapi.h>
#include <mfidl.h>
#include <mfreadwrite.h>

#include <algorithm>
#include <cstring>
#include <new>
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
    ok = startup && createType && createReader && SUCCEEDED(startup(MF_VERSION, MFSTARTUP_LITE));
  }
};
const Mf &mf() {
  static const Mf m;
  return m;
}

struct ComThread {
  bool ok = SUCCEEDED(CoInitializeEx(nullptr, COINIT_MULTITHREADED));
  ~ComThread() {
    if (ok) CoUninitialize();
  }
};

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

int decode(const char *path, rig_decoded_audio *out, std::string *err, DecodeInfo *info) {
  const auto fail = [&](const std::string &why) {
    *err = why;
    return -1;
  };
  if (!mf().ok) return fail("this Windows has no Media Foundation (install the Media Feature Pack)");
  const int wn = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, nullptr, 0);
  if (wn <= 1) return fail("the file name isn't UTF-8");
  std::vector<wchar_t> wide(static_cast<std::size_t>(wn));
  MultiByteToWideChar(CP_UTF8, 0, path, -1, wide.data(), wn);
  std::replace(wide.begin(), wide.end(), L'/', L'\\');

  constexpr DWORD kAudio = static_cast<DWORD>(MF_SOURCE_READER_FIRST_AUDIO_STREAM);
  Com<IMFSourceReader> r;
  HRESULT hr = mf().createReader(wide.data(), nullptr, &r.p);
  if (FAILED(hr) || !r) return fail("Windows can't read this file (" + hex(hr) + ")");
  r->SetStreamSelection(static_cast<DWORD>(MF_SOURCE_READER_ALL_STREAMS), FALSE);
  if (FAILED(r->SetStreamSelection(kAudio, TRUE))) return fail("there is no sound in it");
  // float first (the AAC decoder gives it), else integers (ALAC)
  hr = E_FAIL;
  for (const GUID &sub : {MFAudioFormat_Float, MFAudioFormat_PCM}) {
    Com<IMFMediaType> t;
    if (FAILED(mf().createType(&t.p))) return fail("out of memory");
    t->SetGUID(MF_MT_MAJOR_TYPE, MFMediaType_Audio);
    t->SetGUID(MF_MT_SUBTYPE, sub);
    hr = r->SetCurrentMediaType(kAudio, nullptr, t.p);
    if (SUCCEEDED(hr)) break;
  }
  if (FAILED(hr)) return fail("Windows has no decoder for it (" + hex(hr) + ")");
  Format f;
  if (!currentFormat(r.p, &f)) return fail("its decoder gives a format the rig doesn't take");

  const Mp4Trim trim = readMp4Trim(path);
  const Format first = f;
  const UINT32 keepCh = std::min<UINT32>(f.channels, 2);
  auto planes = std::make_unique<Planes>();
  if (trim.coded && trim.coded < (std::uint64_t{1} << 32))
    for (UINT32 c = 0; c < keepCh; ++c) planes->ch[c].reserve(static_cast<std::size_t>(trim.coded) + 4096);
  for (;;) {
    DWORD flags = 0;
    LONGLONG time = 0;  // 100 ns
    Com<IMFSample> s;
    hr = r->ReadSample(kAudio, 0, nullptr, &flags, &time, &s.p);
    if (FAILED(hr) || (flags & MF_SOURCE_READERF_ERROR)) {
      // the Mac keeps what it could read of a damaged file as well
      if (planes->ch[0].empty()) return fail("it can't be decoded (" + hex(hr) + ")");
      break;
    }
    if (flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED) {
      if (!currentFormat(r.p, &f)) return fail("its format changes to one the rig doesn't take");
      if ((f.rate != first.rate || f.channels != first.channels) && !planes->ch[0].empty())
        return fail("its format changes in the middle");
    }
    if (s) {
      Com<IMFMediaBuffer> b;
      BYTE *p = nullptr;
      DWORD n = 0;
      if (SUCCEEDED(s->ConvertToContiguousBuffer(&b.p)) && b && SUCCEEDED(b->Lock(&p, nullptr, &n))) {
        if (info && planes->ch[0].empty()) info->firstSec = static_cast<double>(time) / 1e7;
        const std::size_t sample = f.bits / 8, frame = sample * f.channels, frames = n / frame;
        for (UINT32 c = 0; c < std::min<UINT32>(keepCh, f.channels); ++c) {
          std::vector<float> &v = planes->ch[c];
          const std::size_t at = v.size();
          v.resize(at + frames);
          for (std::size_t i = 0; i < frames; ++i) v[at + i] = sampleAt(p + i * frame + c * sample, f);
        }
        b->Unlock();
      }
    }
    if (flags & MF_SOURCE_READERF_ENDOFSTREAM) break;
  }
  const std::uint64_t got = planes->ch[0].size();
  if (!got) return fail("there is no sound in it");
  const Keep k = info && info->keepAll ? Keep{0, got} : keepOf(trim, got, f.rate);
  if (info) info->got = got;
  for (UINT32 c = 0; c < keepCh; ++c) planes->data[c] = planes->ch[c].data() + k.first;
  out->struct_size = sizeof *out;
  out->sample_rate = f.rate;
  out->channels = keepCh;
  out->frames = k.count;
  out->data = planes->data;
  out->host_cookie = planes.release();
  return 0;
}

}  // namespace

int decodeFile(const char *path, rig_decoded_audio *out, std::string *err, DecodeInfo *info) {
  if (!path || !*path || !out) return -1;
  const ComThread com;
  try {
    return decode(path, out, err, info);
  } catch (const std::bad_alloc &) {
    *err = "it is too long for the memory there is";
  } catch (const std::exception &e) {
    *err = e.what();
  }
  return -1;
}

void freeDecoded(rig_decoded_audio *a) {
  if (!a || !a->host_cookie) return;
  delete static_cast<Planes *>(a->host_cookie);
  a->host_cookie = nullptr;
  a->data = nullptr;
}

bool decoderThere() {
  const ComThread com;
  return mf().ok;
}

}  // namespace winio
