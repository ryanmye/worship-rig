// The browser remote's decisions (remote lane, D34 / D45; native/docs/lanes/REMOTE.md §2.3), with no sockets: pairing
// codes and tokens, brute-force and rate limits, the Lock gate, command mapping and dedupe, and the page's view of the
// bus state. Single-threaded: RemoteServer calls it from its poll thread only. Time and randomness are injected, so
// every rule is unit-tested with a fake clock (tests/hostkit/test_remote_service.cpp).
#pragma once
#include <cstddef>
#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "remote_plugins.h"

namespace rig::hostkit::remote {

/** Limits (REMOTE.md §2.3). Defaults are the shipped values; tests shrink some. */
struct Limits {
  int codeDigits = 6;
  std::size_t maxTokens = 8;              // paired phones kept (least recently used dropped)
  int ipFailuresPerWindow = 5;            // wrong codes per peer IP per window
  int globalFailuresBeforeRotate = 20;    // wrong codes in total before the code rotates
  std::int64_t failureWindowMs = 60000;   // the per-IP window, and the first pause after a rotation
  std::int64_t maxPauseMs = 3600000;      // the pause doubles with each rotation up to this (skeptic-2 C3)
  std::int64_t pairWindowMs = 300000;     // pairing is open this long after switch-on / New code (skeptic-2 F3)
  std::int64_t failureDecayMs = 3600000;  // the global failure count starts over after this long without one (N4)
  double cmdRatePerSec = 10;              // per token
  double cmdBurst = 20;
  double reqRatePerSec = 30;              // per peer IP, every route
  double reqBurst = 60;
  std::int64_t dedupeMs = 30000;          // a repeated command id within this is answered, not run
  std::size_t dedupePerToken = 64;
  std::size_t maxTrackedIps = 256;        // per-IP tables are capped (oldest entry dropped)
  std::size_t songNameMax = 80;           // code points shown on the page
};

/** The page's commands (D34): nothing else is accepted. */
extern const char *const kPageCommands[7];

struct PairResult {
  int status = 200;         // 200 paired, 400 bad request, 403 wrong code / closed, 429 too many tries / paused
  std::string token;        // 200 only
  std::string error;        // 'bad-code-format' | 'wrong-code' | 'too-many-tries' | 'paused' | 'pairing-closed' |
                            // 'too-many-phones' (busv2-review S1: every slot is kept)
  int retryAfterSec = 0;    // 429 only
  std::string evicted;      // 200: the token dropped to make room (least recently used), or ""
};

struct CommandResult {
  int status = 200;         // 200 (ok or a refusal the page shows), 400 bad request, 401 not paired, 429 rate limited
  bool ok = false;
  std::string error;        // 'locked' | 'not-ready' | 'bad-command' | 'bad-id' | 'not-paired' | 'rate-limited'
  bool repeated = false;    // answered from the first time this id was sent
  /** The bus command to hand to the main page (ok, and not a repeated id). */
  std::optional<std::string> bus;
  /** JSON reply for the page: {"ok":true} / {"ok":false,"error":"…"}, with "id" (and "ret": a plugin command's). */
  std::string replyJson;
  std::string ret;                   // PHONECARD: the answer's "ret", as JSON ("" = none)
  std::optional<std::string> plugin; // PHONECARD: the message to hand to the app (rig_remote_plugin_fn)
};

class Service {
 public:
  using NowMs = std::function<std::int64_t()>;
  using Random = std::function<void(std::uint8_t *, std::size_t)>;

  Service(Limits limits, NowMs now, Random random);

