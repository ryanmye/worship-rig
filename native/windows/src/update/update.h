// The Windows app updates itself (RigUpdate.swift, RigUpdateInstall.swift; the page's half is app/js/native-shell/
// 70-update.js). It looks only at releases of ryanmye/worship-rig whose tag begins with "windows-", never at `latest`,
// which is the Mac's; not one request goes out while Settings › PC › Updates is off, and nothing is installed without a
// click.
//
//   updateFetch    the release list, with only the Windows ones left and their tags as versions; at most once a minute and
//                  10 times an hour
//   updateInstall  the list again, that release's setup.exe and SHA256SUMS into %LOCALAPPDATA%\Worship Rig\Update, the
//                  checksum; then the app closes the way it always does (a recording asks) and, as its last act, starts the
//                  setup: silent, for this person only, no administrator. The setup waits for the app to be gone, puts the
//                  new one in its place, opens it, and leaves one line in update-result.txt (ci/setup.iss). Songs,
//                  settings, recordings and samples are in other folders.
//   the zip        has no setup that could replace it: it says so, and Download opens the new one in the browser
// UI thread only, but for what its own threads do. Trust is GitHub's: the checksum comes from the same release.
#pragma once
#include <chrono>
#include <deque>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>

#include "json.h"
#include "net.h"

namespace rigup {

using rigplug::J;
namespace fs = std::filesystem;

inline constexpr const char *kApi = "https://api.github.com/repos/ryanmye/worship-rig/releases?per_page=50";
inline constexpr const char *kReleases = "https://github.com/ryanmye/worship-rig/releases";
inline constexpr const char *kTag = "windows-";
/** What the page knows a Windows release's setup as, whatever the release calls it ("...-alpha-setup.exe"). */
inline constexpr const char *kSetup = "Worship-Rig-Windows-x64-setup.exe";

/** GitHub's list as the page's checker reads one: Windows releases that have a setup and its checksums, published, with
 *  the tag "2.9.0-alpha.2" and the setup under `kSetup`. Absent: `body` is no such list. */
J windowsReleases(const std::string &body);

struct Release {
  std::string version, tag, setup;  // setup: the file's own name
  std::string setupUrl, sumsUrl;    // built here from the tag and the names, never taken from the list
  std::string digest;               // the API's own SHA-256 of the setup, "" without one
  std::int64_t size = 0;
};
/** The newest one of `current`'s major version above it; else `error`: bad-response or no-release. */
std::optional<Release> pick(const std::string &body, const std::string &current, std::string *error);
/** The hash SHA256SUMS names for `name`; "" = none, or two different ones. */
std::string sumOf(const std::string &sums, const std::string &name);
/** May the browser open it: this repository's releases and nothing else. */
bool openable(const std::string &url);

struct Services {
  std::string version;  // "2.9.0-alpha.1"
  std::string userAgent;
  fs::path exeDir;      // where Worship Rig.exe is
  fs::path local;       // %LOCALAPPDATA%\Worship Rig
  bool persist = true;  // false: the self-test
  bool supported = true;  // false: a run that must not reach the network
  std::shared_ptr<rigplug::Net> net;  // tests; else the system's
  std::function<void(std::function<void()>)> post;  // onto the UI thread, from any
  std::function<void(const std::string &)> log;
  std::function<void(const std::string &url)> openWeb;
  std::function<void()> close;    // the app closes as if the user had; `closeRefused` when it doesn't
  std::function<void()> onCheck;  // a check goes out: the plugins' catalogue is read with it
};

class Updates {
 public:
  explicit Updates(Services s);
  ~Updates();
  static const std::vector<std::string> &methods();
  void handle(const std::string &method, const J &body, const std::function<void(std::string json)> &reply);
  /** Settings › PC › Updates, as the page said it last; off until it does. */
  bool enabled() const { return enabled_; }
  /** The user kept the app open (a recording). */
  void closeRefused();
  /** The command line of the setup that is due once the app has let go of everything; "" = none. The caller starts it as
   *  its very last act, after its mutex is closed. */
  std::string setupCommand(unsigned long pid) const;
  /** Was the app put here by the setup? "ok", or why it can't update itself: zip, not-writable, unsupported. */
  std::string place() const;

 private:
  J info();
  void fetch(const std::function<void(std::string)> &reply);
  J install();
  void set(const std::string &state, J more = J::obj());
  void fail(const std::string &error, const std::string &detail);
  void download(const Release &r);
  void verify(const Release &r);
  using Got = std::function<void(rigplug::Answer)>;
  void list(const Got &done);
  Services s_;
  std::shared_ptr<int> alive_ = std::make_shared<int>(0);
  bool enabled_ = false, fetching_ = false, busy_ = false;
  std::deque<std::chrono::steady_clock::time_point> recent_;
  std::string lastAnswer_, cache_;
  J state_, lastInstall_;
  fs::path work_, ready_;
  std::shared_ptr<std::atomic<bool>> stop_ = std::make_shared<std::atomic<bool>>(false);
};

}  // namespace rigup
