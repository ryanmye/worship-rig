// TLS for a plugin's wss and https: Schannel, Windows' own. The certificate is judged by Windows for the URL's host, as in
// a browser (CERT_CHAIN_POLICY_SSL); it is not asked whether it was withdrawn, as the Mac doesn't either.
#define WIN32_LEAN_AND_MEAN
#define SECURITY_WIN32
#define SCHANNEL_USE_BLACKLISTS
#include <windows.h>
#include <winternl.h>

#include <schannel.h>
#include <security.h>
#include <wincrypt.h>

#include <algorithm>

#include "net_wire.h"

namespace rigplug::net {

namespace {

std::string code(const char *what, long e) {
  char b[96];
  snprintf(b, sizeof b, "%s (0x%08lX)", what, static_cast<unsigned long>(e));
  return b;
}

/** "" = Windows trusts it for this host. */
std::string judge(PCCERT_CONTEXT cert, const std::wstring &host, const std::string &testRoot) {
  HCERTCHAINENGINE engine = nullptr;
  HCERTSTORE only = nullptr;
  if (!testRoot.empty()) {
    only = CertOpenStore(CERT_STORE_PROV_MEMORY, 0, 0, 0, nullptr);
    CertAddEncodedCertificateToStore(only, X509_ASN_ENCODING, reinterpret_cast<const BYTE *>(testRoot.data()), static_cast<DWORD>(testRoot.size()), CERT_STORE_ADD_ALWAYS, nullptr);
    CERT_CHAIN_ENGINE_CONFIG c{};
    c.cbSize = sizeof c;
    c.hExclusiveRoot = only;
    CertCreateCertificateChainEngine(&c, &engine);
  }
  char usage[] = szOID_PKIX_KP_SERVER_AUTH;
  LPSTR uses[] = {usage};
  CERT_CHAIN_PARA para{};
  para.cbSize = sizeof para;
  para.RequestedUsage.dwType = USAGE_MATCH_TYPE_OR;
  para.RequestedUsage.Usage.cUsageIdentifier = 1;
  para.RequestedUsage.Usage.rgpszUsageIdentifier = uses;
  std::string why = "its certificate can't be checked";
  PCCERT_CHAIN_CONTEXT chain = nullptr;
  if ((testRoot.empty() || engine) && CertGetCertificateChain(engine, cert, nullptr, cert->hCertStore, &para, 0, nullptr, &chain)) {
    std::wstring name = host;
    SSL_EXTRA_CERT_CHAIN_POLICY_PARA ssl{};
    ssl.cbSize = sizeof ssl;
    ssl.dwAuthType = AUTHTYPE_SERVER;
    ssl.pwszServerName = name.data();
    CERT_CHAIN_POLICY_PARA policy{};
    policy.cbSize = sizeof policy;
    policy.pvExtraPolicyPara = &ssl;
    CERT_CHAIN_POLICY_STATUS st{};
    st.cbSize = sizeof st;
    if (CertVerifyCertificateChainPolicy(CERT_CHAIN_POLICY_SSL, chain, &policy, &st)) {
      switch (st.dwError) {
        case 0: why.clear(); break;
        case static_cast<DWORD>(CERT_E_CN_NO_MATCH): why = "its certificate is for another name"; break;
        case static_cast<DWORD>(CERT_E_EXPIRED): why = "its certificate has expired"; break;
        case static_cast<DWORD>(CERT_E_UNTRUSTEDROOT): why = "its certificate isn't from an authority Windows trusts"; break;
        default: why = code("its certificate isn't good", static_cast<long>(st.dwError));
      }
    }
  }
  if (chain) CertFreeCertificateChain(chain);
  if (engine) CertFreeCertificateChainEngine(engine);
  if (only) CertCloseStore(only, 0);
  return why;
}

class Client final : public Tls {
 public:
  Client(const std::string &name, std::string testRoot) : host_(name.begin(), name.end()), testRoot_(std::move(testRoot)) {}  // ASCII
  ~Client() override {
    if (hasCtx_) DeleteSecurityContext(&ctx_);
    if (hasCred_) FreeCredentialsHandle(&cred_);
  }

  Step feed(std::string_view in, std::string *out, std::string *plain) override {
    buf_.append(in);
    if (!hasCtx_) return first(out);
    if (!agreed_) return agree(out);
    return open(out, plain);
  }

