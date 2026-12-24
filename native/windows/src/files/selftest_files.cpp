// The self-test's rows for files a person brings: by the button, dropped on the window (the browser's own drag, with real
// paths), a library, a song and a chart too, and Delete sounds. The main phase; its Recycle Bin is a folder.
#include <windows.h>

#include <yyjson.h>

#include <cmath>
#include <future>

#include "app.h"
#include "selftest.h"

namespace rigwin {
namespace {

std::string le(uint32_t v, int n) {
  std::string s;
  for (int k = 0; k < n; ++k) s += static_cast<char>(v >> (8 * k));
  return s;
}

std::string wav(double hz) {
  std::string d;
  for (int i = 0; i < 22050; ++i) d += le(static_cast<uint32_t>(static_cast<int>(12000 * std::sin(2 * 3.14159265358979 * hz * i / 44100))), 2);
  const auto n = static_cast<uint32_t>(d.size());
  return "RIFF" + le(36 + n, 4) + "WAVEfmt " + le(16, 4) + le(1, 2) + le(1, 2) + le(44100, 4) + le(88200, 4) + le(2, 2) + le(16, 2) + "data" + le(n, 4) + d;
}

std::string list(const std::string &id, const std::string &name) {
  return R"({"instruments":[{"id":")" + id + R"(","name":")" + name + R"(","ext":"wav","layers":[{"dir":"v1","notes":["C4"]}]}]})";
}

/** A zip nobody compressed. */
std::string zipOf(const std::vector<std::pair<std::string, std::string>> &files) {
  std::string out;
  std::string dir;
  for (const auto &[name, data] : files) {
    uint32_t crc = ~0u;
    for (const char c : data) {
      crc ^= static_cast<unsigned char>(c);
      for (int k = 0; k < 8; ++k) crc = crc & 1 ? crc >> 1 ^ 0xEDB88320 : crc >> 1;
    }
    crc = ~crc;
    const auto n = static_cast<uint32_t>(data.size());
    const auto w = static_cast<uint32_t>(name.size());
    const auto at = static_cast<uint32_t>(out.size());
    const std::string same = le(20, 2) + le(0x800, 2) + le(0, 6) + le(crc, 4) + le(n, 4) + le(n, 4) + le(w, 2) + le(0, 2);
    out += "PK\3\4" + same + name + data;
    dir += "PK\1\2" + le(20, 2) + same + le(0, 10) + le(at, 4) + name;
  }
  const auto count = static_cast<uint32_t>(files.size());
  const std::string end = "PK\5\6" + le(0, 4) + le(count, 2) + le(count, 2) + le(static_cast<uint32_t>(dir.size()), 4) + le(static_cast<uint32_t>(out.size()), 4) + le(0, 2);
  return out + dir + end;
}

}  // namespace

void SelfTest::files() {
  std::string e;
  const fs::path root = app_.paths_.data;
  const auto put = [](const fs::path &p, const std::string &bytes) {
    std::error_code ec;
    fs::create_directories(p.parent_path(), ec);
    writeFile(p, bytes);
  };
  const auto pack = [&](const fs::path &p, const std::string &id, const std::string &name, double hz) {
    put(p / "manifest.json", list(id, name));
    put(p / "v1" / "C4.wav", wav(hz));
  };
  // what My Samples has now, by id, as the instrument picker sees it
  const std::string mine = "window.__rig.engine.listInstruments().map((x) => x.ref && x.ref.id).filter((x) => String(x).startsWith('user:'))";
  const auto asked = [this] {
    std::string s;
    ui([&] { s = app_.asked_.empty() ? "" : app_.asked_.back(); });
    return s;
  };

  // ---- the buttons in Settings
  pack(root / P("Packs \xC3\x9C") / P("Fl\xC3\xBCgel"), "st-one", "Eins", 262);
  std::string r = js("const x = await window.rig.addSamples('folder'); return { x, has: " + mine + ".includes('user:st-one') };", 20000, &e);
  row("add-folder", r.find("\"has\":true") != std::string::npos && r.find("is in My Samples") != std::string::npos, e.empty() ? r : e);
  put(root / P("Pack \xC3\x9C.zip"), zipOf({{"Tief/manifest.json", list("st-two", "Zwei")}, {"Tief/v1/C4.wav", wav(131)}, {"__MACOSX/Tief/._x", "x"}}));
  r = js("const x = await window.rig.addSamples('zip'); return { x, has: " + mine + ".includes('user:st-two') };", 20000, &e);
  row("add-zip", r.find("\"has\":true") != std::string::npos, e.empty() ? r : e);

  // ---- dropped on the window
  const auto drop = [this](const std::vector<fs::path> &files) {
    std::string list;
    for (const fs::path &p : files) list += (list.empty() ? "" : ",") + q(U(p));
    std::string said;
    for (const char *type : {"dragEnter", "dragOver", "drop"}) {
      auto done = std::make_shared<std::promise<std::string>>();
      auto f = done->get_future();
      ui([&] {
        app_.web_.devtools("Input.dispatchDragEvent", std::string("{\"type\":\"") + type + R"(","x":400,"y":300,"data":{"items":[],"files":[)" + list +
                           R"(],"dragOperationsMask":1}})", [done](std::string s) { done->set_value(std::move(s)); });
      });
      said += std::string(type) + " " + (f.wait_for(std::chrono::seconds(5)) == std::future_status::ready ? f.get() : "no answer") + "; ";
    }
    return said;
  };
  const auto waitJs = [&](const std::string &cond, int seconds = 15) {
    return js("const end = Date.now() + " + std::to_string(seconds * 1000) + "; let x = null; while (!(x = await (async () => (" + cond +
              "))()) && Date.now() < end) await new Promise((r) => setTimeout(r, 100)); return x;", seconds * 1000 + 5000, &e);
  };
  pack(root / "drop" / P("Gro\xC3\x9F"), "st-three", "Drei", 392);
  std::string how = drop({root / "drop" / P("Gro\xC3\x9F")});
  r = waitJs(mine + ".includes('user:st-three')");
  row("drop-folder", r == "true", e.empty() ? how + r : e);
  put(root / "drop" / "Vier.zip", zipOf({{"manifest.json", list("st-four", "Vier")}, {"v1/C4.wav", wav(330)}}));
  how = drop({root / "drop" / "Vier.zip"});
  r = waitJs(mine + ".includes('user:st-four')");
  row("drop-zip", r == "true", e.empty() ? how + r : e);

  // another one of the same name: the app asks, the old one goes to the Bin
  pack(root / "again" / P("Gro\xC3\x9F"), "st-three", "Drei", 440);
  put(root / "again" / P("Gro\xC3\x9F") / "note.txt", "new");
  ui([&] { app_.answer_ = 0; });
  drop({root / "again" / P("Gro\xC3\x9F")});
  const fs::path home = app_.paths_.samples / P("Gro\xC3\x9F");
  std::error_code ec;
  const bool replaced = until([&] { return fs::exists(home / "note.txt", ec); }, 15000);
  row("drop-replace", replaced && asked().find("Replace") != std::string::npos && fs::exists(root / "Recycle Bin", ec), asked());

  // a folder of pads, and back to the one before
  fs::path pads;
  ui([&] { pads = app_.pads_; });
  const std::string padsBefore = js("return window.__rig.store.get().settings.padFolder;", 5000);
  put(root / "drop" / "Neue Pads" / "Warm - D.wav", wav(147));
  drop({root / "drop" / "Neue Pads"});
  r = waitJs("(window.__rig.store.get().settings.padFolder || {}).name === 'Neue Pads' && (await window.rig.listPads()).length === 1");
  row("drop-pads", r == "true" && asked().find("My Pads") != std::string::npos, e.empty() ? r + ", " + asked() : e);
  ui([&] {
    app_.setPads(pads);
    app_.saveSettings();
  });
  js("window.__rig.store.set('settings.padFolder', " + (padsBefore.empty() ? "null" : padsBefore) + "); await window.__rig.controller.reloadPads();", 5000);

  // a song, a library and a chart
  put(root / "drop" / "lied.rig-song.json",
      js("const s = window.__rig.store; const x = JSON.parse(s.exportSong(s.currentSong().id)); x.song.name = 'Aus der Datei'; return x;", 5000));
  drop({root / "drop" / "lied.rig-song.json"});
  r = waitJs("Object.values(window.__rig.store.get().songs).some((s) => s.name === 'Aus der Datei')");
  row("drop-song", r == "true", e.empty() ? r : e);
  put(root / "drop" / "bibliothek.json",
      js("const x = JSON.parse(window.__rig.store.exportJSON()); const l = Array.isArray(x.songs) ? x.songs : Object.values(x.songs);"
         "l[0].name = 'Aus der Bibliothek'; return x;", 5000));
  drop({root / "drop" / "bibliothek.json"});
  r = waitJs("(document.querySelector('[data-testid=\"import-device-go\"]') || { click() {} }).click(), Object.values(window.__rig.store.get().songs).some((s) => s.name.startsWith('Aus der Bibliothek'))");
  row("drop-library", r == "true", (e.empty() ? r : e) + ", through Settings' own import field");
  js("window.__rig.ctx.closeSettings();", 5000);
  put(root / "drop" / "akkorde.cho", "{title: Probe}\n[G]Ein [D]Lied aus der [G]Datei\n");
  drop({root / "drop" / "akkorde.cho"});
  r = waitJs("(document.querySelector('[data-testid=\"v6-ce-text\"]') || {}).value || ''");
  picture("drop-chart");
  js("document.querySelector('[data-testid=\"v6-ce-cancel\"]')?.click();", 5000);
  row("drop-chart", r.find("aus der [G]Datei") != std::string::npos, e.empty() ? r.substr(0, 300) : e);

  // under Perform Lock nothing comes in
  js("window.__rig.store.set('settings.performLock', true);", 5000);
  pack(root / "drop" / "Gesperrt", "st-locked", "Nein", 200);
  drop({root / "drop" / "Gesperrt"});
  std::this_thread::sleep_for(std::chrono::seconds(1));
  js("window.__rig.store.set('settings.performLock', false);", 5000);
  row("drop-locked", !fs::exists(app_.paths_.samples / "Gesperrt", ec), "Perform Lock keeps it out");

  // ---- Delete sounds: into the test's own Bin
  r = js(R"JS(
    const l = await window.rig.deletableSamples();
    const ids = l.instruments.map((x) => x.id).filter((x) => /user:st-(two|four)/.test(x));
    const d = await window.rig.trashUserSamples(ids);
    await window.__rig.controller.rescanUserSamples();
    return { listed: l.instruments.length, blocked: l.instruments.filter((x) => x.blocked).length, asked: ids.length, trashed: (d.trashed || []).length,
      why: d.refused, errors: d.errors, left: )JS" + mine + "};", 20000, &e);
  const Json d(r);
  int inBin = 0;
  for (fs::directory_iterator it(root / "Recycle Bin", ec), end; !ec && it != end; it.increment(ec)) ++inBin;
  row("delete-sounds", jnum(d.root(), "asked") == 2 && jnum(d.root(), "trashed") == 2 && jnum(d.root(), "blocked") == 0 && inBin == 3 &&
          r.find("user:st-four") == std::string::npos && r.find("user:st-three") != std::string::npos,
      (e.empty() ? r : e) + ", " + std::to_string(inBin) + " folders in the test's Bin");
  js("window.__rig.ctx.openSettings({ section: 'samples' }); await new Promise((r) => setTimeout(r, 600));"
     "document.querySelector('[data-testid=\"del-open\"]').click(); await new Promise((r) => setTimeout(r, 800));", 5000, &e);
  picture("delete-sounds");
  r = js("const t = document.querySelector('[data-testid=\"del-dialog\"]').innerText; document.querySelector('[data-testid=\"del-close\"]').click();"
         "window.__rig.ctx.closeSettings(); return t;", 5000, &e);
  row("delete-words", r.find("Recycle Bin") != std::string::npos && r.find("Trash") == std::string::npos && r.find("Drei") != std::string::npos, e.empty() ? r : e);
}

}  // namespace rigwin
