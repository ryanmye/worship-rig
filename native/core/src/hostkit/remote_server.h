// The browser remote's server (remote lane, D45; REMOTE.md §2.4): one poll() thread serving the page, the pairing and
// command routes, a long-poll state route and a WebSocket, to local-network peers only. The system's sockets
// through net_sys.h (macOS, iOS, Linux, Windows). Every decision is RemoteService's (remote_service.h) and every parse is remote_net.h's; this file moves bytes.
// Thread-safety: start/stop/publishState/newCode/forgetAll/infoJson from any thread; hooks are called on the server
// thread (or, for `info`, on the thread that changed it), never with a lock held.
#pragma once
#include <atomic>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

#include "remote_net.h"
#include "remote_service.h"
#include "remote_static.h"
#include "remote_v2.h"

namespace rig::hostkit::remote {

struct ServerHooks {
  /** A bus command for the main page (`{"v":1,"type":…,"via":"remote"}`). Server thread. */
  std::function<void(const std::string &)> command;
  /** What Settings shows changed (code, paired count, pause, on/off). Refresh with infoJson(). */
  std::function<void()> info;
  /**
   * PHONECARD (D92): a phone's message for the app about a plugin's card: {"do":"input"|"start"|"stop","n","device",
   * "id",…} or {"do":"open","ids":[…]} (the cards open on phones now). Checked and written here; server thread.
   */
  std::function<void(const std::string &json)> plugin = nullptr;
};

/**
 * Bus v2 (D49, REMOTE-FULL §4.7): a device message that passed the tier / Lock / size / rate gates, for the main
 * page's remote-host: `from` = {"device","tier","name"} (built by the server, never from the message), `msg` = the
 * device's JSON as sent. Server notices have "device":null: {"t":"subs",…} and {"t":"need","what":"snapshot"}.
 * Server thread.
 */
using V2Hook = std::function<void(const std::string &from, const std::string &msg)>;

/**
 * Switch-on A re-check 2 (strike map): addresses struck from a reserve floor, each for `ttlMs`. Only strikes younger
 * than ttlMs count. Expired ones are pruned at every strike, and a map still holding `cap` live strikes drops its
 * oldest, so a full map never refuses a new address (it used to: once 4096 strikes had accumulated, every address
 * never struck before got no shield until a restart). Server thread.
 */
class StrikeMap {
 public:
  StrikeMap(std::int64_t ttlMs, std::size_t cap) : ttl_(ttlMs), cap_(cap) {}
  void strike(const std::string &key, std::int64_t now);
  bool struck(const std::string &key, std::int64_t now) const;
  std::size_t size() const { return at_.size(); }
  void clear() { at_.clear(); }

 private:
  std::int64_t ttl_;
  std::size_t cap_;
  std::map<std::string, std::int64_t> at_;  // key → when struck
};

struct StartOptions {
  std::string bind;         // empty = every interface (IPv6 dual stack, else IPv4); tests use "127.0.0.1"
  int port = 0;             // 0 = the first free of 8450..8459; > 0 = exactly that port
  bool anyPort = false;     // tests: let the system pick (port is ignored)
};

struct ServerTimeouts {
  std::int64_t httpMs = 15000;     // a plain HTTP connection, start to finish
  std::int64_t longPollMs = 10000; // /api/state?since=… holds this long, then answers anyway
  std::int64_t wsAuthMs = 5000;    // the first WebSocket message must authenticate (else close 4002, kCloseAuthTimeout)
  std::int64_t wsIdleMs = 60000;   // a WebSocket with no message at all (the page pings every 10 s)
  // new connections per IP (per IPv6 /64), skeptic-2 H1: a polling page opens one per request, so this only stops
  // fast reconnect churn. Loopback is exempt (a local process can do anything anyway) unless a test says otherwise.
  double acceptPerSec = 8;
  double acceptBurst = 30;
  bool limitLoopback = false;
  // tests (round 6 S6-1): SO_SNDBUF for accepted sockets, so loopback drains like Wi-Fi (0 = the system's)
  int sendBufferBytes = 0;
};

class Server {
 public:
  Server(ServerHooks hooks, Limits limits = {}, ServerTimeouts timeouts = {}, Service::NowMs now = nullptr,
         Service::Random random = nullptr);
  ~Server();
  Server(const Server &) = delete;
  Server &operator=(const Server &) = delete;

