// Bus v2 for the full remote (D49; native/docs/lanes/REMOTE-FULL.md §4.7, §4.9, §4.10, §4.5): the pure pieces the
// remote server uses, with no sockets, so each rule is unit-tested on plain values with an injected clock and RNG
// (tests/hostkit/test_remote_v2.cpp):
// - message classification and the tier / Lock gate (the page checks again: shared/remote-ops.js tierError);
// - the device registry: one device per paired token, its name, the address it paired from (R3), its tier and the
//   trust machine (control → pending with a 2-digit check number and a scope → charts or trusted, only through
//   allow(): the Mac's Settings click, or D52 a full-access phone's answer with the pick, never a device itself),
//   rate buckets per message kind (R8);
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

#include "remote_plugins.h"

namespace rig::hostkit::remote::v2 {

/**
 * The access levels, in rank order (a higher one can do everything a lower one can): Control (code pairing, D34's
 * page commands), Charts (D52, Ryan 2026-11-29: Control plus chord charts and song notes), Trusted ("Full access").
 */
enum class Tier : std::uint8_t { Control, Charts, Trusted };
/** "control" / "charts" / "trusted" (from, welcome, tier, the info JSON). */
const char *tierName(Tier t);
/** A trust request's scope: "charts" → Charts, "full" (or absent: before D52) → Trusted; anything else nullopt. */
std::optional<Tier> scopeTier(std::string_view scope);
/** "charts" / "full": a request's scope as the wire writes it. */
const char *scopeName(Tier t);

/** Limits (REMOTE-FULL §4.9, R8). Defaults are the shipped values; tests shrink some. */
struct V2Limits {
  std::size_t controlMessageMax = 4096;          // a control device's messages (D34's size)
  std::size_t trustedMessageMax = 256 * 1024;    // a trusted device's (a 64 K-character chart is ≤ ~200 KB)
  std::size_t bigMessage = 16 * 1024;            // over this: the "big" bucket
  double bigPerSec = 0.2, bigBurst = 2;          // 2 per 10 s
  double opPerSec = 40, opBurst = 80;            // trusted op / act
  double cmdPerSec = 10, cmdBurst = 20;          // page commands (D34's)
  double panicPerSec = 5, panicBurst = 10;       // PANIC's own bucket: never rate-limited away by other traffic
  // a base the page has to build (no usable cached snapshot: the server asks it with `need`): 1 per 5 s per device
  // (busv2-review B2.1). Fix 8 / views review S8: a base served from the cached snapshot, or a catch-up past 64 KB,
  // costs this cheaper bucket instead (1 per 2 s, burst 3), so a reload right after the first load mounts at once
  // and 40 hellos still make the page build one snapshot
  double snapPerSec = 0.2, snapBurst = 1;
  double cachedPerSec = 0.5, cachedBurst = 3;
  double anyPerSec = 120, anyBurst = 240;        // every message of one device (over it the socket closes)
  // busv2-review B2: what v1's per-IP 30/s budget bounded. A control device's messages count against that same
  // per-IP bucket (Service::allowRequest); a trusted device's against this per-address one, shared by its sockets.
  double trustedIpPerSec = 120, trustedIpBurst = 240;
  double getPerSec = 2, getBurst = 4;            // get packs / bankSong / baseline (trusted only): page work
  // round 2 N2-7: helpers / actions whose cost grows with the library (heavyOp): a trusted device's own bucket
  double heavyPerSec = 2, heavyBurst = 4;
  double trustPerSec = 0.2, trustBurst = 2;      // trust messages (S3: no re-asking at will)
  std::int64_t trustCooldownMs = 30000;          // after Not now or expiry: no new request this long (S3), doubling
  std::int64_t trustCooldownMaxMs = 480000;
  std::int64_t decisionGapMs = 1000;             // S2: after an Allow / Not now, no other Allow this soon
  std::size_t inflightMax = 32;                  // B2.5: forwarded to the page, not answered yet, per device
  std::size_t inflightBytes = 1024 * 1024;
  std::int64_t inflightMs = 10000;               // an unanswered message stops counting after this, once the page
                                                 // has answered a later one (round 2 N2-8)
  std::int64_t infoMinMs = 250;                  // B2.4: registry changes refresh Settings at most this often
  std::int64_t trustPendingMs = 120000;          // an Allow request waits this long
  std::size_t nameMax = 40;                      // code points
  std::size_t nameMarksMax = 3;                  // S2 / N7: combining marks kept per base character
  std::size_t ringPatches = 256;                 // patches kept for catch-up
  std::size_t ringBytes = 1024 * 1024;
  std::size_t snapshotMax = 4 * 1024 * 1024;     // what the page may publish
  std::size_t publishMax = 512 * 1024;           // any other page message
  // round 5 N5-4: a trusted device not heard from (no hello, no message, no ping) for this long drops to control
  // (0 = never). A phone left in a bag or lent out stops being Full access; asking again needs Allow again.
  std::int64_t trustedIdleMs = 12LL * 60 * 60 * 1000;
  // round 6 N6-3: and at the latest this long after Allow, however busy (a page left open on a music stand pings
  // every 10 s): the device drops to control and is told; Full access again needs Allow again (0 = no limit)
  std::int64_t trustedMaxMs = 24LL * 60 * 60 * 1000;
  // D52 phone approval (Ryan 2026-11-29; REMOTE-FULL "Charts & notes level and phone approval"): at most this many
  // decisions / New codes per approver an hour (a stolen token can't open the door for a crowd). REVIEW-7 N7-4: the
  // "heard from within 60 s" rule is gone (a live page pings every 10 s, so it never fired; it was no boundary)
  double approvalsPerHour = 4;
};

// ---- messages from a device

// D52: Allow / Deny / NewCode are a full-access device's answers to Allow requests and its New code (the server's own)
enum class Kind : std::uint8_t { Hello, Cmd, Get, Trust, Sub, Op, Act, Ping, Allow, Deny, NewCode,
                                  Plugin, Bad };  // Plugin: PHONECARD (remote_plugins.h), the server's own too

struct Message {
  Kind kind = Kind::Bad;
  std::string json;         // busv2-review N3: the parsed message written again (what the page is given)
  std::string t;            // the type as sent
  std::string id;           // "" when absent or not a valid id ([A-Za-z0-9_-]{1,32})
  std::string cmd;          // cmd: the page command
  std::string fn;           // op: the helper ("set", "addSong"…); act: the action (round 2 S2-2, N2-7)
  bool panicAct = false;    // act panic with no arguments: PANIC, exactly as cmd panic (round 2 S2-2)
  std::string what;         // get
  bool want = false;        // trust
  std::string scope;        // trust (D52): "charts" | "full" ("" = full); allow: the level granted ("" = as asked)
  std::string path;         // op set: the store path (D52: the charts level may set only a chart or notes path)
  std::string device;       // allow / deny (D52): the requesting device's id
  int check = -1;           // allow (D52): the number picked (0..999)
  std::optional<std::uint64_t> have;  // hello
  std::string name;         // hello (raw; see cleanName)
  // sub
  std::uint32_t slots = 0;  // bit i = slot i
  bool out = false, rta = false;
  bool subOk = false;
  PluginMessage plugin;  // PHONECARD
  /** PANIC, however it is sent (cmd panic, act panic): its own bucket, never the in-flight cap or per-IP ceiling. */
  bool isPanic() const { return (kind == Kind::Cmd && cmd == "panic") || (kind == Kind::Act && panicAct); }
};

/**
 * busv2-review round 2 N2-7: an op / act whose cost on the Mac grows with the library (a whole song copied, written
 * or dropped, a pack song read), and (round 3 S3-3) one that changes the song or restarts audio: the heavy bucket.
 * Mirrors remote-ops.js HEAVY_OPS (a node test reads this table). Round 4 S4-1: cmd nextSong / prevSong too.
 */
bool heavyOp(const Message &m);

/** Parse one device message (a JSON object with a string `t`, nested at most 64 deep). Kind::Bad otherwise. */
Message parseMessage(std::string_view payload);

/**
 * The tier / Lock gate (REMOTE-FULL §4.7, R12): nullopt = go on, else the ack error. A control device may send
 * hello, cmd, get snapshot, trust, sub and pings; op / act and the trusted gets (packs, bankSong: busv2-review B1;
 * baseline: round 2 S2-3) answer 'not-trusted'. Under Perform Lock or the screen lock a control device's cmd is
 * refused ('locked') but panic. A trusted device passes both. An unknown type is 'invalid'. PANIC (cmd panic, or act
 * panic with no args) passes at every tier and under every Lock (round 3 S3-1).
 */
std::optional<std::string> gate(Tier tier, const Message &m, bool locked);
/**
 * D52: what the charts level may write: `set` of `songs.<id>.chart` or `songs.<id>.notes` (exactly; the chart is
 * written whole) and the setChart helper; D55: and chartHistory / notesHistory (undo, redo, restore). Mirrors
 * remote-ops.js chartsOpError (a node test compares them).
 */
bool chartsOp(const Message &m);

/**
 * A device name for Settings and "Edited from": invisible characters removed (controls, format characters Cf, line /
 * paragraph separators, default-ignorables, noncharacters, private use: busv2-review S2), other spaces made ' ' and
 * runs of them one, at most `marks` combining marks per base (N7), trimmed, then cut to `max` code points (and trimmed
 * again); empty → a default from the User-Agent (iPhone, iPad, Android, Mac, Windows, else "Browser").
 */
std::string cleanName(std::string_view raw, std::string_view userAgent, std::size_t max = 40, std::size_t marks = 3);
/**
 * busv2-review S2: what two names are compared on for uniqueness ("iPhone #2"): combining marks dropped, case folded
 * (ASCII, Latin-1, fullwidth forms), apostrophe look-alikes made ', the common Cyrillic / Greek Latin look-alikes made
 * Latin. A small skeleton, not UTS 39 or NFKC: it catches the cheap spoofs (an invisible, a Cyrillic а, a ’).
 */
std::string nameSkeleton(std::string_view cleaned);

// ---- the device registry and the trust machine

struct Bucket {
  double tokens = -1;  // -1 = full on first use
  std::int64_t at = 0;
};

struct Device {
  std::string id;      // "d1", "d2", … (per service)
  std::string token;
  std::string name;
  std::string skeleton;  // nameSkeleton(name), for uniqueness (S2)
  std::string bindKey;  // the full address it paired from (R3; busv2-review S7: not the IPv6 /64)
  Tier tier = Tier::Control;
  int check = 0;                  // 10..99 from its first request on: the same number all session (S3)
  std::int64_t pendingUntil = 0;  // an Allow request waits until then (0 = none)
  std::int64_t cooldownUntil = 0;  // S3: after Not now / expiry, no new request until then
  std::int64_t cooldownMs = 0;     // the next cooldown (doubles)
  Bucket any, op, cmd, panic, big, snap, get, trust, heavy;
  Bucket cached;  // fix 8 / views review S8: bases from the cache (see V2Limits::cachedPerSec)
  bool panicOwed = false;  // round 4 N4-2: a PANIC its bucket refused: one is handed out at the end of the batch
  std::int64_t lastSeen = 0;  // round 5 N5-4: its last hello or message (trusted devices idle past trustedIdleMs drop)
  std::int64_t trustedSince = 0;  // round 6 N6-3: when Allow made it trusted (past trustedMaxMs it drops)
  // D52: the scope its request asks for (Charts or Trusted), the three numbers an approving phone is shown (the check
  // and two others, in a random order: never which is the check), and who allowed it ("" = the Mac; else the
  // approving device's id: such a device can't approve others, and its trust ends with its approver's)
  Tier want = Tier::Trusted;
  int picks[3] = {0, 0, 0};  // REVIEW-7 N7-1: drawn once per session with the check (asking again shows the same)
  std::string approvedBy;
  Bucket approvals;  // D52: its own decisions / New codes as an approver (approvalsPerHour)
  // REVIEW-7 N7-2: the Mac limited it to Charts & notes (Make charts, or Allow granting charts): only the Mac raises it
  // to full access again; a phone may not (until a Mac Allow to full clears it)
  bool macLimited = false;
  // B2.5: messages handed to the page and not answered yet: (id, bytes, when)
  struct Inflight {
    std::string id;
    std::size_t bytes = 0;
    std::int64_t at = 0;
    std::uint64_t n = 0;  // order handed out
  };
  std::deque<Inflight> inflight;
  std::size_t inflightBytes = 0;
  std::uint64_t inflightNext = 1;      // the next entry's n
  std::uint64_t answeredUpTo = 0;      // round 2 N2-8: the latest entry (by n) the page answered
  bool pending(std::int64_t now) const { return pendingUntil > now; }
};

struct Pending {
  std::string device, name, address;
  int check = 0;
  std::int64_t msLeft = 0;
  Tier want = Tier::Trusted;  // D52: the scope asked for
  int picks[3] = {0, 0, 0};   // D52: what an approving phone is shown
  bool macLimited = false;    // REVIEW-7 N7-2: the Mac limited it to Charts & notes (a phone can't grant full)
};

/** D52: how an Allow decision came out (Registry::decide). */
enum class Decision : std::uint8_t { Allowed, NoRequest, WrongPick, TooSoon, OverTier };

class Registry {
 public:
  using NowMs = std::function<std::int64_t()>;
  using Random = std::function<void(std::uint8_t *, std::size_t)>;
  Registry(V2Limits lim, NowMs now, Random random);