  // ---- pairing
  /** The current code (codeDigits digits, leading zeros kept). */
  const std::string &code() const { return code_; }
  /**
   * A fresh code; existing pairings stay. Bumps infoVersion(). `byUser` (Settings "New code"): also ends a pause
   * and resets the backoff, since a person at the Mac asked for it (skeptic-2 C4).
   */
  void newCode(bool byUser = false);
  /**
   * Open pairing for pairWindowMs (the remote switched on, Settings "New code"). Outside the window /api/pair answers
   * 'pairing-closed' without looking at the code: guessing is only possible while someone is at the Mac (skeptic-2
   * F3). Bumps infoVersion().
   */
  void openPairing();
  /**
   * Ryan, 2026-11-29 ("two Removes close it"): Removes in a row (no successful pairing and no New code between them)
   * that close the pairing window until New code. One Remove leaves it open, so a phone removed by mistake can pair
   * straight back; a second one means someone is clearing devices out.
   */
  static constexpr int kRemovesToClose = 2;
  /**
   * A Remove (device or pairing) happened: count it, and close the window at kRemovesToClose in a row. Returns true
   * when this one closed it. Bumps infoVersion() when it closes.
   */
  bool noteRemove();
  /**
   * D52: a full-access phone's New code (Ryan 2026-11-29): a new code and an open window, like the Mac's, but it never
   * reopens a window that kRemovesToClose Removes closed (only the Mac's New code does: the two-Removes rule still
   * applies), ends no brute-force pause and leaves the Remove count as it is. false = refused (closed by Removes, or
   * paused). Bumps infoVersion().
   */
  bool newCodeFromPhone();
  /** ms left in the pairing window, 0 = closed. */
  std::int64_t pairingMs() const;
  /**
   * Try a code from `ip`. `bindKey` (bus v2, D49 R3): the address the token is bound to (empty = `ip`, the full
   * address: busv2-review S7), read back by tokenKey for a v2 hello. With all maxTokens slots taken the least recently
   * used token is dropped (PairResult::evicted), skipping any token `keep` says to keep (busv2-review S1: a trusted
   * device, an open socket); when every token is kept the pairing is refused ('too-many-phones').
   */
  PairResult pair(const std::string &ip, std::string_view code, const std::string &bindKey = {},
                  const std::function<bool(const std::string &token)> &keep = nullptr);
  /** Pairing paused after a rotation: ms left, 0 = not paused. */
  std::int64_t pausedMs() const;
  bool tokenValid(std::string_view token);
  /** tokenValid without counting as a use (an open WebSocket must not keep its token "recently used"). */
  bool hasToken(std::string_view token) const;
  /** Ends every pairing (Settings "Forget phones", the remote switched off). */
  void forgetAll();
  /** Bus v2 (busv2-review S5): every paired token (the server records why each one ends). */
  std::vector<std::string> tokens() const;
  /** Round 2 S2-1: a pairing as Settings may show it: an id ("p1"…, never the token), the address, last use. */
  struct TokenInfo {
    std::string id, token, address;
    std::int64_t lastUsed = 0;
  };
  std::vector<TokenInfo> tokenInfos() const;
  /** Round 2 S2-1: end the pairing with this id (Settings › Remote › Remove, a basic-page phone): its token or "". */
  std::string removeTokenById(std::string_view id);
  /** Bus v2 (D49): end one pairing (Settings › Remote › Remove). false when the token is unknown. */
  bool removeToken(std::string_view token);
  /** Bus v2 (D49 R3): the address key `token` was paired from ("" when unknown). */
  std::string tokenKey(std::string_view token) const;
  /** Bus v2: the last state's Lock (`locked`). */
  bool locked() const { return locked_; }
  /**
   * remote-mac-skeptic B1: the Mac's screen lock for the v1 paths (/api/cmd, the v1 WebSocket), set by the server
   * only while bus v2 is on (D34 unchanged with it off). While set, every command but PANIC answers 'locked', as under
   * Perform Lock, and the view says `"locked":true` (the basic page shows "Mac locked").
   */
  void setScreenLocked(bool on);
  bool screenLocked() const { return screenLocked_; }
  std::size_t pairedCount() const { return tokens_.size(); }
  const Limits &limits() const { return lim_; }
  /** Changes when the code, the paired count or the pause changes (the host refreshes Settings). */
  std::uint64_t infoVersion() const { return infoVersion_; }

  // ---- rate limit for every request from an IP
  bool allowRequest(const std::string &ip);

