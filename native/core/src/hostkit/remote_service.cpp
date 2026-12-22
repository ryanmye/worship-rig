// The browser remote's decisions (remote lane, D45). See remote_service.h and native/docs/lanes/REMOTE.md §2.3.
#include "remote_service.h"

#include <algorithm>
#include <cmath>

#include "bus_check.h"
#include "js_json.h"
#include "js_text.h"
#include "rig/rig_bus.h"

namespace rig::hostkit::remote {

const char *const kPageCommands[7] = {"prevSong", "nextSong", "prevSnapshot", "nextSnapshot",
                                      "panic",    "droneOn",  "droneOff"};

namespace {

bool isPageCommand(const std::string &s) {
  return std::any_of(std::begin(kPageCommands), std::end(kPageCommands), [&](const char *c) { return s == c; });
}

/** A command id: 1..32 of [A-Za-z0-9_-] (the page makes them; anything else is refused, never echoed raw). */
bool validId(const std::string &s) {
  if (s.empty() || s.size() > 32) return false;
  return std::all_of(s.begin(), s.end(), [](char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
  });
}

/** A JSON number already checked as an integer index or count, as text; huge values are capped (skeptic-2 C8:
 *  casting 1e300 to an integer is undefined behaviour). */
std::string intText(double d) {
  if (!(d >= 0)) return "0";
  return std::to_string(static_cast<long long>(d < 1e9 ? d : 1e9));
}

/** The first `max` code points of WTF-8 text. */
std::string cutCodePoints(const std::string &s, std::size_t max) {
  std::size_t i = 0, n = 0;
  while (i < s.size() && n < max) {
    nextCodePoint(s, i);
    ++n;
  }
  return s.substr(0, i);
}

std::string quote(std::string_view s) {
  std::string out;
  jsonQuote(s, out);
  return out;
}

std::string reply(const std::string &id, bool ok, const std::string &error, const std::string &ret) {
  std::string r = "{";
  if (!id.empty()) r += "\"id\":" + quote(id) + ",";  // validId: plain ASCII, safe as is
  r += ok ? "\"ok\":true" + (ret.empty() ? std::string("}") : ",\"ret\":" + ret + "}") : "\"ok\":false,\"error\":" + quote(error) + "}";
  return r;
}

}  // namespace

bool constantTimeEquals(std::string_view a, std::string_view b) {
  if (a.size() != b.size()) return false;
  unsigned char d = 0;
  for (std::size_t i = 0; i < a.size(); ++i) d |= static_cast<unsigned char>(a[i] ^ b[i]);
  return d == 0;
}

Service::Service(Limits limits, NowMs now, Random random)
    : lim_(limits), now_(std::move(now)), random_(std::move(random)) {
  newCode();
}

void Service::newCode(bool byUser) {
  if (byUser) {
    pausedUntil_ = 0;
    rotations_ = 0;
    pairingUntil_ = now_() + lim_.pairWindowMs;
    removesInRow_ = 0;  // Ryan 2026-11-29: New code starts the Remove count over
    closedByRemoves_ = false;
  }
  std::uint32_t limit = 1;
  for (int i = 0; i < lim_.codeDigits; ++i) limit *= 10;
  const std::uint32_t top = (0xFFFFFFFFu / limit) * limit;  // reject above: every code equally likely
  std::string next;
  do {
    std::uint32_t r = 0;
    do {
      std::uint8_t b[4];
      random_(b, 4);
      r = static_cast<std::uint32_t>(b[0]) | static_cast<std::uint32_t>(b[1]) << 8
          | static_cast<std::uint32_t>(b[2]) << 16 | static_cast<std::uint32_t>(b[3]) << 24;
    } while (r >= top);
    std::string s = std::to_string(r % limit);
    next = std::string(static_cast<std::size_t>(lim_.codeDigits) - s.size(), '0') + s;
  } while (next == code_);
  code_ = next;
  globalFailures_ = 0;
  ++infoVersion_;
}

void Service::openPairing() {
  pairingUntil_ = now_() + lim_.pairWindowMs;
  removesInRow_ = 0;  // switched on: a fresh window, a fresh count
  closedByRemoves_ = false;
  ++infoVersion_;
}

bool Service::noteRemove() {
  if (++removesInRow_ < kRemovesToClose) return false;
  removesInRow_ = 0;
  const bool wasOpen = pairingMs() > 0;
  pairingUntil_ = 0;
  closedByRemoves_ = true;
  if (wasOpen) ++infoVersion_;
  return wasOpen;
}

bool Service::newCodeFromPhone() {
  if (closedByRemoves_ || pausedUntil_ > now_()) return false;
  newCode(false);  // a new code (bumps infoVersion), the pause and the rotation backoff left alone
  pairingUntil_ = now_() + lim_.pairWindowMs;
  return true;
}

std::int64_t Service::pairingMs() const {
  const std::int64_t left = pairingUntil_ - now_();
  return left > 0 ? left : 0;
}

std::int64_t Service::pausedMs() const {
  const std::int64_t left = pausedUntil_ - now_();
  return left > 0 ? left : 0;
}

bool Service::take(Bucket &b, double rate, double burst) {
  const std::int64_t t = now_();
  b.tokens = std::min(burst, b.tokens + static_cast<double>(t - b.at) / 1000.0 * rate);
  b.at = t;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

Service::IpEntry &Service::ipEntry(const std::string &ip) {
  const std::int64_t t = now_();
  auto it = ips_.find(ip);
  if (it == ips_.end()) {
    if (ips_.size() >= lim_.maxTrackedIps) {
      // evict the least recent entry with no failures in its window; churning through addresses must not wipe a
      // guesser's count (skeptic-2 F3). With every entry failing, the oldest goes: the global limit still holds.
      auto victim = ips_.end();
      for (auto i = ips_.begin(); i != ips_.end(); ++i) {
        const bool failing = !i->second.failures.empty() && i->second.failures.back() > t - lim_.failureWindowMs;
        if (!failing && (victim == ips_.end() || i->second.touched < victim->second.touched)) victim = i;
      }
      if (victim == ips_.end()) {
        victim = std::min_element(ips_.begin(), ips_.end(),
                                  [](const auto &a, const auto &b) { return a.second.touched < b.second.touched; });
      }
      ips_.erase(victim);
    }
    IpEntry e;
    e.bucket.tokens = lim_.reqBurst;
    e.bucket.at = t;
    it = ips_.emplace(ip, std::move(e)).first;
  }
  it->second.touched = t;
  while (!it->second.failures.empty() && it->second.failures.front() <= t - lim_.failureWindowMs) {
    it->second.failures.pop_front();
  }
  return it->second;
}

bool Service::allowRequest(const std::string &ip) {
  IpEntry &e = ipEntry(ip);
  return take(e.bucket, lim_.reqRatePerSec, lim_.reqBurst);
}

std::string Service::randomToken() {
  std::uint8_t b[16];
  random_(b, sizeof b);
  static const char *hexd = "0123456789abcdef";
  std::string s;
  for (std::uint8_t x : b) {
    s.push_back(hexd[x >> 4]);
    s.push_back(hexd[x & 15]);
  }
  return s;
}

PairResult Service::pair(const std::string &ip, std::string_view code, const std::string &bindKey,
                         const std::function<bool(const std::string &)> &keep) {
  PairResult r;
  const bool formatOk = code.size() == static_cast<std::size_t>(lim_.codeDigits)
                        && std::all_of(code.begin(), code.end(), [](char c) { return c >= '0' && c <= '9'; });
  if (!formatOk) {
    r.status = 400;
    r.error = "bad-code-format";
    return r;
  }
  const std::int64_t t = now_();
  if (pairingUntil_ <= t) {
    r.status = 403;
    r.error = "pairing-closed";
    return r;
  }
  if (pausedUntil_ > t) {
    r.status = 429;
    r.error = "paused";
    r.retryAfterSec = static_cast<int>((pausedUntil_ - t + 999) / 1000);
    return r;
  }
  IpEntry &e = ipEntry(ip);
  if (static_cast<int>(e.failures.size()) >= lim_.ipFailuresPerWindow) {
    r.status = 429;
    r.error = "too-many-tries";
    r.retryAfterSec = static_cast<int>((e.failures.front() + lim_.failureWindowMs - t + 999) / 1000);
    return r;
  }
  if (!constantTimeEquals(code, code_)) {
    e.failures.push_back(t);
    if (lastFailure_ && t - lastFailure_ > lim_.failureDecayMs) globalFailures_ = 0;  // old typos don't add up (N4)
    lastFailure_ = t;
    if (++globalFailures_ >= lim_.globalFailuresBeforeRotate) {
      newCode();  // resets globalFailures_; Settings shows the new code
      // the pause doubles with each rotation (60 s, 2 min, … 1 h): at most ~20 guesses an hour once it has grown,
      // against 10^6 codes (skeptic-2 C3: a flat minute allowed ~28,800 a day)
      std::int64_t pause = lim_.failureWindowMs;
      for (int i = 0; i < rotations_ && pause < lim_.maxPauseMs; ++i) pause *= 2;
      pausedUntil_ = t + std::min(pause, lim_.maxPauseMs);
      ++rotations_;
    }
    r.status = 403;
    r.error = "wrong-code";
    return r;
  }
  if (tokens_.size() >= lim_.maxTokens) {
    // the least recently used token goes, but never one the server keeps (busv2-review S1: a trusted device or an
    // open socket; without `keep`, D45's plain LRU)
    auto victim = tokens_.end();
    for (auto it = tokens_.begin(); it != tokens_.end(); ++it) {
      if (keep && keep(it->value)) continue;
      if (victim == tokens_.end() || it->lastUsed < victim->lastUsed) victim = it;
    }
    if (victim == tokens_.end()) {
      r.status = 403;
      r.error = "too-many-phones";
      return r;
    }
    r.evicted = victim->value;
    tokens_.erase(victim);
  }
  Token tok;
  tok.value = randomToken();
  tok.id = "p" + std::to_string(nextTokenId_++);
  tok.bindKey = bindKey.empty() ? ip : bindKey;
  tok.lastUsed = t;
  tok.bucket.tokens = lim_.cmdBurst;
  tok.bucket.at = t;
  r.token = tok.value;
  tokens_.push_back(std::move(tok));
  rotations_ = 0;  // a phone paired: whoever was guessing is not winning, start the backoff over
  removesInRow_ = 0;  // Ryan 2026-11-29: a pairing between two Removes means they are not "in a row"
  ++infoVersion_;
  return r;
}

Service::Token *Service::findToken(std::string_view token) {
  Token *found = nullptr;
  for (Token &t : tokens_) {  // compare against every token: the time doesn't say which one (or whether) it matched
    if (constantTimeEquals(token, t.value)) found = &t;
  }
  if (found) {
    found->lastUsed = now_();
    plugins_.heard(found->value, found->lastUsed);  // PHONECARD: the card it has open stays open
  }
  return found;
}

bool Service::tokenValid(std::string_view token) { return findToken(token) != nullptr; }

bool Service::hasToken(std::string_view token) const {
  bool found = false;
  for (const Token &t : tokens_) found = constantTimeEquals(token, t.value) || found;
  return found;
}

void Service::forgetAll() {
  tokens_.clear();
  ++infoVersion_;
}

std::vector<std::string> Service::tokens() const {
  std::vector<std::string> out;
  for (const Token &t : tokens_) out.push_back(t.value);
  return out;
}

std::vector<Service::TokenInfo> Service::tokenInfos() const {
  std::vector<TokenInfo> out;
  for (const Token &t : tokens_) out.push_back({t.id, t.value, t.bindKey, t.lastUsed});
  return out;
}

std::string Service::removeTokenById(std::string_view id) {
  const auto it = std::find_if(tokens_.begin(), tokens_.end(), [&](const Token &t) { return t.id == id; });
  if (it == tokens_.end()) return {};
  std::string tok = it->value;
  tokens_.erase(it);
  ++infoVersion_;
  return tok;
}

bool Service::removeToken(std::string_view token) {
  const auto n = tokens_.size();
  tokens_.erase(std::remove_if(tokens_.begin(), tokens_.end(),
                               [&](const Token &t) { return constantTimeEquals(token, t.value); }),
                tokens_.end());
  if (tokens_.size() == n) return false;
  ++infoVersion_;
  return true;
}

std::string Service::tokenKey(std::string_view token) const {
  std::string key;
  for (const Token &t : tokens_) {
    if (constantTimeEquals(token, t.value)) key = t.bindKey;
  }
  return key;
}

bool Service::setState(std::string_view json) {
  JVal m;
  if (busCheckText(json, RIG_BUS_STATE_MAX, true, &m)) return false;
  const JVal *cur = m.get("current");
  const JVal *scene = m.get("scene");
  const JVal *n = scene ? scene->get("n") : nullptr;
  const JVal *name = scene ? scene->get("name") : nullptr;
  const JVal *locked = m.get("locked");
  std::string body;
  body += "\"ready\":true,\"song\":";
  body += cur && cur->type == JVal::Obj ? quote(cutCodePoints(cur->get("name")->str, lim_.songNameMax)) : "null";
  body += ",\"snapshot\":";
  body += name && n && n->type == JVal::Num ? quote(name->str) : "null";
  body += ",\"snapshotN\":";
  body += n && n->type == JVal::Num ? intText(n->num) : "null";
  body += ",\"snapshotCount\":";
  body += scene ? intText(scene->get("count")->num) : "0";
  locked_ = locked && locked->b;
  body += m.get("droneOn")->b ? ",\"droneOn\":true" : ",\"droneOn\":false";
  body += locked_ || screenLocked_ ? ",\"locked\":true" : ",\"locked\":false";  // B1: the screen lock too
  body += ",\"audio\":" + quote(m.get("audio")->str);
  hasState_ = true;
  stateJson_.assign(json.data(), json.size());  // B1: redrawn from it when the screen lock changes
  if (body != viewBody_) {
    viewBody_ = std::move(body);
    ++seq_;
  }
  return true;
}

void Service::setScreenLocked(bool on) {
  if (on == screenLocked_) return;
  screenLocked_ = on;
  if (hasState_) setState(std::string(stateJson_));  // the view's "locked" follows; seq moves when it changed
}

void Service::clearState() {
  if (!hasState_) return;
  hasState_ = false;
  locked_ = false;
  viewBody_.clear();  // the next state differs from "", so it bumps seq again
  ++seq_;
}

std::string Service::viewJson() const {
  if (!hasState_) return "{\"seq\":" + std::to_string(seq_) + ",\"ready\":false}";
  std::string v = "{\"seq\":" + std::to_string(seq_) + "," + viewBody_;
  if (!plugins_.shown().empty()) v += ",\"plugins\":{" + plugins_.shown() + "}";  // PHONECARD: only while one plays
  return v + "}";
}

bool Service::setPlugins(std::string_view json) {
  const std::uint64_t was = plugins_.seq();
  if (!plugins_.publish(json)) return false;
  if (hasState_ && plugins_.seq() != was) ++seq_;
  return true;
}

std::optional<std::string> Service::pluginsOpened() {
  plugins_.keep([this](const std::string &token) { return hasToken(token); });
  return plugins_.opened(now_());
}

/** PHONECARD: `{"cmd":"plugin","id":…,"do":…,…}` (remote_plugins.h). Its own rate limits, not the page commands'. */
CommandResult Service::pluginCommand(Token *t, const std::string &id, const JVal &body) {
  using Do = PluginMessage::Do;
  CommandResult r;
  const PluginMessage m = parsePlugin(body);
  r.error = pluginRefusal(m, false, locked_ || screenLocked_, hasState_);
  if (m.act == Do::Bad) r.status = 400;
  if (!r.error.empty()) return finish(nullptr, id, r);
  if (!plugins_.take(t->value, m, now_())) {
    r.status = 429;
    r.error = "rate-limited";
    return finish(nullptr, id, r);
  }
  r.ok = true;
  if (m.act == Do::List) {
    r.ret = "{\"plugins\":" + plugins_.can() + "}";
  } else if (m.act == Do::Open) {
    plugins_.open(t->value, m.plugin, now_());
  } else {
    r.plugin = plugins_.accept(m, t->id);
    r.ret = "{\"n\":" + std::to_string(plugins_.lastN()) + "}";
  }
  // remembered (a retried id runs once) only where running twice would matter: a press, Start, Stop. A value is set,
  // not flipped, and a slider's many would push the page commands' ids out of the list
  const bool once = m.act == Do::Start || m.act == Do::Stop || (m.act == Do::Input && m.value.empty());
  return finish(once ? t : nullptr, id, r);
}

CommandResult Service::finish(Token *t, const std::string &id, CommandResult r) {
  r.replyJson = reply(id, r.ok, r.error, r.ret);
  // only a command that ran is remembered: a refusal (locked, not-ready) retried later is a new try (skeptic-2 N1)
  if (t && !id.empty() && r.status == 200 && r.ok) {
    t->seen.emplace_back(id, std::make_pair(now_(), r.replyJson));
    while (t->seen.size() > lim_.dedupePerToken) t->seen.pop_front();
  }
  return r;
}

CommandResult Service::command(std::string_view token, std::string_view bodyJson) {
  CommandResult r;
  Token *t = findToken(token);
  if (!t) {
    r.status = 401;
    r.error = "not-paired";
    return finish(nullptr, "", r);
  }
  // the body is at most 1 KB (the server's cap), so it is parsed before the bucket: PANIC must be known to skip it
  ParseResult p = jsonParse(decodeUtf8(bodyJson), 4);
  const JVal *cmd = p.ok && !p.tooDeep && p.value.type == JVal::Obj ? p.value.get("cmd") : nullptr;
  const JVal *idv = p.ok && !p.tooDeep && p.value.type == JVal::Obj ? p.value.get("id") : nullptr;
  const std::string id = idv && idv->type == JVal::Str && validId(idv->str) ? idv->str : "";
  if (id.empty()) {
    r.status = 400;
    r.error = "bad-id";
    return finish(nullptr, "", r);
  }
  // a repeated id (a retried poll request, a WebSocket resend) gets the first answer and runs nothing
  const std::int64_t now = now_();
  while (!t->seen.empty() && t->seen.front().second.first <= now - lim_.dedupeMs) t->seen.pop_front();
  for (const auto &s : t->seen) {
    if (s.first == id) {
      r.ok = s.second.second.find("\"ok\":true") != std::string::npos;
      r.repeated = true;
      r.replyJson = s.second.second;
      return r;
    }
  }
  if (cmd && cmd->type == JVal::Str && cmd->str == "plugin") return pluginCommand(t, id, p.value);  // PHONECARD
  // PANIC skips the per-token bucket: it is idempotent and must get through right after a burst of taps (UI skeptic
  // N1). The per-IP request limit still bounds it. The reply carries the id, so the page knows which press it was.
  const bool isPanic = cmd && cmd->type == JVal::Str && cmd->str == "panic";
  if (!isPanic && !take(t->bucket, lim_.cmdRatePerSec, lim_.cmdBurst)) {
    r.status = 429;
    r.error = "rate-limited";
    return finish(nullptr, id, r);
  }
  if (!(cmd && cmd->type == JVal::Str && isPageCommand(cmd->str))) {
    r.status = 400;
    r.error = "bad-command";
    return finish(nullptr, id, r);
  }
  const std::string &c = cmd->str;
  if (c != "panic") {
    // PANIC always goes; everything else needs a state (to know Lock and the drone) and Lock off. The controller
    // checks Lock again on arrival (the state here may be one throttle window old).
    if (!hasState_) {
      r.error = "not-ready";
      return finish(t, id, r);
    }
    if (locked_ || screenLocked_) {  // remote-mac-skeptic B1: the screen lock (only fed while v2 is on), too
      r.error = "locked";
      return finish(t, id, r);
    }
  }
  std::string type;
  std::string extra;
  if (c == "prevSnapshot") type = "prevScene";
  else if (c == "nextSnapshot") type = "nextScene";
  else if (c == "droneOn" || c == "droneOff") {
    type = "droneToggle";  // with D45's absolute `on`: a doubled or retried press can't flip it twice
    extra = c == "droneOn" ? ",\"on\":true" : ",\"on\":false";
  } else type = c;
  r.ok = true;
  if (c == "panic") {
    // PANIC skips the bucket: copies queued in the same server turn collapse into one (idempotent); the per-IP
    // request limit bounds the rest. A coalesced press is still acked ok (R7; Q3: never after a hand-out, V1).
    if (panicQueued_) return finish(t, id, r);
    panicQueued_ = true;
  }
  r.bus = "{\"v\":1,\"type\":\"" + type + "\"" + extra + ",\"via\":\"remote\"}";
  return finish(t, id, r);
}

}  // namespace rig::hostkit::remote
