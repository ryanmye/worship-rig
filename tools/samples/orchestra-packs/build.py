"""Builds the packs of recipes.py from the CC0 libraries (D104). Needs Python 3 with numpy, scipy and soundfile.

  python3 build.py SOURCES OUT [instrument ids...]        a folder per pack, ready for My Samples; prints what it measured

SOURCES holds the libraries as they are on GitHub: vsco (sgossner/VSCO-2-CE), karoryfer-bigcat.cello and dsmolken.double-bass
(sfzinstruments). Audio never goes into git."""
import concurrent.futures as cf, glob, json, os, re, sys
import numpy as np

from sound import *
from recipes import INSTRUMENTS, SETS, SKIP

FILE_LEVEL = -20.0     # LUFS of a held note in its file: loud enough for 16 bits, with room for the peaks


def recordings(root, which, pick=None):
    """{key: [file by dynamic, soft to loud]} of a set"""
    folder, octave, dynamics = SETS[which]
    out = {}
    for p in sorted(glob.glob(f'{root}/{glob.escape(folder)}/*.wav')):
        b = os.path.basename(p)
        if (pick and pick not in b) or any(s in b for s in SKIP):
            continue
        for i, d in enumerate(dynamics):
            if re.search(f'_{d}[_.]', b):
                out.setdefault(key_in(b) + 12 * octave, {}).setdefault(i, p)
    return {k: [v[i] for i in sorted(v)] for k, v in out.items()}


def share(key, keys):
    if not keys:
        return 1.0
    a, b, c, d = keys
    x = min((key - a) / (b - a), (d - key) / (d - c), 1)
    return float(np.sin(max(0, x) * np.pi / 2))


def played(root, job, key, p, q, taken):
    """one player's note at `key`"""
    have = recordings(root, p['set'], p.get('pick'))
    by = sorted(have, key=lambda m: (abs(m - key), m))
    close = [m for m in by if abs(m - key) <= 5] or by[:1]
    m = close[p['near'] % len(close)]
    path = have[m][int(round(p['dyn'] * (len(have[m]) - 1)))]
    again = taken.count(path)
    taken.append(path)
    x = read(path)
    x = moved(x, m, key - m - cents_off(x, m) / 100)
    if again:                                              # the same recording once more: later in it, a hair off
        x = x[int(.4 * again * SR):]
        x = repitch(x, .06 * (1 if again % 2 else -1))
    if q.get('plucked'):
        return x, path
    x = even(x, q['attack'], q['even'])
    if q.get('together') and len(x) < q['together'] * SR:  # players of a section last as long as each other
        r = looped(x, .4, .8, .3, True) or looped(x, .25, .4, .15, True)
        if r:
            x = held(*r[:3], q['together'])
    if q.get('drift'):                                     # nobody holds a pitch like a ruler, so no two stand and beat
        x = vibrato(x, q['drift'][0] * (.8 + .4 * ((key * 7 + len(taken) * 5) % 10) / 10), q['drift'][1], .4,
                    key * 10 + len(taken), .15, .6)
    return x, path


def colour(x, key, tone):
    x = highpass(x, .62 * 440 * 2 ** ((key - 69) / 12))
    for t in tone:
        x = shelf(x, t[1], t[2]) if t[0] == 'shelf' else bell(x, *t[1:])
    return x


