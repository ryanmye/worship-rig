// net_sys.h on Windows: Winsock, wide file calls, the network adapters.
#if defined(_WIN32)
#include "net_sys.h"

#include <bcrypt.h>
#include <fcntl.h>
#include <io.h>
#include <iphlpapi.h>

#include <algorithm>
#include <cstdlib>

#include "fs_node.h"
#include "remote_net.h"

namespace rig::hostkit::remote::sys {

namespace {

thread_local int gError = 0;  // WSAGetLastError of the last failed call here (others in between may reset Windows' own)

int fdOf(SOCKET s) {
  if (s != INVALID_SOCKET) return static_cast<int>(s);
  gError = WSAGetLastError();
  return -1;
}

std::string utf8(const wchar_t *w) {
  const int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
  std::string s(n > 0 ? static_cast<std::size_t>(n - 1) : 0, '\0');
  if (n > 1) WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
  return s;
}

}  // namespace

void init() {
  static const bool up = [] {
    WSADATA d;
    return WSAStartup(MAKEWORD(2, 2), &d) == 0;  // for as long as the program runs
  }();
  static_cast<void>(up);
}

void random(std::uint8_t *p, std::size_t n) {
  // no randomness = no safe tokens: never fall back to something weak
  if (BCryptGenRandom(nullptr, p, static_cast<ULONG>(n), BCRYPT_USE_SYSTEM_PREFERRED_RNG) != 0) std::abort();
}

namespace {

/** Reads what is there; true = the other side has closed too (or is gone). */
bool drained(int fd) {
  char buf[4096];
  for (int i = 0; i < 16; ++i) {
    const int r = ::recv(raw(fd), buf, sizeof buf, 0);
    if (r == 0) return true;
    if (r < 0) return WSAGetLastError() != WSAEWOULDBLOCK;
  }
  return false;
}

struct Parting {
  struct One {
    int fd;
    ULONGLONG until;
  };
  std::vector<One> list;
  void tidy() {
    const ULONGLONG now = GetTickCount64();
    std::erase_if(list, [now](const One &o) {
      if (!drained(o.fd) && now < o.until) return false;
      ::closesocket(raw(o.fd));
      return true;
    });
  }
  ~Parting() {
    for (const One &o : list) closeSocket(o.fd);
  }
};
thread_local Parting gParting;

}  // namespace

int poll(std::vector<Poll> &fds, int ms) {
  if (!gParting.list.empty()) {
    gParting.tidy();
    ms = std::min(ms, 50);
  }
  return WSAPoll(fds.data(), static_cast<ULONG>(fds.size()), ms);
}

int socket(int family, int type) {
  init();
  return fdOf(WSASocketW(family, type, 0, nullptr, 0, WSA_FLAG_OVERLAPPED | WSA_FLAG_NO_HANDLE_INHERIT));
}

void ownPort(int fd) {
  BOOL one = TRUE;
  setsockopt(raw(fd), SOL_SOCKET, SO_EXCLUSIVEADDRUSE, reinterpret_cast<const char *>(&one), sizeof one);
}

int accept(int fd, sockaddr *a, socklen_t *len) { return fdOf(::accept(raw(fd), a, len)); }

void setUp(int fd) {
  u_long on = 1;
  ioctlsocket(raw(fd), static_cast<long>(FIONBIO), &on);
  SetHandleInformation(reinterpret_cast<HANDLE>(raw(fd)), HANDLE_FLAG_INHERIT, 0);
}

std::ptrdiff_t recv(int fd, char *p, std::size_t n) {
  const int r = ::recv(raw(fd), p, static_cast<int>(std::min<std::size_t>(n, 1u << 30)), 0);
  if (r < 0) gError = WSAGetLastError();
  return r;
}
std::ptrdiff_t send(int fd, const char *p, std::size_t n) {
  // Windows takes a send of any size whole as soon as it has a little room, and then nothing until all of it has left. In
  // pieces the server sees a slow phone's download move (Server::stalled: 2 s without a byte), as on the other systems
  constexpr std::size_t kPiece = 16 * 1024;
  const int r = ::send(raw(fd), p, static_cast<int>(std::min(n, kPiece)), 0);
  if (r < 0) gError = WSAGetLastError();
  return r;
}
void closeSocket(int fd) {
  ::shutdown(raw(fd), SD_SEND);
  u_long on = 1;
  ioctlsocket(raw(fd), static_cast<long>(FIONBIO), &on);
  drained(fd);
  ::closesocket(raw(fd));
}
void part(int fd) {
  ::shutdown(raw(fd), SD_SEND);
  if (gParting.list.size() >= 64) {
    closeSocket(gParting.list.front().fd);
    gParting.list.erase(gParting.list.begin());
  }
  gParting.list.push_back({fd, GetTickCount64() + 1000});
}
bool later() { return gError == WSAEWOULDBLOCK || gError == WSAEINTR; }
std::string whyFailed() {
  const int e = gError ? gError : WSAGetLastError();
  if (!e) return {};
  wchar_t w[256] = L"";
  DWORD n = FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, nullptr, static_cast<DWORD>(e), 0, w,
                           255, nullptr);
  while (n > 0 && (w[n - 1] <= L' ' || w[n - 1] == L'.')) w[--n] = L'\0';
  return ": " + (n ? utf8(w) : "Windows error " + std::to_string(e));
}
void clearError() {
  gError = 0;
  WSASetLastError(0);
}