  // ---- state
  /**
   * A bus `state` JSON from the main page (checked with rig_bus's rules). An invalid state is ignored (returns
   * false) and the last good one stays. The view's seq advances only when what the page shows changed.
   */
  bool setState(std::string_view busStateJson);
  /**
   * The main page went away (reload, navigation, WebContent crash; UI skeptic S6): back to "not ready" until the new
   * page publishes, so phones show "Waiting for the Mac" and commands other than PANIC answer 'not-ready' instead of
   * being acked and dropped. seq advances, so long polls and WebSockets get the change.
   */
  void clearState();
  bool hasState() const { return hasState_; }
  std::uint64_t seq() const { return seq_; }
  /**
   * {"seq":n,"ready":false} with no state, else
   * {"seq":n,"ready":true,"song":…,"snapshot":…,"snapshotN":…,"snapshotCount":n,"droneOn":b,"locked":b,"audio":…}
   */
  std::string viewJson() const;

  // ---- PHONECARD (D92): the controls of a plugin that plays (remote_plugins.h)
  /** What the app published. The view carries it as "plugins" while there is something to show, and only then. */
  bool setPlugins(std::string_view json);
  PluginCards &plugins() { return plugins_; }
  /** The open cards, when they changed: {"do":"open","ids":[…]} for the app (ended pairings' go). */
  std::optional<std::string> pluginsOpened();

  // ---- commands
  /**
   * The host took the queued bus commands (RemoteServer hands them to the main page). A PANIC that arrives while an
   * earlier one is still queued is acked ok but not queued again (R7 / Q3): copies queued in the same server turn
   * collapse; the per-IP request limit bounds the rest. A PANIC after the previous one reached the host always goes,
   * even if that one was lost there (a page reloading).
   */
  void panicHandedOut() { panicQueued_ = false; }
  /** A page command body `{"cmd":"nextSong","id":"…"}` from a paired `token`. */
  CommandResult command(std::string_view token, std::string_view bodyJson);

 private:
  struct Bucket {
    double tokens = 0;
    std::int64_t at = 0;
  };
  struct Token {
    std::string value;
    std::string id;       // round 2 S2-1: "p1", "p2", … (Settings' handle; the token itself never leaves C++)
    std::string bindKey;  // bus v2 (D49 R3): where it was paired from
    std::int64_t lastUsed = 0;
    Bucket bucket;
    std::deque<std::pair<std::string, std::pair<std::int64_t, std::string>>> seen;  // id → (time, reply)
  };
  struct IpEntry {
    std::deque<std::int64_t> failures;
    Bucket bucket;
    std::int64_t touched = 0;
  };

  bool take(Bucket &b, double rate, double burst);
  IpEntry &ipEntry(const std::string &ip);
  Token *findToken(std::string_view token);
  std::string randomToken();
  CommandResult finish(Token *t, const std::string &id, CommandResult r);
  CommandResult pluginCommand(Token *t, const std::string &id, const JVal &body);

  Limits lim_;
  NowMs now_;
  Random random_;
  std::string code_;
  int globalFailures_ = 0;
  int rotations_ = 0;  // automatic rotations since the last pairing or user "New code": the pause doubles
  std::int64_t lastFailure_ = 0;
  std::int64_t pairingUntil_ = 0;
  int removesInRow_ = 0;  // Removes since the last successful pairing / New code / switch on (kRemovesToClose)
  bool closedByRemoves_ = false;  // D52: the window was closed by kRemovesToClose Removes (the Mac's New code reopens)
  std::int64_t pausedUntil_ = 0;
  std::vector<Token> tokens_;
  std::uint64_t nextTokenId_ = 1;
  std::map<std::string, IpEntry> ips_;
  std::uint64_t infoVersion_ = 1;

  bool hasState_ = false;
  std::uint64_t seq_ = 0;
  std::string viewBody_;  // the view without seq
  bool locked_ = false;
  bool screenLocked_ = false;  // B1: the screen lock, for the v1 paths (only fed while v2 is on)
  std::string stateJson_;      // B1: the last good state, to redraw the view when the screen lock changes
  PluginCards plugins_;        // PHONECARD
  bool panicQueued_ = false;  // a relayed PANIC the host hasn't taken yet (panicHandedOut)
};

/** Constant-time comparison of two strings (length leaks; content does not). */
bool constantTimeEquals(std::string_view a, std::string_view b);

}  // namespace rig::hostkit::remote
