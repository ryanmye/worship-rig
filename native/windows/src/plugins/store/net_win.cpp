#include "net.h"

#if !defined(_WIN32)
namespace rigplug {
std::shared_ptr<Net> systemNet() { return nullptr; }
}  // namespace rigplug
#else

#include <windows.h>
#include <winhttp.h>

#include <algorithm>
#include <vector>

#include "disk.h"

namespace rigplug {
namespace {

struct Web {
  HINTERNET h = nullptr;
  Web() = default;
  explicit Web(HINTERNET x) : h(x) {}
  Web(Web &&o) noexcept : h(std::exchange(o.h, nullptr)) {}
  Web &operator=(Web &&o) noexcept {
    std::swap(h, o.h);
    return *this;
  }
  ~Web() {
    if (h) WinHttpCloseHandle(h);
  }
};

std::wstring wide(const std::string &s) { return disk::path(s).native(); }

std::string words(DWORD e) {
  switch (e) {
    case ERROR_WINHTTP_NAME_NOT_RESOLVED: return "the server could not be found. Is this PC online?";
    case ERROR_WINHTTP_CANNOT_CONNECT: return "the server could not be reached. Is this PC online?";
    case ERROR_WINHTTP_TIMEOUT: return "the server took too long to answer";
    case ERROR_WINHTTP_CONNECTION_ERROR: return "the connection was lost";
    case ERROR_WINHTTP_SECURE_FAILURE: return "a secure connection could not be made";
    default: return "the network says error " + std::to_string(e);
  }
}

struct Request {
  Web connect, request;
  int status = 0;
  std::int64_t length = -1;
  std::string why, etag, range, rate;
};

std::string header(HINTERNET r, DWORD which, const wchar_t *name = WINHTTP_HEADER_NAME_BY_INDEX) {
  DWORD n = 0;
  WinHttpQueryHeaders(r, which, name, nullptr, &n, WINHTTP_NO_HEADER_INDEX);
  if (GetLastError() != ERROR_INSUFFICIENT_BUFFER || !n) return "";
  std::wstring w(n / sizeof(wchar_t), L'\0');
  if (!WinHttpQueryHeaders(r, which, name, w.data(), &n, WINHTTP_NO_HEADER_INDEX)) return "";
  w.resize(n / sizeof(wchar_t));
  const std::u8string u = std::filesystem::path(w).u8string();
  return {u.begin(), u.end()};
}

class WinNet final : public Net {
 public:
  Answer get(const std::string &url, const std::string &agent, const std::string &accept, const Allowed &allowed,
             std::size_t maxBytes, int seconds) override {
    const auto until = GetTickCount64() + static_cast<ULONGLONG>(seconds) * 1000;
    const Web session = open(agent, seconds * 1000);
    std::wstring headers = L"Accept-Language: en\r\n";
    if (!accept.empty()) headers += L"Accept: " + wide(accept) + L"\r\n";
    Request r = send(session, url, headers, allowed);
    Answer a;
    a.status = r.status;
    a.why = r.why;
    a.rateRemaining = r.rate;
    std::vector<char> buf(1 << 16);
    while (r.status) {
      DWORD n = 0;
      if (!WinHttpReadData(r.request.h, buf.data(), static_cast<DWORD>(buf.size()), &n)) return {0, "", words(GetLastError()), ""};
      if (!n) break;
      a.body.append(buf.data(), n);
      if (a.body.size() > maxBytes) return {0, "", "it is larger than it should be", ""};
      if (GetTickCount64() > until) return {0, "", words(ERROR_WINHTTP_TIMEOUT), ""};
    }
    return a;
  }

