// The two AudioDrivers over miniaudio: Windows' own sound (WASAPI, shared, low latency) and the silent one.
#include "miniaudio_config.h"
// miniaudio.h brings <windows.h> in
#include "miniaudio.h"

#include <algorithm>
#include <atomic>
#include <cstring>
#include <thread>

#include "audio_driver.h"

#ifdef _WIN32
#include <objbase.h>
#include <propidl.h>
#include <audioclient.h>
#include <mmdeviceapi.h>
#endif

namespace winio {
namespace {

constexpr std::uint32_t kMaxFrames = 4096;

/** One miniaudio context and at most one open stream. */
class MaStream {
 public:
  explicit MaStream(ma_backend b) : backend_(b) {}

  bool initContext(std::string *err) {
    owner_ = std::this_thread::get_id();
    ma_context_config cc = ma_context_config_init();
    cc.threadPriority = ma_thread_priority_realtime;
    const ma_result r = ma_context_init(&backend_, 1, &cc, &ctx_);
    if (r != MA_SUCCESS) {
      *err = std::string("Windows' sound system isn't there (") + ma_result_description(r) + ").";
      return false;
    }
    ma_log_register_callback(ma_context_get_log(&ctx_), ma_log_callback_init(&MaStream::onLog, this));
    ctxOk_ = true;
    return true;
  }
  void uninitContext() {
    close();
    if (ctxOk_) ma_context_uninit(&ctx_);
    ctxOk_ = false;
  }

  /** `channels` 0 = as many as the device has. */
  bool open(const OpenRequest &r, const ma_device_id *id, std::uint32_t channels, AudioDriver::Render fn, void *user,
            Opened *out, std::string *err) {
    close();
    lowLatency_ = false;
    lastError_.clear();
    fn_ = fn;
    user_ = user;
    ma_device_config dc = ma_device_config_init(ma_device_type_playback);
    dc.playback.format = ma_format_f32;
    // The device's own number, never another: miniaudio would match the two sides by loudspeaker ("front centre"), and
    // an interface whose outputs 3-4 Windows calls "back" would get nothing there. fitChannels does it by number.
    dc.playback.channels = channels;
    dc.playback.pDeviceID = id;
    dc.sampleRate = 0;                                        // the device's own: the engine follows it
    dc.periodSizeInFrames = std::clamp<std::uint32_t>(r.frames, 32, kMaxFrames);
    dc.periods = 2;
    dc.performanceProfile = ma_performance_profile_low_latency;
    dc.noPreSilencedOutputBuffer = MA_TRUE;  // every frame is written
    // Render when the device has room, as much as it takes. Otherwise miniaudio cuts the calls to the size asked for
    // with a buffer of its own in between: callbacks come early or late by one, and AudioOut's "late" counts them.
    dc.noFixedSizedCallback = MA_TRUE;
    dc.dataCallback = [](ma_device *d, void *o, const void *, ma_uint32 n) {
      auto *s = static_cast<MaStream *>(d->pUserData);
      auto *to = static_cast<float *>(o);
      if (s->engineCh_ == d->playback.channels) return s->fn_(s->user_, to, n);
      for (ma_uint32 at = 0; at < n;) {
        const ma_uint32 k = std::min(n - at, kMaxFrames);
        s->fn_(s->user_, s->between_.data(), k);
        fitChannels(s->between_.data(), s->engineCh_, to + static_cast<std::size_t>(at) * d->playback.channels,
                    d->playback.channels, k);
        at += k;
      }
    };
    dc.pUserData = this;
    dc.wasapi.noAutoConvertSRC = MA_TRUE;  // IAudioClient3's small buffers need the device's own format
    dc.wasapi.usage = ma_wasapi_usage_pro_audio;
    dc.wasapi.noHardwareOffloading = MA_TRUE;  // offload means large buffers
    dc.wasapi.noAutoStreamRouting = MA_TRUE;   // AudioOut moves the stream itself, so the engine hears the new rate
    const ma_result res = ma_device_init(&ctx_, &dc, &dev_);
    if (res != MA_SUCCESS) {
      *err = words(res);
      return false;
    }
    open_ = true;
    engineCh_ = std::clamp<std::uint32_t>(dev_.playback.channels, 2, std::max<std::uint32_t>(r.maxChannels, 2));
    if (engineCh_ != dev_.playback.channels) between_.assign(static_cast<std::size_t>(kMaxFrames) * engineCh_, 0.0f);
    out->rate = dev_.sampleRate;
    out->channels = engineCh_;
    out->frames = dev_.playback.internalPeriodSizeInFrames;
    out->bufferFrames = out->frames * dev_.playback.internalPeriods;
    out->name = dev_.playback.name;
    out->mode = "silent clock";
#ifdef _WIN32
    if (backend_ == ma_backend_wasapi) {
      out->mode = lowLatency_ ? "WASAPI shared, small buffers" : "WASAPI shared, normal buffers";
      if (dev_.wasapi.actualBufferSizeInFramesPlayback) out->bufferFrames = dev_.wasapi.actualBufferSizeInFramesPlayback;
    }
#endif
    out->latencySec = out->bufferFrames / std::max(out->rate, 1.0);
#ifdef _WIN32
    if (backend_ == ma_backend_wasapi && dev_.wasapi.pAudioClientPlayback) {
      REFERENCE_TIME lat = 0;  // 100 ns; what Windows and the driver add behind our buffer, when they say
      if (SUCCEEDED(static_cast<IAudioClient *>(dev_.wasapi.pAudioClientPlayback)->GetStreamLatency(&lat)) && lat > 0 &&
          lat < 5000000)
        out->latencySec += static_cast<double>(lat) / 1e7;
    }
#endif
    return true;
  }

