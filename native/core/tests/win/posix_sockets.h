// Windows only (CMakeLists.txt puts tests/win on the test programs' include path): the POSIX socket calls the remote's
// tests make, over Winsock. A socket is an int here, as in the tests; close() tells sockets from files.
#pragma once
#include <winsock2.h>
#include <ws2tcpip.h>
#include <io.h>

#include <cstddef>
#include <cstdint>

#if !defined(__MINGW32__)
using ssize_t = std::ptrdiff_t;
#endif
#define MSG_NOSIGNAL 0

namespace posix_for_tests {
inline const bool wsaUp = [] {
  WSADATA d;
  return WSAStartup(MAKEWORD(2, 2), &d) == 0;
}();
struct Pollfd {
  int fd;
  short events, revents;
};
inline int pollAll(Pollfd *p, std::size_t n, int ms) {
  WSAPOLLFD w[256];
  if (n > 256) return -1;
  for (std::size_t i = 0; i < n; ++i) w[i] = {static_cast<SOCKET>(static_cast<std::intptr_t>(p[i].fd)), p[i].events, 0};
  const int r = WSAPoll(w, static_cast<ULONG>(n), ms);
  for (std::size_t i = 0; i < n; ++i) p[i].revents = w[i].revents;
  return r;
}
inline int closeAny(int fd) {
  int type = 0, len = sizeof type;
  const SOCKET s = static_cast<SOCKET>(static_cast<std::intptr_t>(fd));
  if (::getsockopt(s, SOL_SOCKET, SO_TYPE, reinterpret_cast<char *>(&type), &len) == 0) return ::closesocket(s);
  return ::_close(fd);
}
}  // namespace posix_for_tests

inline int posixPoll(posix_for_tests::Pollfd *p, std::size_t n, int ms) { return posix_for_tests::pollAll(p, n, ms); }
inline int posixClose(int fd) { return posix_for_tests::closeAny(fd); }
#define pollfd posix_for_tests::Pollfd
#define poll posixPoll
#define close posixClose  // also a member's name in hostkit's headers, which these tests never call

inline int setsockopt(int fd, int level, int name, const int *v, std::size_t n) {
  return ::setsockopt(static_cast<SOCKET>(static_cast<std::intptr_t>(fd)), level, name, reinterpret_cast<const char *>(v),
                      static_cast<int>(n));
}
inline int ioctl(int fd, long what, int *v) {
  u_long n = 0;
  const int r = ::ioctlsocket(static_cast<SOCKET>(static_cast<std::intptr_t>(fd)), what, &n);
  *v = static_cast<int>(n);
  return r;
}
#if !defined(__MINGW32__) || !defined(ftruncate)
inline int posixTruncate(int fd, long long size) { return ::_chsize_s(fd, size) == 0 ? 0 : -1; }
#define ftruncate posixTruncate
#endif
