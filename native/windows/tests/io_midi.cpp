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
    std::string port;  // by path or name
  };
  std::vector<Sent> sent;
  std::map<std::string, int> slow;  // ms each message takes on that port
  std::set<std::string> broken;     // takes nothing more until it is opened again
  std::vector<std::string> outOpens, outCloses;
  std::vector<Sent> on(const std::string &k) {
    std::lock_guard<std::mutex> lk(mu);
    std::vector<Sent> l;
    for (const Sent &x : sent)
      if (x.port == k) l.push_back(x);
    return l;
  }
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
    auto *k = new std::string(Ports::key(want));
    p_.outOpens.push_back(*k);
    p_.broken.erase(*k);
    *h = k;
    return MidiOpen::kOk;
  }
  void closeOut(void *h) override {
    std::lock_guard<std::mutex> lk(p_.mu);
    auto *k = static_cast<std::string *>(h);
    p_.outCloses.push_back(*k);
    delete k;
  }
  bool send(void *h, const std::uint8_t *b, std::size_t n) override {
    const std::string k = *static_cast<std::string *>(h);
    const std::uint64_t at = winio::nowNs();
    int ms = 0;
    {
      std::lock_guard<std::mutex> lk(p_.mu);
      if (p_.broken.count(k)) return false;
      p_.sent.push_back({{b, b + n}, at, k});
      ms = p_.slow.count(k) ? p_.slow[k] : 0;
    }
    if (ms) std::this_thread::sleep_for(std::chrono::milliseconds(ms));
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

  TEST_CASE("notes to a synth: never early, and how late") {
    Ports p;
    p.out = {port("Synth", "s")};
    MidiRig r(p);
    const std::string id = idOf('o', p.out[0]);
    REQUIRE(r.events.waitFor("\"kind\":\"output\""));
    // handed over 3 ms ahead, as the engine does, at uneven distances of 2 to 9 ms
    std::vector<std::uint64_t> due;
    std::uint64_t t = winio::nowNs() + 20000000u;
    for (int i = 0; i < 400; ++i) {
      t += 2000000u + static_cast<std::uint64_t>(i * 7919 % 7000) * 1000u;
      due.push_back(t);
      while (winio::nowNs() + 3000000u < t) std::this_thread::sleep_for(std::chrono::microseconds(200));
      const std::uint8_t on[3] = {0x90, static_cast<std::uint8_t>(i % 128), 100};
      r.host.midi_send(r.host.user, id.c_str(), on, 3, t);
    }
    REQUIRE(eventually([&] { return p.on("s").size() == 400; }));
    const auto got = p.on("s");
    std::vector<double> late;
    for (std::size_t i = 0; i < 400; ++i) {
      CHECK(got[i].bytes[1] == i % 128);
      CHECK(got[i].at >= due[i]);
      late.push_back((static_cast<double>(got[i].at) - static_cast<double>(due[i])) / 1e6);
    }
    std::sort(late.begin(), late.end());
    MESSAGE("a note reaches the driver after its time by: median " << late[200] << " ms, 95 in 100 under " << late[380] << " ms, 99 under "
                                                                   << late[396] << " ms, worst " << late[399] << " ms");
    CHECK(late[200] < 3);  // on a shared build machine
  }

  TEST_CASE("the engine's own notes to a synth: program first, each on time, everything off when the app quits") {
    Ports p;
    p.out = {port("Juno", "j")};
    MidiRig r(p);
    REQUIRE(r.events.waitFor("\"name\":\"Juno\""));
    r.start(",\"bufferFrames\":128");
    REQUIRE(r.events.waitFor("\"state\":\"running\""));
    r.post(R"({"v":1,"op":"prepare","id":3,"patch":{"slots":[{"instrument":{"type":"test","id":"sine"},"gain":1,"params":{},)"
           R"("midiOut":{"port":"Juno","channel":2,"program":5}},null,null,null]}})");
    REQUIRE(r.events.waitFor("\"token\":1"));
    r.post(R"({"v":1,"op":"commit","id":4,"token":1})");
    CHECK(eventually([&] { return !p.on("j").empty(); }));
    std::vector<std::uint64_t> pressed;
    for (int i = 0; i < 20; ++i) {
      pressed.push_back(winio::nowNs());
      r.post(R"({"v":1,"op":"play","e":"on","n":)" + std::to_string(40 + i) + R"(,"vel":100})");
      std::this_thread::sleep_for(std::chrono::milliseconds(13));
      r.post(R"({"v":1,"op":"play","e":"off","n":)" + std::to_string(40 + i) + "}");
      std::this_thread::sleep_for(std::chrono::milliseconds(7));
    }
    r.post(R"({"v":1,"op":"play","e":"on","n":90,"vel":100})");  // held when the app quits
    const auto notes = [&](int status) {
      std::vector<Ports::Sent> l;
      for (const auto &x : p.on("j"))
        if (x.bytes[0] == status) l.push_back(x);
      return l;
    };
    REQUIRE(eventually([&] { return notes(0x91).size() == 21; }));
    REQUIRE(eventually([&] { return notes(0x81).size() == 20; }));
    CHECK(p.on("j")[0].bytes == std::vector<std::uint8_t>{0xC1, 4});
    std::vector<double> after;
    for (int i = 0; i < 20; ++i) {
      const auto k = static_cast<std::size_t>(i);
      CHECK(notes(0x91)[k].bytes[1] == 40 + i);
      CHECK(notes(0x81)[k].bytes[1] == 40 + i);
      CHECK(notes(0x81)[k].at > notes(0x91)[k].at);
      after.push_back((static_cast<double>(notes(0x91)[k].at) - static_cast<double>(pressed[k])) / 1e6);
    }
    std::sort(after.begin(), after.end());
    MESSAGE("a played key reaches the synth's driver after: median " << after[10] << " ms, least " << after[0] << ", most " << after[19]);
    r.post(R"({"v":1,"op":"midi","action":"close"})");
    win_io_detach(r.io);
    CHECK(notes(0x81).size() == 21);
    CHECK(notes(0x81).back().bytes[1] == 90);
  }

  TEST_CASE("a note's end that goes at once never overtakes the note that is still waiting; no tick of now is lost") {
    Ports p;
    p.out = {port("Synth", "s")};
    p.slow["s"] = 30;  // the thread is busy meanwhile
    MidiRig r(p);
    const std::string id = idOf('o', p.out[0]);
    REQUIRE(r.events.waitFor("\"kind\":\"output\""));
    const std::uint8_t clock = 0xF8, on[3] = {0x90, 60, 100}, off[3] = {0x80, 60, 64};
    r.host.midi_send(r.host.user, id.c_str(), &clock, 1, 0);
    CHECK(eventually([&] { return p.on("s").size() == 1; }));
    r.host.midi_send(r.host.user, id.c_str(), on, 3, winio::nowNs());
    r.host.midi_send(r.host.user, id.c_str(), off, 3, 0);
    REQUIRE(eventually([&] { return p.on("s").size() == 3; }));
    CHECK(p.on("s")[1].bytes[0] == 0x90);
    CHECK(p.on("s")[2].bytes[0] == 0x80);
  }

  TEST_CASE("two synths, twins by name: each gets its own, and a slow one doesn't hold the other up") {
    Ports p;
    p.out = {port("Synth", "a"), port("Synth", "b")};
    p.slow["a"] = 300;
    MidiRig r(p);
    REQUIRE(r.events.waitFor("Synth (2)"));
    winio::MidiIds ids;
    const auto n = ids.assign('o', p.out);
    std::vector<std::uint8_t> dump(3000, 1);  // a long message: whole, to its own port
    dump.front() = 0xF0;
    dump.back() = 0xF7;
    r.host.midi_send(r.host.user, n[0].id.c_str(), dump.data(), dump.size(), 0);
    CHECK(eventually([&] { return p.on("a").size() == 1; }));
    const std::uint8_t on[3] = {0x91, 64, 90};
    const std::uint64_t t0 = winio::nowNs();
    r.host.midi_send(r.host.user, n[1].id.c_str(), on, 3, t0 + 5000000u);
    REQUIRE(eventually([&] { return p.on("b").size() == 1; }));
    CHECK(p.on("b")[0].at < t0 + 200000000u);
    CHECK(p.on("a")[0].bytes == dump);
    CHECK(p.on("b")[0].bytes == std::vector<std::uint8_t>(on, on + 3));
  }

  TEST_CASE("a synth pulled and put back between two looks: the engine hears both, and it is opened anew") {
    Ports p;
    const MidiPortInfo s = port("Synth", R"(\\?\usb#vid_1#7&2#{6994ad04-93ef-11d0-a3cc-00a0c9223196}\global)");
    p.out = {s};
    MidiRig r(p);
    const std::string id = idOf('o', s);
    REQUIRE(r.events.waitFor("\"kind\":\"output\""));
    const std::uint8_t on[3] = {0x90, 60, 100};
    r.host.midi_send(r.host.user, id.c_str(), on, 3, 0);
    REQUIRE(eventually([&] { return p.on(s.path).size() == 1; }));
    r.events.clear();
    p.tell(s.path);
    CHECK(r.events.waitFor("\"ports\":[]"));
    CHECK(r.events.waitFor("\"kind\":\"output\""));
    CHECK(eventually([&] {
      std::lock_guard<std::mutex> lk(p.mu);
      return p.outCloses.size() == 1;
    }));
    r.host.midi_send(r.host.user, id.c_str(), on, 3, 0);
    CHECK(eventually([&] { return p.on(s.path).size() == 2; }));
    std::lock_guard<std::mutex> lk(p.mu);
    CHECK(p.outOpens.size() == 2);
  }

  TEST_CASE("a synth another program holds: said on the page, played when it is free, and set up again") {
    Ports p;
    p.out = {port("Synth", "s")};
    p.busy = {"Synth"};
    MidiRig r(p);
    const std::string id = idOf('o', p.out[0]);
    REQUIRE(r.events.waitFor("\"kind\":\"output\""));
    const std::uint8_t on[3] = {0x90, 60, 100};
    r.host.midi_send(r.host.user, id.c_str(), on, 3, 0);
    CHECK(r.events.waitFor("\"busy\":true"));
    CHECK(r.log.waitFor("Synth is in use by another program"));
    {
      std::lock_guard<std::mutex> lk(p.mu);
      p.busy.clear();
    }
    r.events.clear();
    CHECK(eventually([&] {
      r.host.midi_send(r.host.user, id.c_str(), on, 3, 0);
      return !p.on("s").empty();
    }));
    CHECK(r.events.waitFor("\"ports\":[]"));  // gone and back: the engine sends its program and pedal
    CHECK(r.events.waitFor("\"kind\":\"output\""));
    CHECK(r.log.count("in use by another program") == 1);
  }

  TEST_CASE("a synth that takes nothing any more is opened again") {
    Ports p;
    p.out = {port("Synth", "s")};
    MidiRig r(p);
    const std::string id = idOf('o', p.out[0]);
    REQUIRE(r.events.waitFor("\"kind\":\"output\""));
    const std::uint8_t on[3] = {0x90, 60, 100};
    r.host.midi_send(r.host.user, id.c_str(), on, 3, 0);
    REQUIRE(eventually([&] { return p.on("s").size() == 1; }));
    {
      std::lock_guard<std::mutex> lk(p.mu);
      p.broken = {"s"};
    }
    r.host.midi_send(r.host.user, id.c_str(), on, 3, 0);
    CHECK(r.log.waitFor("Synth takes no MIDI"));
    CHECK(eventually([&] {
      r.host.midi_send(r.host.user, id.c_str(), on, 3, 0);
      return p.on("s").size() > 1;
    }));
  }

  TEST_CASE("the app ends: what is on its way still goes, and nothing rings on in the synth") {
    Ports p;
    p.out = {port("Synth", "s")};
    MidiRig r(p);
    const std::string id = idOf('o', p.out[0]);
    REQUIRE(r.events.waitFor("\"kind\":\"output\""));
    const auto send = [&](std::uint8_t a, std::uint8_t b, std::uint8_t c, std::uint64_t at) {
      const std::uint8_t m[3] = {a, b, c};
      r.host.midi_send(r.host.user, id.c_str(), m, 3, at);
    };
    const std::uint64_t now = winio::nowNs();
    const std::uint8_t clock = 0xF8;
    send(0x90, 60, 100, now);
    send(0x92, 72, 100, now);
    send(0xB2, 64, 127, now);
    send(0x80, 60, 64, now + 60000000u);
    r.host.midi_send(r.host.user, id.c_str(), &clock, 1, now + 70000000u);
    send(0x90, 61, 100, now + 5000000000u);  // far off: never
    CHECK(eventually([&] { return p.on("s").size() == 3; }));
    win_io_detach(r.io);
    const auto got = p.on("s");
    using V = std::vector<std::uint8_t>;
    REQUIRE(got.size() == 6);
    CHECK(got[3].bytes == V{0x80, 60, 64});
    CHECK(got[3].at >= now + 60000000u);
    CHECK(got[4].bytes == V{0x82, 72, 64});
    CHECK(got[5].bytes == V{0xB2, 64, 0});
    CHECK(p.outCloses.size() == 1);
  }

  TEST_CASE("quitting with a key, the pedal and the pitch wheel held: the engine's goodbye is sent before the port closes") {
    using V = std::vector<std::uint8_t>;
    Ports p;
    p.out = {port("Synth", "s")};
    MidiRig r(p);
    REQUIRE(r.events.waitFor("\"kind\":\"output\""));
    const auto heard = [&](const V &b) {
      for (const auto &m : p.on("s"))
        if (m.bytes == b) return true;
      return false;
    };
    r.start();
    r.events.clear();
    r.post(R"({"v":1,"op":"prepare","id":20,"patch":{"slots":[{"instrument":{"type":"synth","id":"warm-pad"},)"
           R"("midiOut":{"port":"Synth","channel":3,"program":12}}]}})");
    REQUIRE(r.events.waitFor("\"token\":"));
    const std::string t = r.events.text();
    r.post(R"({"v":1,"op":"commit","id":21,"token":)" + std::to_string(std::atoi(t.c_str() + t.find("\"token\":") + 8)) + "}");
    CHECK(eventually([&] { return heard({0xC2, 11}); }));
    r.post(R"({"v":1,"op":"play","e":"pedal","down":true})");
    r.post(R"({"v":1,"op":"play","e":"bend","x":1})");
    r.post(R"({"v":1,"op":"play","e":"on","n":60,"vel":100})");
    CHECK(eventually([&] { return heard({0x92, 60, 100}) && heard({0xB2, 64, 127}) && heard({0xE2, 127, 127}); }));
    {
      std::lock_guard<std::mutex> lk(p.mu);
      p.slow["s"] = 5;
      p.sent.clear();
    }
    // as App::finish does
    r.bye.ask(r.e);
    CHECK(r.bye.wait(5000));
    win_io_detach(r.io);
    CHECK(heard({0x82, 60, 64}));
    CHECK(heard({0xB2, 64, 0}));
    CHECK(heard({0xE2, 0, 64}));  // the port alone wouldn't know: this one comes from the engine
    CHECK(heard({0xB2, 123, 0}));
    winio::MidiGoodbye none;
    CHECK_FALSE(none.wait(5000));  // nobody was asked: no waiting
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
