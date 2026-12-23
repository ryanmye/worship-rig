// Plugins on Windows, the half that keeps them: installed, signed, allowed, updated, with their settings, stored values
// and sounds (lane STORE). The other half runs them (lane RUN, src/plugins/run) and is reached through `Runs`.
//
//   page ── rigShell plugin* ──▶ Plugins::handle ──▶ Store (folders, state, approvals)
//                                       │      └────▶ the catalogue, downloads, sound packs, updates by themselves
//                                       ▼
//                                     Runs (RUN): start, stop, what runs now
//
// The Mac's RigPlugins / RigPluginStore / RigPluginCatalogHost / RigPluginPacks are the reference: same rules, limits,
// words and answers. Everything is on the UI thread unless it says "any thread". Strings are UTF-8, paths fs::path.
// JSON values are rig::hostkit's JVal (JSON.parse's semantics).
#pragma once
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "js_json.h"

namespace rigplug {

namespace fs = std::filesystem;
using rig::hostkit::JVal;

/** The plugin API this Rig speaks. */
inline constexpr int kApiMajor = 1, kApiMinor = 7;

/** Why not: a code (invalid, too-large, bad-signature, api-version, checksum, download, …) and a sentence. */
struct Error {
  std::string code, message;
  explicit operator bool() const { return !code.empty(); }
};

/** A value, or why there is none. */
template <class T>
struct Result {
  std::optional<T> value;
  Error error;
  Result(T v) : value(std::move(v)) {}
  Result(Error e) : error(std::move(e)) {}
  explicit operator bool() const { return value.has_value(); }
  T *operator->() { return &*value; }
  const T *operator->() const { return &*value; }
  T &operator*() { return *value; }
  const T &operator*() const { return *value; }
};

// ---- the manifest -------------------------------------------------------------------------------------------------

struct WindowSpec {  // sizes already clamped to 320x240 .. 1600x1200
  std::string entry, title;
  double width = 0, height = 0, minWidth = 0, minHeight = 0;
};

struct SoundSpec {
  std::string id, file, label, credit;
  bool loop = false;
  double gain = 1;
};

/** What the install's check found in a sound: the core plays exactly `frames`. */
struct SoundInfo {
  std::int64_t frames = 0, bytes = 0;
  double rate = 0;
  int channels = 0;
};

/** `soundPack`: the plugin's own sampled sounds for My Samples. */
struct PackSpec {
  std::string name, version;
  std::string files;  // the digest of its files
  std::int64_t bytes = 0;
  std::vector<std::string> earlier;
  std::string url, sha256;  // both empty: only from the folder beside the plugin's own
  std::int64_t size = 0;
  bool downloads() const { return !url.empty(); }
  bool operator==(const PackSpec &) const = default;
};

enum class Kind { Importer, Integration, Content };
const char *kindName(Kind k);

/** A manifest that passed every check. `permissions`, `settings` and `raw` are the plugin's own JSON. */
struct Manifest {
  std::string api, id, name, version, author, description, minRig, license;
  int apiMinor = 0;
  Kind kind = Kind::Integration;
  std::string entry;  // empty: content
  JVal permissions;
  std::vector<std::string> actions;  // permissions.actions, all grantable
  bool notify = false;
  JVal settings;  // an array of fields
  int settingsVersion = 1;
  std::optional<std::string> panelTitle;
  std::optional<WindowSpec> window;
  std::vector<SoundSpec> sounds;
  std::optional<PackSpec> pack;
  bool reserved = false;
  JVal raw;

  /** permissions.<name> is there and not false. */
  bool has(std::string_view permission) const { return permissions.get(permission) != nullptr; }
};

/** An installed plugin that passed its checks now (files recorded, signature verified again). */
struct Installed {
  Manifest manifest;
  fs::path dir;                              // its files: serve them only through `readFile`
  std::map<std::string, std::string> files;  // relative path -> SHA-256
  bool isSigned = false;
  std::string keyId;
  double installedAt = 0;  // seconds since 1970
  bool enabled = false;
  std::map<std::string, SoundInfo> sounds;  // by sound id