  std::function<std::string()> verifier() override {
    PCCERT_CONTEXT cert = nullptr;
    QueryContextAttributesW(&ctx_, SECPKG_ATTR_REMOTE_CERT_CONTEXT, &cert);
    const auto held = std::shared_ptr<const CERT_CONTEXT>(cert, [](PCCERT_CONTEXT c) { if (c) CertFreeCertificateContext(c); });
    return [held, host = host_, root = testRoot_]() -> std::string {
      const std::string why = held ? judge(held.get(), host, root) : "it has no certificate";
      return why.empty() ? "" : "the secure connection was refused: " + why;
    };
  }

  std::string seal(std::string_view plain) override {
    std::string all;
    if (!agreed_) return all;
    while (!plain.empty()) {
      const size_t n = std::min<size_t>(plain.size(), sizes_.cbMaximumMessage);
      std::string m(sizes_.cbHeader + n + sizes_.cbTrailer, '\0');
      std::copy_n(plain.data(), n, m.data() + sizes_.cbHeader);
      SecBuffer b[4] = {{sizes_.cbHeader, SECBUFFER_STREAM_HEADER, m.data()}, {static_cast<ULONG>(n), SECBUFFER_DATA, m.data() + sizes_.cbHeader},
                        {sizes_.cbTrailer, SECBUFFER_STREAM_TRAILER, m.data() + sizes_.cbHeader + n}, {0, SECBUFFER_EMPTY, nullptr}};
      SecBufferDesc d{SECBUFFER_VERSION, 4, b};
      if (EncryptMessage(&ctx_, 0, &d, 0) != SEC_E_OK) return "";
      m.resize(b[0].cbBuffer + b[1].cbBuffer + b[2].cbBuffer);
      all += m;
      plain.remove_prefix(n);
    }
    return all;
  }

 private:
  static constexpr DWORD kAsk = ISC_REQ_SEQUENCE_DETECT | ISC_REQ_REPLAY_DETECT | ISC_REQ_CONFIDENTIALITY | ISC_REQ_ALLOCATE_MEMORY | ISC_REQ_STREAM |
                                ISC_REQ_MANUAL_CRED_VALIDATION | ISC_REQ_USE_SUPPLIED_CREDS | ISC_REQ_EXTENDED_ERROR;

  Step fail(const char *what, SECURITY_STATUS e) {
    why = code(what, e);
    return Step::failed;
  }

  Step first(std::string *out) {
    TLS_PARAMETERS tls{};
    tls.grbitDisabledProtocols = static_cast<DWORD>(~(SP_PROT_TLS1_2_CLIENT | SP_PROT_TLS1_3_CLIENT));
    SCH_CREDENTIALS c{};
    c.dwVersion = SCH_CREDENTIALS_VERSION;
    c.dwFlags = SCH_CRED_MANUAL_CRED_VALIDATION | SCH_CRED_NO_DEFAULT_CREDS | SCH_USE_STRONG_CRYPTO;
    c.cTlsParameters = 1;
    c.pTlsParameters = &tls;
    wchar_t package[] = UNISP_NAME_W;
    const SECURITY_STATUS a = AcquireCredentialsHandleW(nullptr, package, SECPKG_CRED_OUTBOUND, nullptr, &c, nullptr, nullptr, &cred_, nullptr);
    if (a != SEC_E_OK) return fail("Windows offers no secure connections", a);
    hasCred_ = true;
    SecBuffer o{0, SECBUFFER_TOKEN, nullptr};
    SecBufferDesc od{SECBUFFER_VERSION, 1, &o};
    DWORD got = 0;
    const SECURITY_STATUS s = InitializeSecurityContextW(&cred_, nullptr, host_.data(), kAsk, 0, 0, nullptr, 0, &ctx_, &od, &got, nullptr);
    if (s != SEC_I_CONTINUE_NEEDED) return fail("the secure connection didn't start", s);
    hasCtx_ = true;
    give(o, out);
    return Step::more;
  }

  static void give(const SecBuffer &o, std::string *out) {
    if (!o.pvBuffer) return;
    out->append(static_cast<const char *>(o.pvBuffer), o.cbBuffer);
    FreeContextBuffer(o.pvBuffer);
  }

