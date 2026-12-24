// The app's side of its own update (src/update/update.h): what it needs of the app, the page's calls, and the last act.
#include "app.h"
#include "host.h"

namespace rigwin {

using rigplug::J;

void App::opUpdates() {
  rigup::Services s;
  s.version = appVersion();
  s.userAgent = "Worship-Rig/" + appVersion() + " (Windows)";
  s.exeDir = paths_.exeDir;
  s.local = paths_.local;
  s.persist = s.supported = !launch_.selfTest;
  s.post = [this](std::function<void()> f) { post(std::move(f)); };
  s.log = [this](const std::string &t) { log(t); };
  s.openWeb = [this](const std::string &u) { openWeb(u); };
  s.close = [this] { closing(); };
  s.onCheck = [this] { updateCheckGoesOut(); };
  update_ = std::make_unique<rigup::Updates>(std::move(s));
  for (const std::string &m : rigup::Updates::methods())
    ops_[m] = [this, m](yyjson_val *b, Reply reply) { update_->handle(m, J::parse(jtext(b)).value_or(J()), reply); };
}

/** The plugins' catalogue is read with each check, under the same switch. */
void App::updateCheckGoesOut() {
  if (plugins_) plugins_->plugins().refreshCatalogue("the daily check");
}

/** The very last thing the program does: nothing of it may be in the setup's way, its mutexes neither. */
void startSetup(const std::string &command, const fs::path &local) {
  std::wstring c = P(command).native();
  STARTUPINFOW si{};
  si.cb = sizeof si;
  PROCESS_INFORMATION pi{};
  if (CreateProcessW(nullptr, c.data(), nullptr, nullptr, FALSE, DETACHED_PROCESS, nullptr, nullptr, &si, &pi)) {
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    return;
  }
  writeFile(local / "update-result.txt", "failed the setup could not be started (" + std::to_string(GetLastError()) + ")");
  MessageBoxW(nullptr, L"The update could not be started, so nothing was changed. Open Worship Rig again.", L"Worship Rig",
              MB_ICONWARNING | MB_SETFOREGROUND);
}

}  // namespace rigwin
