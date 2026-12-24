// The sound output without a sound card: the callback under the allocation trap, miniaudio's silent device end to end,
// and a fake Windows whose devices come, go, die and change their rate.
#include <algorithm>
#include <cmath>
#include <map>
#include <vector>

#include "io_util.h"

using winio::OutputInfo;

namespace {

/** A PC's sound outputs, as the test sets them. Outlives the driver. */
struct World {
  std::mutex mu;
  std::vector<OutputInfo> outs;
  std::map<std::string, std::string> refuse;  // id -> why it won't open
  std::function<void()> changed;
  winio::AudioDriver::Render fn = nullptr;
  void *ctx = nullptr;
  std::string openId;
  std::atomic<bool> pump{false}, alive{false}, closed{true};
  std::atomic<int> opens{0};
  std::atomic<bool> dies{false};  // a stream ends as soon as it starts
  std::atomic<bool> hang{false};  // close() doesn't return
  winio::OpenRequest last;
  std::atomic<float> peak{0};

  void set(std::vector<OutputInfo> o, bool tell = true) {
    std::function<void()> f;
    {
      std::lock_guard<std::mutex> lk(mu);
      outs = std::move(o);
      const bool there = std::any_of(outs.begin(), outs.end(), [&](const OutputInfo &x) { return x.id == openId; });
      if (!there) pump = alive = false;  // pulled: Windows ends the stream
      f = changed;
    }
    if (tell && f) f();
  }
  winio::OpenRequest asked() {
    std::lock_guard<std::mutex> lk(mu);
    return last;
  }
  std::string playing() {
    std::lock_guard<std::mutex> lk(mu);
    return closed ? "" : openId;
  }
};

class FakeDriver final : public winio::AudioDriver {
 public:
  explicit FakeDriver(World &w) : w_(w) {}
  ~FakeDriver() override { close(); }
  void init(std::function<void()> f) override {
    std::lock_guard<std::mutex> lk(w_.mu);
    w_.changed = std::move(f);
  }
  void uninit() override {
    std::lock_guard<std::mutex> lk(w_.mu);
    w_.changed = nullptr;
  }
  std::vector<OutputInfo> list() override {
    std::lock_guard<std::mutex> lk(w_.mu);
    return w_.outs;
  }
  bool open(const winio::OpenRequest &r, Render fn, void *ctx, winio::Opened *out, std::string *err) override {
    std::lock_guard<std::mutex> lk(w_.mu);
    for (const OutputInfo &o : w_.outs) {
      if (o.id != r.id) continue;
      if (w_.refuse.count(o.id)) {
        *err = w_.refuse[o.id];
        return false;
      }
      out->name = o.name;
      out->mode = "fake";
      out->rate = o.rate;
      out->channels = std::min(o.channels, r.maxChannels);
      out->frames = std::max(r.frames, 128u);  // it grants no less
      out->bufferFrames = out->frames * 2;
      out->latencySec = out->bufferFrames / out->rate;
      w_.fn = fn;
      w_.ctx = ctx;
      w_.openId = o.id;
      w_.last = r;
      w_.closed = false;
      frames_ = out->frames;
      channels_ = out->channels;
      rate_ = o.rate;
      ++w_.opens;
      return true;
    }
    *err = "gone";
    return false;
  }
  bool start(std::string *) override {
    w_.pump = w_.alive = !w_.dies;
    running_ = true;
    th_ = std::thread([this] {
      std::vector<float> buf(frames_ * channels_);
      while (running_) {
        if (w_.pump) {
          w_.fn(w_.ctx, buf.data(), frames_);
          float p = 0;
          for (float x : buf) p = std::max(p, std::fabs(x));
          w_.peak = p;
        }
        std::this_thread::sleep_for(std::chrono::microseconds(1000000ll * frames_ / rate_));
      }
    });
    return true;
  }
  bool alive() override { return w_.alive; }
  void close() override {
    while (w_.hang) std::this_thread::sleep_for(std::chrono::milliseconds(1));
    running_ = false;
    if (th_.joinable()) th_.join();
    w_.closed = true;
    w_.alive = false;
  }
  const char *name() const override { return "fake"; }

