#include "audio_out.h"

#include <algorithm>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstring>
#include <deque>
#include <mutex>

#include "bridge/json_out.h"
#include "runtime/rt_guard.h"

namespace winio {
namespace {

using Clock = std::chrono::steady_clock;
constexpr std::uint32_t kMaxBlock = 4096;  // rig_config.max_block_frames' default
constexpr const char *kNoOutput =
    "No sound output found. Plug in headphones or an interface, or turn one on in Windows' sound settings; the rig "
    "starts by itself then.";

std::string inQuotes(const std::string &name) { return "“" + (name.empty() ? std::string("?") : name) + "”"; }

struct Request {
  std::string id;  // "" = follow the default
  std::uint32_t frames = 0, channels = 2;
  double latencySec = 0;
};

}  // namespace

struct AudioOut::Impl {
  std::unique_ptr<AudioDriver> driver;
  LogFn log;
  AudioTimings t;
  EngineGate gate;
  std::atomic<std::thread::id> self{};
  std::atomic<bool> abandoned{false};  // detach() gave up on the thread: the log may be gone

  // ---- render thread (written by the control thread only while no stream runs)
  std::vector<float> planar;
  float *planes[RIG_MAX_OUTPUT_CHANNELS] = {};
  std::uint32_t channels = 2;
  double nsPerFrame = 0;
  std::uint64_t latencyNs = 0, bufferNs = 0, lastStart = 0;
  std::atomic<std::uint64_t> callbacks{0}, frames{0}, late{0}, maxBusyNs{0};
  std::atomic<std::uint64_t> wentSilent{0};  // callbacks of zeros right after one with sound: silence the engine gave itself
  bool sounded = false;                      // the audio thread's
  std::atomic<bool> rendering{false};

  // ---- shared
  std::mutex mu;
  std::condition_variable cv, done;
  struct Cmd {
    enum Kind { kStart, kStop, kQuit } kind;
    Request req;
  };
  std::deque<Cmd> cmds;
  std::uint64_t posted = 0, finished = 0;
  bool changed = false, quitting = false, listed = false, ended = false;
  Clock::time_point changedAt;
  std::vector<OutputInfo> outputs;  // the last list
  // for diagJson
  Opened diagOpen;
  std::string diagId, lastError;
  bool diagRunning = false, diagWanted = false;
  Request diagReq;
  std::uint64_t opens = 0, losses = 0;

  // ---- control thread
  bool want = false, isOpen = false, said = false;  // said: the engine knows there is nothing to play on
  Request req;
  std::string openId, openName;
  std::string lastSaid;  // the page asks again every 10 s while there is no sound: one line in the log
  Clock::time_point retryAt;
  int retryMs = 0, idleTicks = 0, shortLived = 0;
  Clock::time_point openedAt;
  std::uint64_t seenCallbacks = 0;

  void say(const std::string &s) {
    if (log && !abandoned.load()) log(s);
  }

  static void renderCb(void *ctx, float *out, std::uint32_t n) { static_cast<Impl *>(ctx)->render(out, n); }

  void render(float *out, std::uint32_t total) {
    rig::rt::RenderScope scope;
    rendering.store(true, std::memory_order_relaxed);
    const std::uint64_t t0 = nowNs();
    const std::uint32_t ch = channels;
    bool some = false;
    {
      EngineCall e{gate};
      std::uint32_t at = 0;
      while (at < total) {
        const std::uint32_t n = std::min(total - at, kMaxBlock);
        float *dst = out + static_cast<std::size_t>(at) * ch;
        if (!e) {
          std::memset(dst, 0, sizeof(float) * n * ch);
        } else {
          rig_render(e.get(), planes, ch, n,
                     t0 + latencyNs + static_cast<std::uint64_t>(static_cast<double>(at) * nsPerFrame));
          for (std::uint32_t f = 0; f < n; ++f)
            for (std::uint32_t c = 0; c < ch; ++c) {
              dst[static_cast<std::size_t>(f) * ch + c] = planes[c][f];
              some |= planes[c][f] != 0.0f;
            }
        }
        at += n;
      }
    }
    const std::uint64_t t1 = nowNs();
    // late = the device had nothing left to play before this callback came, or while it ran: a gap was heard
    if ((lastStart && t0 - lastStart > bufferNs) || t1 - t0 > bufferNs) late.fetch_add(1, std::memory_order_relaxed);
    if (sounded && !some) wentSilent.fetch_add(1, std::memory_order_relaxed);
    sounded = some;
    lastStart = t0;
    if (t1 - t0 > maxBusyNs.load(std::memory_order_relaxed)) maxBusyNs.store(t1 - t0, std::memory_order_relaxed);
    frames.fetch_add(total, std::memory_order_relaxed);
    callbacks.fetch_add(1, std::memory_order_relaxed);
    rendering.store(false, std::memory_order_relaxed);
  }

