#include "page.h"

#include <shlwapi.h>

#include <algorithm>

#include "guard_scripts.h"
#include "sha256.h"
#include "webview_options.h"

namespace rigwin {

const char kPluginCsp[] = "default-src 'self'; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; "
                          "form-action 'none'; worker-src 'self'";
static constexpr int kTries = 4;
static constexpr char kWorld[] = "rig-plugin-channel";
static constexpr const char *kTooOld = "Microsoft’s WebView2 on this PC is too old for plugins: update it (Windows Settings › Apps › Microsoft Edge WebView2 Runtime)";

static std::string hex(HRESULT h) {
  char b[32];
  snprintf(b, sizeof b, "0x%08lX", static_cast<unsigned long>(h));
  return b;
}

// ---- the browser ---------------------------------------------------------------------------------------------------

/** No network at all: names resolve to nothing, and whatever connects goes to a proxy that isn't there. */
static std::wstring flags() {
  return std::wstring(kAwake) +
         L" --host-resolver-rules=\"MAP * ~NOTFOUND\" --proxy-server=\"http://127.0.0.1:9\" --proxy-bypass-list=\"<-loopback>\""
         L" --force-webrtc-ip-handling-policy=disable_non_proxied_udp --webrtc-ip-handling-policy=disable_non_proxied_udp"
         L" --disable-quic --disable-background-networking --disable-component-update --disable-sync --no-pings"
         L" --disable-speech-api --disable-speech-synthesis-api --disable-notifications --disable-presentation-api"
         L" --disable-remote-playback-api --autoplay-policy=user-gesture-required";
}

PluginBrowser::PluginBrowser(Setup s) : s_(std::move(s)) {
  // from late 2024 every WebView2 has all that a plugin's page is locked down with; it updates itself on every PC
  CoText v;
  int cmp = -1;
  tooOld_ = FAILED(GetAvailableCoreWebView2BrowserVersionString(nullptr, v.out())) || FAILED(CompareBrowserVersions(v.get(), L"130.0.0.0", &cmp)) || cmp < 0;
}
PluginBrowser::~PluginBrowser() { if (process_) CloseHandle(process_); }

void PluginBrowser::runsAs(DWORD pid) {
  if (!pid || pid == pid_) return;
  if (process_) CloseHandle(process_);
  pid_ = pid;
  process_ = OpenProcess(SYNCHRONIZE, FALSE, pid);
}

/** Its processes end when the last plugin's page closed, or when one of them crashed. What is made of the old one a
 *  moment later fails (0x80010108): then again with a new one, a few times, a little later each time. */
void PluginBrowser::make(HWND parent, const std::wstring &profile, int tries, Made done) {
  if (tooOld_) return done(nullptr, nullptr, kTooOld);
  if (env_) return controller(parent, profile, tries, done);
  if (waiting_.empty() && ending() && std::none_of(pages_.begin(), pages_.end(), [this](const PluginPage *p) { return p->browserPid() == pid_; })) {
    const ULONGLONG now = GetTickCount64();
    if (!waitUntil_) waitUntil_ = now + 3000;
    if (now < waitUntil_) return s_.later(50, [this, parent, profile, tries, done] { make(parent, profile, tries, done); });
  }
  waitUntil_ = 0;
  waiting_.push_back([this, parent, profile, tries, done](std::string why) {
    if (why.empty()) return controller(parent, profile, tries, done);
    if (tries >= kTries) return done(nullptr, nullptr, why);
    s_.later(250 * (tries + 1), [this, parent, profile, tries, done] { make(parent, profile, tries + 1, done); });
  });
  if (waiting_.size() > 1) return;
  const auto options = environmentOptions(flags(), L"rig-plugin", {L"rig-plugin://*"});
  const auto settle = [this](const std::string &why) {
    auto all = std::exchange(waiting_, {});
    for (auto &f : all) f(why);
  };
  const HRESULT h = CreateCoreWebView2EnvironmentWithOptions(
      nullptr, s_.data.c_str(), options.get(),
      on<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>([this, settle](HRESULT r, ICoreWebView2Environment *env) {
        const Com<ICoreWebView2Environment> made(env);
        s_.post([this, settle, r, made] {
          if (FAILED(r) || !made) return settle("the page did not load: the plugins’ browser didn’t start (" + hex(r) + ")");
          env_ = made;
          EventRegistrationToken t;
          if (const auto e5 = made.as<ICoreWebView2Environment5>()) {
            e5->add_BrowserProcessExited(on<ICoreWebView2BrowserProcessExitedEventHandler>([this, mine = made.get()](ICoreWebView2Environment *, ICoreWebView2BrowserProcessExitedEventArgs *) {
              s_.post([this, mine] { if (env_.get() == mine) lost(); });
            }).get(), &t);
          }
          settle("");
        });
      }).get());
  if (FAILED(h)) s_.post([settle, h] { settle("the page did not load: the plugins’ browser didn’t start (" + hex(h) + ")"); });
}

void PluginBrowser::controller(HWND parent, const std::wstring &profile, int tries, const Made &done) {
  const auto env = env_.as<ICoreWebView2Environment10>();
  const auto failed = [this, parent, profile, tries, done, old = env_.get()](HRESULT h) {
    if (env_.get() == old) lost();
    if (tries >= kTries) return done(nullptr, nullptr, "the page did not load: WebView2 made no page for the plugin (" + hex(h) + ")");
    s_.log("plugins: no page (" + hex(h) + "), once more with a new browser");
    s_.later(250 * (tries + 1), [this, parent, profile, tries, done] { make(parent, profile, tries + 1, done); });
  };
  if (!env) return failed(RPC_E_DISCONNECTED);
  Com<ICoreWebView2ControllerOptions> o;
  HRESULT h = env->CreateCoreWebView2ControllerOptions(o.out());
  if (SUCCEEDED(h) && o) h = o->put_ProfileName(profile.c_str());
  if (SUCCEEDED(h) && o) h = o->put_IsInPrivateModeEnabled(TRUE);
  if (FAILED(h) || !o) return failed(FAILED(h) ? h : E_FAIL);
  h = env->CreateCoreWebView2ControllerWithOptions(
      parent, o.get(), on<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>([this, done, failed, by = env_](HRESULT r, ICoreWebView2Controller *c) {
                         const Com<ICoreWebView2Controller> page(c);
                         s_.post([done, failed, r, page, by] {
                           if (FAILED(r) || !page) return failed(FAILED(r) ? r : E_FAIL);
                           done(page, by, "");
                         });
                       }).get());
  if (FAILED(h)) failed(h);
}

// ---- a page --------------------------------------------------------------------------------------------------------

void PluginPage::soon(std::function<void(PluginPage &)> f) {
  b_.s_.post([w = weak_from_this(), f = std::move(f)] {
    if (const auto p = w.lock(); p && !p->closed_) f(*p);
  });
}

void PluginPage::fail(const std::string &why) {
  soon([why](PluginPage &p) { if (p.on_.failed) p.on_.failed(why); });
}

void PluginPage::open() {
  b_.pages_.push_back(this);
  // the profile's name says nothing of the plugin, and a plugin's window is never in its main page's process
  const std::string name = (s_.window ? "w" : "p") + rigplug::sha256(s_.id).substr(0, 40);
  b_.make(s_.parent, wide(name), 0, [w = weak_from_this()](Com<ICoreWebView2Controller> c, const PluginBrowser::Env &by, const std::string &why) {
    const auto p = w.lock();
    if (!p || p->closed_) {
      if (c) c->Close();
      return;
    }
    if (!c) return p->fail(why);
    p->env_ = by;
    p->made(std::move(c));
  });
}

void PluginPage::made(Com<ICoreWebView2Controller> c) {
  ctl_ = std::move(c);
  if (FAILED(ctl_->get_CoreWebView2(web_.out())) || !web_) return fail("WebView2 gave no page for the plugin");
  b_.runsAs(browserPid());
  if (const std::string why = lock(); !why.empty()) return fail(why);
  listen();
  RECT r{0, 0, 320, 240};
  if (s_.window) GetClientRect(s_.parent, &r);  // the window had its size before its page was there: nobody tells it again
  ctl_->put_Bounds(r);
  ctl_->put_IsVisible(!s_.window || !IsIconic(s_.parent));  // the hidden page too: a page that counts as hidden is slowed down
  scripts();
}

std::string PluginPage::lock() {
  constexpr const char *kGone = "the page did not load: its browser went away";  // then it is started again
  Com<ICoreWebView2Settings> s;
  if (FAILED(web_->get_Settings(s.out()))) return kGone;
  const bool dev = b_.s_.devTools;
  s->put_IsWebMessageEnabled(FALSE);
  s->put_AreHostObjectsAllowed(FALSE);
  s->put_AreDefaultScriptDialogsEnabled(FALSE);
  s->put_AreDevToolsEnabled(dev);
  s->put_AreDefaultContextMenusEnabled(s_.window || dev);
  s->put_IsStatusBarEnabled(FALSE);
  s->put_IsZoomControlEnabled(FALSE);
  s->put_IsBuiltInErrorPageEnabled(FALSE);
  const auto s3 = s.as<ICoreWebView2Settings3>();
  const auto s4 = s.as<ICoreWebView2Settings4>();
  const auto s6 = s.as<ICoreWebView2Settings6>();
  const auto s8 = s.as<ICoreWebView2Settings8>();
  const auto w8 = web_.as<ICoreWebView2_8>();
  const auto w18 = web_.as<ICoreWebView2_18>();
  const auto w20 = web_.as<ICoreWebView2_20>();
  const auto w22 = web_.as<ICoreWebView2_22>();
  const auto c4 = ctl_.as<ICoreWebView2Controller4>();
  if (!s3 || !s4 || !s6 || !s8 || !w8 || !w18 || !w20 || !w22 || !c4 || !env_.as<ICoreWebView2Environment13>()) return kGone;
  s3->put_AreBrowserAcceleratorKeysEnabled(dev);
  s4->put_IsGeneralAutofillEnabled(FALSE);
  s4->put_IsPasswordAutosaveEnabled(FALSE);
  s6->put_IsSwipeNavigationEnabled(FALSE);
  s8->put_IsReputationCheckingRequired(FALSE);
  c4->put_AllowExternalDrop(FALSE);
  if (s_.window) c4->put_DefaultBackgroundColor({255, 17, 17, 17});
  BOOL muted = FALSE;
  if (FAILED(w8->put_IsMuted(TRUE)) || FAILED(w8->get_IsMuted(&muted)) || !muted) return kGone;
  // everything any part of the page asks for comes to `request`
  const HRESULT h = w22->AddWebResourceRequestedFilterWithRequestSourceKinds(L"*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
                                                                            COREWEBVIEW2_WEB_RESOURCE_REQUEST_SOURCE_KINDS_ALL);
  return SUCCEEDED(h) ? "" : kGone;
}

void PluginPage::listen() {
  EventRegistrationToken t;
  const auto refused = [this](std::string what) {
    soon([what = what.substr(0, 200)](PluginPage &p) { if (p.on_.refused) p.on_.refused(what); });
  };
  // `this`: the events end with the controller, which close() ends first
  web_->add_WebResourceRequested(on<ICoreWebView2WebResourceRequestedEventHandler>(
      [this](ICoreWebView2 *, ICoreWebView2WebResourceRequestedEventArgs *a) { request(a); }).get(), &t);
  web_->add_NavigationStarting(on<ICoreWebView2NavigationStartingEventHandler>(
      [this, refused](ICoreWebView2 *, ICoreWebView2NavigationStartingEventArgs *a) {
        CoText u;
        a->get_Uri(u.out());
        const std::string url = narrow(u.get());
        if (!navigated_ && url == origin() + s_.path) {
          navigated_ = true;
          return;
        }
        a->put_Cancel(TRUE);
        refused(url);
      }).get(), &t);
  web_->add_FrameNavigationStarting(on<ICoreWebView2NavigationStartingEventHandler>(
      [refused](ICoreWebView2 *, ICoreWebView2NavigationStartingEventArgs *a) {
        CoText u;
        a->get_Uri(u.out());
        a->put_Cancel(TRUE);
        refused("frame " + narrow(u.get()));
      }).get(), &t);
  web_->add_NewWindowRequested(on<ICoreWebView2NewWindowRequestedEventHandler>(
      [refused](ICoreWebView2 *, ICoreWebView2NewWindowRequestedEventArgs *a) {
        CoText u;
        a->get_Uri(u.out());
        a->put_Handled(TRUE);
        refused("window.open " + narrow(u.get()));
      }).get(), &t);
  web_->add_PermissionRequested(on<ICoreWebView2PermissionRequestedEventHandler>(
      [refused](ICoreWebView2 *, ICoreWebView2PermissionRequestedEventArgs *a) {
        COREWEBVIEW2_PERMISSION_KIND k = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
        a->get_PermissionKind(&k);
        a->put_State(COREWEBVIEW2_PERMISSION_STATE_DENY);
        refused("permission " + std::to_string(static_cast<int>(k)));
      }).get(), &t);
  web_.as<ICoreWebView2_4>()->add_DownloadStarting(on<ICoreWebView2DownloadStartingEventHandler>(
      [refused](ICoreWebView2 *, ICoreWebView2DownloadStartingEventArgs *a) {
        a->put_Cancel(TRUE);
        a->put_Handled(TRUE);
        refused("download");
      }).get(), &t);
  web_.as<ICoreWebView2_18>()->add_LaunchingExternalUriScheme(on<ICoreWebView2LaunchingExternalUriSchemeEventHandler>(
      [refused](ICoreWebView2 *, ICoreWebView2LaunchingExternalUriSchemeEventArgs *a) {
        a->put_Cancel(TRUE);
        refused("another program");
      }).get(), &t);
  web_->add_NavigationCompleted(on<ICoreWebView2NavigationCompletedEventHandler>(
      [this](ICoreWebView2 *, ICoreWebView2NavigationCompletedEventArgs *a) {
        BOOL ok = FALSE;
        COREWEBVIEW2_WEB_ERROR_STATUS st = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
        a->get_IsSuccess(&ok);
        a->get_WebErrorStatus(&st);
        if (!ok && st == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED) return;  // one that was refused
        if (!ok) return fail("the page did not load (status " + std::to_string(static_cast<int>(st)) + ")");
        soon([](PluginPage &p) { p.process(0); });
      }).get(), &t);
  web_->add_ProcessFailed(on<ICoreWebView2ProcessFailedEventHandler>(
      [this](ICoreWebView2 *, ICoreWebView2ProcessFailedEventArgs *a) {
        COREWEBVIEW2_PROCESS_FAILED_KIND k = COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED;
        a->get_ProcessFailedKind(&k);
        const bool browser = k == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED;
        if (!browser && k != COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED) return;  // a busy page misses its pong
        soon([browser](PluginPage &p) {
          if (browser && p.b_.env_.get() == p.env_.get()) p.b_.lost();
          p.pid_ = 0;
          if (p.on_.ended) p.on_.ended();
        });
      }).get(), &t);
  if (s_.window) {
    if (const auto w11 = web_.as<ICoreWebView2_11>()) {
      w11->add_ContextMenuRequested(on<ICoreWebView2ContextMenuRequestedEventHandler>(
          [this](ICoreWebView2 *, ICoreWebView2ContextMenuRequestedEventArgs *a) { trimMenu(a); }).get(), &t);
    }
    ctl_->add_AcceleratorKeyPressed(on<ICoreWebView2AcceleratorKeyPressedEventHandler>(
        [this](ICoreWebView2Controller *, ICoreWebView2AcceleratorKeyPressedEventArgs *a) {
          COREWEBVIEW2_KEY_EVENT_KIND k = COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN;
          UINT key = 0;
          COREWEBVIEW2_PHYSICAL_KEY_STATUS ps{};
          a->get_KeyEventKind(&k);
          a->get_VirtualKey(&key);
          a->get_PhysicalKeyStatus(&ps);
          const bool down = k == COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN || k == COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN;
          if (on_.key && on_.key(key, down, ps.WasKeyDown != FALSE)) a->put_Handled(TRUE);
        }).get(), &t);
  }
}

/** Copy and Paste, and nothing of a browser's (Inspect too, with --dev-tools). */
void PluginPage::trimMenu(ICoreWebView2ContextMenuRequestedEventArgs *a) {
  Com<ICoreWebView2ContextMenuItemCollection> all;
  UINT32 n = 0;
  if (FAILED(a->get_MenuItems(all.out())) || FAILED(all->get_Count(&n))) {
    a->put_Handled(TRUE);
    return;
  }
  menu.clear();
  for (UINT32 i = n; i-- > 0;) {
    Com<ICoreWebView2ContextMenuItem> x;
    CoText name;
    if (SUCCEEDED(all->GetValueAtIndex(i, x.out()))) x->get_Name(name.out());
    const std::string s = narrow(name.get());
    if (s == "copy" || s == "paste" || (b_.s_.devTools && s == "inspectElement")) menu = s + " " + menu;
    else all->RemoveValueAtIndex(i);
  }
  if (menu.empty() || b_.quietMenus) a->put_Handled(TRUE);
}

// ---- the scripts and the channel -----------------------------------------------------------------------------------

void PluginPage::cdp(const std::string &method, const std::string &params, std::function<void(bool, std::string)> done) {
  if (!web_) {
    if (done) done(false, "");
    return;
  }
  const HRESULT h = web_->CallDevToolsProtocolMethod(
      wide(method).c_str(), wide(params).c_str(),
      on<ICoreWebView2CallDevToolsProtocolMethodCompletedHandler>([done](HRESULT r, LPCWSTR json) {
        if (done) done(SUCCEEDED(r), narrow(json ? json : L""));
      }).get());
  if (FAILED(h) && done) done(false, "");
}

void PluginPage::onCdp(const wchar_t *event, std::function<void(std::string)> f) {
  Com<ICoreWebView2DevToolsProtocolEventReceiver> r;
  if (FAILED(web_->GetDevToolsProtocolEventReceiver(event, r.out())) || !r) return;
  EventRegistrationToken t;
  r->add_DevToolsProtocolEventReceived(on<ICoreWebView2DevToolsProtocolEventReceivedEventHandler>(
      [f](ICoreWebView2 *, ICoreWebView2DevToolsProtocolEventReceivedEventArgs *a) {
        CoText j;
        if (SUCCEEDED(a->get_ParameterObjectAsJson(j.out()))) f(narrow(j.get()));
      }).get(), &t);
}

/** Everything the page starts with, then its one load. A step that fails means no run. */
void PluginPage::scripts() {
  onCdp(L"Runtime.bindingCalled", [this](const std::string &j) { soon([j](PluginPage &p) { p.binding(j); }); });
  std::string guard = kGuardJs;
  guard.replace(guard.find("__RIG_WINDOW__"), 14, s_.window ? "true" : "false");
  if (b_.bare) guard = "if (window === window.top) rigPluginSeen('{\"rtc\":\"undefined\",\"wt\":\"undefined\",\"md\":\"undefined\",\"sp\":\"undefined\"}');";
  std::string channel = std::string(kChannelBeforeJs) + "\n" + s_.channel;
  if (s_.window) channel += "\n" + std::string(kWindowInputJs);
  const std::vector<std::pair<std::string, J>> steps = {
      {"Page.enable", J::obj()},
      {"Runtime.enable", J::obj()},
      {"Page.setInterceptFileChooserDialog", J::obj({{"enabled", true}})},
      {"Runtime.addBinding", J::obj({{"name", "rigPluginSeen"}})},
      {"Runtime.addBinding", J::obj({{"name", "rigPluginSend"}, {"executionContextName", kWorld}})},
      {"Page.addScriptToEvaluateOnNewDocument", J::obj({{"source", guard}})},
      {"Page.addScriptToEvaluateOnNewDocument", J::obj({{"source", channel}, {"worldName", kWorld}})},
      {"Page.addScriptToEvaluateOnNewDocument", J::obj({{"source", "if (window === window.top) {\n" + s_.page + "\n}"}})},
  };
  const auto left = std::make_shared<size_t>(steps.size());
  for (const auto &[method, params] : steps) {
    cdp(method, params.dump(), [this, w = weak_from_this(), left, name = method](bool ok, const std::string &) {
      const auto p = w.lock();
      if (!p || closed_) return;
      if (!ok) return fail("sandbox: WebView2 has no " + name);
      if (--*left) return;
      soon([](PluginPage &x) {
        if (x.s_.channel.empty() || x.s_.page.empty()) return x.fail("the plugin’s scripts are missing: install Worship Rig again");
        x.web_->Navigate(wide(x.origin() + x.s_.path).c_str());
      });
    });
  }
}

void PluginPage::binding(const std::string &json) {
  const auto m = J::parse(json);
  if (!m) return;
  const std::string &name = (*m)["name"].str();
  const auto body = J::parse((*m)["payload"].str());
  if (!body || !body->isObj()) return;
  if (name == "rigPluginSeen") {  // guard.js, before any other code; the page can't say it again
    if (std::exchange(seen_, true)) return;
    if (on_.up) on_.up(*body);
  } else if (name == "rigPluginSend") {
    channel_ = (*m)["executionContextId"].whole();
    if (on_.frame) on_.frame(*body);
  }
}

void PluginPage::say(const char *in, const std::vector<std::string> &texts, std::function<void()> taken) {
  if (closed_ || !channel_) {
    if (taken) taken();
    return;
  }
  std::string js = "for (const x of [";
  for (const auto &t : texts) js += (js.back() == '[' ? "" : ",") + rigplug::quoted(t);
  js += std::string("]) ") + in + "(x);";
  cdp("Runtime.evaluate", J::obj({{"expression", js}, {"contextId", channel_}, {"silent", true}}).dump(),
      [post = b_.s_.post, taken](bool, const std::string &) { if (taken) post(taken); });
}

void PluginPage::probe(const std::string &js, std::function<void(std::string)> done) {
  cdp("Runtime.evaluate", J::obj({{"expression", js}, {"awaitPromise", true}, {"returnByValue", true}}).dump(),
      [done](bool, const std::string &json) {
        const auto r = J::parse(json);
        done(r ? (*r)["result"]["value"].dump() + (r->has("exceptionDetails") ? " threw " + (*r)["exceptionDetails"].dump().substr(0, 300) : "") : "no answer");
      });
}

void PluginPage::screenshot(const fs::path &png, std::function<void(bool)> done) {
  Com<IStream> file;
  if (!web_ || FAILED(SHCreateStreamOnFileEx(png.c_str(), STGM_CREATE | STGM_READWRITE, FILE_ATTRIBUTE_NORMAL, TRUE, nullptr, file.out()))) return done(false);
  web_->CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, file.get(), on<ICoreWebView2CapturePreviewCompletedHandler>([done, file](HRESULT r) {
    file->Commit(STGC_DEFAULT);
    done(SUCCEEDED(r));
  }).get());
}

