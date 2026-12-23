// The Windows shell's parts that need no window: text, JSON, paths, the rig://app files, library backups, the log and
// "Copy details". Plain C++20 and std::filesystem, so win_shell_tests runs them on any machine.
// Strings are UTF-8 everywhere; P() and U() are the only way in and out of a std::filesystem::path.
#pragma once
#include <cstdint>
#include <filesystem>
#include <functional>
#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

struct yyjson_doc;
struct yyjson_val;

namespace rigwin {

namespace fs = std::filesystem;

fs::path P(std::string_view utf8);
std::string U(const fs::path &p);

std::optional<std::string> readFile(const fs::path &p, uintmax_t maxBytes = 256u << 20);
/** Through a temporary file and a rename: a crash leaves the old file or the new one. "" = written, else why not. */
std::string writeFile(const fs::path &p, std::string_view bytes);

// ---- JSON: yyjson to read, strings to write
/** A JSON string literal. Bytes that are not UTF-8 become U+FFFD, so the page can always parse the message. */
std::string q(std::string_view s);
/** {"k":v,...}; the values are JSON already. */
std::string obj(const std::vector<std::pair<std::string, std::string>> &kv);
std::string arr(const std::vector<std::string> &jsonValues);
std::string err(std::string_view why);

class Json {
 public:
  explicit Json(std::string_view text);
  ~Json();
  Json(const Json &) = delete;
  Json &operator=(const Json &) = delete;
  yyjson_val *root() const { return root_; }

 private:
  yyjson_doc *doc_ = nullptr;
  yyjson_val *root_ = nullptr;
};
/** o[key] as a string, bool, number; the default when absent or another type (o may be null). */
std::string jstr(yyjson_val *o, const char *key, std::string_view otherwise = "");
bool jbool(yyjson_val *o, const char *key, bool otherwise = false);
double jnum(yyjson_val *o, const char *key, double otherwise = 0);
yyjson_val *jget(yyjson_val *o, const char *key);
std::string jtext(yyjson_val *v);  // v as JSON text

// ---- where things live
struct Paths {
  fs::path exeDir;      // Worship Rig.exe, app/, docs/, Licenses/
  fs::path app;         // app/
  fs::path docs;        // docs/
  fs::path licenses;    // Licenses/
  fs::path data;        // %APPDATA%\Worship Rig: backups, settings.json, user-samples.json
  fs::path backups;
  fs::path manifest;    // the merged My Samples list the core reads
  fs::path local;       // %LOCALAPPDATA%\Worship Rig: web (the page's storage), logs
  fs::path web;
  fs::path logs;
  fs::path recordings;  // Music\Worship Rig
  fs::path samples;     // Music\Worship Rig\Samples
};
/** The normal places, or everything under `root` (the self-test). */
Paths makePaths(const fs::path &exeDir, const fs::path &roaming, const fs::path &local, const fs::path &music,
                const fs::path &root = {});

// ---- rig://app
struct Response {
  int status = 200;
  std::string type;
  std::string body;
  std::vector<std::pair<std::string, std::string>> extra;
};
/** "/js/main.js" out of "rig://app/js/main.js?x#y", percent-decoded; nullopt = not an address of ours. */
std::optional<std::string> appPath(std::string_view url);
/** A path the file routes may open: no "..", no drive, stream or device name, no control characters. */
bool safePath(std::string_view path);
std::optional<std::pair<size_t, size_t>> parseRange(std::string_view header, size_t size);
/** js/main.js with its engine import pointed at the bridge; unchanged when the line isn't there. */
std::string patchedMain(std::string text);
/** The files of app/ and docs/ (RigSchemeHandler.swift's rules); the /api routes are the caller's. */
Response serveFile(const Paths &paths, const std::string &path, const std::string &range);
Response text(int status, std::string_view body, std::string_view type = "text/plain");
std::string headerLines(const Response &r);

/** The document-start script: `bridge`, the config line, the files of app/js/native-shell in name order, `after`. */
std::string documentStart(const fs::path &appDir, std::string_view bridge, std::string_view configJson,
                          std::string_view after, std::vector<std::string> *problems);

// ---- library backups (RigLibrary.swift's RigBackups)
namespace backups {
constexpr size_t kMaxBytes = 16u << 20;
constexpr size_t kKeepLibrary = 10;
constexpr size_t kKeepUnreadable = 5;
constexpr int kMaxSchema = 2;
bool isLibrary(std::string_view text);
/** {"path"} or {"error"} as JSON. `now` as "yyyyMMdd-HHmmss" (tests); empty = the clock. */
std::string write(const fs::path &dir, std::string_view text, bool unreadable, std::string now = "");
struct Found {
  fs::path path;
  std::string text;
  double savedAtMs = 0;
};
/** The newest file that holds a whole library; older good ones stand in for bad newer ones. */
std::optional<Found> latest(const fs::path &dir);
/** latestBackup's answer: {path, origin, savedAt, text, via}. */
std::string payload(const Found &f, std::string_view via);
}  // namespace backups

// ---- the log: one file of at most `cap` bytes and `keep` older ones
class Log {
 public:
  void open(const fs::path &dir, size_t cap = 1u << 20, int keep = 3);
  void line(std::string_view s);
  std::vector<std::string> last(size_t n);
  fs::path file() const { return file_; }

 private:
  void rotate();
  std::mutex m_;
  fs::path file_;
  size_t size_ = 0;
  size_t cap_ = 0;
  int keep_ = 0;
  std::vector<std::string> recent_;  // a ring of the last kRecent lines
  size_t at_ = 0;
};

/** `text` without the person: their profile folder (any spelling of its slashes and case) and their account name. */
std::string redact(std::string text, const std::string &profileDir, const std::string &userName,
                   const std::string &computerName);

/** A name a file can have on Windows: no \ / : * ? " < > |, no reserved name, no dot or space at the end. */
std::string fileName(std::string_view wanted, std::string_view otherwise = "Worship Rig");

/** `target` lies in `dir` (both resolved). */
bool inside(const fs::path &target, const fs::path &dir);

std::string localTime(const char *format, int64_t epochSeconds = -1);

}  // namespace rigwin
