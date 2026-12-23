// Windows only (CMakeLists.txt puts tests/win on the test programs' include path): the few POSIX calls the tests make,
// on UTF-8 paths with '/' (tests also write through std::ofstream, which is why they carry cmake/utf8.manifest).
#pragma once
#include <direct.h>
#include <io.h>
#include <process.h>
#include <sys/stat.h>

#include <cerrno>
#include <chrono>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <filesystem>
#include <string>

namespace posix_for_tests {
inline std::filesystem::path path(const char *utf8) {
  const std::string s(utf8);
  return std::filesystem::path(std::u8string(s.begin(), s.end()));
}
inline std::string text(const std::filesystem::path &p) {
  const std::u8string s = p.generic_u8string();
  return {s.begin(), s.end()};
}
}  // namespace posix_for_tests

#if !defined(__MINGW32__)
inline int getpid() {
  return _getpid();
}
inline int chdir(const char *dir) {
  return _chdir(dir);
}
inline char *getcwd(char *buf, std::size_t n) {
  return _getcwd(buf, static_cast<int>(n));
}
#endif

inline int mkdir(const char *dir, int /*mode*/) {
  std::error_code ec;
  if (std::filesystem::create_directory(posix_for_tests::path(dir), ec)) return 0;
  errno = EEXIST;
  return -1;
}

/** A new folder in %TEMP% named after the template's last part; the template itself is left alone. */
inline char *mkdtemp(char *tmpl) {
  static std::string made;
  const std::string t(tmpl), stem = t.substr(t.find_last_of('/') + 1);
  const std::string name = stem.substr(0, stem.size() - 6);
  for (unsigned n = static_cast<unsigned>(std::chrono::steady_clock::now().time_since_epoch().count());; ++n) {
    const std::filesystem::path p =
        std::filesystem::temp_directory_path() / posix_for_tests::path((name + std::to_string(n % 1000000)).c_str());
    std::error_code ec;
    if (!std::filesystem::create_directory(p, ec)) continue;
    made = posix_for_tests::text(p);
    return made.data();
  }
}

inline char *realpath(const char *p, char * /*always malloc*/) {
  std::error_code ec;
  const std::string r = posix_for_tests::text(std::filesystem::canonical(posix_for_tests::path(p), ec));
  if (ec) return nullptr;
  char *out = static_cast<char *>(std::malloc(r.size() + 1));
  if (out) std::memcpy(out, r.c_str(), r.size() + 1);
  return out;
}

inline int symlink(const char *target, const char *link) {
  const std::filesystem::path l = posix_for_tests::path(link);
  const std::filesystem::path t = posix_for_tests::path(target).make_preferred();
  std::error_code ec;
  if (std::filesystem::is_directory(l.parent_path() / t, ec)) std::filesystem::create_directory_symlink(t, l, ec);
  else std::filesystem::create_symlink(t, l, ec);
  return ec ? -1 : 0;
}

#define AT_FDCWD (-100)
inline int utimensat(int, const char *p, const struct timespec ts[2], int) {
  const auto t = std::chrono::sys_time<std::chrono::nanoseconds>(std::chrono::seconds(ts[1].tv_sec) +
                                                                 std::chrono::nanoseconds(ts[1].tv_nsec));
  std::error_code ec;
  std::filesystem::last_write_time(
      posix_for_tests::path(p),
      std::chrono::time_point_cast<std::filesystem::file_time_type::duration>(std::chrono::file_clock::from_sys(t)), ec);
  return ec ? -1 : 0;
}