def note(job):
    root, out, q, li, key = job
    vel, players = q['layers'][li]
    rng = np.random.default_rng(key * 100 + li)
    taken, parts = [], []
    full = max(share(key, p['keys']) for p in players)
    for p in players:
        g = share(key, p['keys']) * amp(p['gain'])
        if g < .04 * full:
            continue
        x, path = played(root, job, key, p, q, taken)
        parts.append((x, g, p))
    if q.get('plucked'):
        x = parts[0][0]
        e = np.abs(x).max(1)
        x = x[max(0, int(np.argmax(e > e.max() * .12)) - int(.003 * SR)):]
        x = colour(x, key, q.get('tone', []))
        x *= amp(FILE_LEVEL - loudness(x, 0, .6))
        w = np.sqrt((x ** 2).mean(1).reshape(-1)[:len(x) // 2205 * 2205].reshape(-1, 2205).mean(1))
        end = min(len(x), (np.where(w > w.max() * amp(-58))[0][-1] + 2) * 2205, int(q.get('longest', 7) * SR))
        x = x[:end]
        f = min(int(1.2 * SR), end // 2)
        x[-f:] *= (.5 + .5 * np.cos(np.pi * np.arange(f) / f))[:, None]
        path = f"{out}/{q['id']}/{li + 1:02d}/{name(key)}.flac"
        return li, key, None, 1.0, write(path, x, key * 100 + li), len(x) / SR, x.shape[1]
    if len(parts) == 1 and not q.get('stereo'):
        x = parts[0][0]
    else:
        late = [int(rng.uniform(0, .035) * SR) if i else 0 for i in range(len(parts))]
        n = min(len(x) for x, _, _ in parts) - max(late)
        x = np.zeros((n, 2))
        for (y, g, p), l in zip(parts, late):
            x[l:] += pan(y[:n - l], p['pan'], .6) * g * amp(FILE_LEVEL - loudness(y, .6))
    x = mono_safe(colour(x, key, q.get('tone', [])), 1.2)
    # joining players makes slow beats: a last look at the level
    if len(parts) > 1:
        slow = level(x, q.get('settle', (.5, .6))[0])
        aim = np.median(slow[60:])
        x = x * follow(np.clip((aim / slow) ** q.get('settle', (.5, .6))[1], amp(-5), amp(5)) * np.clip(np.arange(len(slow)) / 60, 0, 1)
                       + (1 - np.clip(np.arange(len(slow)) / 60, 0, 1)), len(x))
    r = None
    for least in (q['least'], q['least'] * .7, q['least'] * .5):
        r = r or looped(x, q['after'], least, min(q['fade'], least * .5), q['solo'])
    if r is None:
        raise RuntimeError(f"{q['id']} {name(key)}: {len(x) / SR:.1f} s is too short to go round")
    y, s, e, fit = r
    v = players[0].get('vibrato') or q.get('vibrato')
    if v:
        turns = q.get('rounds', 1)
        first = 0
        while s + first * (e - s) < v['start'] + v['grow'] + .05:
            first += 1
        a, b = int(round(s * SR)), int(round(e * SR))
        y = np.concatenate([y[:b]] + [y[a:b]] * (first + turns - 1) + [y[a:a + SR // 50]])
        s, e = (a + first * (b - a)) / SR, (a + (first + turns) * (b - a)) / SR
        y = vibrato(y, v['rate'] * rng.uniform(.95, 1.05), v['cents'], v['swell'], key, v['start'], v['grow'], (s, e))
    y = y * amp(FILE_LEVEL - loudness(y, s, e))
    path = f"{out}/{q['id']}/{li + 1:02d}/{name(key)}.flac"
    return li, key, (round(s, 7), round(e, 7)), fit, write(path, y, key * 100 + li), len(y) / SR, y.shape[1]


def build(root, out, q):
    keys = list(range(q['keys'][0], q['keys'][1] + 1, q['keys'][2]))
    if q['solo'] and all(len(p) == 1 for _, p in q['layers']):         # one player: the keys that were recorded
        sets = [set(recordings(root, p[0]['set'], p[0].get('pick'))) for _, p in q['layers']]
        keys = sorted(m for m in set.intersection(*sets) if q['keys'][0] - 1 <= m <= q['keys'][1] + 1)
        for a, b in zip(keys[:], keys[1:]):                                # a wide gap is filled here, where the body stays
            n = (b - a - 1) // 4 if not q.get('plucked') else 0
            keys += [a + round((b - a) * (i + 1) / (n + 1)) for i in range(n)]
        keys.sort()
    folder = f"{out}/{q['pack']}"
    jobs = [(root, folder, q, li, k) for li in range(len(q['layers'])) for k in keys]
    with cf.ProcessPoolExecutor(int(os.environ.get('JOBS', 3))) as ex:
        done = list(ex.map(note, jobs, chunksize=2))
    layers = []
    for li, (vel, _) in enumerate(q['layers']):
        lv = q['range'] * float(np.log10(max(sum(vel) / 2, 18) / 127)) / .803
        mine = [d for d in done if d[0] == li]
        L = {'vel': list(vel), 'dir': f"{q['id']}/{li + 1:02d}", 'notes': [name(d[1]) for d in mine], 'level': round(lv, 2),
             'gain': round(lv, 2)}
        if mine[0][2]:
            L['loops'] = {name(d[1]): list(d[2]) for d in mine}
        layers.append(L)
    worst = max(done, key=lambda d: d[4])
    fits = [d[3] for d in done]
    bad = ' '.join(f'{name(d[1])}/{d[0] + 1}:{d[3]:.2f}' for d in done if d[3] < .6 and q['solo'])
    print(f"{q['id']}: {len(keys)} keys, {len(layers)} layers, {sum(d[5] for d in done) / 60:.1f} min, "
          f"{sum(d[5] * d[6] for d in done) * SR * 2 / 1e6:.0f} MB in memory, peak {db(worst[4]):.1f} dBFS, "
          f"loop fit {np.median(fits):.2f} (worst {min(fits):.2f}) {bad}", flush=True)
    return {'id': q['id'], 'name': q['name'], 'category': q['category'], 'ext': 'flac', 'storage': 'int16', 'maxSec': 40,
            'release': q['release'], 'gainTrim': q.get('trim', 0), **({'takes': q['takes']} if q.get('takes') else {}),
            'layers': layers, 'license': 'CC0-1.0', 'attribution': '; '.join(q['by'])}


if __name__ == '__main__':
    root, out, only = sys.argv[1], sys.argv[2], sys.argv[3:]
    for q in INSTRUMENTS:
        if only and q['id'] not in only and q['pack'] not in only:
            continue
        row = build(root, out, q)
        path = f"{out}/{q['pack']}/manifest.json"
        have = json.load(open(path))['instruments'] if os.path.exists(path) else []
        order = [i['id'] for i in INSTRUMENTS]
        have = sorted([h for h in have if h['id'] != q['id']] + [row], key=lambda h: order.index(h['id']))
        json.dump({'instruments': have}, open(path, 'w'), indent=1)
        with open(f"{out}/{q['pack']}/About these sounds.txt", 'w') as f:
            f.write('\n\n'.join(f"{h['name']}\n{h['attribution']}" for h in have) + '\n\nTuned, levelled, looped, layered and '
                    'converted to 16-bit FLAC for Worship Rig.\nAll of it is in the public domain: '
                    'https://creativecommons.org/publicdomain/zero/1.0/\n')