  /** The page served at `/` (app/remote/index.html). */
  void setPage(std::string html);
  /** Bind, listen and start the thread. Returns false with `*err` set (port busy, no socket…). */
  bool start(const StartOptions &opt, std::string *err);
  /** Stop the thread, close every socket, end every pairing and roll the code. Idempotent. */
  void stop();
  bool running() const { return running_.load(); }
  std::uint16_t port() const { return port_.load(); }

  /** A bus state from the main page; false when it is invalid (ignored). Wakes long-polls / WebSockets. */
  bool publishState(std::string_view json);
  /** The main page went away (UI skeptic S6): the view goes back to "not ready" (Service::clearState). */
  void clearState();

  /** PHONECARD (D92): the cards of plugins that play, for the phones (PluginCards::publish). */
  bool publishPlugins(std::string_view json);

  // ---- bus v2 (D49; REMOTE-FULL §4.7): off unless enabled, so the basic page works exactly as before
  /** The hidden switch and its page hook. Call before start(); false (ignored) while running. */
  bool setV2Enabled(bool on);
  bool setV2Hook(V2Hook hook);
  bool v2Enabled() const { return v2On_.load(); }
  /**
   * The full page's static route (REMOTE-FULL §4.12, §9 step 4): the bundle's app/ folder and the build id its files
   * are cached under (`/v/<build>/…`). Takes effect only with v2 on as well ("full page on"): then `/` is the browser
   * detector, `/basic/` the page setPage holds, `/full/` the full page, the caps are 24 / 6 and static GETs have
   * their own per-address budget. With v2 off, or no root, `/` is the basic page exactly as before. Before start()
   * only; false when running, the folder is no folder or the build id is not validBuild. An empty dir turns it off.
   */
  bool setStaticRoot(const std::string &dir, const std::string &build);
  /** The static route is on (v2 and a root): what the caps and `/` follow. */
  bool fullOn() const { return v2On_.load() && staticOn_; }
  /** cifix N2 (tests): reserve sockets read by reserveAdmit's pre-read so far (only when a newcomer needs room). */
  std::uint64_t reservePreReads() const { return preReads_.load(); }
  /**
   * From the main page: snap (cached as the base for new devices), patch (ring), ctl, ev (to every synced device),
   * m (to devices with a meter subscription; dropped for one with more than 32 KB queued, the newest kept). false
   * when malformed, too big or v2 is off.
   */
  bool publishV2(std::string_view json);
  /** From the main page to one device (acks, get results). false when unknown / malformed / off. */
  bool replyV2(const std::string &device, std::string_view json);
  /**
   * Settings › Remote: Allow a pending request (R2: the only way to trust a device), only with the check number the
   * card showed (busv2-review S2) and not within 1 s of another decision (a double click on a card that changed).
   */
  bool allowDevice(const std::string &device, int check);
  /**
   * D52: Allow granting at most `grant` (nullopt = the scope the request asks for; Settings' "Charts & notes only" on
   * a full-access request passes Charts). The same rules as allowDevice.
   */
  bool allowDeviceAs(const std::string &device, int check, std::optional<v2::Tier> grant);
  /** D52: "Make charts" (lowering full access to Charts & notes; raising needs a request and Allow). */
  bool setDeviceCharts(const std::string &device);
  /**
   * D52 "Phones can approve" (Settings › Mac › Remote, default on per Ryan): off, no phone is sent the request list,
   * and a phone's allow / deny / newCode answer 'not-allowed'. Any time, any thread.
   */
  void setPhonesCanApprove(bool on);
  bool phonesCanApprove() const { return phonesApprove_.load(); }
  /** busv2-review S6: a device's tier now (remote-host reads it when a message runs), or nullopt when it is gone. */
  std::optional<v2::Tier> deviceTier(const std::string &device);
  bool denyDevice(const std::string &device);
  /** "Make control": drop a device's full access without unpairing it. */
  bool setDeviceControl(const std::string &device);
  /**
   * Remove one device: its pairing ends ("bye" removed, close 4001 "removed"). Service::kRemovesToClose (2) Removes
   * in a row, this or removePairing, close the pairing window until New code (Ryan, 2026-11-29).
   */
  bool removeDevice(const std::string &device);
  /**
   * Round 2 S2-1: end a pairing by its id from info's "basic" list (a phone on the basic page, which never said
   * hello and so is no device): its sockets close 4001. Works for a device's pairing too.
   */
  bool removePairing(const std::string &pairingId);
  /** The Mac's screen lock (R12): blocks control devices like Perform Lock. */
  void setScreenLocked(bool on);
  /** Bus v2 limits (tests shrink some). Call before start(). */
  void setV2Limits(const v2::V2Limits &lim);
  void newCode();
  void forgetAll();
  /**
   * Settings: {"on","port","addresses":[{"name","ip"}],"url","pairUrl","code","paired","pausedSec","pairingSec",
   * "qr":{…}}. pairingSec: seconds left to pair a phone (0 = closed: press New code). With v2 on also "v2":true,
   * "devices", "pending" (the earliest request: the banner), "requests" (every pending request with its address,
   * earliest expiry first: busv2-review S2) and "basic" (round 2 S2-1: pairings that are no device, i.e. phones on
   * the basic page: [{"id","address","usedSec"}], for Settings' Remove through removePairing).
   */
  std::string infoJson();

