// ARP (D76): see model/piano_figure.h.
#include "model/piano_figure.h"

#include <algorithm>
#include <cmath>
#include <vector>

#include "model/perform.h"
#include "num/prng.h"

namespace rig {
namespace {

// A figure: what happens at which eighth of a bar. b root, f fifth, o octave, t tenth, n ninth (the tenth where the key
// has none); U the top line, R its note again, S its next step, m a note under it, D two notes together. `fill`: how
// busy it is. `kind`: 0 stands on a new chord, 1 answers a bar that stays on it.
struct Figure {
  int kind;
  int fill;
  const char *what;  // "<token><eighth>…", an apostrophe = a sixteenth later
};
constexpr Figure kFigures[] = {
    // room
    {0, 0, "b0 f1 o2 U4"},
    {0, 0, "b0 D0 f3 U5"},
    {0, 0, "b0 f0' o1 t1' U4"},
    {0, 0, "b0 o2 U3 m6"},
    {0, 0, "b0 f1 n2 U4 R6'"},
    {0, 0, "b0 U2 f3 m5"},
    {0, 0, "D0 b0 o2 f3 R6"},
    {0, 0, "b0 f1 o1' U5 S6"},
    // moving
    {0, 1, "b0 f1 o2 U4 m5 R6"},
    {0, 1, "b0 f1 t2 U4 m6 S7"},
    {0, 1, "b0 f0' o1 t2 U4 m5 S6'"},
    {0, 1, "b0 f1 o2 U3 m4 R6"},
    {0, 1, "b0 D0 f2 o3 U4 m6"},
    {0, 1, "b0 o1 t2 U3 S5 m6"},
    {0, 1, "b0 f1 o1' t2 U4 R5' m6"},
    // flowing
    {0, 2, "b0 f1 o2 t3 U4 m5 R6"},
    {0, 2, "b0 f1 o2 U3 m4 R5 m5' S7"},
    {0, 2, "b0 f1 t2 o3 U4 m5 R6 m7"},
    {0, 2, "b0 f0' o1 t2 U3 m4 S5 m6"},
    {0, 2, "b0 f1 o2 U2' m3' R4' o6 m7"},
    {0, 2, "b0 D0 f1 o2 t3 U4 S6 m6'"},
    // answers
    {1, 0, "b0 U2 m3 R4"},
    {1, 0, "D0 f3 U5"},
    {1, 0, "o0 t1 U2"},
    {1, 1, "b0 U1' m2 R3 o5 S6"},
    {1, 1, "o0 t1 U2 m3 R4 m6"},
    {1, 1, "b0 D1 D3 U4' m6"},
    {1, 1, "f0 o1 U2 S4 m5"},
    {1, 2, "b0 t1 U2 m3 R4 S5 m6 m7"},
    {1, 2, "o0 f1 U2 m2' R3 o4 U5 m6"},
};
constexpr int kCount = static_cast<int>(sizeof kFigures / sizeof kFigures[0]);

constexpr int kMajor[7] = {0, 2, 4, 5, 7, 9, 11}, kMinor[7] = {0, 2, 3, 5, 7, 8, 10};

int mod12(int n) { return ((n % 12) + 12) % 12; }

}  // namespace

int pianoChord(const int *notes, int count, int &root) {
  std::vector<int> pcs;
  int low = 999;
  for (int i = 0; i < count; ++i) pcs.push_back(mod12(notes[i])), low = std::min(low, notes[i]);
  root = count ? mod12(low) : 0;
  ChordInfo c;
  if (!count || !chordName(pcs, mod12(low), true, c)) return 0;
  root = c.root;
  const auto is = [&](std::initializer_list<const char *> l) {
    return std::any_of(l.begin(), l.end(), [&](const char *q) { return c.quality == q; });
  };
  return is({"maj", "min", "sus2", "sus4"}) ? 3 : is({"7", "maj7", "min7", "add9", "maj9", "min9"}) ? 2 : 1;
}

PianoFigure pianoFigure(const PianoAsk &ask, PianoMind &mind) {
  PianoFigure out;
  if (ask.count <= 0) return out;
  Mulberry32 r(ask.seed + 2654435761u * (mind.bars + 1));
  const auto pick = [&](double p) { return r.next() < p; };

  // ---- the chord: its notes' names, its root, where the left hand stands
  const int low = ask.tones[0], high = ask.tones[ask.count - 1];
  bool in[12] = {};
  std::vector<int> pcs;
  for (int i = 0; i < ask.count; ++i)
    if (!in[mod12(ask.tones[i])]) in[mod12(ask.tones[i])] = true, pcs.push_back(mod12(ask.tones[i]));
  // a lowest key well below the rest is the bass the player means; else the chord's own root
  int root = mod12(low);
  if (!(ask.count > 1 && ask.tones[1] - low >= 7)) pianoChord(ask.tones, ask.count, root);
  int bass = low;
  if (ask.count == 1 || ask.tones[1] - low < 7) {
    bass = low - 5 - mod12(low - 5 - root);
    while (bass < 34) bass += 12;
  }
  while (bass > std::max(47, low - 19)) bass -= 12;  // the left hand's place, unless the keys are high themselves
  const auto tone = [&](int from, int to) {  // the first of the chord's notes in [from, to], or -1
    for (int n = from; n <= to; ++n)
      if (in[mod12(n)]) return n;
    return -1;
  };
  int fifth = in[mod12(bass + 7)] ? bass + 7 : tone(bass + 5, bass + 10);
  if (fifth < 0) fifth = bass + 12;
  const int octave = bass + 12;
  int tenth = tone(octave + 3, octave + 6);
  if (tenth < 0) tenth = tone(octave + 1, octave + 9);
  if (tenth < 0) tenth = octave + 12;
  int ninth = tenth;  // only the key's own, a whole tone up
  if (ask.keyPc >= 0) {
    const int *scale = ask.minor ? kMinor : kMajor;
    if (std::find(scale, scale + 7, mod12(octave + 2 - ask.keyPc)) != scale + 7) ninth = octave + 2;
  }

  // ---- the right hand's notes: the chord's, from the played ones up
  const int reach = high + (ask.octaves >= 3 ? 19 : ask.octaves == 2 ? 14 : 8);
  std::vector<int> pool;
  for (int n = std::max(low, octave + 1); n <= std::min(reach, 91); ++n)
    if (in[mod12(n)]) pool.push_back(n);
  for (int n = (pool.empty() ? octave : pool.back()) + 1; pool.size() < 4 && n <= 96; ++n)
    if (in[mod12(n)]) pool.push_back(n);
  if (pool.empty()) pool.push_back(high);
  const int P = static_cast<int>(pool.size());
  const auto nearest = [&](double to) {
    int best = 0;
    for (int i = 1; i < P; ++i)
      if (std::fabs(pool[static_cast<std::size_t>(i)] - to) < std::fabs(pool[static_cast<std::size_t>(best)] - to)) best = i;
    return best;
  };

  // ---- the bar: new chord or the same, its place in the phrase, how full
  const bool stays = mind.root == root && mind.held > 0;
  mind.held = static_cast<std::uint8_t>(stays ? std::min(200, mind.held + 1) : 1);
  const int phrase = static_cast<int>(mind.bars % 4);
  double full = 3.0 * std::clamp((ask.force - 0.3) / 0.5, 0.0, 0.999) - (ask.brisk ? 1 : 0) - (phrase == 3 ? 0.8 : 0) +
                (phrase == 2 ? 0.3 : 0) - (mind.held > 2 ? 0.5 : 0) + (r.next() - 0.5) * (0.4 + ask.feel);
  const int fill = std::clamp(static_cast<int>(std::floor(full)), 0, 2);
  int id = -1;
  bool again = false;
  const int before = mind.was[root];
  if (!stays && before >= 0 && std::abs(kFigures[before].fill - fill) <= 1 && before != mind.figure && pick(0.7)) {
    id = before;  // the chord comes back, and so does its figure
    again = true;
  } else {
    int fit[kCount], n = 0;
    for (int i = 0; i < kCount; ++i)
      if (kFigures[i].kind == (stays ? 1 : 0) && kFigures[i].fill == fill && i != mind.figure && i != before) fit[n++] = i;
    id = n ? fit[std::min(n - 1, static_cast<int>(r.next() * n))] : (stays ? 21 : 0);
  }
  if (!stays) mind.was[root] = static_cast<std::int8_t>(id);
  mind.figure = static_cast<std::int8_t>(id);
  mind.root = static_cast<std::int8_t>(root);

  // ---- the top line: stays on a shared note, else a step, leaning up into the phrase's third bar and down after it
  static constexpr double kLean[4] = {0, 1.5, 3, -1.5};
  const double home = high + (ask.octaves >= 2 ? 7 : 2);
  int top = 0;
  if (mind.top < 0) {
    top = nearest(home);
  } else {
    double best = 1e9;
    for (int i = 0; i < P; ++i) {
      const int d = pool[static_cast<std::size_t>(i)] - mind.top;
      const double cost = (d == 0 ? (stays ? 2.2 : 0.8) : std::abs(d) <= 2 ? 0.6 : 0.6 + 0.55 * (std::abs(d) - 2)) +
                          0.16 * std::fabs(pool[static_cast<std::size_t>(i)] - home - kLean[phrase]) + 0.8 * r.next();
      if (cost < best) best = cost, top = i;
    }
  }
  if (P > 2) top = std::max(top, 1);  // room for a note under it
  int inner = -1;
  const auto under = [&](int of) {  // a note under the line, not the one just played there
    int i = of - 1 - (P > 3 && of > 2 && pick(0.45) ? 1 : 0);
    if (i >= 0 && pool[static_cast<std::size_t>(i)] == mind.inner && i > 0) --i;
    return std::max(0, i);
  };

  // ---- the notes
  struct Token {
    char what;
    float at;
  };
  std::vector<Token> seq;
  for (const char *p = kFigures[id].what; *p;) {
    if (*p == ' ') {
      ++p;
      continue;
    }
    Token x{p[0], static_cast<float>(p[1] - '0')};
    p += 2;
    if (*p == '\'') x.at += 0.5f, ++p;
    if (x.at < static_cast<float>(ask.steps)) seq.push_back(x);
  }
  // never the same twice: a figure that comes back leaves something out, or says it a sixteenth later or elsewhere
  if (again || pick(0.35)) {
    std::vector<std::size_t> free;
    for (std::size_t i = 0; i < seq.size(); ++i)
      if (seq[i].at >= 2) free.push_back(i);
    if (!free.empty()) {
      const std::size_t i = free[std::min(free.size() - 1, static_cast<std::size_t>(r.next() * static_cast<double>(free.size())))];
      const double how = r.next();
      const bool last = i + 1 == seq.size();
      if (how < 0.35 && seq.size() > 4 && seq[i].what != 'U') seq.erase(seq.begin() + static_cast<std::ptrdiff_t>(i));
      else if (how < 0.6 && (last || seq[i + 1].at - seq[i].at > 0.9f) && seq[i].at + 0.5f < static_cast<float>(ask.steps))
        seq[i].at += 0.5f;
      else if (seq[i].what == 'm') seq[i].what = 'S';
      else if (seq[i].what == 'R') seq[i].what = pick(0.5) ? 'S' : 'm';
    }
  }
  // a run up to the next chord at the end of a pair of bars
  if (ask.steps >= 8 && phrase % 2 == 1 && !ask.brisk && fill > 0 && pick(0.4)) {
    seq.erase(std::remove_if(seq.begin(), seq.end(), [&](const Token &x) { return x.at >= 6.5f; }), seq.end());
    seq.push_back({'p', 7.0f});
    if (pick(0.5)) seq.push_back({'q', 7.5f});
  }
  static constexpr float kArch[4] = {0.94f, 1.0f, 1.07f, 0.88f};
  float dig = 0;  // the note before: a line of notes is one gesture, not each on its own
  int line = top;
  for (std::size_t i = 0; i < seq.size() && out.count < PianoFigure::kMax - 1; ++i) {
    const Token &x = seq[i];
    PianoNote n{x.at, 0, 0.6f, 0};
    const auto rnd = [&] { return static_cast<float>(2 * r.next() - 1); };
    bool pair = false;
    switch (x.what) {
      case 'b': n.sn = bass, n.level = 0.86f; break;
      case 'f': n.sn = fifth, n.level = 0.55f; break;
      case 'o': n.sn = octave, n.level = 0.6f; break;
      case 't': n.sn = tenth, n.level = 0.68f; break;
      case 'n': n.sn = ninth, n.level = 0.66f; break;
      case 'm':
      case 'p':
        inner = under(line);
        n.sn = pool[static_cast<std::size_t>(inner)], n.level = x.what == 'm' ? 0.5f : 0.58f;
        break;
      case 'D': pair = true; [[fallthrough]];
      case 'U': n.sn = pool[static_cast<std::size_t>(line)], n.level = pair ? 0.78f : 1.0f; break;
      case 'R': n.sn = pool[static_cast<std::size_t>(line)], n.level = 0.82f; break;
      default: {  // S, q: on to the next note of the line
        const int up = line + 1 < P && (phrase < 2 || line < 2) ? 1 : -1;
        line = std::clamp(line + (pick(0.75) ? up : -up), P > 2 ? 1 : 0, P - 1);
        n.sn = pool[static_cast<std::size_t>(line)], n.level = x.what == 'S' ? 0.9f : 0.7f;
      }
    }
    const float wide = static_cast<float>(ask.feel) * 2;
    dig = 0.5f * dig + 0.05f * rnd();
    n.level = std::clamp(n.level * (1 + (kArch[phrase] - 1) + wide * dig), 0.36f, 1.1f);
    // time: the bar's first note is the clock's; a roll lingers on its first notes and catches up; the line comes a
    // little late, the notes under it later
    if (x.at > 0) {
      const float roll = x.what == 'f' || x.what == 'o' || x.what == 't' || x.what == 'n' ? 0.016f - 0.004f * x.at : 0;
      n.late = roll + (x.what == 'U' ? 0.012f : x.what == 'm' ? 0.006f : 0) + 0.009f * rnd();
    } else if (x.what != 'b' && x.what != 'o' && x.what != 'f') {
      n.late = 0.014f;
    }
    if (pair) {  // the top first, the note under it a moment after and softer
      inner = under(line);
      PianoNote u = n;
      u.sn = pool[static_cast<std::size_t>(inner)], u.level = 0.7f * n.level, u.late += 0.014f + 0.006f * rnd();
      if (u.sn != n.sn) out.notes[out.count++] = u;
    }
    if (inner >= 0) mind.inner = static_cast<std::int8_t>(pool[static_cast<std::size_t>(inner)]);
    out.notes[out.count++] = n;
  }
  std::stable_sort(out.notes, out.notes + out.count, [](const PianoNote &a, const PianoNote &b) { return a.at < b.at; });
  mind.top = static_cast<std::int8_t>(pool[static_cast<std::size_t>(line)]);
  ++mind.bars;
  return out;
}

}  // namespace rig
