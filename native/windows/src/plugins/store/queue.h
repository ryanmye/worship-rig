// Work off the UI thread: one thing after another, and files written a moment later so that a burst becomes one write.
#pragma once
#include <chrono>
#include <condition_variable>
#include <deque>
#include <filesystem>
#include <functional>
#include <map>
#include <mutex>
#include <string>
#include <thread>

namespace rigplug {

class Queue {
 public:
  Queue() : t_([this] { loop(); }) {}
  /** What waits is dropped, what runs is finished. */
  ~Queue();
  void run(std::function<void()> f);

 private:
  void loop();
  std::mutex m_;
  std::condition_variable cv_;
  std::deque<std::function<void()>> q_;
  bool stop_ = false;
  std::thread t_;
};

class Writer {
 public:
  explicit Writer(std::function<void(const std::string &)> log) : log_(std::move(log)), t_([this] { loop(); }) {}
  ~Writer();  // writes what waits
  void put(const std::filesystem::path &p, std::string bytes);
  /** Nothing for `p` is written any more, and nothing is being written to it when this returns. */
  void drop(const std::filesystem::path &p);
  void flush();

 private:
  struct Item {
    std::string bytes;
    std::chrono::steady_clock::time_point due;
  };
  void loop();
  std::function<void(const std::string &)> log_;
  std::mutex m_;
  std::condition_variable cv_, idle_;
  std::map<std::filesystem::path, Item> waiting_;
  bool busy_ = false, hurry_ = false, stop_ = false;
  std::thread t_;
};

}  // namespace rigplug
