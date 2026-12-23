// The C surface of rig_hostkit (include/rig/rig_hostkit.h).
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include "fs_node.h"
#include "js_json.h"
#include "pads.h"
#include "patches.h"
#if !defined(_WIN32)
#include "sample_delete.h"
#endif
#include "samples.h"
#include "rig/rig_hostkit.h"

namespace {

using namespace rig::hostkit;

/** The string entries of a JSON array (anything else is ignored). */
std::vector<std::string> stringList(const char *json, bool *isNull) {
  std::vector<std::string> out;
  if (isNull) *isNull = true;
  if (!json) return out;
  const ParseResult r = jsonParse(json, 4);
  if (!r.ok || r.value.type != JVal::Arr) return out;
  if (isNull) *isNull = false;
  for (const JVal &v : r.value.arr) {
    if (v.type == JVal::Str && !v.str.empty()) out.push_back(v.str);
  }
  return out;
}

std::vector<std::string> roots(const char *json) {
  std::vector<std::string> out;
  for (const std::string &r : stringList(json, nullptr)) out.push_back(jsPathResolve(r));
  return out;
}

ScanOptions options(const char *userIds) {
  ScanOptions o;
  bool isNull = true;
  const std::vector<std::string> ids = stringList(userIds, &isNull);
  o.checkUserIds = !isNull;
  o.userIds.insert(ids.begin(), ids.end());
  return o;
}

char *dup(const std::string &s) {
  char *p = static_cast<char *>(std::malloc(s.size() + 1));
  if (p) std::memcpy(p, s.c_str(), s.size() + 1);
  return p;
}

#if !defined(_WIN32)
struct CTrash {
  rig_hostkit_trash_fn fn;
  void *user;
};
bool callTrash(const std::string &path, std::string *err, void *user) {
  const CTrash *t = static_cast<const CTrash *>(user);
  char buf[512] = {0};
  const int r = t->fn(path.c_str(), buf, sizeof buf, t->user);
  buf[sizeof buf - 1] = 0;
  if (r != 0 && err) *err = buf[0] ? buf : "failed";
  return r == 0;
}
bool noTrash(const std::string &, std::string *err, void *) {
  if (err) *err = "no trash";
  return false;
}
#endif

}  // namespace

extern "C" {

char *rig_hostkit_scan_patches(const char *roots_json, const char *user_ids_json) {
  try {
    return dup(scanUserPatchesJson(roots(roots_json), options(user_ids_json)));
  } catch (...) {  // bad_alloc: the C surface never throws
    return nullptr;
  }
}

char *rig_hostkit_user_patches_json(const char *roots_json, const char *user_ids_json) {
  try {
    const std::string scan = scanUserPatchesJson(roots(roots_json), options(user_ids_json));
    // server.js: {app, kind, enabled, ...scanUserPatches()}: the scan's `{` becomes the tail of this object
    return dup(R"({"app":"worship-rig","kind":"user-patches","enabled":true,)" + scan.substr(1));
  } catch (...) {
    return nullptr;
  }
}

int rig_hostkit_has_patches(const char *roots_json) {
  try {
    return hasUserPatches(roots(roots_json)) ? 1 : 0;
  } catch (...) {
    return 0;
  }
}

char *rig_hostkit_scan_samples(const char *roots_json, const char *manifest_path) {
  try {
    const std::vector<std::string> r = roots(roots_json);
    const SampleScan s = scanUserSamples(r);
    std::string out = userSamplesSummaryJson(s, r);
    out.pop_back();  // the closing '}': the manifest fields follow
    if (manifest_path && *manifest_path) {
      std::string err;
      const bool ok = writeFileAtomic(manifest_path, coreSafeJson(userSamplesManifestJson(s, r)), &err);
      std::string q;
      jsonQuote(manifest_path, q);
      out += ",\"manifest\":" + q + ",\"written\":" + (ok ? "true" : "false");
      if (!ok) {
        std::string e;
        jsonQuote(err, e);
        out += ",\"writeError\":" + e;
      }
    } else {
      out += ",\"manifest\":null,\"written\":false";
    }
    out.push_back('}');
    return dup(coreSafeJson(out));  // the shell parses it with JSONSerialization, which refuses lone surrogates too
  } catch (...) {
    return nullptr;
  }
}

char *rig_hostkit_user_samples_manifest_json(const char *roots_json) {
  try {
    const std::vector<std::string> r = roots(roots_json);
    return dup(userSamplesManifestJson(scanUserSamples(r), r));
  } catch (...) {
    return nullptr;
  }
}

char *rig_hostkit_user_samples_info_json(const char *roots_json, const char *dir) {
  try {
    const std::vector<std::string> r = roots(roots_json);
    return dup(userSamplesInfoJson(scanUserSamples(r), r, dir));
  } catch (...) {
    return nullptr;
  }
}

char *rig_hostkit_user_patches_checked_json(const char *roots_json) {
  try {
    const std::vector<std::string> r = roots(roots_json);
    ScanOptions o;
    o.checkUserIds = true;  // server.js rescanUserPatches: the refs of a fresh My Samples scan of the same roots
    for (std::string &id : userSampleRefs(scanUserSamples(r))) o.userIds.insert(std::move(id));
    const std::string scan = scanUserPatchesJson(r, o);
    return dup(R"({"app":"worship-rig","kind":"user-patches","enabled":true,)" + scan.substr(1));
  } catch (...) {
    return nullptr;
  }
}

#if !defined(_WIN32)  // rig_hostkit.h: Mac only

char *rig_hostkit_deletable_samples(const char *roots_json, const char *protect_json) {
  try {
    return dup(deletableSamplesJson(roots(roots_json), stringList(protect_json, nullptr)));
  } catch (...) {
    return nullptr;
  }
}

char *rig_hostkit_trash_samples(const char *roots_json, const char *ids_json, const char *protect_json,
                                rig_hostkit_trash_fn trash, void *user) {
  try {
    CTrash t{trash, user};
    return dup(trashUserSamplesJson(roots(roots_json), stringList(ids_json, nullptr), stringList(protect_json, nullptr),
                                    trash ? callTrash : noTrash, &t));
  } catch (...) {
    return nullptr;
  }
}

#endif

char *rig_hostkit_list_pads(const char *dir) {
  try {
    return dup(listPadsJson(dir ? dir : ""));
  } catch (...) {
    return nullptr;
  }
}

void rig_hostkit_free(char *s) {
  std::free(s);
}

}  // extern "C"
