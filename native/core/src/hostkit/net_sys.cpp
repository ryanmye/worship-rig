// net_sys.h on macOS and Linux: the POSIX calls.
#if !defined(_WIN32)
#include "net_sys.h"

#include <dirent.h>
#include <fcntl.h>
#include <ifaddrs.h>
#include <net/if.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>
#include <climits>
#include <cstdlib>
#include <cstring>

#include "remote_net.h"

namespace rig::hostkit::remote::sys {

namespace {
#if defined(MSG_NOSIGNAL)
constexpr int kSendFlags = MSG_NOSIGNAL;
#else
constexpr int kSendFlags = 0;
#endif
}  // namespace

void init() {}

void random(std::uint8_t *p, std::size_t n) {
#if defined(__APPLE__)
  arc4random_buf(p, n);  // a CSPRNG on every Apple OS; <sys/random.h> (getentropy) is missing from the iOS SDK
#else
  while (n > 0) {
    const std::size_t k = n < 256 ? n : 256;
    if (getentropy(p, k) != 0) std::abort();  // no randomness = no safe tokens: never fall back to something weak
    p += k;
    n -= k;
  }
#endif
}

int poll(std::vector<Poll> &fds, int ms) { return ::poll(fds.data(), static_cast<nfds_t>(fds.size()), ms); }

int socket(int family, int type) { return ::socket(family, type, 0); }

void ownPort(int fd) {
  int one = 1;
  setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
}

int accept(int fd, sockaddr *a, socklen_t *len) { return ::accept(fd, a, len); }

void setUp(int fd) {
  const int fl = fcntl(fd, F_GETFL, 0);
  fcntl(fd, F_SETFL, fl | O_NONBLOCK);
  fcntl(fd, F_SETFD, FD_CLOEXEC);
#if defined(SO_NOSIGPIPE)
  int one = 1;
  setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one);
#endif
}

std::ptrdiff_t recv(int fd, char *p, std::size_t n) { return ::recv(fd, p, n, 0); }
std::ptrdiff_t send(int fd, const char *p, std::size_t n) { return ::send(fd, p, n, kSendFlags); }
void closeSocket(int fd) { ::close(fd); }
void part(int fd) { ::close(fd); }
bool later() { return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR; }
std::string whyFailed() { return errno ? std::string(": ") + std::strerror(errno) : std::string(); }
void clearError() { errno = 0; }

bool wakePair(int fds[2]) {
  if (::pipe(fds) != 0) return false;
  setUp(fds[0]);
  setUp(fds[1]);
  return true;
}
void wake(int fd) {
  const char b = 1;
  [[maybe_unused]] auto n = ::write(fd, &b, 1);  // non-blocking: a full pipe already means "wake up"
}
void drainWake(int fd) {
  char buf[64];
  while (::read(fd, buf, sizeof buf) > 0) {
  }
}
void closeWake(int fds[2]) {
  ::close(fds[0]);
  ::close(fds[1]);
}

std::string realPath(const std::string &p) {
  char buf[PATH_MAX];
  if (!::realpath(p.c_str(), buf)) return {};
  return buf;
}

bool isFolder(const std::string &p) {
  struct stat st {};
  return ::stat(p.c_str(), &st) == 0 && S_ISDIR(st.st_mode);
}

bool names(const std::string &dir, std::vector<std::string> *out) {
  DIR *d = ::opendir(dir.c_str());
  if (!d) return false;
  while (const dirent *e = ::readdir(d)) out->push_back(e->d_name);
  ::closedir(d);
  return true;
}

int openFile(const std::string &p, std::uint64_t *size) {
  const int fd = ::open(p.c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
  if (fd < 0) return -1;
  struct stat st {};
  if (::fstat(fd, &st) != 0 || !S_ISREG(st.st_mode) || st.st_size < 0) {
    ::close(fd);
    return -1;
  }
  *size = static_cast<std::uint64_t>(st.st_size);
  return fd;
}
std::ptrdiff_t readFile(int fd, char *p, std::size_t n) { return ::read(fd, p, n); }
void closeFile(int fd) { ::close(fd); }

std::vector<Address> addresses() {
  std::vector<Address> out;
  ifaddrs *list = nullptr;
  if (getifaddrs(&list) != 0) return out;
  for (ifaddrs *i = list; i; i = i->ifa_next) {
    if (!i->ifa_addr || i->ifa_addr->sa_family != AF_INET) continue;
    if (!(i->ifa_flags & IFF_UP) || (i->ifa_flags & IFF_LOOPBACK)) continue;
    const auto *a = reinterpret_cast<const sockaddr_in *>(i->ifa_addr);
    const std::uint32_t h = ntohl(a->sin_addr.s_addr);
    if (!isLocalIPv4(h) || (h >> 24) == 127) continue;
    char buf[INET_ADDRSTRLEN] = {0};
    inet_ntop(AF_INET, &a->sin_addr, buf, sizeof buf);
    Address x;
    x.name = i->ifa_name ? i->ifa_name : "";
    x.ip = buf;
    const std::string &n = x.name;
    if (n == "en0") x.rank = 0;
    else if (n == "en1") x.rank = 1;
    else if (n.rfind("en", 0) == 0 || n.rfind("eth", 0) == 0 || n.rfind("wl", 0) == 0) x.rank = 2;
    else if (n.rfind("bridge", 0) == 0) x.rank = 3;  // Internet Sharing: a phone on the Mac's own hotspot
    else x.rank = 5;                                  // utun (VPN), docker…: last
    out.push_back(std::move(x));
  }
  freeifaddrs(list);
  return out;
}

}  // namespace rig::hostkit::remote::sys
#endif
