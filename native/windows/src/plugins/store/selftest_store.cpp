// The self-test's rows for the plugin store, online, after `ambient`: the real Ambient of a version before, added from a
// folder as signed files, goes on from the live catalogue by itself, or waits for a yes when the new version asks for more;
// and a sound pack from More sounds lands in My Samples.
#include "app.h"
#include "catalog.h"
#include "disk.h"
#include "host.h"
#include "net.h"
#include "selftest.h"
#include "zip.h"

namespace rigwin {

using rigplug::J;
namespace disk = rigplug::disk;

void SelfTest::store() {
  constexpr const char *kZip = "https://github.com/ryanmye/ambient/releases/download/v1.4.0/com.ryanmye.ambient-1.4.0.zip";
  std::string e;
  const fs::path work = app_.paths_.local / "old ambient é";
  js("window.__rig.controller.panic(); await window.rig.plugins.remove('com.ryanmye.ambient', false);", 30000);
  std::error_code ec;
  fs::create_directories(work, ec);
  const std::atomic<bool> go{false};
  const std::string why = rigplug::systemNet()->download(
      kZip, "Worship-Rig self-test", [](const std::string &u) { return rigplug::hosts::allowed(u, ""); }, work / "a.zip", 300ll << 20,
      3, go, [](std::int64_t) {});
  if (!why.empty()) return row("plugin-updates", true, "NOT TESTED: the older Ambient didn’t come: " + why);
  const auto items = rigplug::zip::scan(work / "a.zip");
  const std::string bad = items ? rigplug::zip::unpack(work / "a.zip", *items, work / "Ambient") : items.error().message;
  if (!bad.empty()) return row("plugin-updates", false, "the older Ambient can’t be unpacked: " + bad);
  ui([&] { app_.testFolder_ = work / "Ambient"; });
  std::string r = js(R"JS(
    const P = window.rig.plugins, id = 'com.ryanmye.ambient';
    const find = async () => (await P.list()).plugins.find((x) => x.id === id) || {};
    window.__rigShell.pluginQuiet = () => true; // nobody waits two minutes here
    const put = await P.install();
    let p = await find();
    const from = { version: p.version, signed: p.signed, folder: p.fromFolder };
    const ok = put.ok && await P.approve(id, p.version, p.permissions, false);
    const go = put.ok && await P.start(id);
    const s = Date.now();
    await P.catalog(true);
    const asks = () => !!(p.update && p.update.needsApproval);
    while (put.ok && Date.now() - s < 300000 && p.version === from.version && !asks()) {
      await new Promise((f) => setTimeout(f, 1000));
      p = await find();
      if (Date.now() - s > 61000 && !(p.update && p.update.pending)) await P.catalog(true);
    }
    await new Promise((f) => setTimeout(f, asks() ? 15000 : 3000));
    p = await find();
    let waited = null;
    if (asks()) { // it asks for more than was allowed: nothing changes until the person says yes, as the page's Update does
      waited = { offered: p.update.version, version: p.version, state: p.state };
      const got = await P.installAvailable(id);
      const next = await find();
      waited.off = { version: next.version, enabled: next.enabled, start: await P.start(id) };
      waited.yes = got.ok && await P.approve(id, next.version, next.permissions, false);
      await P.start(id);
      await new Promise((f) => setTimeout(f, 4000));
      p = await find();
    }
    return { put, ok, go, from, waited, version: p.version, signed: p.signed, enabled: p.enabled, state: p.state, updatesFrom: p.updatesFrom,
      last: p.lastUpdate, update: p.update, seconds: Math.round((Date.now() - s) / 1000) };
  )JS", 420000, &e);
  {
    const J j = J::parse(r).value_or(J());
    const J &w = j["waited"];
    const bool patient = w.null() || (w["version"].str() == "1.4.0" && w["state"].str() == "running" && w["off"]["enabled"].isBool() && !w["off"]["enabled"].yes() &&
                                      !w["off"]["start"]["ok"].yes() && w["yes"]["ok"].yes());
    row("plugin-updates", patient && j["from"]["version"].str() == "1.4.0" && j["from"]["signed"].yes() && j["from"]["folder"].yes() &&
                              rigplug::compareVersions(j["version"].str(), "1.4.0") == 1 && j["signed"].yes() && j["enabled"].yes() &&
                              j["state"].str() == "running" && j["updatesFrom"].str() == "catalogue",
        e.empty() ? r.substr(0, 1100) : e);
  }
  ui([&] { app_.testFolder_.clear(); });

  r = js(R"JS(
    const P = window.rig.plugins, id = 'com.ryanmye.concert-grand-small';
    const c = await P.catalog(false);
    const offer = (c.packs || []).find((x) => x.id === id);
    if (!offer) return { why: 'not in More sounds', packs: (c.packs || []).map((x) => x.id) };
    const s = Date.now();
    const put = await P.installAvailable(id);
    let p = {};
    while (put.ok && Date.now() - s < 300000) {
      p = (await P.list()).plugins.find((x) => x.id === id) || {};
      if (p.soundPack && (p.soundPack.state === 'ready' || p.soundPack.why)) break;
      await new Promise((f) => setTimeout(f, 500));
    }
    const ids = await P.soundIds(id);
    const gone = await P.remove(id, true);
    return { put, state: p.soundPack && p.soundPack.state, why: p.soundPack && p.soundPack.why, ids, gone, seconds: Math.round((Date.now() - s) / 1000) };
  )JS", 420000, &e);
  const J j = J::parse(r).value_or(J());
  const bool offline = !j["put"]["ok"].yes() && j["put"]["code"].str() == "download";
  row("more-sounds", offline || (j["state"].str() == "ready" && j["ids"]["known"].yes() && j["ids"]["ids"].size() > 0 && j["gone"]["ok"].yes() &&
                                 j["gone"]["soundsStayed"].none()),
      (offline ? "NOT TESTED: " : "") + (e.empty() ? r.substr(0, 700) : e));
  disk::remove(work);
}

}  // namespace rigwin
