// Bus v2 for the full remote (D49; native/docs/lanes/REMOTE-FULL.md §4.7, §4.9, §4.10, §4.5): the pure pieces the
// remote server uses, with no sockets, so each rule is unit-tested on plain values with an injected clock and RNG
// (tests/hostkit/test_remote_v2.cpp):
// - message classification and the tier / Lock gate (the page checks again: shared/remote-ops.js tierError);
// - the device registry: one device per paired token, its name, the address it paired from (R3), its tier and the
//   trust machine (control → pending with a 2-digit check number → trusted, only through allow(), which only the
//   Mac's Settings click reaches: R2), rate buckets per message kind (R8);
// - the feed: the last snapshot, a ring of recent patches for `hello.have` catch-up, the last ctl;
// - meter subscriptions and their union (the page reads only what some remote shows).
// Nothing is saved: tiers live with the token in memory (D45, D49). Single-threaded: Server calls it under its lock.
#pragma once
#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <list>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace rig::hostkit::remote::v2 {

enum class Tier : std::uint8_t { Control, Trusted };
const char *tierName(Tier t);

/** Limits (REMOTE-FULL §4.9, R8). Defaults are the shipped values; tests shrink some. */
struct V2Limits {
  std::size_t controlMessageMax = 4096;          // a control device's messages (D34's size)
  std::size_t trustedMessageMax = 256 * 1024;    // a trusted device's (a 64 K-character chart is ≤ ~200 KB)
  std::size_t bigMessage = 16 * 1024;            // over this: the "big" bucket
  double bigPerSec = 0.2, bigBurst = 2;          // 2 per 10 s
  double opPerSec = 40, opBurst = 80;            // trusted op / act
  double cmdPerSec = 10, cmdBurst = 20;          // page commands (D34's)
  double panicPerSec = 5, panicBurst = 10;       // PANIC's own bucket: never rate-limited away by other traffic
  double snapPerSec = 0.2, snapBurst = 1;        // get snapshot: 1 per 5 s per device
  double anyPerSec = 120, anyBurst = 240;        // every message of one device (over it the socket closes)
  std::int64_t trustPendingMs = 120000;          // an Allow request waits this long
  std::size_t nameMax = 40;                      // code points
  std::size_t ringPatches = 256;                 // patches kept for catch-up
  std::size_t ringBytes = 1024 * 1024;
  std::size_t snapshotMax = 4 * 1024 * 1024;     // what the page may publish
  std::size_t publishMax = 512 * 1024;           // any other page message
};

// ---- messages from a device

enum class Kind : std::uint8_t { Hello, Cmd, Get, Trust, Sub, Op, Act, Ping, Bad };

struct Message {
  Kind kind = Kind::Bad;
  std::string t;            // the type as sent
  std::string id;           // "" when absent or not a valid id ([A-Za-z0-9_-]{1,32})
  std::string cmd;          // cmd: the page command
  std::string what;         // get
  bool want = false;        // trust
  std::optional<std::uint64_t> have;  // hello
  std::string name;         // hello (raw; see cleanName)
  // sub
  std::uint32_t slots = 0;  // bit i = slot i
  bool out = false, rta = false;
  bool subOk = false;
};

/** Parse one device message (a JSON object with a string `t`, nested at most 64 deep). Kind::Bad otherwise. */
Message parseMessage(std::string_view payload);

/**
 * The tier / Lock gate (REMOTE-FULL §4.7, R12): nullopt = go on, else the ack error. A control device may send
 * hello, cmd, get, trust, sub and pings; op / act answer 'not-trusted'. Under Perform Lock or the screen lock a control
 * device's cmd is refused ('locked') but panic. A trusted device passes both. An unknown type is 'invalid'.
 */
std::optional<std::string> gate(Tier tier, const Message &m, bool locked);

/**
 * A device name for Settings and "Edited from": ≤ nameMax code points, control and bidi-override characters removed,
 * spaces trimmed; empty → a default from the User-Agent (iPhone, iPad, Android, Mac, Windows, else "Browser").
 */
std::string cleanName(std::string_view raw, std::string_view userAgent, std::size_t max = 40);

// ---- the device registry and the trust machine

struct Bucket {
  double tokens = -1;  // -1 = full on first use
  std::int64_t at = 0;
};

struct Device {
  std::string id;      // "d1", "d2", … (per service)
  std::string token;
  std::string name;
  std::string bindKey;  // the address it paired from (an IPv6 /64), R3
  Tier tier = Tier::Control;
  int check = 0;                // 10..99 while an Allow request is pending
  std::int64_t pendingUntil = 0;
  Bucket any, op, cmd, panic, big, snap;
};

struct Pending {
  std::string device, name;
  int check = 0;
  std::int64_t msLeft = 0;
};

