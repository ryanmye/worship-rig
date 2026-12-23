// Plugins, inside: the three parts that share its state. Everything is on the UI thread but what `bg` sends away.
//   plugins.cpp       the page's methods, the list, approvals, settings, installs (RigPlugins.swift)
//   catalog_host.cpp  the catalogue, installs from it, updates by themselves, folders (RigPluginCatalogHost.swift)
//   packs.cpp         the sounds plugins bring to My Samples (RigPluginPacks.swift)
#pragma once
#include <atomic>
#include <chrono>
#include <map>
#include <memory>
#include <optional>
#include <set>
#include <string>
#include <vector>

#include "autoupdate.h"
#include "catalog.h"
#include "grants.h"
#include "installs.h"
#include "net.h"
#include "pack.h"
#include "queue.h"
#include "store.h"

namespace rigplug {

using Done = std::function<void(std::string why)>;  // "" = it worked

struct Impl {
  Services s;
  Runs &runs;
  std::shared_ptr<Net> net;
  std::shared_ptr<int> alive = std::make_shared<int>(0);  // what comes back later asks whether we are still here
  Writer writer;
  Installs store;
  Queue install, looks, packWork;  // one install at a time; folders looked at; sound packs

  Impl(Services s, Runs &r);
  ~Impl();

  // ---- threads
  /** `work` on `q`, then `then` with what it gave on the UI thread. */
  template <class W, class T>
  void bg(Queue &q, W work, T then) {
    q.run([this, live = std::weak_ptr(alive), work = std::move(work), then = std::move(then)]() mutable {
      auto r = std::make_shared<decltype(work())>(work());
      s.post([live, r, then = std::move(then)]() mutable {
        if (!live.expired()) then(std::move(*r));
      });
    });
  }
  void later(int ms, std::function<void()> f);
  void log(const std::string &m) {
    if (s.log) s.log("plugins: " + m);
  }

  // ---- plugins.cpp
  void launch(bool safeStart);
  void quit();
  bool handle(const std::string &m, const J &body, const std::function<void(std::string)> &reply);
  J list();
  std::string start(const std::string &id, bool byUser);
  std::string notApproved(const Installed &p) const;
  std::string needsSettings(const Installed &p);
  J settingsOf(const Installed &p);
  J approve(const std::string &id, const std::string &version, const J &shown);
  J saveSettings(const std::string &id, const J &body);
  J exports();
  void pushExports();
  void changed();
  void setEnabled(const std::string &id, bool on);
  void progress(const std::string &id, std::int64_t got, std::int64_t total, bool over, bool force);
  using Installed1 = std::function<void(const Result<Installed> &)>;
  /** Stops a running copy, asks `refuse` once more, installs, and tells the catalogue and the packs. */
  void commitStaged(const Staged &st, const std::string &origin, const std::function<Error()> &refuse, const Installed1 &done);
  void installFolder(const fs::path &picked, const std::string &expect, const Installed1 &done);
  void remove(const std::string &id, bool sounds, const std::function<void(std::string why, std::string stayed)> &done);
  bool safeStart_ = false, watching_ = false, changePending_ = false;
  std::optional<std::string> exportsPushed_;
  std::chrono::steady_clock::time_point lastBar_{};

