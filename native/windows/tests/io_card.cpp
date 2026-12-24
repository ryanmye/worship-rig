// Windows' real sound system with a (virtual) sound card: ci/sound.ps1 puts one into the build machine and sets
// RIG_CARD. Without it these say NOT TESTED. What is played is recorded back from Windows'
// mixer (loopback), so the tests hear what a player would.
#ifdef _WIN32
#include <windows.h>
#include <objbase.h>
#include <propidl.h>
#include <audioclient.h>
#include <mmdeviceapi.h>

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <vector>

#include "io_util.h"

namespace {

constexpr GUID kEnumClass = {0xBCDE0395, 0xE52F, 0x467C, {0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E}};
constexpr GUID kEnum = {0xA95664D2, 0x9614, 0x4F35, {0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6}};
constexpr GUID kClient = {0x1CB9AD4C, 0xDBFA, 0x4C32, {0xB1, 0x78, 0xC2, 0xF5, 0x68, 0xA7, 0x03, 0xB2}};
constexpr GUID kCapture = {0xC8ADBD64, 0xE71E, 0x48A0, {0xA4, 0xDE, 0x18, 0x5C, 0x39, 0x5C, 0xD3, 0x17}};
// what Windows' own sound settings use, undocumented; only these tests do
constexpr GUID kPolicyClass = {0x870AF99C, 0x171D, 0x4F9E, {0xAF, 0x0D, 0xE6, 0x3D, 0xF4, 0x0C, 0x2B, 0xC9}};
constexpr GUID kPolicy = {0xF8679F50, 0x850A, 0x41CF, {0x9C, 0x72, 0x43, 0x0F, 0x29, 0x02, 0x90, 0xC8}};
struct IPolicy : IUnknown {
  virtual HRESULT STDMETHODCALLTYPE GetMixFormat(PCWSTR, WAVEFORMATEX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetDeviceFormat(PCWSTR, INT, WAVEFORMATEX **) = 0;
  virtual HRESULT STDMETHODCALLTYPE ResetDeviceFormat(PCWSTR) = 0;
  virtual HRESULT STDMETHODCALLTYPE SetDeviceFormat(PCWSTR, WAVEFORMATEX *, WAVEFORMATEX *) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetProcessingPeriod(PCWSTR, INT, INT64 *, INT64 *) = 0;
  virtual HRESULT STDMETHODCALLTYPE SetProcessingPeriod(PCWSTR, INT64 *) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetShareMode(PCWSTR, void *) = 0;
  virtual HRESULT STDMETHODCALLTYPE SetShareMode(PCWSTR, void *) = 0;
  virtual HRESULT STDMETHODCALLTYPE GetPropertyValue(PCWSTR, const PROPERTYKEY &, PROPVARIANT *) = 0;
  virtual HRESULT STDMETHODCALLTYPE SetPropertyValue(PCWSTR, const PROPERTYKEY &, PROPVARIANT *) = 0;
  virtual HRESULT STDMETHODCALLTYPE SetDefaultEndpoint(PCWSTR, ERole) = 0;
  virtual HRESULT STDMETHODCALLTYPE SetEndpointVisibility(PCWSTR, INT) = 0;
};

std::wstring wide(const std::string &s) { return {s.begin(), s.end()}; }  // ids are plain letters

struct ComHere {
  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  ~ComHere() {
    if (SUCCEEDED(hr)) CoUninitialize();
  }
};

/** Records what Windows' mixer sends to an output, one channel. */
class Loopback {
 public:
  explicit Loopback(const std::string &id) {
    th_ = std::thread([this, id] { run(wide(id)); });
    eventually([this] { return state_ != 0; });
  }
  ~Loopback() { stop(); }
  void stop() {
    quit_ = true;
    if (th_.joinable()) th_.join();
  }
  bool ok() const { return state_ == 1; }
  double rate = 0;
  std::vector<float> samples() {
    std::lock_guard<std::mutex> lk(mu_);
    return x_;
  }
  void clear() {
    std::lock_guard<std::mutex> lk(mu_);
    x_.clear();
    gaps = 0;
  }
  std::atomic<int> gaps{0};

