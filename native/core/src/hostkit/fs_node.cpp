// Node's fs / path behaviour for the hostkit scanners (fs_node.h). Moved out of patches.cpp (lane N1) by lane N2, so
// the My Samples scanner (samples.cpp) uses the very same calls; unchanged apart from fsReaddir's optional error.
#include "fs_node.h"

#if !defined(_WIN32)
#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <climits>
#include <cstdlib>
#include <cstring>

#include "js_text.h"

namespace rig::hostkit {

namespace {

// ---- paths (node:path, POSIX) -------------------------------------------------------------------------------------

std::string normalizeString(const std::string &p, bool allowAboveRoot) {
  std::vector<std::string> segs;
  std::size_t i = 0;
  while (i <= p.size()) {
    std::size_t j = p.find('/', i);
    if (j == std::string::npos) j = p.size();
    const std::string seg = p.substr(i, j - i);
    if (seg.empty() || seg == ".") {
      // skip
    } else if (seg == "..") {
      if (!segs.empty() && segs.back() != "..") {
        segs.pop_back();
      } else if (allowAboveRoot) {
        segs.push_back(seg);
      }
    } else {
      segs.push_back(seg);
    }
    i = j + 1;
  }
  std::string out;
  for (std::size_t k = 0; k < segs.size(); ++k) {
    if (k) out.push_back('/');
    out += segs[k];
  }
  return out;
}

struct UvErr {
  int code;
  const char *name, *text;
};
// libuv uv-common.c UV_ERRNO_MAP (the texts Node's fs errors carry)
const UvErr kUvErrors[] = {
    {EACCES, "EACCES", "permission denied"},
    {EAGAIN, "EAGAIN", "resource temporarily unavailable"},
    {EBADF, "EBADF", "bad file descriptor"},
    {EBUSY, "EBUSY", "resource busy or locked"},
    {EFAULT, "EFAULT", "bad address in system call argument"},
    {EFBIG, "EFBIG", "file too large"},
    {EINTR, "EINTR", "interrupted system call"},
    {EINVAL, "EINVAL", "invalid argument"},
    {EIO, "EIO", "i/o error"},
    {EISDIR, "EISDIR", "illegal operation on a directory"},
    {ELOOP, "ELOOP", "too many symbolic links encountered"},
    {EMFILE, "EMFILE", "too many open files"},
    {ENAMETOOLONG, "ENAMETOOLONG", "name too long"},
    {ENFILE, "ENFILE", "file table overflow"},
    {ENODEV, "ENODEV", "no such device"},
    {ENOENT, "ENOENT", "no such file or directory"},
    {ENOMEM, "ENOMEM", "not enough memory"},
    {ENOTDIR, "ENOTDIR", "not a directory"},
    {ENXIO, "ENXIO", "no such device or address"},
    {EOVERFLOW, "EOVERFLOW", "value too large for defined data type"},
    {EPERM, "EPERM", "operation not permitted"},
    {ETIMEDOUT, "ETIMEDOUT", "connection timed out"},
};

}  // namespace

#if defined(_WIN32)
/** node:path's win32 rules with '/' as the separator: "C:/", "//server/share/" and "/" are roots. */
std::string jsPathNormalize(const std::string &in) {
  std::string p = in, root;
  for (char &c : p) c = c == '\\' ? '/' : c;
  if (p.rfind("//?/", 0) == 0) p = p.rfind("//?/UNC/", 0) == 0 ? "//" + p.substr(8) : p.substr(4);
  if (p.empty()) return ".";
  const bool trailing = p.back() == '/';
  std::size_t rest = 0;
  if (p.size() > 1 && p[1] == ':' && ((p[0] | 32) >= 'a' && (p[0] | 32) <= 'z')) {
    root = p.substr(0, 2) + "/";
    rest = 2;
  } else if (p.size() > 2 && p[0] == '/' && p[1] == '/' && p[2] != '/') {
    const std::size_t server = p.find('/', 2);
    rest = server == std::string::npos ? p.size() : std::min(p.find('/', server + 1), p.size());
    root = p.substr(0, rest) + "/";
  } else if (p[0] == '/') {
    root = "/";
  }
  const std::string s = normalizeString(p.substr(rest), root.empty());
  if (s.empty()) return !root.empty() ? root : trailing ? "./" : ".";
  return root + s + (trailing ? "/" : "");
}
#else
std::string jsPathNormalize(const std::string &p) {
  if (p.empty()) return ".";
  const bool abs = p[0] == '/';
  const bool trailing = p.back() == '/';
  std::string s = normalizeString(p, !abs);
  if (s.empty()) return abs ? "/" : trailing ? "./" : ".";
  if (trailing) s.push_back('/');
  return abs ? "/" + s : s;
}
#endif

std::string jsPathJoin(const std::string &a, const std::string &b) {
  std::string j;
  if (!a.empty()) j = a;
  if (!b.empty()) j = j.empty() ? b : j + "/" + b;
  return j.empty() ? "." : jsPathNormalize(j);
}

/** server.js within(): `real` is `rootReal` or inside it. */
bool within(const std::string &rootReal, const std::string &real) {
  if (real == rootReal) return true;
  const std::string pre = !rootReal.empty() && rootReal.back() == '/' ? rootReal : rootReal + "/";
  return real.compare(0, pre.size(), pre) == 0;
}

// ---- fs calls with Node's error texts (FsError: fs_node.h) ---------------------------------------------------

FsError fsError(int e, const char *syscall, const std::string *path) {
  FsError f;
  f.enoent = e == ENOENT;
  const char *name = "UNKNOWN", *text = "unknown error";
  for (const UvErr &u : kUvErrors) {
    if (u.code == e) {
      name = u.name;
      text = u.text;
    }
  }
  f.message = std::string(name) + ": " + text + ", " + syscall;
  if (path) f.message += " '" + *path + "'";
  return f;
}

#if !defined(_WIN32)  // else fs_node_win.cpp

bool fsRealpath(const std::string &p, std::string *out, FsError *err) {
  char *r = ::realpath(p.c_str(), nullptr);
  if (!r) {
    if (err) *err = fsError(errno, "realpath", &p);
    return false;
  }
  // fsp.realpath(p) answers a string decoded as UTF-8 (invalid bytes -> U+FFFD), like readdir's names: a link to a
  // folder whose name is not UTF-8 then fails its stat as in Node (skipped), instead of putting raw bytes into the
  // JSON (n2-skeptic F4: the shell's JSONSerialization and the core's yyjson would refuse the whole answer / manifest)
  *out = decodeUtf8(r);
  std::free(r);
  return true;
}

bool fsStat(const std::string &p, FsStat *st, FsError *err) {
  if (::stat(p.c_str(), st) != 0) {
    if (err) *err = fsError(errno, "stat", &p);
    return false;
  }
  return true;
}

/** fsp.readFile(p, 'utf8'): the bytes, decoded as Node does. O_NONBLOCK: a FIFO reads as empty instead of blocking. */
bool fsReadText(const std::string &p, std::string *out, FsError *err) {
  const int fd = ::open(p.c_str(), O_RDONLY | O_CLOEXEC | O_NONBLOCK);
  if (fd < 0) {
    if (err) *err = fsError(errno, "open", &p);
    return false;
  }
  std::string bytes;
  char buf[65536];
  for (;;) {
    const ssize_t n = ::read(fd, buf, sizeof buf);
    if (n < 0) {
      if (errno == EINTR) continue;
      if (errno == EAGAIN) break;
      const int e = errno;
      ::close(fd);
      if (err) *err = fsError(e, "read", nullptr);
      return false;
    }
    if (n == 0) break;
    bytes.append(buf, static_cast<std::size_t>(n));
    if (bytes.size() > static_cast<std::size_t>(kReadCapBytes)) break;  // a device: stop (the caps are far below)
  }
  ::close(fd);
  *out = decodeUtf8(bytes);
  return true;
}

/** fsp.readdir(dir, {withFileTypes: true}): libuv's scandir order (strcmp of the raw names), '.' and '..' left out. */
bool fsReaddir(const std::string &dir, std::vector<Dirent> *out, FsError *err) {
  DIR *d = ::opendir(dir.c_str());
  if (!d) {
    if (err) *err = fsError(errno, "scandir", &dir);
    return false;
  }
  std::vector<std::pair<std::string, unsigned char>> raw;
  while (struct dirent *e = ::readdir(d)) {
    if (std::strcmp(e->d_name, ".") == 0 || std::strcmp(e->d_name, "..") == 0) continue;
    raw.emplace_back(e->d_name, e->d_type);
  }
  ::closedir(d);
  std::sort(raw.begin(), raw.end(),
            [](const auto &a, const auto &b) { return std::strcmp(a.first.c_str(), b.first.c_str()) < 0; });
  for (auto &r : raw) {
    Dirent x;
    unsigned char t = r.second;
    if (t == DT_UNKNOWN) {  // Node lstat()s entries the file system did not type
      struct stat st;
      const std::string p = dir + "/" + r.first;
      if (::lstat(p.c_str(), &st) == 0) {
        t = S_ISDIR(st.st_mode) ? DT_DIR : S_ISREG(st.st_mode) ? DT_REG : S_ISLNK(st.st_mode) ? DT_LNK : DT_UNKNOWN;
      }
    }
    x.isDir = t == DT_DIR;
    x.isFile = t == DT_REG;
    x.isLink = t == DT_LNK;
    x.name = decodeUtf8(r.first);
    out->push_back(std::move(x));
  }
  return true;
}

double mtimeMs(const FsStat &st) {
#if defined(__APPLE__)
  const double sec = static_cast<double>(st.st_mtimespec.tv_sec), nsec = static_cast<double>(st.st_mtimespec.tv_nsec);
#else
  const double sec = static_cast<double>(st.st_mtim.tv_sec), nsec = static_cast<double>(st.st_mtim.tv_nsec);
#endif
  return sec * 1e3 + nsec / 1e6;  // Node's msFromTimeSpec
}

std::string jsPathResolve(const std::string &p) {
  std::string path = p;
  if (path.empty() || path[0] != '/') {
    char buf[PATH_MAX];
    const char *cwd = ::getcwd(buf, sizeof buf);
    path = std::string(cwd ? cwd : "/") + "/" + path;
  }
  return "/" + normalizeString(path, false);
}

bool writeFileAtomic(const std::string &path, const std::string &data, std::string *err) {
  auto fail = [&](const std::string &what) {
    if (err) *err = what + ": " + std::strerror(errno);
    return false;
  };
  const std::size_t slash = path.find_last_of('/');
  if (slash != std::string::npos && slash > 0) {  // mkdir -p of the parent
    const std::string parent = path.substr(0, slash);
    for (std::size_t i = 1; i <= parent.size(); ++i) {
      if (i == parent.size() || parent[i] == '/') {
        const std::string p = parent.substr(0, i);
        if (::mkdir(p.c_str(), 0755) != 0 && errno != EEXIST) return fail("mkdir " + p);
      }
    }
  }
  static std::atomic<unsigned> seq{0};  // two writers in one process (the shell's queue, devhost's threads) never share
  const std::string tmp = path + ".tmp-" + std::to_string(::getpid()) + "-" + std::to_string(seq++);
  const int fd = ::open(tmp.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
  if (fd < 0) return fail("open " + tmp);
  std::size_t done = 0;
  while (done < data.size()) {
    const ssize_t n = ::write(fd, data.data() + done, data.size() - done);
    if (n < 0) {
      if (errno == EINTR) continue;
      const int e = errno;
      ::close(fd);
      ::unlink(tmp.c_str());
      errno = e;
      return fail("write " + tmp);
    }
    done += static_cast<std::size_t>(n);
  }
  if (::close(fd) != 0) {
    const int e = errno;
    ::unlink(tmp.c_str());
    errno = e;
    return fail("close " + tmp);
  }
  if (::rename(tmp.c_str(), path.c_str()) != 0) {
    const int e = errno;
    ::unlink(tmp.c_str());
    errno = e;
    return fail("rename " + path);
  }
  return true;
}

#endif

}  // namespace rig::hostkit
