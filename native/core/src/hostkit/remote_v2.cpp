// Bus v2's pure pieces (D49). See remote_v2.h and native/docs/lanes/REMOTE-FULL.md §4.7, §4.10.
#include "remote_v2.h"

#include <algorithm>
#include <cmath>

#include "js_json.h"
#include "js_text.h"

namespace rig::hostkit::remote::v2 {

const char *tierName(Tier t) {
  switch (t) {
    case Tier::Trusted:
      return "trusted";
    case Tier::Charts:
      return "charts";
    default:
      return "control";
  }
}

std::optional<Tier> scopeTier(std::string_view scope) {
  if (scope.empty() || scope == "full") return Tier::Trusted;  // a request from before D52 asks for full access
  if (scope == "charts") return Tier::Charts;
  return std::nullopt;
}

const char *scopeName(Tier t) { return t == Tier::Charts ? "charts" : "full"; }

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

struct Range {
  std::uint32_t lo, hi;
};
struct Fold {
  std::uint32_t lo, hi, to;
};
// busv2-review round 2 N2-3: kDropped, kMarks and kFold come from the Unicode Character Database, generated (they were
// hand lists that missed U+2800, Tibetan / Lao marks, mathematical letters…)
#include "remote_v2_names.inc"

/** `cp` in one of the sorted, non-overlapping ranges `r` (binary search). */
template <typename R, std::size_t N>
const R *findRange(const R (&r)[N], std::uint32_t cp) {
  const R *it = std::upper_bound(std::begin(r), std::end(r), cp, [](std::uint32_t c, const R &x) { return c < x.lo; });
  if (it == std::begin(r)) return nullptr;
  --it;
  return cp <= it->hi ? it : nullptr;
}
template <std::size_t N>
bool inRanges(const Range (&r)[N], std::uint32_t cp) {
  return findRange(r, cp) != nullptr;
}

/** Spaces other than ' ' (Zs): made ' ', so two names can't differ by the kind of space. */
const Range kSpaces[] = {{0x00A0, 0x00A0}, {0x1680, 0x1680}, {0x2000, 0x200A}, {0x202F, 0x202F}, {0x205F, 0x205F},
                         {0x3000, 0x3000}};

/**
 * busv2-review S2: code points a name never keeps: controls, format characters, line / paragraph separators, private
 * use, surrogates, the other default-ignorables and U+2800 (kDropped), and the noncharacters.
 */
bool dropped(std::uint32_t cp) {
  return inRanges(kDropped, cp) || (cp & 0xFFFE) == 0xFFFE || (cp >= 0xFDD0 && cp <= 0xFDEF);
}
bool isMark(std::uint32_t cp) { return inRanges(kMarks, cp); }

/** busv2-review S2: Cyrillic / Greek letters drawn like Latin ones, and apostrophe look-alikes. */
std::uint32_t lookAlike(std::uint32_t cp) {
  struct Map {
    std::uint32_t from, to;
  };
  static const Map kMap[] = {
      {0x0430, 'a'}, {0x0435, 'e'}, {0x043E, 'o'}, {0x0440, 'p'}, {0x0441, 'c'}, {0x0443, 'y'}, {0x0445, 'x'},
      {0x0456, 'i'}, {0x0458, 'j'}, {0x0455, 's'}, {0x04BB, 'h'}, {0x0501, 'd'}, {0x0410, 'a'}, {0x0412, 'b'},
      {0x0415, 'e'}, {0x041A, 'k'}, {0x041C, 'm'}, {0x041D, 'h'}, {0x041E, 'o'}, {0x0420, 'p'}, {0x0421, 'c'},
      {0x0422, 't'}, {0x0425, 'x'}, {0x0406, 'i'}, {0x0408, 'j'}, {0x0405, 's'}, {0x03BF, 'o'}, {0x03B1, 'a'},
      {0x03BD, 'v'}, {0x03C1, 'p'}, {0x0391, 'a'}, {0x0392, 'b'}, {0x0395, 'e'}, {0x0396, 'z'}, {0x0397, 'h'},
      {0x0399, 'i'}, {0x039A, 'k'}, {0x039C, 'm'}, {0x039D, 'n'}, {0x039F, 'o'}, {0x03A1, 'p'}, {0x03A4, 't'},
      {0x03A5, 'y'}, {0x03A7, 'x'}, {0x2018, '\''}, {0x2019, '\''}, {0x201B, '\''}, {0x02BC, '\''},
      {0x2032, '\''}, {0x0060, '\''}, {0x00B4, '\''}, {0xFF07, '\''}, {0x0131, 'i'}, {0x2010, '-'},
      {0x2011, '-'}, {0x2012, '-'}, {0x2013, '-'}, {0x2014, '-'}, {0x2212, '-'},
      // round 2 N2-3: Armenian letters drawn as Latin ones, and more apostrophes
      {0x0570, 'h'}, {0x0578, 'n'}, {0x057C, 'n'}, {0x0585, 'o'}, {0x0555, 'o'}, {0x057D, 'u'}, {0x054D, 'u'},
      {0x0581, 'g'}, {0x0566, 'q'}, {0x0575, 'j'}, {0x0574, 'u'}, {0x0548, 'n'}, {0x0561, 'w'},
      {0x055A, '\''}, {0x055B, '\''}, {0x055D, '\''}, {0x02B9, '\''}, {0x02BB, '\''}, {0x02BD, '\''},
      {0x02C8, '\''}, {0x05F3, '\''}, {0x0374, '\''}, {0x1FBF, '\''}, {0x1FBD, '\''},
  };
  for (const Map &m : kMap) {
    if (m.from == cp) return m.to;
  }
  return cp;
}

}  // namespace

