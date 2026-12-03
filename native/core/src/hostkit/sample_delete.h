// Delete My Samples sounds (lane DELSOUNDS, Ryan 2026-12-02: "option to selectively delete sounds"). Mac only: the
// shell (RigSamples.swift) passes a trash function that calls NSFileManager trashItemAtURL; the tests pass one that
// moves into a temp folder. Nothing here removes a file itself: every sound folder, pack folder and old manifest goes
// through that function, so everything stays recoverable from the Trash.
//
// The page names sounds by id only (`user:<id>` or `<id>`), never by path: each call scans the configured roots again
// (scanUserSamples) and works out the folders from what it finds. A folder is trashed only when all of this holds
// (safeTarget): it is a plain folder (lstat: not a link), its real path is itself (no link anywhere below the root), it
// sits strictly inside one root's real path, it holds no root, and it neither holds nor sits inside a protected path
// (the shell passes the app bundle, the pad folder, the home folder).
//
// What one id removes:
//   - the whole pack folder `<root>/<slug>` when the ids asked cover every entry of the pack's manifest.json (a plain
//     one-instrument pack, a GarageBand import, or every sound of a category pack). Refused when the folder also
//     holds patch-pack songs (`songs/`), or the pack folder is a link;
//   - else the instrument's own folder `<pack>/<F>`: F = the first path segment of every sample path of its manifest
//     entry (layer `dir` ?? inst `dir` ?? inst `id`, and `files` values; server.js safeRel), one F for all of them,
//     a plain folder that no other entry of the manifest uses (the Sunday Keys converter's
//     `sunday-keys-<category>/<slug>/` with its own manifest.json and .done.json). Then the pack's manifest.json is
//     rewritten without that entry: the new text is written to a temp file in the pack folder, the old manifest.json
//     goes to the Trash (Put Back + Replace brings the old list back), and the temp file is renamed over manifest.json
//     (atomic: a scan never sees a half-written list). When no entry is left (a pack that can't go whole: songs/
//     beside it), the old manifest.json goes to the Trash and none is written. The array, {instruments:[…]} and {instruments:{id:{…}}} forms keep their form and every
//     other key; the text is JSON.stringify(v, null, 2) + '\n';
//   - nothing when neither applies (the sound's files sit at the pack's top level or share a folder with another
//     sound): refused with a reason; deleting the whole pack is the way.
#pragma once
#include <string>
#include <vector>

#include "js_json.h"

namespace rig::hostkit {

/** Move `path` to the Trash; false + `err` on failure. */
using TrashFn = bool (*)(const std::string &path, std::string *err, void *user);

/** The deletable My Samples sounds:
 *  {"instruments":[{"id":"user:<id>","name","pack","alone":bool,"blocked":null|"<why>"}],
 *   "packs":[{"slug","count","entries","whole":bool,"blocked":null|"<why>"}]}
 *  `alone`: it can go without the rest of its pack (its own folder, or the pack's only entry). `entries`: the pack
 *  manifest's entries (count = the ones listed in the picker; an unusable entry is not listed but still counts, so such
 *  a pack is never removed whole). `whole`: the pack folder can be trashed (every entry listed, no songs/, no link).
 *  `blocked` (an instrument): why it can't be deleted from the app at all. `protect`: as for trashUserSamples. */
std::string deletableSamplesJson(const std::vector<std::string> &roots, const std::vector<std::string> &protect);

/** Trash the sounds `ids` (see above). Returns
 *  {"ok":bool,"trashed":[{"id":"user:<id>","pack","what":"pack"|"folder","path"}],"refused":[{"id","why"}],
 *   "errors":["<what>"]}
 *  ok = something was asked, nothing refused, no error. An id not found under the roots is refused ("not found"). */
std::string trashUserSamplesJson(const std::vector<std::string> &roots, const std::vector<std::string> &ids,
                                 const std::vector<std::string> &protect, TrashFn trash, void *user);

/** The safety check every trashed path passes (exposed for its tests): nullptr = ok, else why not. `dir`: a folder is
 *  expected (else a regular file). */
const char *unsafeTarget(const std::string &path, bool dir, const std::vector<std::string> &rootsReal,
                         const std::vector<std::string> &protectReal);

/** JSON.stringify(v, null, 2) of a parsed manifest. */
std::string jsonPretty(const JVal &v);

}  // namespace rig::hostkit