  bool start(std::string *err) {
    const ma_result r = ma_device_start(&dev_);
    if (r != MA_SUCCESS) *err = words(r);
    return r == MA_SUCCESS;
  }
  // miniaudio's "stopped" notice doesn't come when an unplugged device also fails to stop, so the state is asked for
  bool alive() { return open_ && ma_device_is_started(&dev_); }
  void close() {
    if (open_) ma_device_uninit(&dev_);  // returns after the last callback
    open_ = false;
  }

 private:
  static void onLog(void *u, ma_uint32 level, const char *msg) {
    auto *s = static_cast<MaStream *>(u);
    if (std::this_thread::get_id() != s->owner_) return;  // never from the audio thread
    if (std::strstr(msg, "Using IAudioClient3")) s->lowLatency_ = true;
    if (level <= MA_LOG_LEVEL_ERROR) s->lastError_ = msg;
  }
  std::string words(ma_result r) {
    std::string why;
    switch (r) {
      case MA_BUSY:
      case MA_ALREADY_IN_USE:
        why = "another program is using it alone";
        break;
      case MA_ACCESS_DENIED:
        why = "Windows refused access to it";
        break;
      case MA_NO_DEVICE:
      case MA_DEVICE_NOT_INITIALIZED:
        why = "it isn't there any more";
        break;
      default:
        why = ma_result_description(r);
        while (!lastError_.empty() && static_cast<unsigned char>(lastError_.back()) <= ' ') lastError_.pop_back();
        if (!lastError_.empty()) why += "; " + lastError_;
    }
    return "The sound output won't open: " + why + ".";
  }

  ma_backend backend_;
  ma_context ctx_{};
  ma_device dev_{};
  bool ctxOk_ = false, open_ = false, lowLatency_ = false;
  std::string lastError_;
  std::thread::id owner_;
  std::uint32_t engineCh_ = 2;
  std::vector<float> between_;  // when the device has another number of channels than the engine gives it
  AudioDriver::Render fn_ = nullptr;
  void *user_ = nullptr;
};

class NullDriver final : public AudioDriver {
 public:
  void init(std::function<void()>) override { ok_ = s_.initContext(&err_); }
  void uninit() override { s_.uninitContext(); }
  std::vector<OutputInfo> list() override {
    return {{"silent", "No sound card (silent)", RIG_MAX_OUTPUT_CHANNELS, 48000, true}};
  }
  bool open(const OpenRequest &r, Render fn, void *ctx, Opened *out, std::string *err) override {
    if (!ok_) {
      *err = err_;
      return false;
    }
    if (!s_.open(r, nullptr, std::min<std::uint32_t>(r.maxChannels, 4), fn, ctx, out, err)) return false;
    out->name = "No sound card (silent)";
    return true;
  }
  bool start(std::string *err) override { return s_.start(err); }
  bool alive() override { return s_.alive(); }
  void close() override { s_.close(); }
  const char *name() const override { return "none"; }

