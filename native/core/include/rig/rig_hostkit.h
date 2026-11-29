/*
 * rig_hostkit.h: host-side helpers shared by the Apple shell (RigSchemeHandler) and rig-devhost (lane N1, D35).
 *
 * Not part of the audio core: a separate static library (rig_hostkit) with no dependency on rig_core, so the engine
 * stays as it is. It holds the My Samples scanner (lane N2), the pad-folder listing (lane N4) and the patch-pack
 * scanner, a port of server.js `scanUserPatches` / `hasUserPatches`
 * (DECISIONS O-AW-PP, docs/patch-packs.md): every <root>/<slug>/songs/<file>.json under the My Samples roots, with
 * server.js's caps, messages, ordering (localeCompare numeric/base), pack ids and hashes (sha1 of
 * JSON.stringify([schema, song, bank]), JSON.stringify reproduced byte for byte). Output is the JSON server.js sends,
 * byte for byte (test/unit/hostkit/parity.test.mjs).
 *
 * Threading: every function is [any]: pure (no global state), reentrant, may block on file I/O (call it off the main
 * thread). Strings are UTF-8; roots are absolute paths (relative ones resolve against the working directory).
 * Returned strings are malloc'd, NUL-terminated, and released with rig_hostkit_free.
 */
#ifndef RIG_HOSTKIT_H
#define RIG_HOSTKIT_H

#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

#if defined(__GNUC__) || defined(__clang__)
#define RIG_HOSTKIT_API __attribute__((visibility("default")))
#else
#define RIG_HOSTKIT_API
#endif

/**
 * Scan the patch packs under `roots_json` (a JSON array of folder paths, earlier roots win a slug) and return
 * `{"patches":[...],"packs":[...],"errors":[...]}`, exactly what server.js `scanUserPatches(roots, {userIds})` gives.
 * `user_ids_json`: NULL (or "null") = don't check `user:` instruments; else a JSON array of the `user:<id>` refs My
 * Samples has (a song using any other `user:` id gets a warning in `errors`). Never NULL except on allocation failure.
 */
RIG_HOSTKIT_API char *rig_hostkit_scan_patches(const char *roots_json, const char *user_ids_json);

/**
 * The body of GET /api/user-patches: `{"app":"worship-rig","kind":"user-patches","enabled":true,` + the scan's three
 * lists `}` (server.js handle() with My Samples on).
 */
RIG_HOSTKIT_API char *rig_hostkit_user_patches_json(const char *roots_json, const char *user_ids_json);

/** 1 when some pack under the roots has a songs/<name>.json (server.js hasUserPatches: the /api/health flag), else 0.
 */
RIG_HOSTKIT_API int rig_hostkit_has_patches(const char *roots_json);

/* ---- My Samples (lane N2) -------------------------------------------------------------------------------------- */

/**
 * Scan the My Samples roots (server.js `scanUserSamples`: every <root>/<slug>/manifest.json, earlier roots win a pack
 * name and an instrument id; the same caps, messages and order) and, when `manifest_path` is not NULL, write the
 * merged manifest the core reads (rig_config.user_manifest / rig_set_paths) there, through a temp file and a rename
 * (the folder is created). The manifest is the /api/user-samples/manifest.json body with ABSOLUTE FILE PATHS where
 * server.js writes /user-samples/<token>/... URLs: layer `dir` = `<pack folder>/<rel>`, `files` values likewise.
 * Returns 1.x's rescanUserSamples answer plus the write's outcome:
 *   {"count":n,"instruments":[{"id","name","pack"}],"packs":[{"slug","dir","count"}],"roots":[...],"errors":[...],
 *    "manifest":"<manifest_path>"|null,"written":true|false[,"writeError":"<what>: <strerror>"]}
 * A lone surrogate (a "\udXXX" escape in a manifest) comes back as U+FFFD here and in the file: yyjson and
 * Foundation's JSONSerialization both refuse one. Never NULL except on allocation failure.
 */
RIG_HOSTKIT_API char *rig_hostkit_scan_samples(const char *roots_json, const char *manifest_path);

/** The body of GET /api/user-samples/manifest.json: {"app","kind":"user-samples","instruments","roots","packs":
 *  [{"slug","count"}],"errors"}, with file paths as above (no file is written). */
RIG_HOSTKIT_API char *rig_hostkit_user_samples_manifest_json(const char *roots_json);

/** The body of GET /api/user-samples (server.js handle(), the Settings summary): {"enabled":true,"dir":<dir>,"path":
 *  <dir>,"roots","count","packs":[{"slug","count"}],"errors"}. `dir`: the folder Settings shows (NULL = null). */
RIG_HOSTKIT_API char *rig_hostkit_user_samples_info_json(const char *roots_json, const char *dir);

/** GET /api/user-patches as server.js sends it (rescanUserPatches): rig_hostkit_user_patches_json with the `user:`
 *  refs of a fresh My Samples scan of the same roots, so a pack song naming a missing sample gets its warning. */
RIG_HOSTKIT_API char *rig_hostkit_user_patches_checked_json(const char *roots_json);

/* ---- My Pads (lane N4) ---------------------------------------------------------------------------------------- */

/**
 * window.rig.listPads in the native shell: server.js `listPads()` (its `walkPads`: pad extensions, dot names skipped,
 * symlinks followed only when they resolve inside the folder, each real folder once, depth <= 4, at most 2000 files
 * and 5000 folders, localeCompare numeric/base order) without the `url`. `dir`: the pad folder (resolved like
 * server.js setPadsRoot). Returns `[{"name":"<basename>","path":"<rel, '/'-separated>"}]`, `{"error":"missing"}`
 * when `dir` is not a folder (an unplugged drive), or `[]` when `dir` is NULL or empty (no folder chosen). The core
 * opens `<pads_dir>/<path>` (rig_set_paths). Never NULL except on allocation failure.
 */
RIG_HOSTKIT_API char *rig_hostkit_list_pads(const char *dir);

/** Release a string returned above (NULL is fine). */
RIG_HOSTKIT_API void rig_hostkit_free(char *s);

#ifdef __cplusplus
}
#endif

#endif /* RIG_HOSTKIT_H */