Message parseMessage(std::string_view payload) {
  Message m;
  ParseResult p = jsonParse(decodeUtf8(payload), 64);
  if (!p.ok || p.tooDeep || p.value.type != JVal::Obj) return m;
  const JVal &o = p.value;
  jsonStringify(o, m.json);  // N3: the page gets what this gate read, not the bytes as sent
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
    const JVal *sc = o.get("scope");
    if (w && w->type == JVal::Bool) {
      m.kind = Kind::Trust;
      m.want = w->b;
    }
    // D52: the scope asked for; absent = full (as before); anything but "charts" / "full" is invalid
    if (sc && sc->type != JVal::Null) {
      if (sc->type == JVal::Str && scopeTier(sc->str) && !sc->str.empty()) m.scope = sc->str;
      else m.kind = Kind::Bad;
    }
  } else if (m.t == "allow" || m.t == "deny") {  // D52: a full-access phone answers an Allow request
    const JVal *dv = o.get("device");
    const JVal *ck = o.get("check");
    const JVal *sc = o.get("scope");
    const bool devOk = dv && dv->type == JVal::Str && validId(dv->str);
    if (m.t == "deny") {
      if (devOk) m.kind = Kind::Deny;
    } else if (const auto n = wholeNumber(ck); devOk && n && *n <= 999) {
      m.kind = Kind::Allow;
      m.check = static_cast<int>(*n);
      if (sc && sc->type != JVal::Null) {
        if (sc->type == JVal::Str && !sc->str.empty() && scopeTier(sc->str)) m.scope = sc->str;
        else m.kind = Kind::Bad;
      }
    }
    if (m.kind != Kind::Bad) m.device = dv->str;
  } else if (m.t == "newCode") {  // D52: a full-access phone asks for a new pairing code
    m.kind = Kind::NewCode;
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
  } else if (m.t == "op" || m.t == "act") {
    m.kind = m.t == "op" ? Kind::Op : Kind::Act;
    const JVal *f = o.get(m.t == "op" ? "op" : "fn");
    if (f && f->type == JVal::Str && f->str.size() <= 32) m.fn = f->str;
    const JVal *pth = o.get("path");  // D52: the charts level's gate reads a set's path
    if (m.kind == Kind::Op && pth && pth->type == JVal::Str && pth->str.size() <= 240) m.path = pth->str;
    if (m.kind == Kind::Act && m.fn == "panic") {  // S2-2: the same PANIC as cmd panic, when it has no arguments
      const JVal *a = o.get("args");
      m.panicAct = !a || a->type == JVal::Null || (a->type == JVal::Arr && a->arr.empty());
    }
  } else if (m.t == "plugin") {
    m.plugin = parsePlugin(o);
    if (m.plugin.act != PluginMessage::Do::Bad) m.kind = Kind::Plugin;
  } else if (m.t == "ping") {
    m.kind = Kind::Ping;
  }
  return m;
}

