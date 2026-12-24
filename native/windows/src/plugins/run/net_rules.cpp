#include "net_rules.h"

#include <algorithm>

#include "installs.h"  // base64
#include "manifest.h"  // lower
#include "net_sys.h"
#include "sha1.h"

namespace rigplug::net {

namespace sys = rig::hostkit::remote::sys;

static std::string str(size_t n) { return std::to_string(n); }
static bool digit(char c) { return c >= '0' && c <= '9'; }
static bool alpha(char c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'); }
static bool digits(std::string_view s) { return std::all_of(s.begin(), s.end(), digit); }
static std::string trimmed(std::string_view s, std::string_view what = " \t") {
  const size_t a = s.find_first_not_of(what);
  return a == std::string_view::npos ? "" : std::string(s.substr(a, s.find_last_not_of(what) - a + 1));
}

bool isUtf8(std::string_view s) {
  const auto at = [&](size_t i) { return i < s.size() ? static_cast<unsigned char>(s[i]) : 0u; };
  for (size_t i = 0; i < s.size();) {
    const unsigned c = at(i);
    const int n = c < 0x80 ? 0 : c >= 0xC2 && c <= 0xDF ? 1 : (c & 0xF0) == 0xE0 ? 2 : c >= 0xF0 && c <= 0xF4 ? 3 : -1;
    if (n < 0) return false;
    for (int k = 1; k <= n; ++k) if ((at(i + static_cast<size_t>(k)) & 0xC0) != 0x80) return false;
    const unsigned d = at(i + 1);
    if ((c == 0xE0 && d < 0xA0) || (c == 0xED && d > 0x9F) || (c == 0xF0 && d < 0x90) || (c == 0xF4 && d > 0x8F)) return false;
    i += static_cast<size_t>(n) + 1;
  }
  return true;
}

// ---- addresses ------------------------------------------------------------------------------------------------------

const char *name(Class c) {
  switch (c) {
    case Class::loopback: return "loopback";
    case Class::unspecified: return "unspecified";
    case Class::mapped: return "mapped";
    case Class::privateLan: return "private";
    case Class::linkLocal: return "link-local";
    case Class::ula: return "ula";
    case Class::publicUnicast: return "public";
    case Class::multicast: return "multicast";
    case Class::reserved: return "reserved";
    case Class::metadata: return "metadata";
  }
  return "?";
}

bool allowed(Class c, std::string_view scope) {
  if (scope == "lan") return c == Class::privateLan || c == Class::linkLocal || c == Class::ula;
  return scope == "internet" && c == Class::publicUnicast;
}

/** The IPv6 forms that carry an IPv4 address are never a target: each could reach what the IPv4 rules refuse. */
Class Addr::kind() const {
  if (n == 4) {
    const int x = b[0], y = b[1], z = b[2];
    if (x == 169 && y == 254 && ((z == 169 && b[3] == 254) || (z == 170 && b[3] == 2))) return Class::metadata;  // cloud machines' own service
    if (x == 0) return y == 0 && z == 0 && b[3] == 0 ? Class::unspecified : Class::reserved;
    if (x == 127) return Class::loopback;
    if (x == 10 || (x == 172 && y >= 16 && y <= 31) || (x == 192 && y == 168)) return Class::privateLan;
    if (x == 169 && y == 254) return Class::linkLocal;
    if ((x == 100 && y >= 64 && y <= 127) || (x == 198 && (y == 18 || y == 19))) return Class::reserved;  // shared, benchmarking
    if (x >= 224) return x <= 239 ? Class::multicast : Class::reserved;
    // IETF, documentation, the old 6to4 relays
    if ((x == 192 && y == 0 && (z == 0 || z == 2)) || (x == 198 && y == 51 && z == 100) || (x == 203 && y == 0 && z == 113) || (x == 192 && y == 88 && z == 99)) return Class::reserved;
    return Class::publicUnicast;
  }
  if (n != 16) return Class::reserved;
  static constexpr std::array<std::uint8_t, 16> kMeta = {0xFD, 0, 0x0E, 0xC2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x02, 0x54};
  if (b == kMeta) return Class::metadata;
  const auto zero = [this](size_t from, size_t to) { return std::all_of(b.begin() + static_cast<std::ptrdiff_t>(from), b.begin() + static_cast<std::ptrdiff_t>(to), [](std::uint8_t v) { return v == 0; }); };
  if (zero(0, 10) && b[10] == 0xFF && b[11] == 0xFF) return Class::mapped;
  if (zero(0, 12)) return zero(12, 15) && b[15] <= 1 ? (b[15] ? Class::loopback : Class::unspecified) : Class::mapped;
  const int w0 = b[0] << 8 | b[1], w1 = b[2] << 8 | b[3];
  if ((w0 == 0x0064 && w1 == 0xFF9B) || w0 == 0x2002 || (w0 == 0x2001 && w1 == 0)) return Class::mapped;  // NAT64, 6to4, Teredo
  if ((w0 == 0x2001 && w1 == 0x0DB8) || (w0 == 0x0100 && zero(2, 8))) return Class::reserved;            // documentation, discard
  if ((b[0] & 0xFE) == 0xFC) return Class::ula;
  if ((w0 & 0xFFC0) == 0xFE80) return Class::linkLocal;
  if (b[0] == 0xFF) return Class::multicast;
  return (b[0] & 0xE0) == 0x20 ? Class::publicUnicast : Class::reserved;
}

std::string Addr::text() const {
  char out[64] = "";
  if (!inet_ntop(n == 4 ? AF_INET : AF_INET6, b.data(), out, sizeof out)) return "?";
  return out;
}

std::optional<Addr> v4(std::string_view s) {
  Addr a;
  size_t at = 0;
  for (int i = 0; i < 4; ++i) {
    const size_t dot = i < 3 ? s.find('.', at) : s.size();
    if (dot == std::string_view::npos) return std::nullopt;
    const auto p = s.substr(at, dot - at);
    if (p.empty() || p.size() > 3 || !digits(p) || (p.size() > 1 && p[0] == '0')) return std::nullopt;
    const int v = std::stoi(std::string(p));
    if (v > 255) return std::nullopt;
    a.b[static_cast<size_t>(i)] = static_cast<std::uint8_t>(v);
    at = dot + 1;
  }
  a.n = 4;
  return a;
}

std::optional<Addr> v6(std::string_view s) {
  if (s.empty() || s.size() > 45 || s.find('%') != std::string_view::npos) return std::nullopt;
  Addr a;
  if (inet_pton(AF_INET6, std::string(s).c_str(), a.b.data()) != 1) return std::nullopt;
  a.n = 16;
  return a;
}

// ---- hosts and URLs --------------------------------------------------------------------------------------------------

static Host at(const Addr &a) {
  Host h;
  h.ip = a;
  return h;
}

std::optional<Host> Host::parse(std::string_view s, bool brackets) {
  if (s.empty() || s.size() > 253 || std::any_of(s.begin(), s.end(), [](char c) { return static_cast<unsigned char>(c) > 0x7F; })) return std::nullopt;
  const auto six = [](std::string_view x) -> std::optional<Host> {
    const auto a = v6(x);
    return a ? std::optional(at(*a)) : std::nullopt;
  };
  if (s[0] == '[') return brackets && s.back() == ']' && s.size() > 2 ? six(s.substr(1, s.size() - 2)) : std::nullopt;
  if (s.find(':') != std::string_view::npos) return six(s);
  if (const auto a = v4(s)) return at(*a);
  Host h;
  h.name = lower(s);
  std::string last;
  for (size_t from = 0; from <= h.name.size();) {
    const size_t dot = std::min(h.name.find('.', from), h.name.size());
    last = h.name.substr(from, dot - from);
    const bool good = !last.empty() && last.size() <= 63 && last.front() != '-' && last.back() != '-' &&
                      std::all_of(last.begin(), last.end(), [](char c) { return (c >= 'a' && c <= 'z') || digit(c) || c == '-'; });
    if (!good) return std::nullopt;
    from = dot + 1;
  }
  // a number at the end ("127.1", "0x7f") would be read as an IPv4 address somewhere else
  if (digits(last) || last.rfind("0x", 0) == 0) return std::nullopt;
  if (h.name == "localhost" || (h.name.size() > 10 && h.name.compare(h.name.size() - 10, 10, ".localhost") == 0)) return std::nullopt;
  return h;
}

static int defaultPort(const std::string &proto) { return proto == "wss" || proto == "https" ? 443 : 80; }

std::string Url::authority() const {
  const std::string h = host.ip && !host.ip->v4() ? "[" + host.ip->text() + "]" : host.text();
  return port == defaultPort(proto) ? h : h + ":" + std::to_string(port);
}

Result<Url> Url::parse(std::string_view s, const std::set<std::string> &protos, size_t maxChars) {
  const auto bad = [](std::string why) { return Result<Url>(Error{"invalid", std::move(why)}); };
  if (s.size() > maxChars) return bad("the URL is longer than " + str(maxChars) + " characters");
  if (std::any_of(s.begin(), s.end(), [](char c) { return c < 0x21 || c > 0x7E; })) return bad("the URL has a space, a control or a non-ASCII character");
  if (s.find('\\') != std::string_view::npos) return bad("the URL has a backslash");
  const size_t sep = s.find("://");
  if (sep == std::string_view::npos) return bad("the URL has no scheme");
  Url u;
  u.proto = lower(s.substr(0, sep));
  if (!protos.count(u.proto)) {
    std::string all;
    for (const auto &p : protos) all += (all.empty() ? "" : " or ") + p;
    return bad("the scheme must be " + all);
  }
  std::string_view rest = s.substr(sep + 3);
  rest = rest.substr(0, rest.find('#'));
  const size_t end = std::min(rest.find_first_of("/?"), rest.size());
  const std::string_view auth = rest.substr(0, end);
  u.target = std::string(rest.substr(end));
  if (u.target.empty() || u.target[0] == '?') u.target.insert(0, "/");
  if (auth.empty()) return bad("the URL has no host");
  if (auth.find('@') != std::string_view::npos) return bad("the URL has a user name or password (not allowed)");
  if (auth.find('%') != std::string_view::npos) return bad("the host has a percent escape");
  std::string_view host = auth;
  std::optional<std::string_view> port;
  if (auth[0] == '[') {
    const size_t close = auth.find(']');
    if (close == std::string_view::npos) return bad("an IPv6 address without its ]");
    host = auth.substr(0, close + 1);
    const auto after = auth.substr(close + 1);
    if (!after.empty() && after[0] != ':') return bad("junk after the IPv6 address");
    if (!after.empty()) port = after.substr(1);
  } else if (const size_t colon = auth.find(':'); colon != std::string_view::npos) {
    host = auth.substr(0, colon);
    port = auth.substr(colon + 1);
  }
  const auto h = Host::parse(host);
  if (!h) return bad(std::string(host) + " is not a host name or address");
  u.host = *h;
  u.port = defaultPort(u.proto);
  if (port) {
    if (port->empty() || port->size() > 5 || !digits(*port) || port->front() == '0' || std::stoi(std::string(*port)) > 65535) return bad("the port must be 1 to 65535");
    u.port = std::stoi(std::string(*port));
  }
  return u;
}

// ---- entries and the guard ---------------------------------------------------------------------------------------------

std::optional<int> portOf(const J &v) {
  if (!v.isInt() || v.num() < 1 || v.num() > 65535) return std::nullopt;
  return static_cast<int>(v.num());
}

Entries entries(const J &net, const J &settings) {
  Entries out;
  for (size_t i = 0; i < net.items().size(); ++i) {
    const J &d = net.items()[i];
    const auto port = portOf(d["port"]);
    if (!d["proto"].isStr() || !d["host"].isStr() || !port || !d["scope"].isStr()) continue;
    std::string host = d["host"].str();
    const bool set = host.rfind("$setting:", 0) == 0;
    const std::string where = "net[" + str(i) + "]: ";
    if (set) {
      const std::string key = host.substr(9);
      host = settings[key].str();
      if (host.empty()) {
        out.problems.push_back(where + "its setting " + key + " is empty");
        continue;
      }
    }
    const auto h = Host::parse(host);
    if (!h) {
      out.problems.push_back(where + (set ? "its setting" : "its host") + " is not a host");
      continue;
    }
    out.list.push_back({d["proto"].str(), *h, *port, d["scope"].str()});
  }
  return out;
}

const Entry *match(const Url &u, const Entries &e) {
  const auto it = std::find_if(e.list.begin(), e.list.end(), [&](const Entry &x) { return x.proto == u.proto && x.port == u.port && x.host == u.host; });
  return it == e.list.end() ? nullptr : &*it;
}

bool isThisPc(const Addr &a, const std::set<Addr> &own) { return own.count(a) || a.kind() == Class::loopback; }

/** Every address, or none: a name with one good and one bad address is refused whole. No message names an address. */
std::optional<Error> Guard::check(const std::vector<Addr> &addrs) const {
  if (addrs.empty()) return Error{"failed", "the name has no address"};
  static const Addr test = *v4("127.0.0.1");
  const bool here = scope == "lan" && port && !isRigPort(*port) && !rigPortsNow.count(*port);
  for (const auto &a : addrs) {
    if (loopbackAsLan && a == test) {
      if (scope == "lan") continue;
      return Error{"scope", "the host is not on the internet"};
    }
    if (isThisPc(a, own)) {  // before the scope: this PC may have a public address too
      if (here) continue;
      return Error{"scope", "the host is this PC (never a target)"};
    }
    if (const Class k = a.kind(); !allowed(k, scope)) {
      return Error{"scope", std::string("the host (") + name(k) + ") is not " + (scope == "lan" ? "on the local network" : "on the internet")};
    }
  }
  return std::nullopt;
}

// ---- HTTP ------------------------------------------------------------------------------------------------------------

namespace http {

static bool isToken(std::string_view s) {
  return !s.empty() && std::all_of(s.begin(), s.end(), [](char c) { return alpha(c) || digit(c) || std::string_view("!#$%&'*+-.^_`|~").find(c) != std::string_view::npos; });
}
static bool isValue(std::string_view s) { return std::all_of(s.begin(), s.end(), [](char c) { return c == '\t' || (c >= 0x20 && c <= 0x7E); }); }

Result<std::string> request(const std::string &method, const Url &u, const J &headers, const std::optional<std::string> &body, const NetLimits &l) {
  static const std::set<std::string> methods = {"GET", "POST", "PUT", "DELETE"};
  // what frames the connection is the broker's: a plugin's own could smuggle a second request, or reach another host
  static const std::set<std::string> reserved = {"host", "content-length", "transfer-encoding", "connection", "upgrade", "te", "trailer", "keep-alive",
                                                 "proxy-connection", "proxy-authorization", "expect", "http2-settings"};
  const auto bad = [](std::string why) { return Result<std::string>(Error{"invalid", std::move(why)}); };
  if (!methods.count(method)) return bad("method: GET, POST, PUT, DELETE");
  auto fields = headers.fields();
  if (fields.size() > l.headersMax) return bad("at most " + str(l.headersMax) + " headers");
  std::sort(fields.begin(), fields.end(), [](const auto &a, const auto &b) { return a.first < b.first; });
  std::string s = method + " " + u.target + " HTTP/1.1\r\nHost: " + u.authority() + "\r\n";
  bool agent = false;
  for (const auto &[k, v] : fields) {
    const std::string low = lower(k);
    if (!isToken(k) || reserved.count(low) || low.rfind("proxy-", 0) == 0) return bad("header " + k.substr(0, 40) + ": not a name a plugin may set");
    if (!v.isStr() || v.str().size() > l.headerMaxChars || !isValue(v.str())) return bad("header " + k + ": its value must be text without line breaks");
    agent = agent || low == "user-agent";
    s += k + ": " + v.str() + "\r\n";
  }
  if (body || method == "POST" || method == "PUT") s += "Content-Length: " + str(body ? body->size() : 0) + "\r\n";
  s += "Connection: close\r\n";
  if (!agent) s += "User-Agent: WorshipRig-Plugin\r\n";
  return s + "\r\n" + body.value_or("");
}

std::optional<std::string> Head::value(std::string_view n) const {
  for (const auto &[k, v] : fields) if (k == n) return v;
  return std::nullopt;
}
J Head::dictionary() const {
  J d = J::obj();
  for (const auto &[k, v] : fields) {
    if (d.has(k)) d.set(k, d[k].str() + ", " + v);
    else if (d.size() < 64) d.set(k, v);
  }
  return d;
}

std::optional<Head> head(std::string_view d, int maxLines) {
  Head h;
  int n = 0;
  for (size_t at = 0; at <= d.size(); ++n) {
    if (n >= maxLines) return std::nullopt;
    const size_t end = std::min(d.find("\r\n", at), d.size());
    const auto l = d.substr(at, end - at);
    at = end + 2;
    if (n == 0) {  // HTTP/1.1 200 …
      const bool good = l.size() >= 12 && (l.substr(0, 9) == "HTTP/1.1 " || l.substr(0, 9) == "HTTP/1.0 ") && digits(l.substr(9, 3)) && (l.size() == 12 || l[12] == ' ');
      if (!good) return std::nullopt;
      h.status = std::stoi(std::string(l.substr(9, 3)));
      if (h.status < 100 || h.status > 599) return std::nullopt;
      continue;
    }
    const size_t colon = l.find(':');
    if (colon == std::string_view::npos || !isToken(l.substr(0, colon))) return std::nullopt;  // no folded line, no space before the colon
    std::string v;  // Latin-1, as HTTP has it
    for (const char c : trimmed(l.substr(colon + 1))) {
      const auto u = static_cast<unsigned char>(c);
      if (u < 0x80) v += c;
      else v += {static_cast<char>(0xC0 | (u >> 6)), static_cast<char>(0x80 | (u & 0x3F))};
    }
    h.fields.emplace_back(lower(l.substr(0, colon)), std::move(v));
  }
  return h;
}

Parser::State Parser::fail(const std::string &why, const char *code) {
  error = {code, why};
  return state = State::fail;
}
std::string Parser::take(size_t n) {
  std::string s = buf_.substr(0, n);
  buf_.erase(0, n);
  return s;
}
std::optional<std::string> Parser::line() {
  const size_t at = buf_.find("\r\n");
  if (at == std::string::npos) return std::nullopt;
  std::string l = take(at);
  take(2);
  return l;
}

Parser::State Parser::feed(std::string_view d) {
  if (state != State::more) return state;
  buf_.append(d);
  while (state == State::more && step()) {}
  return state;
}
Parser::State Parser::end() {
  if (state != State::more) return state;
  if (mode_ == Mode::close) return state = State::done;
  return fail("the connection closed before the response was complete");
}
bool Parser::tooMuch(size_t n) {
  if (n <= l_.bodyMaxBytes) return false;
  fail("the body is over " + str(l_.bodyMaxBytes) + " bytes", "too-large");
  return true;
}

bool Parser::step() {
  switch (mode_) {
    case Mode::head: {
      const size_t at = buf_.find("\r\n\r\n");
      if (at == std::string::npos ? buf_.size() > l_.headMaxBytes : at > l_.headMaxBytes) {
        fail("the response head is over " + str(l_.headMaxBytes) + " bytes");
        return false;
      }
      if (at == std::string::npos) return false;
      const auto h = http::head(take(at), l_.headMaxLines);
      take(4);
      if (!h) {
        fail("not an HTTP/1.1 response");
        return false;
      }
      if (h->status < 200) {  // 100 Continue and the like: the real one follows
        if (++interim_ > l_.interimMax) fail("over " + str(static_cast<size_t>(l_.interimMax)) + " interim responses");
        return true;
      }
      response = *h;
      if (h->status == 204 || h->status == 304) {
        state = State::done;
        return false;
      }
      std::string coding;
      std::vector<std::string> lengths;
      for (const auto &[k, v] : h->fields) {
        if (k == "transfer-encoding") coding += (coding.empty() ? "" : ",") + lower(v);
        if (k == "content-length") lengths.push_back(v);
      }
      if (!coding.empty()) {  // chunked only, and never with a length beside it
        if (trimmed(coding) != "chunked" || !lengths.empty()) fail("an unsupported transfer encoding");
        mode_ = Mode::chunkSize;
      } else if (!lengths.empty()) {
        const std::string &n = lengths[0];
        if (std::any_of(lengths.begin(), lengths.end(), [&](const auto &x) { return x != n; }) || n.empty() || n.size() > 12 || !digits(n)) {
          fail("a bad Content-Length");
          return false;
        }
        want_ = static_cast<size_t>(std::stoull(n));
        mode_ = Mode::length;
        tooMuch(want_);
      } else {
        mode_ = Mode::close;
      }
      return true;
    }
    case Mode::length:
      if (buf_.size() < want_) return false;
      body = take(want_);
      state = State::done;
      return false;
    case Mode::close:
      body += std::exchange(buf_, {});
      tooMuch(body.size());
      return false;
    case Mode::chunkSize: {
      const auto l = line();
      if (!l) {
        if (buf_.size() > 1024) fail("a bad chunk");
        return false;
      }
      const std::string t = trimmed(l->substr(0, l->find(';')));
      const bool hex = !t.empty() && t.size() <= 8 && t.find_first_not_of("0123456789abcdefABCDEF") == std::string::npos;
      if (!hex) {
        fail("a bad chunk size");
        return false;
      }
      want_ = static_cast<size_t>(std::stoull(t, nullptr, 16));
      mode_ = want_ ? Mode::chunkData : Mode::trailer;
      tooMuch(body.size() + want_);
      return true;
    }
    case Mode::chunkData:
      if (buf_.size() < want_) return false;
      body += take(want_);
      mode_ = Mode::chunkEnd;
      return true;
    case Mode::chunkEnd:
      if (buf_.size() < 2) return false;
      if (take(2) != "\r\n") fail("a bad chunk end");
      mode_ = Mode::chunkSize;
      return true;
    case Mode::trailer: {
      const auto l = line();
      if (!l) {
        if (buf_.size() > l_.headMaxBytes) fail("trailers too long");
        return false;
      }
      if (l->empty()) state = State::done;
      else if (++trailers_ > l_.headMaxLines) fail("over " + str(static_cast<size_t>(l_.headMaxLines)) + " trailer lines");
      return true;
    }
  }
  return false;
}

std::optional<std::string> location(const Head &h, const Url &u) {
  static const std::set<int> moved = {301, 302, 303, 307, 308};
  const auto loc = h.value("location");
  if (!moved.count(h.status) || !loc || loc->empty()) return std::nullopt;
  if (loc->find("://") != std::string::npos) return *loc;
  if (loc->rfind("//", 0) == 0) return u.proto + ":" + *loc;
  const std::string origin = u.proto + "://" + u.authority();
  if (loc->front() == '/') return origin + *loc;
  const std::string path = u.target.substr(0, u.target.find('?'));
  return origin + path.substr(0, path.rfind('/') + 1) + *loc;
}

}  // namespace http

// ---- WebSocket ---------------------------------------------------------------------------------------------------------

namespace ws {

std::string newKey() {
  std::uint8_t b[16];
  sys::random(b, sizeof b);
  return base64({reinterpret_cast<const char *>(b), sizeof b});
}

std::string accept(const std::string &key) {
  const std::string hex = rig::hostkit::sha1Hex(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
  std::string raw;
  for (size_t i = 0; i + 1 < hex.size(); i += 2) raw += static_cast<char>(std::stoi(hex.substr(i, 2), nullptr, 16));
  return base64(raw);
}

std::string handshake(const Url &u, const std::string &key) {
  return "GET " + u.target + " HTTP/1.1\r\nHost: " + u.authority() + "\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: " + key +
         "\r\nSec-WebSocket-Version: 13\r\nUser-Agent: WorshipRig-Plugin\r\n\r\n";
}

/** 101, and nothing agreed that wasn't offered (no extension, no subprotocol). */
bool accepted(const http::Head &h, const std::string &key) {
  bool upgrade = false;
  const std::string conn = lower(h.value("connection").value_or(""));
  for (size_t at = 0; at <= conn.size();) {
    const size_t end = std::min(conn.find(',', at), conn.size());
    upgrade = upgrade || trimmed(conn.substr(at, end - at)) == "upgrade";
    at = end + 1;
  }
  return h.status == 101 && upgrade && lower(h.value("upgrade").value_or("")) == "websocket" && h.value("sec-websocket-accept") == accept(key) &&
         !h.value("sec-websocket-extensions") && !h.value("sec-websocket-protocol");
}

std::string frame(Op op, std::string_view p, const std::array<std::uint8_t, 4> &mask) {
  std::string d;
  d.reserve(p.size() + 14);
  const auto put = [&d](std::uint64_t v) { d += static_cast<char>(v & 0xFF); };
  const std::uint64_t n = p.size();
  put(0x80 | static_cast<unsigned>(op));
  if (n < 126) {
    put(0x80 | n);
  } else if (n <= 0xFFFF) {
    put(0x80 | 126), put(n >> 8), put(n);
  } else {
    put(0x80 | 127);
    for (int i = 56; i >= 0; i -= 8) put(n >> i);
  }
  for (const auto m : mask) put(m);
  for (size_t i = 0; i < p.size(); ++i) d += static_cast<char>(static_cast<unsigned char>(p[i]) ^ mask[i & 3]);
  return d;
}
std::string frame(Op op, std::string_view p) {
  std::array<std::uint8_t, 4> m{};
  sys::random(m.data(), m.size());
  return frame(op, p, m);
}
std::string closePayload(int code) { return {static_cast<char>(code >> 8), static_cast<char>(code & 0xFF)}; }

std::vector<Event> Decoder::feed(std::string_view d) {
  std::vector<Event> out;
  if (ended_) return out;
  buf_.append(d);
  std::optional<Event> e;
  while (!ended_ && frame(&e)) {
    if (!e) continue;  // a fragment
    ended_ = e->kind == Event::Kind::close || e->kind == Event::Kind::fail;
    out.push_back(std::move(*e));
    e.reset();
  }
  buf_.erase(0, ended_ ? buf_.size() : pos_);  // once for each read, not for each frame
  pos_ = 0;
  if (ended_) message_.reset();
  return out;
}

bool Decoder::frame(std::optional<Event> *out) {
  const auto fail = [out](int code, std::string why) {
    *out = Event{Event::Kind::fail, code, std::move(why)};
    return true;
  };
  const size_t have = buf_.size() - pos_;
  const auto b = [this](size_t i) { return static_cast<std::uint64_t>(static_cast<unsigned char>(buf_[pos_ + i])); };
  if (have < 2) return false;
  if (b(0) & 0x70) return fail(1002, "reserved bits set (no extension was agreed)");
  const bool fin = b(0) & 0x80;
  const auto op = static_cast<Op>(b(0) & 0x0F);
  if (op != Op::more && op != Op::text && op != Op::binary && op != Op::close && op != Op::ping && op != Op::pong) return fail(1002, "unknown opcode");
  if (b(1) & 0x80) return fail(1002, "a server frame was masked");
  std::uint64_t len = b(1) & 0x7F;
  size_t at = 2;
  if (len >= 126) {
    const size_t bytes = len == 126 ? 2 : 8;
    if (have < 2 + bytes) return false;
    len = 0;
    for (size_t i = 0; i < bytes; ++i) len = len << 8 | b(2 + i);
    if (len >> 63) return fail(1002, "a frame length over 2^63");
    at += bytes;
  }
  const bool control = static_cast<unsigned>(op) >= 8;
  if (control && (len > 125 || !fin)) return fail(1002, "a control frame over 125 bytes or fragmented");
  if (!control && len + (message_ ? message_->size() : 0) > max_) return fail(1009, "a message over " + str(max_) + " bytes");
  if (have < at + len) return false;
  std::string p = buf_.substr(pos_ + at, static_cast<size_t>(len));
  pos_ += at + static_cast<size_t>(len);
  const auto text = [&](std::string s) {
    if (!isUtf8(s)) return fail(1007, "a text message that is not UTF-8");
    *out = Event{Event::Kind::text, 0, std::move(s)};
    return true;
  };
  switch (op) {
    case Op::ping: *out = Event{Event::Kind::ping, 0, std::move(p)}; return true;
    case Op::pong: *out = Event{Event::Kind::pong, 0, ""}; return true;
    case Op::close: {
      if (p.size() == 1) return fail(1002, "a close frame of one byte");
      *out = Event{Event::Kind::close, p.empty() ? 1005 : static_cast<unsigned char>(p[0]) << 8 | static_cast<unsigned char>(p[1]), ""};
      return true;
    }
    case Op::binary: return fail(1003, "a binary message (plugins get text only)");
    case Op::text:
      if (message_) return fail(1002, "a new message inside a fragmented one");
      if (fin) return text(std::move(p));
      message_ = std::move(p);
      fragments_ = 1;
      return true;
    case Op::more:
      if (!message_) return fail(1002, "a continuation with no message");
      *message_ += p;
      if (fin) {
        std::string all = std::move(*message_);
        message_.reset();
        return text(std::move(all));
      }
      if (++fragments_ > maxFragments_) return fail(1009, "a message in over " + str(static_cast<size_t>(maxFragments_)) + " fragments");
      return true;
  }
  return false;
}

}  // namespace ws
}  // namespace rigplug::net
