#include "recycle.h"

#include <windows.h>

#include <shellapi.h>
#include <shlobj.h>
#include <shobjidl.h>

#include "com.h"

namespace rigwin {
namespace {

/** Hears about each item: what would be destroyed instead of recycled is stopped before anything of it is gone. */
class Watch final : public IFileOperationProgressSink {
 public:
  bool destroyed = false, moved = false;
  HRESULT failed = S_OK;

  HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void **out) override {
    if (id != IID_IUnknown && id != IID_IFileOperationProgressSink) {
      *out = nullptr;
      return E_NOINTERFACE;
    }
    *out = this;
    return S_OK;
  }
  ULONG STDMETHODCALLTYPE AddRef() override { return 2; }  // on the stack, for one PerformOperations
  ULONG STDMETHODCALLTYPE Release() override { return 1; }
  HRESULT STDMETHODCALLTYPE PreDeleteItem(DWORD flags, IShellItem *) override {
    if (flags & TSF_DELETE_RECYCLE_IF_POSSIBLE) return S_OK;
    destroyed = true;
    return E_ABORT;
  }
  HRESULT STDMETHODCALLTYPE PostDeleteItem(DWORD, IShellItem *, HRESULT hr, IShellItem *now) override {
    if (FAILED(hr)) failed = hr;
    else if (now) moved = true;  // its place in the Bin
    return S_OK;
  }
  HRESULT STDMETHODCALLTYPE StartOperations() override { return S_OK; }
  HRESULT STDMETHODCALLTYPE FinishOperations(HRESULT) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE PreRenameItem(DWORD, IShellItem *, LPCWSTR) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE PostRenameItem(DWORD, IShellItem *, LPCWSTR, HRESULT, IShellItem *) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE PreMoveItem(DWORD, IShellItem *, IShellItem *, LPCWSTR) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE PostMoveItem(DWORD, IShellItem *, IShellItem *, LPCWSTR, HRESULT, IShellItem *) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE PreCopyItem(DWORD, IShellItem *, IShellItem *, LPCWSTR) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE PostCopyItem(DWORD, IShellItem *, IShellItem *, LPCWSTR, HRESULT, IShellItem *) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE PreNewItem(DWORD, IShellItem *, LPCWSTR) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE PostNewItem(DWORD, IShellItem *, LPCWSTR, LPCWSTR, DWORD, HRESULT, IShellItem *) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE UpdateProgress(UINT, UINT) override { return S_OK; }
  HRESULT STDMETHODCALLTYPE ResetTimer() override { return S_OK; }
  HRESULT STDMETHODCALLTYPE PauseTimer() override { return S_OK; }
  HRESULT STDMETHODCALLTYPE ResumeTimer() override { return S_OK; }
};

std::string coded(const std::string &s, HRESULT h) {
  char b[16];
  snprintf(b, sizeof b, "0x%08lX", static_cast<unsigned long>(h));
  return s + " (" + b + ")";
}

std::string now(const std::filesystem::path &p) {
  std::wstring from = p.wstring();
  if (from.rfind(L"\\\\?\\UNC\\", 0) == 0) from = L"\\\\" + from.substr(8);
  else if (from.rfind(L"\\\\?\\", 0) == 0) from.erase(0, 4);
  for (wchar_t &c : from) c = c == L'/' ? L'\\' : c;
  Com<IFileOperation> op;
  Com<IShellItem> item;
  HRESULT h = CoCreateInstance(CLSID_FileOperation, nullptr, CLSCTX_ALL, IID_PPV_ARGS(op.out()));
  if (FAILED(h)) return coded("Windows' file service didn't answer", h);
  h = SHCreateItemFromParsingName(from.c_str(), nullptr, IID_PPV_ARGS(item.out()));
  if (FAILED(h)) return coded("Windows can't find it", h);
  op->SetOperationFlags(FOF_NO_UI | FOF_ALLOWUNDO | FOFX_RECYCLEONDELETE | FOFX_EARLYFAILURE);
  Watch w;
  if (FAILED(h = op->DeleteItem(item.get(), &w)) || (FAILED(h = op->PerformOperations()) && !w.destroyed)) {
    return coded(h == HRESULT_FROM_WIN32(ERROR_SHARING_VIOLATION) || h == HRESULT_FROM_WIN32(ERROR_ACCESS_DENIED)
                     ? "another program is using it, or Windows doesn't allow it" : "Windows didn't move it to the Recycle Bin", h);
  }
  BOOL stopped = FALSE;
  op->GetAnyOperationsAborted(&stopped);
  if (w.destroyed) return "the Recycle Bin can't take it (no room, or this disk has none)";
  if (FAILED(w.failed)) return coded("Windows didn't move it to the Recycle Bin", w.failed);
  if (stopped || GetFileAttributesW(p.c_str()) != INVALID_FILE_ATTRIBUTES) return "it stayed where it was";
  return "";
}

}  // namespace

std::string recycle(const std::filesystem::path &p) {
  // the shell's file work wants an apartment of its own; the caller's thread may have none, or another kind
  std::string why;
  HANDLE t = nullptr;
  struct Job {
    const std::filesystem::path &p;
    std::string &why;
  } job{p, why};
  t = CreateThread(nullptr, 0, [](void *v) -> DWORD {
    auto *j = static_cast<Job *>(v);
    const bool com = SUCCEEDED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE));
    j->why = now(j->p);
    if (com) CoUninitialize();
    return 0;
  }, &job, 0, nullptr);
  if (!t) return "Windows gave no thread for it";
  WaitForSingleObject(t, INFINITE);
  CloseHandle(t);
  return why;
}

}  // namespace rigwin
