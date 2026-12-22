// STEMS (2.6, D78): a take with each part in its own file. One folder per take: `Mix.wav` (the recording as it is without
// parts: 16-bit, the master output), one 32-bit float WAV for every slot that sounded, the drone, `Effects`, `Plugin
// sounds` and `Click` (graph/parts_tap.h says what each one is), and `What played.txt`.
//
// One ring for all of it: a quantum goes in whole (the mix and every part that isn't silent) or not at all, so the files
// cannot drift apart even when the disk falls behind. A file is made when its part first sounds, and silence is left as a
// hole in the file, so a part that comes in late starts at the same first frame and costs nothing until then. The writer
// thread does all file work, the last bytes and the names included: `rec stop` answers at once and `rec {stopped}`
// follows when the files are closed (a slow disk must not hold up the notes, which share the control thread).
#pragma once
#include <array>
#include <atomic>
#include <cstdint>
#include <cstdio>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

#include "graph/parts_tap.h"

namespace rig::rec {

/** Audio thread -> writer. Records: [parts mask, own mask, mix L R, then L R of each part in the mask], in floats. */
struct PartsRing {
  static constexpr std::size_t kFloats = std::size_t{1} << 23;  // 32 MB: 3.9 s with all 21 files, 13 s with six
  static constexpr std::size_t kBus = 2 * kQ, kHead = 2;
  PartsRing() : buf(kFloats, 0.0f) {}
  std::vector<float> buf;  // touched here, on the control thread, so the audio thread meets no new pages
  std::atomic<std::uint64_t> head{0}, tail{0};  // floats
  std::atomic<std::uint64_t> quanta{0};         // quanta put in
  std::atomic<std::uint64_t> dropped{0};        // frames lost to a full ring, in every file alike

  /** Audio thread. False = full (nothing written). */
  bool push(const Bus &mix, const Bus *parts, std::uint32_t mask, std::uint32_t own);
  /** Writer. False = empty. `at` = the offset of the record's first float; next() moves on. */
  bool peek(std::uint32_t &mask, std::uint32_t &own);
  void read(std::size_t offset, float *to, std::size_t n) const;
  void next(std::uint32_t mask);

 private:
  void put(std::uint64_t at, const float *x, std::size_t n);
};

/** A stereo WAV that can have holes: what is never written reads as silence. No buffer of its own. */
class PartFile {
 public:
  enum class Format { Pcm16, Pcm24, Float32 };
  ~PartFile() { close(); }
  bool open(const std::string &path, double sampleRate, Format f);
  bool isOpen() const { return f_ != nullptr; }
  /** Write `frames` interleaved frames at frame `at` (>= everything written so far). */
  bool write(std::uint64_t at, const float *interleaved, std::size_t frames);
  /** Make the file say, and be, `frames` long. */
  bool finishAt(std::uint64_t frames);
  void close();
  const std::string &path() const { return path_; }
  void renamed(std::string p) { path_ = std::move(p); }
  std::uint64_t bytes(std::uint64_t frames) const { return headerBytes() + frames * frameBytes(); }
  /** The header for `frames` frames; float files turn into RF64 past 4 GB (EBU Tech 3306), 16-bit ones as before. */
  std::string header(std::uint64_t frames) const;

 private:
  std::uint64_t frameBytes() const { return fmt_ == Format::Float32 ? 8 : fmt_ == Format::Pcm24 ? 6 : 4; }
  std::uint64_t headerBytes() const { return fmt_ == Format::Float32 ? 94 : 44; }
  std::FILE *f_ = nullptr;
  Format fmt_ = Format::Pcm16;
  double sr_ = 48000;
  std::string path_, conv_;
};

/** What the page says is set up: names for files and for `What played.txt`. Empty = nothing there. */
struct TakeNames {
  struct Slot {
    std::string part, name;
    bool operator==(const Slot &) const = default;
  };
  std::string song;
  std::array<Slot, kChannels> slots;
  bool operator==(const TakeNames &) const = default;
};

/** A file name out of words a person wrote: no separators, no control characters, no leading dot, at most 60 bytes. */
std::string fileWords(const std::string &s);

class PartsTake {
 public:
  static constexpr std::uint64_t kKeepFree = std::uint64_t{300} << 20;  // the take ends before the disk is full
  struct Result {
    std::string folder;
    std::uint64_t frames = 0, bytes = 0, dropped = 0;
    int files = 0;
    std::string error;  // empty = fine
  };

  /** `folder` exists and is empty. False with `err` when Mix.wav can't be made. */
  bool open(const std::string &folder, const std::string &label, double sampleRate, PartFile::Format mix,
            TakeNames names, PartsRing *ring, std::string *err);
  ~PartsTake();

  /** Control thread. */
  void setNames(TakeNames names);
  void run();                                                         // realtime: the writer thread
  void drain();                                                       // offline: inline
  void close(const std::atomic<std::uint64_t> &rendered);             // realtime: finish on the writer thread
  void finish();                                                      // the last bytes, the lengths, the names (inline)
  bool closing() const { return closing_.load(std::memory_order_acquire); }
  bool done() const { return done_.load(std::memory_order_acquire); }
  /** Null while all is well, else why the take must end (writer: a write failed, or the disk is nearly full). */
  const char *trouble() const { return trouble_.load(std::memory_order_acquire); }
  std::uint64_t framesIn() const { return ring_->quanta.load(std::memory_order_acquire) * kQ; }
  const Result &result() const { return result_; }
  const std::string &folder() const { return folder_; }
  double sampleRate() const { return sr_; }
  /** Bytes the disk of `folder` has left. */
  static std::uint64_t freeBytes(const std::string &folder);
  /** Tests: bytes the disk has left, instead of asking it. */
  static std::atomic<std::int64_t> freeForTest;

 private:
  static constexpr std::size_t kBatch = 64;  // quanta written at a time
  struct Entry {
    std::uint64_t frame = 0;
    TakeNames names;
  };
  struct Track {
    PartFile file;
    std::vector<float> batch;
    bool sounds = false;                  // in this batch
    std::vector<std::string> played;      // instruments heard, in order
    std::vector<std::uint64_t> heard;     // frames of each
  };
  void loop();
  std::size_t writeBatch();
  void refresh();
  void rename();
  void writeSongs(std::uint64_t frames);
  std::string trackName(unsigned t, bool started) const;
  const TakeNames &namesAt(std::uint64_t frame);
  void hear(unsigned t, const TakeNames &n);

  std::string folder_, label_;
  double sr_ = 48000;
  PartsRing *ring_ = nullptr;
  PartFile mix_;
  std::vector<float> mixBatch_;
  std::array<Track, kPartTracks> tracks_;
  std::uint64_t frames_ = 0;  // in every file
  std::mutex mu_;             // names_ (control thread writes, writer reads)
  std::vector<Entry> names_;
  std::vector<Entry> songs_;  // the writer's copy
  std::size_t nameAt_ = 0;
  std::thread thread_;
  std::atomic<bool> closing_{false}, done_{false}, stop_{false};
  std::atomic<const char *> trouble_{nullptr};
  const std::atomic<std::uint64_t> *rendered_ = nullptr;
  std::uint64_t renderedAtClose_ = 0;
  Result result_;
};

}  // namespace rig::rec
