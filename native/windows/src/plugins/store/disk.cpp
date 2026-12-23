#include "disk.h"

#include <algorithm>
#include <chrono>
#include <cstring>
#include <functional>
#include <random>
#include <thread>

#include "sha256.h"

#if defined(_WIN32)
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>
#endif

namespace rigplug::disk {

fs::path path(std::string_view s) { return fs::path(std::u8string(s.begin(), s.end())); }

fs::path plain(const fs::path &p) {
#if defined(_WIN32)
  const std::wstring &w = p.native();
  if (w.starts_with(L"\\\\?\\UNC\\")) return L"\\\\" + w.substr(8);
  if (w.starts_with(L"\\\\?\\")) return w.substr(4);
#endif
  return p;
}

std::string utf8(const fs::path &p) {
  const std::u8string s = plain(p).u8string();
  return {s.begin(), s.end()};
}

fs::path deep(const fs::path &p) {
#if defined(_WIN32)
  if (p.native().starts_with(L"\\\\?\\")) return p;
  std::error_code ec;
  std::wstring w = fs::absolute(p, ec).lexically_normal().make_preferred().native();
  while (w.size() > 3 && w.back() == L'\\') w.pop_back();
  return w.starts_with(L"\\\\") ? L"\\\\?\\UNC\\" + w.substr(2) : L"\\\\?\\" + w;
#else
  return p;
#endif
}

fs::path join(const fs::path &dir, std::string_view rel) { return dir / path(rel).make_preferred(); }

std::string unique() {
  static thread_local std::mt19937_64 r{std::random_device{}() ^
                                        static_cast<std::uint64_t>(std::chrono::steady_clock::now().time_since_epoch().count())};
  std::string s;
  for (int i = 0; i < 2; ++i)
    for (std::uint64_t v = r(), k = 0; k < 16; ++k, v >>= 4) s += "0123456789abcdef"[v & 15];
  return s;
}

std::optional<std::vector<std::string>> names(const fs::path &dir) {
  std::error_code ec;
  std::vector<std::string> out;
  for (fs::directory_iterator it(deep(dir), ec), end; !ec && it != end; it.increment(ec)) {
    const std::u8string n = it->path().filename().u8string();
    out.emplace_back(n.begin(), n.end());
  }
  if (ec) return std::nullopt;
  std::sort(out.begin(), out.end());
  return out;
}

namespace {

/** An open file that isn't followed through links; `each` gets its bytes in pieces. */
bool readThrough(const fs::path &dir, std::string_view rel, std::int64_t max, std::int64_t *size,
                 const std::function<void(const char *, std::size_t)> &each);

}  // namespace

std::optional<std::string> read(const fs::path &dir, std::string_view rel, std::int64_t max) {
  std::string s;
  std::int64_t size = 0;
  if (!readThrough(dir, rel, max, &size, [&](const char *p, std::size_t n) {
        if (s.empty()) s.reserve(static_cast<std::size_t>(size));
        s.append(p, n);
      }))
    return std::nullopt;
  return s;
}

std::optional<std::string> hash(const fs::path &dir, std::string_view rel, std::int64_t max) {
  Sha256 h;
  std::int64_t size = 0;
  if (!readThrough(dir, rel, max, &size, [&](const char *p, std::size_t n) { h.add(p, n); })) return std::nullopt;
  return h.hex();
}

void remove(const fs::path &p) {
  std::error_code ec;
#if defined(_WIN32)
  // a read-only file in it, or somebody still reading: a few tries, and what stays is swept at the next launch
  for (int i = 0; i < 5; ++i) {
    fs::remove_all(deep(p), ec);
    if (!ec) return;
    for (fs::recursive_directory_iterator it(deep(p), fs::directory_options::skip_permission_denied, ec), end;
         !ec && it != end; it.increment(ec))
      fs::permissions(it->path(), fs::perms::owner_write, fs::perm_options::add | fs::perm_options::nofollow, ec);
    std::this_thread::sleep_for(std::chrono::milliseconds(50));
  }
#else
  fs::remove_all(p, ec);
#endif
}

std::int64_t freeBytes(const fs::path &dir) {
  std::error_code ec;
  const fs::space_info s = fs::space(deep(dir), ec);
  return ec ? -1 : static_cast<std::int64_t>(std::min<std::uintmax_t>(s.available, INT64_MAX));
}

#if defined(_WIN32)

namespace {

std::string words(DWORD e) {
  wchar_t *w = nullptr;
  const DWORD n = FormatMessageW(FORMAT_MESSAGE_ALLOCATE_BUFFER | FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS,
                                 nullptr, e, 0, reinterpret_cast<wchar_t *>(&w), 0, nullptr);
  std::string s = n ? utf8(fs::path(std::wstring(w, n))) : "error " + std::to_string(e);
  LocalFree(w);
  while (!s.empty() && (s.back() == '\n' || s.back() == '\r' || s.back() == ' ' || s.back() == '.')) s.pop_back();
  return s;
}

struct Handle {
  HANDLE h;
  ~Handle() {
    if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
  }
  explicit operator bool() const { return h != INVALID_HANDLE_VALUE; }
};
constexpr DWORD kShare = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
constexpr DWORD kAway = FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS | FILE_ATTRIBUTE_RECALL_ON_OPEN | FILE_ATTRIBUTE_OFFLINE;

std::wstring finalPath(HANDLE h) {
  std::wstring w(512, L'\0');
  for (;;) {
    const DWORD n = GetFinalPathNameByHandleW(h, w.data(), static_cast<DWORD>(w.size()), VOLUME_NAME_DOS);
    const bool fits = n < w.size();
    w.resize(n);
    if (fits) return w;
  }
}

/** Some programs hold a file for a moment after it was made. */
bool patiently(const std::function<BOOL()> &f, DWORD *e) {
  for (int i = 0;; ++i) {
    if (f()) return true;
    *e = GetLastError();
    if ((*e != ERROR_SHARING_VIOLATION && *e != ERROR_ACCESS_DENIED && *e != ERROR_LOCK_VIOLATION) || i == 60) return false;
    Sleep(25);
  }
}

bool readThrough(const fs::path &dir, std::string_view rel, std::int64_t max, std::int64_t *size,
                 const std::function<void(const char *, std::size_t)> &each) {
  const Handle d{CreateFileW(deep(dir).c_str(), FILE_READ_ATTRIBUTES, kShare, nullptr, OPEN_EXISTING,
                             FILE_FLAG_BACKUP_SEMANTICS, nullptr)};
  const Handle f{CreateFileW(join(deep(dir), rel).c_str(), GENERIC_READ, kShare, nullptr, OPEN_EXISTING,
                             FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL | FILE_FLAG_SEQUENTIAL_SCAN, nullptr)};
  BY_HANDLE_FILE_INFORMATION i;
  if (!d || !f || !GetFileInformationByHandle(f.h, &i) || GetFileType(f.h) != FILE_TYPE_DISK) return false;
  if (i.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT | kAway)) return false;
  // where it really is: a junction on the way leads the handle elsewhere
  const std::wstring want = join(fs::path(finalPath(d.h)), rel).native(), is = finalPath(f.h);
  if (CompareStringOrdinal(want.c_str(), -1, is.c_str(), -1, TRUE) != CSTR_EQUAL) return false;
  *size = static_cast<std::int64_t>(std::uint64_t(i.nFileSizeHigh) << 32 | i.nFileSizeLow);
  if (*size > max) return false;
  std::vector<char> buf(1 << 18);
  std::int64_t got = 0;
  for (;;) {
    DWORD n = 0;
    if (!ReadFile(f.h, buf.data(), static_cast<DWORD>(buf.size()), &n, nullptr)) return false;
    if (!n) return got == *size;
    got += n;
    if (got > *size) return false;
    each(buf.data(), n);
  }
}

std::string write(const fs::path &p, std::string_view bytes, bool flush) {
  std::error_code ec;
  fs::create_directories(p.parent_path(), ec);
  std::string why;
  {
    const Handle f{CreateFileW(p.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr)};
    if (!f) return words(GetLastError());
    for (std::size_t at = 0; at < bytes.size() && why.empty();) {
      DWORD n = 0;
      const DWORD want = static_cast<DWORD>(std::min<std::size_t>(bytes.size() - at, 1u << 24));
      if (!WriteFile(f.h, bytes.data() + at, want, &n, nullptr)) why = words(GetLastError());
      at += n;
    }
    if (why.empty() && flush && !FlushFileBuffers(f.h)) why = words(GetLastError());
  }
  if (!why.empty()) DeleteFileW(p.c_str());
  return why;
}

}  // namespace

