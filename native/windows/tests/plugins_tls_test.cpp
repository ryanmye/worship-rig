// A plugin's https and wss on Windows, against a server in this test with a certificate made here: taken for the right name
// when it is trusted, refused for another name, refused when Windows doesn't know who made it.
#if defined(_WIN32)
#define SECURITY_WIN32
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>

#include <ncrypt.h>
#include <schannel.h>
#include <security.h>
#include <wincrypt.h>

#include <doctest.h>

#include <atomic>
#include <condition_variable>
#include <deque>
#include <mutex>
#include <string>
#include <thread>

#include "net_broker.h"

using namespace rigplug;
using namespace rigplug::net;

namespace {

/** A key in Windows' store for as long as the test runs, and a certificate for lan.test signed with it. */
struct Certificate {
  NCRYPT_PROV_HANDLE store = 0;
  NCRYPT_KEY_HANDLE key = 0;
  PCCERT_CONTEXT cert = nullptr;
  std::string der;

  Certificate() {
    std::wstring name = L"rig-tls-test-" + std::to_wstring(GetCurrentProcessId());
    REQUIRE(NCryptOpenStorageProvider(&store, MS_KEY_STORAGE_PROVIDER, 0) == 0);
    REQUIRE(NCryptCreatePersistedKey(store, &key, BCRYPT_RSA_ALGORITHM, name.c_str(), 0, NCRYPT_OVERWRITE_KEY_FLAG) == 0);
    DWORD bits = 2048;
    NCryptSetProperty(key, NCRYPT_LENGTH_PROPERTY, reinterpret_cast<BYTE *>(&bits), sizeof bits, 0);
    REQUIRE(NCryptFinalizeKey(key, 0) == 0);

    BYTE subject[256];
    DWORD n = sizeof subject;
    REQUIRE(CertStrToNameW(X509_ASN_ENCODING, L"CN=Worship Rig test", CERT_X500_NAME_STR, nullptr, subject, &n, nullptr));
    CERT_NAME_BLOB who{n, subject};
    wchar_t dns[] = L"lan.test";
    CERT_ALT_NAME_ENTRY entry{};
    entry.dwAltNameChoice = CERT_ALT_NAME_DNS_NAME;
    entry.pwszDNSName = dns;
    CERT_ALT_NAME_INFO names{1, &entry};
    BYTE san[256];
    DWORD sn = sizeof san;
    REQUIRE(CryptEncodeObject(X509_ASN_ENCODING, X509_ALTERNATE_NAME, &names, san, &sn));
    char oid[] = szOID_SUBJECT_ALT_NAME2;
    CERT_EXTENSION ext{oid, FALSE, {sn, san}};
    CERT_EXTENSIONS exts{1, &ext};
    char sha[] = szOID_RSA_SHA256RSA;
    CRYPT_ALGORITHM_IDENTIFIER alg{sha, {0, nullptr}};
    wchar_t prov[] = MS_KEY_STORAGE_PROVIDER;
    CRYPT_KEY_PROV_INFO info{};
    info.pwszContainerName = name.data();
    info.pwszProvName = prov;
    cert = CertCreateSelfSignCertificate(key, &who, 0, &info, &alg, nullptr, nullptr, &exts);
    REQUIRE_MESSAGE(cert, GetLastError());
    der.assign(reinterpret_cast<const char *>(cert->pbCertEncoded), cert->cbCertEncoded);
  }
  ~Certificate() {
    if (cert) CertFreeCertificateContext(cert);
    if (key) NCryptDeleteKey(key, 0);
    if (store) NCryptFreeObject(store);
  }
};

/** Takes one connection after another; over TLS it answers one request. */
class TlsServer {
 public:
  explicit TlsServer(const Certificate &c) {
    WSADATA d;
    WSAStartup(MAKEWORD(2, 2), &d);
    SCHANNEL_CRED sc{};
    sc.dwVersion = SCHANNEL_CRED_VERSION;
    sc.cCreds = 1;
    PCCERT_CONTEXT mine = c.cert;
    sc.paCred = &mine;
    sc.dwFlags = SCH_USE_STRONG_CRYPTO;
    wchar_t package[] = UNISP_NAME_W;
    const SECURITY_STATUS s = AcquireCredentialsHandleW(nullptr, package, SECPKG_CRED_INBOUND, nullptr, &sc, nullptr, nullptr, &cred_, nullptr);
    REQUIRE_MESSAGE(s == SEC_E_OK, s);
    fd_ = ::socket(AF_INET, SOCK_STREAM, 0);
    sockaddr_in a{};
    a.sin_family = AF_INET;
    a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    int n = sizeof a;
    REQUIRE(::bind(fd_, reinterpret_cast<sockaddr *>(&a), sizeof a) == 0);
    REQUIRE(::listen(fd_, 8) == 0);
    getsockname(fd_, reinterpret_cast<sockaddr *>(&a), &n);
    port = ntohs(a.sin_port);
    t_ = std::thread([this] {
      for (;;) {
        const SOCKET s2 = ::accept(fd_, nullptr, nullptr);
        if (s2 == INVALID_SOCKET) return;
        const DWORD ms = 5000;
        setsockopt(s2, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char *>(&ms), sizeof ms);
        serve(s2);
        closesocket(s2);
      }
    });
  }
  ~TlsServer() {
    closesocket(fd_);
    t_.join();
    FreeCredentialsHandle(&cred_);
  }
  int port = 0;
  std::atomic<int> requests{0};