  /**
   * A device says hello with `token` from `key` (its full address: busv2-review S7). The first hello registers it,
   * bound to `pairedKey` (where the token was paired; the hello's own address when unknown); a hello from another
   * address is refused (nullptr, `*error` = "address-changed": pair again, O4). `name` (already cleaned) is taken,
   * made unique with " #2"… among names with the same nameSkeleton (S2).
   */
  Device *hello(const std::string &token, const std::string &key, const std::string &pairedKey,
                const std::string &name, std::string *error);
  Device *byToken(std::string_view token);
  /** Every device, in registry order (round 4 N4-2). */
  void forEach(const std::function<void(Device &)> &f) {
    for (Device &d : devices_) f(d);
  }
  /** Round 3 N3-4: a trusted device is bound to this address (its reconnect gets a socket past the caps). */
  bool trustedAt(std::string_view address) const;
  Device *byId(std::string_view id);

  /**
   * The device asks for `want` (D52: Charts or Trusted): pending for trustPendingMs. Returns 0 when it already has
   * that level or more (the server lowers it when it asked for less: lowering never needs Allow), -1 while a cooldown
   * runs (`*waitMs` = what is left; busv2-review S3), else the device's check number: drawn at its first request and
   * the same for the rest of its session, so asking again never re-rolls it (S3). Asking again while pending changes
   * the scope (the same number).
   */
  int requestTrust(Device &d, std::int64_t *waitMs = nullptr, Tier want = Tier::Trusted);
  /** The device (or "Make control" at the Mac) drops full access; a pending request ends too (no cooldown). */
  void dropTrust(Device &d);
  /**
   * D52: lower `d` to `to` (only ever down: "Make charts" from full access, the device's own request for less); a
   * pending request ends. Returns true when the tier changed.
   */
  bool lower(Device &d, Tier to);
  /**
   * Settings › Remote › Allow: raises a pending, unexpired request to trusted, only when `check` is the number the
   * card showed (busv2-review S2: a stale or swapped card can't approve another device) and no other Allow or Not now
   * was decided in the last decisionGapMs (a double click on a card that re-rendered). The only way to trust a device.
   */
  bool allow(std::string_view id, int check);
  /**
   * D52: allow with the level granted (`grant`: at most what the request asks; nullopt = as asked) and the approver
   * (nullptr = the Mac). A phone approver grants at most its own tier, never to itself; the device's trust then ends
   * when the approver's would (trustedSince is the approver's: approving a second device never resets the clock) and
   * it records approvedBy. The same check-number and decisionGapMs rules as allow().
   */
  Decision decide(std::string_view id, int check, std::optional<Tier> grant, const Device *approver);
  /**
   * D52: devices `approver` allowed that are above control (Remove / Make control of the approver, or it lowering
   * itself, ends what it granted: a stolen phone removed takes its admissions with it). They drop to control.
   */
  std::vector<std::string> dropApprovedBy(std::string_view approver);
  /**
   * REVIEW-7 S7-2: "Phones can approve" switched off: every device a phone allowed drops to control (their ids).
   */
  std::vector<std::string> dropPhoneApproved();
  /**
   * REVIEW-7 S7-1: tier changes and devices gone since the last call, in order: (id, tier name, or "" = gone). The
   * server tells remote-host ({"t":"tier","device","tier"} from the server), which drops a lowered author's held
   * charts.
   */
  std::vector<std::pair<std::string, std::string>> takeTierChanges();
  /** Settings › Remote › Not now: ends the request; the device may ask again after a cooldown (S3). */
  bool deny(std::string_view id);
  /**
   * Switch-on A N3: a phone's Not now (or wrong pick) ends the request without the doubling cooldown: only the Mac's
   * Not now starts one, so a stolen full-access phone can't keep Ryan's own devices from being Allowed at the Mac.
   */
  bool endRequest(std::string_view id);
  /** "Make control" from the Mac. */
  bool setControl(std::string_view id);
  /** D52: "Make charts" from the Mac (lowering from full access only; raising needs a request and Allow). */
  bool setCharts(std::string_view id);
  /** Remove one device: returns its token (the server unpairs it), or "" when unknown. */
  std::string remove(std::string_view id);
  /** Drop devices whose token is gone (Forget all, the 9th phone evicting one). */
  void prune(const std::function<bool(const std::string &token)> &paired);
  void clear();
  /** Pending requests that expired since the last call (their devices are told; a cooldown starts, S3). */
  std::vector<std::string> expire();
  /**
   * Round 5 N5-4 / round 6 N6-3: trusted devices idle past trustedIdleMs, or trusted for longer than trustedMaxMs,
   * now control (their sockets are told). REVIEW-7 S7-2: an approver's drop takes its admissions with it; they are in
   * the result too, and in `*cascaded` when given.
   */
  std::vector<std::string> dropIdleTrust(std::vector<std::string> *cascaded = nullptr);
  /** Round 5 N5-4: `d` was heard from now. */
  void seen(Device &d) { d.lastSeen = now_(); }