Entry look(const fs::path &p) {
  Entry e;
  const Handle f{CreateFileW(deep(p).c_str(), FILE_READ_ATTRIBUTES, kShare, nullptr, OPEN_EXISTING,
                             FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL, nullptr)};
  BY_HANDLE_FILE_INFORMATION i;
  if (!f || !GetFileInformationByHandle(f.h, &i)) return e;
  e.there = true;
  FILE_ATTRIBUTE_TAG_INFO tag{};
  if (i.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) {
    GetFileInformationByHandleEx(f.h, FileAttributeTagInfo, &tag, sizeof tag);
    e.link = IsReparseTagNameSurrogate(tag.ReparseTag) != 0;  // a symlink or a junction, not OneDrive's marks
  }
  e.away = (i.dwFileAttributes & kAway) != 0;
  e.dir = !e.link && (i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY);
  e.file = !e.link && !e.dir;
  e.size = static_cast<std::int64_t>(std::uint64_t(i.nFileSizeHigh) << 32 | i.nFileSizeLow);
  e.mtime = static_cast<std::int64_t>(std::uint64_t(i.ftLastWriteTime.dwHighDateTime) << 32 | i.ftLastWriteTime.dwLowDateTime);
  e.ino = std::uint64_t(i.nFileIndexHigh) << 32 | i.nFileIndexLow;
  return e;
}