  // ---- catalog_host.cpp
  struct Pending {
    Staged staged;
    autoupdate::Route route;
  };
  /** One download at a time per plugin; stopped by `cancelled`. */
  struct Fetch {
    std::atomic<bool> cancelled{false};
  };
  void loadCatalogue();
  void openedSettings();
  void refresh(const std::string &reason, std::function<void()> done);
  void settle();
  J view();
  J updateInfo(const Installed &p);
  void applyRevocations();
  void installFrom(const std::string &id, const Installed1 &done);
  using Staged1 = std::function<void(const Result<Staged> &)>;
  void fetchPlugin(const Release &r, const Staged1 &done);
  /** A file of ours, on a thread of its own; `done` on the UI thread. */
  std::shared_ptr<Fetch> download(const std::string &url, const fs::path &to, std::int64_t max, int retries,
                                  std::function<void(std::int64_t)> bar, Done done);
  std::set<std::string> folderIds();
  autoupdate::Route route(const Installed &p);
  std::optional<bool> autoUpdate(const Installed &p);
  bool setAutoUpdate(const std::string &id, bool on);
  bool folderChanged(const Installed &p);
  void installedNow(const std::string &id);
  void dropPending(const std::string &id);
  void examineFolders(std::function<void()> done);
  autoupdate::Verdict verdict(const Staged &st, autoupdate::Route r);
  void offer(const Staged &st, autoupdate::Route r, const std::function<void()> &then);
  void checkFolders();
  void lookAt(const Installed &p, const fs::path &dir);
  void lookLater(const std::string &id, double seconds);
  void take(const Installed &p, const fs::path &dir, const files::Look &seen, const std::string &version);
  void planUpdates();
  void nextUpdate(std::vector<std::string> todo);
  void scheduleQuiet();
  void tryQuiet();
  void applyPending();
  void applyOne(const std::string &id);
  std::int64_t soundsToCome(const Release &r) { return r.pack && store.flag(r.id, "pack") != false ? r.pack->size : 0; }
  std::int64_t takeDownloaded(const std::string &id);
  std::string catalogueUrl, testOrigin;
  std::optional<Catalog> current;
  std::optional<std::int64_t> lastSeq;
  std::string lastDigest;
  double fetchedAt = 0;
  Error lastError;
  bool fetching = false;
  std::vector<std::function<void()>> waiters;
  std::optional<std::chrono::steady_clock::time_point> lastNetwork;
  std::map<std::string, std::shared_ptr<Fetch>> installing;
  std::map<std::string, Pending> pending;
  std::map<std::string, std::string> needsOK;  // id -> version that asks for more
  std::map<std::string, std::pair<std::string, bool>> untouched;  // id -> which install, and the answer
  std::map<std::string, autoupdate::FolderWatch> watches;
  std::map<std::string, std::string> stamps;
  std::set<std::string> looking, bars, updating;
  std::map<std::string, int> lookAgain;
  std::map<std::string, std::int64_t> downloaded;
  bool quietOn = false, folderTimer = false;
  int quietPoll = 30000;

  // ---- packs.cpp
  struct Job {
    std::string id;
    PackSpec spec;
    bool automatic = false;  // quietly, into place at a quiet moment; false once the user asks for it too
    std::int64_t base = 0, got = 0, total = 0;
    std::shared_ptr<Fetch> fetch;
    bool cancelled = false;
    std::vector<Done> done;
  };
  using JobPtr = std::shared_ptr<Job>;
  struct Held {
    PackSpec spec;
    fs::path work, to;
    pack::Ready ready;
  };
  struct Seen {
    std::string files;
    pack::Found found = pack::Found::none;
  };
  fs::path place(const std::string &name);
  std::optional<pack::Record> packRecord(const std::string &id);
  void setPackRecord(const std::string &id, const std::optional<pack::Record> &r);
  void launchPacks();
  void examinePacks(const std::string &only, std::function<void()> done);
  std::string packState(const std::string &id, const PackSpec &sp);
  J packInfo(const Installed &p);
  J packBrief(const std::string &id, const Manifest &m);
  std::optional<fs::path> beside(const Installed &p, const PackSpec &sp, const std::optional<fs::path> &source);
  void getPack(const std::string &id, bool automatic, bool replace, std::int64_t base, const Done &done);
  void askForPack(const std::string &id, const std::function<void(std::string)> &answer);
  void followPack(const std::string &id);
  void preparePack(const Staged &st, const std::function<void()> &done);
  void beginPack(const std::string &id, const PackSpec &sp, bool isSigned, const std::optional<fs::path> &from, bool automatic,
                 bool replace, std::int64_t base, const Done &done);
  void fetchPack(const JobPtr &j, bool isSigned, const std::optional<fs::path> &from, const fs::path &to, bool replace);
  void packCame(const JobPtr &j, const fs::path &work, const fs::path &to, bool replace,
                std::function<Result<pack::Ready>()> unpack);
  void failPack(const JobPtr &j, const fs::path &work, const std::string &why);
  void endPack(const JobPtr &j, const std::string &why, bool quiet = false);
  void putHeld(const std::string &id, const std::function<void()> &done);
  void putPack(const std::string &id, const Held &h, bool replace, const Done &done);
  void dropHeld(const std::string &id, const PackSpec *unless = nullptr);
  void cancelPack(const std::string &id);
  void removePack(const std::string &id, bool sounds, const Done &done);
  void planPacks();
  void barOf(const Job &j, bool force, bool over);
  void tellPack(const std::string &id);
  void packInstruments(const std::string &id, const std::function<void(std::string)> &reply);
  std::map<std::string, JobPtr> jobs;
  std::map<std::string, Held> held;
  std::map<std::string, Seen> found;
  std::map<std::string, std::string> failed, told;
  std::map<std::string, pack::Record> records;
};

}  // namespace rigplug
