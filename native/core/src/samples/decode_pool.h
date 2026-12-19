// Decode workers (ARCHITECTURE section 3: "decode x1-2, utility QoS"). A tiny priority pool; the cache hands it
// closures that only touch their own data (decode + resample + processSample) and push the result to a mailbox.
#pragma once
#include <condition_variable>
#include <functional>
#include <map>
#include <mutex>
#include <thread>
#include <vector>

namespace rig::samples {

class JobRunner {
 public:
  virtual ~JobRunner() = default;
  /** Lower `priority` first (0 = song switch, 1 = preload, 2 = re-warm); within a priority the NEWEST job first
   *  (CORE2A: the latest song switch / preload supersedes older ones still queued, which run after it). */
  virtual void post(int priority, std::function<void()> job) = 0;
  /** True when post() runs the job before returning (offline mode, tests). */
  virtual bool inlineMode() const = 0;
};

class InlineRunner final : public JobRunner {
 public:
  void post(int, std::function<void()> job) override { job(); }
  bool inlineMode() const override { return true; }
};

/** `threads` workers at utility priority take every job, lowest priority first. E2 (CORE3 builder item 2): one more
 *  worker, the switch lane, keeps the default priority and takes only priority-0 jobs (a song switch the user waits
 *  for), so a switch's decodes neither wait for a running preload / re-warm decode nor run at utility priority on a
 *  busy machine (as BuildWorker's lane 0, CORE3). Idle unless a switch decodes. */
class ThreadPool final : public JobRunner {
 public:
  explicit ThreadPool(unsigned threads);
  ~ThreadPool() override;
  void post(int priority, std::function<void()> job) override;
  bool inlineMode() const override { return false; }
  /** Jobs queued or running (a re-posted copy of a cache job counts until it runs as a no-op: CORE2A O5). */
  std::size_t pending() const;
  /** Worker threads, the switch lane included (utility workers + 1). */
  std::size_t threadCount() const { return threads_.size(); }

 private:
  void loop(bool switchLane);
  mutable std::mutex m_;
  std::condition_variable cv_;
  // key (priority, -sequence): begin() = the lowest priority, newest first (CORE2A)
  std::map<std::pair<int, long long>, std::function<void()>> q_;
  long long seq_ = 0;
  std::size_t running_ = 0;
  bool stop_ = false;
  std::vector<std::thread> threads_;
};

}  // namespace rig::samples
