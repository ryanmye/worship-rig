// MidiApi over WinMM (midiInOpen, midiOutShortMsg), the MIDI interface every Windows has.
#include <windows.h>
#include <mmsystem.h>
#include <mmddk.h>
#include <cfgmgr32.h>

#include <cstring>
#include <mutex>

#include "midi_api.h"

namespace winio {
namespace {

// KSCATEGORY_AUDIO: the interface class every audio and MIDI device has
constexpr GUID kAudioClass = {0x6994AD04, 0x93EF, 0x11D0, {0xA3, 0xCC, 0x00, 0xA0, 0xC9, 0x22, 0x31, 0x96}};

std::string utf8(const wchar_t *w) {
  const int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
  std::string s(n > 0 ? static_cast<std::size_t>(n - 1) : 0, '\0');
  if (n > 1) WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
  return s;
}

/** The interface path of device `index`; "" when the driver doesn't know it. */
template <class Message>
std::string pathOf(Message message) {
  ULONG bytes = 0;
  if (message(DRV_QUERYDEVICEINTERFACESIZE, reinterpret_cast<DWORD_PTR>(&bytes), 0) != MMSYSERR_NOERROR || bytes < 4 ||
      bytes > 4096)
    return {};
  std::vector<wchar_t> w(bytes / sizeof(wchar_t) + 1, L'\0');
  if (message(DRV_QUERYDEVICEINTERFACE, reinterpret_cast<DWORD_PTR>(w.data()), bytes) != MMSYSERR_NOERROR) return {};
  return utf8(w.data());
}

bool inInfo(UINT i, MidiPortInfo *p) {
  MIDIINCAPSW c{};
  if (midiInGetDevCapsW(i, &c, sizeof c) != MMSYSERR_NOERROR) return false;
  p->name = utf8(c.szPname);
  p->mid = c.wMid;
  p->pid = c.wPid;
  p->path = pathOf([i](UINT m, DWORD_PTR a, DWORD_PTR b) {
    return midiInMessage(reinterpret_cast<HMIDIIN>(static_cast<UINT_PTR>(i)), m, a, b);
  });
  return true;
}

bool outInfo(UINT i, MidiPortInfo *p, WORD *technology) {
  MIDIOUTCAPSW c{};
  if (midiOutGetDevCapsW(i, &c, sizeof c) != MMSYSERR_NOERROR) return false;
  p->name = utf8(c.szPname);
  p->mid = c.wMid;
  p->pid = c.wPid;
  *technology = c.wTechnology;
  p->path = pathOf([i](UINT m, DWORD_PTR a, DWORD_PTR b) {
    return midiOutMessage(reinterpret_cast<HMIDIOUT>(static_cast<UINT_PTR>(i)), m, a, b);
  });
  return true;
}

bool same(const MidiPortInfo &a, const MidiPortInfo &b) { return a.name == b.name && a.path == b.path; }

MidiOpen verdict(MMRESULT r, std::string *err) {
  if (r == MMSYSERR_NOERROR) return MidiOpen::kOk;
  *err = "Windows error " + std::to_string(r);
  if (r == MMSYSERR_ALLOCATED) return MidiOpen::kBusy;
  if (r == MMSYSERR_BADDEVICEID || r == MMSYSERR_NODRIVER) return MidiOpen::kGone;
  // the class driver answers "not enough memory" when another program holds the port
  if (r == MMSYSERR_NOMEM) return MidiOpen::kBusy;
  return MidiOpen::kFailed;
}

void CALLBACK midiInProc(HMIDIIN, UINT msg, DWORD_PTR port, DWORD_PTR data, DWORD_PTR) {
  onMidiIn(reinterpret_cast<MidiInPort *>(port), msg, static_cast<std::uint32_t>(data));
}

class WinMm final : public MidiApi {
 public:
  void init(std::function<void(std::string)> changed) override {
    changed_ = std::move(changed);
    CM_NOTIFY_FILTER f{};
    f.cbSize = sizeof f;
    f.FilterType = CM_NOTIFY_FILTER_TYPE_DEVICEINTERFACE;
    f.u.DeviceInterface.ClassGuid = kAudioClass;
    if (CM_Register_Notification(&f, this, &WinMm::onNotice, &notice_) != CR_SUCCESS) notice_ = nullptr;
  }
  void uninit() override {
    if (notice_) CM_Unregister_Notification(notice_);  // returns after the last notice
    notice_ = nullptr;
  }

  std::vector<MidiPortInfo> inputs() override {
    std::vector<MidiPortInfo> out;
    inIndex_.clear();
    for (UINT i = 0, n = midiInGetNumDevs(); i < n; ++i) {
      MidiPortInfo p;
      if (!inInfo(i, &p)) continue;
      out.push_back(std::move(p));
      inIndex_.push_back(i);
    }
    return out;
  }
  std::vector<MidiPortInfo> outputs() override {
    std::vector<MidiPortInfo> out;
    std::vector<UINT> index;
    for (UINT i = 0, n = midiOutGetNumDevs(); i < n; ++i) {
      MidiPortInfo p;
      WORD technology = 0;
      if (!outInfo(i, &p, &technology) || technology == MOD_SWSYNTH) continue;  // Windows' own synth: nothing to clock
      out.push_back(std::move(p));
      index.push_back(i);
    }
    std::lock_guard<std::mutex> lk(outMu_);  // the output thread opens by it
    outIndex_ = std::move(index);
    return out;
  }

