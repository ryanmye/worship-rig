#include "net_look.h"

#include <windows.h>

#include <netfw.h>
#include <netlistmgr.h>
#include <wtsapi32.h>

namespace rigwin {
namespace {

template <class T>
struct Ptr {
  T *p = nullptr;
  Ptr() = default;
  Ptr(const Ptr &) = delete;
  Ptr &operator=(const Ptr &) = delete;
  ~Ptr() {
    if (p) p->Release();
  }
  T *operator->() const { return p; }
  explicit operator bool() const { return p != nullptr; }
};

// spelled out: these headers come without a library that has them on every SDK
constexpr GUID kPolicyClass = {0xE2B3C97F, 0x6AE1, 0x41AC, {0x81, 0x7A, 0xF6, 0xF9, 0x21, 0x66, 0xD7, 0xDD}};
constexpr GUID kPolicy = {0x98325047, 0xC671, 0x4174, {0x8D, 0x81, 0xDE, 0xFC, 0xD3, 0xF0, 0x31, 0x86}};
constexpr GUID kRule = {0xAF230D27, 0xBABA, 0x4E42, {0xAC, 0xED, 0xF5, 0x24, 0xF2, 0x2C, 0xFC, 0xE2}};
constexpr GUID kEnumVariant = {0x00020404, 0x0000, 0x0000, {0xC0, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x46}};
constexpr GUID kListClass = {0xDCB00C01, 0x570F, 0x4A9B, {0x8D, 0x69, 0x19, 0x9F, 0xDB, 0xA5, 0x72, 0x3B}};
constexpr GUID kList = {0xDCB00000, 0x570F, 0x4A9B, {0x8D, 0x69, 0x19, 0x9F, 0xDB, 0xA5, 0x72, 0x3B}};

struct Com {
  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  ~Com() {
    if (SUCCEEDED(hr)) CoUninitialize();
  }
};

bool same(BSTR a, const std::wstring &b) {
  if (!a) return false;
  wchar_t full[MAX_PATH * 4];
  const DWORD n = ExpandEnvironmentStringsW(a, full, static_cast<DWORD>(std::size(full)));
  return n && n <= std::size(full) && CompareStringOrdinal(full, -1, b.c_str(), -1, TRUE) == CSTR_EQUAL;
}

std::string firewall(const std::wstring &exe) {
  Ptr<INetFwPolicy2> pol;
  if (FAILED(CoCreateInstance(kPolicyClass, nullptr, CLSCTX_INPROC_SERVER, kPolicy, reinterpret_cast<void **>(&pol.p))) || !pol)
    return "unknown";
  long now = 0;  // the profiles in use: domain 1, private 2, public 4
  if (FAILED(pol->get_CurrentProfileTypes(&now)) || !now) return "unknown";
  bool on = false;
  for (const long one : {1L, 2L, 4L}) {
    VARIANT_BOOL b = VARIANT_FALSE;
    if ((now & one) && SUCCEEDED(pol->get_FirewallEnabled(static_cast<NET_FW_PROFILE_TYPE2>(one), &b)) && b != VARIANT_FALSE) on = true;
  }
  if (!on) return "off";
  Ptr<INetFwRules> rules;
  Ptr<IUnknown> list;
  Ptr<IEnumVARIANT> next;
  if (FAILED(pol->get_Rules(&rules.p)) || !rules || FAILED(rules->get__NewEnum(&list.p)) || !list ||
      FAILED(list->QueryInterface(kEnumVariant, reinterpret_cast<void **>(&next.p))) || !next)
    return "unknown";
  bool allowed = false, blocked = false;
  for (;;) {
    VARIANT v;
    VariantInit(&v);
    ULONG got = 0;
    if (next->Next(1, &v, &got) != S_OK || !got) break;
    Ptr<INetFwRule> r;
    if (v.vt == VT_DISPATCH && v.pdispVal) v.pdispVal->QueryInterface(kRule, reinterpret_cast<void **>(&r.p));
    VariantClear(&v);
    if (!r) continue;
    NET_FW_RULE_DIRECTION dir = NET_FW_RULE_DIR_OUT;
    VARIANT_BOOL in = VARIANT_FALSE;
    long profiles = 0;
    BSTR app = nullptr;
    if (FAILED(r->get_Direction(&dir)) || dir != NET_FW_RULE_DIR_IN || FAILED(r->get_Enabled(&in)) || in == VARIANT_FALSE ||
        FAILED(r->get_Profiles(&profiles)) || !(profiles & now) || FAILED(r->get_ApplicationName(&app)))
      continue;
    if (same(app, exe)) {
      NET_FW_ACTION a = NET_FW_ACTION_BLOCK;
      if (SUCCEEDED(r->get_Action(&a))) (a == NET_FW_ACTION_ALLOW ? allowed : blocked) = true;
    }
    SysFreeString(app);
  }
  return blocked ? "blocked" : allowed ? "allowed" : "none";  // a refusal wins over a permission, as in Windows
}

std::string network() {
  Ptr<INetworkListManager> m;
  if (FAILED(CoCreateInstance(kListClass, nullptr, CLSCTX_ALL, kList, reinterpret_cast<void **>(&m.p))) || !m) return "unknown";
  Ptr<IEnumNetworks> all;
  if (FAILED(m->GetNetworks(NLM_ENUM_NETWORK_CONNECTED, &all.p)) || !all) return "unknown";
  bool any = false, pub = false, dom = false;
  for (;;) {
    Ptr<INetwork> n;
    ULONG got = 0;
    if (all->Next(1, &n.p, &got) != S_OK || !got || !n) break;
    NLM_NETWORK_CATEGORY c = NLM_NETWORK_CATEGORY_PUBLIC;
    if (FAILED(n->GetCategory(&c))) continue;
    any = true;
    if (c == NLM_NETWORK_CATEGORY_PUBLIC) pub = true;
    if (c == NLM_NETWORK_CATEGORY_DOMAIN_AUTHENTICATED) dom = true;
  }
  return !any ? "none" : pub ? "public" : dom ? "domain" : "private";
}

}  // namespace

NetLook lookAtNetwork(const std::wstring &exe) {
  const Com com;
  return {firewall(exe), network()};
}

bool sessionLocked() {
  WTSINFOEXW *i = nullptr;
  DWORD n = 0;
  if (!WTSQuerySessionInformationW(WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTSSessionInfoEx,
                                   reinterpret_cast<LPWSTR *>(&i), &n) || !i)
    return false;
  const bool locked = i->Level == 1 && i->Data.WTSInfoExLevel1.SessionFlags == 0 /* WTS_SESSIONSTATE_LOCK */;
  WTSFreeMemory(i);
  return locked;
}

}  // namespace rigwin
