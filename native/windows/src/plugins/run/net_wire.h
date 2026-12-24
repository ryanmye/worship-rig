// The network under a plugin's broker: one thread that waits for every connection of every plugin, TLS (Schannel, on
// Windows only), and name lookups on threads of their own. A connection goes to an address that was checked, never to a
// name, and never through a proxy.
#pragma once
#include <chrono>
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

#include "net_rules.h"

namespace rigplug::net {

/** TLS as bytes in, bytes out: a client's side, 1.2 or later. */
class Tls {
 public:
  virtual ~Tls() = default;
  /** check: the certificate is here, ask `verifier`; only then feed again. */
  enum class Step { more, check, closed, failed };
  /** What came from the server (nothing at the start); `out`: to send as it is; `plain`: what was inside. */
  virtual Step feed(std::string_view in, std::string *out, std::string *plain) = 0;
  /** `plain` as it goes out; "" when it can't. */
  virtual std::string seal(std::string_view plain) = 0;
  /** Whether the server's certificate is good for the name, with Windows' own trust: "" or why not. It may fetch a root
   *  certificate first, so on a thread of its own. */
  virtual std::function<std::string()> verifier() = 0;
  std::string why;
  /** `testRoot` (tests): a certificate (DER) to trust instead of Windows' own. nullptr: this system has none. */
  static std::unique_ptr<Tls> client(const std::string &name, const std::string &testRoot);
};

class Loop;

/** One connection. Everything on the loop's thread. */
class Conn : public std::enable_shared_from_this<Conn> {
 public:
  struct Handlers {
    std::function<void()> ready;                        // connected (and TLS agreed)
    std::function<void(std::string_view)> data;
    /** Once, never after cancel(). `ended`: the other side closed; else `why` in words a plugin can show. */
    std::function<void(bool ended, std::string why)> closed;
  };
  /** `written` once the system has it all (or never will). */
  void send(std::string bytes, std::function<void()> written = {});
  /** What was sent still goes out, then it closes; two seconds at most. Nothing is heard of it any more. */
  void finish();
  /** Now. */
  void cancel();

 private:
  friend class Loop;
  struct Out {
    std::string bytes;
    std::function<void()> written;
  };
  void event(short got);
  void opened();
  void opened(std::string_view got);
  void check();
  void read();
  void write();
  void drop(bool ended, const std::string &why);
  void raw(std::string bytes, std::function<void()> written = {});

  int fd_ = -1;
  Addr to_;
  bool thisPc_ = false;
  std::unique_ptr<Tls> tls_;
  Handlers on_;
  std::vector<Out> out_;
  size_t sent_ = 0;  // of out_[0]
  std::function<void(std::function<void()>)> aside_;  // runs on the loop's thread, from any
  enum class State { connecting, agreeing, checking, open, finishing, closed } state_ = State::connecting;
  bool halfClosed_ = false;
  std::chrono::steady_clock::time_point until_{};  // finishing
};

class Loop {
 public:
  Loop();
  ~Loop();
  /** On the loop's thread, in order. Any thread. */
  void run(std::function<void()> f);
  /** On the loop's thread. `thisPc`: the guard let it through as this PC. `tls`: the name its certificate must have. */
  std::shared_ptr<Conn> connect(const Addr &a, int port, bool thisPc, const std::string &tls, Conn::Handlers h);
  std::string testRoot;  // tests: see Tls::client

 private:
  friend class Conn;
  void loop();
  struct Gate {  // a certificate may be judged after the loop is gone
    std::mutex m;
    Loop *loop;
  };
  std::shared_ptr<Gate> gate_ = std::make_shared<Gate>();
  std::mutex m_;
  std::vector<std::function<void()>> todo_;
  bool stop_ = false;
  int wake_[2] = {-1, -1};
  std::vector<std::shared_ptr<Conn>> conns_;
  std::thread t_;
};

/** This PC's addresses, every interface. */
std::set<Addr> ownAddresses();
/** Asks the system; may take tens of seconds. Empty: it did not resolve. */
std::vector<Addr> lookUp(const std::string &name);

}  // namespace rigplug::net
