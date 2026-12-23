// AUHOST (D90): the "ext" service (control thread): owns the hub the shell installs its host in, tells the page how each
// place's external instrument is doing (`ext` event), puts settings changed in a plugin's window into the song, and
// says when a switch may commit (every external instrument plays, failed, or had kLoadWait).
#pragma once
#include <memory>
#include <string>

#include "inst/ext_source.h"
#include "model/services.h"

namespace rig {
class Unit;
struct Channel;
}

namespace rig::ext {

class ExtInstrument;

class ExtService final : public Service {
 public:
  static constexpr const char *kName = "ext";
  static constexpr double kLoadWait = 6;  // s a song switch waits for its plugins

  explicit ExtService(Model &m);
  ~ExtService() override;

  Hub &hub() { return *hub_; }
  const std::shared_ptr<Hub> &hubPtr() const { return hub_; }
  /** The engine's way onto the control thread; called once, before any host is installed. */
  void setPost(Hub::Post post);

  void onCommit(const PatchSpec &patch, double when) override;
  void onRateChanged(double sampleRate) override;
  void onSongState(const SongState &s) override;
  std::string statsFields() override;

  /** The external instrument in a built unit (an InstShell or the unit itself), or null. */
  static ExtInstrument *of(const Unit *u);
  /** Still loading: a switch to it waits. */
  static bool loading(const Unit *u);
  static bool failed(const Unit *u);

 private:
  void changed(std::uint32_t id, const std::string *state);
  void emit(const Channel &c);
  bool had_ = false;  // the song before had one
  Model &m_;
  Hub::Post post_;
  std::shared_ptr<Hub> hub_;
};

}  // namespace rig::ext
