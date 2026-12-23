"""Builds the optional piano pack from freely licensed recordings (D99). Needs Python 3 with numpy, scipy, soundfile.

  python3 measure.py M.json 'bitKlavierGrand_StageLidORTF_48k24b/*v*.wav'     every recording's loudness, tuning, length
  python3 build.py full.json M.json OUT/concert-grand                         16-bit FLAC and manifest.json, for My Samples
  python3 build.py small.json M.json OUT/concert-grand-small

The recordings: archive.org/details/bitKlavierGrand_StageLidORTF_48k24b (2.8 GB, CC BY 4.0). A recipe says which layers it
takes, for which velocities, how long the strings may ring, and what Rig does with them (docs: CONTRACT_CHANGES "ALIVE").

What it does to a recording: the silence before the hammer goes; the level becomes what its layer and key should have
(so steps between layers and keys are even; the manifest's `level` and `gain` give the dynamics back, exactly and without
steps); a key that is out of tune with its neighbours is repitched; the end is cut where it is inaudible, with a fade;
a few wide bands of an equaliser if the recipe has a `tone`; 16 bits with dither. No denoising, no reverb. Audio never goes
into git."""
import concurrent.futures as cf, json, os, sys
import numpy as np, soundfile as sf
from scipy.signal import lfilter, resample_poly
from fractions import Fraction

from measure import k_weighted

FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
name = lambda m: f'{FLATS[m % 12]}{m // 12 - 1}'
db = lambda x: 20 * np.log10(max(float(x), 1e-12))


def smooth(xs, ys, deg):
    """a low polynomial through the points, twice, without the outliers"""
    xs, ys = np.array(xs, float), np.array(ys, float)
    p = np.polyfit(xs, ys, deg)
    ok = np.abs(np.polyval(p, xs) - ys) < 2.5 * np.std(np.polyval(p, xs) - ys) + 1e-9
    return np.polyfit(xs[ok], ys[ok], deg)


def plan(R, recipe):
    """what every recording's level and tuning should be"""
    L = sorted({r['layer'] for r in R}); M = sorted({r['midi'] for r in R})
    G = {(r['midi'], r['layer']): r for r in R}
    loud = np.array([[G[m, l]['loud'] for l in L] for m in M])
    if recipe.get('dynamics') == 'recorded':
        by = loud.mean(0) - loud.mean()                        # how loud each layer was played
        law = np.maximum.accumulate(np.polyval(smooth(range(len(L)), by, 3), range(len(L))))
    else:                                                      # recordings that are levelled already: a velocity law
        law = None
    keys = np.polyval(smooth(M, (loud - (loud.mean(0) - loud.mean())).mean(1), 4), M)  # the piano's own balance
    keys -= keys.mean()
    cents = np.median([[G[m, l]['cents'] for l in L] for m in M], 1)
    want = np.polyval(smooth(M, cents, 5), M)                  # the stretch of its tuning
    return L, M, G, law, dict(zip(M, keys)), {m: float(w - c) if abs(w - c) > recipe.get('tuneOver', 2) else 0.0
                                              for m, w, c in zip(M, want, cents)}