class Registry {
 public:
  using NowMs = std::function<std::int64_t()>;
  using Random = std::function<void(std::uint8_t *, std::size_t)>;
  Registry(V2Limits lim, NowMs now, Random random);

  /**
   * A device says hello with `token` from `key` (its address; an IPv6 /64). The first hello registers it, bound to
   * `pairedKey` (where the token was paired; the hello's own address when unknown); a hello from another address is
   * refused (nullptr, `*error` = "address-changed": pair again, O4). `name` (already cleaned) is taken, made unique
   * with " #2"….
   */
  Device *hello(const std::string &token, const std::string &key, const std::string &pairedKey,
                const std::string &name, std::string *error);
  Device *byToken(std::string_view token);
  Device *byId(std::string_view id);

  /** The device asks for full access: pending for trustPendingMs with a new check number (kept while pending). */
  int requestTrust(Device &d);
  /** The device (or "Make control" at the Mac) drops full access; a pending request ends too. */
  void dropTrust(Device &d);
  /** Settings › Remote › Allow: raises a pending, unexpired request to trusted. The only way to trust a device. */
  bool allow(std::string_view id);
  /** Settings › Remote › Not now. */
  bool deny(std::string_view id);
  /** "Make control" from the Mac. */
  bool setControl(std::string_view id);
  /** Remove one device: returns its token (the server unpairs it), or "" when unknown. */
  std::string remove(std::string_view id);
  /** Drop devices whose token is gone (Forget all, the 9th phone evicting one). */
  void prune(const std::function<bool(const std::string &token)> &paired);
  void clear();
  /** Pending requests that expired since the last call (their devices are told). */
  std::vector<std::string> expire();

  /** Take one token of `b` (true) or refuse (false). */
  bool take(Bucket &b, double perSec, double burst);

  std::optional<Pending> pending() const;
  /** [{"id","name","tier","address","check":n|null,"pendingSec":n}] for Settings. */
  std::string devicesJson() const;
  std::size_t size() const { return devices_.size(); }
  /** Changes whenever Settings should refresh. */
  std::uint64_t version() const { return version_; }

 private:
  V2Limits lim_;
  NowMs now_;
  Random random_;
  std::list<Device> devices_;  // a list: a Device& stays valid while others come and go (ASan, test_remote_v2)
  std::uint64_t nextId_ = 1;
  std::uint64_t version_ = 1;
};

// ---- the feed: snapshot cache, patch ring, last ctl

class Feed {
 public:
  explicit Feed(V2Limits lim = {}) : lim_(lim) {}

  enum class Type : std::uint8_t { Snap, Patch, Ctl, Ev, Meter, Bad };
  struct Published {
    Type type = Type::Bad;
    std::uint64_t seq = 0;
    bool hasSeq = false;
  };
  /** What a page message is (a JSON object with `t` and, for snap / patch, an integer `seq`). Size is checked too. */
  Published classify(std::string_view json) const;

  /** Keep a patch for catch-up. A patch whose seq is not latest + 1 (a reloaded page) starts the ring over. */
  void addPatch(std::uint64_t seq, std::string json);
  /** Keep a snapshot as the base for new devices, if the ring still holds every patch after it. */
  void setSnapshot(std::uint64_t seq, std::string json);
  void setCtl(std::string json) { ctl_ = std::move(json); }
  /** The page went away: nothing is a base any more. */
  void clear();

  /** The patches after `have`, or nullopt when the ring no longer has them all (or `have` is ahead). */
  std::optional<std::vector<const std::string *>> after(std::uint64_t have) const;
  /** The cached snapshot when it can be a base (every later patch is in the ring), else nullptr. */
  const std::string *snapshot() const;
  std::uint64_t snapshotSeq() const { return snapSeq_; }
  const std::string &ctl() const { return ctl_; }
  std::uint64_t latest() const { return latest_; }
  bool hasLatest() const { return hasLatest_; }
  std::size_t ringSize() const { return ring_.size(); }
  std::size_t ringBytes() const { return bytes_; }

 private:
  V2Limits lim_;
  std::deque<std::pair<std::uint64_t, std::string>> ring_;
  std::size_t bytes_ = 0;
  std::uint64_t latest_ = 0;
  bool hasLatest_ = false;
  std::string snap_;
  std::uint64_t snapSeq_ = 0;
  std::string ctl_;
};

// ---- meter subscriptions

struct Sub {
  std::uint32_t slots = 0;
  bool out = false, rta = false;
  bool any() const { return slots || out || rta; }
  bool operator==(const Sub &o) const { return slots == o.slots && out == o.out && rta == o.rta; }
  bool operator!=(const Sub &o) const { return !(*this == o); }
};
/** {"t":"subs","meters":{"slots":[…],"out":b,"rta":b}} for the page. */
std::string subsJson(const Sub &s);

}  // namespace rig::hostkit::remote::v2