bool heavyOp(const Message &m) {
  // round 3 S3-3: and the song-changing actions, whose async part (prepare, apply, re-render) no per-call timer sees
  static const char *const kHeavy[] = {"addSong",     "duplicateSong", "deleteSong",   "resetToFactory",
                                       "addSetlist",  "deleteSetlist", "setChart",     "addFromBank",
                                       "tryBankSong", "keepTrial",     "backFromTrial", "selectSong",
                                       "cueSong",     "go",            "nextSong",     "prevSong",
                                       "cueNext",     "cuePrev",       "restartAudio", "record"};
  // round 4 S4-1: and the D34 page commands that change the song (cmd nextSong / prevSong), at both tiers; the
  // snapshot steps only move levels
  if (m.kind == Kind::Cmd) return m.cmd == "nextSong" || m.cmd == "prevSong";
  if (m.kind != Kind::Op && m.kind != Kind::Act) return false;
  return std::any_of(std::begin(kHeavy), std::end(kHeavy), [&](const char *h) { return m.fn == h; });
}

bool chartsOp(const Message &m) {
  if (m.kind != Kind::Op) return false;
  if (m.fn == "setChart" || m.fn == "chartHistory" || m.fn == "notesHistory") return true;  // D55: + history steps
  if (m.fn != "set") return false;
  // songs.<id>.chart | songs.<id>.notes, the id as remote-ops.js SEG_RE ([A-Za-z0-9_:-]+), not a reserved name
  const std::string &p = m.path;
  if (p.rfind("songs.", 0) != 0) return false;
  const std::size_t dot = p.find('.', 6);
  if (dot == std::string::npos || dot == 6) return false;
  const std::string id = p.substr(6, dot - 6);
  const std::string field = p.substr(dot + 1);
  if (field != "chart" && field != "notes") return false;
  if (id == "__proto__" || id == "constructor" || id == "prototype") return false;
  return std::all_of(id.begin(), id.end(), [](char c) {
    return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == ':'
           || c == '-';
  });
}

std::optional<std::string> gate(Tier tier, const Message &m, bool locked) {
  // busv2-review round 3 S3-1: PANIC, cmd or act, passes at every tier, under Lock and the screen lock too (D34's one
  // rule that always holds; REMOTE-FULL lets the page send either form)
  if (m.isPanic()) return std::nullopt;
  switch (m.kind) {
    case Kind::Bad:
      return std::string("invalid");
    case Kind::Op:
    case Kind::Act:
      if (tier == Tier::Trusted) return std::nullopt;
      // D52: the charts level writes charts and notes only. Ryan 2026-11-29 (switch-on S5): also under Perform Lock
      // and the screen lock (a helper fixes a chart mid-service); every other op of it stays refused. D56: a chart
      // write to the song on the Mac's screen carries `live: true` (the page asked first); remote-host checks that,
      // this gate passes the field through untouched (Message::json)
      if (tier == Tier::Charts && chartsOp(m)) return std::nullopt;
      return std::string("not-trusted");
    case Kind::Cmd:
      if (tier != Tier::Trusted && locked && m.cmd != "panic") return std::string("locked");
      return std::nullopt;
    case Kind::Plugin: {  // PHONECARD (D92): pressing needs what a cmd needs (a plugin starts sound, as the drone does)
      const std::string why = pluginRefusal(m.plugin, tier == Tier::Trusted, locked, true);
      if (!why.empty()) return why;
      return std::nullopt;
    }
    case Kind::Allow:  // D52: answering requests and New code are full access only (the server checks the rest)
    case Kind::Deny:
    case Kind::NewCode:
      if (tier != Tier::Trusted) return std::string("not-trusted");
      return std::nullopt;
    case Kind::Get:  // busv2-review B1 / Q2: the Song bank list and previews are trusted-only (REMOTE-FULL §3.4);
                     // round 2 S2-3: so is the Revert baseline song
      if (m.what == "snapshot") return std::nullopt;
      // D56: D52's `pendingChart` (a held chart's peek) is gone with the hold: an unknown get, as remote-ops GETS
      if (m.what != "packs" && m.what != "bankSong" && m.what != "baseline") return std::string("invalid");
      if (tier != Tier::Trusted) return std::string("not-trusted");
      return std::nullopt;
    default:
      return std::nullopt;
  }
}