 private:
  MaStream s_{ma_backend_null};
  bool ok_ = false;
  std::string err_;
};

#ifdef _WIN32

std::string utf8(const wchar_t *w) {
  if (!w || !*w) return {};
  const int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
  std::string s(n > 0 ? static_cast<std::size_t>(n - 1) : 0, '\0');
  if (n > 1) WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
  return s;
}

// spelled out: the SDK's own constants need INITGUID or uuid.lib, and differ between SDKs
constexpr GUID kClsidEnumerator = {0xBCDE0395, 0xE52F, 0x467C, {0x8E, 0x3D, 0xC4, 0x57, 0x92, 0x91, 0x69, 0x2E}};
constexpr GUID kIidEnumerator = {0xA95664D2, 0x9614, 0x4F35, {0xA7, 0x46, 0xDE, 0x8D, 0xB6, 0x36, 0x17, 0xE6}};
constexpr GUID kIidUnknown = {0x00000000, 0x0000, 0x0000, {0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}};
constexpr GUID kIidNotification = {0x7991EEC9, 0x7E89, 0x4D85, {0x83, 0x90, 0x6C, 0x70, 0x3C, 0xEC, 0x60, 0xC0}};
constexpr PROPERTYKEY kFriendlyName = {
    {0xA45C254E, 0xDF1C, 0x4EFD, {0x80, 0x20, 0x67, 0xD1, 0x46, 0xA8, 0x50, 0xE0}}, 14};
constexpr PROPERTYKEY kDeviceFormat = {
    {0xF19F064D, 0x082C, 0x4E27, {0xBC, 0x73, 0x68, 0x82, 0xA1, 0xBB, 0x8E, 0x4C}}, 0};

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

/** Windows' device notices, on a thread of its own: they only call `changed`. */
class Notices final : public IMMNotificationClient {
 public:
  explicit Notices(std::function<void()> f) : changed_(std::move(f)) {}
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void **out) override {
    if (IsEqualGUID(iid, kIidUnknown) || IsEqualGUID(iid, kIidNotification)) {
      *out = static_cast<IMMNotificationClient *>(this);
      AddRef();
      return S_OK;
    }
    *out = nullptr;
    return E_NOINTERFACE;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return ++refs_; }
  ULONG STDMETHODCALLTYPE Release() override {
    const ULONG n = --refs_;
    if (!n) delete this;
    return n;
  }
  HRESULT STDMETHODCALLTYPE OnDeviceStateChanged(LPCWSTR, DWORD) override { return tell(); }
  HRESULT STDMETHODCALLTYPE OnDeviceAdded(LPCWSTR) override { return tell(); }
  HRESULT STDMETHODCALLTYPE OnDeviceRemoved(LPCWSTR) override { return tell(); }
  HRESULT STDMETHODCALLTYPE OnDefaultDeviceChanged(EDataFlow flow, ERole role, LPCWSTR) override {
    return flow == eRender && role == eConsole ? tell() : S_OK;
  }
  HRESULT STDMETHODCALLTYPE OnPropertyValueChanged(LPCWSTR, const PROPERTYKEY key) override {
    const auto same = [&](const PROPERTYKEY &k) { return k.pid == key.pid && IsEqualGUID(k.fmtid, key.fmtid); };
    return same(kFriendlyName) || same(kDeviceFormat) ? tell() : S_OK;
  }

 private:
  HRESULT tell() {
    changed_();
    return S_OK;
  }
  std::function<void()> changed_;
  std::atomic<ULONG> refs_{1};
};

class WasapiDriver final : public AudioDriver {
 public:
  explicit WasapiDriver(LogFn log) : log_(std::move(log)) {}

  void init(std::function<void()> changed) override {
    com_ = SUCCEEDED(CoInitializeEx(nullptr, COINIT_MULTITHREADED));
    changed_ = std::move(changed);
    connect();
    if (!enumerator_ && log_) log_("Sound: Windows gives no list of sound outputs (is the Windows Audio service running?).");
    ok_ = s_.initContext(&err_);
  }
  void connect() {
    const HRESULT hr = CoCreateInstance(kClsidEnumerator, nullptr, CLSCTX_ALL, kIidEnumerator,
                                        reinterpret_cast<void **>(&enumerator_.p));
    if (FAILED(hr) || !enumerator_) {
      enumerator_.p = nullptr;
    } else {
      notices_ = new Notices(changed_);
      if (FAILED(enumerator_->RegisterEndpointNotificationCallback(notices_))) {
        notices_->Release();
        notices_ = nullptr;
        if (log_) log_("Sound: no notices when a sound output comes or goes; use “Restart sound” after plugging one in.");
      }
    }
  }
  void uninit() override {
    s_.uninitContext();
    if (notices_) {
      enumerator_->UnregisterEndpointNotificationCallback(notices_);
      notices_->Release();
      notices_ = nullptr;
    }
    enumerator_.reset();
    if (com_) CoUninitialize();
    com_ = false;
  }