std::string writeNew(const fs::path &p, std::string_view bytes) { return write(deep(p), bytes, false); }

std::string writeOver(const fs::path &p, std::string_view bytes) {
  const fs::path to = deep(p), tmp = to.parent_path() / path(".tmp-" + unique());
  if (const std::string why = write(tmp, bytes, true); !why.empty()) return why;
  DWORD e = 0;
  if (patiently([&] { return MoveFileExW(tmp.c_str(), to.c_str(), MOVEFILE_REPLACE_EXISTING); }, &e)) return "";
  DeleteFileW(tmp.c_str());
  return words(e);
}

std::string move(const fs::path &from, const fs::path &to) {
  DWORD e = 0;
  const fs::path a = deep(from), b = deep(to);
  return patiently([&] { return MoveFileExW(a.c_str(), b.c_str(), 0); }, &e) ? "" : words(e);
}

#else

namespace {

bool readThrough(const fs::path &dir, std::string_view rel, std::int64_t max, std::int64_t *size,
                 const std::function<void(const char *, std::size_t)> &each) {
  int fd = ::open(dir.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC);
  for (std::size_t i = 0; fd >= 0 && i <= rel.size();) {
    const std::size_t e = std::min(rel.find('/', i), rel.size());
    const int next = ::openat(fd, std::string(rel.substr(i, e - i)).c_str(),
                              O_RDONLY | O_NOFOLLOW | O_CLOEXEC | (e < rel.size() ? O_DIRECTORY : O_NONBLOCK));
    ::close(fd);
    fd = next;
    i = e + 1;
  }
  if (fd < 0) return false;
  struct stat st;
  bool ok = ::fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_size <= max;
  *size = st.st_size;
  std::vector<char> buf(1 << 18);
  std::int64_t got = 0;
  while (ok) {
    const ssize_t n = ::read(fd, buf.data(), buf.size());
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) {
      ok = n == 0 && got == *size;
      break;
    }
    got += n;
    ok = got <= *size;
    if (ok) each(buf.data(), static_cast<std::size_t>(n));
  }
  ::close(fd);
  return ok;
}

}  // namespace

Entry look(const fs::path &p) {
  Entry e;
  struct stat st;
  if (::lstat(p.c_str(), &st) != 0) return e;
  e.there = true;
  e.link = S_ISLNK(st.st_mode);
  e.dir = S_ISDIR(st.st_mode);
  e.file = S_ISREG(st.st_mode);
  e.size = st.st_size;
#if defined(__APPLE__)
  e.mtime = std::int64_t(st.st_mtimespec.tv_sec) * 1000000000 + st.st_mtimespec.tv_nsec;
#else
  e.mtime = std::int64_t(st.st_mtim.tv_sec) * 1000000000 + st.st_mtim.tv_nsec;
#endif
  e.ino = st.st_ino;
  return e;
}

std::string writeNew(const fs::path &p, std::string_view bytes) {
  std::error_code ec;
  fs::create_directories(p.parent_path(), ec);
  const int fd = ::open(p.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
  if (fd < 0) return std::strerror(errno);
  std::string why;
  for (std::size_t at = 0; at < bytes.size();) {
    const ssize_t n = ::write(fd, bytes.data() + at, bytes.size() - at);
    if (n < 0 && errno == EINTR) continue;
    if (n <= 0) {
      why = std::strerror(errno);
      break;
    }
    at += static_cast<std::size_t>(n);
  }
  ::close(fd);
  if (!why.empty()) ::unlink(p.c_str());
  return why;
}

std::string writeOver(const fs::path &p, std::string_view bytes) {
  const fs::path tmp = p.parent_path() / path(".tmp-" + unique());
  if (const std::string why = writeNew(tmp, bytes); !why.empty()) return why;
  return ::rename(tmp.c_str(), p.c_str()) == 0 ? "" : std::strerror(errno);
}

std::string move(const fs::path &from, const fs::path &to) {
  if (look(to).there) return "something is there already";
  return ::rename(from.c_str(), to.c_str()) == 0 ? "" : std::strerror(errno);
}

#endif

}  // namespace rigplug::disk
