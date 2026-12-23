// STEMS (2.6, D78). See rec/parts.h.
#include "rec/parts.h"

#include <algorithm>
#include <bit>
#include <chrono>
#include <cmath>
#include <cstring>
#include <filesystem>

#include "io/files.h"
#include "rec/rec.h"
#if defined(_WIN32)
#include <io.h>
#else
#include <unistd.h>
#endif

namespace rig::rec {
namespace {

namespace fs = std::filesystem;

/** A part's file is made once it is louder than this (-120 dB). */
constexpr float kSounds = 1e-6f;
/** What is set up in a slot counts as played after this long, so a sound that only passed by isn't named. */
constexpr double kHeardSeconds = 0.1;
/** ... and a song in the folder's name or the list after this long. */
constexpr double kSongSeconds = 2.0;

void le(std::string &s, std::uint64_t v, int bytes) {
  for (int i = 0; i < bytes; ++i) s += static_cast<char>((v >> (8 * i)) & 0xffu);
}

bool seekTo(std::FILE *f, std::uint64_t at) {
#if defined(_WIN32)
  return _fseeki64(f, static_cast<long long>(at), SEEK_SET) == 0;
#else
  return fseeko(f, static_cast<off_t>(at), SEEK_SET) == 0;
#endif
}

bool setLength(std::FILE *f, std::uint64_t bytes) {
#if defined(_WIN32)
  return _chsize_s(_fileno(f), static_cast<long long>(bytes)) == 0;
#else
  return ftruncate(fileno(f), static_cast<off_t>(bytes)) == 0;
#endif
}

std::string clock(double seconds) {
  const long t = std::lround(std::floor(seconds));
  char b[32];
  if (t >= 3600) std::snprintf(b, sizeof b, "%ld:%02ld:%02ld", t / 3600, t / 60 % 60, t % 60);
  else std::snprintf(b, sizeof b, "%ld:%02ld", t / 60, t % 60);
  return b;
}

std::string defaultPart(unsigned t) {
  switch (t) {
    case kPartDrone: return "Drone";
    case kPartEffects: return "Effects";
    case kPartSounds: return "Plugin sounds";
    case kPartClick: return "Click";
    default: return "Sound " + std::to_string(t + 1);
  }
}

}  // namespace

std::string fileWords(const std::string &s) {
  std::string out;
  for (char c : s) {
    const bool bad = c == '/' || c == '\\' || c == ':' || c == '*' || c == '?' || c == '"' || c == '<' || c == '>' ||
                     c == '|' || static_cast<unsigned char>(c) < 0x20 || c == 0x7f;
    const char d = bad ? ' ' : c;
    if (d == ' ' && (out.empty() || out.back() == ' ')) continue;
    out += d;
  }
  while (!out.empty() && (out.front() == '.' || out.front() == ' ')) out.erase(out.begin());
  if (out.size() > 60) {
    std::size_t n = 60;
    while (n > 0 && (static_cast<unsigned char>(out[n]) & 0xc0) == 0x80) --n;  // never half a letter
    out.resize(n);
  }
  while (!out.empty() && (out.back() == '.' || out.back() == ' ')) out.pop_back();
  return out;
}

// ---- ring ---------------------------------------------------------------------------------------------------------

void PartsRing::put(std::uint64_t at, const float *x, std::size_t n) {
  const std::size_t i = static_cast<std::size_t>(at & (kFloats - 1)), a = std::min(n, kFloats - i);
  std::memcpy(buf.data() + i, x, a * sizeof(float));
  if (a < n) std::memcpy(buf.data(), x + a, (n - a) * sizeof(float));
}

void PartsRing::read(std::size_t offset, float *to, std::size_t n) const {
  const std::uint64_t at = tail.load(std::memory_order_relaxed) + offset;
  const std::size_t i = static_cast<std::size_t>(at & (kFloats - 1)), a = std::min(n, kFloats - i);
  std::memcpy(to, buf.data() + i, a * sizeof(float));
  if (a < n) std::memcpy(to + a, buf.data(), (n - a) * sizeof(float));
}

bool PartsRing::push(const Bus &mix, const Bus *parts, std::uint32_t mask, std::uint32_t own) {
  const std::size_t need = kHead + kBus * (1u + static_cast<std::size_t>(std::popcount(mask)));
  const std::uint64_t h = head.load(std::memory_order_relaxed);
  if (h - tail.load(std::memory_order_acquire) + need > kFloats) {
    dropped.fetch_add(kQ, std::memory_order_relaxed);
    return false;
  }
  const float masks[kHead] = {std::bit_cast<float>(mask), std::bit_cast<float>(own)};
  put(h, masks, kHead);
  std::uint64_t at = h + kHead;
  const auto bus = [&](const Bus &b) {
    put(at, b.ch[0], kQ);
    put(at + kQ, b.ch[b.channels == 2 ? 1 : 0], kQ);
    at += kBus;
  };
  bus(mix);
  for (unsigned t = 0; t < kPartTracks; ++t)
    if (mask & (1u << t)) bus(parts[t]);
  head.store(at, std::memory_order_release);
  quanta.fetch_add(1, std::memory_order_release);
  return true;
}

bool PartsRing::peek(std::uint32_t &mask, std::uint32_t &own) {
  if (head.load(std::memory_order_acquire) == tail.load(std::memory_order_relaxed)) return false;
  float masks[kHead];
  read(0, masks, kHead);
  mask = std::bit_cast<std::uint32_t>(masks[0]);
  own = std::bit_cast<std::uint32_t>(masks[1]);
  return true;
}

void PartsRing::next(std::uint32_t mask) {
  tail.store(tail.load(std::memory_order_relaxed) + kHead +
                 kBus * (1u + static_cast<std::size_t>(std::popcount(mask))),
             std::memory_order_release);
}

// ---- file ---------------------------------------------------------------------------------------------------------

std::string PartFile::header(std::uint64_t frames) const {
  const std::uint64_t data = frames * frameBytes(), riff = headerBytes() - 8 + data, top = 0xffffffffu;
  const bool fl = fmt_ == Format::Float32, big = fl && riff > top;
  const std::uint32_t rate = static_cast<std::uint32_t>(std::lround(sr_));
  const std::uint32_t frame = static_cast<std::uint32_t>(frameBytes());
  std::string h = big ? "RF64" : "RIFF";
  le(h, big ? top : std::min(riff, top), 4);
  h += "WAVE";
  if (fl) {  // room for the 64-bit sizes a take of more than three hours needs
    h += big ? "ds64" : "JUNK";
    le(h, 28, 4);
    le(h, big ? riff : 0, 8);
    le(h, big ? data : 0, 8);
    le(h, big ? frames : 0, 8);
    le(h, 0, 4);
  }
  h += "fmt ";
  le(h, fl ? 18 : 16, 4);
  le(h, fl ? 3 : 1, 2);
  le(h, 2, 2);
  le(h, rate, 4);
  le(h, rate * frame, 4);
  le(h, frame, 2);
  le(h, frame * 4, 2);  // bits: two channels, eight bits a byte
  if (fl) {
    le(h, 0, 2);
    h += "fact";
    le(h, 4, 4);
    le(h, std::min(frames, top), 4);
  }
  h += "data";
  le(h, big ? top : std::min(data, top - (headerBytes() - 8)), 4);
  return h;
}

bool PartFile::open(const std::string &path, double sampleRate, Format f) {
  close();
  f_ = io::openFile(path, "wb");
  if (!f_) return false;
  std::setvbuf(f_, nullptr, _IONBF, 0);  // whole batches go in, and a full disk is noticed by the write that met it
  fmt_ = f;
  sr_ = sampleRate;
  path_ = path;
  if (finishAt(0)) return true;
  close();
  return false;
}

bool PartFile::write(std::uint64_t at, const float *x, std::size_t frames) {
  if (!f_) return false;
  conv_.resize(frames * static_cast<std::size_t>(frameBytes()));
  char *o = conv_.data();
  for (std::size_t i = 0; i < frames * 2; ++i) {
    std::uint32_t v = 0;
    int n = 4;
    if (fmt_ == Format::Float32) {
      v = std::bit_cast<std::uint32_t>(std::isfinite(x[i]) ? x[i] : 0.0f);
    } else if (fmt_ == Format::Pcm24) {
      v = static_cast<std::uint32_t>(WavStreamWriter::to24(x[i]));
      n = 3;
    } else {
      v = static_cast<std::uint16_t>(WavStreamWriter::to16(x[i]));
      n = 2;
    }
    for (int b = 0; b < n; ++b) *o++ = static_cast<char>((v >> (8 * b)) & 0xffu);
  }
  return seekTo(f_, bytes(at)) && std::fwrite(conv_.data(), 1, conv_.size(), f_) == conv_.size();
}

bool PartFile::finishAt(std::uint64_t frames) {
  if (!f_) return false;
  const std::string h = header(frames);
  return seekTo(f_, 0) && std::fwrite(h.data(), 1, h.size(), f_) == h.size() && std::fflush(f_) == 0 &&
         setLength(f_, bytes(frames));
}

void PartFile::close() {
  if (f_) std::fclose(f_);
  f_ = nullptr;
}

// ---- take ---------------------------------------------------------------------------------------------------------

std::atomic<std::int64_t> PartsTake::freeForTest{-1};

bool PartsTake::open(const std::string &folder, const std::string &label, double sampleRate, PartFile::Format mix,
                     TakeNames names, PartsRing *ring, std::string *err) {
  folder_ = folder;
  label_ = label;
  sr_ = sampleRate;
  ring_ = ring;
  names_.push_back({0, std::move(names)});
  mixBatch_.resize(kBatch * PartsRing::kBus);
  const std::string path = io::fromPath(io::toPath(folder) / "Mix.wav");
  if (mix_.open(path, sampleRate, mix)) return true;
  if (err) *err = "cannot create " + path;
  return false;
}

PartsTake::~PartsTake() {
  stop_.store(true, std::memory_order_release);
  if (thread_.joinable()) thread_.join();
}

void PartsTake::setNames(TakeNames names) {
  const std::uint64_t at = framesIn();
  std::lock_guard<std::mutex> lk(mu_);
  if (names_.back().names == names) return;
  if (names_.back().frame == at) names_.back().names = std::move(names);
  else names_.push_back({at, std::move(names)});
}

const TakeNames &PartsTake::namesAt(std::uint64_t frame) {
  while (nameAt_ + 1 < songs_.size() && songs_[nameAt_ + 1].frame <= frame) ++nameAt_;
  return songs_[nameAt_].names;
}

void PartsTake::hear(unsigned t, const TakeNames &n) {
  const std::string &name = n.slots[t].name;
  if (name.empty()) return;
  Track &tr = tracks_[t];
  std::size_t i = 0;
  while (i < tr.played.size() && tr.played[i] != name) ++i;
  if (i == tr.played.size()) {
    tr.played.push_back(name);
    tr.heard.push_back(0);
  }
  tr.heard[i] += kQ;
}

/** `Keys - Grand Piano`; at the end `Keys - Grand Piano + 2 more` when others were heard there too. */
std::string PartsTake::trackName(unsigned t, bool started) const {
  std::string part = defaultPart(t), name;
  if (t >= kChannels) return part;
  std::size_t more = 0;
  if (started) {
    const TakeNames::Slot &s = songs_[nameAt_].names.slots[t];
    if (!s.part.empty()) part = s.part;
    name = s.name;
  } else {
    for (const Entry &e : songs_)
      if (!e.names.slots[t].part.empty()) {
        part = e.names.slots[t].part;
        break;
      }
    for (std::size_t i = 0; i < tracks_[t].played.size(); ++i) {
      if (static_cast<double>(tracks_[t].heard[i]) < kHeardSeconds * sr_) continue;
      if (name.empty()) name = tracks_[t].played[i];
      else ++more;
    }
    if (name.empty()) return {};  // nothing better than the name it has
  }
  part = fileWords(part);
  name = fileWords(name);
  std::string out = part.empty() ? defaultPart(t) : part;
  if (!name.empty()) out += " - " + name;
  if (more) out += " + " + std::to_string(more) + " more";
  return out;
}

/** Up to kBatch quanta from the ring to the files. @returns how many */
std::size_t PartsTake::writeBatch() {
  {
    std::lock_guard<std::mutex> lk(mu_);
    std::size_t i = songs_.empty() ? 0 : songs_.size() - 1;  // the newest one we have may have been replaced since
    songs_.resize(names_.size());
    for (; i < names_.size(); ++i) songs_[i] = names_[i];
  }
  float planar[PartsRing::kBus];
  const auto interleave = [&](std::vector<float> &to, std::size_t q) {
    float *o = to.data() + q * PartsRing::kBus;
    for (std::size_t i = 0; i < kQ; ++i) {
      o[2 * i] = planar[i];
      o[2 * i + 1] = planar[kQ + i];
    }
  };
  for (Track &t : tracks_) t.sounds = false;
  const bool bad = trouble() != nullptr;
  std::size_t n = 0;
  std::uint32_t mask = 0, own = 0;
  while (n < kBatch && ring_->peek(mask, own)) {
    if (!bad) {
      ring_->read(PartsRing::kHead, planar, PartsRing::kBus);
      interleave(mixBatch_, n);
      const TakeNames &names = namesAt(frames_ + n * kQ);
      std::size_t at = PartsRing::kHead + PartsRing::kBus;
      for (unsigned k = 0; k < kPartTracks; ++k) {
        if (!(mask & (1u << k))) continue;
        Track &t = tracks_[k];
        if (!t.sounds) t.batch.assign(kBatch * PartsRing::kBus, 0.0f);
        t.sounds = true;
        ring_->read(at, planar, PartsRing::kBus);
        interleave(t.batch, n);
        at += PartsRing::kBus;
        if (k < kChannels && (own & (1u << k))) hear(k, names);
      }
    }
    ring_->next(mask);
    ++n;
  }
  if (!n || bad) return n;  // bad: the take is over: only make room
  bool ok = mix_.write(frames_, mixBatch_.data(), n * kQ);
  for (unsigned k = 0; k < kPartTracks && ok; ++k) {
    Track &t = tracks_[k];
    if (!t.sounds) continue;
    if (!t.file.isOpen()) {
      float peak = 0;
      for (float x : t.batch) peak = std::max(peak, std::fabs(x));
      if (!(peak > kSounds)) continue;
      std::error_code ec;
      const std::string name = trackName(k, true);
      fs::path path = io::toPath(folder_) / io::toPath(name + ".wav");
      for (int i = 2; i < 100 && fs::exists(path, ec); ++i)
        path = io::toPath(folder_) / io::toPath(name + " (" + std::to_string(i) + ").wav");
      ok = t.file.open(io::fromPath(path), sr_, PartFile::Format::Float32);
    }
    ok = ok && t.file.write(frames_, t.batch.data(), n * kQ);
  }
  if (ok) frames_ += n * kQ;  // a batch counts once it is in every file
  else trouble_.store("The disk is full or went away.", std::memory_order_release);
  return n;
}

std::uint64_t PartsTake::freeBytes(const std::string &folder) {
  if (const std::int64_t t = freeForTest.load(std::memory_order_relaxed); t >= 0) return static_cast<std::uint64_t>(t);
  std::error_code ec;
  const fs::space_info s = fs::space(io::toPath(folder), ec);
  return ec ? ~std::uint64_t{0} : s.available;  // a disk that can't say: the writes will
}

/** Once a second: every file says and is the length so far, so a crash leaves a folder of files that line up. */
void PartsTake::refresh() {
  if (trouble()) return;
  bool ok = mix_.finishAt(frames_);
  for (Track &t : tracks_)
    if (t.file.isOpen()) ok = t.file.finishAt(frames_) && ok;
  if (!ok) {
    trouble_.store("The disk is full or went away.", std::memory_order_release);
    return;
  }
  if (freeBytes(folder_) < kKeepFree)
    trouble_.store("The disk is nearly full.", std::memory_order_release);
}

void PartsTake::drain() {
  while (writeBatch() > 0) {
  }
}

void PartsTake::run() {
  thread_ = std::thread([this] { loop(); });
}

void PartsTake::loop() {
  auto last = std::chrono::steady_clock::now();
  while (!stop_.load(std::memory_order_acquire) && !closing()) {
    const std::size_t n = writeBatch();
    const auto now = std::chrono::steady_clock::now();
    if (now - last >= std::chrono::seconds(1)) {
      refresh();
      last = now;
    }
    if (n < kBatch) std::this_thread::sleep_for(std::chrono::milliseconds(50));  // fewer, larger writes
  }
  // let a quantum that began before the take was closed put its frames in (or give up after 50 ms: audio stopped)
  if (rendered_)
    for (int i = 0; i < 50 && rendered_->load(std::memory_order_acquire) < renderedAtClose_ + 2; ++i)
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
  finish();
  done_.store(true, std::memory_order_release);
}

void PartsTake::close(const std::atomic<std::uint64_t> &rendered) {
  if (closing()) return;
  rendered_ = &rendered;
  renderedAtClose_ = rendered.load(std::memory_order_acquire);
  closing_.store(true, std::memory_order_release);
}

void PartsTake::finish() {
  drain();
  // every file ends at the same frame; after trouble that is the last one that is in all of them
  bool ok = mix_.finishAt(frames_);
  result_.bytes = mix_.bytes(frames_);
  result_.files = 1;
  for (Track &t : tracks_) {
    if (!t.file.isOpen()) continue;
    ok = t.file.finishAt(frames_) && ok;
    result_.bytes += t.file.bytes(frames_);
    ++result_.files;
    t.file.close();
  }
  mix_.close();
  writeSongs(frames_);
  rename();
  result_.folder = folder_;
  result_.frames = frames_;
  result_.dropped = ring_->dropped.load(std::memory_order_relaxed);
  if (const char *t = trouble()) result_.error = t;
  else if (!ok) result_.error = "The disk is full or went away.";
}

/** The names now that the take is known: every instrument a slot played, and the songs in the folder's name. */
void PartsTake::rename() {
  std::error_code ec;
  for (unsigned k = 0; k < kChannels; ++k) {
    PartFile &f = tracks_[k].file;
    if (f.path().empty()) continue;
    const std::string want = trackName(k, false);
    if (want.empty()) continue;
    const fs::path to = io::toPath(folder_) / io::toPath(want + ".wav");
    if (io::fromPath(to) == f.path() || fs::exists(to, ec)) continue;
    fs::rename(io::toPath(f.path()), to, ec);
    if (!ec) f.renamed(io::fromPath(to));
  }
  if (label_.empty()) return;  // a name the caller chose stays
  std::vector<std::string> songs;
  for (std::size_t i = 0; i < songs_.size(); ++i) {
    const std::uint64_t to = i + 1 < songs_.size() ? songs_[i + 1].frame : frames_;
    const double len = to > songs_[i].frame ? static_cast<double>(to - songs_[i].frame) / sr_ : 0;
    const std::string s = fileWords(songs_[i].names.song);
    if (s.empty() || (len < kSongSeconds && songs_.size() > 1)) continue;
    if (std::find(songs.begin(), songs.end(), s) == songs.end()) songs.push_back(s);
  }
  if (songs.empty()) return;
  std::string name = label_ + " " + songs[0];
  if (songs.size() > 1) name += " + " + std::to_string(songs.size() - 1) + " more";
  const fs::path dir = io::toPath(folder_).parent_path();
  for (int n = 1; n < 100; ++n) {
    const fs::path to = dir / io::toPath(n == 1 ? name : name + " (" + std::to_string(n) + ")");
    if (fs::exists(to, ec)) continue;
    fs::rename(io::toPath(folder_), to, ec);
    if (!ec) folder_ = io::fromPath(to);
    return;
  }
}

void PartsTake::writeSongs(std::uint64_t frames) {
  std::string s;
  for (std::size_t i = 0; i < songs_.size(); ++i) {
    const std::uint64_t to = i + 1 < songs_.size() ? songs_[i + 1].frame : frames;
    const TakeNames &n = songs_[i].names;
    if (to <= songs_[i].frame) continue;
    if (static_cast<double>(to - songs_[i].frame) / sr_ < kSongSeconds && songs_.size() > 1) continue;
    s += clock(static_cast<double>(songs_[i].frame) / sr_) + "  " + (n.song.empty() ? "(no song)" : n.song) + "\n";
    for (unsigned k = 0; k < kChannels; ++k)
      if (!n.slots[k].name.empty())
        s += "      " + (n.slots[k].part.empty() ? defaultPart(k) : n.slots[k].part) + ": " + n.slots[k].name + "\n";
  }
  if (s.empty()) return;
  std::FILE *f = io::openFile(folder_ + "/What played.txt", "wb");
  if (!f) return;
  std::fwrite(s.data(), 1, s.size(), f);
  std::fclose(f);
}

}  // namespace rig::rec