  /** Take one token of `b` (true) or refuse (false). */
  bool take(Bucket &b, double perSec, double burst);

  /**
   * busv2-review B2.5: one more message for the page from `d` (id may be ""), unless inflightMax messages or
   * inflightBytes are already waiting for an answer. An entry older than inflightMs stops counting only when the page
   * has answered one handed out after it (round 2 N2-8: a page that answers nothing keeps the cap, so a stalled page
   * never gets more than inflightMax of a device's messages). false = refuse.
   */
  bool admit(Device &d, const std::string &id, std::size_t bytes);
  /** The page answered `id` (its ack went out through replyV2). */
  void answered(Device &d, std::string_view id);
  /** Forget what `d` has in flight (its messages were purged: Make control, Remove; S6). */
  void dropInflight(Device &d);
  /** A new page (clearState): nothing the old one was given will be answered. */
  void dropAllInflight();

  /** The earliest-expiring pending request (the Mac banner). */
  std::optional<Pending> pending() const;
  /** busv2-review S2: every pending request, earliest expiry first, with its address (Settings lists them all). */
  std::vector<Pending> pendingAll() const;
  /**
   * [{"id","name","tier","address","check":n|null,"pendingSec":n,…,"scope":"charts"|"full"|null,"approvedBy":id|null}]
   * for Settings.
   */
  std::string devicesJson() const;
  std::size_t size() const { return devices_.size(); }
  /** Changes whenever Settings should refresh. */
  std::uint64_t version() const { return version_; }

