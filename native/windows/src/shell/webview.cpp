#include "webview.h"

#include <shlwapi.h>

#include <yyjson.h>

namespace rigwin {

namespace {

LPWSTR coCopy(const std::wstring &s) {
  const size_t n = (s.size() + 1) * sizeof(wchar_t);
  auto *p = static_cast<LPWSTR>(CoTaskMemAlloc(n));
  if (p) memcpy(p, s.c_str(), n);
  return p;
}

/** Shared plumbing of the two option objects below (Microsoft's own need WRL). */
template <class Self>
class Counted {
 protected:
  std::atomic<ULONG> n_{0};
  ULONG add() { return ++n_; }
  ULONG drop(Self *s) {
    const ULONG n = --n_;
    if (n == 0) delete s;
    return n;
  }
};

/** rig://app: an address with a host, treated as secure, and only our own pages may ask it for anything. */
class Scheme final : public ICoreWebView2CustomSchemeRegistration, Counted<Scheme> {
 public:
  virtual ~Scheme() = default;
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void **out) override {
    if (!out) return E_POINTER;
    *out = nullptr;
    if (id != __uuidof(IUnknown) && id != __uuidof(ICoreWebView2CustomSchemeRegistration)) return E_NOINTERFACE;
    *out = static_cast<ICoreWebView2CustomSchemeRegistration *>(this);
    AddRef();
    return S_OK;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return add(); }
  ULONG STDMETHODCALLTYPE Release() override { return drop(this); }
  HRESULT STDMETHODCALLTYPE get_SchemeName(LPWSTR *v) override {
    if (!v) return E_POINTER;
    *v = coCopy(L"rig");
    return *v ? S_OK : E_OUTOFMEMORY;
  }
  HRESULT STDMETHODCALLTYPE get_TreatAsSecure(BOOL *v) override { return give(v, TRUE); }
  HRESULT STDMETHODCALLTYPE put_TreatAsSecure(BOOL) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE get_HasAuthorityComponent(BOOL *v) override { return give(v, TRUE); }
  HRESULT STDMETHODCALLTYPE put_HasAuthorityComponent(BOOL) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE GetAllowedOrigins(UINT32 *n, LPWSTR **v) override {
    if (!n || !v) return E_POINTER;
    *n = 0;
    *v = static_cast<LPWSTR *>(CoTaskMemAlloc(sizeof(LPWSTR)));
    if (!*v) return E_OUTOFMEMORY;
    (*v)[0] = coCopy(L"rig://app");
    *n = 1;
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE SetAllowedOrigins(UINT32, LPCWSTR *) override { return S_OK; }

 private:
  static HRESULT give(BOOL *v, BOOL x) {
    if (!v) return E_POINTER;
    *v = x;
    return S_OK;
  }
};

class Options final : public ICoreWebView2EnvironmentOptions,
                      public ICoreWebView2EnvironmentOptions4,
                      Counted<Options> {
 public:
  virtual ~Options() = default;
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void **out) override {
    if (!out) return E_POINTER;
    *out = nullptr;
    if (id == __uuidof(IUnknown) || id == __uuidof(ICoreWebView2EnvironmentOptions)) {
      *out = static_cast<ICoreWebView2EnvironmentOptions *>(this);
    } else if (id == __uuidof(ICoreWebView2EnvironmentOptions4)) {
      *out = static_cast<ICoreWebView2EnvironmentOptions4 *>(this);
    } else {
      return E_NOINTERFACE;
    }
    AddRef();
    return S_OK;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return add(); }
  ULONG STDMETHODCALLTYPE Release() override { return drop(this); }