  /**
   * WebSocket close codes the page acts on: 4001 = the token is unknown (wrong, forgotten, evicted): pair again;
   * 4002 = no auth message in time (a slow network, iOS suspending the page): just reconnect (UI skeptic S5).
   */
  static constexpr std::uint16_t kCloseNotPaired = 4001;
  static constexpr std::uint16_t kCloseAuthTimeout = 4002;

  /** Connection limits (tests read them). */
  static constexpr int kMaxClients = 16;
  static constexpr int kMaxClientsPerIp = 4;  // per IPv4 address / per IPv6 /64
  // REMOTE-FULL §4.9: with the static route on (fullOn), a page load opens several sockets (a browser keeps up to 6
  // per host), so the caps are 24 / 6
  static constexpr int kMaxClientsFull = 24;
  static constexpr int kMaxClientsPerIpFull = 6;
  int maxClients() const { return fullOn() ? kMaxClientsFull : kMaxClients; }
  int maxClientsPerIp() const { return fullOn() ? kMaxClientsPerIpFull : kMaxClientsPerIp; }
  // round 5 B5-1 (full page on): sockets with no pairing (static GETs, pairing, a WebSocket before its auth) share at
  // most kMaxUnpairedFull of the slots; an address past kMaxUnpairedPerIpFull of them is the first to give one up,
  // and a reply that has not moved for kStallMs is evictable (see fullVictim)
  static constexpr int kMaxUnpairedFull = 12;
  static constexpr int kMaxUnpairedPerIpFull = 4;
  static constexpr std::int64_t kStallMs = 2000;
  // round 6 S6-1: a response moving at ≥ kHealthyBps (measured over its last 1–2 s; its first kHealthyGraceMs are
  // free) is a healthy transfer: it is never forced out, and the newcomer is refused instead. Slower ones are
  // evictable like stalled ones.
  static constexpr std::int64_t kHealthyBps = 16 * 1024;
  static constexpr std::int64_t kHealthyGraceMs = 1000;
  // round 7 (control-plane reserve): kReserve of the 24 slots never hold unpaired static GETs. When normal room is
  // full (and nothing may go), a newcomer is admitted into the reserve (at most kReservePerIp per address); its
  // request head must be whole within kFirstByteMs, and only a pairing POST, a /ws upgrade or a v1 /api/* call is
  // served there (a static GET gets 503 Retry-After: 2). An authed WebSocket or a long poll leaves the reserve (it
  // counts as paired); an unauthed WebSocket has kGraceMs to authenticate. A full reserve gives up its oldest socket
  // that has not sent a whole head yet, so it can't be held by idle connections.
  static constexpr int kReserve = 4;
  static constexpr int kReservePerIp = 1;
  // switch-on A B1: an unauthenticated WebSocket in the reserve is a squatter (it may be pushed out like a half
  // head), except one "shielded" upgrade per address per kGraceMs, which is kept for kReserveWsFloorMs after its 101
  // (a real page sends {"auth":…} in that round trip). Without the per-address budget an attacker re-dialing every
  // 250 ms from 4 addresses kept every reserve slot shielded (measured: the pairing refused at once)
  static constexpr std::int64_t kReserveWsFloorMs = 250;
  // switch-on A B1: an address enters the reserve at most this often (loopback included: the reserve's churn is the
  // attack). A pairing and a reconnect are 1–2; a squatter re-dialing at every eviction is held to 2 a second
  static constexpr double kReservePerIpPerSec = 2;
  static constexpr double kReservePerIpBurst = 4;
  // switch-on A S1: authed sockets (WebSockets, long polls) one non-trusted token may hold; a further one closes the
  // token's oldest with 1013 (the full page uses 1, a second tab 1, the basic page 1). Trusted tokens: as before
  static constexpr int kMaxSocketsPerToken = 3;
  // switch-on A re-check: and at most this many per address across non-trusted tokens (a code holder can mint 8).
  // Re-check 2: 8 (it was 4): 5 phones behind one NAT address rotated each other off with 1013s for good; the bound
  // that matters is the global one below
  static constexpr int kMaxPairedPerIp = 8;
  // re-check 2 (S1 across addresses): sockets outside the reserve (authed, unpaired, trusted) in all, so the
  // reserve's kReserve slots stay free: maxClients() - kReserve (20 of 24); only non-trusted authed ones are closed
  // to keep it. v1 auth binds no token to its pairing address, so 8 tokens over 6 addresses held all 24
  int maxPairedNonTrusted() const { return maxClients() - kReserve; }
  // re-check 2 S-2: trusted authed sockets live outside the 24 (like the overflow): never counted against the 20 or
  // the reserve, never closed by those caps, and at most this many (re-check 3 S-4: a 9th is refused, 1013)
  static constexpr int kTrustedExtra = 8;
  // switch-on A re-check (B1): a struck address gets no shielded reserve upgrade for this long
  static constexpr std::int64_t kShieldStrikeMs = 60000;
  static constexpr std::size_t kStrikesMax = 4096;
  // switch-on A re-check (B1): shielded reserve upgrades at once, across addresses (of kReserve)
  static constexpr int kReserveShieldMax = 2;
  // cifix S1 (a reconnect whose auth comes one congested Wi-Fi round trip after its 101): an upgrade from a "proven"
  // address (one that paired, or authenticated a socket, within kProvenMs, or holds an authed socket now) is kept
  // kReserveProvenFloorMs. Reserve skeptic B-2: within the shields' cap (kReserveShieldMax floors of either kind),
  // taking an unproven shield's place when it is full. A proven floor that runs out unauthenticated strikes the
  // address's proof (its own strike map, kShieldStrikeMs) and the proof itself
  static constexpr std::int64_t kReserveProvenFloorMs = 750;
  static constexpr std::int64_t kProvenMs = 30 * 60 * 1000;
  static constexpr std::size_t kProvenMax = 256;
  // round 6 N6-1: end reasons kept for the service: evicted (the newest 64), removed / forgotten (the newest 256)
  static constexpr std::size_t kEndedMax = 64;
  static constexpr std::size_t kEndedFinalMax = 256;
  // §4.9 (R8): static GETs, per address, have their own budget (the page is ~150–200 files): 120/s, burst 800
  // switch-on A (WebKit CI): a page load with no HTTP cache (Private Browsing) is ~285 requests (every warmed file is
  // fetched again by the module loader); two back to back must fit: burst 800 (it was 400). Squatters can't starve
  // pairing with it: the reserve (round 7) never serves a static GET
  static constexpr double kStaticPerSec = 120;
  static constexpr double kStaticBurst = 800;
  /** switch-on A: what a document request over the budget gets (never raw JSON): it reloads itself after 2 s. */
  static constexpr const char *kBusyPage =
      "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" "
      "content=\"width=device-width,initial-scale=1\"><meta http-equiv=\"refresh\" content=\"2\">"
      "<title>Busy</title></head><body style=\"font:17px -apple-system,system-ui,sans-serif;margin:2em\">"
      "<p>Busy, retrying…</p></body></html>";
  // §4.12: static GETs keep their socket (HTTP/1.1 keep-alive) for this long idle and at most this many requests
  static constexpr std::int64_t kKeepAliveMs = 5000;
  static constexpr int kKeepAliveMax = 1000;
  // a streamed file is read in chunks of this size (no file is held in memory whole, §6 "streaming past 256 KB")
  static constexpr std::size_t kStreamChunk = 64 * 1024;
  static constexpr std::int64_t kFirstByteMs = 3000;  // a new connection must start its request this soon
  static constexpr std::int64_t kGraceMs = 1500;     // an upgraded WebSocket's time to authenticate (G1)
  // round 3 N3-4: sockets past the caps while a trusted device's address reconnects (REMOTE-FULL: 24 / 6 caps come
  // with the static route)
  static constexpr int kOverflow = 2;