  void prepare(std::uint32_t ch, double rate, std::uint32_t bufferFrames, double latencySec) {
    channels = std::clamp<std::uint32_t>(ch, 1, RIG_MAX_OUTPUT_CHANNELS);
    planar.assign(static_cast<std::size_t>(kMaxBlock) * channels, 0.0f);
    for (std::uint32_t c = 0; c < RIG_MAX_OUTPUT_CHANNELS; ++c)
      planes[c] = c < channels ? planar.data() + static_cast<std::size_t>(c) * kMaxBlock : nullptr;
    nsPerFrame = rate > 0 ? 1e9 / rate : 0.0;
    latencyNs = latencySec > 0 ? static_cast<std::uint64_t>(latencySec * 1e9) : 0;
    bufferNs = static_cast<std::uint64_t>(nsPerFrame * std::max<std::uint32_t>(bufferFrames, 1));
    lastStart = 0;
  }

  // ------------------------------------------------------------------------------------------------ control thread

  void closeDevice() {
    if (!isOpen) return;
    driver->close();
    isOpen = false;
    std::lock_guard<std::mutex> lk(mu);
    diagRunning = false;
  }

  void refresh() {
    std::vector<OutputInfo> l = driver->list();
    std::lock_guard<std::mutex> lk(mu);
    outputs = std::move(l);
    listed = true;
    done.notify_all();
  }

  /** The device to play on now: the chosen one if it is there, else the default. Null = there is none. */
  const OutputInfo *target() {  // `outputs` is written by this thread only
    const OutputInfo *def = nullptr;
    for (const OutputInfo &o : outputs) {
      if (!req.id.empty() && o.id == req.id) return &o;
      if (o.isDefault && !def) def = &o;
    }
    return def ? def : outputs.empty() ? nullptr : &outputs.front();
  }

  void state(rig_device_state s, const char *msg) {
    if (EngineCall e{gate}) rig_host_audio_state(e.get(), s, msg);
  }

  void nothingToPlayOn(const std::string &msg) {
    if (msg != lastSaid) say("Sound: " + msg);
    lastSaid = msg;
    if (!said) {
      state(RIG_DEVICE_CLOSED, msg.c_str());
      said = true;
    }
    {
      std::lock_guard<std::mutex> lk(mu);
      lastError = msg;
    }
    retryMs = retryMs ? std::min(retryMs * 2, t.retryMax) : t.retry;
    retryAt = Clock::now() + std::chrono::milliseconds(retryMs);
  }

  bool openOne(const OutputInfo &o, std::string *err) {
    OpenRequest r;
    r.id = o.id;
    r.maxChannels = std::clamp<std::uint32_t>(req.channels, 2, RIG_MAX_OUTPUT_CHANNELS);
    // the player's own size, else a duration, else the default
    r.frames = req.frames ? req.frames
               : req.latencySec > 0
                   ? static_cast<std::uint32_t>(std::lround(req.latencySec * (o.rate ? o.rate : 48000)))
                   : static_cast<std::uint32_t>(RIG_BUFFER_FRAMES_DEFAULT);
    r.frames = std::clamp<std::uint32_t>(r.frames, 32, kMaxBlock);
    Opened got;
    if (!driver->open(r, &Impl::renderCb, this, &got, err)) return false;
    isOpen = true;
    prepare(got.channels, got.rate, got.bufferFrames, got.latencySec);
    openId = o.id;
    openName = got.name.empty() ? o.name : got.name;
    rig_device_info info{};
    info.struct_size = sizeof info;
    info.device_id = openId.c_str();
    info.device_name = openName.c_str();
    info.sample_rate = got.rate;
    info.channels = got.channels;
    info.buffer_frames = got.frames;
    info.output_latency_sec = got.latencySec;
    if (EngineCall e{gate}) rig_host_audio_started(e.get(), &info);  // before the first callback: the rate
    if (!driver->start(err)) {
      driver->close();
      isOpen = false;
      return false;
    }
    seenCallbacks = callbacks.load();
    idleTicks = 0;
    openedAt = Clock::now();
    lastSaid.clear();
    char line[160];
    std::snprintf(line, sizeof line, ": %.0f Hz, %u outputs, buffer %u asked, %u granted (%.1f ms to the ear; %s)",
                  got.rate, got.channels, r.frames, got.frames, got.latencySec * 1000.0, got.mode.c_str());
    say("Sound: " + openName + line);
    std::lock_guard<std::mutex> lk(mu);
    diagOpen = got;
    diagOpen.name = openName;
    diagId = openId;
    diagRunning = true;
    ++opens;
    lastError.clear();
    return true;
  }

