#include "sound/sound_stream.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#include "io/files.h"

#if defined(__GNUC__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wconversion"
#pragma GCC diagnostic ignored "-Wshadow"
#pragma GCC diagnostic ignored "-Wpedantic"
#pragma GCC diagnostic ignored "-Wsign-conversion"
#pragma GCC diagnostic ignored "-Wunused-parameter"
#pragma GCC diagnostic ignored "-Wold-style-cast"
#pragma GCC diagnostic ignored "-Wcast-qual"
#endif
#include "dr_wav.h"
#if defined(__GNUC__)
#pragma GCC diagnostic pop
#endif

namespace rig::sound {
namespace {

constexpr double kPi = 3.14159265358979323846;
constexpr std::size_t kBlock = 1024;

/** A float file may hold anything: no NaN or infinity reaches the mix, and nothing over +12 dBFS. */
void clean(float *x, std::size_t n) {
  for (std::size_t i = 0; i < n; ++i) x[i] = std::isfinite(x[i]) ? std::min(4.0f, std::max(-4.0f, x[i])) : 0.0f;
}

class WavReader final : public SoundReader {
 public:
  ~WavReader() override {
    if (open_) drwav_uninit(&wav_);
  }
  bool open(const std::string &path) {
#if defined(_WIN32)
    open_ = drwav_init_file_w(&wav_, io::toPath(path).c_str(), nullptr) != 0;
#else
    open_ = drwav_init_file(&wav_, path.c_str(), nullptr) != 0;
#endif
    if (!open_ || !wav_.channels || !wav_.sampleRate) return false;
    rate = wav_.sampleRate;
    frames = wav_.totalPCMFrameCount;
    return true;
  }
  std::int64_t read(float *l, float *r, std::size_t n) override {
    const unsigned ch = wav_.channels;
    tmp_.resize(n * ch);
    const std::uint64_t got = drwav_read_pcm_frames_f32(&wav_, n, tmp_.data());
    for (std::size_t i = 0; i < got; ++i) {
      l[i] = tmp_[i * ch];
      r[i] = tmp_[i * ch + (ch > 1 ? 1 : 0)];
    }
    return static_cast<std::int64_t>(got);
  }
  bool seek(std::uint64_t f) override { return drwav_seek_to_pcm_frame(&wav_, f) != 0; }

 private:
  drwav wav_{};
  bool open_ = false;
  std::vector<float> tmp_;
};

class HostReader final : public SoundReader {
 public:
  explicit HostReader(const rig_host *h) : h_(h) {}
  ~HostReader() override {
    if (cookie_) h_->stream_close(h_->user, cookie_);
  }
  bool open(const std::string &path) {
    rig_stream_info si{};
    si.struct_size = sizeof si;
    if (h_->stream_open(h_->user, path.c_str(), &si) != 0 || !si.cookie) return false;
    cookie_ = si.cookie;
    ch_ = si.channels;
    rate = si.sample_rate;
    frames = si.frames;
    return ch_ >= 1 && std::isfinite(rate) && rate > 0;
  }
  std::int64_t read(float *l, float *r, std::size_t n) override {
    float *planes[2] = {l, r};
    const std::int64_t got = h_->stream_read(h_->user, cookie_, planes, static_cast<std::uint32_t>(n));
    if (got > 0 && ch_ == 1) std::memcpy(r, l, static_cast<std::size_t>(got) * sizeof(float));
    return got;
  }
  bool seek(std::uint64_t f) override { return h_->stream_seek(h_->user, cookie_, f) == 0; }

