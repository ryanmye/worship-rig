// SURROUND (2.5, D75): the control side: the mode as asked for and as it plays, the plugin's spots, the unit's life and
// the placed halves of the strips (mix/slot_channel.h StripOp::Placed).
#pragma once
#include <array>
#include <map>
#include <string>

#include "model/services.h"
#include "surround/field.h"

namespace rig {
class Model;
}

namespace rig::surround {

/** `config {surround}`, `play {e:'spot'}`; the notes come through Perform. */
class SurroundServiceImpl final : public SurroundService {
 public:
  explicit SurroundServiceImpl(Model &m) : m_(m) {}

  bool available() const override;
  const char *configure(std::string_view mode) override;
  const char *mode() const override;
  bool spot(int index, const double (&pos)[4], double secs, double when) override;
  void placedNote(std::uint32_t channelId, double when) override;
  void channelGone(std::uint32_t channelId) override { channels_.erase(channelId); }
  void placedSound() override;
  void onSongState(const SongState &) override { update(); }
  void onRateChanged(double sampleRate) override;

 private:
  Mode wanted() const;
  void ensure();
  void update();
  void placedStrip(std::uint32_t channelId, bool &has, double when);

  Model &m_;
  Mode asked_ = Mode::Off, now_ = Mode::Off;
  struct Spot {
    bool set = false;
    Pos pos;
  };
  std::array<Spot, kSpots> spots_;
  /** The channels a plugin's placed note has played on; true = its strip has the placed half. */
  std::map<std::uint32_t, bool> channels_;
  bool sounds_ = false;
};

}  // namespace rig::surround