 private:
  V2Limits lim_;
  NowMs now_;
  Random random_;
  void startCooldown(Device &d);

  std::list<Device> devices_;  // a list: a Device& stays valid while others come and go (ASan, test_remote_v2)
  std::uint64_t nextId_ = 1;
  std::uint64_t version_ = 1;
  std::int64_t decidedAt_ = -1000000000;  // the last Allow / Not now (S2)
  std::vector<std::pair<std::string, std::string>> tierChanges_;  // S7-1 (takeTierChanges)
  void noteTier(const Device &d) { tierChanges_.emplace_back(d.id, tierName(d.tier)); }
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
  /**
   * What a page message is (a JSON object with `t` and, for snap / patch, an integer `seq`). Size is checked too.
   * busv2-review B2.7 / S4: a snap or patch is classified from its head only (`{"t":"snap","seq":n,` as the page's
   * JSON.stringify writes it): the page is the authority, and a whole-document parse cost a 4 MB parse on the
   * calling thread and refused a library nested deeper than the parser's bound (no device got a base again). ctl / ev
   * / m are small and parsed whole (depth 512).
   */
  Published classify(std::string_view json) const;

  /** Keep a patch for catch-up. A patch whose seq is not latest + 1 (a reloaded page) starts the ring over. */
  void addPatch(std::uint64_t seq, std::string json);
  /**
   * Keep a snapshot as the base for new devices, if the ring still holds every patch after it. false = not a base
   * (busv2-review N1: then it goes to no device either).
   */
  bool setSnapshot(std::uint64_t seq, std::string json);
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
  // N8 (Ryan, 2026-11-29): in the union only, the trusted devices whose subscription asks for the spectrum (sorted);
  // remote-host runs the analyser only while one of them is trusted
  std::vector<std::string> rtaBy;
  bool any() const { return slots || out || rta; }
  bool operator==(const Sub &o) const {
    return slots == o.slots && out == o.out && rta == o.rta && rtaBy == o.rtaBy;
  }
  bool operator!=(const Sub &o) const { return !(*this == o); }
};
/** {"t":"subs","meters":{"slots":[…],"out":b,"rta":b}} for the page; with rta also "rtaBy":[device ids] (N8). */
std::string subsJson(const Sub &s);
/**
 * N8: a meter message (`{"t":"m",…}` from the page, ≤ 4 KB) without its spectrum member `"f":"<b64>"`, for a control
 * device. Unchanged when it has none; "" when nothing but the spectrum is left, or when `"f"` is in a form the page
 * never writes (then the control device gets no copy: never the spectrum by accident).
 */
std::string withoutSpectrum(std::string_view meter);

}  // namespace rig::hostkit::remote::v2