  void reopen() {
    closeDevice();
    refresh();
    const OutputInfo *o = target();
    if (!o) return nothingToPlayOn(kNoOutput);
    if (!req.id.empty() && o->id != req.id)
      say("Sound: the chosen output isn't there; using " + inQuotes(o->name) + " until it is.");
    std::string err;
    bool ok = openOne(*o, &err);
    if (!ok && !req.id.empty() && o->id == req.id) {  // the chosen one won't open: better the default than silence
      const std::string first = err;
      for (const OutputInfo &d : outputs) {
        if (!d.isDefault || d.id == req.id) continue;
        say("Sound: " + first + " Trying " + inQuotes(d.name) + ".");
        ok = openOne(d, &err);
      }
    }
    if (!ok) return nothingToPlayOn(err.empty() ? "The sound output won't open." : err);
    said = false;
    retryMs = 0;
  }

  void lost() {
    closeDevice();
    refresh();
    const bool there = std::any_of(outputs.begin(), outputs.end(), [&](const OutputInfo &o) { return o.id == openId; });
    const std::string msg = there ? "Windows stopped the sound output " + inQuotes(openName) + "; opening it again."
                                  : "The sound output " + inQuotes(openName) + " is gone (unplugged or turned off).";
    say("Sound: " + msg);
    {
      std::lock_guard<std::mutex> lk(mu);
      ++losses;
    }
    state(RIG_DEVICE_INTERRUPTED, msg.c_str());
    shortLived = Clock::now() - openedAt < std::chrono::milliseconds(t.steady) ? shortLived + 1 : 0;
    if (shortLived >= 3) {  // opens and dies: try now and then instead of four times a second
      retryMs = t.retryMax;
      return nothingToPlayOn("The sound output " + inQuotes(openName) + " keeps stopping; trying again every few seconds.");
    }
    reopen();
  }

  void onChanged() {
    refresh();
    if (EngineCall e{gate}) rig_host_devices_changed(e.get());
    if (!want) return;
    if (!isOpen) return reopen();
    if (!driver->alive()) return lost();
    if (std::none_of(outputs.begin(), outputs.end(), [&](const OutputInfo &o) { return o.id == openId; })) return lost();
    const OutputInfo *o = target();
    if (o && o->id != openId) {
      say("Sound: moving to " + inQuotes(o->name) + ".");
      reopen();
    }
  }

  void tick() {
    const auto now = Clock::now();
    if (!want) return;
    if (!isOpen) {
      if (now >= retryAt) reopen();
      return;
    }
    if (!driver->alive()) return lost();
    const std::uint64_t n = callbacks.load();
    if (n != seenCallbacks || rendering.load()) {
      seenCallbacks = n;
      idleTicks = 0;
    } else if (++idleTicks * t.tick >= t.stall) {  // counted in looks, not in time: the PC may have slept
      lost();
    }
  }

  void run() {
    driver->init([this] {
      std::lock_guard<std::mutex> lk(mu);
      if (!changed) changedAt = Clock::now();
      changed = true;
      cv.notify_all();
    });
    refresh();
    for (;;) {
      Cmd c{Cmd::kStop, {}};
      bool have = false, notice = false;
      {
        std::unique_lock<std::mutex> lk(mu);
        auto until = Clock::now() + std::chrono::milliseconds(want ? t.tick : 60000);
        if (changed) until = std::min(until, changedAt + std::chrono::milliseconds(t.settle));
        if (cmds.empty()) cv.wait_until(lk, until, [&] { return !cmds.empty() || (changed && Clock::now() >= changedAt + std::chrono::milliseconds(t.settle)); });
        if (!cmds.empty()) {
          c = std::move(cmds.front());
          cmds.pop_front();
          have = true;
        } else if (changed && Clock::now() >= changedAt + std::chrono::milliseconds(t.settle)) {
          changed = false;
          notice = true;
        }
      }
      if (have) {
        const bool quit = c.kind == Cmd::kQuit;
        run(c);
        std::lock_guard<std::mutex> lk(mu);
        ++finished;
        if (quit) {
          ended = true;
          finished = posted;
        }
        done.notify_all();
        if (quit) return;
      } else if (notice) {
        onChanged();
      } else {
        tick();
      }
    }
  }

  void run(Cmd &c) {
    switch (c.kind) {
      case Cmd::kStart:
        want = true;
        said = false;
        retryMs = 0;
        shortLived = 0;
        req = std::move(c.req);
        {
          std::lock_guard<std::mutex> lk(mu);
          diagWanted = true;
          diagReq = req;
        }
        reopen();
        break;
      case Cmd::kStop:
        stopNow();
        break;
      case Cmd::kQuit:
        want = false;
        closeDevice();
        driver->uninit();
        break;
    }
  }

  void stopNow() {
    want = false;
    closeDevice();
    {
      std::lock_guard<std::mutex> lk(mu);
      diagWanted = false;
    }
    state(RIG_DEVICE_SUSPENDED, nullptr);
  }