 private:
  World &w_;
  std::thread th_;
  std::atomic<bool> running_{false};
  std::uint32_t frames_ = 0, channels_ = 0, rate_ = 0;
};

OutputInfo dev(const char *id, bool def, std::uint32_t rate = 48000, std::uint32_t ch = 2) {
  return {id, std::string("The ") + id, ch, rate, def};
}

struct FakeRig : Rig {
  explicit FakeRig(World &w, winio::AudioTimings t = quickAudio()) : Rig(std::make_unique<FakeDriver>(w), nullptr, t) {}
};

}  // namespace

TEST_SUITE("io-audio") {
  TEST_CASE("the callback: long calls in pieces, every channel written, no allocation; silence after detach") {
    World w;
    w.outs = {dev("card", true)};
    FakeRig r(w, {60000, 60000, 5, 20, 60, 40, 8000});  // no watching: the test stops the calls itself
    r.start();
    REQUIRE(r.events.waitFor("\"state\":\"running\""));
    r.post(R"({"v":1,"op":"prepare","id":3,"patch":{"slots":[{"instrument":{"type":"test","id":"sine"},)"
           R"("gain":1,"params":{"attack":0.002,"release":0.05}},null,null,null]}})");
    REQUIRE(r.events.waitFor("\"token\":1"));
    r.post(R"({"v":1,"op":"commit","id":4,"token":1})");
    REQUIRE(r.events.waitFor("\"committed\":true"));
    r.post(R"({"v":1,"op":"play","e":"on","n":69,"vel":100,"id":5})");
    CHECK(eventually([&] { return w.peak > 0.01f; }));  // the note comes out of the fake card

    w.pump = false;  // now the test is the audio thread
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    winio::AudioOut &a = win_io_audio(r.io);
    std::vector<float> out(9001 * 2);
    const long before = g_rtAllocs;
    float l = 0, rt = 0;
    for (std::uint32_t n : {1u, 64u, 127u, 441u, 4096u, 4097u, 9001u}) {
      std::fill(out.begin(), out.end(), -9.0f);
      a.render(out.data(), n);
      bool ok = true;
      for (std::uint32_t i = 0; i < n * 2; ++i) ok = ok && std::isfinite(out[i]) && out[i] > -4 && out[i] < 4;
      CHECK(ok);
      CHECK((n == 9001 || out[n * 2] == -9.0f));
      for (std::uint32_t i = 0; i < n; ++i) {
        l = std::max(l, std::fabs(out[2 * i]));
        rt = std::max(rt, std::fabs(out[2 * i + 1]));
      }
    }
    CHECK(l > 0.01f);
    CHECK(rt > 0.01f);
    CHECK(g_rtAllocs == before);
    CHECK(win_io_diag(r.io).find("\"wentSilent\":0") != std::string::npos);
    win_io_detach(r.io);
    std::fill(out.begin(), out.end(), -9.0f);
    a.render(out.data(), 512);  // a driver that calls once more
    CHECK(std::all_of(out.begin(), out.begin() + 1024, [](float x) { return x == 0.0f; }));
    a.render(out.data(), 512);
    CHECK(win_io_diag(r.io).find("\"wentSilent\":1") != std::string::npos);  // counted once, when it began
  }

  TEST_CASE("the silent device: starts, runs, takes a buffer size, restarts, stops") {
    WinIoOptions o;
    o.null_audio = o.null_midi = true;
    Rig r(win_io_create(o));
    r.start(R"(,"bufferFrames":256)");
    REQUIRE(r.events.waitFor("\"state\":\"running\""));
    CHECK(r.events.waitFor("\"bufferFrames\":256"));
    const double t0 = rig_engine_time(r.e);
    CHECK(eventually([&] { return rig_engine_time(r.e) > t0 + 0.2; }));
    r.events.clear();
    r.post(R"({"v":1,"op":"audio","action":"restart","bufferFrames":512,"id":3})");
    CHECK(r.events.waitFor("\"restarted\":true"));
    CHECK(r.events.waitFor("\"bufferFrames\":512"));
    const double t1 = rig_engine_time(r.e);
    CHECK(eventually([&] { return rig_engine_time(r.e) > t1 + 0.1; }));  // time goes on, never back
    r.post(R"({"v":1,"op":"get","what":"devices","id":4})");
    CHECK(r.events.waitFor("No sound card (silent)"));
    const std::string d = win_io_diag(r.io);
    CHECK(d.find("\"granted\":512") != std::string::npos);
    CHECK(d.find("\"running\":true") != std::string::npos);
    r.host.audio_stop(r.host.user);
    const double t2 = rig_engine_time(r.e);
    std::this_thread::sleep_for(std::chrono::milliseconds(60));
    CHECK(rig_engine_time(r.e) == t2);  // no call after stop has returned
  }

  TEST_CASE("follows the default output to a device with another rate and more outputs") {
    World w;
    w.outs = {dev("speakers", true), dev("interface", false, 44100, 8)};
    FakeRig r(w);
    r.start();
    REQUIRE(r.events.waitFor("\"deviceId\":\"speakers\""));
    r.events.clear();
    w.set({dev("speakers", false), dev("interface", true, 44100, 8)});
    CHECK(r.events.waitFor("\"devicesChanged\":true"));
    CHECK(r.events.waitFor("\"restarted\":true"));
    CHECK(r.events.waitFor("\"sampleRate\":44100"));
    CHECK(r.events.waitFor("\"channels\":8"));
    CHECK(w.playing() == "interface");
    const int n = w.opens;
    w.set(w.outs);  // a notice that changes nothing opens nothing
    std::this_thread::sleep_for(std::chrono::milliseconds(80));
    CHECK(w.opens == n);
  }

  TEST_CASE("the chosen output: kept when the default moves; pulled: the default takes over and it is said; back: used") {
    World w;
    w.outs = {dev("speakers", true), dev("interface", false)};
    FakeRig r(w);
    r.post(R"({"v":1,"op":"audio","action":"output","deviceId":"interface","id":2})");
    REQUIRE(r.events.waitFor("\"state\":\"running\""));
    CHECK(w.playing() == "interface");
    w.set({dev("speakers", false), dev("interface", false), dev("hdmi", true)});
    std::this_thread::sleep_for(std::chrono::milliseconds(80));
    CHECK(w.playing() == "interface");
    r.events.clear();
    w.set({dev("speakers", true)});
    CHECK(r.events.waitFor("The interface” is gone"));
    CHECK(r.events.waitFor("\"state\":\"running\""));
    CHECK(w.playing() == "speakers");
    CHECK(r.log.has("the chosen output isn't there"));
    w.set({dev("speakers", true), dev("interface", false)});
    CHECK(eventually([&] { return w.playing() == "interface"; }));
  }

  TEST_CASE("the last output pulled: said once, nothing runs, and sound returns by itself with the next one") {
    World w;
    w.outs = {dev("headset", true)};
    FakeRig r(w);
    r.start();
    REQUIRE(r.events.waitFor("\"state\":\"running\""));
    r.events.clear();
    w.set({});
    CHECK(r.events.waitFor("No sound output found"));
    CHECK(r.events.waitFor("\"state\":\"closed\""));
    std::this_thread::sleep_for(std::chrono::milliseconds(200));
    CHECK(r.log.count("No sound output found") == 1);  // it keeps looking without a line each time
    r.events.clear();
    w.set({dev("speakers", true)}, false);  // even if Windows sends no notice
    CHECK(r.events.waitFor("\"state\":\"running\""));
    const double t = rig_engine_time(r.e);
    CHECK(eventually([&] { return rig_engine_time(r.e) > t; }));
  }

  TEST_CASE("no output at all from the start: the engine answers, the app runs") {
    World w;
    FakeRig r(w);
    r.start();
    CHECK(r.events.waitFor("No sound output found"));
    CHECK(r.events.waitFor("\"re\":2"));
    r.post(R"({"v":1,"op":"get","what":"devices","id":7})");
    CHECK(r.events.waitFor("\"re\":7"));
    CHECK(win_io_diag(r.io).find("No sound output found") != std::string::npos);
  }

  TEST_CASE("Windows ends the stream (rate changed in its settings): opened again at the new rate") {
    World w;
    w.outs = {dev("speakers", true)};
    FakeRig r(w);
    r.start();
    REQUIRE(r.events.waitFor("\"state\":\"running\""));
    r.events.clear();
    {
      std::lock_guard<std::mutex> lk(w.mu);
      w.outs = {dev("speakers", true, 96000)};
    }
    w.pump = w.alive = false;  // no notice: found by looking
    CHECK(r.events.waitFor("Windows stopped the sound output"));
    CHECK(r.events.waitFor("\"sampleRate\":96000"));
  }

  TEST_CASE("a stream that says it runs but never calls (after sleep): opened again") {
    World w;
    w.outs = {dev("speakers", true)};
    FakeRig r(w);
    r.start();
    REQUIRE(r.events.waitFor("\"state\":\"running\""));
    const int n = w.opens;
    w.pump = false;
    CHECK(eventually([&] { return w.opens > n && w.pump; }));
    const double t = rig_engine_time(r.e);
    CHECK(eventually([&] { return rig_engine_time(r.e) > t; }));
  }

  TEST_CASE("a stream that dies as soon as it is opened isn't opened without end; sound returns when it holds") {
    World w;
    w.outs = {dev("speakers", true)};
    FakeRig r(w, {5, 60000, 5, 20, 200, 60000, 8000});  // every life here is a short one
    r.start();
    REQUIRE(r.events.waitFor("\"state\":\"running\""));
    w.dies = true;
    w.pump = w.alive = false;
    CHECK(r.log.waitFor("keeps stopping"));
    const int n = w.opens;
    std::this_thread::sleep_for(std::chrono::milliseconds(500));
    CHECK(w.opens - n <= 4);  // one in 200 ms
    CHECK(w.opens - n >= 1);
    r.events.clear();
    w.dies = false;
    CHECK(eventually([&] { return !w.closed && w.alive; }));
    CHECK(r.events.waitFor("\"state\":\"running\""));
  }

  TEST_CASE("channels go by number, whatever Windows calls them; mono gets both sides") {
    const float in[] = {1, 2, 3, 4, 5, 6, 7, 8};  // two frames of four
    float out[12];
    winio::fitChannels(in, 4, out, 6, 2);
    CHECK(std::vector<float>(out, out + 12) == std::vector<float>{1, 2, 3, 4, 0, 0, 5, 6, 7, 8, 0, 0});
    winio::fitChannels(in, 4, out, 2, 2);
    CHECK(std::vector<float>(out, out + 4) == std::vector<float>{1, 2, 5, 6});
    winio::fitChannels(in, 2, out, 1, 4);
    CHECK(std::vector<float>(out, out + 4) == std::vector<float>{1.5f, 3.5f, 5.5f, 7.5f});
  }

  TEST_CASE("the chosen output is held by another program: said in words, the default plays") {
    World w;
    w.outs = {dev("speakers", true), dev("interface", false)};
    w.refuse["interface"] = "The sound output won't open: another program is using it alone.";
    FakeRig r(w);
    r.post(R"({"v":1,"op":"audio","action":"output","deviceId":"interface","id":2})");
    CHECK(r.events.waitFor("\"state\":\"running\""));
    CHECK(w.playing() == "speakers");
    CHECK(r.log.has("another program is using it alone"));
    w.refuse["speakers"] = "The sound output won't open: Windows refused access to it.";
    r.events.clear();
    r.post(R"({"v":1,"op":"audio","action":"restart","id":3})");
    CHECK(r.events.waitFor("Windows refused access"));
    CHECK(r.events.waitFor("\"state\":\"closed\""));
  }

  TEST_CASE("stop from inside a notice doesn't hang") {
    World w;
    w.outs = {dev("speakers", true)};
    struct Ctx {
      WinIo *io = nullptr;
      std::atomic<int> stops{0};
    } c;
    WinIoOptions o;
    o.log_ctx = &c;
    o.log = [](void *u, const char *s) {  // runs on the audio thread of control
      auto *x = static_cast<Ctx *>(u);
      if (x->io && std::string(s).find("is gone") != std::string::npos && !x->stops++) win_io_audio(x->io).stop();
    };
    c.io = win_io_create_over(o, std::make_unique<FakeDriver>(w), nullptr, quickAudio(), quickMidi());
    Rig r(c.io);
    r.start();
    REQUIRE(r.events.waitFor("\"state\":\"running\""));
    w.set({});
    CHECK(eventually([&] { return c.stops > 0; }));
    CHECK(eventually([&] { return w.closed.load(); }));
    r.close();  // and it still closes
  }

  TEST_CASE("a driver that never closes: the app goes on, a waiting stop returns, the engine can go") {
    static World w;  // the thread left behind may still look at it
    w.outs = {dev("speakers", true)};
    FakeRig r(w, {10, 150, 5, 20, 60, 40, 100});
    r.start();
    REQUIRE(r.events.waitFor("\"state\":\"running\""));
    w.hang = true;
    std::atomic<bool> stopped{false};
    std::thread t([&] {
      r.host.audio_stop(r.host.user);
      stopped = true;
    });
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    win_io_detach(r.io);
    t.join();
    CHECK(stopped);
    CHECK(r.log.has("doesn't close"));
    r.close();  // the callback still runs, and finds no engine
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    w.hang = false;
    CHECK(eventually([&] { return w.closed.load(); }));
  }

  TEST_CASE("after detach nothing reaches the engine: late callbacks, notices, starts and stops") {
    World w;
    w.outs = {dev("speakers", true)};
    FakeRig r(w);
    r.start();
    REQUIRE(r.events.waitFor("\"state\":\"running\""));
    const auto fn = w.fn;
    void *ctx = w.ctx;
    const rig_host h = r.host;
    win_io_detach(r.io);
    CHECK(w.closed);
    const int n = w.opens;
    rig_destroy(r.e);  // whatever reached it now would crash
    r.e = nullptr;
    r.events.clear();
    float buf[256];
    fn(ctx, buf, 128);
    h.audio_start_frames(h.user, nullptr, 0, 2, 128);
    h.audio_stop(h.user);
    w.set({});
    std::this_thread::sleep_for(std::chrono::milliseconds(60));
    CHECK(w.opens == n);
    CHECK(r.events.text().empty());
  }

  TEST_CASE("mono, 4 and 16 outputs; a duration instead of a size; the size that was granted is the one reported") {
    World w;
    w.outs = {dev("speakers", true, 48000, 4)};
    FakeRig r(w);
    r.start(R"(,"bufferFrames":64)");
    CHECK(r.events.waitFor("\"channels\":4"));
    CHECK(r.events.waitFor("\"bufferFrames\":128"));
    CHECK(w.asked().frames == 64);
    r.host.audio_start(r.host.user, "", 0.01, 2);
    CHECK(eventually([&] { return w.asked().frames == 480 && !w.closed; }));
    CHECK(w.asked().maxChannels == 2);
  }

#ifdef _WIN32
  TEST_CASE("Windows' own sound system: with or without a card, it answers and closes") {
    WinIoOptions o;
    Lines log;
    o.log = [](void *c, const char *s) { static_cast<Lines *>(c)->add(s, std::char_traits<char>::length(s)); };
    o.log_ctx = &log;
    o.null_midi = true;
    {
      Rig r(win_io_create(o));
      r.start();
      CHECK(eventually([&] { return r.events.has("\"state\":\"running\"") || r.events.has("\"state\":\"closed\""); }, 8000));
      std::this_thread::sleep_for(std::chrono::milliseconds(300));
      MESSAGE(win_io_diag(r.io));
      const auto t0 = std::chrono::steady_clock::now();
      r.close();
      CHECK(std::chrono::steady_clock::now() - t0 < std::chrono::seconds(5));
    }
    MESSAGE(log.text());
  }
#endif
}
