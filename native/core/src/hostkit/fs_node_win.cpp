// Windows: the file calls of fs_node.h (fs_node.cpp has the POSIX ones and what both share). Wide calls only, on
// "\\?\" paths: no MAX_PATH, no ANSI code page, and a name that ends in a dot or is "aux" opens as itself. Errors are
// Node's, through libuv's Windows table (uv_translate_sys_error).
#if defined(_WIN32)
#include "fs_node.h"

#include <windows.h>

#include <atomic>
#include <cerrno>
#include <cstring>

namespace rig::hostkit {

namespace {

std::wstring wide(const std::string &s) {
  if (s.empty()) return {};
  const int len = static_cast<int>(s.size());
  std::wstring w(static_cast<std::size_t>(MultiByteToWideChar(CP_UTF8, 0, s.data(), len, nullptr, 0)), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), len, w.data(), static_cast<int>(w.size()));
  return w;
}

/** UTF-8; a lone surrogate (NTFS allows one in a name) becomes U+FFFD, as in Node. */
std::string utf8(const wchar_t *w, std::size_t n) {
  if (!n) return {};
  const int len = static_cast<int>(n);
  std::string s(static_cast<std::size_t>(WideCharToMultiByte(CP_UTF8, 0, w, len, nullptr, 0, nullptr, nullptr)), '\0');
  WideCharToMultiByte(CP_UTF8, 0, w, len, s.data(), static_cast<int>(s.size()), nullptr, nullptr);
  return s;
}

/** The path for a wide call: absolute, "\\?\C:\..." or "\\?\UNC\server\share\...". */
std::wstring native(const std::string &p) {
  std::string a = jsPathResolve(p);
  for (char &c : a) c = c == '/' ? '\\' : c;
  return a.rfind("\\\\", 0) == 0 ? L"\\\\?\\UNC" + wide(a.substr(1)) : L"\\\\?\\" + wide(a);
}

int errnoOf(DWORD e) {
  switch (e) {
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND:
    case ERROR_INVALID_NAME:
    case ERROR_INVALID_DRIVE:
    case ERROR_BAD_PATHNAME:
    case ERROR_BAD_NETPATH:
    case ERROR_BAD_NET_NAME:
    case ERROR_DIRECTORY:
      return ENOENT;
    case ERROR_NOACCESS:
      return EACCES;
    case ERROR_ACCESS_DENIED:
    case ERROR_PRIVILEGE_NOT_HELD:
      return EPERM;
    case ERROR_SHARING_VIOLATION:
    case ERROR_LOCK_VIOLATION:
      return EBUSY;
    case ERROR_FILE_EXISTS:
    case ERROR_ALREADY_EXISTS:
      return EEXIST;
    case ERROR_CANT_RESOLVE_FILENAME:
      return ELOOP;
    case ERROR_FILENAME_EXCED_RANGE:
      return ENAMETOOLONG;
    case ERROR_TOO_MANY_OPEN_FILES:
      return EMFILE;
    case ERROR_NOT_ENOUGH_MEMORY:
    case ERROR_OUTOFMEMORY:
      return ENOMEM;
    case ERROR_DISK_FULL:
    case ERROR_HANDLE_DISK_FULL:
      return ENOSPC;
    case ERROR_WRITE_PROTECT:
      return EROFS;
    default:
      return EIO;
  }
}

struct Handle {
  HANDLE h;
  explicit Handle(HANDLE x) : h(x) {}
  ~Handle() {
    if (ok()) CloseHandle(h);
  }
  Handle(const Handle &) = delete;
  Handle &operator=(const Handle &) = delete;
  bool ok() const { return h != INVALID_HANDLE_VALUE; }
};

/** A file or folder that is there, links followed; never in the way of whoever writes, renames or deletes it. */
HANDLE openThere(const std::string &p, DWORD access) {
  return CreateFileW(native(p).c_str(), access, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                     OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS, nullptr);
}

/** `e` as an FsError; false, for `return failed(...)`. */
bool failed(FsError *err, DWORD e, const char *call, const std::string *path) {
  if (err) *err = fsError(errnoOf(e), call, path);
  return false;
}

}  // namespace

