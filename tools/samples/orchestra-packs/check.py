"""python3 check.py OUT [instrument ids...]: every note of the built packs, held for 20 seconds as Rig holds it.

level / colour: how far they swing (dB between the 2nd and 98th hundredth; the colour is the balance above and below four times
the key). seam: the worst place of the loop against the loop's own middle. tune: cents. speaks: seconds to within 6 dB.
next key, next layer: the largest and the usual change of brightness (cents of the spectrum's middle) and of loudness."""
import json, os, sys
import numpy as np, soundfile as sf
from scipy.signal import butter, sosfilt
from sound import *

BODY = 100


def bright(x):
    y = x.mean(1)[:3 * SR]
    s = np.abs(np.fft.rfft(y * np.hanning(len(y)))) ** 2
    f = np.fft.rfftfreq(len(y), 1 / SR)
    k = (f > 40) & (f < 12000)
    return float((np.log2(f[k]) * s[k] ** .5).sum() / (s[k] ** .5).sum() * 1200)


def check(folder, L, n):
    key = STEPS[n[0]] + (n[1] == 'b') * -1 + 12 * (int(n.lstrip('ABCDEFGb')) + 1)
    x, sr = sf.read(f"{folder}/{L['dir']}/{n}.flac", always_2d=True)
    if n not in L.get('loops', {}):
        return dict(key=key, loud=loudness(x, 0, .6), bright=bright(x), tune=cents_off(x, key, 40), sec=len(x) / sr)
    a, b = L['loops'][n]
    h = held(x, a, b, 20)
    lv = db(level(h, .25))[80:-20]
    hz = 440 * 2 ** ((key - 69) / 12)
    hi = sosfilt(butter(2, min(4 * hz, 9000), 'high', fs=SR, output='sos'), h, axis=0)
    e = lambda z: np.sqrt(np.convolve((z ** 2).mean(1), np.ones(11025) / 11025, 'same')[::2205] + 1e-14)
    col = db(e(hi) / e(h))[8:-8]
    swing = lambda v: float(np.percentile(v, 98) - np.percentile(v, 2))
    at = int(b * SR)
    top = sosfilt(butter(4, 7000, 'high', fs=SR, output='sos'), h.mean(1))
    p = lambda i, w: np.sqrt((top[i - w:i + w] ** 2).mean() + 1e-16)
    click = max(db(p(at + d, 44)) for d in range(-88, 89, 22)) - np.percentile([db(p(at - k, 44)) for k in range(400, min(12000, at - 100), 300)], 95)
    first = db(level(x, .04))
    mid = np.median(lv)
    speaks = int(np.argmax(first > mid - 6)) / 100
    return dict(key=key, level=swing(lv), sd=float(lv.std()), colour=swing(col), click=float(click), loud=float(np.median(lv)), bright=bright(x[int(a * SR):]),
                tune=cents_off(x, key, 40), speaks=speaks, sec=len(x) / sr, loop=b - a)


if __name__ == '__main__':
    out, only = sys.argv[1], sys.argv[2:]
    for pack in sorted(os.listdir(out)):
        path = f'{out}/{pack}/manifest.json'
        if not os.path.exists(path):
            continue
        for q in json.load(open(path))['instruments']:
            if only and q['id'] not in only and pack not in only:
                continue
            R = [[check(f'{out}/{pack}', L, n) for n in L['notes']] for L in q['layers']]
            A = [r for l in R for r in l]
            g = lambda k: np.array([r[k] for r in A if k in r])
            two = lambda v: f'{np.median(np.abs(v)):.1f} (worst {np.abs(v).max():.1f})' if len(v) else '-'
            s = f"{q['id']:16s}"
            if 'level' in A[0]:
                s += f"level {two(g('level'))} colour {two(g('colour'))} seam click {np.median(g('click')):+.1f} (worst {g('click').max():+.1f}) speaks {two(g('speaks'))} s, loop {two(g('loop'))} s, "
            s += f"tune {two(g('tune'))} c; next key bright {two(np.concatenate([np.diff([r['bright'] for r in l]) for l in R]))} c, loud {two(np.concatenate([np.diff([r['loud'] for r in l]) for l in R]))} dB"
            if len(R) > 1:
                s += f"; next layer bright {two(np.concatenate([[b['bright'] - a['bright'] for a, b in zip(R[i], R[i + 1])] for i in range(len(R) - 1)]))} c"
            print(s, flush=True)
            for l, L in zip(R, q['layers']):
                odd = [f"{n}: " + ', '.join(w) for n, r in zip(L['notes'], l) if (w := [f'{k} {r[k]:.1f}' for k, m in (('level', 4), ('colour', 6), ('click', 4), ('speaks', .6)) if r.get(k, 0) > m] + ([f"tune {r['tune']:.0f}"] if abs(r['tune']) > 8 else []))]
                if odd:
                    print('   ', L['dir'], '; '.join(odd))
