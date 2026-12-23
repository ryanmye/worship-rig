#include "inst/ext_service.h"

#include "bridge/json_out.h"
#include "inst/ext_inst.h"
#include "model/graph_build.h"
#include "model/model.h"
#include "model/song.h"

namespace rig::ext {

ExtService::ExtService(Model &m)
    : m_(m), hub_(std::make_shared<Hub>([this](std::function<void()> fn) {
        if (post_) post_(std::move(fn));
      })) {
  hub_->onChange([this](std::uint32_t id, const std::string *state) { changed(id, state); });
}

ExtService::~ExtService() {
  hub_->detach();
}

void ExtService::setPost(Hub::Post post) {
  post_ = std::move(post);
}

ExtInstrument *ExtService::of(const Unit *u) {
  if (!u) return nullptr;
  if (auto *shell = dynamic_cast<const InstShell *>(u)) u = shell->inner();
  return const_cast<ExtInstrument *>(dynamic_cast<const ExtInstrument *>(u));
}

bool ExtService::loading(const Unit *u) {
  const ExtInstrument *x = of(u);
  return x && x->source() && x->source()->now() == State::Loading;
}

bool ExtService::failed(const Unit *u) {
  const ExtInstrument *x = of(u);
  return x && (!x->source() || x->source()->now() == State::Failed);
}

void ExtService::emit(const Channel &c) {
  const ExtInstrument *x = of(c.shell);
  if (!x) return;
  const rig_ext_source *s = x->source();
  const State st = s ? s->now() : State::Failed;
  JsonOut j;
  j.begin().kv("v", 1).kv("ev", "ext").kv("slot", c.slot).kv("instrument", c.cfg.instId);
  j.kv("source", s ? s->id : 0u);
  j.kv("state", st == State::Ready ? "ready" : st == State::Loading ? "loading" : "failed");
  if (st == State::Failed) j.kv("reason", s ? s->reason.load(std::memory_order_relaxed) : "off");
  if (st == State::Ready) j.kv("ownLatency", s->ownLatency.load(std::memory_order_relaxed));
  j.end();
  m_.emit(j.take());
}

void ExtService::onCommit(const PatchSpec &, double) {
  // which ones play now: another song's windows close (the shell), a place's sentence goes (the page)
  std::string live;
  for (int i = 0; i < kMaxSlots; ++i) {
    const Channel *c = m_.songGraph().liveChannel(i);
    const ExtInstrument *x = c && c->kind == kKindAu ? of(c->shell) : nullptr;
    if (!x) continue;
    emit(*c);
    if (x->source()) live += (live.empty() ? "" : ",") + std::to_string(x->source()->id);
  }
  if (!live.empty() || had_) m_.emit("{\"v\":1,\"ev\":\"ext\",\"live\":[" + live + "]}");
  had_ = !live.empty();
}

void ExtService::changed(std::uint32_t id, const std::string *state) {
  SongGraph &sg = m_.songGraph();
  auto match = [id](const Channel &c) {
    const ExtInstrument *x = c.live && c.kind == kKindAu ? of(c.shell) : nullptr;
    return x && x->source() && x->source()->id == id;
  };
  for (int i = 0; i < kMaxSlots; ++i) {
    const Channel *c = sg.liveChannel(i);
    if (!c || !match(*c)) continue;
    if (!state) return emit(*c);
    // the song's own copy too, so the next prepare of this song finds the plugin as it is
    sg.setInstState(i, *state);
    JsonOut j;
    j.begin().kv("v", 1).kv("ev", "ext").kv("slot", i).kv("instrument", c->cfg.instId).kv("source", id);
    j.kv("song", c->cfg.instSong).kv("saved", *state).end();
    return m_.emit(j.take());
  }
  if (!state) return;
  for (std::size_t k = 0; k < kRetiring; ++k) {  // the song has gone on: its place still wants what changed there
    const Channel &c = sg.retiring(static_cast<int>(k));
    if (!match(c)) continue;
    JsonOut j;
    j.begin().kv("v", 1).kv("ev", "ext").kv("slot", c.slot).kv("instrument", c.cfg.instId).kv("source", id);
    j.kv("song", c.cfg.instSong).kv("saved", *state).end();
    return m_.emit(j.take());
  }
}

void ExtService::onRateChanged(double sampleRate) {
  auto tell = [&](const Channel &c) {
    if (!c.live || c.kind != kKindAu) return;
    if (const ExtInstrument *x = of(c.shell); x && x->source()) hub_->rate(x->source()->id, sampleRate);
  };
  for (int i = 0; i < kMaxSlots; ++i) tell(m_.songGraph().channel(i));
  for (std::size_t k = 0; k < kRetiring; ++k) tell(m_.songGraph().retiring(static_cast<int>(k)));
}

void ExtService::onSongState(const SongState &s) {
  hub_->tempo(s.tempo);
}

std::string ExtService::statsFields() {
  std::uint32_t n = 0, late = 0, latency = 0;
  for (int i = 0; i < kMaxSlots; ++i) {
    const Channel *c = m_.songGraph().liveChannel(i);
    const ExtInstrument *x = c && c->kind == kKindAu ? of(c->shell) : nullptr;
    if (!x || !x->source()) continue;
    ++n;
    late += x->source()->late.load(std::memory_order_relaxed);
    latency = std::max(latency, x->source()->latency.load(std::memory_order_relaxed));
  }
  if (!n) return {};  // a song without one: the stats are 2.6's
  return "\"ext\":" + std::to_string(n) + ",\"extLate\":" + std::to_string(late) + ",\"extLatency\":" +
         std::to_string(latency);
}

}  // namespace rig::ext
