// Until the store is written: nothing is installed, and every question gets a plain answer.
#include "store.h"

namespace rigplug {

struct Impl {
  Services s;
  Runs &runs;
  JVal none;
};

const char *kindName(Kind k) {
  return k == Kind::Importer ? "importer" : k == Kind::Integration ? "integration" : "content";
}
std::optional<std::string> readFile(const Installed &, std::string_view, std::size_t) { return std::nullopt; }
std::optional<fs::path> checkedPath(const Installed &, std::string_view) { return std::nullopt; }
namespace text {
std::string display(std::string_view s, int max) { return std::string(s.substr(0, static_cast<std::size_t>(max))); }
bool isPlain(std::string_view s, int min, int max) {
  return s.size() >= static_cast<std::size_t>(min) && s.size() <= static_cast<std::size_t>(max);
}
std::string redact(std::string s, const std::vector<std::string> &) { return s; }
}  // namespace text
JVal fitSettings(const JVal &values, const Manifest &) { return values; }
std::set<std::string> pinnedSettings(const Manifest &) { return {}; }
std::set<std::string> secretSettings(const Manifest &) { return {}; }

Plugins::Plugins(Services s, Runs &runs) : d_(new Impl{std::move(s), runs, {}}) { d_->none.type = JVal::Obj; }
Plugins::~Plugins() = default;
void Plugins::launch(bool) {}
void Plugins::quit() {}
const std::vector<std::string> &Plugins::methods() {
  static const std::vector<std::string> m = {"pluginList", "pluginCatalog"};
  return m;
}
void Plugins::handle(const std::string &m, const JVal &, std::function<void(std::string)> reply) {
  reply(m == "pluginList" ? R"({"plugins":[],"problems":{},"safeStart":false,"api":"1.7","paused":false,"developer":false})"
                          : R"({"ok":false,"error":"not there yet"})");
}
void Plugins::changed() {}
void Plugins::refreshCatalogue(const std::string &) {}
std::vector<Installed> Plugins::list() { return {}; }
Result<Installed> Plugins::load(const std::string &) { return Error{"invalid", "not installed"}; }
std::string Plugins::start(const std::string &, bool) { return "not installed"; }
JVal Plugins::settings(const Installed &) { return d_->none; }
std::optional<int> Plugins::settingsStoredVersion(const std::string &) { return std::nullopt; }
void Plugins::storeSettings(const Installed &, const JVal &) {}
const JVal &Plugins::storage(const std::string &) { return d_->none; }
std::string Plugins::storageSet(const std::string &, const std::string &, const JVal &, std::size_t) { return "stopped"; }
bool Plugins::playUnder(const std::string &) { return false; }
void Plugins::setPlayUnder(const std::string &, bool) {}
std::optional<std::vector<double>> Plugins::windowFrame(const std::string &) { return std::nullopt; }
void Plugins::setWindowFrame(const std::string &, const std::vector<double> &) {}
std::string Plugins::packGreeting(const Installed &) { return ""; }
void Plugins::askForPack(const std::string &, std::function<void(std::string)> answer) { answer("missing"); }
fs::path Plugins::userSounds(const std::string &id) { return d_->s.root / id / ".sounds"; }

}  // namespace rigplug