bool wakePair(int fds[2]) {
  sockaddr_in at[2]{};
  fds[0] = fds[1] = -1;
  bool ok = true;
  for (int i = 0; i < 2 && ok; ++i) {
    fds[i] = socket(AF_INET, SOCK_DGRAM);
    at[i].sin_family = AF_INET;
    at[i].sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    socklen_t len = sizeof at[i];
    ok = fds[i] >= 0 && ::bind(raw(fds[i]), reinterpret_cast<sockaddr *>(&at[i]), sizeof at[i]) == 0 &&
         ::getsockname(raw(fds[i]), reinterpret_cast<sockaddr *>(&at[i]), &len) == 0;
  }
  // each hears only the other: nobody else on this machine can wake the server
  for (int i = 0; i < 2 && ok; ++i)
    ok = ::connect(raw(fds[i]), reinterpret_cast<sockaddr *>(&at[1 - i]), sizeof at[i]) == 0;
  if (!ok) {
    gError = WSAGetLastError();
    closeWake(fds);
    fds[0] = fds[1] = -1;
    return false;
  }
  setUp(fds[0]);
  setUp(fds[1]);
  return true;
}
void wake(int fd) {
  const char b = 1;
  ::send(raw(fd), &b, 1, 0);
}
void drainWake(int fd) {
  char buf[64];
  while (::recv(raw(fd), buf, sizeof buf, 0) > 0) {
  }
}
void closeWake(int fds[2]) {
  for (int i = 0; i < 2; ++i)
    if (fds[i] >= 0) closeSocket(fds[i]);
}

std::string realPath(const std::string &p) {
  std::string out;
  return fsRealpath(p, &out, nullptr) ? out : std::string();
}

bool isFolder(const std::string &p) {
  FsStat st;
  return fsStat(p, &st, nullptr) && isDirectory(st);
}

bool names(const std::string &dir, std::vector<std::string> *out) {
  std::vector<Dirent> list;
  if (!fsReaddir(dir, &list)) return false;
  for (Dirent &d : list) out->push_back(std::move(d.name));
  return true;
}

int openFile(const std::string &p, std::uint64_t *size) {
  std::string at = p;
  std::replace(at.begin(), at.end(), '/', '\\');
  at = at.rfind("\\\\", 0) == 0 ? "\\\\?\\UNC" + at.substr(1) : "\\\\?\\" + at;  // `p` is a realPath: absolute
  std::wstring w(static_cast<std::size_t>(MultiByteToWideChar(CP_UTF8, 0, at.c_str(), -1, nullptr, 0)), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, at.c_str(), -1, w.data(), static_cast<int>(w.size()));
  const HANDLE h = CreateFileW(w.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                               OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
  if (h == INVALID_HANDLE_VALUE) return -1;
  BY_HANDLE_FILE_INFORMATION i;
  const bool file = GetFileType(h) == FILE_TYPE_DISK && GetFileInformationByHandle(h, &i) &&
                    !(i.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT));
  const int fd = file ? _open_osfhandle(reinterpret_cast<std::intptr_t>(h), _O_RDONLY | _O_BINARY) : -1;
  if (fd < 0) {
    CloseHandle(h);
    return -1;
  }
  *size = (std::uint64_t{i.nFileSizeHigh} << 32) | i.nFileSizeLow;
  return fd;  // owns the handle now
}
std::ptrdiff_t readFile(int fd, char *p, std::size_t n) {
  return _read(fd, p, static_cast<unsigned>(std::min<std::size_t>(n, 1u << 30)));
}
void closeFile(int fd) { _close(fd); }

