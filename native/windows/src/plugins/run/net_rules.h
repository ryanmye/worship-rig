// What a plugin's network may be (RigPluginNetPolicy.swift, the same numbers and words): addresses and their classes,
// strict hosts and URLs, the manifest's `net` entries, the check after DNS, WebSocket frames (RFC 6455, a client's), an
// HTTP/1.1 request and a bounded response. No socket in here, so all of it is tested on any system.
//
// The broker (net_broker.h) resolves a name itself, checks every address and connects to a checked one: a name that
// answers differently the second time never gets a second, unchecked answer.
#pragma once
#include <array>
#include <cstdint>
#include <optional>
#include <set>
#include <string>
#include <string_view>
#include <vector>

#include "json.h"
#include "result.h"
#include "run_limits.h"

namespace rigplug::net {

struct NetLimits {
  size_t sockets = 4;                      // open or opening, per plugin
  Rate wsIn{50, 50};                       // messages arriving on one socket; past it the socket is closed
  Rate wsControl{10, 10};                  // pings and pongs arriving: each ping costs a pong
  int wsMaxFragments = 128;
  size_t maxMessageBytes = 64 * 1024;      // an event to the plugin, its JSON included
  size_t wsMaxPayload = 64 * 1024;
  size_t sendQueueMax = 1u << 20;          // waiting on one socket: the plugin's sends and Rig's own frames
  int httpPerMinute = 30, httpConcurrent = 4;
  double httpTimeout = 15, openTimeout = 10, resolveTimeout = 5;
  int resolvesPerPlugin = 2, resolvesInAll = 8;
  int redirectMax = 3;
  size_t headMaxBytes = 16 * 1024;
  int headMaxLines = 100, interimMax = 5;
  size_t bodyMaxBytes = 64 * 1024, urlMaxChars = 2048, headersMax = 32, headerMaxChars = 4096;
};

// ---- addresses

enum class Class { loopback, unspecified, mapped, privateLan, linkLocal, ula, publicUnicast, multicast, reserved, metadata };
const char *name(Class c);
/** Whether a `net` entry's scope takes it: lan = private, link-local or ULA; internet = public. */
bool allowed(Class c, std::string_view scope);

struct Addr {
  std::array<std::uint8_t, 16> b{};
  int n = 0;  // 4 or 16
  std::uint32_t zone = 0;  // an IPv6 link-local one's interface, from DNS; never compared
  bool v4() const { return n == 4; }
  Class kind() const;
  std::string text() const;
  bool operator==(const Addr &o) const { return n == o.n && b == o.b; }
  bool operator<(const Addr &o) const { return n != o.n ? n < o.n : b < o.b; }
};
/** A dotted quad: four decimal parts, no leading zero. */
std::optional<Addr> v4(std::string_view s);
/** An IPv6 literal without a zone. */
std::optional<Addr> v6(std::string_view s);

// ---- hosts and URLs

struct Host {
  std::string name;        // lowercase; empty for an address
  std::optional<Addr> ip;
  std::string text() const { return ip ? ip->text() : name; }
  bool operator==(const Host &o) const { return ip == o.ip && name == o.name; }
  /** Strictly a host: no port, path, user, zone or shorthand IPv4, never localhost. */
  static std::optional<Host> parse(std::string_view s, bool brackets = true);
};

struct Url {
  std::string proto;
  Host host;
  int port = 0;
  std::string target;  // path and query
  bool secure() const { return proto == "wss" || proto == "https"; }
  std::string authority() const;  // for the Host header
  std::string text() const { return proto + "://" + authority() + target; }
  static Result<Url> parse(std::string_view s, const std::set<std::string> &protos, size_t maxChars = 2048);
};

// ---- the manifest's entries

struct Entry {
  std::string proto;
  Host host;
  int port = 0;
  std::string scope;
};
struct Entries {
  std::vector<Entry> list;
  std::vector<std::string> problems;  // which were left out, and why
};
/** As they stand now: a `$setting:<key>` host is that setting's value, when it is strictly a host. */
Entries entries(const J &net, const J &settings);
/** A whole number 1..65535 and nothing else: the port that may reach this PC is always the manifest's own. */
std::optional<int> portOf(const J &v);
const Entry *match(const Url &u, const Entries &e);

// ---- the check after DNS

/** Rig's own servers' ports, never reachable by a plugin on this PC. */
constexpr bool isRigPort(int p) { return p >= 8437 && p <= 8459; }
bool isThisPc(const Addr &a, const std::set<Addr> &own);
struct Guard {
  std::string scope;
  std::set<Addr> own;            // this PC's addresses now
  std::optional<int> port;       // the entry's
  std::set<int> rigPortsNow;     // the phone remote's
  bool loopbackAsLan = false;    // tests: 127.0.0.1 stands for a device on the network
  /** nullopt = every one of them may be connected to. */
  std::optional<Error> check(const std::vector<Addr> &addrs) const;
};

// ---- HTTP/1.1

namespace http {
Result<std::string> request(const std::string &method, const Url &u, const J &headers, const std::optional<std::string> &body, const NetLimits &l);

struct Head {
  int status = 0;
  std::vector<std::pair<std::string, std::string>> fields;  // names in lowercase, in order
  std::optional<std::string> value(std::string_view name) const;
  /** For the plugin: repeats joined with ", ", 64 names at most. */
  J dictionary() const;
};
std::optional<Head> head(std::string_view bytes, int maxLines);

class Parser {
 public:
  enum class State { more, done, fail };
  explicit Parser(const NetLimits &l) : l_(l) {}
  State feed(std::string_view d);
  /** The other side closed: a body that runs to the end is complete, anything else was cut short. */
  State end();
  State state = State::more;
  Head response;
  std::string body;
  Error error;