  // Behind another window or minimised the page keeps its clocks (a set list still counts), and nothing in it needs a
  // click before it may sound: the sound isn't the page's.
  HRESULT STDMETHODCALLTYPE get_AdditionalBrowserArguments(LPWSTR *v) override {
    return give(v, L"--disable-background-timer-throttling --disable-renderer-backgrounding "
                   L"--disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required "
                   L"--disable-features=CalculateNativeWinOcclusion,msSmartScreenProtection");
  }
  HRESULT STDMETHODCALLTYPE put_AdditionalBrowserArguments(LPCWSTR) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE get_Language(LPWSTR *v) override { return give(v, L""); }
  HRESULT STDMETHODCALLTYPE put_Language(LPCWSTR) override { return S_OK; }
  // The oldest runtime we take: 2023's, which has everything used here (custom schemes came with 113)
  HRESULT STDMETHODCALLTYPE get_TargetCompatibleBrowserVersion(LPWSTR *v) override {
    return give(v, L"118.0.2088.41");
  }
  HRESULT STDMETHODCALLTYPE put_TargetCompatibleBrowserVersion(LPCWSTR) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE get_AllowSingleSignOnUsingOSPrimaryAccount(BOOL *v) override {
    if (!v) return E_POINTER;
    *v = FALSE;
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE put_AllowSingleSignOnUsingOSPrimaryAccount(BOOL) override { return S_OK; }

  HRESULT STDMETHODCALLTYPE GetCustomSchemeRegistrations(UINT32 *n,
                                                         ICoreWebView2CustomSchemeRegistration ***v) override {
    if (!n || !v) return E_POINTER;
    *n = 0;
    *v = static_cast<ICoreWebView2CustomSchemeRegistration **>(CoTaskMemAlloc(sizeof(void *)));
    if (!*v) return E_OUTOFMEMORY;
    (*v)[0] = new Scheme();
    (*v)[0]->AddRef();
    *n = 1;
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE SetCustomSchemeRegistrations(UINT32,
                                                         ICoreWebView2CustomSchemeRegistration **) override {
    return S_OK;
  }

 private:
  static HRESULT give(LPWSTR *v, const wchar_t *s) {
    if (!v) return E_POINTER;
    *v = coCopy(s);
    return *v ? S_OK : E_OUTOFMEMORY;
  }
};

std::string hr(HRESULT h) {
  char b[32];
  snprintf(b, sizeof b, "0x%08lX", static_cast<unsigned long>(h));
  return b;
}

const wchar_t *reason(int status) {
  switch (status) {
    case 200: return L"OK";
    case 204: return L"No Content";
    case 206: return L"Partial Content";
    case 404: return L"Not Found";
    default: return L"Error";
  }
}

bool ours(const std::string &url) { return appPath(url).has_value(); }
bool web(const std::string &u) {
  return u.rfind("https://", 0) == 0 || u.rfind("http://", 0) == 0 || u.rfind("mailto:", 0) == 0;
}

}  // namespace

std::string WebView::runtime() {
  CoText v;
  if (FAILED(GetAvailableCoreWebView2BrowserVersionString(nullptr, v.out()))) return "";
  return narrow(v.get());
}

void WebView::start(HWND parent, const fs::path &userData, std::string script, bool devTools,
                    std::function<void(std::string)> done) {
  parent_ = parent;
  devTools_ = devTools;
  const Com<ICoreWebView2EnvironmentOptions> options(new Options());
  const HRESULT h = CreateCoreWebView2EnvironmentWithOptions(
      nullptr, userData.c_str(), options.get(),
      on<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
          [this, script, done](HRESULT r, ICoreWebView2Environment *env) {
            if (FAILED(r) || !env) return done("WebView2 didn't start (" + hr(r) + ")");
            env_ = Com<ICoreWebView2Environment>(env);
            const HRESULT c = env_->CreateCoreWebView2Controller(
                parent_, on<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
                             [this, script, done](HRESULT r2, ICoreWebView2Controller *ctl) {
                               if (FAILED(r2) || !ctl) return done("WebView2 made no page (" + hr(r2) + ")");
                               made(ctl, script, done);
                             }).get());
            if (FAILED(c)) done("WebView2 made no page (" + hr(c) + ")");
          }).get());
  if (FAILED(h)) done("WebView2 didn't start (" + hr(h) + ")");
}

void WebView::made(ICoreWebView2Controller *c, const std::string &script, std::function<void(std::string)> done) {
  ctl_ = Com<ICoreWebView2Controller>(c);
  if (FAILED(ctl_->get_CoreWebView2(web_.out())) || !web_) return done("WebView2 gave no page");
  UINT32 pid = 0;
  web_->get_BrowserProcessId(&pid);
  pid_ = pid;
  lock(devTools_);
  listen();
  RECT r{};
  GetClientRect(parent_, &r);
  resize(r);
  ctl_->put_IsVisible(TRUE);
  const HRESULT h = web_->AddScriptToExecuteOnDocumentCreated(
      wide(script).c_str(), on<ICoreWebView2AddScriptToExecuteOnDocumentCreatedCompletedHandler>(
                                [this, done](HRESULT r2, LPCWSTR) {
                                  if (FAILED(r2)) return done("the page's script was refused (" + hr(r2) + ")");
                                  if (!web_) return done("the page closed again");
                                  load("rig://app/index.html");
                                  done("");
                                }).get());
  if (FAILED(h)) done("the page's script was refused (" + hr(h) + ")");
}

