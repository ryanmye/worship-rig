// The My Samples scanner: a port of server.js scanUserSamples / rewriteUserInstrument and their helpers (safeRel,
// safeExt, safeNotes, within), lane N2. Same caps, messages, order and output as server.js, except that sample
// locations are absolute file paths for the core (`<pack real dir>/<rel>`) where server.js writes
// `/user-samples/<token>/<encodeURIComponent(slug)>/<encodeRel(rel)>` URLs for the web engine
// (test/unit/hostkit/samples-parity.test.mjs maps one onto the other and compares byte for byte).
// Divergences (CONTRACT_CHANGES "N2"):
//   - a rel (layer `dir`, a `files` value, or the `inst.id` a dir defaults to) with a lone surrogate escape
//     ("\ud800") is unsafe here (the file or layer is skipped); in server.js encodeURIComponent throws a URIError and
//     the whole scan fails;
//   - JSON nested deeper than kManifestMaxDepth levels reads as null below that depth (server.js keeps it); no real
//     manifest comes near (they are 4 or 5 levels deep);
//   - a FIFO or device named manifest.json reads as empty (server.js would block on it), as for N1's pack files.
#pragma once
#include <cstddef>
#include <optional>
#include <string>
#include <vector>

#include "js_json.h"

namespace rig::hostkit {

// server.js:75-76
inline constexpr long long kUserManifestMaxBytes = 4 * 1024 * 1024;
// kUserPacksMax (2000) and packsCapError are patches.h's
inline constexpr int kManifestMaxDepth = 256;

struct SamplePack {
  std::string slug, dir, root;  // dir: the pack's real path; root: its root's real path
  std::size_t count = 0;
};

/** await scanUserSamples(roots, token), with paths for URLs. */
struct SampleScan {
  std::vector<JVal> instruments;  // each `{...rewritten, pack: slug}`, in JS key order
  std::vector<SamplePack> packs;  // the Map's insertion order
  std::vector<std::string> errors;
};

SampleScan scanUserSamples(const std::vector<std::string> &roots);

/** JSON.stringify({instruments, packs: [...packs], errors}) (packs as [slug, {dir, root, count}] pairs). */
std::string sampleScanRawJson(const SampleScan &s);

/** The body of GET /api/user-samples/manifest.json (server.js handle()):
 *  {app, kind, instruments, roots, packs, errors}.
 *  `roots` as given (already resolved). This is also the manifest file the core reads (after coreSafeJson). */
std::string userSamplesManifestJson(const SampleScan &s, const std::vector<std::string> &roots);

/** window.rig.rescanUserSamples()'s answer in 1.x (main.js 'rig:rescanUserSamples'): {count, instruments: [{id,
 *  name: name || id, pack}], packs: [{slug, dir, count}], roots, errors}. */
std::string userSamplesSummaryJson(const SampleScan &s, const std::vector<std::string> &roots);

/** The body of GET /api/user-samples: {enabled: true, dir, path: dir, roots, count, packs: [{slug, count}], errors}
 *  (`dir` nullptr = null). */
std::string userSamplesInfoJson(const SampleScan &s, const std::vector<std::string> &roots, const char *dir);

/** The `user:<id>` refs of a scan (server.js rescanUserPatches' userIds). */
std::vector<std::string> userSampleRefs(const SampleScan &s);

/** `json` with every lone-surrogate escape (\ud800-\udfff) replaced by �: yyjson (the core's reader) rejects
 *  them, and one would make the core drop the whole My Samples manifest. */
std::string coreSafeJson(const std::string &json);

/** server.js safeRel (the scan's own check): a manifest-relative path (layer `dir`, a `files` value) that stays
 *  inside its pack, normalised ('.' and empty segments dropped), or nullopt (absolute, a URL, '..', '\\', NUL, a lone
 *  surrogate). Lane DELSOUNDS reads an instrument's folder with it. */
std::optional<std::string> safeRelPath(const JVal *rel);

/** Write `data` to `path` through `<path>.tmp-<pid>-<n>` and rename (the parent folder is created). false + `err`. */
bool writeFileAtomic(const std::string &path, const std::string &data, std::string *err);

}  // namespace rig::hostkit
