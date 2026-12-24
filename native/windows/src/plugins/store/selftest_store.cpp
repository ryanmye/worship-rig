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

  // ---- More sounds, by its own buttons: Get, it plays, Remove
  r = js(R"JS(
    const id = 'com.ryanmye.concert-grand-small', q = (t) => document.querySelector(`[data-testid="${t}"]`);
    const until = async (f, ms) => { const end = Date.now() + ms; let v; while (!(v = f()) && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return v; };
    window.__rig.ctx.openSettings({ section: 'samples' });
    const list = await until(() => q('more-sounds') && !q('more-sounds').hidden && q('more-sounds'), 15000);
    if (!list) return { why: 'no More sounds in Settings' };
    for (const seg of list.querySelectorAll('.seg')) if (!q(`pack-get-${id}`)) seg.click(); // the sizes of one piano
    if (!q(`pack-get-${id}`)) return { why: 'no Get for the small piano', rows: list.innerText.slice(0, 500) };
    const before = list.innerText;
    const s = Date.now();
    q(`pack-get-${id}`).click();
    let bar = false;
    const done = await until(() => { bar = bar || !!q(`pack-bar-${id}`); return !bar ? null : q(`pack-remove-${id}`) || /didn’t come/.test(q('packs-status').textContent) && q('packs-status'); }, 300000);
    const here = !!q(`pack-remove-${id}`);
    const ids = here ? (await window.rig.plugins.soundIds(id)).ids : [];
    return { got: here, bar, offline: !here && !!done, row: (done && done.closest('.st-pack') || list).innerText.slice(0, 300), said: q('packs-status').textContent, ids, before: before.slice(0, 200),
      seconds: Math.round((Date.now() - s) / 1000) };
  )JS", 330000, &e);
  const J got = J::parse(r).value_or(J());
  if (got["offline"].yes()) {
    row("more-sounds", true, "NOT TESTED: " + r.substr(0, 700));
    return disk::remove(work);
  }
  picture("more-sounds");
  js("const { store, controller } = window.__rig; window.__rig.ctx.closeSettings(); const id = store.get().settings.currentSongId;"
     "store.set(`songs.${id}.patch.slots.0.instrument`, { type: 'sampler', id: 'user:" + got["ids"].at(0).str() + "' }); await new Promise((r) => setTimeout(r, 6000)); controller.perform.noteOn(60, 100);", 12000);
  const float sound = loudest(1500);
  const auto kept = [&] { return disk::names(app_.paths_.samples).value_or(std::vector<std::string>()).size(); };
  const size_t with = kept();
  const std::string out = js(R"JS(
    const id = 'com.ryanmye.concert-grand-small', q = (t) => document.querySelector(`[data-testid="${t}"]`);
    const until = async (f, ms) => { const end = Date.now() + ms; let v; while (!(v = f()) && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return v; };
    window.__rig.controller.perform.noteOff(60);
    window.__rig.controller.panic();
    window.__rig.ctx.openSettings({ section: 'samples' });
    (await until(() => q(`pack-remove-${id}`), 10000))?.click();
    const asked = (await until(() => q('pack-ask'), 10000))?.textContent;
    q('pack-remove-yes')?.click();
    const back = await until(() => q(`pack-get-${id}`), 30000);
    const said = q('packs-status').textContent;
    window.__rig.ctx.closeSettings();
    return { asked, back: !!back, said };
  )JS", 60000, &e);
  const J gone = J::parse(out).value_or(J());
  row("more-sounds", got["got"].yes() && got["bar"].yes() && got["ids"].size() > 0 && sound > 0.005f && gone["back"].yes() && gone["asked"].str().find("Recycle Bin") != std::string::npos && kept() + 1 == with,
      r.substr(0, 900) + "; it plays: " + std::to_string(sound) + "; " + (e.empty() ? out : e) + "; folders in My Samples " + std::to_string(with) + ", then " + std::to_string(kept()));
  disk::remove(work);
}

}  // namespace rigwin