/** An app's page, not a browser's. */
void WebView::lock(bool devTools) {
  Com<ICoreWebView2Settings> s;
  if (FAILED(web_->get_Settings(s.out()))) return;
  s->put_IsWebMessageEnabled(TRUE);
  s->put_AreDevToolsEnabled(devTools);
  s->put_AreDefaultContextMenusEnabled(devTools);
  s->put_IsStatusBarEnabled(FALSE);
  s->put_IsZoomControlEnabled(FALSE);
  s->put_IsBuiltInErrorPageEnabled(FALSE);
  s->put_AreHostObjectsAllowed(FALSE);
  if (const auto s3 = s.as<ICoreWebView2Settings3>()) s3->put_AreBrowserAcceleratorKeysEnabled(devTools);
  if (const auto s4 = s.as<ICoreWebView2Settings4>()) {
    s4->put_IsGeneralAutofillEnabled(FALSE);
    s4->put_IsPasswordAutosaveEnabled(FALSE);
  }
  if (const auto s5 = s.as<ICoreWebView2Settings5>()) s5->put_IsPinchZoomEnabled(FALSE);
  if (const auto s6 = s.as<ICoreWebView2Settings6>()) s6->put_IsSwipeNavigationEnabled(FALSE);
  if (const auto s8 = s.as<ICoreWebView2Settings8>()) s8->put_IsReputationCheckingRequired(FALSE);
  if (const auto c2 = ctl_.as<ICoreWebView2Controller2>()) c2->put_DefaultBackgroundColor({255, 17, 17, 17});
}

void WebView::listen() {
  EventRegistrationToken t;
  web_->add_WebMessageReceived(on<ICoreWebView2WebMessageReceivedEventHandler>(
      [this](ICoreWebView2 *, ICoreWebView2WebMessageReceivedEventArgs *a) { message(a); }).get(), &t);

  web_->AddWebResourceRequestedFilter(L"rig://*", COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL);
  web_->add_WebResourceRequested(on<ICoreWebView2WebResourceRequestedEventHandler>(
      [this](ICoreWebView2 *, ICoreWebView2WebResourceRequestedEventArgs *a) { request(a); }).get(), &t);

  web_->add_NavigationStarting(on<ICoreWebView2NavigationStartingEventHandler>(
      [this](ICoreWebView2 *, ICoreWebView2NavigationStartingEventArgs *a) {
        CoText u;
        a->get_Uri(u.out());
        const std::string url = narrow(u.get());
        if (ours(url)) return;
        a->put_Cancel(TRUE);  // the app's page is the only one there is
        if (web(url) && on_.external) on_.external(url);
        else say("page: a load of " + url.substr(0, 60) + " was refused");
      }).get(), &t);
  web_->add_FrameNavigationStarting(on<ICoreWebView2NavigationStartingEventHandler>(
      [this](ICoreWebView2 *, ICoreWebView2NavigationStartingEventArgs *a) {
        CoText u;
        a->get_Uri(u.out());
        const std::string url = narrow(u.get());
        if (ours(url) || url.rfind("about:", 0) == 0 || url.rfind("blob:", 0) == 0 || url.rfind("data:", 0) == 0) return;
        a->put_Cancel(TRUE);
        say("page: a frame's load of " + url.substr(0, 60) + " was refused");
      }).get(), &t);
  web_->add_NewWindowRequested(on<ICoreWebView2NewWindowRequestedEventHandler>(
      [this](ICoreWebView2 *, ICoreWebView2NewWindowRequestedEventArgs *a) {
        CoText u;
        a->get_Uri(u.out());
        a->put_Handled(TRUE);
        const std::string url = narrow(u.get());
        if (web(url) && on_.external) on_.external(url);
      }).get(), &t);
  web_->add_ContentLoading(on<ICoreWebView2ContentLoadingEventHandler>(
      [this](ICoreWebView2 *, ICoreWebView2ContentLoadingEventArgs *) { if (on_.committed) on_.committed(); }).get(), &t);
  web_->add_NavigationCompleted(on<ICoreWebView2NavigationCompletedEventHandler>(
      [this](ICoreWebView2 *, ICoreWebView2NavigationCompletedEventArgs *a) {
        BOOL ok = FALSE;
        COREWEBVIEW2_WEB_ERROR_STATUS st = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
        a->get_IsSuccess(&ok);
        a->get_WebErrorStatus(&st);
        CoText u;
        if (web_) web_->get_Source(u.out());
        if (st == COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED) return;  // one we refused, or a newer one
        if (on_.loaded) on_.loaded(ok != FALSE, narrow(u.get()), static_cast<int>(st));
      }).get(), &t);
  web_->add_ProcessFailed(on<ICoreWebView2ProcessFailedEventHandler>(
      [this](ICoreWebView2 *, ICoreWebView2ProcessFailedEventArgs *a) {
        COREWEBVIEW2_PROCESS_FAILED_KIND k = COREWEBVIEW2_PROCESS_FAILED_KIND_UNKNOWN_PROCESS_EXITED;
        a->get_ProcessFailedKind(&k);
        const std::string kind = std::to_string(static_cast<int>(k));
        if (k == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED) {
          if (on_.failed) on_.failed(true, "the browser part ended");
        } else if (k == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED) {
          if (on_.failed) on_.failed(false, "the page's process ended");
        } else {
          say("page: helper process trouble, kind " + kind + "; WebView2 mends that itself");
        }
      }).get(), &t);
  web_->add_PermissionRequested(on<ICoreWebView2PermissionRequestedEventHandler>(
      [this](ICoreWebView2 *, ICoreWebView2PermissionRequestedEventArgs *a) {
        COREWEBVIEW2_PERMISSION_KIND k = COREWEBVIEW2_PERMISSION_KIND_UNKNOWN_PERMISSION;
        a->get_PermissionKind(&k);
        const bool paste = k == COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ;  // a chord chart from the clipboard
        a->put_State(paste ? COREWEBVIEW2_PERMISSION_STATE_ALLOW : COREWEBVIEW2_PERMISSION_STATE_DENY);
        if (!paste) say("page: permission " + std::to_string(static_cast<int>(k)) + " was refused");
      }).get(), &t);
  if (const auto w4 = web_.as<ICoreWebView2_4>()) {  // every export goes through saveFile (30-files.js)
    w4->add_DownloadStarting(on<ICoreWebView2DownloadStartingEventHandler>(
        [this](ICoreWebView2 *, ICoreWebView2DownloadStartingEventArgs *a) {
          a->put_Cancel(TRUE);
          a->put_Handled(TRUE);
          say("page: a download was refused");
        }).get(), &t);
  }
}