  std::string download(const std::string &url, const std::string &agent, const Allowed &allowed, const std::filesystem::path &file,
                       std::int64_t maxBytes, int retries, const std::atomic<bool> &cancelled,
                       const std::function<void(std::int64_t)> &progress) override {
    const Web session = open(agent, 60000);
    const HANDLE f = CreateFileW(disk::deep(file).c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_DELETE, nullptr,
                                 CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
    if (f == INVALID_HANDLE_VALUE) return "it could not be written to the disk";
    const std::string why = fill(session, f, url, allowed, maxBytes, retries, cancelled, progress);
    CloseHandle(f);
    return why;
  }

 private:
  static Web open(const std::string &agent, int ms) {
    Web s(WinHttpOpen(wide(agent).c_str(), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0));
    if (s.h) WinHttpSetTimeouts(s.h, ms, ms, ms, ms);
    return s;
  }

  /** One GET, its redirects followed by hand: each address is asked about first. */
  static Request send(const Web &session, std::string url, const std::wstring &headers, const Allowed &allowed) {
    for (int hop = 0; hop < 8; ++hop) {
      Request r;
      const std::wstring w = wide(url);
      URL_COMPONENTS c{};
      c.dwStructSize = sizeof c;
      c.dwHostNameLength = c.dwUrlPathLength = c.dwExtraInfoLength = c.dwUserNameLength = static_cast<DWORD>(-1);
      if (!allowed(url) || !WinHttpCrackUrl(w.c_str(), 0, 0, &c) || c.dwUserNameLength) {
        r.why = "refused " + url.substr(0, 200);
        return r;
      }
      const std::wstring host(c.lpszHostName, c.dwHostNameLength);
      std::wstring path(c.lpszUrlPath, c.dwUrlPathLength + c.dwExtraInfoLength);
      if (path.empty() || path[0] != L'/') path = L"/" + path;
      r.connect = Web(WinHttpConnect(session.h, host.c_str(), c.nPort, 0));
      const DWORD secure = c.nScheme == INTERNET_SCHEME_HTTPS ? WINHTTP_FLAG_SECURE : 0;
      r.request = Web(WinHttpOpenRequest(r.connect.h, L"GET", path.c_str(), nullptr, WINHTTP_NO_REFERER,
                                         WINHTTP_DEFAULT_ACCEPT_TYPES, secure | WINHTTP_FLAG_REFRESH));
      DWORD off = WINHTTP_DISABLE_REDIRECTS | WINHTTP_DISABLE_COOKIES | WINHTTP_DISABLE_AUTHENTICATION;
      if (!r.request.h || !WinHttpSetOption(r.request.h, WINHTTP_OPTION_DISABLE_FEATURE, &off, sizeof off) ||
          !WinHttpSendRequest(r.request.h, headers.c_str(), static_cast<DWORD>(headers.size()), WINHTTP_NO_REQUEST_DATA, 0, 0, 0) ||
          !WinHttpReceiveResponse(r.request.h, nullptr)) {
        r.why = words(GetLastError());
        return r;
      }
      DWORD status = 0, n = sizeof status;
      WinHttpQueryHeaders(r.request.h, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER, WINHTTP_HEADER_NAME_BY_INDEX,
                          &status, &n, WINHTTP_NO_HEADER_INDEX);
      if (status >= 301 && status <= 308 && status != 304 && status != 305 && status != 306) {
        std::string to = header(r.request.h, WINHTTP_QUERY_LOCATION);
        if (to.empty()) {
          r.why = "HTTP " + std::to_string(status);
          return r;
        }
        if (to.find("://") == std::string::npos) {  // within the same server
          const std::size_t slash = url.find('/', url.find("://") + 3), end = url.find_first_of("?#");
          const std::string origin = url.substr(0, slash), dir = url.substr(0, url.substr(0, end).rfind('/') + 1);
          to = to.starts_with("//") ? url.substr(0, url.find("//")) + to : to[0] == '/' ? origin + to : dir + to;
        }
        url = to;
        continue;
      }
      r.status = static_cast<int>(status);
      const std::string len = header(r.request.h, WINHTTP_QUERY_CONTENT_LENGTH);
      if (!len.empty() && len.size() < 18 && len.find_first_not_of("0123456789") == std::string::npos) r.length = std::stoll(len);
      r.etag = header(r.request.h, WINHTTP_QUERY_ETAG);
      r.range = header(r.request.h, WINHTTP_QUERY_CONTENT_RANGE);
      r.rate = header(r.request.h, WINHTTP_QUERY_CUSTOM, L"X-RateLimit-Remaining");
      return r;
    }
    Request r;
    r.why = "it is redirected too often";
    return r;
  }

  static std::string fill(const Web &session, HANDLE f, const std::string &url, const Allowed &allowed, std::int64_t maxBytes,
                          int retries, const std::atomic<bool> &cancelled, const std::function<void(std::int64_t)> &progress) {
    std::int64_t got = 0;
    std::string etag;
    std::vector<char> buf(1 << 17);
    for (int tried = 0;; ++tried) {
      std::wstring headers;
      if (got && !etag.empty()) headers = L"Range: bytes=" + std::to_wstring(got) + L"-\r\nIf-Range: " + wide(etag) + L"\r\n";
      Request r = send(session, url, headers, allowed);
      std::string why = r.why;
      if (r.status == 206 && r.range.starts_with("bytes " + std::to_string(got) + "-")) {
        // goes on where it stopped
      } else if (r.status == 200) {
        got = 0;
        LARGE_INTEGER zero{};
        SetFilePointerEx(f, zero, nullptr, FILE_BEGIN);
        SetEndOfFile(f);
        etag = r.etag.starts_with("W/") ? "" : r.etag;
      } else if (r.status) {
        return "HTTP " + std::to_string(r.status);
      } else if (why.starts_with("refused")) {
        return why;
      }
      if (r.status && r.length >= 0 && got + r.length > maxBytes) return "it is larger than it should be";
      const std::int64_t end = r.length >= 0 ? got + r.length : -1;
      while (r.status) {
        if (cancelled) return "cancelled";
        DWORD n = 0, w = 0;
        if (!WinHttpReadData(r.request.h, buf.data(), static_cast<DWORD>(buf.size()), &n)) {
          why = words(GetLastError());
          break;
        }
        if (!n) {
          if (end < 0 || got == end) return "";
          why = words(ERROR_WINHTTP_CONNECTION_ERROR);
          break;
        }
        got += n;
        if (got > maxBytes) return "it is larger than it should be";
        if (!WriteFile(f, buf.data(), n, &w, nullptr) || w != n) return "it could not be written: is the disk full?";
        if (progress) progress(got);
      }
      if (tried >= retries) return why;
      for (int i = 0; i < 30 * (tried + 1); ++i) {
        if (cancelled) return "cancelled";
        Sleep(100);
      }
    }
  }
};

}  // namespace

std::shared_ptr<Net> systemNet() { return std::make_shared<WinNet>(); }

}  // namespace rigplug
#endif