std::string cleanName(std::string_view raw, std::string_view ua, std::size_t max, std::size_t marks) {
  const std::string text = decodeUtf8(raw);
  // S2 / N7: invisibles out, spaces made one ' ', marks capped per base; trimmed before the cut (leading spaces
  // don't use up the length), and again after it
  std::vector<std::uint32_t> cps;
  std::size_t i = 0, run = 0;
  while (i < text.size()) {
    std::uint32_t cp = nextCodePoint(text, i);
    if (dropped(cp)) continue;
    if (inRanges(kSpaces, cp)) cp = ' ';
    if (cp == ' ' && (cps.empty() || cps.back() == ' ')) continue;
    if (isMark(cp)) {
      if (cps.empty() || cps.back() == ' ' || ++run > marks) continue;  // a mark with no base, or one too many
    } else {
      run = 0;
    }
    cps.push_back(cp);
  }
  while (!cps.empty() && cps.back() == ' ') cps.pop_back();
  if (cps.size() > max) cps.resize(max);
  while (!cps.empty() && cps.back() == ' ') cps.pop_back();
  std::string out;
  for (std::uint32_t cp : cps) appendCodePoint(out, cp);
  if (!out.empty()) return out;
  auto has = [&](std::string_view s) { return ua.find(s) != std::string_view::npos; };
  if (has("iPhone")) return "iPhone";
  if (has("iPad")) return "iPad";
  if (has("Android")) return "Android";
  if (has("Macintosh") || has("Mac OS X")) return "Mac";
  if (has("Windows")) return "Windows";
  return "Browser";
}