 private:
  void run(const std::wstring &id) {
    const ComHere com;
    IMMDeviceEnumerator *en = nullptr;
    IMMDevice *dev = nullptr;
    IAudioClient *client = nullptr;
    IAudioCaptureClient *cap = nullptr;
    WAVEFORMATEX *f = nullptr;
    const bool up = SUCCEEDED(CoCreateInstance(kEnumClass, nullptr, CLSCTX_ALL, kEnum, reinterpret_cast<void **>(&en))) &&
                    SUCCEEDED(en->GetDevice(id.c_str(), &dev)) &&
                    SUCCEEDED(dev->Activate(kClient, CLSCTX_ALL, nullptr, reinterpret_cast<void **>(&client))) &&
                    SUCCEEDED(client->GetMixFormat(&f)) &&
                    SUCCEEDED(client->Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_LOOPBACK, 10000000, 0, f, nullptr)) &&
                    SUCCEEDED(client->GetService(kCapture, reinterpret_cast<void **>(&cap))) && SUCCEEDED(client->Start());
    if (up) {
      rate = f->nSamplesPerSec;
      const std::size_t ch = f->nChannels;  // the mixer's format is always float
      state_ = 1;
      while (!quit_) {
        UINT32 n = 0;
        DWORD flags = 0;
        BYTE *p = nullptr;
        const HRESULT hr = cap->GetBuffer(&p, &n, &flags, nullptr, nullptr);
        if (FAILED(hr)) break;
        if (hr == AUDCLNT_S_BUFFER_EMPTY || !n) {
          Sleep(2);
          continue;
        }
        {
          std::lock_guard<std::mutex> lk(mu_);
          if (!x_.empty() && (flags & AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY)) ++gaps;
          const auto *s = reinterpret_cast<const float *>(p);
          for (UINT32 i = 0; i < n; ++i) x_.push_back(flags & AUDCLNT_BUFFERFLAGS_SILENT ? 0.0f : s[i * ch]);
        }
        cap->ReleaseBuffer(n);
      }
      client->Stop();
    } else {
      state_ = 2;
    }
    CoTaskMemFree(f);
    for (IUnknown *u : {static_cast<IUnknown *>(cap), static_cast<IUnknown *>(client), static_cast<IUnknown *>(dev),
                        static_cast<IUnknown *>(en)})
      if (u) u->Release();
  }
  std::thread th_;
  std::atomic<bool> quit_{false};
  std::atomic<int> state_{0};
  std::mutex mu_;
  std::vector<float> x_;
};

struct Tone {
  float peak = 0;
  double hz = 0;         // from the zero crossings
  int holes = 0;         // stretches of over 1 ms without sound inside it
};
Tone listenTo(const std::vector<float> &x, double rate) {
  Tone t;
  std::size_t first = 0, last = 0, n = 0, quiet = 0;
  const auto hole = static_cast<std::size_t>(rate / 1000) + 1;
  for (float v : x) t.peak = std::max(t.peak, std::fabs(v));
  bool begun = false;
  for (std::size_t i = 1; i < x.size(); ++i) {
    if (std::fabs(x[i]) > t.peak * 1e-3f) {
      if (begun && quiet > hole) ++t.holes;
      begun = true;
      quiet = 0;
    } else {
      ++quiet;
    }
    if (begun && x[i - 1] < 0 && x[i] >= 0) {
      if (!n++) first = i;
      last = i;
    }
  }
  if (n > 1) t.hz = static_cast<double>(n - 1) * rate / static_cast<double>(last - first);
  return t;
}

/** The app's sound with a held A (440 Hz). */
struct Playing : Rig {
  Playing() : Rig(win_io_create(options(&log))) {}
  void begin(int frames) {
    start(",\"bufferFrames\":" + std::to_string(frames));
    REQUIRE(events.waitFor("\"state\":\"running\"", 10000));
    post(R"({"v":1,"op":"prepare","id":3,"patch":{"slots":[{"instrument":{"type":"test","id":"sine"},)"
         R"("gain":1,"params":{"attack":0.002,"release":0.05}},null,null,null]}})");
    REQUIRE(events.waitFor("\"token\":1"));
    post(R"({"v":1,"op":"commit","id":4,"token":1})");
    REQUIRE(events.waitFor("\"committed\":true"));
    post(R"({"v":1,"op":"play","e":"on","n":69,"vel":100,"id":5})");
    REQUIRE(events.waitFor("\"re\":5"));
  }
  std::string field(const std::string &key) {  // of the diagnostics
    const std::string d = win_io_diag(io), k = "\"" + key + "\":";
    std::size_t i = d.find(k);
    if (i == std::string::npos) return {};
    i += k.size();
    const bool str = d[i] == '"';
    const std::size_t e = str ? d.find('"', i + 1) : d.find_first_of(",}", i);
    return str ? d.substr(i + 1, e - i - 1) : d.substr(i, e - i);
  }
  bool running() { return field("running") == "true"; }
};

struct Policy {
  IPolicy *p = nullptr;
  Policy() { CoCreateInstance(kPolicyClass, nullptr, CLSCTX_ALL, kPolicy, reinterpret_cast<void **>(&p)); }
  ~Policy() {
    if (p) p->Release();
  }
};

std::vector<winio::OutputInfo> outputs() {
  auto d = winio::makeWasapiDriver(nullptr);
  d->init([] {});
  auto l = d->list();
  d->uninit();
  return l;
}

bool card() {
  const char *c = std::getenv("RIG_CARD");
  if (c && *c) return true;
  MESSAGE("NOT TESTED: no sound card in this machine (RIG_CARD)");
  return false;
}

/** Plays on and is heard: 440 Hz, whatever just happened. */
void checkHeard(Playing &r, const std::string &when) {
  Tone t;
  bool missed = false;
  // A gap is ours when the rendering took longer than the device holds, the engine's when it gave zeros: never allowed. A
  // callback that Windows woke too late is `late` without a long rendering (this shared machine was elsewhere: once in run
  // 51543593302), and a hole with neither is the mixer's, the driver's or the recorder's (once in run 51462749696). Those
  // are said and heard again once; two in a row fail whoever's they are.
  for (int take = 1; take <= 2; ++take) {
    const std::string late = r.field("late"), silent = r.field("wentSilent");
    Loopback l(r.field("id"));
    REQUIRE_MESSAGE(l.ok(), when << ": the mixer can't be recorded");
    std::this_thread::sleep_for(std::chrono::milliseconds(1000));
    l.stop();
    t = listenTo(l.samples(), l.rate);
    MESSAGE(when << ": " << r.field("device") << ", heard " << l.samples().size() << " samples at " << l.rate << " Hz, loudest "
                 << t.peak << ", " << t.hz << " Hz, holes " << t.holes << "; our late callbacks " << late << " -> "
                 << r.field("late") << ", the engine's silences " << silent << " -> " << r.field("wentSilent") << ", longest rendering " << r.field("longestMs") << " ms, gaps the recorder reports " << l.gaps.load());
    CHECK_MESSAGE(std::atof(r.field("longestMs").c_str()) < std::atof(r.field("deviceBuffer").c_str()) / std::atof(r.field("rate").c_str()) * 1000,
                  "the rendering took longer than the device holds");
    CHECK_MESSAGE(r.field("wentSilent") == silent, "the engine gave silence under a held note");
    missed = r.field("late") != late;
    if (!t.holes && !missed) break;
    if (take == 1) MESSAGE((missed ? "Windows woke the sound too late" : "a hole that isn't from our callback") << "; once more");
  }
  CHECK_MESSAGE(!missed, "the callback came late twice in a row");
  CHECK(t.holes == 0);
  CHECK(t.peak > 0.01f);
  CHECK(std::fabs(t.hz - 440) < 1.5);
}

}  // namespace

