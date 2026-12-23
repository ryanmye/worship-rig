"""measure.py OUT.json 'folder/*v*.wav' ...: every recording's loudness, brightness, tuning, floor and length, for build.py.
Files are named <note><octave>v<layer>, as the Salamander and bitKlavier pianos are (a number and _ before it is fine)."""
import concurrent.futures as cf, glob, json, os, re, sys
import numpy as np, soundfile as sf
from scipy.signal import lfilter

NAMES = {'C': 0, 'C#': 1, 'D': 2, 'D#': 3, 'E': 4, 'F': 5, 'F#': 6, 'G': 7, 'G#': 8, 'A': 9, 'A#': 10, 'B': 11}
FILE = re.compile(r'(?:\d+_)?([A-G]#?)(\d)v(\d+)\.')


def k_weighted(x, sr):
    """the ear's weighting of ITU-R BS.1770, for any sample rate"""
    f0, g, q = 1681.974450955533, 3.999843853973347, .7071752369554196
    k = np.tan(np.pi * f0 / sr); vh = 10 ** (g / 20); vb = vh ** .4996667741545416; a0 = 1 + k / q + k * k
    y = lfilter([(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0],
                [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0], x, axis=0)
    f0, q = 38.13547087602444, .5003270373238773
    k = np.tan(np.pi * f0 / sr); a0 = 1 + k / q + k * k
    return lfilter([1, -2, 1], [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0], y, axis=0)


def db(power):
    return float(10 * np.log10(max(power, 1e-20)))


def cents_off(x, sr, midi):
    """from equal temperament at 440, by the first partial (the second in the bass)"""
    part = 1 if midi > 45 else 2
    want = 440 * 2 ** ((midi - 69) / 12) * part
    n = int(min(len(x) - sr * .15, sr * (1.6 if midi < 60 else 1.0 if midi < 84 else .4)))
    y = x[int(sr * .12):][:n]
    size = 1 << 20
    s = np.abs(np.fft.rfft(y * np.hanning(len(y)), size))
    lo, hi = (int(want * 2 ** (c / 1200) * size / sr) for c in (-60, 60))
    return float(1200 * np.log2((lo + int(np.argmax(s[lo:hi]))) * sr / size / want))


def one(path):
    m = FILE.match(os.path.basename(path))
    if not m:
        return None
    x, sr = sf.read(path, always_2d=True)
    e = np.abs(x).max(1)
    at = int(np.argmax(e > e.max() * .1))
    y = x[max(0, at - int(.003 * sr)):]
    k = k_weighted(y, sr)
    midi = NAMES[m[1]] + 12 * (int(m[2]) + 1)
    mono = y.mean(1)
    if (mono ** 2).mean() <= .1 * (y ** 2).mean():
        mono = y[:, 0]
    s = np.abs(np.fft.rfft(mono[:sr] * np.hanning(len(mono[:sr])))) ** 2
    f = np.fft.rfftfreq(len(mono[:sr]), 1 / sr)
    h = sr // 4
    return {'file': path, 'midi': midi, 'layer': int(m[3]), 'peak': float(e.max()),
            'loud': db((k[:sr // 2] ** 2).mean() * 2), 'cent': float((s[f > 30] * f[f > 30]).sum() / s[f > 30].sum()),
            'cents': cents_off(mono, sr, midi), 'lead': at / sr, 'sec': len(x) / sr,
            'floor': min(db((x[i:i + h] ** 2).mean()) for i in range(0, len(x) - h, h))}


if __name__ == '__main__':
    files = sorted(sum((glob.glob(a) for a in sys.argv[2:]), []))
    with cf.ProcessPoolExecutor(3) as ex:
        found = [r for r in ex.map(one, files, chunksize=8) if r]
    json.dump(found, open(sys.argv[1], 'w'))
    print(len(found), 'recordings')
