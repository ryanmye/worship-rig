// The little COM the shell needs: a pointer and a one-method callback made from a lambda.
#pragma once
#include <windows.h>
#include <unknwn.h>

#include <atomic>
#include <string>
#include <utility>

namespace rigwin {

template <class T>
class Com {
 public:
  Com() = default;
  Com(std::nullptr_t) {}
  Com(T *p) : p_(p) { if (p_) p_->AddRef(); }
  Com(const Com &o) : Com(o.p_) {}
  Com(Com &&o) noexcept : p_(std::exchange(o.p_, nullptr)) {}
  ~Com() { reset(); }
  Com &operator=(Com o) noexcept {
    std::swap(p_, o.p_);
    return *this;
  }
  void reset() {
    if (T *p = std::exchange(p_, nullptr)) p->Release();
  }
  T *get() const { return p_; }
  T *operator->() const { return p_; }
  explicit operator bool() const { return p_ != nullptr; }
  /** For an out parameter: lets go of what it held. */
  T **out() {
    reset();
    return &p_;
  }
  template <class U>
  Com<U> as() const {
    Com<U> u;
    if (p_) p_->QueryInterface(__uuidof(U), reinterpret_cast<void **>(u.out()));
    return u;
  }

 private:
  T *p_ = nullptr;
};

/** A string the callee allocated with CoTaskMemAlloc. */
class CoText {
 public:
  ~CoText() { CoTaskMemFree(p_); }
  LPWSTR *out() { return &p_; }
  const wchar_t *get() const { return p_ ? p_ : L""; }

 private:
  LPWSTR p_ = nullptr;
};

template <class I, class F, class M>
class CallbackOf;
template <class I, class F, class... A>
class CallbackOf<I, F, HRESULT (STDMETHODCALLTYPE I::*)(A...)> final : public I {
 public:
  explicit CallbackOf(F f) : f_(std::move(f)) {}
  virtual ~CallbackOf() = default;
  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void **out) override {
    if (!out) return E_POINTER;
    if (id == __uuidof(IUnknown) || id == __uuidof(I)) {
      *out = static_cast<I *>(this);
      AddRef();
      return S_OK;
    }
    *out = nullptr;
    return E_NOINTERFACE;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return ++n_; }
  ULONG STDMETHODCALLTYPE Release() override {
    const ULONG n = --n_;
    if (n == 0) delete this;
    return n;
  }
  HRESULT STDMETHODCALLTYPE Invoke(A... a) override {
    try {
      f_(a...);
      return S_OK;
    } catch (...) {
      return E_FAIL;
    }
  }

 private:
  std::atomic<ULONG> n_{0};
  F f_;
};
/** `on<ICoreWebView2XHandler>([](…){…})`: f takes Invoke's arguments. Held by whoever AddRefs it. */
template <class I, class F>
Com<I> on(F f) {
  return Com<I>(new CallbackOf<I, F, decltype(&I::Invoke)>(std::move(f)));
}

std::wstring wide(std::string_view utf8);
std::string narrow(const wchar_t *w, int n = -1);
inline std::string narrow(const std::wstring &w) { return narrow(w.data(), static_cast<int>(w.size())); }

}  // namespace rigwin
