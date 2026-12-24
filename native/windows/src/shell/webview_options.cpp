#include "webview_options.h"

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

/** An address with a host, treated as secure, and only the pages of `origins` may ask it for anything. */
class Scheme final : public ICoreWebView2CustomSchemeRegistration, Counted<Scheme> {
 public:
  Scheme(std::wstring name, std::vector<std::wstring> origins) : name_(std::move(name)), origins_(std::move(origins)) {}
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
    *v = coCopy(name_);
    return *v ? S_OK : E_OUTOFMEMORY;
  }
  HRESULT STDMETHODCALLTYPE get_TreatAsSecure(BOOL *v) override { return give(v, TRUE); }
  HRESULT STDMETHODCALLTYPE put_TreatAsSecure(BOOL) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE get_HasAuthorityComponent(BOOL *v) override { return give(v, TRUE); }
  HRESULT STDMETHODCALLTYPE put_HasAuthorityComponent(BOOL) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE GetAllowedOrigins(UINT32 *n, LPWSTR **v) override {
    if (!n || !v) return E_POINTER;
    *n = 0;
    *v = static_cast<LPWSTR *>(CoTaskMemAlloc(sizeof(LPWSTR) * origins_.size()));
    if (!*v) return E_OUTOFMEMORY;
    for (const auto &o : origins_) (*v)[(*n)++] = coCopy(o);
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE SetAllowedOrigins(UINT32, LPCWSTR *) override { return S_OK; }

 private:
  static HRESULT give(BOOL *v, BOOL x) {
    if (!v) return E_POINTER;
    *v = x;
    return S_OK;
  }
  std::wstring name_;
  std::vector<std::wstring> origins_;
};

class Options final : public ICoreWebView2EnvironmentOptions,
                      public ICoreWebView2EnvironmentOptions4,
                      Counted<Options> {
 public:
  Options(std::wstring args, std::wstring scheme, std::vector<std::wstring> origins)
      : args_(std::move(args)), scheme_(std::move(scheme)), origins_(std::move(origins)) {}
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

  HRESULT STDMETHODCALLTYPE get_AdditionalBrowserArguments(LPWSTR *v) override { return give(v, args_.c_str()); }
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
    (*v)[0] = new Scheme(scheme_, origins_);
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
  std::wstring args_, scheme_;
  std::vector<std::wstring> origins_;
};

}  // namespace

Com<ICoreWebView2EnvironmentOptions> environmentOptions(std::wstring args, std::wstring scheme, std::vector<std::wstring> origins) {
  return Com<ICoreWebView2EnvironmentOptions>(new Options(std::move(args), std::move(scheme), std::move(origins)));
}

}  // namespace rigwin
