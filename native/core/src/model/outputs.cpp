// INTERFACE-CHANGE(OUT) D42 (native/docs/lanes/IO-2.0.md "Lane OUT"): output pairs on the Model side.
//
// - A layer (slot), the drone and the click play on an output pair: 0 = Main (device channels 1-2), p = channels
//   2p+1..2p+2. The song asks (patch `slots[i].output`, `song {outputs}`); the engine plays the request when the
//   device has that pair, else on Main with one `warn` (code "output").
// - Every pair in use other than Main has an FX bank: copies of Reverb, Delay, Chorus, Lofi and MasterChain in
//   graph/unit.h bankSlot(p, fx), fed by that pair's sends (the graph). The copies stay identical to the primaries
//   because every command for a primary is fanned out to each live bank here (Model::send), Owned payloads through
//   Owned::cloneForCopy. A bank that comes on while the primaries already play is built from the current patch
//   (the reverb from the pool's active kernel) and then resynced in "bank-only" mode: the commands the primaries'
//   current state was made of (tracked params, the FX wheels, delay applyAll, lofi apply) go to that bank alone.
// - A bank costs CPU only while it exists; it is detached once no slot / drone plays on it and it has been quiet.
#include <cmath>
#include <string>

#include "bridge/json_out.h"
#include "fx/delay_unit.h"
#include "fx/lofi_unit.h"
#include "fx/reverb.h"
#include "fx/reverb_service.h"
#include "mix/master_chain.h"
#include "model/model.h"
#include "model/perform.h"
#include "model/song.h"

