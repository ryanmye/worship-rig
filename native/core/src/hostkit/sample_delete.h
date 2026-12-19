// Delete My Samples sounds (lane DELSOUNDS, Ryan 2026-12-02: "option to selectively delete sounds"). Mac only: the
// shell (RigSamples.swift) passes a trash function that calls NSFileManager trashItemAtURL; the tests pass one that
// moves into a temp folder. Nothing here removes a file itself (only its own temp file when a rewrite stops): every
// sound folder, pack folder and old manifest goes through that function, so everything stays recoverable from the
// Trash.
//
// The page names sounds by id only (`user:<id>` or `<id>`), never by path: each call scans the configured roots again
// (scanUserSamples) and works out the folders from what it finds, with the scan's own id rule (an entry's own string
// `id`; in the object-map form `{instruments:{key:{…}}}` an own `id` overrides the key). A path is trashed only when
// unsafeTarget passes: a plain folder (lstat: not a link), its real path is itself (no link anywhere below the root,
// no other spelling), strictly inside one root's real path, holding no root, and neither holding nor inside a
// protected path (the shell passes the app bundle, the app's data folder RigPaths.appDir and the pad folder; never
// the home folder, which holds the default root).
//
// What one id removes:
//   - the whole pack folder `<root>/<slug>` when the ids asked cover every entry of the pack's manifest.json (a plain
//     one-instrument pack, a GarageBand import, or every sound of a category pack). Never when the folder also holds
//     patch-pack songs (`songs/`), or the pack folder is a link;
//   - else the instrument's own folder `<pack>/<F>`: F = the first path segment of every sample path of its manifest
//     entry (layer `dir` ?? inst `dir` ?? inst `id`, and `files` values; server.js safeRel), one F for all of them,
//     a plain folder that is neither songs/ nor used by another entry, compared by what the names open (st_dev /
//     st_ino), since APFS matches names case- and normalisation-insensitively (the Sunday Keys converter's
//     `sunday-keys-<category>/<slug>/` with its own manifest.json and .done.json). When F is already gone (deleted in
//     Finder), nothing is trashed and only the entry leaves the list ("what":"list"). Before any of the pack's folders
//     goes, the list must be rewritable (the pack folder and manifest.json pass unsafeTarget, a temp file can be made
//     there); else its sounds are refused. Then the pack's manifest.json is rewritten without the entries that went:
//     the folder and manifest.json are checked again, the new text is written to a temp file
//     `.manifest.json.delsounds-<pid>-<n>` through a descriptor of the checked folder (O_NOFOLLOW), the volume's way to
//     put it in place without replacing anything is found on that temp file (RENAME_EXCL, else a hard link, else, as
//     on exFAT, a plain rename once no manifest.json is there), the old manifest.json goes to the Trash (Put Back +
//     Replace brings the old list back), and the temp file takes its place. When a check fails or the old list can't
//     go to the Trash, the list is left exactly as it was and an error says which sounds it still names. Once a
//     manifest.json is in the Trash the new list is never deleted: if it can't be put in place (another writer put a
//     manifest.json back meanwhile), it is kept as manifest.json.new and the error says so. When no entry is left (a
//     pack that can't go whole: songs/ beside it), only the old manifest.json goes to the Trash. The array,
//     {instruments:[…]} and {instruments:{id:{…}}} forms keep their form and every other
//     key; the text is JSON.stringify(v, null, 2) + '\n';
//   - nothing when neither applies (the sound's files sit at the pack's top level or share a folder with another
//     sound): refused with a reason; deleting the whole pack is the way.
// deletableSamplesJson lists each sound with the decision trashUserSamplesJson would take for it alone.
#pragma once
#include <string>
#include <vector>

#include "js_json.h"

namespace rig::hostkit {

/** Move `path` to the Trash; false + `err` on failure. */
using TrashFn = bool (*)(const std::string &path, std::string *err, void *user);

/** The deletable My Samples sounds:
 *  {"instruments":[{"id":"user:<id>","name","pack","alone":bool,"missing":bool,"blocked":null|"<why>"}],
 *   "packs":[{"slug","count","entries","whole":bool,"blocked":null|"<why>"}]}
 *  `alone`: it can go without the rest of its pack (its own folder, or the pack's only entry). `missing`: it goes
 *  alone and its folder is already gone (only its entry leaves the list). `entries`: the pack
 *  manifest's entries (count = the ones listed in the picker; an unusable entry is not listed but still counts, so such
 *  a pack is never removed whole). `whole`: the pack folder can be trashed (every entry listed, no songs/, no link).
 *  `blocked` (an instrument): why it can't be deleted from the app at all. `protect`: as for trashUserSamples. */
std::string deletableSamplesJson(const std::vector<std::string> &roots, const std::vector<std::string> &protect);

/** Trash the sounds `ids` (see above). Returns
 *  {"ok":bool,"trashed":[{"id":"user:<id>","pack","what":"pack"|"folder"|"list","path"}],"refused":[{"id","why"}],
 *   "errors":["<what>"]}
 *  ok = something was asked, nothing refused, no error. An id not found under the roots is refused ("not found"). */
std::string trashUserSamplesJson(const std::vector<std::string> &roots, const std::vector<std::string> &ids,
                                 const std::vector<std::string> &protect, TrashFn trash, void *user);

/** The safety check every trashed path passes (exposed for its tests): nullptr = ok, else why not. `dir`: a folder is
 *  expected (else a regular file). */
const char *unsafeTarget(const std::string &path, bool dir, const std::vector<std::string> &rootsReal,
                         const std::vector<std::string> &protectReal);

/** The calls the manifest rewrite puts the new list in place with, inside the pack folder `dfd` (-1 + errno on
 *  failure). Tests replace them to act as another kind of volume (exFAT: no RENAME_EXCL, no hard links) or to run
 *  something in between, as another process could. */
struct RewriteOps {
  int (*renameExcl)(int dfd, const char *from, const char *to);  // rename, never replacing `to`
  int (*link)(int dfd, const char *from, const char *to);        // a hard link, never replacing `to`
  int (*rename)(int dfd, const char *from, const char *to);      // a plain rename (replaces `to`)
};

/** Use `ops` from now on (nullptr = the real calls); for tests. Returns the ones in use before. */
const RewriteOps *setRewriteOpsForTest(const RewriteOps *ops);

/** JSON.stringify(v, null, 2) of a parsed manifest. */
std::string jsonPretty(const JVal &v);

}  // namespace rig::hostkit
