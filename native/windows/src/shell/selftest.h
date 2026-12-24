// `Worship Rig.exe --self-test --out <folder>`: the app proves itself on a machine nobody watches (no sound card, no
// keyboard, no person). The first process runs no app: it starts the app again for each phase, each with its own time
// limit, so a hang or a crash is a line in the result and never the end of it.
#pragma once
#include <future>
#include <functional>
#include <string>
#include <thread>

#include "files.h"

namespace rigwin {

class App;

/** The conductor: runs the phases, writes <out>/self-test.json and <out>/self-test.txt; 0 = every row passed. */
/** A 16-bit mono WAV of a 220 Hz tone. */
std::string testTone(int seconds);

int runSelfTest(const fs::path &out, const std::string &only = "", const fs::path &macLibrary = {});

/** Inside a phase: drives the app from a thread of its own. */
class SelfTest {
 public:
  explicit SelfTest(App &app);
  ~SelfTest();

 private:
  void run();
  void main();
  void again();
  void lost();
  void sound();
  void mac();
  void feel(const std::string &name = "feel");
  void remote();  // src/remote/selftest_remote.cpp
  void desk();    // src/desk/selftest_desk.cpp
  void files();   // src/files/selftest_files.cpp
  void plugins();  // src/plugins/run/selftest_plugins.cpp
  void ambient();
  void noDrone();
  void store();  // src/plugins/store/selftest_store.cpp
  std::string probe(const std::string &id, const std::string &body, int ms = 15000, bool window = false);
  std::string state(const std::string &id);
  bool becomes(const std::string &id, const std::string &state, int ms);
  void row(const std::string &name, bool ok, const std::string &detail);
  /** On the UI thread; false = it didn't answer in time. */
  bool ui(std::function<void()> f, int ms = 10000);
  /** The value of an async function's body in the page, as JSON ("null" and the reason in `error` when it failed). */
  std::string js(const std::string &body, int ms, std::string *error = nullptr);
  bool until(std::function<bool()> f, int ms);
  bool loaded(int count);
  bool boot(const std::string &rowName, std::string *out = nullptr);
  /** A key pressed and let go in the page: the loudest sample meanwhile. */
  float play(const std::string &row, bool computerKey);
  float loudest(int ms);
  bool picture(const std::string &name);
  void quit();

  App &app_;
  std::thread t_;
};

}  // namespace rigwin