 private:
  enum class Mode { head, length, chunkSize, chunkData, chunkEnd, trailer, close };
  State fail(const std::string &why, const char *code = "failed");
  std::optional<std::string> line();
  std::string take(size_t n);
  bool step();  // false: more bytes first
  bool tooMuch(size_t body);
  NetLimits l_;
  std::string buf_;
  Mode mode_ = Mode::head;
  size_t want_ = 0;
  int interim_ = 0, trailers_ = 0;
};

/** A redirect's next URL, not yet checked; nullopt: it is none. */
std::optional<std::string> location(const Head &h, const Url &from);
}  // namespace http

// ---- WebSocket

namespace ws {
enum class Op : std::uint8_t { more = 0, text = 1, binary = 2, close = 8, ping = 9, pong = 10 };
std::string newKey();
std::string accept(const std::string &key);
std::string handshake(const Url &u, const std::string &key);
bool accepted(const http::Head &h, const std::string &key);
/** One whole frame, masked as a client's always is. */
std::string frame(Op op, std::string_view payload, const std::array<std::uint8_t, 4> &mask);
std::string frame(Op op, std::string_view payload);  // with a fresh mask
std::string closePayload(int code);

struct Event {
  enum class Kind { text, ping, pong, close, fail } kind;
  int code = 0;      // close (1005: none given), fail
  std::string text;  // text, ping's bytes, why it failed
  bool operator==(const Event &) const = default;
};
/** A server's frames in, events out; a message over the cap fails at its header, before its bytes are kept. */
class Decoder {
 public:
  explicit Decoder(size_t maxPayload, int maxFragments = 128) : max_(maxPayload), maxFragments_(maxFragments) {}
  std::vector<Event> feed(std::string_view d);
  bool ended() const { return ended_; }

 private:
  bool frame(std::optional<Event> *out);  // false: more bytes first
  size_t max_;
  int maxFragments_, fragments_ = 0;
  std::string buf_;
  size_t pos_ = 0;
  std::optional<std::string> message_;
  bool ended_ = false;
};
}  // namespace ws

bool isUtf8(std::string_view s);

}  // namespace rigplug::net