  const std::string &id() const { return manifest.id; }
};

/** One of the plugin's own files, when it is still the one that was installed (its SHA-256); nullopt otherwise: not
 *  listed, missing, changed, a link, over `max`. What the runner's scheme answers from. Any thread. */
std::optional<std::string> readFile(const Installed &p, std::string_view rel, std::size_t max = 32u << 20);
/** The same check for a file somebody else opens (a sound for the engine): its path, or nullopt. Reads it whole once
 *  per file and version, then trusts its size and time. Any thread. */
std::optional<fs::path> checkedPath(const Installed &p, std::string_view rel);

// ---- text and settings (RigPluginText, RigPluginSettings) ---------------------------------------------------------

namespace text {
inline constexpr int kName = 64, kAuthor = 100, kLabel = 200, kDescription = 1000;
/** What a plugin wrote, safe to show or log: no controls or bidi marks, at most `max` characters, "…" when cut. */
std::string display(std::string_view s, int max);
/** A plugin's text as the API wants it: refused, not cleaned. `max` in code points. */
bool isPlain(std::string_view s, int min, int max);
/** `s` with the values of secret settings blotted out (4 characters or longer). */
std::string redact(std::string s, const std::vector<std::string> &secrets);
}  // namespace text

/** The stored values fitted to the manifest's fields, the defaults for the rest. */
JVal fitSettings(const JVal &values, const Manifest &m);
/** Settings a `settings.migrate` may not change: every lan-host, and what a net entry's `$setting:` names. */
std::set<std::string> pinnedSettings(const Manifest &m);
std::set<std::string> secretSettings(const Manifest &m);

// ---- what runs (lane RUN implements it) ---------------------------------------------------------------------------

/** What Settings › Plugins shows of a plugin's run. The members named ...Json are JSON text, "null" for none. */
struct RunView {
  std::string state = "stopped";  // the Mac's RigPluginRunState names
  std::string reasonJson = "null";
  std::string statusJson = "null";  // {"state","text"} while running
  std::string netJson = "null";
  bool crashStopped = false;
  bool hearing = false;
  int logs = 0;
};

class Runs {
 public:
  virtual ~Runs() = default;
  virtual RunView view(const std::string &id) = 0;
  /** Starts it; the store has already said it may (`Plugins::start`). "" = starting, else why not. */
  virtual std::string start(const Installed &p, bool byUser) = 0;
  /** Stops it with the API's `reason`; `done` on the UI thread once nothing of it runs (at once if nothing does). */
  virtual void stop(const std::string &id, const std::string &reason, std::function<void()> done) = 0;
  /** The stopped plugin's runner goes with its crash count: another version is there now, or none. */
  virtual void forget(const std::string &id) = 0;
  virtual bool live(const std::string &id) = 0;      // it runs code now, or will in a moment
  virtual bool changing(const std::string &id) = 0;  // starting, stopping or restarting
  /** A plugin plays, or this one has a window or an import open: no update now. */
  virtual bool busy(const std::string &id) = 0;
  virtual bool paused() = 0;  // Pause all plugins
  /** The user saved its settings: every value, secrets too (settings.changed). */
  virtual void settingsChanged(const std::string &id, const JVal &all) = 0;
  /** soundPack.changed: {"state","version"} as JSON. */
  virtual void packChanged(const std::string &id, const std::string &json) = 0;
  virtual void instrumentsChanged() = 0;  // instruments.changed, to every plugin that may see them
  /** Something in the list changed: Perform's tabs, the export list. */
  virtual void listChanged() = 0;
};

// ---- what the app gives -------------------------------------------------------------------------------------------

struct Services {
  fs::path root;     // the plugins' folder
  bool persist = true;  // false (the self-test): state and secrets stay in memory
  std::string rigVersion;  // "2.9.0", without the Windows suffix
  std::string userAgent;
  std::function<void(std::function<void()>)> post;             // onto the UI thread. Any thread
  std::function<void(int ms, std::function<void()>)> later;    // on the UI thread after a while
  /** window.__rigShell[fn](...args), when the page has it; `args` is JSON text of an array. */
  std::function<void(const std::string &fn, const std::string &args)> page;
  /** The same with its answer as JSON text ("" = no page, or no answer). */
  std::function<void(const std::string &fn, const std::string &args, std::function<void(std::string)>)> askPage;
  std::function<void(const std::string &)> log;                // any thread
  std::function<void(std::function<void(fs::path)>)> pickFolder;  // an empty path: cancelled
  std::function<std::string(const fs::path &)> recycle;        // to the Recycle Bin; "" = done. Any thread
  std::function<std::vector<fs::path>()> sampleRoots;          // My Samples, the first is where new packs go
  std::function<void()> rescanSamples;                         // the page's own Rescan
  /** Is it a recording Rig can play: decoded whole once. Any thread. */
  std::function<Result<SoundInfo>(const fs::path &file, std::int64_t maxBytes)> checkSound;
  std::function<bool()> updatesEnabled;                        // Settings › Updates
  /** Tests only: a catalogue's address, a download origin, an extra key. Never set in a release. */
  std::string testCatalogue, testDownloads, testKey;
};

// ---- the store ----------------------------------------------------------------------------------------------------

struct Impl;

class Plugins {
 public:
  Plugins(Services s, Runs &runs);
  ~Plugins();
  Plugins(const Plugins &) = delete;
  Plugins &operator=(const Plugins &) = delete;

