#include "zip.h"

#include <algorithm>
#include <fstream>
#include <memory>
#include <set>

extern "C" {
#include "miniz.h"
}

namespace rigplug::zip {
namespace {

std::uint32_t u16(const std::string &b, std::size_t i) {
  return static_cast<unsigned char>(b[i]) | std::uint32_t(static_cast<unsigned char>(b[i + 1])) << 8;
}
std::uint32_t u32(const std::string &b, std::size_t i) { return u16(b, i) | u16(b, i + 2) << 16; }

struct In {
  std::ifstream f;
  std::int64_t size = -1;
  explicit In(const std::filesystem::path &p) : f(disk::deep(p), std::ios::binary) {
    if (f.seekg(0, std::ios::end)) size = static_cast<std::int64_t>(f.tellg());
  }
  bool read(std::int64_t at, std::size_t n, std::string &out) {
    if (at < 0 || at + static_cast<std::int64_t>(n) > size) return false;
    out.resize(n);
    f.clear();
    f.seekg(at);
    f.read(out.data(), static_cast<std::streamsize>(n));
    return f.gcount() == static_cast<std::streamsize>(n);
  }
};

}  // namespace

bool plainName(std::string_view s) {
  if (s.empty() || s.size() > 255 || s.back() == '.' || s.back() == ' ') return false;
  if (const auto j = J::parse(rigplug::quoted(s)); !j || j->str() != s) return false;  // bytes that aren't UTF-8 came back changed
  if (std::any_of(s.begin(), s.end(), [](char c) { return static_cast<unsigned char>(c) < 0x20 || std::string_view("<>:\"/\\|?*").find(c) != std::string_view::npos; }))
    return false;
  std::string stem(s.substr(0, s.find('.')));
  while (!stem.empty() && stem.back() == ' ') stem.pop_back();
  for (char &c : stem) c = c >= 'a' && c <= 'z' ? static_cast<char>(c - 32) : c;
  static const std::set<std::string> devices = {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"};
  if (devices.contains(stem)) return false;
  return !(stem.size() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && stem[3] >= '0' && stem[3] <= '9');
}

Result<std::vector<Item>> scan(const std::filesystem::path &zip, const Limits &l) {
  const auto bad = [](const std::string &m) { return Error{"invalid", "the package " + m}; };
  In in(zip);
  if (in.size < 0) return bad("cannot be read");
  if (in.size < 22) return bad("is not a zip");
  const auto tailLen = static_cast<std::size_t>(std::min<std::int64_t>(in.size, 65535 + 22));
  std::string t, cd;
  if (!in.read(in.size - static_cast<std::int64_t>(tailLen), tailLen, t)) return bad("cannot be read");
  const std::size_t e = t.rfind("PK\x05\x06", t.size() - 22);
  if (e == std::string::npos) return bad("is not a zip");
  const std::uint32_t count = u16(t, e + 10), cdSize = u32(t, e + 12), cdAt = u32(t, e + 16);
  if (u16(t, e + 4) || u16(t, e + 6) || u16(t, e + 8) != count) return bad("spans disks");
  if (count == 0xFFFF || cdSize == 0xFFFFFFFF || cdAt == 0xFFFFFFFF) return bad("is zip64");
  if (count > l.files + 512 + l.files / 4) return bad("has too many entries");
  if (cdSize > (l.anyone ? 64u : 16u) << 20 || !in.read(cdAt, cdSize, cd)) return bad("has a damaged directory");

  std::vector<Item> out;
  std::int64_t total = 0;
  std::size_t p = 0;
  for (std::uint32_t k = 0; k < count; ++k) {
    if (p + 46 > cd.size() || u32(cd, p) != 0x02014B50) return bad("has a damaged directory");
    const std::uint32_t nlen = u16(cd, p + 28), mode = u32(cd, p + 38) >> 16;
    if (p + 46 + nlen > cd.size()) return bad("has a damaged directory");
    Item i;
    i.name = cd.substr(p + 46, nlen);
    i.method = static_cast<int>(u16(cd, p + 10));
    i.crc = u32(cd, p + 16);
    i.packed = u32(cd, p + 20);
    i.size = u32(cd, p + 24);
    i.at = u32(cd, p + 42);
    const bool unixMade = u16(cd, p + 4) >> 8 == 3;
    const bool encrypted = u16(cd, p + 8) & 1;
    p += 46 + nlen + u16(cd, p + 30) + u16(cd, p + 32);
    for (const char c : i.name)
      if (l.anyone ? static_cast<unsigned char>(c) < 0x20 : c < 0x20 || c == 0x7F) return bad("has a non-ASCII file name");
    if (encrypted) return bad("is encrypted (" + i.name + ")");
    if (i.name.starts_with("/")) return bad("has an absolute path (" + i.name + ")");
    if (i.name.find('\\') != std::string::npos) return bad("has a backslash in " + i.name);
    const bool dir = i.name.ends_with("/");
    if (dir) i.name.pop_back();
    const std::vector<std::string> segs = split(i.name, '/');
    if (std::find(segs.begin(), segs.end(), "..") != segs.end()) return bad("has a '..' path (" + i.name + ")");
    if (l.anyone && std::any_of(segs.begin(), segs.end(), [](const std::string &s) { return s == "__MACOSX" || s.starts_with("."); })) continue;
    if (std::find(segs.begin(), segs.end(), "__MACOSX") != segs.end()) return bad("has an archive's __MACOSX folder");
    for (const std::string &s : segs)
      if (s.starts_with(".")) return bad("has a dot file (" + i.name + ")");
    if (unixMade) {
      const std::uint32_t type = mode & 0170000;
      if (type == 0120000) return bad("has a symbolic link (" + i.name + ")");
      if (type && type != 0100000 && type != 0040000) return bad("has a special file (" + i.name + ")");
      if (type == 0040000 && !dir) return bad("has a folder without a slash (" + i.name + ")");
    }
    if (l.anyone ? !std::all_of(segs.begin(), segs.end(), plainName) : !validRelativePath(i.name))
      return bad("has a file name that is not allowed (" + rigplug::quoted(i.name) + ")");
    if (dir) continue;
    total += i.size;
    if (out.size() + 1 > l.files || total > l.bytes || i.size > l.file)
      return bad("is over " + std::to_string(l.bytes >> 20) + " MB or " + std::to_string(l.files) + " files");
    out.push_back(std::move(i));
  }
  std::sort(out.begin(), out.end(), [](const Item &a, const Item &b) { return a.name < b.name; });
  std::vector<std::string> names;
  for (const Item &i : out) names.push_back(i.name);
  if (std::adjacent_find(names.begin(), names.end()) != names.end()) return bad("lists a file twice");
  if (const auto clash = files::caseClash(names))
    return bad("has " + clash->first + " and " + clash->second + ", which differ only in case");
  return out;
}

std::string unpack(const std::filesystem::path &zip, const std::vector<Item> &items, const std::filesystem::path &to) {
  In in(zip);
  std::string head, packed, whole;
  for (const Item &i : items) {
    // the bytes must be the ones its directory names: the same name, in full, at that place
    if (!in.read(i.at, 30, head) || u32(head, 0) != 0x04034B50) return i.name + " is damaged";
    const std::uint32_t nlen = u16(head, 26), elen = u16(head, 28);
    std::string name;
    if (!in.read(std::int64_t(i.at) + 30, nlen, name) || name != i.name || !in.read(std::int64_t(i.at) + 30 + nlen + elen, i.packed, packed))
      return i.name + " is damaged";
    if (i.method == 0) {
      if (i.packed != i.size) return i.name + " is damaged";
      whole = std::move(packed);
    } else if (i.method == 8) {
      whole.resize(i.size);
      const std::size_t n = tinfl_decompress_mem_to_mem(whole.data(), whole.size(), packed.data(), packed.size(), 0);
      if (n != i.size) return i.name + " is damaged";
    } else {
      return i.name + " is packed in a way Worship Rig can't read";
    }
    if (mz_crc32(MZ_CRC32_INIT, reinterpret_cast<const unsigned char *>(whole.data()), whole.size()) != i.crc)
      return i.name + " is damaged";
    if (const std::string why = disk::writeNew(disk::join(to, i.name), whole); !why.empty())
      return i.name + " could not be written: " + why;
  }
  return "";
}

}  // namespace rigplug::zip
