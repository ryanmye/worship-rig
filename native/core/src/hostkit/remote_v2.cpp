// Bus v2's pure pieces (D49). See remote_v2.h and native/docs/lanes/REMOTE-FULL.md §4.7, §4.10.
#include "remote_v2.h"

#include <algorithm>
#include <cmath>

#include "js_json.h"
#include "js_text.h"

namespace rig::hostkit::remote::v2 {

const char *tierName(Tier t) { return t == Tier::Trusted ? "trusted" : "control"; }

namespace {

bool validId(const std::string &s) {
  if (s.empty() || s.size() > 32) return false;
  return std::all_of(s.begin(), s.end(), [](char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '-';
  });
}

std::string quote(std::string_view s) {
  std::string out;
  jsonQuote(s, out);
  return out;
}

/** An integer seq / have: a JSON number that is a whole number in [0, 2^53]. */
std::optional<std::uint64_t> wholeNumber(const JVal *v) {
  if (!v || v->type != JVal::Num || !(v->num >= 0) || v->num > 9007199254740992.0 || std::floor(v->num) != v->num) {
    return std::nullopt;
  }
  return static_cast<std::uint64_t>(v->num);
}

bool dropped(std::uint32_t cp) {
  return cp < 0x20 || (cp >= 0x7F && cp <= 0x9F) || cp == 0x200E || cp == 0x200F || (cp >= 0x202A && cp <= 0x202E)
         || (cp >= 0x2066 && cp <= 0x2069) || (cp >= 0xD800 && cp <= 0xDFFF) || cp == 0xFEFF;
}

}  // namespace

Message parseMessage(std::string_view payload) {
  Message m;
  ParseResult p = jsonParse(decodeUtf8(payload), 64);
  if (!p.ok || p.tooDeep || p.value.type != JVal::Obj) return m;
  const JVal &o = p.value;
  const JVal *t = o.get("t");
  if (!t || t->type != JVal::Str) return m;
  m.t = t->str;
  const JVal *id = o.get("id");
  if (id && id->type == JVal::Str && validId(id->str)) m.id = id->str;
  if (m.t == "hello") {
    m.kind = Kind::Hello;
    const JVal *have = o.get("have");
    if (have && have->type != JVal::Null) {
      m.have = wholeNumber(have);
      if (!m.have) m.kind = Kind::Bad;
    }
    const JVal *name = o.get("name");
    if (name && name->type == JVal::Str) m.name = name->str.substr(0, 1024);
  } else if (m.t == "cmd") {
    const JVal *c = o.get("cmd");
    if (c && c->type == JVal::Str && c->str.size() <= 32) {
      m.kind = Kind::Cmd;
      m.cmd = c->str;
    }
  } else if (m.t == "get") {
    const JVal *w = o.get("what");
    if (w && w->type == JVal::Str && w->str.size() <= 32) {
      m.kind = Kind::Get;
      m.what = w->str;
    }
  } else if (m.t == "trust") {
    const JVal *w = o.get("want");
    if (w && w->type == JVal::Bool) {
      m.kind = Kind::Trust;
      m.want = w->b;
    }
  } else if (m.t == "sub") {
    const JVal *mt = o.get("meters");
    m.subOk = true;
    if (mt && mt->type == JVal::Obj) {
      const JVal *slots = mt->get("slots");
      if (slots && slots->type == JVal::Arr && slots->arr.size() <= 16) {
        for (const JVal &s : slots->arr) {
          const auto n = wholeNumber(&s);
          if (!n || *n > 15) m.subOk = false;
          else m.slots |= 1u << *n;
        }
      } else if (slots) {
        m.subOk = false;
      }
      const JVal *out = mt->get("out");
      const JVal *rta = mt->get("rta");
      m.out = out && out->type == JVal::Bool && out->b;
      m.rta = rta && rta->type == JVal::Bool && rta->b;
    } else if (mt && mt->type != JVal::Null) {
      m.subOk = false;
    }
    if (m.subOk) m.kind = Kind::Sub;
  } else if (m.t == "op") {
    m.kind = Kind::Op;
  } else if (m.t == "act") {
    m.kind = Kind::Act;
  } else if (m.t == "ping") {
    m.kind = Kind::Ping;
  }
  return m;
}

std::optional<std::string> gate(Tier tier, const Message &m, bool locked) {
  switch (m.kind) {
    case Kind::Bad:
      return std::string("invalid");
    case Kind::Op:
    case Kind::Act:
      if (tier != Tier::Trusted) return std::string("not-trusted");
      return std::nullopt;
    case Kind::Cmd:
      if (tier != Tier::Trusted && locked && m.cmd != "panic") return std::string("locked");
      return std::nullopt;
    default:
      return std::nullopt;
  }
}

std::string cleanName(std::string_view raw, std::string_view ua, std::size_t max) {
  const std::string text = decodeUtf8(raw);
  std::string out;
  std::size_t i = 0, n = 0;
  while (i < text.size() && n < max) {
    const std::uint32_t cp = nextCodePoint(text, i);
    if (dropped(cp)) continue;
    appendCodePoint(out, cp);
    ++n;
  }
  out = jsTrim(out);
  if (!out.empty()) return out;
  auto has = [&](std::string_view s) { return ua.find(s) != std::string_view::npos; };
  if (has("iPhone")) return "iPhone";
  if (has("iPad")) return "iPad";
  if (has("Android")) return "Android";
  if (has("Macintosh") || has("Mac OS X")) return "Mac";
  if (has("Windows")) return "Windows";
  return "Browser";
}

// ---- Registry

Registry::Registry(V2Limits lim, NowMs now, Random random)
    : lim_(lim), now_(std::move(now)), random_(std::move(random)) {}

Device *Registry::byToken(std::string_view token) {
  for (Device &d : devices_) {
    if (d.token == token) return &d;
  }
  return nullptr;
}

Device *Registry::byId(std::string_view id) {
  for (Device &d : devices_) {
    if (d.id == id) return &d;
  }
  return nullptr;
}

Device *Registry::hello(const std::string &token, const std::string &key, const std::string &pairedKey,
                        const std::string &name, std::string *error) {
  Device *d = byToken(token);
  if (d && d->bindKey != key) {
    if (error) *error = "address-changed";
    return nullptr;
  }
  if (!d) {
    const std::string bind = pairedKey.empty() ? key : pairedKey;
    if (bind != key) {
      if (error) *error = "address-changed";
      return nullptr;
    }
    Device nd;
    nd.id = "d" + std::to_string(nextId_++);
    nd.token = token;
    nd.bindKey = bind;
    devices_.push_back(std::move(nd));
    d = &devices_.back();
    ++version_;
  }
  // unique among the other devices: "iPhone", "iPhone #2", …
  std::string want = name.empty() ? std::string("Browser") : name;
  std::string pick = want;
  for (int k = 2; std::any_of(devices_.begin(), devices_.end(),
                              [&](const Device &o) { return &o != d && o.name == pick; });
       ++k) {
    pick = want + " #" + std::to_string(k);
  }
  if (d->name != pick) {
    d->name = pick;
    ++version_;
  }
  return d;
}

int Registry::requestTrust(Device &d) {
  if (d.tier == Tier::Trusted) return 0;
  const std::int64_t t = now_();
  if (d.check && d.pendingUntil > t) return d.check;  // one request at a time: the same number while it waits
  std::uint8_t b[2];
  int c;
  do {
    random_(b, 2);
    c = (b[0] | b[1] << 8) % 128;
  } while (c < 10 || c > 99);
  d.check = c;
  d.pendingUntil = t + lim_.trustPendingMs;
  ++version_;
  return c;
}

void Registry::dropTrust(Device &d) {
  if (d.tier == Tier::Control && !d.check) return;
  d.tier = Tier::Control;
  d.check = 0;
  d.pendingUntil = 0;
  ++version_;
}

bool Registry::allow(std::string_view id) {
  Device *d = byId(id);
  if (!d || !d->check || d->pendingUntil <= now_()) return false;
  d->tier = Tier::Trusted;
  d->check = 0;
  d->pendingUntil = 0;
  ++version_;
  return true;
}

bool Registry::deny(std::string_view id) {
  Device *d = byId(id);
  if (!d || !d->check) return false;
  d->check = 0;
  d->pendingUntil = 0;
  ++version_;
  return true;
}

bool Registry::setControl(std::string_view id) {
  Device *d = byId(id);
  if (!d) return false;
  const bool was = d->tier == Tier::Trusted || d->check;
  dropTrust(*d);
  return was;
}

std::string Registry::remove(std::string_view id) {
  auto it = std::find_if(devices_.begin(), devices_.end(), [&](const Device &d) { return d.id == id; });
  if (it == devices_.end()) return {};
  std::string tok = it->token;
  devices_.erase(it);
  ++version_;
  return tok;
}

void Registry::prune(const std::function<bool(const std::string &)> &paired) {
  const auto n = devices_.size();
  devices_.erase(std::remove_if(devices_.begin(), devices_.end(), [&](const Device &d) { return !paired(d.token); }),
                 devices_.end());
  if (devices_.size() != n) ++version_;
}

void Registry::clear() {
  if (devices_.empty()) return;
  devices_.clear();
  ++version_;
}

std::vector<std::string> Registry::expire() {
  std::vector<std::string> out;
  const std::int64_t t = now_();
  for (Device &d : devices_) {
    if (d.check && d.pendingUntil <= t) {
      d.check = 0;
      d.pendingUntil = 0;
      out.push_back(d.id);
      ++version_;
    }
  }
  return out;
}

bool Registry::take(Bucket &b, double perSec, double burst) {
  const std::int64_t t = now_();
  if (b.tokens < 0) {
    b.tokens = burst;
    b.at = t;
  }
  b.tokens = std::min(burst, b.tokens + static_cast<double>(t - b.at) / 1000.0 * perSec);
  b.at = t;
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}

std::optional<Pending> Registry::pending() const {
  const std::int64_t t = now_();
  const Device *best = nullptr;
  for (const Device &d : devices_) {
    if (d.check && d.pendingUntil > t && (!best || d.pendingUntil < best->pendingUntil)) best = &d;
  }
  if (!best) return std::nullopt;
  return Pending{best->id, best->name, best->check, best->pendingUntil - t};
}

std::string Registry::devicesJson() const {
  const std::int64_t t = now_();
  std::string j = "[";
  for (std::size_t i = 0; i < devices_.size(); ++i) {
    const Device &d = devices_[i];
    if (i) j += ",";
    const bool waiting = d.check && d.pendingUntil > t;
    j += "{\"id\":" + quote(d.id) + ",\"name\":" + quote(d.name) + ",\"tier\":\"" + tierName(d.tier)
         + "\",\"address\":" + quote(d.bindKey) + ",\"check\":" + (waiting ? std::to_string(d.check) : "null")
         + ",\"pendingSec\":" + std::to_string(waiting ? (d.pendingUntil - t + 999) / 1000 : 0) + "}";
  }
  return j + "]";
}

// ---- Feed

Feed::Published Feed::classify(std::string_view json) const {
  Published r;
  if (json.size() > lim_.snapshotMax) return r;
  // a snapshot is big: parse only its head would be cheaper, but the page builds it once per request
  ParseResult p = jsonParse(decodeUtf8(json), 96);
  if (!p.ok || p.tooDeep || p.value.type != JVal::Obj) return r;
  const JVal *t = p.value.get("t");
  if (!t || t->type != JVal::Str) return r;
  const auto seq = wholeNumber(p.value.get("seq"));
  r.hasSeq = seq.has_value();
  r.seq = seq.value_or(0);
  if (t->str == "snap") r.type = r.hasSeq ? Type::Snap : Type::Bad;
  else if (json.size() > lim_.publishMax) r.type = Type::Bad;
  else if (t->str == "patch") r.type = r.hasSeq ? Type::Patch : Type::Bad;
  else if (t->str == "ctl") r.type = Type::Ctl;
  else if (t->str == "ev") r.type = Type::Ev;
  else if (t->str == "m") r.type = json.size() <= 4096 ? Type::Meter : Type::Bad;
  return r;
}

void Feed::addPatch(std::uint64_t seq, std::string json) {
  if (!hasLatest_ || seq != latest_ + 1) {  // a reloaded page (seq starts over) or a gap: nothing old is a base
    ring_.clear();
    bytes_ = 0;
    snap_.clear();
  }
  latest_ = seq;
  hasLatest_ = true;
  bytes_ += json.size();
  ring_.emplace_back(seq, std::move(json));
  while (!ring_.empty() && (ring_.size() > lim_.ringPatches || bytes_ > lim_.ringBytes)) {
    bytes_ -= ring_.front().second.size();
    if (!snap_.empty() && ring_.front().first > snapSeq_) snap_.clear();  // a patch after the snapshot is gone
    ring_.pop_front();
  }
}

void Feed::setSnapshot(std::uint64_t seq, std::string json) {
  if (!hasLatest_ || seq > latest_) {  // a fresh page: its snapshot is the base, the old ring is not
    ring_.clear();
    bytes_ = 0;
    latest_ = seq;
    hasLatest_ = true;
  } else if (seq < latest_) {
    // older than patches already out: a base only if every later patch is still here
    if (ring_.empty() || ring_.front().first > seq + 1) return;
  }
  snap_ = std::move(json);
  snapSeq_ = seq;
}

void Feed::clear() {
  ring_.clear();
  bytes_ = 0;
  snap_.clear();
  ctl_.clear();
  hasLatest_ = false;
  latest_ = 0;
}

std::optional<std::vector<const std::string *>> Feed::after(std::uint64_t have) const {
  if (!hasLatest_ || have > latest_) return std::nullopt;
  std::vector<const std::string *> out;
  if (have == latest_) return out;
  if (ring_.empty() || ring_.front().first > have + 1) return std::nullopt;
  for (const auto &p : ring_) {
    if (p.first > have) out.push_back(&p.second);
  }
  return out;
}

const std::string *Feed::snapshot() const { return snap_.empty() ? nullptr : &snap_; }

std::string subsJson(const Sub &s) {
  std::string j = "{\"t\":\"subs\",\"meters\":{\"slots\":[";
  bool first = true;
  for (int i = 0; i < 16; ++i) {
    if (!(s.slots & (1u << i))) continue;
    if (!first) j += ",";
    first = false;
    j += std::to_string(i);
  }
  j += "],\"out\":";
  j += s.out ? "true" : "false";
  j += ",\"rta\":";
  j += s.rta ? "true" : "false";
  return j + "}}";
}

}  // namespace rig::hostkit::remote::v2