void WebView::message(ICoreWebView2WebMessageReceivedEventArgs *a) {
  CoText src;
  CoText msg;
  a->get_Source(src.out());
  if (!ours(narrow(src.get())) || FAILED(a->TryGetWebMessageAsString(msg.out()))) return;
  const std::string s = narrow(msg.get());
  if (s.size() < 2) return;
  const std::string_view rest = std::string_view(s).substr(1);
  if (s[0] == 'E') {
    if (on_.engine) on_.engine(rest);
    return;
  }
  const Json j(rest);
  const std::string id = jstr(j.root(), "id");
  if (id.empty()) return;
  if (s[0] == 'S') {
    if (on_.shell) on_.shell(id, jget(j.root(), "b"));
  } else if (s[0] == 'A') {
    const auto it = asks_.find(static_cast<UINT_PTR>(std::strtoull(id.c_str(), nullptr, 10)));
    if (it == asks_.end()) return;
    const Ask k = std::move(it->second);
    KillTimer(parent_, kAskTimer + it->first);
    asks_.erase(it);
    const std::string x = jstr(j.root(), "x");
    k.done(x.empty() ? jtext(jget(j.root(), "v")) : "null", x);
  }
}

void WebView::request(ICoreWebView2WebResourceRequestedEventArgs *a) {
  Com<ICoreWebView2WebResourceRequest> rq;
  a->get_Request(rq.out());
  CoText u;
  rq->get_Uri(u.out());
  std::string range;
  Com<ICoreWebView2HttpRequestHeaders> hs;
  if (SUCCEEDED(rq->get_Headers(hs.out())) && hs) {
    CoText v;
    BOOL has = FALSE;
    if (SUCCEEDED(hs->Contains(L"Range", &has)) && has && SUCCEEDED(hs->GetHeader(L"Range", v.out()))) range = narrow(v.get());
  }
  const std::string url = narrow(u.get());
  const auto path = appPath(url);
  Com<ICoreWebView2Deferral> hold;
  a->GetDeferral(hold.out());
  const Com<ICoreWebView2WebResourceRequestedEventArgs> args(a);
  auto answer = [this, args, hold](const Response &r) {  // UI thread
    if (!env_) return;
    Com<IStream> body;
    if (!r.body.empty()) {
      IStream *raw = SHCreateMemStream(reinterpret_cast<const BYTE *>(r.body.data()), static_cast<UINT>(r.body.size()));
      *body.out() = raw;
    }
    Com<ICoreWebView2WebResourceResponse> res;
    env_->CreateWebResourceResponse(body.get(), r.status, reason(r.status), wide(headerLines(r)).c_str(), res.out());
    if (res) args->put_Response(res.get());
    if (hold) hold->Complete();
  };
  if (!path || !on_.serve) return answer(text(404, "not found"));
  on_.serve(*path, range, answer);
}

