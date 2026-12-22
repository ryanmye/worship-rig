// SURROUND (2.5, D75): the unit behind it (UnitSlot::Surround). It has no sound of its own: it knows the mode, a
// plugin's spots (its named places round the listener) and the pairs, a pair being one spot as one instrument plays it.
// The graph runs it first in a quantum; the instruments and the bed player then place their sound through it
// (RenderContext::field). Absent, or with the mode off, nothing is placed and nothing here costs anything.
#pragma once
#include <cstdint>
#include <memory>

#include "graph/unit.h"
#include "surround/placer.h"
#include "surround/room.h"

namespace rig::surround {

inline constexpr int kSpots = 16;   // a session's
inline constexpr int kPairs = 24;   // (instrument, spot) sounding at once; past it a note joins its instrument's nearest
inline constexpr double kModeSec = 0.1;  // off, headphones, speakers cross in this
inline constexpr const char *kKindSurround = "surround";

enum class Mode : std::uint8_t { Off, Headphones, Speakers };

/** Opcodes (runtime/command.h range table: 0x2300..0x23FF, D75). */
enum class FieldOp : std::uint16_t {
  SetMode = 0x2300,  // aux = Mode
  Spot,              // aux = spot, a = az, b = el, c = dist, d = width, e = seconds: a silent spot jumps
  Table,             // Owned payload TableRef: the head table and the room at another sample rate
};

struct TableRef final : Owned {
  explicit TableRef(double sampleRate) : table(sampleRate), room(sampleRate) {}
  HeadTable table;
  Room room;
};

class Field final : public Unit {
 public:
  Field(double sampleRate, TableRef *table);
  ~Field() override;
  void process(const RenderContext &ctx, UnitIO &io) override;
  void apply(const Command &c) override;
  void setSampleRate(double sr) override { sr_ = sr; }
  Field *asField() override { return this; }
  std::uint32_t liveVoices() const override;

  const Mix &mix() const { return mix_; }
  bool on() const { return mix_.on(); }
  const HeadTable &table() const { return table_->table; }
  /** Counts the tables, so a placer outside (a sound's) knows its filters are old. */
  std::uint32_t tables() const { return tables_; }
  double now() const { return now_; }  // s, of this quantum's first frame

  /** A voice of `owner` starts in `spot`: its pair (it keeps it while it sounds), or -1: none left for this owner. */
  int join(const void *owner, int spot);
  /** This quantum's bus of a pair (cleared at its first use). */
  float *const *bus(int pair);
  /** The owner's pairs, placed, added to `out` (clears it and sets 2 channels at the first). `width`: the place's own
   *  narrowing. False = nothing of this owner is placed. */
  bool render(const void *owner, float width, Bus &out);

  /** What the room gets of a placed sound: the last `render`'s (its spots' distances, by how loud each is), or a sound's
   *  own. Kept by whoever feeds it, so it moves smoothly. */
  struct ToRoom {
    float early = 0, late = 0;
  };
  ToRoom toRoom() const { return toRoom_; }
  ToRoom toRoom(double metres) const;
  /** The room hears `ear` (after its place's fader and EQ), `at` moving to `to`. */
  void feed(const float *const ear[2], ToRoom &at, const ToRoom &to);
  /** Of the placed share of the song's Room and Echo sends: how much goes to the copies round the listener. */
  float aroundSends(bool end) const;
  /** Last in the quantum: the room, with the copies' returns (null: none), added to `out`. */
  void finish(const Bus *reverb, const Bus *delay, Bus &out);

 private:
  struct Pair {
    const void *owner = nullptr;
    int spot = -1;
    bool live = false, used = false;
    int idle = 0;
    std::uint32_t table = 0;
    double loud = 0;  // its energy now
    Placer placer;
    alignas(16) float in[2][kQ];
    float *ch[2] = {in[0], in[1]};
  };
  static constexpr int kIdle = 4;  // quanta after a pair's last voice: its filters' own end

  double sr_, now_ = 0;
  TableRef *table_, *old_[4] = {};
  std::uint32_t tables_ = 1;
  Mode mode_ = Mode::Off;
  float head_ = 0, speak_ = 0;
  Mix mix_;
  ToRoom toRoom_;
  bool roomUsed_ = false;
  Glide spots_[kSpots];
  Pair pairs_[kPairs];
};

}  // namespace rig::surround