std::vector<Address> addresses() {
  std::vector<Address> out;
  constexpr ULONG flags = GAA_FLAG_INCLUDE_GATEWAYS | GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
  std::vector<std::uint64_t> buf(2048);  // aligned for the structs
  ULONG bytes = 0, r = ERROR_BUFFER_OVERFLOW;
  for (int i = 0; i < 4 && r == ERROR_BUFFER_OVERFLOW; ++i) {
    if (bytes > buf.size() * 8) buf.resize(bytes / 8 + 64);
    bytes = static_cast<ULONG>(buf.size() * 8);
    r = GetAdaptersAddresses(AF_INET, flags, nullptr, reinterpret_cast<IP_ADAPTER_ADDRESSES *>(buf.data()), &bytes);
  }
  if (r != ERROR_SUCCESS) return out;
  struct Found {
    Address a;
    ULONG metric;
    bool inside;  // a network that only this PC's virtual machines are on
  };
  std::vector<Found> found;
  for (const auto *i = reinterpret_cast<const IP_ADAPTER_ADDRESSES *>(buf.data()); i; i = i->Next) {
    if (i->OperStatus != IfOperStatusUp || i->IfType == IF_TYPE_SOFTWARE_LOOPBACK) continue;
    const std::string name = i->FriendlyName ? utf8(i->FriendlyName) : "";
    const std::string what = i->Description ? utf8(i->Description) : "";
    const bool gateway = i->FirstGatewayAddress != nullptr;
    // switches for virtual machines and VPNs look like Ethernet; a phone is never on them
    const bool made = name.rfind("vEthernet", 0) == 0 || what.find("Virtual Ethernet") != std::string::npos ||
                      what.find("VMware") != std::string::npos || what.find("VirtualBox") != std::string::npos ||
                      what.find("TAP-") != std::string::npos || what.find("Hyper-V Virtual") != std::string::npos;
    const bool hotspot = what.find("Wi-Fi Direct Virtual") != std::string::npos;  // Windows' mobile hotspot
    const bool lan = i->IfType == IF_TYPE_IEEE80211 || i->IfType == IF_TYPE_ETHERNET_CSMACD;
    int rank = 5;
    if (hotspot) rank = 3;
    else if (lan && !made) rank = gateway ? (i->IfType == IF_TYPE_IEEE80211 ? 0 : 1) : 2;
    for (const auto *u = i->FirstUnicastAddress; u; u = u->Next) {
      const auto *a = reinterpret_cast<const sockaddr_in *>(u->Address.lpSockaddr);
      if (!a || a->sin_family != AF_INET || u->DadState != IpDadStatePreferred) continue;
      const std::uint32_t h = ntohl(a->sin_addr.s_addr);
      if (!isLocalIPv4(h) || (h >> 24) == 127) continue;
      char text[INET_ADDRSTRLEN] = {0};
      inet_ntop(AF_INET, &a->sin_addr, text, sizeof text);
      found.push_back({{name, text, rank}, i->Ipv4Metric, made && !gateway});
    }
  }
  // Settings lists every address to try: not one that no phone can reach, unless it is all there is
  if (std::any_of(found.begin(), found.end(), [](const Found &f) { return !f.inside; }))
    std::erase_if(found, [](const Found &f) { return f.inside; });
  std::stable_sort(found.begin(), found.end(), [](const Found &a, const Found &b) { return a.metric < b.metric; });
  for (Found &f : found) out.push_back(std::move(f.a));
  return out;
}

}  // namespace rig::hostkit::remote::sys
#endif