TEST_SUITE("io-card") {
  TEST_CASE("each buffer size: what is granted, and the note is heard at its pitch") {
    if (!card()) return;
    const ComHere com;
    const auto l = outputs();
    REQUIRE_FALSE(l.empty());
    for (const auto &o : l) MESSAGE(o.name << ": " << o.channels << " outputs, " << o.rate << " Hz" << std::string(o.isDefault ? ", default" : ""));
    for (int frames : {64, 128, 256, 512}) {
      Playing r;
      r.begin(frames);
      MESSAGE("asked " << frames << ": granted " << r.field("granted") << ", the device holds " << r.field("deviceBuffer") << ", "
                       << r.field("latencyMs") << " ms, " << r.field("mode"));
      CHECK(std::atoi(r.field("granted").c_str()) >= 32);
      checkHeard(r, "playing");
      r.host.audio_stop(r.host.user);
    }
  }

  TEST_CASE("the rate is changed in Windows' settings while a note sounds") {
    if (!card()) return;
    const ComHere com;
    Playing r;
    r.begin(128);
    Policy pol;
    REQUIRE(pol.p);
    const std::wstring id = wide(r.field("id"));
    WAVEFORMATEX *f = nullptr;
    REQUIRE(SUCCEEDED(pol.p->GetDeviceFormat(id.c_str(), 0, &f)));
    const DWORD was = f->nSamplesPerSec, now = was == 44100 ? 48000 : 44100;
    const auto set = [&](DWORD rate) {
      f->nSamplesPerSec = rate;
      f->nAvgBytesPerSec = rate * f->nBlockAlign;
      WAVEFORMATEXTENSIBLE mix{};
      mix.Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE;
      mix.Format.nChannels = f->nChannels;
      mix.Format.nSamplesPerSec = rate;
      mix.Format.wBitsPerSample = 32;
      mix.Format.nBlockAlign = static_cast<WORD>(4 * f->nChannels);
      mix.Format.nAvgBytesPerSec = rate * mix.Format.nBlockAlign;
      mix.Format.cbSize = 22;
      mix.Samples.wValidBitsPerSample = 32;
      mix.dwChannelMask = f->nChannels == 2 ? 3 : 0;
      mix.SubFormat = {0x00000003, 0x0000, 0x0010, {0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71}};  // float
      return pol.p->SetDeviceFormat(id.c_str(), f, &mix.Format);
    };
    r.events.clear();
    const HRESULT hr = set(now);
    REQUIRE_MESSAGE(SUCCEEDED(hr), "SetDeviceFormat 0x" << std::hex << static_cast<unsigned long>(hr));
    CHECK(r.events.waitFor("\"sampleRate\":" + std::to_string(now), 10000));
    CHECK(eventually([&] { return r.running(); }));
    // the test tone keeps the step it began with, so the held one is off by the two rates (the real instruments aren't)
    const auto again = [&] {
      r.post(R"({"v":1,"op":"play","e":"off","n":69,"id":6})");
      std::this_thread::sleep_for(std::chrono::milliseconds(400));
      r.post(R"({"v":1,"op":"play","e":"on","n":69,"vel":100,"id":7})");
      std::this_thread::sleep_for(std::chrono::milliseconds(100));
    };
    again();
    checkHeard(r, "after the rate change");
    set(was);
    CHECK(r.events.waitFor("\"sampleRate\":" + std::to_string(was), 10000));
    again();
    checkHeard(r, "and back");
    CoTaskMemFree(f);
    MESSAGE(r.log.text());
  }

  TEST_CASE("the default output moves to another device while a note sounds") {
    if (!card()) return;
    const ComHere com;
    const auto l = outputs();
    if (l.size() < 2) {
      MESSAGE("NOT TESTED: only one output here");
      return;
    }
    Playing r;
    r.begin(128);
    Policy pol;
    REQUIRE(pol.p);
    const std::string first = r.field("id");
    const auto other = std::find_if(l.begin(), l.end(), [&](const auto &o) { return o.id != first; });
    for (const std::string &to : {other->id, first}) {
      for (ERole role : {eConsole, eMultimedia}) REQUIRE(SUCCEEDED(pol.p->SetDefaultEndpoint(wide(to).c_str(), role)));
      CHECK(eventually([&] { return r.running() && r.field("id") == to; }, 10000));
      checkHeard(r, "on the new default");
    }
    MESSAGE(r.log.text());
  }

  TEST_CASE("the output is switched off and on again in Windows' settings while a note sounds") {
    if (!card()) return;
    const ComHere com;
    Playing r;
    r.begin(128);
    Policy pol;
    REQUIRE(pol.p);
    const std::string id = r.field("id");
    const bool only = outputs().size() < 2;
    r.events.clear();
    REQUIRE(SUCCEEDED(pol.p->SetEndpointVisibility(wide(id).c_str(), 0)));
    CHECK(r.events.waitFor("\"code\":\"device\"", 10000));
    if (only) {
      CHECK(eventually([&] { return !r.running(); }, 10000));
      CHECK(r.log.waitFor("No sound output found", 10000));
    } else {
      CHECK(eventually([&] { return r.running() && r.field("id") != id; }, 10000));
      checkHeard(r, "on the other one");
    }
    REQUIRE(SUCCEEDED(pol.p->SetEndpointVisibility(wide(id).c_str(), 1)));
    CHECK(eventually([&] { return r.running() && (!only || r.field("id") == id); }, 20000));
    checkHeard(r, "after it came back");
    MESSAGE(r.log.text());
  }

  TEST_CASE("a minute without a dropout") {
    if (!card()) return;
    const ComHere com;
    Playing r;
    r.begin(128);
    Loopback l(r.field("id"));
    REQUIRE(l.ok());
    std::this_thread::sleep_for(std::chrono::milliseconds(500));
    l.clear();
    std::this_thread::sleep_for(std::chrono::seconds(60));
    l.stop();
    const Tone t = listenTo(l.samples(), l.rate);
    MESSAGE("60 s: heard " << static_cast<double>(l.samples().size()) / l.rate << " s, " << t.hz << " Hz, holes " << t.holes
                           << ", mixer gaps " << l.gaps.load() << ", callbacks " << r.field("callbacks") << ", late " << r.field("late")
                           << ", the engine's silences " << r.field("wentSilent")
                           << ", longest " << r.field("longestMs") << " ms");
    CHECK(t.peak > 0.01f);
    CHECK(t.holes == 0);
    CHECK(r.field("losses") == "0");
  }
}
#endif