std::string nameSkeleton(std::string_view cleaned) {
  std::string out;
  std::size_t i = 0;
  while (i < cleaned.size()) {
    std::uint32_t cp = nextCodePoint(cleaned, i);
    if (isMark(cp) || dropped(cp)) continue;
    if (cp >= 0xFF01 && cp <= 0xFF5E) cp -= 0xFEE0;  // fullwidth ASCII
    if (const Fold *f = findRange(kFold, cp)) cp = f->to + (cp - f->lo);  // N2-3: NFKC to one ASCII letter / digit
    cp = lookAlike(cp);
    if (cp >= 'A' && cp <= 'Z') cp += 0x20;
    else if (cp >= 0xC0 && cp <= 0xDE && cp != 0xD7) cp += 0x20;  // Latin-1 capitals
    if (inRanges(kSpaces, cp)) cp = ' ';
    appendCodePoint(out, cp);
  }
  return out;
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

bool Registry::trustedAt(std::string_view address) const {
  return std::any_of(devices_.begin(), devices_.end(),
                     [&](const Device &d) { return d.tier == Tier::Trusted && d.bindKey == address; });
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
  d->lastSeen = now_();  // round 5 N5-4
  // unique among the other devices: "iPhone", "iPhone #2", …, compared on the skeleton (S2: an invisible, a Cyrillic
  // letter or a ’ is not another name)
  std::string want = name.empty() ? std::string("Browser") : name;
  std::string pick = want, skel = nameSkeleton(want);
  for (int k = 2; std::any_of(devices_.begin(), devices_.end(),
                              [&](const Device &o) { return &o != d && o.skeleton == skel; });
       ++k) {
    pick = want + " #" + std::to_string(k);
    skel = nameSkeleton(pick);
  }
  if (d->name != pick) {
    d->name = pick;
    d->skeleton = skel;
    ++version_;
  }
  return d;
}

int Registry::requestTrust(Device &d, std::int64_t *waitMs, Tier want) {
  if (want == Tier::Control || d.tier >= want) return 0;  // D52: has it already (or more: the server lowers it)
  const std::int64_t t = now_();
  if (d.pending(t)) {  // one request at a time; D52: asking again may change its scope (the same number)
    if (d.want != want) {
      d.want = want;
      ++version_;
    }
    return d.check;
  }
  if (d.cooldownUntil > t) {         // S3: Not now / expiry: not again at once
    if (waitMs) *waitMs = d.cooldownUntil - t;
    return -1;
  }
  if (!d.check) {  // S3: drawn once; the same number for the rest of the session (asking again never re-rolls it)
    std::uint8_t b[2];
    int c;
    do {
      random_(b, 2);
      c = (b[0] | b[1] << 8) % 128;
    } while (c < 10 || c > 99);
    d.check = c;
    // D52: the three numbers an approving phone is shown: the check and two other two-digit numbers, shuffled (drawn
    // here, so a phone is never told which one is the check). REVIEW-7 N7-1: drawn once, with the check, for the whole
    // session: decoys redrawn per request gave the check away (the one number in every list)
    d.picks[0] = d.check;
    for (int k = 1; k < 3; ++k) {
      int n;
      do {
        random_(b, 2);
        n = 10 + (b[0] | b[1] << 8) % 90;
      } while (n == d.picks[0] || (k == 2 && n == d.picks[1]));
      d.picks[k] = n;
    }
    for (int k = 2; k > 0; --k) {
      std::uint8_t r = 0;
      random_(&r, 1);
      std::swap(d.picks[k], d.picks[r % (k + 1)]);
    }
  }
  d.want = want;
  d.pendingUntil = t + lim_.trustPendingMs;
  ++version_;
  return d.check;
}

void Registry::startCooldown(Device &d) {
  d.cooldownMs = d.cooldownMs ? std::min(d.cooldownMs * 2, lim_.trustCooldownMaxMs) : lim_.trustCooldownMs;
  d.cooldownUntil = now_() + d.cooldownMs;
}

void Registry::dropTrust(Device &d) {
  if (d.tier == Tier::Control && !d.pendingUntil) return;
  const bool was = d.tier != Tier::Control;
  d.tier = Tier::Control;
  d.pendingUntil = 0;
  d.approvedBy.clear();
  if (was) noteTier(d);
  ++version_;
}

bool Registry::lower(Device &d, Tier to) {
  if (to >= d.tier) return false;
  if (to == Tier::Control) {
    dropTrust(d);
    return true;
  }
  d.tier = to;  // its clocks (idle, absolute) and approvedBy go on as they were
  d.pendingUntil = 0;
  noteTier(d);
  ++version_;
  return true;
}

bool Registry::allow(std::string_view id, int check) {
  return decide(id, check, std::nullopt, nullptr) == Decision::Allowed;
}

Decision Registry::decide(std::string_view id, int check, std::optional<Tier> grant, const Device *approver) {
  Device *d = byId(id);
  const std::int64_t t = now_();
  if (!d || !d->pending(t)) return Decision::NoRequest;
  Tier to = d->want;
  if (grant) {
    if (*grant > d->want || *grant == Tier::Control) return Decision::OverTier;  // never more than was asked
    to = *grant;
  }
  // D52: a phone approves at most its own level, never itself; REVIEW-7 N7-2: never past a limit the Mac set
  if (approver && (approver == d || to > approver->tier || (d->macLimited && to > Tier::Charts))) {
    return Decision::OverTier;
  }
  if (t - decidedAt_ < lim_.decisionGapMs) return Decision::TooSoon;  // S2: a double click on a re-rendered card
  if (check != d->check) return Decision::WrongPick;                   // S2: the number on the card, or nothing
  decidedAt_ = t;
  const bool fresh = d->tier == Tier::Control;
  d->tier = to;
  d->lastSeen = t;  // round 5 N5-4: the idle clock starts at Allow
  // round 6 N6-3: and so does the absolute one; D52: from a phone, the approver's (its admissions end with it).
  // Ryan 2026-11-29 (REVIEW-7 follow-up): an Allow at the Mac always starts a fresh 24 h, raising Charts to full too,
  // and the Mac is then its approver
  if (approver) d->trustedSince = fresh ? approver->trustedSince : std::min(d->trustedSince, approver->trustedSince);
  else d->trustedSince = t;
  d->approvedBy = approver ? approver->id : std::string();
  // REVIEW-7 N7-2: the Mac granting less than full (an explicit Charts) limits it; the Mac granting full lifts that
  if (!approver && to == Tier::Trusted) d->macLimited = false;
  else if (!approver && grant && *grant == Tier::Charts) d->macLimited = true;
  noteTier(*d);
  d->pendingUntil = 0;
  d->cooldownMs = 0;
  d->cooldownUntil = 0;
  ++version_;
  return Decision::Allowed;
}

std::vector<std::string> Registry::dropApprovedBy(std::string_view approver) {
  std::vector<std::string> out;
  if (approver.empty()) return out;
  for (Device &d : devices_) {
    if (d.approvedBy == approver && d.tier != Tier::Control) {
      dropTrust(d);
      out.push_back(d.id);
    }
  }
  return out;
}

bool Registry::endRequest(std::string_view id) {
  Device *d = byId(id);
  if (!d || !d->pendingUntil) return false;
  decidedAt_ = now_();  // S2's 1 s rule still counts it as a decision
  d->pendingUntil = 0;
  ++version_;
  return true;
}

bool Registry::deny(std::string_view id) {
  Device *d = byId(id);
  if (!d || !d->pendingUntil) return false;
  decidedAt_ = now_();
  d->pendingUntil = 0;
  startCooldown(*d);
  ++version_;
  return true;
}

bool Registry::setControl(std::string_view id) {
  Device *d = byId(id);
  if (!d) return false;
  const bool was = d->tier != Tier::Control || d->pendingUntil;
  dropTrust(*d);
  return was;
}

bool Registry::setCharts(std::string_view id) {
  Device *d = byId(id);
  if (!d || !lower(*d, Tier::Charts)) return false;
  d->macLimited = true;  // REVIEW-7 N7-2: the Mac chose Charts & notes; a phone may not raise it again
  return true;
}

std::vector<std::string> Registry::dropPhoneApproved() {
  std::vector<std::string> out;
  for (Device &d : devices_) {
    if (!d.approvedBy.empty() && d.tier != Tier::Control) {
      dropTrust(d);
      out.push_back(d.id);
    }
  }
  return out;
}

std::vector<std::pair<std::string, std::string>> Registry::takeTierChanges() {
  std::vector<std::pair<std::string, std::string>> out;
  out.swap(tierChanges_);
  return out;
}

std::string Registry::remove(std::string_view id) {
  auto it = std::find_if(devices_.begin(), devices_.end(), [&](const Device &d) { return d.id == id; });
  if (it == devices_.end()) return {};
  std::string tok = it->token;
  tierChanges_.emplace_back(it->id, "");
  devices_.erase(it);
  ++version_;
  return tok;
}

void Registry::prune(const std::function<bool(const std::string &)> &paired) {
  const auto n = devices_.size();
  devices_.remove_if([&](const Device &d) {
    if (paired(d.token)) return false;
    tierChanges_.emplace_back(d.id, "");
    return true;
  });
  if (devices_.size() != n) ++version_;
}

void Registry::clear() {
  if (devices_.empty()) return;
  for (const Device &d : devices_) tierChanges_.emplace_back(d.id, "");
  devices_.clear();
  ++version_;
}

std::vector<std::string> Registry::dropIdleTrust(std::vector<std::string> *cascaded) {
  std::vector<std::string> out;
  if (lim_.trustedIdleMs <= 0 && lim_.trustedMaxMs <= 0) return out;
  const std::int64_t t = now_();
  for (Device &d : devices_) {
    const bool idle = lim_.trustedIdleMs > 0 && t - d.lastSeen > lim_.trustedIdleMs;
    const bool old = lim_.trustedMaxMs > 0 && t - d.trustedSince > lim_.trustedMaxMs;  // round 6 N6-3
    if (d.tier != Tier::Control && (idle || old)) {  // D52: the charts level has the same limits
      dropTrust(d);
      out.push_back(d.id);
      // REVIEW-7 S7-2: an approver gone idle (or past its 24 h) ends what it allowed
      for (const std::string &id : dropApprovedBy(d.id)) {
        out.push_back(id);
        if (cascaded) cascaded->push_back(id);
      }
    }
  }
  return out;
}

std::vector<std::string> Registry::expire() {
  std::vector<std::string> out;
  const std::int64_t t = now_();
  for (Device &d : devices_) {
    if (d.pendingUntil && d.pendingUntil <= t) {
      d.pendingUntil = 0;
      startCooldown(d);  // S3: an ignored request is not re-asked at once either
      out.push_back(d.id);
      ++version_;
    }
  }
  return out;
}

bool Registry::admit(Device &d, const std::string &id, std::size_t bytes) {
  const std::int64_t t = now_();
  while (!d.inflight.empty() && d.inflight.front().at <= t - lim_.inflightMs
         && d.inflight.front().n < d.answeredUpTo) {  // N2-8: lost only if the page answered a later one
    d.inflightBytes -= d.inflight.front().bytes;
    d.inflight.pop_front();
  }
  if (d.inflight.size() >= lim_.inflightMax || d.inflightBytes + bytes > lim_.inflightBytes) return false;
  d.inflight.push_back({id, bytes, t, d.inflightNext++});
  d.inflightBytes += bytes;
  return true;
}

void Registry::answered(Device &d, std::string_view id) {
  if (id.empty()) return;
  for (auto it = d.inflight.begin(); it != d.inflight.end(); ++it) {
    if (it->id == id) {
      d.answeredUpTo = std::max(d.answeredUpTo, it->n);
      d.inflightBytes -= it->bytes;
      d.inflight.erase(it);
      return;
    }
  }
}

void Registry::dropInflight(Device &d) {
  d.inflight.clear();
  d.inflightBytes = 0;
}

void Registry::dropAllInflight() {
  for (Device &d : devices_) dropInflight(d);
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
  auto all = pendingAll();
  if (all.empty()) return std::nullopt;
  return all.front();
}

std::vector<Pending> Registry::pendingAll() const {
  const std::int64_t t = now_();
  std::vector<Pending> out;
  for (const Device &d : devices_) {
    if (d.pending(t)) {
      out.push_back(Pending{d.id, d.name, d.bindKey, d.check, d.pendingUntil - t, d.want,
                            {d.picks[0], d.picks[1], d.picks[2]}, d.macLimited});
    }
  }
  std::stable_sort(out.begin(), out.end(), [](const Pending &a, const Pending &b) { return a.msLeft < b.msLeft; });
  return out;
}

std::string Registry::devicesJson() const {
  const std::int64_t t = now_();
  std::string j = "[";
  bool first = true;
  for (const Device &d : devices_) {
    if (!first) j += ",";
    first = false;
    const bool waiting = d.pending(t);
    j += "{\"id\":" + quote(d.id) + ",\"name\":" + quote(d.name) + ",\"tier\":\"" + tierName(d.tier)
         + "\",\"address\":" + quote(d.bindKey) + ",\"check\":" + (waiting ? std::to_string(d.check) : "null")
         + ",\"pendingSec\":" + std::to_string(waiting ? (d.pendingUntil - t + 999) / 1000 : 0);
    // Ryan 2026-11-29 (read-only, for Settings › Mac › Remote): seconds since the device's last hello or message;
    // for a trusted device, seconds since Allow and until its full access ends (trustedIdleMs unused or trustedMaxMs
    // after Allow, whichever comes first; the sweep above ends it then). null for a control device.
    j += ",\"lastSeenSec\":" + std::to_string(std::max<std::int64_t>(0, t - d.lastSeen) / 1000);
    if (d.tier != Tier::Control) {  // D52: the charts level has the same limits
      std::int64_t ends = -1;  // -1: neither limit is on
      if (lim_.trustedIdleMs > 0) ends = d.lastSeen + lim_.trustedIdleMs;
      if (lim_.trustedMaxMs > 0) {
        const std::int64_t cap = d.trustedSince + lim_.trustedMaxMs;
        ends = ends < 0 ? cap : std::min(ends, cap);
      }
      j += ",\"trustedSinceSec\":" + std::to_string(std::max<std::int64_t>(0, t - d.trustedSince) / 1000);
      j += ",\"trustEndsSec\":";
      j += ends < 0 ? std::string("null") : std::to_string(std::max<std::int64_t>(0, ends - t) / 1000);
    } else {
      j += ",\"trustedSinceSec\":null,\"trustEndsSec\":null";
    }
    // D52: the scope a pending request asks for, and which phone allowed it (null = the Mac); REVIEW-7 S7-2 / N7-2:
    // the devices it allowed (Settings groups them under it: "Remove ends what it allowed") and the Mac's limit
    j += std::string(",\"scope\":") + (waiting ? std::string("\"") + scopeName(d.want) + "\"" : "null");
    j += ",\"approvedBy\":" + (d.approvedBy.empty() ? std::string("null") : quote(d.approvedBy));
    j += ",\"admitted\":[";
    bool firstAdm = true;
    for (const Device &o : devices_) {
      if (o.approvedBy != d.id || o.tier == Tier::Control) continue;
      j += (firstAdm ? "" : ",") + quote(o.id);
      firstAdm = false;
    }
    j += std::string("],\"macLimited\":") + (d.macLimited ? "true" : "false");
    j += "}";
  }
  return j + "]";
}

// ---- Feed

namespace {
/** The head of `{"t":"<type>","seq":<n>,…}` (JSON.stringify's output, whitespace allowed): type and seq, or false. */
bool scanHead(std::string_view j, std::string *type, std::optional<std::uint64_t> *seq) {
  std::size_t i = 0;
  auto ws = [&] {
    while (i < j.size() && (j[i] == ' ' || j[i] == '\t' || j[i] == '\n' || j[i] == '\r')) ++i;
  };
  auto lit = [&](std::string_view s) {
    ws();
    if (j.substr(i, s.size()) != s) return false;
    i += s.size();
    return true;
  };
  if (!lit("{") || !lit("\"t\"") || !lit(":") || !lit("\"")) return false;
  const std::size_t start = i;
  while (i < j.size() && j[i] >= 'a' && j[i] <= 'z' && i - start < 16) ++i;
  if (i >= j.size() || j[i] != '"') return false;
  *type = std::string(j.substr(start, i - start));
  ++i;
  if (!lit(",") || !lit("\"seq\"") || !lit(":")) return true;  // no seq (the caller decides)
  ws();
  const std::size_t d0 = i;
  std::uint64_t n = 0;
  while (i < j.size() && j[i] >= '0' && j[i] <= '9' && i - d0 < 16) n = n * 10 + static_cast<unsigned>(j[i++] - '0');
  const bool whole = i > d0 && !(j[d0] == '0' && i - d0 > 1) && n <= 9007199254740992ull;
  ws();
  if (whole && i < j.size() && (j[i] == ',' || j[i] == '}')) *seq = n;
  return true;
}
}  // namespace

Feed::Published Feed::classify(std::string_view json) const {
  Published r;
  if (json.size() > lim_.snapshotMax) return r;
  {
    // B2.7 / S4: snap and patch by their head; the end must close the object (a cut-off message is refused)
    std::string type;
    std::optional<std::uint64_t> seq;
    std::size_t e = json.size();
    while (e > 0 && (json[e - 1] == ' ' || json[e - 1] == '\n' || json[e - 1] == '\r' || json[e - 1] == '\t')) --e;
    if (scanHead(json, &type, &seq) && (type == "snap" || type == "patch")) {
      if (!seq || e == 0 || json[e - 1] != '}') return r;
      if (type == "patch" && json.size() > lim_.publishMax) return r;
      r.type = type == "snap" ? Type::Snap : Type::Patch;
      r.seq = *seq;
      r.hasSeq = true;
      return r;
    }
  }
  if (json.size() > lim_.publishMax) return r;
  ParseResult p = jsonParse(decodeUtf8(json), 512);
  if (!p.ok || p.tooDeep || p.value.type != JVal::Obj) return r;
  const JVal *t = p.value.get("t");
  if (!t || t->type != JVal::Str) return r;
  const auto seq = wholeNumber(p.value.get("seq"));
  r.hasSeq = seq.has_value();
  r.seq = seq.value_or(0);
  if (t->str == "ctl") r.type = Type::Ctl;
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

bool Feed::setSnapshot(std::uint64_t seq, std::string json) {
  if (!hasLatest_ || seq > latest_) {  // a fresh page: its snapshot is the base, the old ring is not
    ring_.clear();
    bytes_ = 0;
    latest_ = seq;
    hasLatest_ = true;
  } else if (seq < latest_) {
    // older than patches already out: a base only if every later patch is still here
    if (ring_.empty() || ring_.front().first > seq + 1) return false;
  }
  snap_ = std::move(json);
  snapSeq_ = seq;
  return true;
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
  if (s.rta) {  // N8: who the spectrum runs for (device ids are the registry's own "d<n>": nothing to escape)
    j += ",\"rtaBy\":[";
    for (std::size_t i = 0; i < s.rtaBy.size(); ++i) j += (i ? ",\"" : "\"") + s.rtaBy[i] + "\"";
    j += "]";
  }
  return j + "}}";
}

std::string withoutSpectrum(std::string_view meter) {
  const std::size_t at = meter.find("\"f\":");
  if (at == std::string_view::npos) return std::string(meter);
  // the page's encodeMeters writes {"t":"m","o":[…],"s":[…],"f":"<base64>"}: a base64 string has no quote or escape
  const std::size_t v = at + 4;
  const std::size_t end = v < meter.size() && meter[v] == '"' ? meter.find('"', v + 1) : std::string_view::npos;
  if (end == std::string_view::npos || meter.find('\\', v) < end) return {};
  std::string out;
  if (at > 0 && meter[at - 1] == ',') {
    out = std::string(meter.substr(0, at - 1)) + std::string(meter.substr(end + 1));
  } else if (end + 1 < meter.size() && meter[end + 1] == ',') {
    out = std::string(meter.substr(0, at)) + std::string(meter.substr(end + 2));
  } else {
    return {};
  }
  if (out.find("\"f\":") != std::string::npos || out == "{\"t\":\"m\"}") return {};
  return out;
}

}  // namespace rig::hostkit::remote::v2
