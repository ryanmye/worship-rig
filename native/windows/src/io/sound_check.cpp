#include "sound_check.h"

#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>
#include <memory>
#include <vector>

#if defined(__clang__) || defined(__GNUC__)
#pragma GCC diagnostic push
#pragma GCC diagnostic ignored "-Wconversion"
#pragma GCC diagnostic ignored "-Wshadow"
#pragma GCC diagnostic ignored "-Wpedantic"
#pragma GCC diagnostic ignored "-Wunused-parameter"
#endif
#include "dr_wav.h"
#if defined(__clang__) || defined(__GNUC__)
#pragma GCC diagnostic pop
#endif

#include "io/files.h"
#ifdef _WIN32
#include "decode_mf.h"
#endif

namespace {

constexpr double kMaxSec = 900, kMinSec = 0.05, kMinRate = 8000, kMaxRate = 192000;
constexpr std::uint32_t kPiece = 32768;

std::string extOf(const std::string &path) {
  const std::size_t slash = path.find_last_of("/\\"), dot = path.rfind('.');
  if (dot == std::string::npos || (slash != std::string::npos && dot < slash)) return {};
  std::string e = path.substr(dot + 1);
  for (char &c : e)
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c + 32);
  return e;
}

/** A FairPlay file's MP4 boxes name their protection; asked only once a file didn't play. */
bool isProtected(const std::string &path, const std::string &ext) {
  if (ext != "m4a" && ext != "m4p" && ext != "m4b" && ext != "mp4" && ext != "aac") return false;
  std::ifstream f(rig::io::toPath(path), std::ios::binary);
  std::string buf(1 << 20, '\0'), keep;
  while (f) {
    f.read(buf.data(), static_cast<std::streamsize>(buf.size()));
    const std::string s = keep + buf.substr(0, static_cast<std::size_t>(f.gcount()));
    if (s.find("drms") != std::string::npos || s.find("sinf") != std::string::npos) return true;
    keep = s.size() > 3 ? s.substr(s.size() - 3) : s;
  }
  return false;
}

/** The file by the two readers there are: dr_wav (WAV, AIFF), then Windows'. */
class Open {
 public:
  explicit Open(const std::string &path) {
#ifdef _WIN32
    wavOpen_ = drwav_init_file_w(&wav_, rig::io::toPath(path).c_str(), nullptr) != 0;
#else
    wavOpen_ = drwav_init_file(&wav_, path.c_str(), nullptr) != 0;
#endif
    if (wavOpen_) {
      channels = static_cast<int>(wav_.channels);
      rate = wav_.sampleRate;
      ok = channels > 0 && rate > 0;
      return;
    }
#ifdef _WIN32
    rig_stream_info i{};
    i.struct_size = sizeof i;
    std::string err;
    if (winio::streamOpen(path.c_str(), &i, &err) == 0) cookie_ = i.cookie;
    channels = static_cast<int>(i.channels);
    rate = i.sample_rate;
    ok = cookie_ || channels > 2;
#endif
  }
  ~Open() {
    if (wavOpen_) drwav_uninit(&wav_);
#ifdef _WIN32
    if (cookie_) winio::streamClose(cookie_);
#endif
  }
  Open(const Open &) = delete;
  Open &operator=(const Open &) = delete;

  /** Frames of the next piece, 0 at the end, -1. */
  std::int64_t next() {
    buf_.resize(std::size_t{kPiece} * 2);
    if (wavOpen_) return static_cast<std::int64_t>(drwav_read_pcm_frames_f32(&wav_, kPiece, buf_.data()));
#ifdef _WIN32
    float *planes[2] = {buf_.data(), buf_.data() + kPiece};
    return winio::streamRead(cookie_, planes, kPiece);
#else
    return -1;
#endif
  }

  bool ok = false;
  int channels = 0;
  double rate = 0;

 private:
  drwav wav_{};
  bool wavOpen_ = false;
#ifdef _WIN32
  void *cookie_ = nullptr;
#endif
  std::vector<float> buf_;
};

SoundCheck check(const std::string &path, std::int64_t maxBytes) {
  SoundCheck r;
  const auto no = [&](std::string why) {
    r.why = std::move(why);
    return r;
  };
  std::error_code ec;
  const std::filesystem::path p = rig::io::toPath(path);
  const auto st = std::filesystem::symlink_status(p, ec);
  if (st.type() == std::filesystem::file_type::not_found || st.type() == std::filesystem::file_type::none)
    return no("it can’t be found");
  if (!std::filesystem::is_regular_file(st)) return no("it isn’t a file");
  const auto size = std::filesystem::file_size(p, ec);
  if (ec) return no("it can’t be found");
  if (!size) return no("it is empty");
  if (size > static_cast<std::uintmax_t>(std::max<std::int64_t>(maxBytes, 0)))
    return no("it is over " + std::to_string(maxBytes >> 20) + " MB");
  const std::string ext = extOf(path);
#ifdef _WIN32
  if (ext == "caf") return no("it is a CAF file, which Worship Rig for Windows can’t play (WAV, AIFF, FLAC, M4A and MP3 can be used)");
#endif
  const auto unreadable = [&] {
    return no(isProtected(path, ext) ? "it is copy-protected (DRM), so other apps can’t play it"
                                     : "it is damaged, or not a kind of audio file Worship Rig can play");
  };
  Open f(path);
  if (!f.ok) return unreadable();
  if (f.channels > 2)
    return no("it has " + std::to_string(f.channels) + " channels (only mono and stereo files can be used)");
  if (!(f.rate >= kMinRate && f.rate <= kMaxRate))
    return no("its sample rate is " + std::to_string(std::llround(f.rate)) + " Hz (8000 to 192000 can be used)");
  std::int64_t frames = 0;
  for (;;) {
    const std::int64_t n = f.next();
    if (n < 0) return unreadable();
    if (!n) break;
    frames += n;
    if (static_cast<double>(frames) > kMaxSec * f.rate) return no("it is over 15 minutes long");
  }
  if (static_cast<double>(frames) < kMinSec * f.rate) return no("it has no sound in it");
  r.frames = frames;
  r.bytes = static_cast<std::int64_t>(size);
  r.rate = f.rate;
  r.channels = f.channels;
  return r;
}

}  // namespace

SoundCheck win_io_check_sound(const std::string &path, std::int64_t maxBytes) {
  try {
    return check(path, maxBytes);
  } catch (const std::exception &) {  // no memory, a disk that went
    SoundCheck r;
    r.why = "it is damaged, or not a kind of audio file Worship Rig can play";
    return r;
  }
}