// ---- requests ------------------------------------------------------------------------------------------------------

static std::optional<std::string> unescaped(std::string_view s) {
  std::string out;
  for (size_t i = 0; i < s.size(); ++i) {
    if (s[i] != '%') {
      out += s[i];
      continue;
    }
    const auto digit = [&](size_t k) { return k < s.size() ? std::string_view("0123456789abcdef").find(static_cast<char>(tolower(s[k]))) : std::string_view::npos; };
    const size_t a = digit(i + 1), b = digit(i + 2);
    if (a == std::string_view::npos || b == std::string_view::npos || (a | b) == 0) return std::nullopt;
    out += static_cast<char>(a * 16 + b);
    i += 2;
  }
  return out;
}

void PluginPage::request(ICoreWebView2WebResourceRequestedEventArgs *a) {
  Com<ICoreWebView2WebResourceRequest> rq;
  a->get_Request(rq.out());
  CoText u;
  CoText method;
  rq->get_Uri(u.out());
  rq->get_Method(method.out());
  std::string url = narrow(u.get());
  Com<ICoreWebView2Deferral> hold;
  a->GetDeferral(hold.out());
  const Com<ICoreWebView2WebResourceRequestedEventArgs> args(a);
  const auto answer = [w = weak_from_this(), args, hold](const File &f) {
    const auto p = w.lock();
    if (!p || p->closed_) return;
    Com<IStream> body;
    if (!f.body.empty()) *body.out() = SHCreateMemStream(reinterpret_cast<const BYTE *>(f.body.data()), static_cast<UINT>(f.body.size()));
    const std::string head = "Content-Type: " + f.type + "\r\nContent-Length: " + std::to_string(f.body.size()) +
                             "\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nCross-Origin-Resource-Policy: same-origin"
                             + (p->b_.bare ? std::string() : std::string("\r\nContent-Security-Policy: ") + kPluginCsp);
    Com<ICoreWebView2WebResourceResponse> res;
    p->env_->CreateWebResourceResponse(body.get(), f.status, f.status == 200 ? L"OK" : L"No", wide(head).c_str(), res.out());
    if (res) args->put_Response(res.get());
    if (hold) hold->Complete();
  };
  const std::string own = origin();
  if (url.rfind(own + "/", 0) != 0) {
    if (b_.bare) {  // on to the network, if there is one
      hold->Complete();
      return;
    }
    soon([url = url.substr(0, 200)](PluginPage &p) { if (p.on_.refused) p.on_.refused("request " + url); });
    return answer({403, "text/plain", "no"});
  }
  if (narrow(method.get()) != "GET") return answer({405, "text/plain", "GET only"});
  url = url.substr(own.size(), url.find_first_of("?#") - own.size());
  const auto path = unescaped(url);
  if (!path) return answer({404, "text/plain", "not found"});
  s_.serve(*path, answer);
}