 private:
  const rig_host *h_;
  void *cookie_ = nullptr;
  std::uint32_t ch_ = 0;
};

/** Reads until n frames, the end or an error; the frames read. */
std::size_t readAll(SoundReader &f, float *l, float *r, std::size_t n) {
  std::size_t got = 0;
  while (got < n) {
    const std::int64_t k = f.read(l + got, r + got, std::min(n - got, std::size_t{16384}));
    if (k <= 0) break;
    got += static_cast<std::size_t>(k);
  }
  clean(l, got);
  clean(r, got);
  return got;
}

}  // namespace

std::unique_ptr<SoundReader> openSound(const std::string &path, const rig_host *host, std::string *err) {
  if (host && host->struct_size >= RIG_HOST_SIZE_V2 + 4 * sizeof(void *) && host->stream_open && host->stream_read &&
      host->stream_seek && host->stream_close) {
    auto h = std::make_unique<HostReader>(host);
    if (h->open(path)) return h;
  }
  auto w = std::make_unique<WavReader>();
  if (w->open(path)) return w;
  if (err) *err = "the file is gone or can't be read as audio";
  return nullptr;
}

// ---- resampler ------------------------------------------------------------------------------------------------------

StreamResampler::StreamResampler(double inRate, double outRate) : ratio_(inRate / outRate) {
  const double down = std::max(1.0, ratio_);
  taps_ = 32 * static_cast<int>(std::ceil(down));
  if (bypass()) return;
  const double cut = 0.92 / down;
  kernel_.resize(static_cast<std::size_t>((kPhases + 1) * taps_));
  for (int p = 0; p <= kPhases; ++p) {
    const double sub = static_cast<double>(p) / kPhases;
    double sum = 0;
    float *k = kernel_.data() + p * taps_;
    for (int i = 0; i < taps_; ++i) {
      const double x = i - (taps_ / 2 - 1) - sub;  // distance from the output frame, in input frames
      const double w = 0.5 + x / taps_;
      const double win = w > 0 && w < 1 ? 0.42 - 0.5 * std::cos(2 * kPi * w) + 0.08 * std::cos(4 * kPi * w) : 0.0;
      const double s = x == 0 ? cut : std::sin(kPi * cut * x) / (kPi * x);
      k[i] = static_cast<float>(s * win);
      sum += s * win;
    }
    for (int i = 0; i < taps_; ++i) k[i] = static_cast<float>(k[i] / sum);  // unity at DC for every phase
  }
  for (auto &b : in_) b.assign(static_cast<std::size_t>(taps_ / 2 - 1), 0.0f);
}

void StreamResampler::push(const float *l, const float *r, std::size_t n) {
  for (int c = 0; c < 2; ++c) {
    in_[c].erase(in_[c].begin(), in_[c].begin() + static_cast<std::ptrdiff_t>(at_));
    in_[c].insert(in_[c].end(), c ? r : l, (c ? r : l) + n);
  }
  at_ = 0;
}

void StreamResampler::finish() {
  if (bypass()) return;
  const std::vector<float> z(static_cast<std::size_t>(taps_ / 2), 0.0f);
  push(z.data(), z.data(), z.size());
}

std::size_t StreamResampler::pull(float *out, std::size_t n) {
  std::size_t done = 0;
  if (bypass()) {
    done = std::min(n, in_[0].size() - at_);
    for (std::size_t i = 0; i < done; ++i) {
      out[i * 2] = in_[0][at_ + i];
      out[i * 2 + 1] = in_[1][at_ + i];
    }
    at_ += done;
    return done;
  }
  const std::size_t taps = static_cast<std::size_t>(taps_);
  while (done < n && at_ + taps <= in_[0].size()) {
    const double p = frac_ * kPhases;
    const int k = static_cast<int>(p);
    const float m = static_cast<float>(p - k);
    const float *k0 = kernel_.data() + k * taps_, *k1 = k0 + taps_;
    const float *l = in_[0].data() + at_, *r = in_[1].data() + at_;
    float sl = 0, sr = 0;
    for (std::size_t i = 0; i < taps; ++i) {
      const float h = k0[i] + (k1[i] - k0[i]) * m;
      sl += l[i] * h;
      sr += r[i] * h;
    }
    out[done * 2] = sl;
    out[done * 2 + 1] = sr;
    ++done;
    frac_ += ratio_;
    const double whole = std::floor(frac_);
    at_ += static_cast<std::size_t>(whole);
    frac_ -= whole;
  }
  at_ = std::min(at_, in_[0].size());
  return done;
}

// ---- stream ---------------------------------------------------------------------------------------------------------

bool SoundStream::open(const SoundSpec &spec, const rig_host *host, std::string *err) {
  file_ = openSound(spec.path, host, err);
  if (!file_) return false;
  auto fail = [&](const char *why) {
    if (err) *err = why;
    file_.reset();
    return false;
  };
  rate_ = file_->rate;
  frames_ = file_->frames;
  if (spec.maxFrames) frames_ = std::min(frames_, spec.maxFrames);
  if (!(rate_ >= 8000 && rate_ <= 192000)) return fail("its sample rate isn't 8 to 192 kHz");
  if (!frames_) return fail("it has no sound in it");
  if (static_cast<double>(frames_) > kMaxSec * rate_) return fail("it is over 15 minutes long");
  loop_ = spec.loop;
  if (loop_ && !makeSeam(err)) {
    file_.reset();
    return false;
  }
  if (!loop_) period_ = frames_;
  const double o = std::isfinite(spec.offset) && spec.offset > 0 ? spec.offset * rate_ : 0;
  pos_ = o >= 1e15 ? frames_ : static_cast<std::uint64_t>(o);
  if (loop_ && spec.part > 0) pos_ += static_cast<std::uint64_t>(spec.part * static_cast<double>(period_));
  if (loop_) {
    wrapped_ = pos_ >= period_;  // an offset inside the last frames lands in the seam that plays them
    pos_ %= period_;
  } else {
    pos_ = std::min(pos_, frames_);
  }
  if (!file_->seek(wrapped_ ? std::max<std::uint64_t>(pos_, seam_[0].size()) : pos_)) return fail("it can't be read");
  rs_ = std::make_unique<StreamResampler>(rate_, spec.outRate);
  for (auto &b : buf_) b.resize(kBlock);
  return true;
}

bool SoundStream::makeSeam(std::string *err) {
  std::vector<float> tail[2];
  std::size_t x = 0, got = 0;
  for (int tries = 0; tries < 4; ++tries) {
    x = static_cast<std::size_t>(std::min<std::uint64_t>(
        {frames_ / 4, kSeamMaxFrames, static_cast<std::uint64_t>(kSeamSec * rate_)}));
    if (!x) break;
    for (auto &t : tail) t.assign(x, 0.0f);
    if (!file_->seek(frames_ - x)) break;
    got = readAll(*file_, tail[0].data(), tail[1].data(), x);
    if (got == x) break;
    frames_ = frames_ - x + got;  // shorter than its header says: its real end
  }
  if (!x || got != x) {
    if (err) *err = "it is too short or damaged";
    return false;
  }
  for (auto &s : seam_) s.assign(x, 0.0f);
  if (!file_->seek(0) || readAll(*file_, seam_[0].data(), seam_[1].data(), x) != x) {
    if (err) *err = "it can't be read";
    return false;
  }
  double hh = 0, tt = 0, ht = 0;
  for (int c = 0; c < 2; ++c)
    for (std::size_t i = 0; i < x; ++i) {
      const double h = seam_[c][i], t = tail[c][i];
      hh += h * h;
      tt += t * t;
      ht += h * t;
    }
  const double rho = hh > 0 && tt > 0 ? std::min(1.0, std::max(-0.9, ht / std::sqrt(hh * tt))) : 0;
  for (std::size_t i = 0; i < x; ++i) {
    const double a = (kPi / 2) * static_cast<double>(i) / static_cast<double>(x);
    const double g = 1 / std::sqrt(1 + rho * std::sin(2 * a));
    const float gh = static_cast<float>(std::sin(a) * g), gt = static_cast<float>(std::cos(a) * g);
    for (int c = 0; c < 2; ++c) seam_[c][i] = seam_[c][i] * gh + tail[c][i] * gt;
  }
  period_ = frames_ - x;
  return true;
}

std::size_t SoundStream::source(float *l, float *r, std::size_t n) {
  std::size_t done = 0;
  while (done < n) {
    const std::size_t x = seam_[0].size();
    if (wrapped_ && pos_ < x) {
      const std::size_t k = std::min(n - done, x - static_cast<std::size_t>(pos_));
      std::memcpy(l + done, seam_[0].data() + pos_, k * sizeof(float));
      std::memcpy(r + done, seam_[1].data() + pos_, k * sizeof(float));
      pos_ += k;
      done += k;
      continue;
    }
    const std::size_t want = static_cast<std::size_t>(std::min<std::uint64_t>(n - done, period_ - pos_));
    const std::size_t got = want ? readAll(*file_, l + done, r + done, want) : 0;
    if (!loop_) {
      const double f = kEndFadeSec * rate_;
      for (std::size_t i = 0; i < got; ++i) {
        const double left = static_cast<double>(frames_ - pos_ - i);
        if (left < f) {
          l[done + i] *= static_cast<float>(left / f);
          r[done + i] *= static_cast<float>(left / f);
        }
      }
    }
    pos_ += got;
    done += got;
    if (got < want || pos_ >= period_) {
      if (!loop_) return done;
      if (!got && want) {  // the seam proved the end was there: the file changed or its disk went
        failed_ = true;
        return done;
      }
      pos_ = 0;
      wrapped_ = true;
      if (!file_->seek(x)) {
        failed_ = true;
        return done;
      }
    }
  }
  return done;
}

std::size_t SoundStream::fill(float *out, std::size_t n) {
  std::size_t done = 0;
  while (done < n) {
    done += rs_->pull(out + done * 2, n - done);
    if (done == n || finished_) break;
    if (ended_) {
      rs_->finish();
      finished_ = true;
      continue;
    }
    const std::size_t got = source(buf_[0].data(), buf_[1].data(), kBlock);
    if (got) rs_->push(buf_[0].data(), buf_[1].data(), got);
    if (got < kBlock) ended_ = true;
  }
  return done;
}

double SoundStream::position(double offset, double played, double periodSec, bool loop) {
  const double t = offset + played;
  return loop && periodSec > 0 ? std::fmod(t, periodSec) : t;
}

}  // namespace rig::sound