  /** Queues a command; the ticket to wait for, 0 when the thread is ending. */
  std::uint64_t post(Cmd c) {
    std::lock_guard<std::mutex> lk(mu);
    if (quitting) return 0;
    if (c.kind == Cmd::kQuit) quitting = true;
    cmds.push_back(std::move(c));
    cv.notify_all();
    return ++posted;
  }
};

AudioOut::AudioOut(std::unique_ptr<AudioDriver> driver, LogFn log, AudioTimings t) : d_(std::make_shared<Impl>()) {
  d_->driver = std::move(driver);
  d_->log = std::move(log);
  d_->t = t;
  // The thread keeps Impl alive by itself: should a sound driver never return from close(), detach() gives up on the
  // thread (the gate is shut) and the app still quits.
  std::thread th([d = d_] {
    d->self = std::this_thread::get_id();
    d->run();
  });
  th.detach();
}

AudioOut::~AudioOut() { detach(); }

void AudioOut::attach(rig_engine *e) { d_->gate.open(e); }

void AudioOut::detach() {
  d_->gate.shut();
  d_->post({Impl::Cmd::kQuit, {}});
  std::unique_lock<std::mutex> lk(d_->mu);
  if (!d_->done.wait_for(lk, std::chrono::milliseconds(d_->t.giveUp), [&] { return d_->ended; })) {
    d_->ended = true;  // lets a waiting stop() go
    d_->done.notify_all();
    lk.unlock();
    d_->say("Sound: the driver doesn't close; leaving it.");
    d_->abandoned = true;
  }
}

void AudioOut::start(const char *deviceId, double latencySec, std::uint32_t channels, std::uint32_t frames) {
  Impl::Cmd c{Impl::Cmd::kStart, {}};
  c.req.id = deviceId ? deviceId : "";
  c.req.latencySec = latencySec;
  c.req.channels = channels;
  c.req.frames = frames;
  d_->post(std::move(c));
}

void AudioOut::stop() {
  if (std::this_thread::get_id() == d_->self) return d_->stopNow();  // from inside a notice (the log, a state event)
  const std::uint64_t ticket = d_->post({Impl::Cmd::kStop, {}});
  if (!ticket) return;
  std::unique_lock<std::mutex> lk(d_->mu);
  d_->done.wait(lk, [&] { return d_->ended || d_->finished >= ticket; });
}

std::string AudioOut::devicesJson() {
  std::vector<OutputInfo> l;
  {
    std::unique_lock<std::mutex> lk(d_->mu);
    d_->done.wait_for(lk, std::chrono::seconds(2), [&] { return d_->listed; });
    l = d_->outputs;
  }
  rig::JsonOut j;
  j.beginArray();
  for (const OutputInfo &o : l) {
    j.begin().kv("id", o.id).kv("name", o.name).kv("channels", o.channels).kvBool("default", o.isDefault);
    j.key("sampleRates").beginArray();
    if (o.rate) j.elem(o.rate);
    j.endArray().end();
  }
  j.endArray();
  return j.take();
}

std::string AudioOut::diagJson() {
  const std::string outputs = devicesJson();
  std::lock_guard<std::mutex> lk(d_->mu);
  rig::JsonOut j;
  j.begin().kv("driver", d_->driver->name()).kvBool("wanted", d_->diagWanted).kvBool("running", d_->diagRunning);
  j.kv("chosen", d_->diagReq.id.empty() ? std::string("default") : d_->diagReq.id);
  if (d_->opens) {
    const Opened &o = d_->diagOpen;
    j.kv("device", o.name).kv("id", d_->diagId).kv("mode", o.mode).kv("rate", o.rate).kv("channels", o.channels);
    j.kv("asked", d_->diagReq.frames).kv("granted", o.frames).kv("deviceBuffer", o.bufferFrames);
    j.kv("latencyMs", std::round(o.latencySec * 1e4) / 10);
  }
  j.kv("opens", static_cast<double>(d_->opens)).kv("losses", static_cast<double>(d_->losses));
  j.kv("callbacks", static_cast<double>(d_->callbacks.load())).kv("late", static_cast<double>(d_->late.load()));
  j.kv("longestMs", std::round(static_cast<double>(d_->maxBusyNs.load()) / 1e4) / 100);
  j.kv("wentSilent", static_cast<double>(d_->wentSilent.load()));
  j.kv("error", d_->lastError).kvRaw("outputs", outputs).end();
  return j.take();
}

void AudioOut::render(float *out, std::uint32_t frames) { d_->render(out, frames); }
void AudioOut::prepare(std::uint32_t ch, double rate, std::uint32_t buffer, double latencySec) {
  d_->prepare(ch, rate, buffer, latencySec);
}

}  // namespace winio