def cook(job):
    r, out, target, cents, cap, fade, floor, tone = job
    x, sr = sf.read(r['file'], always_2d=True)
    e = np.abs(x).max(1)
    at = int(np.argmax(e > e.max() * .1))
    x = x[max(0, at - int(.004 * sr)):]
    if cents:                                                  # sharper = read faster
        q = Fraction(2 ** (-cents / 1200)).limit_denominator(4000)
        x = resample_poly(x, q.numerator, q.denominator, axis=0)
    if tone:
        x = toned(x, sr, tone, r['layer'], r['midi'])
    g = 10 ** ((target - r['loud']) / 20)
    x = x * g
    h = sr // 10
    env = np.array([np.sqrt((x[i:i + h] ** 2).mean()) for i in range(0, max(1, len(x) - h), h)])
    quiet = np.where(env > env.max() * 10 ** (floor / 20))[0]
    n = min(len(x), int((quiet[-1] + 2) * h), int(cap * sr))
    x = x[:n].copy()
    f = min(int(fade * sr), n // 2)
    x[n - f:] *= (0.5 + 0.5 * np.cos(np.pi * np.arange(f) / f))[:, None]
    i = int(.001 * sr); x[:i] *= (np.arange(i) / i)[:, None]
    rng = np.random.default_rng(r['midi'] * 100 + r['layer'])
    y = np.round(x * 32767 + rng.random(x.shape) - rng.random(x.shape))
    clipped = float(np.abs(y).max() / 32767)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    sf.write(out, np.clip(y, -32768, 32767).astype(np.int16), sr, subtype='PCM_16')
    return out, clipped, n / sr


def peak(x, sr, hz, q, gain):
    """one band of an equaliser (the usual cookbook bell; nothing before the note, as a zero-phase one would have)"""
    a = 10 ** (gain / 40); w = 2 * np.pi * hz / sr; al = np.sin(w) / (2 * q); c = np.cos(w)
    return lfilter(np.array([1 + al * a, -2 * c, 1 - al * a]) / (1 + al / a),
                   [1, -2 * c / (1 + al / a), (1 - al / a) / (1 + al / a)], x, axis=0)


def toned(x, sr, tone, layer, midi):
    """the recipe's `tone`: bands [Hz, Q, dB], as strong as its layer and key have it, at the loudness it had"""
    by = float(np.interp(layer, *tone['layers']) * np.interp(midi, *tone['keys']))      # each [places, shares]
    y = x
    for hz, q, gain in tone['bands']:
        y = peak(y, sr, hz, q, gain * tone['amount'] * by)
    power = lambda z: (k_weighted(z, sr)[:sr // 2] ** 2).mean()
    return y * np.sqrt(power(x) / power(y))


def cap_of(m, c):  # seconds by key: long strings, short strings
    return float(np.interp(m, [21, 45, 60, 84, 108], c))


def build(recipe, R, outdir):
    os.makedirs(outdir, exist_ok=True)
    L, M, G, law, keys, tune = plan(R, recipe)
    use = recipe['layers']                                     # [{take: layer, vel: [lo, hi]}]
    mid = lambda v: (v[0] + v[1]) / 2
    if law is None:
        lv = lambda u: recipe['law'] * float(np.log10(max(mid(u['vel']), 14) / 127))
    else:
        top = law[L.index(use[-1]['take'])]
        lv = lambda u: float(law[L.index(u['take'])] - top) * recipe.get('range', 1)
    file_top = recipe['fileTop']
    jobs, layers = [], []
    for u in use:
        level = lv(u)
        in_file = max(level, recipe.get('fileSpan', -14))      # soft layers stay well above the 16-bit floor
        d = f"{recipe['id']}/v{u['take']:02d}"
        notes = [m for m in M if (m, u['take']) in G]
        for m in notes:
            jobs.append((G[m, u['take']], f'{outdir}/{d}/{name(m)}.flac', file_top + in_file + keys[m], tune[m],
                         cap_of(m, recipe['seconds']), recipe['fade'], recipe['floor'], recipe.get('tone')))
        layers.append({'vel': u['vel'], 'dir': d, 'notes': [name(m) for m in notes], 'level': round(level, 2),
                       'gain': round(level - in_file, 2)})
    with cf.ProcessPoolExecutor(3) as ex:
        done = list(ex.map(cook, jobs, chunksize=4))
    print('peak', round(db(max(d[1] for d in done)), 2), 'dBFS;', sum(d[1] > 1 for d in done), 'clipped;',
          round(sum(d[2] for d in done) / 60, 1), 'minutes')
    inst = {'id': recipe['id'], 'name': recipe['name'], 'category': 'piano', 'ext': 'flac', 'storage': 'int16',
            'undampedFrom': recipe.get('undampedFrom', 90), 'maxSec': 30, 'release': recipe.get('release', .12),
            'gainTrim': recipe['gainTrim'], 'widthDefault': recipe.get('width', 1), **recipe.get('alive', {}),
            'layers': layers, 'license': recipe['license'], 'source': recipe['source'], 'attribution': recipe['attribution']}
    if recipe.get('releases'):
        inst['layers'].append(release_layer(recipe, outdir, os.path.dirname(R[0]['file'])))
    return inst


def release_layer(recipe, outdir, folder):
    """the damper falling back: one short recording a key, quiet, all alike in level but for a smooth curve"""
    q = recipe['releases']
    d, notes = f"{recipe['id']}/rel", []
    X = []
    for m in range(q.get('from', 21), q.get('to', 88) + 1, q.get('every', 2)):
        p = os.path.join(folder, q['files'].format(n=m - 20))
        if os.path.exists(p):
            x, sr = sf.read(p, always_2d=True)
            e = np.abs(x).max(1); at = int(np.argmax(e > e.max() * .2))
            x = x[max(0, at - int(.006 * sr)):][:int(q.get('seconds', .5) * sr)]
            X.append((m, x, sr, 10 * np.log10((x[:int(.12 * sr)] ** 2).mean() + 1e-12)))
    curve = np.polyval(smooth([a[0] for a in X], [a[3] for a in X], 2), [a[0] for a in X])
    for (m, x, sr, l), c in zip(X, curve):
        x = x * 10 ** ((c - curve.max() + q['fileLevel'] - l) / 20)
        f = int(.15 * sr); f = min(f, len(x) // 2); x[-f:] *= (0.5 + 0.5 * np.cos(np.pi * np.arange(f) / f))[:, None]
        i = int(.002 * sr); x[:i] *= (np.arange(i) / i)[:, None]
        rng = np.random.default_rng(m); os.makedirs(f'{outdir}/{d}', exist_ok=True)
        y = np.round(x * 32767 + rng.random(x.shape) - rng.random(x.shape))
        sf.write(f'{outdir}/{d}/{name(m)}.flac', np.clip(y, -32768, 32767).astype(np.int16), sr, subtype='PCM_16')
        notes.append(name(m))
    # an earlier Rig never reaches this velocity: it plays the piano without them
    return {'role': 'release', 'vel': [999, 999], 'dir': d, 'notes': notes, 'level': q['level'], 'fall': q['fall']}


if __name__ == '__main__':
    recipe, R, out = json.load(open(sys.argv[1])), json.load(open(sys.argv[2])), sys.argv[3]
    recipes = recipe if isinstance(recipe, list) else [recipe]
    insts = [build(q, R, out) for q in recipes]
    json.dump({'instruments': insts}, open(f'{out}/manifest.json', 'w'), indent=1)
    with open(f'{out}/About these sounds.txt', 'w') as f:                   # CC BY: the names go where the sounds go
        f.write('\n\n'.join(f"{i['name']}\n{i['attribution']}\nSource: {i['source']}" for i in insts) + '\n')
    size = sum(os.path.getsize(os.path.join(a, f)) for a, _, fs in os.walk(out) for f in fs)
    print(out, round(size / 1e6, 1), 'MB')