  /** One round of the agreement with what is in `buf_`. */
  SECURITY_STATUS round(std::string *out) {
    SecBuffer i[2] = {{static_cast<ULONG>(buf_.size()), SECBUFFER_TOKEN, buf_.data()}, {0, SECBUFFER_EMPTY, nullptr}};
    SecBufferDesc id{SECBUFFER_VERSION, 2, i};
    SecBuffer o[2] = {{0, SECBUFFER_TOKEN, nullptr}, {0, SECBUFFER_ALERT, nullptr}};
    SecBufferDesc od{SECBUFFER_VERSION, 2, o};
    DWORD got = 0;
    const SECURITY_STATUS s = InitializeSecurityContextW(&cred_, &ctx_, host_.data(), kAsk, 0, 0, &id, 0, nullptr, &od, &got, nullptr);
    give(o[0], out);
    if (o[1].pvBuffer) FreeContextBuffer(o[1].pvBuffer);
    if (s == SEC_E_INCOMPLETE_MESSAGE || s == SEC_I_INCOMPLETE_CREDENTIALS) return s;
    buf_ = i[1].BufferType == SECBUFFER_EXTRA && i[1].cbBuffer ? buf_.substr(buf_.size() - i[1].cbBuffer) : std::string();
    return s;
  }

  Step agree(std::string *out) {
    while (!buf_.empty()) {
      SECURITY_STATUS s = round(out);
      if (s == SEC_I_INCOMPLETE_CREDENTIALS) s = round(out);  // it asks for a certificate of ours: there is none
      if (s == SEC_E_INCOMPLETE_MESSAGE) return Step::more;
      if (s == SEC_I_CONTINUE_NEEDED) continue;
      if (s != SEC_E_OK) return fail("the secure connection failed", s);
      const SECURITY_STATUS z = QueryContextAttributesW(&ctx_, SECPKG_ATTR_STREAM_SIZES, &sizes_);
      if (z != SEC_E_OK) return fail("the secure connection failed", z);
      agreed_ = true;
      return Step::check;
    }
    return Step::more;
  }

  Step open(std::string *out, std::string *plain) {
    while (!buf_.empty()) {
      SecBuffer b[4] = {{static_cast<ULONG>(buf_.size()), SECBUFFER_DATA, buf_.data()}, {0, SECBUFFER_EMPTY, nullptr}, {0, SECBUFFER_EMPTY, nullptr}, {0, SECBUFFER_EMPTY, nullptr}};
      SecBufferDesc d{SECBUFFER_VERSION, 4, b};
      const SECURITY_STATUS s = DecryptMessage(&ctx_, &d, 0, nullptr);
      if (s == SEC_E_INCOMPLETE_MESSAGE) return Step::more;
      if (s == SEC_I_CONTEXT_EXPIRED) return Step::closed;
      if (s != SEC_E_OK && s != SEC_I_RENEGOTIATE) return fail("the secure connection broke", s);
      std::string rest;
      for (const auto &x : b) {
        if (x.BufferType == SECBUFFER_DATA && x.pvBuffer && s == SEC_E_OK) plain->append(static_cast<const char *>(x.pvBuffer), x.cbBuffer);
        if (x.BufferType == SECBUFFER_EXTRA && x.cbBuffer) rest = buf_.substr(buf_.size() - x.cbBuffer);
      }
      buf_ = std::move(rest);
      if (s != SEC_I_RENEGOTIATE) continue;
      // TLS 1.3 says things after the agreement too (a ticket, a new key): they go through the same call
      if (const SECURITY_STATUS p = round(out); p != SEC_E_OK && p != SEC_I_CONTINUE_NEEDED && p != SEC_E_INCOMPLETE_MESSAGE) return fail("the secure connection broke", p);
    }
    return Step::more;
  }

  std::wstring host_;
  std::string testRoot_, buf_;
  CredHandle cred_{};
  CtxtHandle ctx_{};
  bool hasCred_ = false, hasCtx_ = false, agreed_ = false;
  SecPkgContext_StreamSizes sizes_{};
};

}  // namespace

std::unique_ptr<Tls> Tls::client(const std::string &name, const std::string &testRoot) { return std::make_unique<Client>(name, testRoot); }

}  // namespace rigplug::net
