// Paths are UTF-8 std::strings everywhere in the core. Opening one goes through here: on Windows a narrow string is
// read in the ANSI code page (C:\Users\José breaks) and a path stops at 260 characters unless it is a "\\?\" one.
// Elsewhere these are fopen, std::filesystem::path(s) and p.string().
#pragma once
#include <cstdio>
#include <filesystem>
#include <string>

namespace rig::io {

#if defined(_WIN32)
/** A path from the host or a message as the core keeps it: with '/', which every Windows call takes too. */
inline std::string cleanPath(std::string p) {
  for (char &c : p) c = c == '\\' ? '/' : c;
  return p;
}
inline bool isAbsolute(const std::string &p) {
  return !p.empty() && (p[0] == '/' || (p.size() > 1 && p[1] == ':'));
}
inline std::filesystem::path toPath(const std::string &utf8) {
  return std::filesystem::path(std::u8string(utf8.begin(), utf8.end()));
}
inline std::string fromPath(const std::filesystem::path &p) {
  const std::u8string s = p.generic_u8string();
  return {s.begin(), s.end()};
}
inline std::FILE *openFile(const std::string &utf8, const char *mode) {
  std::filesystem::path p = toPath(utf8);
  if (p.native().size() >= 240 && p.is_absolute() && p.native().rfind(L"\\\\", 0) != 0)
    p = std::filesystem::path(L"\\\\?\\" + p.lexically_normal().make_preferred().native());
  return ::_wfopen(p.c_str(), std::wstring(mode, mode + std::char_traits<char>::length(mode)).c_str());
}
#else
inline std::string cleanPath(std::string p) {
  return p;
}
inline bool isAbsolute(const std::string &p) {
  return !p.empty() && p[0] == '/';
}
inline std::filesystem::path toPath(const std::string &utf8) {
  return utf8;
}
inline std::string fromPath(const std::filesystem::path &p) {
  return p.string();
}
inline std::FILE *openFile(const std::string &utf8, const char *mode) {
  return std::fopen(utf8.c_str(), mode);
}
#endif

}  // namespace rig::io