 private:
  struct Client;
  struct OutItem {
    // busv2-review S5: no Bye item any more; every end of a pairing closes through dropStaleTokens with its reason
    enum Kind { Snap, Patch, Broadcast, Meter, Reply, Tier, TrustEnded } kind = Broadcast;
    std::string device;  // Reply / Tier / TrustEnded
    std::string json;
    std::uint64_t seq = 0;
    v2::Tier tier = v2::Tier::Control;  // Tier (busv2-review N9: its own field, not seq)
    std::vector<std::string> more;      // Snap: the ring's later patches and the ctl (busv2-review N1)
  };
  /** A device message (or a server notice, device "") for the page; `from` is built at hand-out (S6). */
  struct PageMsg {
    std::string device;
    std::string from;  // server notices only
    std::string msg;
    bool panic = false;  // round 2 N2-7: handed to the page ahead of the rest
    std::uint64_t session = 0;  // round 5 B5-2: the sending socket's session (in `from`)
  };
  void v2Hello(Client &c, const v2::Message &m);
  bool v2Admit(Client &c, Client **victim);
  void v2Message(Client &c, const std::string &payload);
  /** A base for `c` (catch-up from `have`, else the cached snapshot, else ask the page). false = rate-limited. */
  bool v2Base(Client &c, std::optional<std::uint64_t> have, bool deferIfLimited);
  void v2Bye(Client &c, const std::string &reason);
  std::string endedReason(const std::string &token, const char *fallback) const;
  void purgePending(const std::string &device);
  void v2Dispatch(std::vector<OutItem> &batch);
  void v2SendMeter(Client &c, const std::string &json);
  void v2UpdateSubs();
  void v2Ack(Client &c, const std::string &id, const std::string &error);
  std::string v2From(const v2::Device &d, std::uint64_t session = 0) const;
  std::size_t v2MaxFor(v2::Tier t) const;
  void loop();
  void loopOnce();
  void wake();
  void acceptAll();
  void onReadable(Client &c);
  void onHttp(Client &c);
  void onWs(Client &c);
  void flush(Client &c);
  void serveStatic(Client &c, const HttpRequest &req, const StaticTarget &t, const std::string &host);
  bool staticBudget(const std::string &ip);
  bool fullVictim(const std::string &key, std::int64_t now, Client **victim);
  bool reserveAdmit(const std::string &key, Client **victim);
  std::map<std::string, std::int64_t> reserveWsAt_;  // B1: an address's last upgrade in the reserve (server thread)
  StrikeMap reserveStrikes_{kShieldStrikeMs, kStrikesMax};  // B1 re-check: struck addresses (server thread)
  void strikeShield(Client &c, std::int64_t now);
  bool shieldStruck(const std::string &key, std::int64_t now) const;
  // cifix S1: proven addresses (key → last proof) and their own strikes (server thread)
  std::map<std::string, std::pair<std::int64_t, std::string>> provenAt_;  // key → (last proof, its token)
  StrikeMap provenStrikes_{kShieldStrikeMs, kStrikesMax};
  void prove(const std::string &key, std::int64_t now, const std::string &token);
  std::optional<std::string> proven(const std::string &key, std::int64_t now) const;
  void strikeProven(Client &c, std::int64_t now);
  std::map<std::string, std::pair<double, std::int64_t>> reserveBuckets_;  // B1: reserve admissions per address
  /** switch-on A S1: `c` just authenticated: keep its token within kMaxSocketsPerToken (unless trusted). */
  void capTokenSockets(Client &c);
  /** NITS N-9: devices whose tier changed: their tokens' open sockets kept within the non-trusted caps now. */
  void retrimAfterTier(const std::vector<std::string> &devices);
  void respond(Client &c, int code, std::string_view type, std::string_view body, std::string_view extra = {});
  void wsSend(Client &c, std::string_view text);
  void wsClose(Client &c, std::uint16_t code, std::string_view why);
  void pushViews();
  void pushPlugins();
  void dropStaleTokens();
  bool acceptAllowed(const std::string &key);
  void closeLater(Client &c);
  void notifyInfo();
  std::int64_t nowMs() const;