namespace rig {
namespace {

constexpr std::size_t idx(UnitSlot s) {
  return static_cast<std::size_t>(s);
}

constexpr double kAroundTail = 12;  // s

constexpr UnitSlot kBankOrder[kBankFx] = {UnitSlot::Reverb, UnitSlot::Delay, UnitSlot::Chorus, UnitSlot::Lofi,
                                          UnitSlot::MasterChain};

/** The FX primary a command is for (params, module ops, detach), or Count. Attach / move are the Model's own. */
UnitSlot fxTargetOf(const Command &c) {
  UnitSlot u = UnitSlot::Count;
  switch (c.op) {
    case Op::ParamSet:
    case Op::ParamLinear:
    case Op::ParamExp:
    case Op::ParamTarget:
    case Op::ParamCancelHold:
      u = paramUnit(c.target);
      break;
    case Op::DetachUnit:
      u = c.target < kUnitSlots ? static_cast<UnitSlot>(c.target) : UnitSlot::Count;
      break;
    default:
      if (isModuleOp(c.op) && c.target < kUnitSlots) u = static_cast<UnitSlot>(c.target);
      break;
  }
  return isBankFx(u) ? u : UnitSlot::Count;
}

Command retarget(Command c, UnitSlot fx, unsigned pair) {
  const UnitSlot to = copySlot(pair, fx);
  switch (c.op) {
    case Op::ParamSet:
    case Op::ParamLinear:
    case Op::ParamExp:
    case Op::ParamTarget:
    case Op::ParamCancelHold:
      c.target = paramTarget(to, paramIndex(c.target));
      break;
    default:
      c.target = static_cast<std::uint32_t>(to);
      break;
  }
  return c;
}

bool owned(const Command &c) {
  return isModuleOp(c.op) && c.sub == kSubOwnedPayload && c.p.ptr != nullptr;
}

/** "Out 3–4" for pair 1 (the warning text names the pair as the UI does). */
std::string pairName(unsigned p) {
  return "Out " + std::to_string(2 * p + 1) + "\xE2\x80\x93" + std::to_string(2 * p + 2);
}

}  // namespace

// ---- the fan-out -----------------------------------------------------------------------------------------------

bool Model::send(Command c) {
  const UnitSlot fx = fxTargetOf(c);
  if (bankOnly_) {  // a bank's resync: its FX commands go to that bank alone, everything else was already sent
    if (fx == UnitSlot::Count) {
      if (owned(c)) delete static_cast<Owned *>(c.p.ptr);
      return true;
    }
    if (copySlot(bankOnly_, fx) == UnitSlot::Count) {
      if (owned(c)) delete static_cast<Owned *>(c.p.ptr);
      return true;
    }
    return sendOne(retarget(c, fx, bankOnly_));
  }
  if (fx == UnitSlot::Count) return sendOne(c);
  if (c.op == Op::ParamSet || c.op == Op::ParamLinear || c.op == Op::ParamExp || c.op == Op::ParamTarget)
    fxParamLast_[c.target] = c.f.a;  // the value this param is heading to: a new bank starts from it
  // Copies first: once the primary's command is queued the audio thread may own its payload.
  Command copies[kOutputPairs];
  unsigned n = 0;
  for (unsigned p = 1; p <= kAroundBank; ++p) {
    if (!bankOn_[p] || copySlot(p, fx) == UnitSlot::Count) continue;
    Command k = retarget(c, fx, p);
    if (owned(c)) {
      Owned *dup = static_cast<const Owned *>(c.p.ptr)->cloneForCopy();
      if (!dup) {
        ++bankMissed_;
        continue;
      }
      k.p.ptr = dup;
    }
    if (k.op == opOf(MasterOp::SetGlue) && (compOff_ >> p & 1u)) k.f.a = 0;  // 2.10
    copies[n++] = k;
  }
  const bool ok = sendOne(c);
  for (unsigned i = 0; i < n; ++i) {
    const Command &k = copies[i];
    if (!sendOne(k) && owned(k)) delete static_cast<Owned *>(k.p.ptr);
    if (k.op == Op::DetachUnit) attached_[k.target] = Attached{};
  }
  return ok;
}

// ---- banks -----------------------------------------------------------------------------------------------------

bool Model::attachBankCopy(unsigned pair, UnitSlot fx, double when, bool withPrimary) {
  const std::string &kind = attachedKind(fx);
  const UnitSlot to = pair <= kAroundBank && pair ? copySlot(pair, fx) : UnitSlot::Count;
  if (kind.empty() || to == UnitSlot::Count) return false;
  Unit *u = nullptr;
  auto *pool = fx == UnitSlot::Reverb ? dynamic_cast<fx::ReverbPool *>(service<ReverbService>()) : nullptr;
  if (pool) {
    u = pool->buildReplica();  // never the factory: ReverbPool::buildUnit would reset the pool's mirror of Reverb
  } else if (const Registry::UnitEntry *e = Registry::global().unit(kind)) {
    UnitSpec spec;
    spec.slot = to;
    spec.patch = &active_;
    spec.song = &song_;
    // out-skeptic F3: a primary that has run past its compressors' start-up release (~0.25 s; 1 s to be safe) is
    // copied settled; a copy made with its primary (or right after) starts fresh like it
    spec.noGlue = (compOff_ >> pair & 1u) != 0;
    spec.settled = !withPrimary && timeFor(when) - attached_[idx(fx)].at >= 1.0;
    env_.sampleRate = sink_.timeBase().sampleRate;
    u = e->factory(env_, spec);
  }
  if (!u) return false;
  Command c{};
  c.op = Op::AttachUnit;
  c.target = static_cast<std::uint32_t>(to);
  c.frame = frameFor(when);
  c.p.ptr = u;
  if (!sendOne(c)) {
    delete u;
    return false;
  }
  attached_[idx(to)] = attached_[idx(fx)];
  ++stats_.unitsAttached;
  return true;
}

void Model::provisionBank(unsigned pair, double when) {
  if (pair == 0 || pair > kAroundBank || bankOn_[pair]) return;
  bankOn_[pair] = true;
  ++bankGen_[pair];
  for (UnitSlot fx : kBankOrder) attachBankCopy(pair, fx, when);
  // Resync: what the primaries play now beyond the patch they were built from, to this bank alone. Every param a
  // primary was sent (set handlers' moves, the FX wheels, the sleep / fade gains) steps to where it is heading.
  bankOnly_ = pair;
  const double t = timeFor(when);
  for (const auto &[target, v] : fxParamLast_) {
    if (attachedKind(paramUnit(target)).empty()) continue;
    Command c{};
    c.op = Op::ParamSet;
    c.frame = frameFor(when);
    c.target = target;
    c.f.a = v;
    c.f.b = t;
    send(c);
  }
  fx::delayResync(*this, when);  // Delay.applyAll: time (tempo sync), effective feedback (wash), tone, ping-pong
  fx::lofiApply(*this, when);    // Lofi.apply with the tape hold / tape bend state
  bankOnly_ = 0;
}

void Model::scheduleBankCheck(unsigned pair) {
  if (bankCheckArmed_[pair]) return;
  bankCheckArmed_[pair] = true;
  const std::uint64_t gen = bankGen_[pair];
  sink_.at(now() + (pair == kAroundBank ? kAroundTail : 0.5), [this, pair, gen](double) {
    bankCheckArmed_[pair] = false;
    if (!bankOn_[pair] || gen != bankGen_[pair]) return;
    if (pair == kAroundBank) return dropAround();
    // out-skeptic N1: a prepared song that plays there keeps it (else its commit would build it again, mid-ramp)
    bool used = effectivePair(dronePair_) == pair || preparedWant_[pair];
    for (int i = 0; i < kMaxSlots && !used; ++i) used = effectivePair(active_.slots[i].output) == pair;
    if (used) return;
    // quiet = 0.5 s below 1e-6 (the tails have rung out; a retiring strip still sounding keeps it on)
    const double sr = sink_.timeBase().sampleRate;
    if (static_cast<double>(sink_.bankQuietQuanta(pair)) * static_cast<double>(kQ) < 0.5 * sr) {
      scheduleBankCheck(pair);
      return;
    }
    bankOn_[pair] = false;
    ++bankGen_[pair];
    for (UnitSlot fx : kBankOrder) {
      const UnitSlot b = bankSlot(pair, fx);
      if (attached_[idx(b)].kind.empty()) continue;
      Command c{};
      c.op = Op::DetachUnit;
      c.target = static_cast<std::uint32_t>(b);
      c.frame = kFrameNow;
      sendOne(c);
      attached_[idx(b)] = Attached{};
    }
  });
}

/** SURROUND (D75): the copies round the listener: there while Surround plays in headphones and a plugin has placed
 *  something, and for the Room's own tail after that. */
void Model::setAround(bool on) {
  if (aroundWanted_ && !on) aroundOff_ = now();
  aroundWanted_ = on;
  if (on) {
    if (!attachedKind(UnitSlot::Reverb).empty()) provisionBank(kAroundBank, -1.0);
  } else if (bankOn_[kAroundBank]) {
    scheduleBankCheck(kAroundBank);
  }
}

void Model::dropAround() {
  if (aroundWanted_) return;
  if (now() - aroundOff_ < kAroundTail - 0.1) return scheduleBankCheck(kAroundBank);  // on and off again meanwhile
  bankOn_[kAroundBank] = false;
  ++bankGen_[kAroundBank];
  for (UnitSlot s : {UnitSlot::SurroundReverb, UnitSlot::SurroundDelay}) detachUnit(s, -1.0);
}

// ---- routing ---------------------------------------------------------------------------------------------------

unsigned Model::devicePairs() const {
  const unsigned p = outChannels_ / 2;
  return p < 1 ? 1u : p > kOutputPairs ? kOutputPairs : p;
}

unsigned Model::effectivePair(int requested) const {
  return requested > 0 && static_cast<unsigned>(requested) < devicePairs() ? static_cast<unsigned>(requested) : 0u;
}

void Model::applyOutputs(double when) {
  unsigned want[kOutputPairs] = {};
  std::string missing;
  bool miss[kOutputPairs] = {};
  const auto use = [&](int req) {
    const unsigned e = effectivePair(req);
    if (e) ++want[e];
    if (req > 0 && !e && req < static_cast<int>(kOutputPairs)) miss[req] = true;
    return e;
  };
  unsigned eff[kMaxSlots];
  for (int i = 0; i < kMaxSlots; ++i) eff[i] = use(active_.slots[i].output);
  const unsigned de = use(dronePair_);
  for (unsigned p = 1; p < kOutputPairs; ++p)
    if (want[p]) provisionBank(p, when);
  const std::int64_t f = frameFor(when);
  for (int i = 0; i < kMaxSlots; ++i) {
    Command c{};
    c.op = Op::OutputPair;
    c.frame = f;
    c.target = static_cast<std::uint32_t>(stripSlot(static_cast<std::size_t>(i)));
    c.aux = eff[i];
    send(c);
  }
  Command d{};
  d.op = Op::OutputPair;
  d.frame = f;
  d.target = static_cast<std::uint32_t>(UnitSlot::Drone);
  d.aux = de;
  send(d);
  for (unsigned p = 1; p < kOutputPairs; ++p) {
    if (bankOn_[p] && !want[p]) scheduleBankCheck(p);
    if (miss[p]) missing += (missing.empty() ? "" : ", ") + pairName(p);
  }
  if (missing.empty()) {
    outWarned_.clear();
  } else if (missing != outWarned_) {  // one warning per change of what is missing, not one per layer or commit
    outWarned_ = missing;
    warn("This audio output has no " + missing + ", so what is routed there plays on Main.", "output");
  }
}

void Model::setOutputs(const int *slots, int n, int drone, double when) {
  for (int i = 0; i < n && i < kMaxSlots; ++i)
    if (slots[i] >= 0) active_.slots[i].output = slots[i] < static_cast<int>(kOutputPairs) ? slots[i] : 0;
  if (drone >= 0) dronePair_ = drone < static_cast<int>(kOutputPairs) ? drone : 0;
  applyOutputs(when);
}

void Model::setCompOff(unsigned mask) {
  mask &= (1u << kOutputPairs) - 2u;
  const unsigned changed = mask ^ compOff_;
  compOff_ = mask;
  for (unsigned p = 1; p < kOutputPairs; ++p) {
    if (!(changed >> p & 1u) || !bankOn_[p]) continue;  // a bank built later reads compOff_
    Command c{};
    c.op = opOf(MasterOp::SetGlue);
    c.target = static_cast<std::uint32_t>(bankSlot(p, UnitSlot::MasterChain));
    c.frame = kFrameNow;
    c.f.a = mask >> p & 1u ? 0.0 : active_.master.compAmount;
    c.f.b = c.f.c = now();
    sendOne(c);
  }
}

void Model::setOutputChannels(unsigned channels) {
  const unsigned ch = channels < 2 ? 2u : channels;
  if (ch == outChannels_) return;
  outChannels_ = ch;
  outWarned_.clear();  // a new interface: say again what it lacks
  forEachService([&](Service &s) { s.onOutputChannels(ch); });
  if (committedAny_) applyOutputs(-1.0);
}

bool Model::outputsInUse() const {
  if (outChannels_ > 2 || dronePair_) return true;
  for (int i = 0; i < kMaxSlots; ++i)
    if (active_.slots[i].output) return true;
  return false;
}

std::string Model::outputsJson() const {
  JsonOut j;
  j.begin().kv("channels", outChannels_).kv("pairs", devicePairs());
  j.key("slots").beginArray();
  for (int i = 0; i < kMaxSlots; ++i) j.elem(active_.slots[i].output + 1);  // song pair numbers (1 = Main)
  j.endArray().kv("drone", dronePair_ + 1).key("banks").beginArray();
  for (unsigned p = 1; p < kOutputPairs; ++p)
    if (bankOn_[p]) j.elem(p + 1);
  j.endArray().kv("bankMissed", bankMissed_);
  if (compOff_) {
    j.key("compOff").beginArray();
    for (unsigned p = 1; p < kOutputPairs; ++p)
      if (compOff_ >> p & 1u) j.elem(p + 1);
    j.endArray();
  }
  j.end();
  return j.take();
}

}  // namespace rig