std::string jsPathResolve(const std::string &p) {
  std::string a = jsPathNormalize(p);
  const bool drive = a.size() > 1 && a[1] == ':', share = a.rfind("//", 0) == 0;
  if (!drive && !share) {
    std::wstring w(GetCurrentDirectoryW(0, nullptr), L'\0');
    w.resize(GetCurrentDirectoryW(static_cast<DWORD>(w.size()), w.data()));
    const std::string cwd = jsPathNormalize(utf8(w.data(), w.size()));
    a = a[0] == '/' ? cwd.substr(0, 2) + a : jsPathNormalize(cwd + "/" + a);
  }
  if (a.size() > 3 && a.back() == '/') {
    // "//server/share/" is a root and keeps its slash
    const std::size_t sep = a.rfind("//", 0) == 0 ? a.find('/', a.find('/', 2) + 1) : std::string::npos;
    if (sep != a.size() - 1) a.pop_back();
  }
  return a;
}

bool fsRealpath(const std::string &p, std::string *out, FsError *err) {
  const Handle f(openThere(p, 0));
  if (!f.ok()) return failed(err, GetLastError(), "realpath", &p);
  std::wstring w(512, L'\0');
  for (;;) {
    const DWORD n = GetFinalPathNameByHandleW(f.h, w.data(), static_cast<DWORD>(w.size()), VOLUME_NAME_DOS);
    if (!n) return failed(err, GetLastError(), "realpath", &p);
    const bool fits = n < w.size();
    w.resize(n);
    if (fits) break;
  }
  *out = jsPathResolve(utf8(w.data(), w.size()));  // drops "\\?\"
  return true;
}

