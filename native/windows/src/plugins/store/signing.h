// Who signed a plugin or the catalogue (RigPluginSigning.swift; api.md 16): Ed25519 over canonical JSON, by a key this
// Rig knows. The check itself is Monocypher's; Windows has no Ed25519 of its own on Windows 10.
#pragma once
#include <map>
#include <optional>
#include <string>
#include <string_view>

#include "../base/json.h"
#include "result.h"

namespace rigplug {

/** The bytes a signature covers: keys sorted by UTF-16 unit, no spaces, whole numbers only. nullopt: `v` has no such form. */
std::optional<std::string> canonicalJson(const J &v);
std::optional<std::string> unbase64(std::string_view s);

namespace keys {
bool pinned(std::string_view id);
/** Tests only: "test-<name>:<base64 of 32 bytes>". Such an id can never stand in for a pinned one. */
bool addTest(std::string_view spec);
void removeTests();
/** "" when `sig` is `keyId`'s signature of `message`, else why not. */
std::string verify(std::string_view sig, std::string_view message, std::string_view keyId);
}  // namespace keys

/** SIGNATURE.json: {alg, keyId, files: {path: sha256}, sig}. */
struct Signature {
  static constexpr const char *kFile = "SIGNATURE.json";
  static constexpr std::size_t kMaxBytes = 1 << 20;
  std::string keyId, sig;
  std::map<std::string, std::string> files;

  static Result<Signature> parse(std::string_view bytes);
  /** "" when a known key signed (id, version, files). */
  std::string verify(const std::string &id, const std::string &version) const;
};

}  // namespace rigplug
