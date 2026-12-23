// The system calls of the browser remote's server and its static route, under one set of names: on macOS and Linux
// they are the POSIX calls themselves, on Windows net_sys_win.cpp does the same with Winsock and wide file calls.
//
// What differs on Windows, and is handled there:
//   - a socket's error isn't in errno, and a socket isn't a file descriptor (closeSocket and closeFile are two things);
//     a SOCKET fits an int (Windows uses 32 bits of a handle), so the server keeps its ints
//   - SO_REUSEADDR would let another program take the port over while it is in use: listeners get
//     SO_EXCLUSIVEADDRUSE instead, and a closed server's port is free at once without either
//   - poll() can't wait for a pipe: the wake-up is a pair of UDP sockets on 127.0.0.1 that only hear each other
#pragma once
#if defined(_WIN32)
#include <winsock2.h>
#include <ws2tcpip.h>
#else
#include <arpa/inet.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#endif

#include <cstddef>
#include <cstdint>
#include <string>
#include <utility>
#include <vector>

namespace rig::hostkit::remote::sys {

#if defined(_WIN32)
using Poll = WSAPOLLFD;
#else
using Poll = ::pollfd;
#endif

/** An int as the system's own socket calls take it (bind, setsockopt, ...), and an option's value. */
#if defined(_WIN32)
inline SOCKET raw(int fd) { return static_cast<SOCKET>(static_cast<std::intptr_t>(fd)); }
inline const char *opt(const void *v) { return static_cast<const char *>(v); }
#else
inline int raw(int fd) { return fd; }
inline const void *opt(const void *v) { return v; }
#endif

/** Before the first socket (Windows: WSAStartup, once). */
void init();
/** Random bytes for tokens and codes; ends the program rather than give weak ones. */
void random(std::uint8_t *p, std::size_t n);

inline Poll pollFor(int fd, short events) {
#if defined(_WIN32)
  return Poll{static_cast<SOCKET>(static_cast<std::intptr_t>(fd)), events, 0};
#else
  return Poll{fd, events, 0};
#endif
}
int poll(std::vector<Poll> &fds, int ms);

/** A socket, or -1. */
int socket(int family, int type);
/** What a listener needs before bind (see above). */
void ownPort(int fd);
int accept(int fd, sockaddr *a, socklen_t *len);
/** Never waits, isn't inherited by programs this one starts, and raises no signal. */
void setUp(int fd);
std::ptrdiff_t recv(int fd, char *p, std::size_t n);
std::ptrdiff_t send(int fd, const char *p, std::size_t n);
void closeSocket(int fd);
/** Closes a connection whose last words must arrive, on the thread that calls poll. Windows throws away what the other
 *  side has not read yet when a socket closes over something unread here (a phone's message that crossed our "removed"),
 *  so there it stays half open until the other side has closed, a second at most. */
void part(int fd);
/** After a failed recv / send: nothing is wrong, try again when poll says so. */
bool later();
/** ": why" of the last failed socket call, or "". */
std::string whyFailed();
void clearError();

/** [0] is polled and read by the server, [1] written by any thread. */
bool wakePair(int fds[2]);
void wake(int fd);
void drainWake(int fd);
void closeWake(int fds[2]);

/** The folder or file behind `path`, links resolved, as the disk spells it, '/' on every system; "" when it isn't
 *  there. */
std::string realPath(const std::string &path);
bool isFolder(const std::string &path);
/** Names in a folder, as the disk spells them; false when it can't be read. */
bool names(const std::string &dir, std::vector<std::string> *out);
/** Opens a regular file for reading, never through a link in its last part: a file descriptor, or -1. */
int openFile(const std::string &path, std::uint64_t *size);
std::ptrdiff_t readFile(int fd, char *p, std::size_t n);
void closeFile(int fd);

struct Address {
  std::string name;  // en0; on Windows what its settings call it ("Wi-Fi")
  std::string ip;    // IPv4
  int rank = 5;      // the best for a phone first
};
/** This machine's IPv4 addresses on local networks, not sorted. `rank`: 0 the likeliest one a phone reaches. */
std::vector<Address> addresses();

}  // namespace rig::hostkit::remote::sys
