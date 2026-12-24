"""python3 rows.py OUT ID_PREFIX: a zip per built pack and its row for the catalogue (D100: a plugin of kind `content`), unsigned
and without an address, in OUT/rows. The address, the zip's hash and the signature come when somebody publishes it."""
import hashlib, json, os, sys, zipfile

PACKS = {
    'rig-strings': ('Strings', 'Warm strings for held chords, a solo cello and a solo violin.', 'Sam Gossner, Simon Dalzell, Kamila Borowiak and others'),
    'rig-brass': ('Brass', 'French horns, a warm brass section and a solo horn.', 'Sam Gossner, Simon Dalzell and others'),
    'rig-woodwinds': ('Woodwinds', 'A solo flute, an oboe and a clarinet.', 'Sam Gossner, Simon Dalzell and others'),
    'rig-bass': ('Double Bass', 'An upright bass, plucked and bowed.', 'D. Smolken, Sam Gossner, Simon Dalzell and others'),
}


def digest(folder):
    """as Rig knows a folder (D96): the hash of the canonical JSON {path: SHA-256} of its files"""
    files = {}
    for a, _, fs in os.walk(folder):
        for f in fs:
            if not f.startswith('.'):
                p = os.path.join(a, f)
                files[os.path.relpath(p, folder)] = hashlib.sha256(open(p, 'rb').read()).hexdigest()
    size = sum(os.path.getsize(os.path.join(folder, f)) for f in files)
    text = json.dumps(files, sort_keys=True, separators=(',', ':'), ensure_ascii=False)
    return hashlib.sha256(text.encode()).hexdigest(), size, files


if __name__ == '__main__':
    out, prefix = sys.argv[1:3]
    os.makedirs(f'{out}/rows', exist_ok=True)
    for pack, (name, line, by) in PACKS.items():
        if not os.path.exists(f'{out}/{pack}/manifest.json'):
            continue
        files, size, all_files = digest(f'{out}/{pack}')
        with zipfile.ZipFile(f'{out}/{pack}.zip', 'w', zipfile.ZIP_STORED) as z:
            for f in sorted(all_files):
                z.write(f'{out}/{pack}/{f}', f'{pack}/{f}')
        row = {'api': '1.7', 'id': prefix + pack.removeprefix('rig-'), 'name': name, 'version': '1.0.0', 'author': by, 'description': line,
               'kind': 'content', 'minRig': '2.11.0', 'license': 'CC0-1.0', 'permissions': {},
               'soundPack': {'name': pack, 'version': '1.0.0', 'files': files, 'bytes': size}}
        json.dump(row, open(f'{out}/rows/{pack}.json', 'w'), indent=2, ensure_ascii=False)
        print(pack, len(all_files), 'files', round(size / 1e6), 'MB,', 'zip', os.path.getsize(f'{out}/{pack}.zip'))
