#include "queue.h"

#include "disk.h"

namespace rigplug {

Queue::~Queue() {
  {
    const std::lock_guard l(m_);
    stop_ = true;
    q_.clear();
  }
  cv_.notify_all();
  t_.join();
}

void Queue::run(std::function<void()> f) {
  {
    const std::lock_guard l(m_);
    if (stop_) return;
    q_.push_back(std::move(f));
  }
  cv_.notify_all();
}

void Queue::loop() {
  for (;;) {
    std::function<void()> f;
    {
      std::unique_lock l(m_);
      cv_.wait(l, [this] { return stop_ || !q_.empty(); });
      if (stop_) return;
      f = std::move(q_.front());
      q_.pop_front();
    }
    f();
  }
}

Writer::~Writer() {
  {
    const std::lock_guard l(m_);
    stop_ = true;
  }
  cv_.notify_all();
  t_.join();
}

void Writer::put(const std::filesystem::path &p, std::string bytes) {
  {
    const std::lock_guard l(m_);
    waiting_[p] = {std::move(bytes), std::chrono::steady_clock::now() + std::chrono::milliseconds(250)};
  }
  cv_.notify_all();
}

void Writer::drop(const std::filesystem::path &p) {
  std::unique_lock l(m_);
  waiting_.erase(p);
  idle_.wait(l, [this] { return !busy_; });
}

void Writer::flush() {
  std::unique_lock l(m_);
  hurry_ = true;
  cv_.notify_all();
  idle_.wait(l, [this] { return !busy_ && waiting_.empty(); });
  hurry_ = false;
}

void Writer::loop() {
  std::unique_lock l(m_);
  for (;;) {
    auto next = waiting_.begin();
    for (auto it = waiting_.begin(); it != waiting_.end(); ++it)
      if (it->second.due < next->second.due) next = it;
    if (next == waiting_.end()) {
      if (stop_) return;
      cv_.wait(l);
      continue;
    }
    if (!stop_ && !hurry_ && next->second.due > std::chrono::steady_clock::now()) {
      const auto due = next->second.due;
      cv_.wait_until(l, due);
      continue;
    }
    const std::filesystem::path p = next->first;
    const std::string bytes = std::move(next->second.bytes);
    waiting_.erase(next);
    busy_ = true;
    l.unlock();
    if (const std::string why = disk::writeOver(p, bytes); !why.empty() && log_)
      log_("plugins: " + disk::utf8(p.filename()) + " could not be written: " + why);
    l.lock();
    busy_ = false;
    idle_.notify_all();
  }
}

}  // namespace rigplug