bool fsStat(const std::string &p, FsStat *st, FsError *err) {
  const Handle f(openThere(p, FILE_READ_ATTRIBUTES));
  BY_HANDLE_FILE_INFORMATION i;
  if (!f.ok() || !GetFileInformationByHandle(f.h, &i)) return failed(err, GetLastError(), "stat", &p);
  st->dir = (i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
  st->file = !st->dir && GetFileType(f.h) == FILE_TYPE_DISK;
  st->st_size = static_cast<std::int64_t>((static_cast<std::uint64_t>(i.nFileSizeHigh) << 32) | i.nFileSizeLow);
  st->mtime100ns = static_cast<std::int64_t>((static_cast<std::uint64_t>(i.ftLastWriteTime.dwHighDateTime) << 32) |
                                             i.ftLastWriteTime.dwLowDateTime) -
                   116444736000000000;  // 1601 to 1970
  return true;
}

bool fsReadText(const std::string &p, std::string *out, FsError *err) {
  const Handle f(openThere(p, GENERIC_READ));
  if (!f.ok()) return failed(err, GetLastError(), "open", &p);
  BY_HANDLE_FILE_INFORMATION i;
  if (GetFileInformationByHandle(f.h, &i) && (i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) {
    if (err) *err = fsError(EISDIR, "read", nullptr);
    return false;
  }
  std::string bytes;
  char buf[65536];
  while (bytes.size() <= kReadCapBytes) {
    DWORD n = 0;
    if (!ReadFile(f.h, buf, sizeof buf, &n, nullptr)) return failed(err, GetLastError(), "read", nullptr);
    if (!n) break;
    bytes.append(buf, n);
  }
  *out = decodeUtf8(bytes);
  return true;
}

/** The order is the volume's (NTFS: by name without case), which is what libuv hands Node here. A reparse point is a
 *  link, as in libuv (symlink, junction, a OneDrive folder): the callers follow it and check where it leads. */
bool fsReaddir(const std::string &dir, std::vector<Dirent> *out, FsError *err) {
  std::wstring pattern = native(dir);
  pattern += pattern.back() == L'\\' ? L"*" : L"\\*";
  WIN32_FIND_DATAW d;
  const HANDLE h = FindFirstFileExW(pattern.c_str(), FindExInfoBasic, &d, FindExSearchNameMatch, nullptr, 0);
  if (h == INVALID_HANDLE_VALUE) {
    const DWORD e = GetLastError();
    if (e == ERROR_FILE_NOT_FOUND) return true;  // the empty root of a drive
    FsStat st;
    if (fsStat(dir, &st, nullptr) && !isDirectory(st)) {
      if (err) *err = fsError(ENOTDIR, "scandir", &dir);
      return false;
    }
    return failed(err, e, "scandir", &dir);
  }
  do {
    if (std::wcscmp(d.cFileName, L".") == 0 || std::wcscmp(d.cFileName, L"..") == 0) continue;
    Dirent x;
    x.name = utf8(d.cFileName, std::wcslen(d.cFileName));
    x.isLink = (d.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0;
    x.isDir = !x.isLink && (d.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY);
    x.isFile = !x.isLink && !x.isDir;
    out->push_back(std::move(x));
  } while (FindNextFileW(h, &d));
  FindClose(h);
  return true;
}

double mtimeMs(const FsStat &st) {
  const std::int64_t s = st.mtime100ns / 10000000, rest = st.mtime100ns % 10000000;
  return static_cast<double>(s) * 1e3 + static_cast<double>(rest * 100) / 1e6;  // Node's msFromTimeSpec
}

bool writeFileAtomic(const std::string &path, const std::string &data, std::string *err) {
  const auto fail = [&](const std::string &what, DWORD e) {
    if (err) *err = what + ": " + std::strerror(errnoOf(e));
    return false;
  };
  const std::string to = jsPathResolve(path);
  for (std::size_t i = to.find('/', to.rfind("//", 0) == 0 ? to.find('/', 2) + 1 : 0); i != std::string::npos;
       i = to.find('/', i + 1)) {
    const std::string dir = to.substr(0, i);
    FsStat st;
    if (dir.size() < 3 || (fsStat(dir, &st, nullptr) && isDirectory(st))) continue;
    const DWORD made = CreateDirectoryW(native(dir).c_str(), nullptr) ? 0 : GetLastError();
    if (made && made != ERROR_ALREADY_EXISTS) return fail("mkdir " + dir, made);
  }
  static std::atomic<unsigned> seq{0};
  const std::string tmp = to + ".tmp-" + std::to_string(GetCurrentProcessId()) + "-" + std::to_string(seq++);
  DWORD e = 0;
  {
    const Handle f(CreateFileW(native(tmp).c_str(), GENERIC_WRITE, 0, nullptr, CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL,
                               nullptr));
    if (!f.ok()) return fail("open " + tmp, GetLastError());
    for (std::size_t done = 0; done < data.size() && !e;) {
      const DWORD want = static_cast<DWORD>(std::min<std::size_t>(data.size() - done, 1u << 30));
      DWORD n = 0;
      if (!WriteFile(f.h, data.data() + done, want, &n, nullptr)) e = GetLastError();
      done += n;
    }
  }
  if (e) {
    DeleteFileW(native(tmp).c_str());
    return fail("write " + tmp, e);
  }
  // a reader without FILE_SHARE_DELETE (the core's own fopen, a virus scanner) holds the old file for a moment
  for (int i = 0; i < 50; ++i) {
    if (MoveFileExW(native(tmp).c_str(), native(to).c_str(), MOVEFILE_REPLACE_EXISTING)) return true;
    e = GetLastError();
    if (e != ERROR_SHARING_VIOLATION && e != ERROR_ACCESS_DENIED) break;
    Sleep(10);
  }
  DeleteFileW(native(tmp).c_str());
  return fail("rename " + to, e);
}

}  // namespace rig::hostkit
#endif