void WebView::load(const std::string &url) { if (web_) web_->Navigate(wide(url).c_str()); }
void WebView::resize(const RECT &r) { if (ctl_) ctl_->put_Bounds(r); }
void WebView::moved() { if (ctl_) ctl_->NotifyParentWindowPositionChanged(); }
void WebView::focus() { if (ctl_) ctl_->MoveFocus(COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC); }
void WebView::post(const std::string &json) { if (web_) web_->PostWebMessageAsJson(wide(json).c_str()); }
void WebView::run(const std::string &js) { if (web_) web_->ExecuteScript(wide(js).c_str(), nullptr); }

void WebView::ask(const std::string &body, unsigned ms, std::function<void(std::string, std::string)> done) {
  if (!web_) return done("null", "no page");
  const UINT_PTR id = nextAsk_++;
  asks_[id] = Ask{std::move(done)};
  SetTimer(parent_, kAskTimer + id, ms, nullptr);
  run("window.__rigWin && window.__rigWin.ask('" + std::to_string(id) + "', async () => {" + body + "\n});");
}

void WebView::askTimer(UINT_PTR timer) {
  KillTimer(parent_, timer);
  const auto it = asks_.find(timer - kAskTimer);
  if (it == asks_.end()) return;
  const Ask k = std::move(it->second);
  asks_.erase(it);
  k.done("null", "no answer from the page");
}

void WebView::devtools(const std::string &method, const std::string &params, std::function<void(std::string)> done) {
  if (!web_) return;
  web_->CallDevToolsProtocolMethod(wide(method).c_str(), wide(params).c_str(),
                                   on<ICoreWebView2CallDevToolsProtocolMethodCompletedHandler>(
                                       [done](HRESULT, LPCWSTR json) { if (done) done(narrow(json ? json : L"")); }).get());
}

void WebView::onDevtools(const wchar_t *event, std::function<void(std::string)> f) {
  if (!web_) return;
  Com<ICoreWebView2DevToolsProtocolEventReceiver> r;
  if (FAILED(web_->GetDevToolsProtocolEventReceiver(event, r.out())) || !r) return;
  EventRegistrationToken t;
  r->add_DevToolsProtocolEventReceived(on<ICoreWebView2DevToolsProtocolEventReceivedEventHandler>(
      [f](ICoreWebView2 *, ICoreWebView2DevToolsProtocolEventReceivedEventArgs *a) {
        CoText j;
        if (SUCCEEDED(a->get_ParameterObjectAsJson(j.out()))) f(narrow(j.get()));
      }).get(), &t);
}

void WebView::screenshot(const fs::path &png, std::function<void(bool)> done) {
  IStream *raw = nullptr;
  if (!web_ || FAILED(SHCreateStreamOnFileEx(png.c_str(), STGM_CREATE | STGM_READWRITE, FILE_ATTRIBUTE_NORMAL, TRUE,
                                             nullptr, &raw))) {
    return done(false);
  }
  Com<IStream> file;
  *file.out() = raw;
  const HRESULT h = web_->CapturePreview(COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_PNG, file.get(),
                                         on<ICoreWebView2CapturePreviewCompletedHandler>([done, file](HRESULT r) {
                                           file->Commit(STGC_DEFAULT);
                                           done(SUCCEEDED(r));
                                         }).get());
  if (FAILED(h)) done(false);
}

void WebView::close() {
  for (const auto &[id, a] : asks_) KillTimer(parent_, kAskTimer + id);
  asks_.clear();
  web_.reset();
  if (ctl_) ctl_->Close();
  ctl_.reset();
  env_.reset();
}

bool WebView::waitClosed(DWORD ms) {
  HANDLE p = pid_ ? OpenProcess(SYNCHRONIZE, FALSE, pid_) : nullptr;
  if (!p) return true;
  const ULONGLONG end = GetTickCount64() + ms;
  bool gone = false;
  while (!gone) {
    const ULONGLONG now = GetTickCount64();
    if (now >= end) break;
    const DWORD w = MsgWaitForMultipleObjects(1, &p, FALSE, static_cast<DWORD>(end - now), QS_ALLINPUT);
    if (w == WAIT_OBJECT_0) gone = true;
    MSG m;
    while (!gone && PeekMessageW(&m, nullptr, 0, 0, PM_REMOVE)) {
      TranslateMessage(&m);
      DispatchMessageW(&m);
    }
    if (w == WAIT_FAILED) break;
  }
  CloseHandle(p);
  return gone;
}

}  // namespace rigwin
