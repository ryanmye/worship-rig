// PHONECARD (Rig 2.7, D92): the controls of a plugin that plays, on the phones. The pure pieces, with no sockets, shared
// by the basic page (Service, v1) and the full remote (Server, bus v2):
// - what phones may see: the cards the Mac app publishes (rig_remote_publish_plugins), empty while no plugin plays and
//   no phone has a card open, and the short list a phone asks for once (`list`: what could play);
// - a phone's message, parsed and written again from its checked parts (nothing it sent goes on as it was);
// - who may: every paired device may look; press, start and stop need what a page command needs (Perform Lock and the
//   screen lock refuse all but Full access), and their own rate limits;
// - which cards are open: a lease per pairing, kept alive by whatever the phone sends (its 10 s ping, a poll).
// The Mac app (RigPluginPanels) decides which plugins and items there are, and checks every message again.
#pragma once
#include <cstdint>
#include <functional>
#include <map>
#include <optional>
#include <string>
#include <string_view>

namespace rig::hostkit {
struct JVal;
}

namespace rig::hostkit::remote {

struct PluginMessage {
  enum class Do : std::uint8_t { Bad, List, Open, Input, Start, Stop } act = Do::Bad;
  std::string plugin;  // [A-Za-z0-9._-]{1,96}; Open: "" = no card is open here any more
  std::string item;    // Input: [a-z0-9_-]{1,32}
  std::string value;   // Input: its JSON (a boolean, a finite number, a string of at most 256 bytes), "" = none
  std::string seen;    // Input: what the pressed button showed (its `pressed`, else its label), as JSON, "" = not said
};
/** The fields `do`, `plugin`, `item`, `value`, `seen` of a phone's message. */
PluginMessage parsePlugin(const JVal &o);
/**
 * Why a device may not do this, or "" when it may. `full`: Full access (it works through Lock, as its other actions do);
 * `locked`: Perform Lock or the Mac's screen lock; `ready`: the Mac's page is up (without it the Lock is unknown).
 */
std::string pluginRefusal(const PluginMessage &m, bool full, bool locked, bool ready);

class PluginCards {
 public:
  static constexpr std::size_t kMax = 64 * 1024;       // what the app may publish
  static constexpr std::int64_t kLeaseMs = 30000;      // a card counts as open this long after its phone's last word
  static constexpr double kPhonePerSec = 10, kPhoneBurst = 20;  // input, per phone (the pages send a slider at 8/s)
  static constexpr double kAllPerSec = 20, kAllBurst = 30;      // …and all phones: under the plugin's own 30/s, so
                                                                // the person at the Mac is never the one refused
  static constexpr double kFewPerSec = 2, kFewBurst = 6;        // list, open, start and stop, per phone

  /**
   * {"ack":n,"list":[…],"can":[…]} from the app: `can` is kept for `list`, the rest is what phones see. False: not that
   * (ignored). seq() moves only when what phones see changed.
   */
  bool publish(std::string_view json);
  /** `"ack":n,"list":[…]` (the members, for a view or a message), or "" while there is nothing to show. */
  const std::string &shown() const { return shown_; }
  const std::string &can() const { return can_; }
  std::uint64_t seq() const { return seq_; }

  /** Take one from the phone's bucket for `m` (and, for input, from all phones'). */
  bool take(const std::string &token, const PluginMessage &m, std::int64_t now);
  /** The message for the app, numbered (its `ack` says when the cards have seen it); Input, Start and Stop. */
  std::string accept(const PluginMessage &m, std::string_view device);
  std::uint64_t lastN() const { return n_; }

  /** Open: this phone's card is now `plugin`'s ("" = none). */
  void open(const std::string &token, const std::string &plugin, std::int64_t now);
  /** Its last socket went. */
  void close(const std::string &token);
  /** The phone was heard from: its card stays open. */
  void heard(const std::string &token, std::int64_t now);
  /** {"do":"open","ids":[…]} when the set of open cards changed since the last call (leases that ran out go). */
  std::optional<std::string> opened(std::int64_t now);
  /** Pairings that ended are forgotten (`paired`: does this one still stand?). */
  void keep(const std::function<bool(const std::string &token)> &paired);
  /** The remote went off: no phone, no open card (what the app published stays). */
  void clearPhones();

 private:
  struct Bucket {
    double tokens = -1;  // -1 = full on first use
    std::int64_t at = 0;
  };
  struct Phone {
    std::string card;
    std::int64_t heard = 0;
    Bucket input, few;
  };
  static bool takeFrom(Bucket &b, double rate, double burst, std::int64_t now);
  Phone &phone(const std::string &token, std::int64_t now);

  std::string shown_, can_ = "[]";
  std::uint64_t seq_ = 0;
  std::uint64_t n_ = 0;
  std::map<std::string, Phone> phones_;  // by token; at most kPhones (the pairings are 8)
  static constexpr std::size_t kPhones = 32;
  Bucket all_;
  std::string openSent_ = "[]";
};

}  // namespace rig::hostkit::remote
