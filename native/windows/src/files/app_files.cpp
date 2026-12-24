// The App's side of src/files: sound packs and pad folders a person brings, and Delete sounds.
#include <windows.h>

#include <shobjidl.h>

#include <future>
#include <memory>

#include <yyjson.h>

#include <rig/rig_hostkit.h>

#include "app.h"
#include "recycle.h"

namespace rigwin {

using rigplug::J;

static std::string take(char *hostkit) {
  std::string s = hostkit ? hostkit : "";
  rig_hostkit_free(hostkit);
  return s;
}

/** The self-test has a folder of its own for it: the person's Recycle Bin is not a test's. */
std::string App::trash(const fs::path &p) {
  if (!launch_.selfTest) return recycle(p);
  std::error_code ec;
  const fs::path bin = paths_.data / "Recycle Bin";
  fs::create_directories(bin, ec);
  for (int i = 0; i < 1000; ++i) {
    const fs::path to = bin / fs::path(std::to_wstring(i) + L" " + p.filename().wstring());
    if (fs::exists(to, ec)) continue;
    fs::rename(p, to, ec);
    return ec ? ec.message() : "";
  }
  return "the test's bin is full";
}

bool App::askFrom(std::function<bool()> onUi) {
  auto p = std::make_shared<std::promise<bool>>();
  auto f = p->get_future();
  post([this, p, onUi] { p->set_value(!finished_ && onUi()); });
  while (f.wait_for(std::chrono::milliseconds(100)) != std::future_status::ready)
    if (ending_) return false;
  return f.get();
}

static fs::path chooseSamples(HWND owner, bool zip) {
  Com<IFileOpenDialog> d;
  if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(d.out())))) return {};
  DWORD o = 0;
  d->GetOptions(&o);
  d->SetOptions(o | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | (zip ? FOS_FILEMUSTEXIST : FOS_PICKFOLDERS));
  const COMDLG_FILTERSPEC f{L"Zip files", L"*.zip"};
  if (zip) d->SetFileTypes(1, &f);
  d->SetTitle(zip ? L"Choose the zip with the sound pack" : L"Choose the folder of the sound pack, or one that holds several");
  d->SetOkButtonLabel(L"Add");
  Com<IShellItem> it;
  if (FAILED(d->Show(owner)) || FAILED(d->GetResult(it.out()))) return {};
  CoText p;
  return SUCCEEDED(it->GetDisplayName(SIGDN_FILESYSPATH, p.out())) ? fs::path(p.get()) : fs::path();
}

/** {said, bad, added, songs} or {pads:{path,name}, said}. The copying is the worker's; only the questions are here. */
void App::bringIn(std::vector<fs::path> from, Reply reply) {
  bring_.run([this, from = std::move(from), reply] {
    bring::Tools t;
    t.replace = [this](const std::string &name) {
      return askFrom([this, name] {
        return ask(L"Replace “" + wide(name) + L"”?", L"My Samples has another folder of that name. It would go to the Recycle Bin, "
                   L"and songs that use its sounds would play the new ones.", {L"Replace", L"Keep the one I have"}) == 0;
      });
    };
    t.recycle = [this](const fs::path &p) { return trash(p); };
    std::vector<bring::Did> all;
    fs::path pads;
    for (const fs::path &p : from) {
      const bring::Seen s = bring::look(p, paths_.samples, ending_);
      if (s.pads && pads.empty()) pads = p;
      if (!s.why.empty()) all.push_back({U(p.filename()), bring::Did::refused, s.why});
      for (const bring::Pack &x : s.packs) all.push_back(bring::put(x, paths_.samples, t, ending_));
    }
    for (const bring::Did &d : all) log("My Samples: " + d.name + ": " + (d.why.empty() ? std::to_string(d.sounds) + " sounds" : d.why));
    if (!pads.empty()) {
      const bool yes = askFrom([this, pads] {
        return ask(L"Use “" + pads.filename().wstring() + L"” as My Pads?", L"It holds sound files, but no sound pack. The drone’s My Pads "
                   L"sound plays the files of one folder, matched by the key in their names. The files stay where they are.",
                   {L"Use as My Pads", L"Cancel"}) == 0;
      });
      if (yes) {
        return post([this, pads, all, reply] {
          if (finished_) return;
          setPads(pads);
          saveSettings();
          reply(J::obj({{"pads", J::obj({{"path", U(pads)}, {"name", U(pads.filename())}})}, {"said", bring::said(all)}}).dump());
        });
      }
    }
    int added = 0;
    bool songs = false;
    bool bad = false;
    for (const bring::Did &d : all) {
      const bool in = d.how == bring::Did::added || d.how == bring::Did::replaced;
      added += in;
      songs = songs || (in && d.songs);
      bad = bad || d.how == bring::Did::refused;
    }
    const std::string out = all.empty() ? "{\"canceled\":true}"
                                        : J::obj({{"said", bring::said(all)}, {"bad", bad}, {"added", added}, {"songs", songs}}).dump();
    post([this, out, reply] {
      if (!finished_) reply(out);
    });
  });
}

