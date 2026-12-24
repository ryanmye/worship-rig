// Windows only: the POSIX file calls sample_delete.cpp (and its test) make, on UTF-8 paths with '/'. Included last there,
// since it gives the calls their names by macros. Same meaning, with NTFS' own means: a link is a symlink or a junction
// (a OneDrive folder is none), a folder's descriptor follows it when it is renamed, and nothing is replaced where POSIX
// would not replace it.
#pragma once
#if defined(_WIN32)
#include <windows.h>

#include <fcntl.h>
#include <io.h>
#include <process.h>
#include <sys/stat.h>

#include <algorithm>
#include <cerrno>
#include <cstddef>
#include <cstdint>
#include <string>

#include "fs_node.h"

namespace rigposix {

struct Stat {
  std::uint64_t st_dev = 0, st_ino = 0;
  unsigned st_mode = 0;
};
constexpr unsigned kDir = 1, kFile = 2, kLink = 4;

inline std::wstring wide(const std::string &p) {
  std::string a = rig::hostkit::jsPathResolve(p);
  std::replace(a.begin(), a.end(), '/', '\\');
  a = a.rfind("\\\\", 0) == 0 ? "\\\\?\\UNC" + a.substr(1) : "\\\\?\\" + a;
  std::wstring w(static_cast<std::size_t>(MultiByteToWideChar(CP_UTF8, 0, a.data(), static_cast<int>(a.size()), nullptr, 0)), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, a.data(), static_cast<int>(a.size()), w.data(), static_cast<int>(w.size()));
  return w;
}
inline int fail(DWORD e = GetLastError()) {
  switch (e) {
    case ERROR_FILE_NOT_FOUND:
    case ERROR_PATH_NOT_FOUND:
    case ERROR_INVALID_NAME: errno = ENOENT; break;
    case ERROR_ACCESS_DENIED: errno = EACCES; break;
    case ERROR_WRITE_PROTECT: errno = EROFS; break;
    case ERROR_FILE_EXISTS:
    case ERROR_ALREADY_EXISTS: errno = EEXIST; break;
    case ERROR_SHARING_VIOLATION:
    case ERROR_LOCK_VIOLATION: errno = EBUSY; break;
    case ERROR_DISK_FULL:
    case ERROR_HANDLE_DISK_FULL: errno = ENOSPC; break;
    case ERROR_INVALID_FUNCTION:
    case ERROR_NOT_SUPPORTED: errno = ENOTSUP; break;  // no hard links on this volume
    default: errno = EIO;
  }
  return -1;
}

constexpr DWORD kShare = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
constexpr DWORD kItself = FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT;

inline int read(HANDLE h, Stat *st) {
  BY_HANDLE_FILE_INFORMATION i;
  if (!GetFileInformationByHandle(h, &i)) return fail();
  st->st_dev = i.dwVolumeSerialNumber;
  st->st_ino = std::uint64_t{i.nFileIndexHigh} << 32 | i.nFileIndexLow;
  st->st_mode = i.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY ? kDir : kFile;
  FILE_ATTRIBUTE_TAG_INFO t{};
  if ((i.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) &&
      GetFileInformationByHandleEx(h, FileAttributeTagInfo, &t, sizeof t) && IsReparseTagNameSurrogate(t.ReparseTag))
    st->st_mode = kLink;
  return 0;
}
inline int lstatOf(const std::wstring &p, Stat *st) {
  const HANDLE h = CreateFileW(p.c_str(), FILE_READ_ATTRIBUTES, kShare, nullptr, OPEN_EXISTING, kItself, nullptr);
  if (h == INVALID_HANDLE_VALUE) return fail();
  const int r = read(h, st);
  CloseHandle(h);
  return r;
}
/** `name` in the folder behind `dfd`, wherever that is now. */
inline std::wstring in(int dfd, const char *name) {
  std::wstring w(32768, L'\0');
  const DWORD n = GetFinalPathNameByHandleW(reinterpret_cast<HANDLE>(_get_osfhandle(dfd)), w.data(), static_cast<DWORD>(w.size()),
                                            VOLUME_NAME_DOS);
  w.resize(n < w.size() ? n : 0);
  const std::string s(name);
  std::wstring f(static_cast<std::size_t>(MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), nullptr, 0)), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, s.data(), static_cast<int>(s.size()), f.data(), static_cast<int>(f.size()));
  return w + L"\\" + f;
}

inline int lstat(const char *p, Stat *st) { return lstatOf(wide(p), st); }
inline int fstat(int fd, Stat *st) { return read(reinterpret_cast<HANDLE>(_get_osfhandle(fd)), st); }
inline int fstatat(int dfd, const char *name, Stat *st, int) { return lstatOf(in(dfd, name), st); }

