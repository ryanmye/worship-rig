#include "api/loudness.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>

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

namespace rig {
namespace {

constexpr std::uint32_t kChunk = 1024;
constexpr double kSettle = 1.2;               // the song before it has rung out, its Room has changed
constexpr auto kLinger = std::chrono::seconds(4);  // the next song of the set is asked for within this

/** Like the sample decoders and the build worker: never in the way of the audio thread. */
void lowerPriority() {
#if defined(__APPLE__)
  pthread_set_qos_class_self_np(QOS_CLASS_UTILITY, 0);
#elif defined(_WIN32)
  win::background(true);
#elif defined(__linux__)
  setpriority(PRIO_PROCESS, static_cast<id_t>(syscall(SYS_gettid)), 10);
#endif
}

double loudnessOf(double energy) {
  return -0.691 + 10 * std::log10(energy);
}

}  // namespace

// ---- the meter -----------------------------------------------------------------------------------------------------

void LoudnessMeter::add(const float *left, const float *right, std::size_t n) {
  const float *const in[2] = {left, right};
  for (std::size_t i = 0; i < n; ++i) {
    for (int c = 0; c < 2; ++c) {
      const double x = static_cast<double>(in[c][i]);
      peak_ = std::max(peak_, std::fabs(in[c][i]));
      double *z = z_[c];  // BS.1770-4 tables 1 and 2 (48 kHz), transposed
      const double y = 1.53512485958697 * x + z[0];
      z[0] = -2.69169618940638 * x + 1.69065929318241 * y + z[1];
      z[1] = 1.19839281085285 * x - 0.73248077421585 * y;
      const double w = y + z[2];
      z[2] = -2 * y + 1.99004745483398 * w + z[3];
      z[3] = y - 0.99007225036621 * w;
      hop_ += w * w;
    }
    if (++inHop_ == kHop) {
      hops_.push_back(hop_ / static_cast<double>(kHop));
      hop_ = 0;
      inHop_ = 0;
    }
  }
}

double LoudnessMeter::lufs() const {
  std::vector<double> blocks;
  for (std::size_t i = 3; i < hops_.size(); ++i) blocks.push_back((hops_[i - 3] + hops_[i - 2] + hops_[i - 1] + hops_[i]) / 4);
  const auto mean = [&](double gate) {
    double sum = 0;
    int k = 0;
    for (const double b : blocks)
      if (b > 0 && loudnessOf(b) > gate) sum += b, ++k;
    return k ? sum / k : 0.0;
  };
  const double loud = mean(-70);
  if (!(loud > 0)) return -HUGE_VAL;
  return loudnessOf(mean(std::max(-70.0, loudnessOf(loud) - 10)));
}

double LoudnessMeter::peakDb() const {
  return peak_ > 0 ? 20 * std::log10(static_cast<double>(peak_)) : -HUGE_VAL;
}

// ---- the runner ----------------------------------------------------------------------------------------------------

LoudnessRunner::LoudnessRunner(const rig_config &cfg) : appDir_(cfg.app_dir ? cfg.app_dir : "") {
  rig_config_init(&cfg_);
  cfg_.mode = RIG_MODE_OFFLINE;
  cfg_.profile = cfg.profile;
  cfg_.flags = RIG_FLAG_NO_DIRECT_MIDI;
  cfg_.sample_rate = LoudnessMeter::kRate;
  cfg_.seed = 1;
  cfg_.sample_storage = RIG_SAMPLES_I16;  // half the memory; nothing a meter hears
  cfg_.cache_mb = cfg.profile == RIG_PROFILE_IPAD ? 96 : 192;
  cfg_.cache_hard_mb = cfg.profile == RIG_PROFILE_IPAD ? 320 : 1024;  // one song's own sounds, however large
  cfg_.reverb_units_max = 2;
  cfg_.app_dir = appDir_.empty() ? nullptr : appDir_.c_str();
  if (cfg.host) {  // the file decoders and nothing else: no device, no MIDI
    host_.struct_size = sizeof host_;
    host_.user = cfg.host->user;
    host_.decode_file = cfg.host->decode_file;
    host_.free_decoded = cfg.host->free_decoded;
    host_.stream_open = cfg.host->stream_open;
    host_.stream_read = cfg.host->stream_read;
    host_.stream_seek = cfg.host->stream_seek;
    host_.stream_close = cfg.host->stream_close;
    cfg_.host = &host_;
  }
  threaded_ = cfg.mode == RIG_MODE_REALTIME;
}

LoudnessRunner::~LoudnessRunner() {
  {
    std::lock_guard<std::mutex> lk(mu_);
    quit_ = true;
    ++turn_;
    todo_.clear();
  }
  cv_.notify_all();
  if (thread_.joinable()) thread_.join();
  drop();
}

void LoudnessRunner::drop() {
  if (engine_) rig_destroy(engine_);
  engine_ = nullptr;
}

void LoudnessRunner::measure(LoudnessJob job, std::string userManifest, Done done) {
  Work w{std::move(job), std::move(userManifest), std::move(done)};
  if (!threaded_) {
    w.done(run(w, turn_));
    drop();
    return;
  }
  {
    std::lock_guard<std::mutex> lk(mu_);
    todo_.push_back(std::move(w));
    if (!thread_.joinable()) thread_ = std::thread([this] { loop(); });
  }
  cv_.notify_all();
}

void LoudnessRunner::stop() {
  std::deque<Work> left;
  {
    std::lock_guard<std::mutex> lk(mu_);
    ++turn_;
    left.swap(todo_);
  }
  cv_.notify_all();
  for (Work &w : left) w.done({});
}

void LoudnessRunner::loop() {
  lowerPriority();
  std::unique_lock<std::mutex> lk(mu_);
  unsigned seen = turn_;
  for (;;) {
    const auto due = [&] { return quit_ || !todo_.empty() || (engine_ && seen != turn_); };
    if (engine_) cv_.wait_for(lk, kLinger, due);
    else cv_.wait(lk, due);
    if (quit_) return;
    seen = turn_;
    if (todo_.empty()) {
      lk.unlock();
      drop();
      lk.lock();
      continue;
    }
    Work w = std::move(todo_.front());
    todo_.pop_front();
    const unsigned turn = turn_;
    lk.unlock();
    w.done(run(w, turn));
    lk.lock();
  }
}

LoudnessResult LoudnessRunner::run(const Work &w, unsigned turn) {
  LoudnessResult out;
  if (engine_ && manifest_ != w.userManifest) drop();
  if (!engine_) {
    manifest_ = w.userManifest;
    cfg_.user_manifest = manifest_.empty() ? nullptr : manifest_.c_str();
    cfg_.on_event = [](void *u, const char *json, std::size_t n) { static_cast<LoudnessRunner *>(u)->answers_.append(json, n); };
    cfg_.event_user = this;
    engine_ = rig_create(&cfg_, nullptr);
    if (!engine_) return out;
  }
  const auto post = [this](const std::string &m) { rig_post(engine_, m.data(), m.size()); };
  post(R"({"v":1,"op":"hello","protocol":1})");
  post(R"({"v":1,"op":"play","e":"panic"})");
  answers_.clear();
  post(R"({"v":1,"op":"prepare","id":1,"patch":)" + w.job.patch + "}");
  const std::size_t at = answers_.find("\"token\":");
  if (at == std::string::npos) return out;
  char text[160];
  std::snprintf(text, sizeof text, R"({"v":1,"op":"commit","token":%ld})", std::strtol(answers_.c_str() + at + 8, nullptr, 10));
  post(text);
  if (w.job.tempo > 0) {
    std::snprintf(text, sizeof text, R"({"v":1,"op":"song","tempo":%.6g})", w.job.tempo);
    post(text);
  }
  const double start = rig_engine_time(engine_) + kSettle;
  for (const LoudnessJob::Note &n : w.job.notes) {
    std::snprintf(text, sizeof text, R"({"v":1,"op":"play","e":"on","n":%d,"vel":%d,"when":%.6f})", n.note, n.velocity, start + n.at);
    post(text);
    std::snprintf(text, sizeof text, R"({"v":1,"op":"play","e":"off","n":%d,"when":%.6f})", n.note, start + n.at + n.length);
    post(text);
  }
  for (const auto &[t, down] : w.job.pedal) {
    std::snprintf(text, sizeof text, R"({"v":1,"op":"play","e":"pedal","down":%s,"when":%.6f})", down ? "true" : "false", start + t);
    post(text);
  }
  LoudnessMeter meter;
  std::vector<float> l(kChunk), r(kChunk);
  float *const ch[2] = {l.data(), r.data()};
  const double end = start + w.job.seconds;
  for (double t = rig_engine_time(engine_); t < end; t = rig_engine_time(engine_)) {
    if (turn_ != turn) return out;  // stopped: a key was pressed
    if (rig_offline_render(engine_, ch, 2, kChunk) != RIG_OK) return out;
    if (t >= start) meter.add(l.data(), r.data(), kChunk);
  }
  answers_.clear();
  out.lufs = meter.lufs();
  out.peakDb = meter.peakDb();
  out.ok = true;
  return out;
}

}  // namespace rig
