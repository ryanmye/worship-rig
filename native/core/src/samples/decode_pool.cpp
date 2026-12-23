#include "samples/decode_pool.h"

#if defined(__APPLE__)
#include <pthread.h>
#include <sys/qos.h>
#elif defined(_WIN32)
#include "runtime/os_win.h"
#elif defined(__linux__)
#include <sys/resource.h>
#include <sys/syscall.h>
#include <unistd.h>
#endif

namespace rig::samples {

ThreadPool::ThreadPool(unsigned threads) {
  for (unsigned i = 0; i < (threads ? threads : 1); ++i) threads_.emplace_back([this] { loop(false); });
  threads_.emplace_back([this] { loop(true); });  // E2: the switch lane
}

ThreadPool::~ThreadPool() {
  {
    std::lock_guard<std::mutex> l(m_);
    stop_ = true;
    q_.clear();  // queued jobs are dropped; running ones finish
  }
  cv_.notify_all();
  for (auto &t : threads_) t.join();
}

void ThreadPool::post(int priority, std::function<void()> job) {
  {
    std::lock_guard<std::mutex> l(m_);
    q_.emplace(std::make_pair(priority, -++seq_), std::move(job));
  }
  cv_.notify_all();  // E2: notify_one could wake only the switch lane, which leaves a priority > 0 job queued
}

std::size_t ThreadPool::pending() const {
  std::lock_guard<std::mutex> l(m_);
  return q_.size() + running_;
}

namespace {
/** ARCHITECTURE section 3: decode workers run at utility QoS. CORE2A: decoding now overlaps live input on the control
 *  thread (it used to stop it), so a loading song must not compete with the control loop or the audio thread for a
 *  small device's cores. (On this 2-CPU box the ui-core tick gaps were the same with and without it.) */
void lowerThreadPriority() {
#if defined(__APPLE__)
  pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0);
#elif defined(_WIN32)
  win::background(true);
#elif defined(__linux__)
  setpriority(PRIO_PROCESS, static_cast<id_t>(syscall(SYS_gettid)), 10);  // per thread on Linux; failure is harmless
#endif
}
/** NEXTSONG (D91): the first notes of a song somebody waits for (priority < 0; some 30 samples) are decoded at the switch
 *  lane's priority by every worker. (Linux can't raise a thread again: there the lane alone does.) */
void hurry(bool on) {
#if defined(__APPLE__)
  pthread_set_qos_class_self_np(on ? QOS_CLASS_USER_INITIATED : QOS_CLASS_UTILITY, 0);
#elif defined(_WIN32)
  win::background(!on);
#else
  (void)on;
#endif
}
}  // namespace

void ThreadPool::loop(bool switchLane) {
  if (!switchLane) lowerThreadPriority();  // E2: the switch lane keeps the default priority (BuildWorker lane 0)
  for (;;) {
    std::function<void()> job;
    bool urgent = false;
    {
      std::unique_lock<std::mutex> l(m_);
      // q_.begin() is the lowest priority: the switch lane takes a job only when that is a switch's (priority <= 0)
      cv_.wait(l,
               [this, switchLane] { return stop_ || (!q_.empty() && (!switchLane || q_.begin()->first.first <= 0)); });
      if (stop_) return;
      urgent = !switchLane && q_.begin()->first.first < 0;
      job = std::move(q_.begin()->second);
      q_.erase(q_.begin());
      ++running_;
    }
    if (urgent) hurry(true);
    job();
    if (urgent) hurry(false);
    std::lock_guard<std::mutex> l(m_);
    --running_;
  }
}

}  // namespace rig::samples
