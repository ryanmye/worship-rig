#!/usr/bin/env node
// Worship-Rig-<arch>.files.gz: what is in the finished Worship-Rig-<arch>.zip, so an installed Rig (2.14.2 or later) downloads
// only the files that changed (native/apple/Sources/Shared/RigUpdateDelta.swift). package-release.sh makes it, last:
//   node tools/release/app-list.mjs <the zip> <the app unzipped from it> <version> <out.files.gz>
// The gzipped JSON: {schema: 1, version, app: "Worship Rig.app", zip: {name, size, sha256},
//   folders: [[path, mode]], files: [[path, mode, size, sha256, offset, packed, method]], links: [[path, target]]}
// Paths are the app's own; offset and packed say where a file's bytes lie in the zip, method 0 is stored and 8 deflated.
// It fails when the zip holds anything else than the app on the disk, or something the list can't say.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { pathToFileURL } from 'node:url';

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const fail = (why) => { throw new Error(why); };

/** The entries of a zip in its directory's order: {name, mode, method, at, packed, data()}. */
export function zipEntries(zip) {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 + zip.readUInt16LE(end + 20) !== zip.length) fail('not a zip');
  const count = zip.readUInt16LE(end + 10);
  let p = zip.readUInt32LE(end + 16);
  if (count === 0xffff || p === 0xffffffff) fail('zip64');
  const out = [];
  for (let i = 0; i < count; i += 1) {
    if (zip.readUInt32LE(p) !== 0x02014b50) fail('a damaged directory');
    const [method, packed, size, n, x, c, local] = [zip.readUInt16LE(p + 10), zip.readUInt32LE(p + 20), zip.readUInt32LE(p + 24),
      zip.readUInt16LE(p + 28), zip.readUInt16LE(p + 30), zip.readUInt16LE(p + 32), zip.readUInt32LE(p + 42)];
    const name = zip.toString('utf8', p + 46, p + 46 + n);
    if (zip.readUInt32LE(local) !== 0x04034b50) fail(`${name}: no header`);
    if (method !== 0 && method !== 8) fail(`${name}: method ${method}`);
    const at = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = () => {
      const raw = zip.subarray(at, at + packed);
      const b = method === 8 ? zlib.inflateRawSync(raw) : raw;
      return b.length === size ? b : fail(`${name}: ${b.length} bytes, not ${size}`);
    };
    out.push({ name, mode: zip.readUInt32LE(p + 38) >>> 16, method, at, packed, data });
    p += 46 + n + x + c;
  }
  return out;
}

/** The list of `zip` (its bytes and file name), checked against `app`, the folder unzipped from it. */
export function appList(zip, zipName, app, version) {
  const root = path.basename(app);
  const list = { schema: 1, version, app: root, zip: { name: zipName, size: zip.length, sha256: sha256(zip) }, folders: [], files: [], links: [] };
  const seen = new Set();
  for (const e of zipEntries(zip)) {
    // ditto's place for extended attributes. Only an app built on somebody's own Mac has some, and nothing needs them (should a
    // signature ever stand in one, codesign refuses what Rig put together, and Rig downloads the whole zip)
    if (e.name.startsWith('__MACOSX/')) continue;
    if (!e.name.startsWith(`${root}/`)) fail(`${e.name} is outside ${root}`);
    const rel = e.name.slice(root.length + 1).replace(/\/$/, '');
    const file = path.join(app, rel);
    const st = fs.lstatSync(file);
    const kind = e.mode & 0o170000;
    const mode = (e.mode & 0o7777).toString(8);
    if (st.mode !== e.mode) fail(`${rel || root}: mode ${e.mode.toString(8)} in the zip, ${st.mode.toString(8)} on the disk`);
    if (!rel) {
      if (mode !== '755') fail(`${root}: mode ${mode}`);
      continue;
    }
    seen.add(rel);
    if (kind === 0o040000) list.folders.push([rel, mode]);
    else if (kind === 0o120000) {
      const to = e.data().toString('utf8');
      if (fs.readlinkSync(file) !== to) fail(`${rel}: another link`);
      list.links.push([rel, to]);
    } else if (kind === 0o100000) {
      const b = e.data();
      if (!b.equals(fs.readFileSync(file))) fail(`${rel} isn't the file on the disk`);
      list.files.push([rel, mode, b.length, sha256(b), e.at, e.packed, e.method]);
    } else fail(`${rel}: a special file`);
  }
  const walk = (dir) => {
    for (const n of fs.readdirSync(path.join(app, dir))) {
      const rel = dir ? `${dir}/${n}` : n;
      if (!seen.has(rel)) fail(`${rel} isn't in the zip`);
      if (fs.lstatSync(path.join(app, rel)).isDirectory()) walk(rel);
    }
  };
  walk('');
  list.folders.sort((a, b) => (a[0] < b[0] ? -1 : 1)); // a folder after the one it is in
  return list;
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  const [zip, app, version, out] = process.argv.slice(2);
  try {
    if (!out) fail('usage: app-list.mjs <zip> <app> <version> <out.files.gz>');
    const list = appList(fs.readFileSync(zip), path.basename(zip), app, version);
    const gz = zlib.gzipSync(JSON.stringify(list), { level: 9 });
    fs.writeFileSync(out, gz);
    console.log(`${path.basename(out)}: ${list.files.length} files, ${list.folders.length} folders, ${list.links.length} links, ${gz.length} bytes`);
  } catch (err) {
    console.error(`app-list: ${err.message}`);
    process.exit(1);
  }
}
