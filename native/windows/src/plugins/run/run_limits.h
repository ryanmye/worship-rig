// Every number of the plugin host, and the counters behind them (RigPluginPolicy.swift: RigPluginLimits, RigTokenBucket,
// RigEventWindow, RigCrashPolicy, RigSchemeGate). Seconds are on the caller's clock.
#pragma once
#include <algorithm>
#include <cstdint>
#include <set>
#include <string>
#include <vector>

#include "json.h"

namespace rigplug {

struct Rate {
  double rate, burst;
};

struct Limits {
  // supervision
  double helloTimeout = 10, pingEvery = 5, pongTimeout = 15, stopGrace = 2;
  std::vector<double> backoff = {1, 5, 30};
  double crashWindow = 600;
  int crashMax = 3;
  double killGrace = 2;
  double migrateTimeout = 5, actTimeout = 10, windowLoadTimeout = 10;
  // messages
  int maxMessageBytes = 64 * 1024;
  Rate message{100, 200}, act{10, 10}, panic{5, 5}, heavy{2, 4}, progress{10, 10}, log{20, 20}, storage{10, 20};
  Rate panelSet{2, 4}, panelUpdate{20, 40}, settingsSet{4, 8}, panelInput{30, 30};
  Rate scheme{20, 100};
  Rate get{2, 2}, subscribe{2, 4}, ws{50, 50}, http{1, 1};
  Rate playNotes{4, 8}, playStart{2, 4}, playLevel{2, 4}, playSpots{4, 8}, surround{2, 4}, setlist{1, 3};
  Rate windowSend{60, 120}, windowOpen{2, 4};
  Rate soundPlay{4, 12}, soundSet{20, 40}, soundList{2, 6};
  Rate songsWrite{2, 4}, songsRead{4, 16};
  int logMaxChars = 2048, statusMaxChars = 80;
  double notifyEvery = 10;
  int storageMaxBytes = 256 * 1024;
  /** How long after the user's own input window.open and sounds.import work. */
  double afterInput = 2;
  // misbehaviour, per minute
  double misbehaviourWindow = 60;
  int badMax = 20, permissionMax = 20, rateLimitedMax = 100;
  /** Plugin calls waiting for an answer at once. */
  int maxPendingCalls = 256;

  /** What channel.js enforces in the plugin's own process: the same numbers. */
  J channelConfig() const {
    return J::obj({{"rate", message.rate}, {"burst", message.burst}, {"maxChars", maxMessageBytes},
                   {"bigChars", maxMessageBytes}, {"bigRate", 0}, {"bigBurst", 0}});
  }
  J welcome() const {
    return J::obj({{"messageBytes", maxMessageBytes}, {"messagesPerSecond", message.rate}, {"actPerSecond", act.rate},
                   {"logChars", logMaxChars}, {"statusChars", statusMaxChars}, {"storageBytes", storageMaxBytes}});
  }
};

class Bucket {
 public:
  explicit Bucket(Rate r) : rate_(r.rate), burst_(std::max(1.0, r.burst)), tokens_(burst_) {}
  bool take(double now, double n = 1) {
    if (last_ >= 0) tokens_ = std::min(burst_, tokens_ + std::max(0.0, now - last_) * rate_);
    last_ = now;
    if (tokens_ < n) return false;
    tokens_ -= n;
    return true;
  }

 private:
  double rate_, burst_, tokens_, last_ = -1;
};

/** Events within the last `window` seconds. */
class EventWindow {
 public:
  explicit EventWindow(double window) : window_(window) {}
  int add(double now, int n = 1) {
    std::erase_if(times_, [&](double t) { return now - t >= window_; });
    for (int i = 0; i < std::min(n, 10000); ++i) times_.push_back(now);
    return static_cast<int>(times_.size());
  }
  int count(double now) const {
    return static_cast<int>(std::count_if(times_.begin(), times_.end(), [&](double t) { return now - t < window_; }));
  }
  void clear() { times_.clear(); }

 private:
  double window_;
  std::vector<double> times_;
};

/** Restart after 1 s, 5 s, 30 s; the third failure in ten minutes stops the plugin until the user starts it. */
class CrashPolicy {
 public:
  explicit CrashPolicy(const Limits &l) : l_(l), window_(l.crashWindow) {}
  /** Seconds until the restart, or -1: stop. */
  double failed(double now) {
    const int n = ++total_;
    if (window_.add(now) >= l_.crashMax) return -1;
    if (l_.backoff.empty()) return 1;
    return l_.backoff[std::min(static_cast<size_t>(n - 1), l_.backoff.size() - 1)];
  }
  void reset() {
    window_.clear();
    total_ = 0;
  }

 private:
  Limits l_;
  EventWindow window_;
  int total_ = 0;
};

/** The first request for each listed file is free (a module graph asks for all at once); every other takes a token. */
class SchemeGate {
 public:
  explicit SchemeGate(const Limits &l) : bucket_(l.scheme) {}
  bool allow(const std::string &listed, double now) {
    if (!listed.empty() && seen_.insert(listed).second) return true;
    return bucket_.take(now);
  }

 private:
  Bucket bucket_;
  std::set<std::string> seen_;
};

}  // namespace rigplug
