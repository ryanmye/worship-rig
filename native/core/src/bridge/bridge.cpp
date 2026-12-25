#include "bridge/bridge.h"

#include <algorithm>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <exception>
#include <stdexcept>
#include <string>

#include "api/engine.h"
#include "api/loudness.h"  // LEVELS (D112)
#include "bridge/json_out.h"
#include "bridge/schema.h"
#include "drone/drone_service.h"  // T16: config {droneFreeze}
#include "midi/midi_service.h"  // MIDIOUT (D103): hostOf
#include "model/param_read.h"  // INTERFACE-CHANGE(CORE2B): get param
#include "model/patch.h"
#include "model/perform.h"  // KBD (D42): NoteFrom
#include "model/song.h"  // CORE3: whenBuilt, prebuild
#include "params/params.h"
#include "samples/cache_service.h"  // CORE2A: preloadAsync, the prepare reply after its samples decoded
#include "yyjson.h"

namespace rig {

struct Req {
  yyjson_val *m = nullptr;
  bool hasId = false;
  std::uint64_t id = 0;
  std::string op;
};

namespace {

// The bridge handling the current message (re-entrant: an offline on_event callback may post again).
thread_local Bridge *g_current = nullptr;
Bridge *bridgeOf(Engine &) {
  return g_current;
}


std::string envelopeHead(const Req &r, bool ok) {
  JsonOut j;
  j.raw("{\"v\":1,\"re\":").num(static_cast<double>(r.id)).raw(ok ? ",\"ok\":true" : ",\"ok\":false");
  return j.take();
}

void warn(Engine &e, const std::string &msg, const char *code, const std::string &op) {
  JsonOut j;
  j.begin().kv("v", 1).kv("ev", "warn").kv("message", msg);
  if (code) j.kv("code", code);
  if (!op.empty()) j.kv("op", op);
  j.end();
  e.emit(j.take());
}

void ok(Engine &e, const Req &r, const std::string &resultJson) {
  if (!r.hasId) return;
  e.emit(envelopeHead(r, true) + ",\"result\":" + resultJson + "}");
}

void fail(Engine &e, const Req &r, const char *code, const std::string &msg) {
  if (!r.hasId) {
    warn(e, msg, code, r.op);
    return;
  }
  JsonOut j;
  j.raw(",\"error\":").begin().kv("code", code).kv("message", msg).end();
  e.emit(envelopeHead(r, false) + j.take() + "}");
}

/** A service result: "" = unsupported, {"error":{code,message}} = error reply (services' convention, T08), else ok. */
void reply(Engine &e, const Req &r, const std::string &res, const std::string &what) {
  if (res.empty()) return fail(e, r, "unsupported", what + " is not implemented in this build");
  if (res.rfind("{\"error\":", 0) == 0) {
    yyjson_doc *d = yyjson_read(res.data(), res.size(), 0);
    yyjson_val *er = d ? yyjson_obj_get(yyjson_doc_get_root(d), "error") : nullptr;
    yyjson_val *c = er ? yyjson_obj_get(er, "code") : nullptr;
    yyjson_val *m = er ? yyjson_obj_get(er, "message") : nullptr;
    const std::string code = c && yyjson_is_str(c) ? yyjson_get_str(c) : "internal";
    const std::string msg = m && yyjson_is_str(m) ? yyjson_get_str(m) : what + " failed";
    if (d) yyjson_doc_free(d);
    return fail(e, r, code.c_str(), msg);
  }
  ok(e, r, res);
}

double getNum(yyjson_val *o, const char *k, double dflt) {
  yyjson_val *v = yyjson_obj_get(o, k);
  return v && yyjson_is_num(v) ? yyjson_get_num(v) : dflt;
}
const char *getStr(yyjson_val *o, const char *k) {
  yyjson_val *v = yyjson_obj_get(o, k);
  return v && yyjson_is_str(v) ? yyjson_get_str(v) : nullptr;
}
/** `when`: absent / null / non-numeric = now (-1). */
double getWhen(yyjson_val *o) {
  return getNum(o, "when", -1.0);
}

void opHello(Engine &e, const Req &r) {
  if (getNum(r.m, "protocol", 1) != RIG_BRIDGE_PROTOCOL) {
    fail(e, r, "protocol", "unsupported protocol version");
    return;
  }
  JsonOut j;
  // T00c: minor 1 = D1-D3 (config.polyphony, audio.bufferFrames, 16 slots), each with a capability string.
  // INTERFACE-CHANGE(D4): minor 2 = config.voiceLimit (contract README rule; D4 review R4, wave-2 integrator)
  // INTERFACE-CHANGE(W3B): minor 3 = config.droneFreeze (D5, T16), capability "droneFreeze"
  // INTERFACE-CHANGE(UIB): minor 4 = config.dynamicRange (T12 O1, settings.dynamicRange), capability "dynamicRange"
  // INTERFACE-CHANGE(CORE2B): minor 5 = `get {what:'param', path}` (engine.getParam contracted), capability
  // "getParam"; the tick now fills `pedal` / `held` and `runtime.swelling` (contract 6.5 rows that were unfilled).
  // A minor-5 core also has CORE2A's timing (no shape change, no capability): `cache preload` answered from the
  // control loop, a realtime `prepare` answered once its samples are decoded. CORE3 (no shape change either): the
  // synth / organ units of a realtime `prepare` are built off the control loop (the reply waits for them too), and
  // a pinned `cache preload` also prebuilds its songs' synth / organ units in the background.
  // INTERFACE-CHANGE(KBD, D42): minor 6 = `play {from}` (a note's / pedal's source) and `song {inputs}` (layer
  // keyboard / channel filters), capability "noteSource"
  // INTERFACE-CHANGE(OUT) D42: minor 7 = output pairs (`song {outputs}`, slots[i].output in a patch, `click {output:
  // n}`, channels up to 16), capability "outputs"
  // INTERFACE-CHANGE(PLAYNOTES) D67: minor 8 = `play {from: {slot}}` (a note aimed at one place), capability
  // "noteSlot"
  // INTERFACE-CHANGE(SOUNDS) D71: minor 9 = op `sound` and event `sound` (plugins' recordings), capability "sounds"
  // INTERFACE-CHANGE(ATTACK) D72: minor 10 = `play {fade}` and the row slots.<i>.attack (capability "noteFade"), the
  // rows fx.reverb.lowCut / highCut (capability "roomCut"); D73: `play {e:'level'}` (capability "noteLevel")
  // INTERFACE-CHANGE(SURROUND) D75: minor 11 = `config {surround}`, `play {e:'spot'}`, `spot` on a plugin's note, `pos`
  // on a sound; capability "surround" (not in the iPad profile)
  // INTERFACE-CHANGE(STEMS) D78: minor 12 = `rec {start, parts, names}`, `rec {names}`, `saving` in the stop reply,
  // `files` in the stopped event; capability "recParts"
  // INTERFACE-CHANGE(SHIMMER) D77: minor 12 = the rows fx.reverb.shimmer / shimmerFifth, capability "roomShimmer"
  // INTERFACE-CHANGE(NEXTSONG) D91: minor 13 = `prepare {first, carry, padFade, pads}`, `cache {parts, now}`, `first` in
  // the sampleStatus reply and the `samples` event; capability "firstNotes"
  // INTERFACE-CHANGE(ALIVE) D99: minor 14 = `play {e:'pedal', value}` (the pedal's place), capability "pedalDepth"
  // INTERFACE-CHANGE(ARP) D76: minor 12 = the rows slots.<i>.arp* and slots.<i>.chord*, capability "noteFx"
  // INTERFACE-CHANGE(AFTERGLOW) D97: minor 15 = `room` in `play {e:'level'}`, capability "noteRoom"
  // INTERFACE-CHANGE(OUTCOMP) D101: minor 16 = `config {compOff}`, capability "outputComp"
  // INTERFACE-CHANGE(MIDIOUT) D103: minor 17 = `slots[i].midiOut` in a patch, `song {midiOut}`, `midi {close}`, capability
  // "midiOut" (a host that can send MIDI)
  // INTERFACE-CHANGE(SOUNDFX) D105: minor 18 = the rows slots.<i>.fx*, capability "soundFx" (17 is MIDIOUT's, D103)
  // INTERFACE-CHANGE(SEQ) D106: minor 19 = the rows slots.<i>.steps, arpSwing, keyNote and arp 'steps', capability "steps"
  j.begin().kv("protocol", RIG_BRIDGE_PROTOCOL).kv("minor", 20).kv("engine", rig_version_string());
  j.key("caps").beginArray().elemStr("when").elemStr("testVoice").elemStr("meters").elemStr("rta");
  j.elemStr("polyphony").elemStr("bufferFrames").elemStr("slots16");
  j.elemStr("voiceLimit");  // D4 (additive, minor 2)
  j.elemStr("droneFreeze");  // D5 / T16 (additive, minor 3)
  j.elemStr("dynamicRange");  // T12 O1 / UIB (additive, minor 4)
  j.elemStr("getParam");  // INTERFACE-CHANGE(CORE2B) (additive, minor 5)
  j.elemStr("noteSource");  // INTERFACE-CHANGE(KBD, D42) (additive, minor 6)
  j.elemStr("outputs");     // INTERFACE-CHANGE(OUT) D42 (additive, minor 7)
  j.elemStr("pedalDepth");  // INTERFACE-CHANGE(ALIVE) D99
  j.elemStr("outputComp");  // INTERFACE-CHANGE(OUTCOMP) D101 (additive, minor 16)
  j.elemStr("soundFx");     // INTERFACE-CHANGE(SOUNDFX) D105 (additive, minor 18)
  j.elemStr("loudness");    // INTERFACE-CHANGE(LEVELS) D112 (additive, minor 20): op `loudness`
  j.elemStr("noteSlot");    // INTERFACE-CHANGE(PLAYNOTES) D67 (additive, minor 8)
  if (e.model().service(SoundService::kName)) j.elemStr("sounds");  // INTERFACE-CHANGE(SOUNDS) D71 (minor 9)
  j.elemStr("noteFade").elemStr("roomCut").elemStr("noteLevel");  // INTERFACE-CHANGE(ATTACK) D72 (additive, minor 10)
  if (const auto *s = e.model().service<SurroundService>(); s && s->available()) j.elemStr("surround");  // D75 (minor 11)
  j.elemStr("noteRoom");  // INTERFACE-CHANGE(AFTERGLOW) D97 (additive, minor 15)
  j.elemStr("noteFx");  // INTERFACE-CHANGE(ARP) D76 (additive, minor 12)
  j.elemStr("steps");  // INTERFACE-CHANGE(SEQ) D106 (additive, minor 19)
  // INTERFACE-CHANGE(AUHOST) D90: minor 13 = instruments of type 'au' in a patch and the event `ext`, capability "ext"
  if (e.model().service("ext")) j.elemStr("ext");
  j.elemStr("firstNotes");  // INTERFACE-CHANGE(NEXTSONG) D91 (additive, minor 13)
  j.elemStr("roomShimmer");  // INTERFACE-CHANGE(SHIMMER) D77 (additive, minor 12)
  if (const rig_host *h = midi::hostOf(e.model()); h && h->midi_send) j.elemStr("midiOut");  // MIDIOUT (minor 17)
  if (e.model().service(RecService::kName)) j.elemStr("rec").elemStr("recParts");
  j.endArray();
  j.kv("sampleRate", e.sampleRate()).kv("seed", e.seed()).end();
  ok(e, r, j.take());
}

void opAudio(Engine &e, Bridge &b, const Req &r) {
  const std::string a = getStr(r.m, "action");
  if (a == "sleep" || a == "wake") {
    const double ramp = getNum(r.m, "ramp", -1.0);
    const bool done = a == "sleep" ? e.sleepAudio(ramp) : e.wakeAudio(ramp);
    return ok(e, r, done ? "{\"done\":true}" : "{\"done\":false}");
  }
  const char *dev = getStr(r.m, "deviceId");
  yyjson_val *lat = yyjson_obj_get(r.m, "latency");  // 'interactive' | seconds (0 = interactive)
  const double latency = lat && yyjson_is_num(lat) ? yyjson_get_num(lat) : 0.0;
  // T00c D2: host buffer size (validated 64|128|256|512 by the schema; absent = keep the last request)
  const auto frames = static_cast<std::uint32_t>(getNum(r.m, "bufferFrames", 0));
  if (const char *err = e.requestAudio(a, dev ? dev : "", latency, frames); *err)
    return fail(e, r, err, std::string("audio ") + a + ": " +
                               (std::strcmp(err, "busy") == 0 ? "a device start is still pending"
                                                              : "the host has no audio output"));
  if (a == "restart") b.restartFloor_ = b.maxToken_;  // in-flight prepares die with the old context
  ok(e, r, e.stateFieldsJson(e.deviceState()));
}

void opPrepare(Engine &e, const Req &r) {
  PatchSpec p;
  std::string err;
  if (!parsePatch(yyjson_obj_get(r.m, "patch"), p, &err)) return fail(e, r, "bad-request", "prepare: " + err);
  // CORE2A (PARITY UI row 1): audio.js prepare resolves once the new song's samples are decoded, while the old song
  // plays on, and the controller commits only then. The reply therefore waits until none of the samples the new
  // sampler units requested is still decoding (the control loop keeps running: the reply goes out from its pump()).
  // A newer prepare supersedes: replies still waiting are sent at once (their tokens can no longer commit).
  // Offline (inline decodes) nothing is in flight and the reply goes out here, as before.
  // CORE3 (CORE2A O2): the same holds for the synth / organ units the plan builds off the control thread: the reply
  // waits until both the samples are decoded and those units are built (audio.js prepare builds them before it
  // resolves), and the control loop keeps handling input, scenes and ticks meanwhile.
  Bridge *b = bridgeOf(e);
  auto *cs = dynamic_cast<samples::CacheServiceImpl *>(e.model().service<CacheService>());
  // O-AW-4: the prepare's samplers get a `load {phase:'samples'}` once their decodes settle (with or without an id)
  std::vector<std::string> ids = cs ? cs->samplerIds({p}) : std::vector<std::string>();
  std::vector<std::string> keys = cs && (r.hasId || !ids.empty()) ? cs->samplerLoadKeys(p) : std::vector<std::string>();
  // NEXTSONG (D91): `first` = answered when the first notes are decoded; the others join the playing song
  const bool firstOnly = cs && e.realtime() && yyjson_is_true(yyjson_obj_get(r.m, "first"));
  const std::vector<std::string> firsts = firstOnly ? cs->firstLoadKeys(p) : std::vector<std::string>();
  SwitchOptions o;
  o.carry = yyjson_is_true(yyjson_obj_get(r.m, "carry"));
  o.padFade = std::clamp(getNum(r.m, "padFade", 0.0), 0.0, 30.0);
  if (yyjson_val *pads = yyjson_obj_get(r.m, "pads"); pads && yyjson_is_arr(pads)) {
    std::size_t i, n;
    yyjson_val *v;
    yyjson_arr_foreach(pads, i, n, v)
      if (yyjson_is_int(v) && yyjson_get_int(v) >= 0 && yyjson_get_int(v) < kMaxSlots) o.pads |= 1u << yyjson_get_int(v);
  }
  const std::uint32_t token = e.model().prepare(std::move(p), o);
  if (b) b->maxToken_ = std::max(b->maxToken_, token);
  // registered before the reply's waiter on the same keys, so the event goes out first (the shim then knows these
  // samplers and asks no `get sampleStatus` after the reply); warm samples: at once, here
  if (!ids.empty() && !firsts.empty()) cs->whenSettled(firsts, [cs, ids] { cs->emitSamples(ids); });
  if (!ids.empty()) cs->whenSettled(keys, [cs, ids = std::move(ids)] { cs->emitSamples(ids); });
  JsonOut j;
  j.begin().kv("token", token).end();
  SongGraph &sg = e.model().songGraph();
  // superseded: replies still waiting go out now, also when this prepare has no id (CORE3 finish pass: the plan's
  // whenBuilt callback died with the superseded plan, so a reply still waiting would never have been sent)
  if (b) {
    for (auto &w : b->pendingPrepares_) {
      if (w->sent) continue;
      w->sent = true;
      e.emit(std::move(w->text));
    }
    b->pendingPrepares_.clear();
  }
  if (!b || !r.hasId || (!cs && sg.planBuilt())) return ok(e, r, j.take());
  auto w = std::make_shared<Bridge::PendingReply>();
  w->text = envelopeHead(r, true) + ",\"result\":" + j.take() + "}";
  w->waits = cs ? 2 : 1;
  b->pendingPrepares_.push_back(w);
  auto done = [&e, w] {
    if (w->sent || --w->waits > 0) return;
    w->sent = true;
    e.emit(std::move(w->text));
  };
  if (cs) cs->whenSettled(firstOnly ? firsts : keys, done);
  sg.whenBuilt(token, done);
}

void opCommit(Engine &e, const Req &r) {
  yyjson_val *t = yyjson_obj_get(r.m, "token");
  if (!t || !yyjson_is_num(t)) return fail(e, r, "bad-request", "commit: token required");
  const double tv = yyjson_get_num(t);
  const std::uint32_t token = tv >= 1 && tv <= 4294967295.0 ? static_cast<std::uint32_t>(tv) : 0;
  Bridge *b = bridgeOf(e);
  if (!token || (b && token > b->maxToken_)) return fail(e, r, "stale-token", "commit: unknown token");
  if (b && token <= b->restartFloor_ && token != b->committedToken_)
    return fail(e, r, "superseded", "commit: token prepared before an audio restart");
  if (!e.model().commit(token, getWhen(r.m)))
    return fail(e, r, "superseded", "commit: token superseded by later prepares");
  if (b) b->committedToken_ = token;
  // INTERFACE-CHANGE(W3A) T00c review O2: rig_meters.slot_count is set by Model::commit (CommandSink::setSlotCount)
  // for every commit, not only this one
  JsonOut j;
  j.begin().kvBool("committed", true).end();
  ok(e, r, j.take());
}

bool setOne(Engine &e, const Req &r, const char *path, yyjson_val *value, double glide, double when, bool single) {
  const SetResult s = e.model().set(path, value, glide, when);
  if (single && s.status == SetResult::Unknown)
    fail(e, r, "unknown-param", s.message);
  else if (single && s.status == SetResult::Bad)
    fail(e, r, "bad-request", s.message);
  return s.status == SetResult::Applied;
}

void opSet(Engine &e, const Req &r) {
  const double when = getWhen(r.m);
  yyjson_val *batch = yyjson_obj_get(r.m, "batch");
  if (batch && yyjson_is_arr(batch)) {
    JsonOut j;
    j.beginArray();
    std::size_t i, n;
    yyjson_val *it;
    yyjson_arr_foreach(batch, i, n, it) {
      bool applied = false;
      if (yyjson_is_arr(it) && yyjson_arr_size(it) >= 2) {
        yyjson_val *p = yyjson_arr_get(it, 0);
        yyjson_val *g = yyjson_arr_size(it) > 2 ? yyjson_arr_get(it, 2) : nullptr;
        if (yyjson_is_str(p))
          applied = setOne(e, r, yyjson_get_str(p), yyjson_arr_get(it, 1),
                           g && yyjson_is_num(g) ? yyjson_get_num(g) : 0.0, when, false);
      }
      j.elemBool(applied);
    }
    j.endArray();
    return ok(e, r, "{\"applied\":" + j.take() + "}");
  }
  const char *path = getStr(r.m, "path");
  yyjson_val *value = yyjson_obj_get(r.m, "value");
  if (!path || !value) return fail(e, r, "bad-request", "set: path and value required");
  const SetResult s = e.model().set(path, value, getNum(r.m, "glide", 0.0), when);
  if (s.status == SetResult::Unknown) return fail(e, r, "unknown-param", s.message);
  if (s.status == SetResult::Bad) return fail(e, r, "bad-request", s.message);
  ok(e, r, s.status == SetResult::Applied ? "{\"applied\":true}" : "{\"applied\":false}");
}

/** INTERFACE-CHANGE(KBD, D42): `play {from: {port, keyboard?, channel?}}` on on / off / pedal. False = absent or
 *  without a port (the source-less call, as before). */
bool getFrom(yyjson_val *o, NoteFrom &f) {
  yyjson_val *v = yyjson_obj_get(o, "from");
  if (!v || !yyjson_is_obj(v)) return false;
  const char *port = getStr(v, "port");
  if (!port || !*port) return false;
  f.port = port;
  const char *kb = getStr(v, "keyboard");
  f.keyboard = kb ? kb : "";
  const double ch = getNum(v, "channel", 0);
  f.channel = ch >= 1 && ch <= 16 && ch == std::floor(ch) ? static_cast<int>(ch) : 0;
  // INTERFACE-CHANGE(PLAYNOTES, D67): `from.slot` aims the note at one place (minor 8, capability "noteSlot")
  const double sl = getNum(v, "slot", -1);
  f.slot = sl >= 0 && sl < kMaxSlots && sl == std::floor(sl) ? static_cast<int>(sl) : -1;
  return true;
}

void opPlay(Engine &e, const Req &r) {
  const char *ev = getStr(r.m, "e");
  if (!ev) return fail(e, r, "bad-request", "play: e required");
  const std::string k = ev;
  const double when = getWhen(r.m);
  bool done = false;
  Model &m = e.model();
  NoteFrom from;
  const bool hasFrom = (k == "on" || k == "off" || k == "pedal") && getFrom(r.m, from);
  if (k == "on") {
    const int n = static_cast<int>(getNum(r.m, "n", 60)), vel = static_cast<int>(getNum(r.m, "vel", 100));
    const double fade = getNum(r.m, "fade", NAN);  // INTERFACE-CHANGE(ATTACK) D72: this note's own fade-in
    const double spot = getNum(r.m, "spot", -1);   // INTERFACE-CHANGE(SURROUND) D75
    from.spot = spot >= 0 && spot < 16 ? static_cast<int>(spot) : -1;
    done = hasFrom ? m.noteOnSrc(from, n, vel, when, yyjson_obj_get(r.m, "touch"), fade)
                   : m.noteOn(n, vel, when, yyjson_obj_get(r.m, "touch"), fade);
  } else if (k == "off") {
    const int n = static_cast<int>(getNum(r.m, "n", 60));
    done = hasFrom ? m.noteOffSrc(from, n, when) : m.noteOff(n, when);
  } else if (k == "panic") {
    m.panic(when);
    done = true;
  } else if (k == "pedal") {  // bool-returning skeletons answer {ok:false} until T14 implements them
    const bool down = yyjson_is_true(yyjson_obj_get(r.m, "down"));
    // INTERFACE-CHANGE(ALIVE) D99: `value` = the pedal's place, 0 .. 1. It goes first, so a lift knows where it stopped
    yyjson_val *const v = yyjson_obj_get(r.m, "value");
    yyjson_val *const v0 = yyjson_obj_get(r.m, "down");
    const bool moves = v0 && !yyjson_is_null(v0);
    if (!moves && !yyjson_is_num(v)) return fail(e, r, "bad-request", "play pedal: 'down' is required");
    if (yyjson_is_num(v)) done = m.perform().pedalDepth(yyjson_get_num(v), when);
    if (moves) done = hasFrom ? m.sustainSrc(from, down, when) : m.sustain(down, when);
  } else if (k == "wheel") {
    const char *src = getStr(r.m, "src");
    done = m.setWheel(src ? src : "mod", getNum(r.m, "value", 0.0), when, getNum(r.m, "glide", 0.0));
  } else if (k == "swell") {
    yyjson_val *s = yyjson_obj_get(r.m, "start");
    done = m.swell(s && yyjson_is_bool(s) ? (yyjson_get_bool(s) ? 1 : 0) : -1, when);
  } else if (k == "bend") {  // T14: contract 1.4 pitchBend / fadeOutAll / noteInput (void: always ok)
    m.pitchBend(getNum(r.m, "x", 0.0), when);
    done = true;
  } else if (k == "fade") {
    m.fadeOutAll(getNum(r.m, "seconds", 6.0), when);
    done = true;
  } else if (k == "level") {  // INTERFACE-CHANGE(ATTACK) D73: a plugin's own notes; without `level` back to 1
    const double sl = getNum(r.m, "slot", -1);
    done = sl < kMaxSlots;  // a place no song has: nothing, not every place
    if (done)
      m.pluginLevel(sl >= 0 ? static_cast<int>(sl) : -1, getNum(r.m, "level", NAN), getNum(r.m, "seconds", 1.0),
                    getNum(r.m, "cut", NAN), when, getNum(r.m, "room", NAN));  // room: AFTERGLOW (D97)
  } else if (k == "spot") {  // INTERFACE-CHANGE(SURROUND) D75: a plugin's place round the listener
    auto *s = m.service<SurroundService>();
    yyjson_val *p = yyjson_obj_get(r.m, "pos");
    const double pos[4] = {getNum(p, "az", 0), getNum(p, "el", NAN), getNum(p, "dist", NAN), getNum(p, "width", NAN)};
    done = s && s->available() && s->spot(static_cast<int>(getNum(r.m, "spot", -1)), pos, getNum(r.m, "seconds", 0), when);
  } else if (k == "input") {
    m.noteInput(when);
    done = true;
  } else {
    return fail(e, r, "bad-request", "play: unknown e '" + k + "'");
  }
  ok(e, r, done ? "{\"ok\":true}" : "{\"ok\":false}");
}

void opGet(Engine &e, const Req &r) {
  const char *what = getStr(r.m, "what");
  if (!what) return fail(e, r, "bad-request", "get: what required");
  const std::string w = what;
  Model &m = e.model();
  std::string res;
  if (w == "state")
    res = m.stateJson();
  else if (w == "stats")
    res = e.statsJson();
  else if (w == "devices")
    res = e.deviceListJson();
  else if (w == "instruments") {
    if (yyjson_is_true(yyjson_obj_get(r.m, "reload"))) m.reloadManifests();
    res = m.listInstruments();
  } else if (w == "sampleStatus")
    res = m.sampleStatus(yyjson_obj_get(r.m, "patches"));
  else if (w == "param") {  // INTERFACE-CHANGE(CORE2B): engine.getParam; {path, value} (value absent = undefined)
    const char *path = getStr(r.m, "path");
    const ParamRead pr = readParam(m, path ? path : "");
    if (!pr.known) return fail(e, r, "unknown-param", std::string("Unknown parameter \"") + (path ? path : "") + "\"");
    JsonOut j;
    j.begin().kv("path", path);
    if (pr.defined) j.kvRaw("value", pr.json);
    res = j.end().take();
  }
  reply(e, r, res, "get " + w);
}

// ---- ops whose bodies live in module services (WAVE0B_REVIEW V1: SETUP_REVIEW 1(f) "bridge op dispatch -> Model
// methods, one per contract member"). An EMPTY Model result or a missing service = reply `unsupported`, so the
// golden runner keeps reporting what is not implemented. T08 owns this file and refines it.

/** Reply `unsupported` unless the named service is registered. */
bool needService(Engine &e, const Req &r, const char *name) {
  if (e.model().service(name)) return true;
  fail(e, r, "unsupported", "op '" + r.op + "': no '" + std::string(name) + "' module in this build");
  return false;
}

void opSong(Engine &e, const Req &r) {  // contract order: transpose, routing, tempo, timeSig, key
  Model &m = e.model();
  const double when = getWhen(r.m);
  if (yyjson_val *v = yyjson_obj_get(r.m, "transpose"); v && yyjson_is_num(v))
    m.setTranspose(static_cast<int>(std::lround(yyjson_get_num(v))));
  if (yyjson_val *v = yyjson_obj_get(r.m, "routing"); v && yyjson_is_obj(v)) m.setRouting(v, when);
  if (yyjson_val *v = yyjson_obj_get(r.m, "tempo")) {
    if (yyjson_is_null(v))
      m.setTempo(0);
    else if (yyjson_is_num(v))
      m.setTempo(yyjson_get_num(v));
  }
  if (const char *sig = getStr(r.m, "timeSig")) m.setTimeSig(sig, yyjson_is_true(yyjson_obj_get(r.m, "newBar")));
  if (yyjson_val *k = yyjson_obj_get(r.m, "key"); k && yyjson_is_obj(k))
    m.setKeyContext(static_cast<int>(getNum(k, "pc", 0)), yyjson_is_true(yyjson_obj_get(k, "minor")));
  // INTERFACE-CHANGE(KBD, D42): engine.setLayerInputs (one entry per slot; null = Any), after the contract's order
  if (yyjson_val *v = yyjson_obj_get(r.m, "inputs"); v && yyjson_is_arr(v)) m.setLayerInputs(v, when);
  // INTERFACE-CHANGE(MIDIOUT) D103: one entry per slot ({port, channel, program, bank, only} | null), the whole list
  if (yyjson_val *v = yyjson_obj_get(r.m, "midiOut"); v && yyjson_is_arr(v)) m.perform().setMidiOuts(v, when);
  // INTERFACE-CHANGE(OUT) D42: {slots: [pair number | null] (index = slot; null / 1 = Main), drone: n | null}; the
  // pair numbers are the song's (1 = Main, 2 = Out 3-4, ...). Absent = unchanged. Reply: the device's pairs.
  if (yyjson_val *o = yyjson_obj_get(r.m, "outputs"); o && yyjson_is_obj(o)) {
    int slots[kMaxSlots];
    int n = 0;
    if (yyjson_val *a = yyjson_obj_get(o, "slots"); a && yyjson_is_arr(a)) {
      std::size_t i, max;
      yyjson_val *v;
      yyjson_arr_foreach(a, i, max, v) {
        if (n >= kMaxSlots) break;
        slots[n++] = outputPairOf(v);
      }
    }
    int drone = -1;
    if (yyjson_val *d = yyjson_obj_get(o, "drone")) drone = outputPairOf(d);
    m.setOutputs(slots, n, drone, when);
    JsonOut j;
    j.begin().kv("pairs", m.devicePairs()).kv("channels", e.outChannels()).end();
    return ok(e, r, j.take());
  }
  ok(e, r, "{}");
}

void opClick(Engine &e, const Req &r) {
  const char *action = getStr(r.m, "action");
  if (!action) return fail(e, r, "bad-request", "click: action required");
  if (!needService(e, r, ClickService::kName)) return;
  Model &m = e.model();
  const std::string a = action;
  const double when = getWhen(r.m);
  std::string res;
  if (a == "start")
    res = m.clickStart(static_cast<int>(getNum(r.m, "countIn", 0)), yyjson_is_true(yyjson_obj_get(r.m, "quietAfter")),
                       when);
  else if (a == "stop")
    res = std::string("{\"wasRunning\":") + (m.clickStop(when) ? "true" : "false") + "}";
  else if (a == "config")
    res = m.setClick(r.m, when);
  else
    return fail(e, r, "bad-request", "click: unknown action " + a);
  reply(e, r, res, "click " + a);
}

void opDrone(Engine &e, const Req &r) {  // contract order: key, files, config
  if (!needService(e, r, DroneService::kName)) return;
  Model &m = e.model();
  const double when = getWhen(r.m);
  JsonOut j;
  j.begin();
  if (yyjson_val *k = yyjson_obj_get(r.m, "key"); k && yyjson_is_obj(k))
    j.kvBool("changed", m.droneSetKey(static_cast<int>(getNum(k, "pc", 0)), yyjson_is_true(yyjson_obj_get(k, "minor")),
                                      getNum(k, "fade", -1.0), when));
  if (yyjson_val *f = yyjson_obj_get(r.m, "files"); f && yyjson_is_arr(f)) {
    const int n = m.droneAttachFiles(f);
    if (n < 0) return fail(e, r, "unsupported", "drone: files not implemented");
    j.kv("files", n);
  }
  if (yyjson_val *c = yyjson_obj_get(r.m, "config"); c && yyjson_is_obj(c)) m.droneConfigure(c, when);
  j.end();
  ok(e, r, j.take());
}

/** CORE3: the songs a pinned `cache preload` names are the ones around the current song (controller.js pinWindow:
 *  current +-1 in the library, +-2 in a large setlist, 'replace'; preloadNeighbors: prev / next of a setlist, 'add').
 *  Their synth / organ units are prebuilt in the background too, so a Next / Prev switch to one builds nothing. Left
 *  out: 'none' (warming a large set's rest: not neighbours) and requests of more than kPrebuildMaxSongs songs (a whole
 *  setlist pinned at once; its neighbours come with the 'add' after each switch). Realtime only (SongGraph). */
constexpr std::size_t kPrebuildMaxSongs = 5;  // LARGE_SET_PIN_RADIUS 2: current +- 2
void prebuildNeighbours(Engine &e, yyjson_val *patches, std::string_view pin) {
  if (!e.realtime() || pin == "none" || !patches || !yyjson_is_arr(patches)) return;
  if (yyjson_arr_size(patches) == 0 || yyjson_arr_size(patches) > kPrebuildMaxSongs) return;
  std::vector<PatchSpec> specs;
  std::size_t i, n;
  yyjson_val *p;
  yyjson_arr_foreach(patches, i, n, p) {
    PatchSpec s;
    if (parsePatch(p, s, nullptr)) specs.push_back(std::move(s));
  }
  e.model().songGraph().prebuild(specs);
}

void opCache(Engine &e, const Req &r) {
  const char *action = getStr(r.m, "action");
  if (!action) return fail(e, r, "bad-request", "cache: action required");
  Model &m = e.model();
  const std::string a = action;
  yyjson_val *patches = yyjson_obj_get(r.m, "patches");
  std::string res;
  if (a == "preload") {
    const char *pin = getStr(r.m, "pin");
    // CORE2A (PARITY UI row 1): answered when its decodes are done, from the control loop's pump() (the frozen
    // Model::preload pumps in a loop until then, which held up every tick and `play` for 0.5-3 s per cold song).
    // Offline the decodes run inline and the reply goes out before this returns, as before.
    prebuildNeighbours(e, patches, pin ? pin : "auto");  // CORE3
    if (auto *cs = dynamic_cast<samples::CacheServiceImpl *>(m.service<CacheService>())) {
      const Req q{nullptr, r.hasId, r.id, r.op};  // r.m dies with this message
      cs->preloadAsync(patches, pin ? pin : "auto", [&e, q](std::string out) { reply(e, q, out, "cache preload"); },
                       yyjson_obj_get(r.m, "parts"), yyjson_is_true(yyjson_obj_get(r.m, "now")));
      return;
    }
    res = m.preload(patches, pin ? pin : "auto");
  } else if (a == "estimate") {
    auto *cs = dynamic_cast<samples::CacheServiceImpl *>(m.service<CacheService>());
    res = cs ? cs->estimate(patches, yyjson_obj_get(r.m, "parts")) : m.estimatePreloadMB(patches);
  } else if (a == "retainReverb") {
    if (!needService(e, r, ReverbService::kName)) return;
    res = std::string("{\"ok\":") + (m.retainReverb(patches) ? "true" : "false") + "}";
  } else {
    return fail(e, r, "bad-request", "cache: unknown action " + a);
  }
  reply(e, r, res, "cache " + a);
}

void opConfig(Engine &e, const Req &r) {
  Model &m = e.model();
  const double when = getWhen(r.m);
  JsonOut j;
  j.begin();
  if (yyjson_val *v = yyjson_obj_get(r.m, "mono"); v && yyjson_is_bool(v)) m.setMono(yyjson_get_bool(v));
  if (yyjson_val *v = yyjson_obj_get(r.m, "lowResource"); v && yyjson_is_bool(v))
    j.kvBool("lowResource", m.setLowResource(yyjson_get_bool(v)));
  if (yyjson_val *a = yyjson_obj_get(r.m, "eqAudition"); a && yyjson_is_obj(a)) {
    const char *mode = getStr(a, "mode");
    j.kvBool("eqAudition", m.eqAudition(static_cast<int>(getNum(a, "slot", -1)), mode ? mode : "off", when));
  }
  if (yyjson_val *v = yyjson_obj_get(r.m, "meters"); v && yyjson_is_obj(v)) m.subscribeMeters(v);
  if (yyjson_val *c = yyjson_obj_get(r.m, "midiClock"); c && yyjson_is_obj(c)) m.setClockPort(getStr(c, "port"));
  if (yyjson_val *v = yyjson_obj_get(r.m, "polyphony"); v && yyjson_is_num(v)) {  // T00c D1 (schema: 32|64|128)
    m.setPolyphony(static_cast<unsigned>(yyjson_get_num(v)));
    j.kv("polyphony", m.polyphony());
  }
  if (yyjson_val *v = yyjson_obj_get(r.m, "voiceLimit"); v && !yyjson_is_null(v)) {  // D4 (schema: auto|128..|0)
    m.setVoiceLimit(yyjson_is_str(v) ? Model::kVoiceLimitAuto : static_cast<int>(yyjson_get_num(v)));
    m.voiceLimitJson(j);
  }
  if (yyjson_val *v = yyjson_obj_get(r.m, "droneFreeze"); v && yyjson_is_bool(v)) {  // D5 (T16): default true
    bool now = false;
    if (drone::setDroneFreeze(m, yyjson_get_bool(v), &now)) j.kvBool("droneFreeze", now);
  }
  // INTERFACE-CHANGE(UIB): settings.dynamicRange (T12 O1; audio.js setDynamicRange): Model clamps to 1..6 (TOUCH D43,
  // was 1..3; rounded to 0.01; non-finite -> 1), stores it for samplers attached later and echoes the range in force
  if (yyjson_val *v = yyjson_obj_get(r.m, "dynamicRange"); v && yyjson_is_num(v))
    j.kv("dynamicRange", m.setDynamicRange(yyjson_get_num(v)));
  // INTERFACE-CHANGE(OUTCOMP) D101: the song pair numbers (2..8) without the song's compressor; the whole list
  if (yyjson_val *a = yyjson_obj_get(r.m, "compOff"); a && yyjson_is_arr(a)) {
    unsigned mask = 0;
    std::size_t i, n;
    yyjson_val *v;
    yyjson_arr_foreach(a, i, n, v)
      if (yyjson_is_num(v) && yyjson_get_num(v) >= 2 && yyjson_get_num(v) <= kOutputPairs)
        mask |= 1u << (static_cast<unsigned>(yyjson_get_num(v)) - 1);
    m.setCompOff(mask);
  }
  // INTERFACE-CHANGE(SURROUND) D75: answers what plays (Mono output turns it off)
  if (yyjson_val *v = yyjson_obj_get(r.m, "surround"); v && yyjson_is_str(v))
    if (auto *s = m.service<SurroundService>()) j.kv("surround", s->configure(yyjson_get_str(v)));
  j.end();
  ok(e, r, j.take());
}

void opRec(Engine &e, const Req &r) {
  const char *action = getStr(r.m, "action");
  if (!action) return fail(e, r, "bad-request", "rec: action required");
  if (!needService(e, r, RecService::kName)) return;
  const std::string a = action;
  std::string res;
  if (a == "start")
    res = e.model().recStart(r.m);
  else if (a == "stop")
    res = e.model().recStop();
  else if (a == "names")
    res = e.model().recNames(r.m);
  else
    return fail(e, r, "bad-request", "rec: unknown action " + a);
  reply(e, r, res, "rec " + a);
}

void opMidi(Engine &e, const Req &r) {
  if (!needService(e, r, MidiService::kName)) return;
  reply(e, r, e.model().midiOp(r.m), "midi");
}

void opSound(Engine &e, const Req &r) {  // SOUNDS (D71)
  if (!needService(e, r, SoundService::kName)) return;
  reply(e, r, e.model().service<SoundService>()->op(r.m), "sound");
}

void opLoudness(Engine &e, const Req &r) {  // LEVELS (D112)
  const std::string action = getStr(r.m, "action") ? getStr(r.m, "action") : "";
  if (action == "stop") {
    e.stopLoudness();
    return ok(e, r, "{}");
  }
  yyjson_val *patch = yyjson_obj_get(r.m, "patch"), *notes = yyjson_obj_get(r.m, "notes"), *pedal = yyjson_obj_get(r.m, "pedal");
  if (action != "measure") return fail(e, r, "bad-request", "loudness: unknown action " + action);
  if (!patch || !yyjson_is_obj(patch) || !notes || !yyjson_is_arr(notes) || yyjson_arr_size(notes) > 256)
    return fail(e, r, "bad-request", "loudness: patch and up to 256 notes required");
  LoudnessJob job;
  if (char *s = yyjson_val_write(patch, 0, nullptr)) {
    job.patch = s;
    std::free(s);
  }
  job.tempo = getNum(r.m, "tempo", 0);
  job.seconds = std::clamp(getNum(r.m, "seconds", 10), 1.0, 60.0);
  const auto at = [](yyjson_val *list, std::size_t k, double dflt) {
    yyjson_val *v = yyjson_arr_get(list, k);
    return v && yyjson_is_num(v) ? yyjson_get_num(v) : dflt;
  };
  std::size_t i, n;
  yyjson_val *row;
  yyjson_arr_foreach(notes, i, n, row) {
    if (!yyjson_is_arr(row)) continue;
    LoudnessJob::Note x;
    x.at = std::clamp(at(row, 0, 0), 0.0, 60.0);
    x.note = static_cast<int>(std::clamp(at(row, 1, 60), 0.0, 127.0));
    x.length = std::clamp(at(row, 2, 0.5), 0.01, 60.0);
    x.velocity = static_cast<int>(std::clamp(at(row, 3, 80), 1.0, 127.0));
    job.notes.push_back(x);
  }
  if (pedal && yyjson_is_arr(pedal) && yyjson_arr_size(pedal) <= 256)
    yyjson_arr_foreach(pedal, i, n, row)
      if (yyjson_is_arr(row)) job.pedal.emplace_back(std::clamp(at(row, 0, 0), 0.0, 60.0), at(row, 1, 0) > 0);
  Req back;
  back.hasId = r.hasId;
  back.id = r.id;
  back.op = r.op;
  e.measureLoudness(std::move(job), [&e, back](LoudnessResult x) {
    JsonOut j;
    if (!x.ok) j.begin().kvBool("stopped", true).end();
    else {
      j.begin();
      if (std::isfinite(x.lufs)) j.kv("lufs", x.lufs);  // absent: nothing to hear
      if (std::isfinite(x.peakDb)) j.kv("peak", x.peakDb);
      j.end();
    }
    ok(e, back, j.take());
  });
}

}  // namespace

void Bridge::dispatch(const Req &r) {
  if (r.op == "hello") {
    helloDone_ = helloDone_ || getNum(r.m, "protocol", 0) == RIG_BRIDGE_PROTOCOL;
    return opHello(e_, r);
  }
  if (r.op == "audio")
    opAudio(e_, *this, r);
  else if (r.op == "prepare")
    opPrepare(e_, r);
  else if (r.op == "commit")
    opCommit(e_, r);
  else if (r.op == "set")
    opSet(e_, r);
  else if (r.op == "play")
    opPlay(e_, r);
  else if (r.op == "get")
    opGet(e_, r);
  else if (r.op == "config")
    opConfig(e_, r);
  else if (r.op == "song")
    opSong(e_, r);
  else if (r.op == "click")
    opClick(e_, r);
  else if (r.op == "drone")
    opDrone(e_, r);
  else if (r.op == "cache")
    opCache(e_, r);
  else if (r.op == "rec")
    opRec(e_, r);
  else if (r.op == "midi")
    opMidi(e_, r);
  else if (r.op == "sound")
    opSound(e_, r);
  else if (r.op == "loudness")
    opLoudness(e_, r);
  else if (r.op == "__throw" && (e_.config().flags & RIG_FLAG_TEST_API))
    throw std::runtime_error("test");
  else if (r.op == "__webPolyphony" && (e_.config().flags & RIG_FLAG_TEST_API)) {
    e_.model().setWebPolyphony();  // INTERFACE-CHANGE(MONO): golden harness (fixture setup.webPolyphony)
    ok(e_, r, "{}");
  }
  else
    fail(e_, r, "unknown-op", "unknown op '" + r.op + "'");
}

bool Bridge::handle(const char *json, std::size_t len) {
  yyjson_doc *doc = yyjson_read(json, len, 0);
  if (!doc) return false;
  Bridge *const saved = g_current;
  g_current = this;
  yyjson_val *root = yyjson_doc_get_root(doc);
  auto one = [&](yyjson_val *m) {
    if (!yyjson_is_obj(m)) {
      warn(e_, "message is not an object", "bad-request", "");
      return;
    }
    Req r;
    r.m = m;
    yyjson_val *id = yyjson_obj_get(m, "id");
    if (id && yyjson_is_uint(id)) {
      r.hasId = true;
      r.id = yyjson_get_uint(id);
    } else if (id && yyjson_is_sint(id) && yyjson_get_sint(id) > 0) {
      r.hasId = true;
      r.id = static_cast<std::uint64_t>(yyjson_get_sint(id));
    }
    const char *op = getStr(m, "op");
    r.op = op ? op : "";
    yyjson_val *v = yyjson_obj_get(m, "v");
    if (!v || !yyjson_is_num(v) || yyjson_get_num(v) != RIG_BRIDGE_PROTOCOL) {
      fail(e_, r, "protocol", "message needs v:1");
      return;
    }
    if (r.op.empty()) return fail(e_, r, "bad-request", "op required");
    const bridge::OpSpec *spec = bridge::findOp(r.op.c_str());
    if (r.op != "hello" && !helloDone_) return fail(e_, r, "protocol", "hello must be the first message");
    // `internal` test hooks (RIG_FLAG_TEST_API only): __throw; __webPolyphony (MONO, golden harness)
    const bool testThrow =
        (r.op == "__throw" || r.op == "__webPolyphony") && (e_.config().flags & RIG_FLAG_TEST_API);
    if (!spec && !testThrow) return fail(e_, r, "unknown-op", "unknown op '" + r.op + "'");
    std::string err;
    if (spec && !bridge::validate(*spec, m, &err)) return fail(e_, r, "bad-request", err);
    try {
      dispatch(r);
    } catch (const std::exception &x) {  // a handler bug must not kill the control thread: `internal`
      fail(e_, r, "internal", "op '" + r.op + "' failed: " + x.what());
    } catch (...) {
      fail(e_, r, "internal", "op '" + r.op + "' failed");
    }
  };
  if (yyjson_is_arr(root)) {
    std::size_t i, n;
    yyjson_val *it;
    yyjson_arr_foreach(root, i, n, it) one(it);
  } else if (yyjson_is_obj(root)) {
    one(root);
  } else {
    yyjson_doc_free(doc);
    g_current = saved;
    return false;
  }
  yyjson_doc_free(doc);
  g_current = saved;
  return true;
}

}  // namespace rig