  MidiOpen openIn(std::size_t index, const MidiPortInfo &want, MidiInPort *p, void **h, std::string *err) override {
    MidiPortInfo now;
    if (index >= inIndex_.size() || !inInfo(inIndex_[index], &now) || !same(now, want)) return MidiOpen::kGone;
    HMIDIIN in = nullptr;
    const MMRESULT r = midiInOpen(&in, inIndex_[index], reinterpret_cast<DWORD_PTR>(&midiInProc),
                                  reinterpret_cast<DWORD_PTR>(p), CALLBACK_FUNCTION);
    if (r != MMSYSERR_NOERROR) return verdict(r, err);
    const MMRESULT s = midiInStart(in);
    if (s != MMSYSERR_NOERROR) {
      midiInClose(in);
      return verdict(s, err);
    }
    *h = in;
    return MidiOpen::kOk;
  }
  void closeIn(void *h) override {
    const auto in = static_cast<HMIDIIN>(h);
    midiInStop(in);
    midiInReset(in);
    midiInClose(in);
  }
  MidiOpen openOut(std::size_t index, const MidiPortInfo &want, void **h, std::string *err) override {
    UINT i = 0;
    {
      std::lock_guard<std::mutex> lk(outMu_);
      if (index >= outIndex_.size()) return MidiOpen::kGone;
      i = outIndex_[index];
    }
    MidiPortInfo now;
    WORD technology = 0;
    if (!outInfo(i, &now, &technology) || !same(now, want)) return MidiOpen::kGone;
    HMIDIOUT out = nullptr;
    const MMRESULT r = midiOutOpen(&out, i, 0, 0, CALLBACK_NULL);
    if (r == MMSYSERR_NOERROR) *h = out;
    return verdict(r, err);
  }
  void closeOut(void *h) override {
    // no midiOutReset first: it sends a note-off for each of 128 notes on 16 channels, two seconds on a MIDI cable
    if (midiOutClose(static_cast<HMIDIOUT>(h)) != MIDIERR_STILLPLAYING) return;
    midiOutReset(static_cast<HMIDIOUT>(h));  // a long message the driver never gave back
    midiOutClose(static_cast<HMIDIOUT>(h));
  }
  bool send(void *h, const std::uint8_t *b, std::size_t n) override {
    const auto out = static_cast<HMIDIOUT>(h);
    if (n <= 3 && b[0] != 0xF0) {
      DWORD m = 0;
      for (std::size_t i = 0; i < n; ++i) m |= static_cast<DWORD>(b[i]) << (8 * i);
      return midiOutShortMsg(out, m) == MMSYSERR_NOERROR;
    }
    struct Long {
      MIDIHDR hdr{};
      std::vector<char> data;
    };
    auto l = std::make_unique<Long>();
    l->data.assign(b, b + n);
    l->hdr.lpData = l->data.data();
    l->hdr.dwBufferLength = static_cast<DWORD>(n);
    if (midiOutPrepareHeader(out, &l->hdr, sizeof l->hdr) != MMSYSERR_NOERROR) return false;
    const bool ok = midiOutLongMsg(out, &l->hdr, sizeof l->hdr) == MMSYSERR_NOERROR;
    const ULONGLONG until = GetTickCount64() + 1000 + n * 1000 / 1500;  // a cable takes 3125 bytes a second
    while (GetTickCount64() < until) {
      if (midiOutUnprepareHeader(out, &l->hdr, sizeof l->hdr) != MIDIERR_STILLPLAYING) return ok;
      Sleep(1);
    }
    static_cast<void>(l.release());  // the driver still has it: a small leak, not a crash
    return false;
  }

 private:
  static DWORD CALLBACK onNotice(HCMNOTIFICATION, PVOID ctx, CM_NOTIFY_ACTION action, PCM_NOTIFY_EVENT_DATA d, DWORD) {
    auto *self = static_cast<WinMm *>(ctx);
    if (action == CM_NOTIFY_ACTION_DEVICEINTERFACEREMOVAL)
      self->changed_(utf8(d->u.DeviceInterface.SymbolicLink));
    else if (action == CM_NOTIFY_ACTION_DEVICEINTERFACEARRIVAL)
      self->changed_({});
    return ERROR_SUCCESS;
  }

  std::function<void(std::string)> changed_;
  HCMNOTIFICATION notice_ = nullptr;
  std::vector<UINT> inIndex_;
  std::mutex outMu_;
  std::vector<UINT> outIndex_;
};

}  // namespace

std::unique_ptr<MidiApi> makeWinMmApi() { return std::make_unique<WinMm>(); }

}  // namespace winio