 private:
  static bool more(SOCKET s, std::string *buf) {
    char b[16384];
    const int n = ::recv(s, b, sizeof b, 0);
    if (n > 0) buf->append(b, static_cast<size_t>(n));
    return n > 0;
  }
  static void say(SOCKET s, const char *p, size_t n) {
    while (n) {
      const int k = ::send(s, p, static_cast<int>(n), 0);
      if (k <= 0) return;
      p += k, n -= static_cast<size_t>(k);
    }
  }
  static void rest(std::string *buf, const SecBuffer *b, int n) {
    for (int i = 0; i < n; ++i) if (b[i].BufferType == SECBUFFER_EXTRA) return void(*buf = buf->substr(buf->size() - b[i].cbBuffer));
    buf->clear();
  }

  void serve(SOCKET s) {
    CtxtHandle ctx{};
    bool have = false;
    std::string buf;
    for (;;) {
      if (!more(s, &buf)) break;
      SECURITY_STATUS st = SEC_I_CONTINUE_NEEDED;
      while (!buf.empty() && st == SEC_I_CONTINUE_NEEDED) {
        SecBuffer in[2] = {{static_cast<ULONG>(buf.size()), SECBUFFER_TOKEN, buf.data()}, {0, SECBUFFER_EMPTY, nullptr}};
        SecBufferDesc id{SECBUFFER_VERSION, 2, in};
        SecBuffer out{0, SECBUFFER_TOKEN, nullptr};
        SecBufferDesc od{SECBUFFER_VERSION, 1, &out};
        DWORD got = 0;
        st = AcceptSecurityContext(&cred_, have ? &ctx : nullptr, &id, ASC_REQ_ALLOCATE_MEMORY | ASC_REQ_STREAM | ASC_REQ_CONFIDENTIALITY, 0, have ? nullptr : &ctx, &od, &got, nullptr);
        if (st == SEC_E_INCOMPLETE_MESSAGE) break;
        have = have || SUCCEEDED(st);
        if (out.pvBuffer) {
          say(s, static_cast<char *>(out.pvBuffer), out.cbBuffer);
          FreeContextBuffer(out.pvBuffer);
        }
        rest(&buf, in, 2);
      }
      if (st == SEC_E_OK) return talk(s, ctx, buf);
      if (st != SEC_I_CONTINUE_NEEDED && st != SEC_E_INCOMPLETE_MESSAGE) break;
    }
    if (have) DeleteSecurityContext(&ctx);
  }