/** Folders only, never through a link. */
inline int openDir(const char *p, int) {
  const HANDLE h = CreateFileW(wide(p).c_str(), FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY, kShare, nullptr, OPEN_EXISTING, kItself, nullptr);
  if (h == INVALID_HANDLE_VALUE) return fail();
  Stat st;
  if (read(h, &st) != 0 || st.st_mode != kDir) {
    CloseHandle(h);
    errno = ENOTDIR;
    return -1;
  }
  const int fd = _open_osfhandle(reinterpret_cast<std::intptr_t>(h), _O_RDONLY);
  if (fd < 0) CloseHandle(h);
  return fd;
}
/** A new file only (O_CREAT | O_EXCL). */
inline int openat(int dfd, const char *name, int, int) {
  const HANDLE h = CreateFileW(in(dfd, name).c_str(), GENERIC_WRITE, FILE_SHARE_READ, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (h == INVALID_HANDLE_VALUE) return fail();
  const int fd = _open_osfhandle(reinterpret_cast<std::intptr_t>(h), _O_WRONLY | _O_BINARY);
  if (fd < 0) CloseHandle(h);
  return fd;
}
inline std::ptrdiff_t write(int fd, const void *p, std::size_t n) {
  return ::_write(fd, p, static_cast<unsigned>(std::min<std::size_t>(n, 1u << 30)));
}
inline int fsync(int fd) { return ::_commit(fd); }
inline int close(int fd) { return ::_close(fd); }
inline int unlinkat(int dfd, const char *name, int) { return DeleteFileW(in(dfd, name).c_str()) ? 0 : fail(); }
inline int linkat(int from, const char *a, int to, const char *b, int) {
  return CreateHardLinkW(in(to, b).c_str(), in(from, a).c_str(), nullptr) ? 0 : fail();
}
/** A virus scanner or an indexer may hold a file that was just written. */
inline int moveFile(const std::wstring &a, const std::wstring &b, DWORD how) {
  for (int i = 0; i < 50; ++i) {
    if (MoveFileExW(a.c_str(), b.c_str(), how)) return 0;
    const DWORD e = GetLastError();
    if (e != ERROR_SHARING_VIOLATION && !(e == ERROR_ACCESS_DENIED && (how & MOVEFILE_REPLACE_EXISTING))) return fail(e);
    Sleep(10);
  }
  return fail(ERROR_SHARING_VIOLATION);
}
inline int renameat(int from, const char *a, int to, const char *b) { return moveFile(in(from, a), in(to, b), MOVEFILE_REPLACE_EXISTING); }
/** macOS' renameatx_np(RENAME_EXCL): never over something. */
inline int renameExcl(int dfd, const char *a, const char *b) { return moveFile(in(dfd, a), in(dfd, b), 0); }
/** May files be made in this folder? */
inline int access(const char *p, int) {
  const HANDLE h = CreateFileW(wide(p).c_str(), FILE_ADD_FILE, kShare, nullptr, OPEN_EXISTING, kItself, nullptr);
  if (h == INVALID_HANDLE_VALUE) return fail();
  CloseHandle(h);
  return 0;
}

}  // namespace rigposix

// `::name(...)` in the source: the macro's text follows the `::`
#define stat rigposix::Stat
#define lstat rigposix::lstat
#define fstat rigposix::fstat
#define fstatat rigposix::fstatat
#define open rigposix::openDir
#define openat rigposix::openat
#define write rigposix::write
#define fsync rigposix::fsync
#define close rigposix::close
#define unlinkat rigposix::unlinkat
#define linkat rigposix::linkat
#define renameat rigposix::renameat
#define access rigposix::access
#define getpid _getpid
#define ssize_t std::ptrdiff_t
#undef S_ISLNK
#undef S_ISDIR
#undef S_ISREG
#define S_ISLNK(m) ((m) == rigposix::kLink)
#define S_ISDIR(m) ((m) == rigposix::kDir)
#define S_ISREG(m) ((m) == rigposix::kFile)
#undef O_CREAT
#undef O_EXCL
#undef O_WRONLY
#undef O_RDONLY
#define O_CREAT 0
#define O_EXCL 0
#define O_WRONLY 0
#define O_RDONLY 0
#define O_NOFOLLOW 0
#define O_CLOEXEC 0
#define O_DIRECTORY 0
#define AT_SYMLINK_NOFOLLOW 0
#define W_OK 2
#endif
