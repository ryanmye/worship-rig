// A plugin's own window (RigPluginWindows.swift): Rig's title, Esc is PANIC before the page sees it, its place is kept.
// Its page is a second locked one (page.h) with no way to the app but messages for the plugin's main page.
#pragma once
#include <memory>
#include <string>

#include "page.h"
#include "policy.h"

namespace rigwin {

class PluginHost;
class Runner;

class PluginWindow {
 public:
  PluginWindow(PluginHost &h, std::shared_ptr<Runner> r);
  ~PluginWindow();

  /** "" = on its way. */
  std::string open();
  void front();
  /** To the page. "" = on its way, else busy | failed. */
  std::string send(const J &data);
  /** Once. `reason`: what the plugin hears ("" = nothing: its run ends). This object is gone soon after. */
  void close(const std::string &reason);

  bool loaded() const { return loaded_; }
  HWND hwnd() const { return hwnd_; }
  const std::string &id() const { return id_; }
  PluginPage *page() { return page_.get(); }
  const std::string &inputWhy() const { return why_; }  // for the self-test

 private:
  static LRESULT CALLBACK proc(HWND h, UINT m, WPARAM w, LPARAM l);
  LRESULT message(UINT m, WPARAM w, LPARAM l);
  void frame(const J &f);
  bool key(UINT vk, bool down, bool repeat);
  bool hadInput();
  void place();
  void save();

  PluginHost &host_;
  std::shared_ptr<Runner> runner_;
  std::string id_;
  rigplug::WindowSpec spec_;
  HWND hwnd_ = nullptr;
  std::shared_ptr<PluginPage> page_;
  rigplug::WindowInbox inbox_;
  rigplug::WindowQueue outbox_;
  bool checked_ = false, loaded_ = false, closed_ = false, saving_ = false;
  int arrow_ = 0;
  std::string why_;
  ULONGLONG arrowAt_ = 0;
  std::shared_ptr<bool> alive_ = std::make_shared<bool>(true);
};

}  // namespace rigwin
