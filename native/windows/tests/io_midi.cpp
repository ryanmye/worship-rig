// MIDI without a port: the callback's own function, ids, a port another program holds, hot-plug, clock out on time.
#include <algorithm>
#include <map>
#include <set>

#include "io_util.h"
#include "runtime/rt_guard.h"

using winio::MidiInPort;
using winio::MidiOpen;
using winio::MidiPortInfo;

namespace {

struct Ports {
  std::mutex mu;
  std::vector<MidiPortInfo> in, out;
  std::set<std::string> busy;  // names another program holds
  std::function<void(std::string)> changed;
  std::map<std::string, MidiInPort *> open;  // by path or name
  int opens = 0, closes = 0;
  std::vector<MidiInPort *> ever;
  struct Sent {
    std::vector<std::uint8_t> bytes;
    std::uint64_t at;
  };
  std::vector<Sent> sent;
  std::atomic<int> closeMs{0};

  static std::string key(const MidiPortInfo &p) { return p.path.empty() ? p.name : p.path; }
  void press(const std::string &k, std::uint32_t packed, unsigned msg = winio::kMimData) {
    MidiInPort *p = nullptr;
    {
      std::lock_guard<std::mutex> lk(mu);
      if (open.count(k)) p = open[k];
    }
    if (p) winio::onMidiIn(p, msg, packed);
  }
  bool isOpen(const std::string &k) {
    std::lock_guard<std::mutex> lk(mu);
    return open.count(k) != 0;
  }
  void tell(const std::string &gone = "") {
    std::function<void(std::string)> f;
    {
      std::lock_guard<std::mutex> lk(mu);
      f = changed;
    }
    if (f) f(gone);
  }
};

class FakeMidi final : public winio::MidiApi {
 public:
  explicit FakeMidi(Ports &p) : p_(p) {}
  void init(std::function<void(std::string)> f) override {
    std::lock_guard<std::mutex> lk(p_.mu);
    p_.changed = std::move(f);
  }
  void uninit() override {
    std::lock_guard<std::mutex> lk(p_.mu);
    p_.changed = nullptr;
  }
  std::vector<MidiPortInfo> inputs() override {
    std::lock_guard<std::mutex> lk(p_.mu);
    return p_.in;
  }
  std::vector<MidiPortInfo> outputs() override {
    std::lock_guard<std::mutex> lk(p_.mu);
    return p_.out;
  }
  MidiOpen openIn(std::size_t, const MidiPortInfo &want, MidiInPort *port, void **h, std::string *err) override {
    std::lock_guard<std::mutex> lk(p_.mu);
    if (p_.busy.count(want.name)) {
      *err = "Windows error 4";
      return MidiOpen::kBusy;
    }
    auto *k = new std::string(Ports::key(want));
    p_.open[*k] = port;
    p_.ever.push_back(port);
    ++p_.opens;
    *h = k;
    return MidiOpen::kOk;
  }
  void closeIn(void *h) override {
    std::this_thread::sleep_for(std::chrono::milliseconds(p_.closeMs));
    std::lock_guard<std::mutex> lk(p_.mu);
    auto *k = static_cast<std::string *>(h);
    p_.open.erase(*k);
    delete k;
    ++p_.closes;
  }
  MidiOpen openOut(std::size_t, const MidiPortInfo &want, void **h, std::string *) override {
    std::lock_guard<std::mutex> lk(p_.mu);
    if (p_.busy.count(want.name)) return MidiOpen::kBusy;
    *h = this;
    return MidiOpen::kOk;
  }
  void closeOut(void *) override {}
  bool send(void *, const std::uint8_t *b, std::size_t n) override {
    std::lock_guard<std::mutex> lk(p_.mu);
    p_.sent.push_back({{b, b + n}, winio::nowNs()});
    return true;
  }

