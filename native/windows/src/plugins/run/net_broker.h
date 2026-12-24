// A plugin's network: one broker for each run (RigPluginNet.swift). The plugin's page has none; every byte goes through
// here. For each connection, and again for each redirect: the URL must match an entry of the manifest's `net`, every
// address its name answers must be in that entry's scope, the connection goes to one of those addresses, a redirect only
// to the same host. Everything here is on the UI thread but what net_wire.h's loop calls.
//
//   net.ws.open {url} -> {sock}    net.ws.send {sock, text}    net.ws.close {sock}
//   net.http {url, method?, headers?, body?} -> {status, headers, body}
//   events: net.ws.message {sock, text}, net.ws.closed {sock, code?, reason?}
#pragma once
#include <functional>
#include <map>
#include <memory>
#include <mutex>
#include <set>
#include <string>

#include "net_wire.h"

namespace rigplug::net {

/** What all brokers share: the loop, and how many names are being looked up. */
class Hub : public std::enable_shared_from_this<Hub> {
 public:
  struct Setup {
    std::function<void(std::function<void()>)> post;           // onto the UI thread
    std::function<void(int ms, std::function<void()>)> later;  // on the UI thread
  };
  explicit Hub(Setup s) : later(std::move(s.later)), gate_(std::make_shared<Gate>()) { gate_->post = std::move(s.post); }
  ~Hub();
  void post(std::function<void()> f) const { gate_->say(std::move(f)); }

  Loop loop;
  std::function<void(int ms, std::function<void()>)> later;
  std::map<std::string, int> resolvingBy;  // by plugin, over its restarts: a lookup can't be stopped
  int resolving = 0;

  // tests only
  std::function<std::optional<std::vector<Addr>>(const std::string &name)> fakeNames;
  std::function<void(const std::string &name, std::function<void(std::vector<Addr>)>)> slowNames;
  bool loopbackAsLan = false;

 private:
  friend class Broker;
  struct Gate {  // a lookup may answer after everything here is gone
    std::mutex m;
    std::function<void(std::function<void()>)> post;
    void say(std::function<void()> f) {
      const std::lock_guard<std::mutex> l(m);
      if (post) post(std::move(f));
    }
  };
  std::shared_ptr<Gate> gate_;
};

class Broker : public std::enable_shared_from_this<Broker> {
 public:
  using Done = std::function<void(const Result<J> &)>;
  struct Setup {
    std::string plugin;
    J entries;  // the manifest's `net`
    NetLimits limits;
    std::function<J()> settings;
    std::function<void(const std::string &name, const J &data)> event;
    std::function<void()> changed;               // a socket opened or ended, or something was refused
    std::function<std::set<int>()> rigPortsNow;  // what Rig listens on beyond its fixed ports
  };
  Broker(std::shared_ptr<Hub> h, Setup s) : hub_(std::move(h)), s_(std::move(s)) {}
  ~Broker() { closeAll(); }

  void open(const J &args, Done done);
  void send(const J &args, Done done);
  void close(const J &args, Done done);
  void http(const J &args, double now, Done done);
  /** The run ends: every socket closes, what is under way is answered `stopped`, nothing new begins. */
  void closeAll();

  /** Settings › Plugins' line: {open, connecting, lastAddress, lastError}. */
  J status() const;
  int openSockets() const;

  // for the tests
  std::map<std::string, int> stats;
  std::vector<std::string> connectedTo;  // the last 16
  int connections = 0;
  std::string lastError;
  size_t queued(const std::string &sock) const;

 private:
  struct Socket;
  using SocketPtr = std::shared_ptr<Socket>;
  struct Checked {
    Addr to;
    bool thisPc = false;
  };
  struct Call;  // one net.http, over its redirects
  using CallPtr = std::shared_ptr<Call>;

  Result<std::pair<Url, Entry>> admit(const J &url, const std::set<std::string> &protos) const;
  void resolve(const Url &u, const Entry &e, std::function<void(const Result<Checked> &)> done);
  void refuse(const Error &e, const Done &done);
  void connected(const Addr &a);
  void said(const std::string &error);
  void begin(const SocketPtr &s, const Url &u, const Checked &to, std::function<void(const Result<J> &)> answer);
  void drop(const SocketPtr &s, bool notify, int code = 0, const std::string &reason = "");
  void hop(const CallPtr &c, const Url &u, const Entry &e, int left);

  std::shared_ptr<Hub> hub_;
  Setup s_;
  std::map<std::string, SocketPtr> sockets_;
  std::set<CallPtr> calls_;
  EventWindow minute_{60};
  int seq_ = 0;
  bool closed_ = false;
};

}  // namespace rigplug::net