void App::opBring() {
  ops_["addSamples"] = [this](yyjson_val *b, Reply reply) {
    const bool zip = jstr(b, "kind") == "zip";
    const fs::path p = launch_.selfTest ? paths_.data / P(zip ? "Pack \xC3\x9C.zip" : "Packs \xC3\x9C") : chooseSamples(hwnd_, zip);
    if (p.empty()) return reply("{\"canceled\":true}");
    bringIn({p}, reply);
  };
  ops_["addDropped"] = [this](yyjson_val *b, Reply reply) {
    const auto it = withCall_.find(jstr(b, "files"));
    std::vector<fs::path> from = it == withCall_.end() ? std::vector<fs::path>() : std::move(it->second);
    withCall_.clear();
    if (from.empty()) return reply(err("Windows didn’t say where that is. Use “Add a folder…” in Settings › Sounds & Samples"));
    bringIn(std::move(from), reply);
  };

  // Settings › Sounds & Samples › Delete sounds…: the core looks each id up again and checks every path (sample_delete.h)
  const auto protectedPaths = [this] {
    std::vector<std::string> p = {q(U(paths_.exeDir)), q(U(paths_.data)), q(U(paths_.local))};
    if (!pads_.empty()) p.push_back(q(U(pads_)));
    return arr(p);
  };
  // the core's reasons name the Mac's Trash
  const auto words = [](std::string s) {
    for (std::size_t at = 0; (at = s.find("the Trash", at)) != std::string::npos; at += 15) s.replace(at, 9, "the Recycle Bin");
    return obj({{"json", q(s)}});
  };
  ops_["deletableSamples"] = [this, protectedPaths, words](yyjson_val *, Reply reply) {
    const std::string keep = protectedPaths();
    worker_.run([this, keep, words, reply] {
      const std::string s = take(rig_hostkit_deletable_samples(rootsJson().c_str(), keep.c_str()));
      post([reply, words, s] { reply(s.empty() ? err("out of memory") : words(s)); });
    });
  };
  ops_["trashUserSamples"] = [this, protectedPaths, words](yyjson_val *b, Reply reply) {
    const std::string keep = protectedPaths();
    const std::string ids = yyjson_is_arr(jget(b, "ids")) ? jtext(jget(b, "ids")) : "[]";
    worker_.run([this, keep, ids, words, reply] {
      const std::string s = take(rig_hostkit_trash_samples(rootsJson().c_str(), ids.c_str(), keep.c_str(), [](const char *path, char *why, size_t cap, void *self) {
        const std::string no = static_cast<App *>(self)->trash(fs::path(P(path)).make_preferred());
        if (cap) snprintf(why, cap, "%s", no.c_str());
        return no.empty() ? 0 : 1;
      }, this));
      log("My Samples: delete " + ids.substr(0, 500) + ": " + s.substr(0, 1000));
      post([reply, words, s] { reply(s.empty() ? err("out of memory") : words(s)); });
    });
  };

  // the pad folder an imported library names, when it is there on this PC (RigPads.swift, D54)
  ops_["usePadFolder"] = [this](yyjson_val *b, Reply reply) {
    const std::string s = jstr(b, "path");
    const fs::path p = P(s).make_preferred();
    std::error_code ec;
    if (s.empty() || s.size() > 1024 || s.find('\0') != std::string::npos || !p.is_absolute() || p.root_name().wstring().size() != 2) return reply(err("not allowed"));
    if (!fs::is_directory(p, ec)) return reply(err("missing"));
    setPads(p.lexically_normal());
    saveSettings();
    reply(obj({{"path", q(U(pads_))}, {"name", q(U(pads_.filename()))}}));
  };
}

}  // namespace rigwin