 private:
  Ports &p_;
};

struct MidiRig : Rig {
  explicit MidiRig(Ports &p, winio::MidiTimings t = quickMidi())
      : Rig(winio::makeNullAudioDriver(), std::make_unique<FakeMidi>(p), quickAudio(), t) {}
  void listen(const std::vector<std::string> &ids) {
    std::string m = R"({"v":1,"op":"midi","action":"listen","id":9,"ids":[)";
    for (std::size_t i = 0; i < ids.size(); ++i) m += (i ? ",\"" : "\"") + ids[i] + "\"";
    post(m + "]}");
  }
};

MidiPortInfo port(const char *name, const char *path = "") { return {name, path, 0xFFFF, 0xFFFF}; }
std::string idOf(char kind, const MidiPortInfo &p) { return winio::MidiIds().assign(kind, {p})[0].id; }

constexpr std::uint32_t kNoteOn = 0x643C90;  // 90 3C 64

}  // namespace

TEST_SUITE("io-midi") {
  TEST_CASE("ids: the same after a restart, in another socket, and in any order; twins keep theirs") {
    const MidiPortInfo a = port("KeyLab 49", "usb#1"), a2 = port("KeyLab 49", "usb#2"), b = port("Pedals", "usb#3");
    winio::MidiIds one, two;
    const auto x = one.assign('i', {a, a2, b});
    const auto y = two.assign('i', {b, a2, a});
    CHECK(x[0].id == y[2].id);
    CHECK(x[1].id == y[1].id);
    CHECK(x[2].id == y[0].id);
    CHECK(x[0].id != x[1].id);
    CHECK(x[0].name == "KeyLab 49");
    CHECK(x[1].name == "KeyLab 49 (2)");
    CHECK(idOf('i', port("KeyLab 49", "usb#77")) == x[0].id);   // another socket
    CHECK(idOf('i', port("2- KeyLab 49", "usb#77")) == x[0].id);  // and Windows' number for it
    CHECK(idOf('o', a) != x[0].id);                             // in and out never share one
    const auto left = one.assign('i', {a2, b});  // the first twin is pulled: the second stays itself
    CHECK(left[0].id == x[1].id);
    CHECK(left[0].name == "KeyLab 49 (2)");
    const auto back = one.assign('i', {port("KeyLab 49", "usb#9"), a2, b});
    CHECK(back[0].id == x[0].id);
    const auto noPath = one.assign('i', {port("Old"), port("Old")});
    CHECK(noPath[0].id != noPath[1].id);
    CHECK(one.assign('i', {port("")})[0].name == "MIDI input");
    CHECK(one.assign('i', {port("2- ")})[0].name == "2- ");
  }

  TEST_CASE("bytes out: running status, real-time in the middle, SysEx whole, stray data dropped") {
    const std::uint8_t b[] = {0x12, 0x90, 60, 100, 62, 0xF8, 101, 0xC0, 5, 0xF0, 1, 2, 0xFE, 3, 0xF7, 64, 0xB0, 1, 2, 0xF1};
    const auto m = winio::splitMidi(b, sizeof b);
    using V = std::vector<std::uint8_t>;
    REQUIRE(m.size() == 7);
    CHECK(m[0] == V{0x90, 60, 100});
    CHECK(m[1] == V{0xF8});
    CHECK(m[2] == V{0x90, 62, 101});
    CHECK(m[3] == V{0xC0, 5});
    CHECK(m[4] == V{0xFE});
    CHECK(m[5] == V{0xF0, 1, 2, 3, 0xF7});
    CHECK(m[6] == V{0xB0, 1, 2});
    CHECK(winio::splitMidi(b, 0).empty());
  }

  TEST_CASE("notes of two keyboards reach the engine, each from its own port; nothing else does") {
    Ports p;
    p.in = {port("Keys", "k"), port("Pads", "p"), port("Other", "o")};
    MidiRig r(p);
    REQUIRE(r.events.waitFor("\"name\":\"Pads\""));
    const std::string keys = idOf('i', p.in[0]), pads = idOf('i', p.in[1]);
    r.listen({keys, pads});
    REQUIRE(eventually([&] { return p.isOpen("k") && p.isOpen("p"); }));
    CHECK_FALSE(p.isOpen("o"));  // a port nobody asked for stays free for other programs
    p.press("k", kNoteOn);
    CHECK(r.events.waitFor("\"port\":\"" + keys + "\",\"data\":[144,60,100]"));
    p.press("p", 0x05C9);  // C9 05: two bytes
    CHECK(r.events.waitFor("\"port\":\"" + pads + "\",\"data\":[201,5]"));
    r.events.clear();
    p.press("k", 0x3C64);                         // data without a status byte
    p.press("k", 0xF0);                           // SysEx never comes as a short message
    p.press("k", 0xFFFF90);                       // status bytes where data belongs
    p.press("k", kNoteOn, winio::kMimLongData);   // no buffer was given
    p.press("k", kNoteOn, winio::kMimError);
    p.press("k", kNoteOn, winio::kMimClose);
    p.press("k", 0x003C90);
    CHECK(r.events.waitFor("[144,60,0]"));
    CHECK(r.events.count("\"type\":\"msg\"") == 1);
    r.listen({keys});
    CHECK(eventually([&] { return !p.isOpen("p"); }));
    CHECK(win_io_diag(r.io).find("\"messages\":2") != std::string::npos);
  }

  TEST_CASE("a flood from the driver's thread: no allocation in the callback's way, nothing hangs") {
    Ports p;
    p.in = {port("Keys", "k")};
    MidiRig r(p);
    r.listen({idOf('i', p.in[0])});
    REQUIRE(eventually([&] { return p.isOpen("k"); }));
    MidiInPort *in = nullptr;
    {
      std::lock_guard<std::mutex> lk(p.mu);
      in = p.open["k"];
    }
    const long before = g_rtAllocs;
    {
      rig::rt::RenderScope counted;  // the same trap as the audio callback's
      for (int i = 0; i < 20000; ++i) winio::onMidiIn(in, winio::kMimData, i & 1 ? 0x003C90u : kNoteOn);
    }
    CHECK(g_rtAllocs == before);
    CHECK(in->messages.load() == 20000);
  }

  TEST_CASE("a keyboard another program holds: reported, said once, and taken when it is free") {
    Ports p;
    p.in = {port("Keys", "k"), port("Pads", "p")};
    p.busy = {"Keys"};
    MidiRig r(p);
    const std::string keys = idOf('i', p.in[0]);
    r.listen({keys, idOf('i', p.in[1])});
    CHECK(r.log.waitFor("Keys is in use by another program"));
    CHECK(eventually([&] { return p.isOpen("p"); }));  // the others play
    CHECK(eventually([&] { return win_io_diag(r.io).find("\"state\":\"in use by another program\"") != std::string::npos; }));
    CHECK(r.events.waitFor("\"busy\":true"));
    std::this_thread::sleep_for(std::chrono::milliseconds(150));
    CHECK(r.log.count("in use by another program") == 1);
    r.events.clear();
    {
      std::lock_guard<std::mutex> lk(p.mu);
      p.busy.clear();
    }
    CHECK(eventually([&] { return p.isOpen("k"); }));
    CHECK(r.events.waitFor("\"type\":\"ports\""));
    CHECK_FALSE(r.events.has("\"busy\":true"));
    p.press("k", kNoteOn);
    CHECK(r.events.waitFor("[144,60,100]"));
  }

  TEST_CASE("pulled and put back: gone, then playing again; also when both fall between two looks") {
    Ports p;
    const MidiPortInfo k = port("Keys", R"(\\?\usb#vid_1#7&2#{6994ad04-93ef-11d0-a3cc-00a0c9223196}\global)");
    p.in = {k};
    MidiRig r(p);
    r.listen({idOf('i', k)});
    REQUIRE(eventually([&] { return p.isOpen(k.path); }));
    r.events.clear();
    {
      std::lock_guard<std::mutex> lk(p.mu);
      p.in.clear();
    }
    CHECK(r.events.waitFor("\"ports\":[]"));
    CHECK(eventually([&] { return !p.isOpen(k.path); }));
    {
      std::lock_guard<std::mutex> lk(p.mu);
      p.in = {k};
    }
    p.tell();
    CHECK(eventually([&] { return p.isOpen(k.path); }));
    int n = 0;
    {
      std::lock_guard<std::mutex> lk(p.mu);
      n = p.opens;
    }
    // still in the list, but its handle is dead; Windows names another interface of the same device, in capitals
    p.tell(R"(\\?\USB#VID_1#7&2#{65e8773d-8f56-11d0-a3b9-00a0c9223196}\global)");
    CHECK(eventually([&] {
      std::lock_guard<std::mutex> lk(p.mu);
      return p.opens == n + 1 && p.open.size() == 1;
    }));
    p.tell(R"(\\?\usb#vid_2#1#{6994ad04-93ef-11d0-a3cc-00a0c9223196})");  // another device: left alone
    std::this_thread::sleep_for(std::chrono::milliseconds(80));
    std::lock_guard<std::mutex> lk(p.mu);
    CHECK(p.opens == n + 1);
  }

  TEST_CASE("clock out: each message at its time, in order; long-past ticks after a sleep are left out") {
    Ports p;
    p.out = {port("Synth", "s")};
    MidiRig r(p);
    const std::string id = idOf('o', p.out[0]);
    REQUIRE(r.events.waitFor("\"kind\":\"output\""));
    const std::uint64_t t0 = winio::nowNs() + 50000000u;
    const std::uint8_t clock = 0xF8, startByte = 0xFA;
    for (int i = 7; i >= 0; --i) r.host.midi_send(r.host.user, id.c_str(), &clock, 1, t0 + static_cast<std::uint64_t>(i) * 10000000u);
    r.host.midi_send(r.host.user, id.c_str(), &startByte, 1, 0);
    r.host.midi_send(r.host.user, id.c_str(), &clock, 1, 1);  // from before the sleep
    r.host.midi_send(r.host.user, "nobody", &clock, 1, 0);
    CHECK(eventually([&] {
      std::lock_guard<std::mutex> lk(p.mu);
      return p.sent.size() == 9;
    }));
    std::lock_guard<std::mutex> lk(p.mu);
    REQUIRE(p.sent.size() == 9);
    CHECK(p.sent[0].bytes[0] == 0xFA);
    double worst = 0;
    for (std::size_t i = 1; i < 9; ++i) {
      const std::uint64_t due = t0 + (i - 1) * 10000000u;
      CHECK(p.sent[i].at + 1000000u >= due);  // never early
      worst = std::max(worst, (static_cast<double>(p.sent[i].at) - static_cast<double>(due)) / 1e6);
    }
    MESSAGE("latest clock tick: " << worst << " ms after its time");
    CHECK(worst < 60);  // a shared build machine; the number above is the interesting one
  }

  TEST_CASE("detach closes every port, and a driver's late callback finds nobody") {
    Ports p;
    p.in = {port("Keys", "k")};
    MidiRig r(p);
    r.listen({idOf('i', p.in[0])});
    REQUIRE(eventually([&] { return p.isOpen("k"); }));
    MidiInPort *late = p.ever[0];
    win_io_detach(r.io);
    CHECK_FALSE(p.isOpen("k"));
    CHECK(p.opens == p.closes);
    rig_destroy(r.e);
    r.e = nullptr;
    r.events.clear();
    late->listening = true;  // the worst driver
    winio::onMidiIn(late, winio::kMimData, kNoteOn);
    const std::uint8_t b = 0xF8;
    r.host.midi_send(r.host.user, "x", &b, 1, 0);
    r.host.midi_listen(r.host.user, "[\"x\"]");
    p.tell();
    CHECK(r.events.text().empty());
  }

  TEST_CASE("a driver that takes too long to close is left behind; the keyboard's last notes find nobody") {
    static Ports p;  // the thread left behind still closes it
    p.in = {port("Keys", "k")};
    MidiRig r(p, {20, 40, 50});
    r.listen({idOf('i', p.in[0])});
    REQUIRE(eventually([&] { return p.isOpen("k"); }));
    p.closeMs = 400;
    const auto t0 = std::chrono::steady_clock::now();
    r.close();
    CHECK(std::chrono::steady_clock::now() - t0 < std::chrono::milliseconds(350));
    r.events.clear();
    p.press("k", kNoteOn);
    CHECK(r.events.text().empty());
    CHECK(eventually([&] { return !p.isOpen("k"); }));
  }

#ifdef _WIN32
  TEST_CASE("Windows' own MIDI: with or without ports, it answers and closes") {
    WinIoOptions o;
    o.null_audio = true;
    Rig r(win_io_create(o));
    CHECK(r.events.waitFor("\"type\":\"ports\""));
    MESSAGE(win_io_diag(r.io));
  }
#endif
}