  /** The engine is up: revocations first, then every enabled integration starts (unless `safeStart`). */
  void launch(bool safeStart);
  /** Before the app ends: what storage.set wrote reaches the disk, half-done downloads go. The runs are stopped first. */
  void quit();

  // ---- the page
  /** The rigShell methods answered here. RUN answers pluginStart, pluginStop, pluginPauseAll and pluginLogs. */
  static const std::vector<std::string> &methods();
  void handle(const std::string &method, const JVal &body, std::function<void(std::string json)> reply);
  /** Something about a run changed (state, status, log count): Settings redraws, at most every 0.3 s. */
  void changed();
  /** The daily update check goes out: the catalogue is read with it. */
  void refreshCatalogue(const std::string &reason);

  // ---- for the runner
  std::vector<Installed> list();
  Result<Installed> load(const std::string &id);
  /** Checks that it may run (enabled, allowed, not withdrawn, settings filled in, not paused), then Runs::start. */
  std::string start(const std::string &id, bool byUser);
  /** Every value of its settings, secrets too, fitted: what `welcome` and settings.get give the plugin. */
  JVal settings(const Installed &p);
  /** The settingsVersion they were stored under; nullopt: never stored (no migration). */
  std::optional<int> settingsStoredVersion(const std::string &id);
  /** A migration's or settings.set's answer, already checked by the session. */
  void storeSettings(const Installed &p, const JVal &values);
  /** storage.get: the plugin's whole store, an object. */
  const JVal &storage(const std::string &id);
  /** storage.set: null removes. "" = kept, else the API's error code (too-large past `max` bytes, stopped, invalid). */
  std::string storageSet(const std::string &id, const std::string &key, const JVal &value, std::size_t max = 256u << 10);
  /** "Keep playing quietly while I play" (`play`). */
  bool playUnder(const std::string &id);
  void setPlayUnder(const std::string &id, bool on);
  /** Where its window was: x, y, width, height. */
  std::optional<std::vector<double>> windowFrame(const std::string &id);
  void setWindowFrame(const std::string &id, const std::vector<double> &f);
  /** `welcome`'s soundPack: {"state","version"} as JSON, or "" when it brings none. */
  std::string packGreeting(const Installed &p);
  /** soundPack.get after a press: the state it leads to. */
  void askForPack(const std::string &id, std::function<void(std::string state)> answer);
  /** The folder for the user's own sounds of this plugin (<plugins>/<id>/.sounds), made here. */
  fs::path userSounds(const std::string &id);

 private:
  std::unique_ptr<Impl> d_;
};

}  // namespace rigplug
