#include "desk.h"

#include <algorithm>
#include <map>

namespace rigwin {

using rigplug::J;

namespace {

constexpr std::size_t kMaxShortcuts = 16;  // the page has 7
constexpr std::size_t kMaxLength = 80;
constexpr std::size_t kMaxModes = 12;

std::string lower(std::string s) {
  for (char &c : s) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c + 32);
  }
  return s;
}

/** Scan codes, set 1: the same places on every keyboard. */
const std::map<std::string, unsigned> &places() {
  static const std::map<std::string, unsigned> m = [] {
    std::map<std::string, unsigned> r;
    const auto row = [&r](const char *keys, unsigned first) {
      for (; *keys; ++keys) r[std::string(1, *keys)] = first++;
    };
    row("1234567890-=", 0x02);
    row("qwertyuiop[]", 0x10);
    row("asdfghjkl;'`", 0x1E);
    row("\\zxcvbnm,./", 0x2B);
    return r;
  }();
  return m;
}

const std::map<std::string, unsigned> &named() {
  static const std::map<std::string, unsigned> m = {
      {"space", 0x20},  {"tab", 0x09},      {"backspace", 0x08}, {"delete", 0x2E}, {"insert", 0x2D}, {"return", 0x0D},
      {"enter", 0x0D},  {"escape", 0x1B},   {"esc", 0x1B},       {"up", 0x26},     {"down", 0x28},   {"left", 0x25},
      {"right", 0x27},  {"home", 0x24},     {"end", 0x23},       {"pageup", 0x21}, {"pagedown", 0x22}};
  return m;
}

/** F1 to F24, else 0. */
unsigned functionKey(const std::string &k) {
  if (k.size() < 2 || k.size() > 3 || k[0] != 'f' || k[1] == '0') return 0;
  unsigned n = 0;
  for (std::size_t i = 1; i < k.size(); ++i) {
    if (k[i] < '0' || k[i] > '9') return 0;
    n = n * 10 + static_cast<unsigned>(k[i] - '0');
  }
  return n <= 24 ? 0x6F + n : 0;
}

unsigned modifier(const std::string &m) {
  if (m == "control" || m == "ctrl" || m == "commandorcontrol" || m == "cmdorctrl") return Shortcut::control;
  if (m == "alt" || m == "option") return Shortcut::alt;
  if (m == "shift") return Shortcut::shift;
  if (m == "command" || m == "cmd" || m == "super" || m == "meta") return Shortcut::win;
  return 0;
}

/** One line of a name for a menu: control characters become one space, at most `max` characters. */
std::string oneLine(const std::string &s, std::size_t max = 80) {
  std::string out;
  std::size_t n = 0;
  for (std::size_t i = 0; i < s.size();) {
    const auto c = static_cast<unsigned char>(s[i]);
    if (c < 0x20 || c == 0x7F) {
      if (!out.empty() && out.back() != ' ') {
        out += ' ';
        ++n;
      }
      ++i;
      continue;
    }
    if (n == max) {
      out += "…";
      break;
    }
    const std::size_t len = c < 0x80 ? 1 : c < 0xE0 ? 2 : c < 0xF0 ? 3 : 4;
    out.append(s, i, len);
    i += len;
    ++n;
  }
  const std::size_t a = out.find_first_not_of(' ');
  return a == std::string::npos ? "" : out.substr(a, out.find_last_not_of(' ') - a + 1);
}

/** "Name  (D)" */
std::string label(const J &mode) {
  const std::string name = oneLine(mode["name"].str());
  const std::string key = oneLine(mode["key"].str(), 8);
  return (name.empty() ? "Untitled" : name) + (key.empty() ? "" : "  (" + key + ")");
}

J read(const std::string &state) {
  const auto j = J::parse(state);
  return j && j->isObj() ? *j : J();
}

}  // namespace

std::optional<Shortcut> readShortcut(const std::string &acc) {
  if (acc.empty() || acc.size() > kMaxLength) return std::nullopt;
  Shortcut s;
  std::size_t at = 0;
  for (std::size_t plus; (plus = acc.find('+', at)) != std::string::npos; at = plus + 1) {
    const unsigned m = modifier(lower(acc.substr(at, plus - at)));
    if (!m || (s.mods & m)) return std::nullopt;
    s.mods |= m;
  }
  const std::string key = lower(acc.substr(at));
  const unsigned f = functionKey(key);
  if (f) {
    s.vk = f;
  } else if (const auto p = places().find(key); p != places().end()) {
    s.scan = p->second;
  } else if (const auto n = named().find(key); n != named().end()) {
    s.vk = n->second;
  } else {
    return std::nullopt;
  }
  const int strong = !!(s.mods & Shortcut::control) + !!(s.mods & Shortcut::alt) + !!(s.mods & Shortcut::win);
  if (!f && strong < 2) return std::nullopt;
  return s;
}

std::optional<std::vector<std::string>> shortcutList(const J &body) {
  const J &list = body["accs"];
  if (!list.isArr() || list.size() > kMaxShortcuts) return std::nullopt;
  std::vector<std::string> out;
  for (const J &x : list.items()) {
    if (!x.isStr() || x.str().size() > kMaxLength) return std::nullopt;
    out.push_back(x.str());
  }
  return out;
}

std::vector<TrayItem> trayMenu(const std::string &state) {
  const J s = read(state);
  const bool ready = s.isObj();
  const J &cur = s["current"];
  std::vector<TrayItem> m;
  const auto line = [&m] { m.push_back({}); };
  const auto command = [&](std::string text, J cmd, bool checked = false) {
    cmd.set("v", 1);  // the bus' version: without it no command is one
    m.push_back({TrayItem::command, std::move(text), cmd.dump(), ready, checked});
  };
  const std::string now = !ready ? "Worship Rig is starting…" : cur.isObj() ? "Now: " + label(cur) : "No song selected";
  m.push_back({TrayItem::info, now, "", false, false});
  line();
  std::size_t n = 0;
  if (s["modes"].isArr()) {
    for (const J &mode : s["modes"].items()) {
      if (n == kMaxModes) break;
      if (!mode["id"].isStr()) continue;
      command(label(mode), J::obj({{"type", "selectMode"}, {"id", mode["id"].str()}}),
              cur.isObj() && cur["id"].str() == mode["id"].str());
      ++n;
    }
  }
  if (n) line();
  command("Previous", J::obj({{"type", "prevMode"}}));
  command("Next", J::obj({{"type", "nextMode"}}));
  command("Panic (all notes off)", J::obj({{"type", "panic"}}));
  line();
  const bool low = s["lowResource"].yes();
  command("Low-resource mode", J::obj({{"type", "lowResource"}, {"on", !low}}), low);
  line();
  m.push_back({TrayItem::open, "Open Worship Rig", "", true, false});
  m.push_back({TrayItem::quit, "Quit Worship Rig", "", true, false});
  return m;
}

std::string trayTip(const std::string &state) {
  const J s = read(state);
  return s["current"].isObj() ? "Worship Rig: " + label(s["current"]) : "Worship Rig";
}

std::wstring startCommand(const std::wstring &exe) { return L"\"" + exe + L"\" --hidden"; }

std::wstring startProgram(const std::wstring &c) {
  if (c.size() < 3 || c[0] != L'"') return {};
  const std::size_t end = c.find(L'"', 1);
  return end == std::wstring::npos ? std::wstring() : c.substr(1, end - 1);
}

bool startSwitchedOff(const unsigned char *mark, std::size_t bytes) { return bytes > 0 && (mark[0] & 1); }

}  // namespace rigwin