  void talk(SOCKET s, CtxtHandle ctx, std::string buf) {
    std::string plain;
    while (plain.find("\r\n\r\n") == std::string::npos) {
      if (buf.empty() && !more(s, &buf)) break;
      SecBuffer b[4] = {{static_cast<ULONG>(buf.size()), SECBUFFER_DATA, buf.data()}, {0, SECBUFFER_EMPTY, nullptr}, {0, SECBUFFER_EMPTY, nullptr}, {0, SECBUFFER_EMPTY, nullptr}};
      SecBufferDesc d{SECBUFFER_VERSION, 4, b};
      const SECURITY_STATUS st = DecryptMessage(&ctx, &d, 0, nullptr);
      if (st == SEC_E_INCOMPLETE_MESSAGE) {
        if (!more(s, &buf)) break;
        continue;
      }
      if (st != SEC_E_OK) break;
      for (const auto &x : b) if (x.BufferType == SECBUFFER_DATA) plain.append(static_cast<const char *>(x.pvBuffer), x.cbBuffer);
      rest(&buf, b, 4);
    }
    if (plain.find("\r\n\r\n") != std::string::npos) {
      ++requests;
      const std::string mark = "Sec-WebSocket-Key: ";
      std::string say2 = "HTTP/1.1 200 OK\r\nContent-Length: 40000\r\n\r\n" + std::string(40000, 'x');
      if (const size_t k = plain.find(mark); k != std::string::npos) {
        const size_t from = k + mark.size();
        say2 = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
               ws::accept(plain.substr(from, plain.find("\r\n", from) - from)) + "\r\n\r\n" + std::string("\x81\x05hello");
      }
      SecPkgContext_StreamSizes z{};
      QueryContextAttributesW(&ctx, SECPKG_ATTR_STREAM_SIZES, &z);
      for (size_t at = 0; at < say2.size();) {
        const size_t n = std::min<size_t>(say2.size() - at, z.cbMaximumMessage);
        std::string m(z.cbHeader + n + z.cbTrailer, '\0');
        memcpy(m.data() + z.cbHeader, say2.data() + at, n);
        SecBuffer b[4] = {{z.cbHeader, SECBUFFER_STREAM_HEADER, m.data()}, {static_cast<ULONG>(n), SECBUFFER_DATA, m.data() + z.cbHeader},
                          {z.cbTrailer, SECBUFFER_STREAM_TRAILER, m.data() + z.cbHeader + n}, {0, SECBUFFER_EMPTY, nullptr}};
        SecBufferDesc d{SECBUFFER_VERSION, 4, b};
        if (EncryptMessage(&ctx, 0, &d, 0) != SEC_E_OK) break;
        say(s, m.data(), b[0].cbBuffer + b[1].cbBuffer + b[2].cbBuffer);
        at += n;
      }
      while (more(s, &buf)) {}  // until the other side has closed
    }
    DeleteSecurityContext(&ctx);
  }

  CredHandle cred_{};
  SOCKET fd_ = INVALID_SOCKET;
  std::thread t_;
};

}  // namespace

TEST_CASE("net: https and wss, the certificate and its name") {
  const Certificate cert;
  TlsServer srv(cert);
  std::mutex m;
  std::deque<std::function<void()>> todo;
  const auto hub = std::make_shared<Hub>(Hub::Setup{[&](std::function<void()> f) {
                                                      const std::lock_guard<std::mutex> l(m);
                                                      todo.push_back(std::move(f));
                                                    },
                                                    [](int, std::function<void()>) {}});
  hub->loopbackAsLan = true;
  hub->fakeNames = [](const std::string &) { return std::vector<Addr>{*v4("127.0.0.1")}; };
  const auto until = [&](const std::function<bool()> &f) {
    for (int i = 0; i < 2000 && !f(); ++i) {
      std::deque<std::function<void()>> now;
      {
        const std::lock_guard<std::mutex> l(m);
        now.swap(todo);
      }
      for (const auto &x : now) x();
      if (now.empty()) std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    return f();
  };
  std::vector<std::string> heard;
  Broker::Setup s;
  s.plugin = "org.example.t";
  s.entries = J::arr();
  for (const char *p : {"https", "wss"}) for (const char *h : {"lan.test", "other.test"}) s.entries.push(J::obj({{"proto", p}, {"host", h}, {"port", srv.port}, {"scope", "lan"}}));
  s.event = [&](const std::string &, const J &d) { heard.push_back(d["text"].str()); };
  const auto b = std::make_shared<Broker>(hub, std::move(s));
  double clock = 0;
  const auto get = [&](const std::string &host) {
    std::string got;
    b->http(J::obj({{"url", "https://" + host + ":" + std::to_string(srv.port) + "/"}}), clock += 3, [&](const Result<J> &r) { got = r ? std::to_string((*r)["body"].str().size()) : r.error().code + ": " + r.error().message; });
    until([&] { return !got.empty(); });
    return got;
  };
  std::string said = get("lan.test");
  CHECK_MESSAGE(said == "failed: the secure connection was refused: its certificate isn't from an authority Windows trusts", said);
  CHECK(srv.requests == 0);  // nothing was asked of a server that wasn't trusted
  hub->loop.testRoot = cert.der;
  said = get("lan.test");
  CHECK_MESSAGE(said == "40000", said);
  said = get("other.test");
  CHECK_MESSAGE(said == "failed: the secure connection was refused: its certificate is for another name", said);
  CHECK(srv.requests == 1);
  std::string sock;
  b->open(J::obj({{"url", "wss://lan.test:" + std::to_string(srv.port) + "/"}}), [&](const Result<J> &r) { sock = r ? (*r)["sock"].str() : r.error().message; });
  until([&] { return !heard.empty(); });
  CHECK_MESSAGE(sock == "s1", sock);
  CHECK(heard == std::vector<std::string>{"hello"});
  b->closeAll();
}
#endif