// ---- its process ---------------------------------------------------------------------------------------------------

/** The page must be alone in its process, and that process known: it is ended if it outlives the page. */
void PluginPage::process(int tries) {
  UINT32 frame = 0;
  if (const auto w = web_.as<ICoreWebView2_20>()) w->get_FrameId(&frame);
  const auto env = env_.as<ICoreWebView2Environment13>();
  if (!env || !frame) return fail("sandbox: the plugin’s process is unknown");
  env->GetProcessExtendedInfos(on<ICoreWebView2GetProcessExtendedInfosCompletedHandler>(
      [this, w = weak_from_this(), frame, tries](HRESULT, ICoreWebView2ProcessExtendedInfoCollection *all) {
        const auto self = w.lock();
        if (!self || closed_) return;
        DWORD pid = 0;
        int others = 0;
        UINT32 n = 0;
        if (all) all->get_Count(&n);
        for (UINT32 i = 0; i < n && !pid; ++i) {
          Com<ICoreWebView2ProcessExtendedInfo> x;
          Com<ICoreWebView2FrameInfoCollection> fc;
          Com<ICoreWebView2FrameInfoCollectionIterator> it;
          if (FAILED(all->GetValueAtIndex(i, x.out())) || FAILED(x->get_AssociatedFrameInfos(fc.out())) || !fc || FAILED(fc->GetIterator(it.out()))) continue;
          bool mine = false;
          int rest = 0;
          BOOL more = FALSE;
          for (it->get_HasCurrent(&more); more; it->MoveNext(&more)) {
            Com<ICoreWebView2FrameInfo> f;
            it->GetCurrent(f.out());
            UINT32 id = 0;
            COREWEBVIEW2_FRAME_KIND kind = COREWEBVIEW2_FRAME_KIND_UNKNOWN;
            if (const auto f2 = f.as<ICoreWebView2FrameInfo2>()) {
              f2->get_FrameId(&id);
              f2->get_FrameKind(&kind);
            }
            if (id == frame) mine = true;
            else if (kind == COREWEBVIEW2_FRAME_KIND_MAIN_FRAME) ++rest;
          }
          if (!mine) continue;
          Com<ICoreWebView2ProcessInfo> pi;
          INT32 id = 0;
          if (SUCCEEDED(x->get_ProcessInfo(pi.out())) && pi) pi->get_ProcessId(&id);
          pid = static_cast<DWORD>(id);
          others = rest;
        }
        if (!pid && tries < 10) {
          return b_.s_.later(100, [w, tries] { if (const auto p = w.lock(); p && !p->closed_) p->process(tries + 1); });
        }
        if (!pid) return fail("sandbox: the plugin’s process is unknown");
        const bool shared = others > 0 || std::any_of(b_.pages_.begin(), b_.pages_.end(), [&](const PluginPage *p) { return p != this && p->pid_ == pid; });
        if (shared) return fail("sandbox: the plugin’s page shares a process with another page");
        pid_ = pid;
        process_ = OpenProcess(SYNCHRONIZE | PROCESS_TERMINATE, FALSE, pid);
        soon([](PluginPage &p) { if (p.on_.loaded) p.on_.loaded(); });
      }).get());
}

void PluginPage::close(bool now) {
  if (closed_) return;
  closed_ = true;
  std::erase(b_.pages_, this);
  web_.reset();
  if (ctl_) ctl_->Close();
  ctl_.reset();
  const DWORD pid = std::exchange(pid_, 0);
  const HANDLE h = std::exchange(process_, nullptr);
  if (!h) return;
  PluginBrowser *b = &b_;
  // a page in a busy loop can outlive its view
  const auto reap = [b, h, pid] {
    const bool used = std::any_of(b->pages_.begin(), b->pages_.end(), [&](const PluginPage *p) { return p->pid_ == pid; });
    if (!used && WaitForSingleObject(h, 0) == WAIT_TIMEOUT && TerminateProcess(h, 1)) b->s_.log("plugins: ended process " + std::to_string(pid) + ", still busy after its page closed");
    CloseHandle(h);
  };
  if (now) reap();
  else b_.s_.later(2000, reap);
}

}  // namespace rigwin
