// What the store's tests make: throwaway keys, small plugins, signed catalogues, zips written by hand.
#pragma once
#include <algorithm>
#include <cmath>
#include <filesystem>
#include <fstream>

#include "catalog.h"
#include "disk.h"
#include "files.h"
#include "installs.h"
#include "sha256.h"
#include "signing.h"

extern "C" {
#include "miniz.h"
#include "monocypher-ed25519.h"
}

namespace kit {

using namespace rigplug;

struct Key {
  std::uint8_t secret[64], open[32];
  explicit Key(std::uint8_t first) {
    std::uint8_t seed[32];
    for (int i = 0; i < 32; ++i) seed[i] = static_cast<std::uint8_t>(first + 7 * i);
    crypto_ed25519_key_pair(secret, open, seed);
  }
  std::string sign(const std::string &m) const {
    std::uint8_t s[64];
    crypto_ed25519_sign(s, secret, reinterpret_cast<const std::uint8_t *>(m.data()), m.size());
    return base64({reinterpret_cast<const char *>(s), 64});
  }
  std::string spec(const std::string &id) const { return id + ":" + base64({reinterpret_cast<const char *>(open), 32}); }
};
inline const Key unit(1), other(99);

struct Temp {
  fs::path p;
  Temp() : p(fs::temp_directory_path() / disk::path("rig störe " + disk::unique())) {
    fs::create_directories(p);
    keys::addTest(unit.spec("test-unit"));
  }
  ~Temp() { disk::remove(p); }
};

inline void write(const fs::path &p, const std::string &s) {
  fs::create_directories(p.parent_path());
  std::ofstream(p, std::ios::binary) << s;
}
inline std::string slurp(const fs::path &p) {
  std::ifstream f(p, std::ios::binary);
  return {std::istreambuf_iterator<char>(f), {}};
}
inline J notify() { return J::obj({{"notify", true}}); }

/** A small plugin's folder; `main` changes its code. */
inline void folder(const fs::path &d, const std::string &id, const std::string &version = "1.0.0", const J &perms = notify(),
            const std::string &main = "import './lib/x.js';\n") {
  disk::remove(d);
  write(d / "manifest.json",
        J::obj({{"api", "1.0"}, {"id", id}, {"name", "Signed"}, {"version", version}, {"kind", "integration"},
                {"minRig", "2.0.0"}, {"entry", "main.js"}, {"author", "a"}, {"license", "MIT"}, {"permissions", perms},
                {"integration", J::obj()}}).dump());
  write(d / "main.js", main);
  write(d / "lib/x.js", "export const x = 1;\n");
}
inline void sign(const fs::path &d, const std::string &id, const std::string &version = "1.0.0", const Key &key = unit,
          const std::string &keyId = "test-unit") {
  J files = J::obj();
  const files::Listing l = *files::list(d);
  for (const std::string &f : l.files)
    if (f != Signature::kFile) files.set(f, sha256(slurp(disk::join(d, f))));
  const std::string m = *canonicalJson(J::obj({{"id", id}, {"version", version}, {"files", files}}));
  write(d / Signature::kFile, J::obj({{"alg", "ed25519"}, {"keyId", keyId}, {"files", files}, {"sig", key.sign(m)}}).dump());
}
inline std::string signCatalog(J o, const Key &key = unit) {
  o.set("sig", key.sign(*canonicalJson(o)));
  return o.dump();
}
inline J entry(const std::string &id, const std::string &version, const std::string &minRig = "2.0.0",
        const std::string &url = "https://github.com/a/b/releases/download/v1/x.zip") {
  return J::obj({{"id", id}, {"name", "SetFlow"}, {"version", version}, {"minRig", minRig}, {"description", "Follow SetFlow"},
                 {"kind", "integration"},
                 {"zip", J::obj({{"url", url}, {"sha256", std::string(64, 'a')}, {"size", 1234}})},
                 {"permissionsSummary", J::arr({"Connect to SetFlow on your network"})}});
}
inline J catalog(std::vector<J> plugins, int seq = 3, J revoked = J::arr()) {
  return J::obj({{"seq", seq}, {"generated", "2026-12-19T10:00:00Z"}, {"keyId", "test-unit"},
                 {"plugins", J::arr(std::move(plugins))}, {"revoked", revoked}});
}
inline J release(const std::string &version, const std::string &minRig, char sha = 'b', int size = 99) {
  return J::obj({{"version", version}, {"minRig", minRig},
                 {"zip", J::obj({{"url", "https://github.com/a/b/releases/download/v" + version + "/x.zip"},
                                 {"sha256", std::string(64, sha)}, {"size", size}})}});
}

struct Entry {
  std::string name, data;
  int mode = -1;
};
/** A stored zip written by hand, so it can hold names and types no tool makes. */
inline std::string rawZip(const std::vector<Entry> &entries) {
  std::string out, cd;
  const auto le = [](std::string &s, std::uint64_t v, int n) {
    for (int i = 0; i < n; ++i) s += static_cast<char>(v >> (8 * i));
  };
  for (const Entry &e : entries) {
    const auto crc = static_cast<std::uint32_t>(
        mz_crc32(MZ_CRC32_INIT, reinterpret_cast<const unsigned char *>(e.data.data()), e.data.size()));
    const auto size = static_cast<std::uint32_t>(e.data.size()), at = static_cast<std::uint32_t>(out.size());
    const auto n = static_cast<std::uint32_t>(e.name.size());
    le(out, 0x04034B50, 4), le(out, 20, 2), le(out, 0, 8), le(out, crc, 4), le(out, size, 4), le(out, size, 4);
    le(out, n, 2), le(out, 0, 2);
    out += e.name + e.data;
    le(cd, 0x02014B50, 4), le(cd, e.mode < 0 ? 20 : 3 << 8 | 20, 2), le(cd, 20, 2), le(cd, 0, 8), le(cd, crc, 4);
    le(cd, size, 4), le(cd, size, 4), le(cd, n, 2), le(cd, 0, 8);
    le(cd, static_cast<std::uint32_t>(std::max(e.mode, 0)) << 16, 4), le(cd, at, 4);
    cd += e.name;
  }
  const auto at = static_cast<std::uint32_t>(out.size()), count = static_cast<std::uint32_t>(entries.size());
  out += cd;
  le(out, 0x06054B50, 4), le(out, 0, 4), le(out, count, 2), le(out, count, 2);
  le(out, static_cast<std::uint32_t>(cd.size()), 4), le(out, at, 4), le(out, 0, 2);
  return out;
}

inline bool has(const std::string &s, const std::string &part) {
  return part.empty() ? s.empty() : s.find(part) != std::string::npos;
}

}  // namespace kit