  std::vector<OutputInfo> list() override {
    std::vector<OutputInfo> out;
    if (!enumerator_) connect();  // the audio service may have started since
    if (!enumerator_) return out;
    std::string def;
    {
      Com<IMMDevice> d;
      if (SUCCEEDED(enumerator_->GetDefaultAudioEndpoint(eRender, eConsole, &d.p)) && d) def = idOf(d.p);
    }
    Com<IMMDeviceCollection> all;
    if (FAILED(enumerator_->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, &all.p)) || !all) return out;
    UINT n = 0;
    all->GetCount(&n);
    for (UINT i = 0; i < n; ++i) {
      Com<IMMDevice> d;
      if (FAILED(all->Item(i, &d.p)) || !d) continue;
      OutputInfo o;
      o.id = idOf(d.p);
      if (o.id.empty()) continue;
      o.isDefault = o.id == def;
      Com<IPropertyStore> props;
      if (SUCCEEDED(d->OpenPropertyStore(STGM_READ, &props.p)) && props) {
        PROPVARIANT v;
        PropVariantInit(&v);
        if (SUCCEEDED(props->GetValue(kFriendlyName, &v)) && v.vt == VT_LPWSTR) o.name = utf8(v.pwszVal);
        PropVariantClear(&v);
        PropVariantInit(&v);
        if (SUCCEEDED(props->GetValue(kDeviceFormat, &v)) && v.vt == VT_BLOB && v.blob.cbSize >= sizeof(PCMWAVEFORMAT)) {
          PCMWAVEFORMAT f;  // the shared part of WAVEFORMATEX(TENSIBLE)
          std::memcpy(&f, v.blob.pBlobData, sizeof f);
          o.channels = f.wf.nChannels;
          o.rate = f.wf.nSamplesPerSec;
        }
        PropVariantClear(&v);
      }
      if (o.name.empty()) o.name = "Sound output";
      out.push_back(std::move(o));
    }
    return out;
  }

  bool open(const OpenRequest &r, Render fn, void *ctx, Opened *out, std::string *err) override {
    if (!ok_) {
      *err = err_;
      return false;
    }
    ma_device_id id{};
    const int n = MultiByteToWideChar(CP_UTF8, 0, r.id.c_str(), -1, id.wasapi, static_cast<int>(std::size(id.wasapi)));
    if (n <= 0) {
      *err = "The sound output won't open: its name in Windows is too long.";
      return false;
    }
    return s_.open(r, &id, 0, fn, ctx, out, err);
  }
  bool start(std::string *err) override { return s_.start(err); }
  bool alive() override { return s_.alive(); }
  void close() override { s_.close(); }
  const char *name() const override { return "WASAPI"; }

 private:
  static std::string idOf(IMMDevice *d) {
    LPWSTR w = nullptr;
    if (FAILED(d->GetId(&w)) || !w) return {};
    std::string s = utf8(w);
    CoTaskMemFree(w);
    return s;
  }

  LogFn log_;
  std::function<void()> changed_;
  MaStream s_{ma_backend_wasapi};
  Com<IMMDeviceEnumerator> enumerator_;
  Notices *notices_ = nullptr;
  bool com_ = false, ok_ = false;
  std::string err_;
};

#endif  // _WIN32

}  // namespace

void fitChannels(const float *in, std::uint32_t inCh, float *out, std::uint32_t outCh, std::uint32_t frames) {
  for (std::uint32_t f = 0; f < frames; ++f, in += inCh, out += outCh) {
    if (outCh == 1) {
      out[0] = inCh > 1 ? 0.5f * (in[0] + in[1]) : in[0];
      continue;
    }
    for (std::uint32_t c = 0; c < outCh; ++c) out[c] = c < inCh ? in[c] : 0.0f;
  }
}

std::unique_ptr<AudioDriver> makeNullAudioDriver() { return std::make_unique<NullDriver>(); }
#ifdef _WIN32
std::unique_ptr<AudioDriver> makeWasapiDriver(LogFn log) { return std::make_unique<WasapiDriver>(std::move(log)); }
#endif

}  // namespace winio