  ServerHooks hooks_;
  ServerTimeouts to_;
  Service::NowMs now_;
  Service::Random random_;
  std::mutex mu_;  // guards svc_, page_, and pending_ / infoSeen_
  Service svc_;
  std::string page_;
  std::vector<std::string> pluginPending_;  // PHONECARD: messages for hooks_.plugin
  std::vector<std::string> pending_;  // bus commands to hand out after the lock is released
  std::uint64_t infoSeen_ = 0;
  bool pairingSeen_ = false, pausedSeen_ = false;  // window / pause edges also refresh Settings (skeptic-2 N7)

  std::thread thread_;
  std::atomic<bool> running_{false};
  std::atomic<bool> stop_{false};
  int listenFd_ = -1;
  std::mutex wakeMu_;  // wake() (any thread) vs stop() closing the pipe (skeptic-2 C5)
  int wakeFds_[2] = {-1, -1};
  std::atomic<std::uint16_t> port_{0};
  bool destroying_ = false;  // ~Server: stop() fires no hook (the host may be tearing down; skeptic-2 C7)
  std::vector<std::unique_ptr<Client>> clients_;  // server thread only
  std::map<std::string, std::pair<double, std::int64_t>> acceptBuckets_;  // key → (tokens, last), server thread
  std::uint64_t lastSeq_ = 0;
  // bus v2 (D49): registry_, feed_, outbox_, v2Pending_, screenLocked_, regSeen_, ended_ and v2IpBuckets_ are
  // guarded by mu_
  std::atomic<bool> v2On_{false};
  V2Hook v2Hook_;  // set before start only (server thread reads it)
  v2::V2Limits v2lim_;
  v2::Registry registry_;
  v2::Feed feed_;
  std::vector<OutItem> outbox_;
  std::vector<PageMsg> v2Pending_;  // for the hook, handed out unlocked
  bool screenLocked_ = false;
  std::uint64_t regSeen_ = 0;
  std::int64_t regInfoAt_ = -1000000;  // busv2-review B2.4: registry changes refresh Settings at most every infoMinMs
  // busv2-review S5: why a token ended (removed / evicted / forgotten), until the sweep has told its sockets
  std::map<std::string, std::string> ended_;
  // round 5 S5-1: why a token ended, kept for the service's life (sha1 of the token → reason, the 64 newest), so a
  // phone that slept through a Remove is told "removed" when it comes back, not "not-paired" (server thread + mu_)
  std::vector<std::pair<std::string, std::string>> endedLog_;
  // round 6 N6-1: "removed" / "forgotten" in their own, bigger log (kEndedFinalMax), so a pairing flood that evicts
  // (each eviction logs "evicted") can never push out the reason that blocks auto-pairing
  std::vector<std::pair<std::string, std::string>> endedFinalLog_;
  std::uint64_t sessionSeq_ = 0;  // round 5 B5-2 (server thread)
  // D52 phone approval: the switch, the last approval for Settings' toast ("Allowed by <device>"; its n counts up),
  // and the pending-request list as last sent to approving sockets (Client::reqKey)
  std::atomic<bool> phonesApprove_{true};
  std::uint64_t approvalSeq_ = 0;
  std::string lastApproval_ = "null";
  // REVIEW-7 S7-2: the last revocation of phone admissions (the switch off, an approver idle / past its 24 h) for
  // Settings: {"n","reason","by","byName","devices":[{"id","name"}]}; its n counts up. by / byName: the approver
  // whose drop cascaded (approver-ended), null for the Mac's switch (approvals-off)
  std::uint64_t revocationSeq_ = 0;
  std::string lastRevocation_ = "null";
  /** S7-2: record a revocation of `ids` (under mu_). */
  void noteRevocation(const std::string &reason, const std::vector<std::string> &ids, const std::string &by = {},
                      const std::string &byName = {});
  /** D52: a full-access device's allow / deny / newCode (under mu_): the ack error, "" = done; `*ret` the ack's ret. */
  std::string phoneDecision(Client &c, v2::Device &d, const v2::Message &m, std::string *ret);
  /** D52: send the request list to sockets that may approve, when it changed for them (server thread). */
  void v2PushRequests();
  /** D52: Tier items for the devices `approver` allowed, dropped to control with it (under mu_). */
  void dropApprovedBy(const std::string &approver, const std::string &approverName = {});
  /** REVIEW-7 S7-1: tell the page (remote-host) every tier change and device gone since last time (under mu_). */
  void v2TierNotices();
  void noteEnded(const std::string &token, const std::string &reason);
  std::map<std::string, v2::Bucket> v2IpBuckets_;  // busv2-review B2.6: trusted devices' messages per address
  std::int64_t needAskedAt_ = -1000000;  // when the page was last asked for a snapshot (server thread)
  bool needOutstanding_ = false;          // B2.2: asked and not answered yet (server thread)
  std::atomic<bool> needReset_{false};    // a new page (clearState): the old question is void
  std::atomic<bool> headWarned_{false};   // round 2 N2-6: the page was told once that a snap / patch was refused
  v2::Sub subsSent_;                     // the union last sent to the page (server thread)
  std::atomic<bool> subsResend_{false};  // a new page (clearState): send the union again even if unchanged
  // the static route (set before start only; read by the server thread)
  StaticFiles static_;
  std::string build_;
  bool staticOn_ = false;
  std::map<std::string, std::pair<double, std::int64_t>> staticBuckets_;  // address → (tokens, last), server thread
  std::atomic<std::uint64_t> forgetEpoch_{0};
  std::uint64_t seenForgetEpoch_ = 0;
  std::atomic<std::uint64_t> preReads_{0};  // cifix N2
};

/** The machine's local-network IPv4 addresses, best first (en0, en1, then the rest; link-local last). */
std::vector<std::pair<std::string, std::string>> localAddresses();

/** The QR code of `text` as {"size":n,"modules":"0101…"} (row by row, 1 = dark), medium error correction. */
std::string qrJson(const std::string &text);

}  // namespace rig::hostkit::remote
