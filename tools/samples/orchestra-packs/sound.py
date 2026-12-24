"""What build.py does to a recording of a held note, so that it can be held for ever: tuned, levelled, looped, layered."""
import json, os, re
import numpy as np, soundfile as sf
from scipy.ndimage import maximum_filter1d
from scipy.signal import lfilter, resample_poly
from fractions import Fraction

SR = 44100
STEPS = {'C': 0, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'A': 9, 'B': 11}
FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B']
name = lambda m: f'{FLATS[m % 12]}{m // 12 - 1}'
db = lambda x: 20 * np.log10(np.maximum(x, 1e-12))
amp = lambda d: 10 ** (d / 20)


def key_in(filename):
    """the note a file name says, as MIDI (each library counts octaves its own way: the recipe's `octave` adds the rest)"""
    m = re.search(r'(?:^|_)([A-Ga-g])(#|b)?(-?\d)(?=_|\.|$)', filename)
    return STEPS[m[1].upper()] + {'#': 1, 'b': -1, None: 0}[m[2]] + 12 * (int(m[3]) + 1)


def k_weighted(x, sr=SR):
    """the ear's weighting of ITU-R BS.1770"""
    f0, g, q = 1681.974450955533, 3.999843853973347, .7071752369554196
    k = np.tan(np.pi * f0 / sr); vh = 10 ** (g / 20); vb = vh ** .4996667741545416; a0 = 1 + k / q + k * k
    y = lfilter([(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0],
                [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0], x, axis=0)
    f0, q = 38.13547087602444, .5003270373238773
    k = np.tan(np.pi * f0 / sr); a0 = 1 + k / q + k * k
    return lfilter([1, -2, 1], [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0], y, axis=0)


def cents_off(x, midi, wide=60):
    """how far from equal temperament a note is, from its first ten harmonics together"""
    y = x.mean(1) if (x.mean(1) ** 2).mean() > .2 * (x ** 2).mean() else x[:, 0]
    y = y[int(min(len(y) * .25, 1.2 * SR)):][:4 * SR]
    n = 1 << 19
    s = np.log(np.abs(np.fft.rfft(y * np.hanning(len(y)), n)) + 1e-9)
    c = np.arange(-wide, wide + 1)
    hz = 440 * 2 ** ((midi + c / 100 - 69) / 12)
    q = np.zeros(len(c))
    for h in range(1, 11):
        if hz.max() * (h + .5) > 9000:
            break
        w = max(1, int(hz.mean() * h * .0012 * n / SR)) | 1
        q += maximum_filter1d(s, w)[(hz * h * n / SR).astype(int)]
    # the middle of what a vibrato covers, not the edge it dwells on
    k = np.hanning(33)
    return float(c[int(np.argmax(np.convolve(q, k, 'same')[12:-12])) + 12])


def repitch(x, semis):
    if abs(semis) < .005:
        return x
    r = Fraction(2 ** (-semis / 12)).limit_denominator(1500)
    return resample_poly(x, r.numerator, r.denominator, axis=0)


def level(x, win):
    """the K-weighted level over time (amplitude), a value every 10 ms, smoothed over `win` seconds"""
    p = (k_weighted(x) ** 2).mean(1)
    h = SR // 100
    e = np.add.reduceat(p, np.arange(0, len(p), h)) / h
    w = np.hanning(max(3, int(win * 100)) | 1)
    return np.sqrt(np.convolve(np.pad(e, len(w) // 2, 'edge'), w / w.sum(), 'valid')[:len(e)] + 1e-14)


def follow(g, n):
    return np.interp(np.arange(n), np.arange(len(g)) * (SR // 100) + SR // 200, g)[:, None]


def steady(x):
    """from where the note has spoken to where the player starts to let go, in seconds"""
    e = level(x, .15)
    top = np.percentile(e, 85)
    up = int(np.argmax(e > top * .6))
    down = np.where(e > top * .5)[0][-1]
    return up / 100, max(up + 50, down - 15) / 100


def even(x, attack, amount, most=9):
    """The note as if played with a steady arm: it speaks within `attack` seconds, and slow drifts of level go by `amount`
    (0..1). Fast ones, the vibrato and the bow, stay. Returns it from its first sound to where it starts to end."""
    a, b = steady(x)
    e = level(x, .12)
    first = int(np.argmax(e > np.percentile(e, 85) * amp(-16)))
    x = x[first * (SR // 100):int(b * SR)]
    e, slow = level(x, .12), level(x, .7)
    aim = np.median(slow[int(attack * 100):])
    t = np.arange(len(e)) / 100
    rise = np.clip(t / attack, 0, 1)
    want = aim * (amp(-16) + (1 - amp(-16)) * np.sin(rise * np.pi / 2) ** 1.5)
    early = np.clip((attack * 1.5 - t) / (attack * .5), 0, 1)             # 1 in the attack, 0 when the note stands
    g = (want / e) ** early * (aim / slow) ** ((1 - early) * amount)
    g = np.clip(g, amp(-most), amp(most))
    x = x * follow(np.convolve(np.pad(g, 5, 'edge'), np.ones(11) / 11, 'valid'), len(x))
    f = int(.012 * SR)
    x[:f] *= (np.arange(f) / f)[:, None] ** 2
    return x


def alike(a, b):
    return float((a * b).sum() / np.sqrt((a ** 2).sum() * (b ** 2).sum() + 1e-20))


def fades(n, r):
    """a pair of fades that keep the power of two signals that are `r` alike"""
    t = (np.arange(n) + .5) / n
    i, o = np.sin(t * np.pi / 2), np.cos(t * np.pi / 2)
    k = 1 / np.sqrt(1 + 2 * np.clip(r, -.2, .98) * i * o)
    return (i * k)[:, None], (o * k)[:, None]


def looped(x, after, least, fade, solo):
    """The best place to go round: `after` seconds at the earliest, `least` long at least, joined over `fade` seconds. For one
    player the two ends must fit in phase and vibrato; a section only needs time. Returns the file and its loop."""
    f = int(fade * SR)
    n = len(x)
    best = None
    ends = [n - int(k * .12 * SR) for k in range(0, 6 if solo else 3)]
    m = x.mean(1) if (x.mean(1) ** 2).mean() > .15 * (x ** 2).mean() else x[:, 0]
    for e in ends:
        lo, hi = int(after * SR) + f, e - int(least * SR)
        if hi <= lo:
            continue
        tail = m[e - f:e]
        # correlate the tail with everything before it, at once
        seg = m[lo - f:hi]
        size = 1 << int(np.ceil(np.log2(len(seg) + f)))
        c = np.fft.irfft(np.fft.rfft(seg, size) * np.conj(np.fft.rfft(tail, size)), size)[:len(seg) - f + 1]
        p = np.concatenate([[0], np.cumsum(seg ** 2)])
        r = c / np.sqrt((p[f:] - p[:-f])[:len(c)] * (tail ** 2).sum() + 1e-20)
        long = np.linspace(.12, 0, len(r))                                 # a little for a longer loop
        i = int(np.argmax(r + long))
        if best is None or r[i] + long[i] > best[0]:
            best = (r[i] + long[i], float(r[i]), lo + i, e)
    if best is None:
        return None
    _, r, s, e = best
    y = x[:e].copy()
    i, o = fades(f, r)
    y[e - f:e] = x[e - f:e] * o + x[s - f:s] * i
    more = y[s:s + SR // 50]                                               # a little past the end, for the resampler
    return np.concatenate([y, more]), s / SR, e / SR, r


def held(y, s, e, seconds):
    """the note as Rig holds it"""
    a, b = int(round(s * SR)), int(round(e * SR))
    n = int(seconds * SR)
    out = y[:b]
    while len(out) < n:
        out = np.concatenate([out, y[a:b]])
    return out[:n]


def vibrato(x, rate, cents, swell, seed, start=.35, grow=1.0, loop=None):
    """A hand's vibrato on a note recorded without: it starts late and grows, and neither its speed nor its depth stands still.
    With `loop` (from, to in seconds) it comes round exactly. `swell` dB of loudness go with it."""
    rng = np.random.default_rng(seed)
    n = len(x)
    t = np.arange(n) / SR
    wander = lambda k: np.interp(t, np.linspace(0, n / SR, k), rng.normal(0, 1, k))
    if loop:
        a, b = loop
        turns = max(1, round((b - a) * rate))
        drift = sum(rng.normal(0, .5) / k * np.sin(2 * np.pi * k * (t - a) / (b - a) + rng.uniform(0, 6.28)) for k in (1, 2, 3))
        phase = 2 * np.pi * (turns * (t - a) / (b - a)) + drift
        depth = 1 + .18 * np.sin(2 * np.pi * (t - a) / (b - a) + rng.uniform(0, 6.28))
    else:
        phase = 2 * np.pi * np.cumsum(rate * (1 + .05 * wander(max(4, int(n / SR * 2))))) / SR
        depth = 1 + .15 * wander(max(4, int(n / SR * 2)))
    on = np.clip((t - start) / grow, 0, 1)
    on = on * on * (3 - 2 * on)
    w = 2 * np.pi * rate
    shift = cents / 1200 * np.log(2) / w * depth * on * np.sin(phase)      # seconds the reading head is ahead
    at = np.clip(np.arange(n) + shift * SR, 0, n - 2)
    i = at.astype(int); q = (at - i)[:, None]
    p0, p1, p2, p3 = x[np.maximum(i - 1, 0)], x[i], x[i + 1], x[np.minimum(i + 2, n - 1)]
    y = p1 + .5 * q * (p2 - p0 + q * (2 * p0 - 5 * p1 + 4 * p2 - p3 + q * (3 * (p1 - p2) + p3 - p0)))
    return y * amp(swell * (depth * on * np.cos(phase))[:, None] / 2)


def bell(x, hz, q, gain):
    a = 10 ** (gain / 40); w = 2 * np.pi * hz / SR; al = np.sin(w) / (2 * q); c = np.cos(w)
    return lfilter(np.array([1 + al * a, -2 * c, 1 - al * a]) / (1 + al / a),
                   [1, -2 * c / (1 + al / a), (1 - al / a) / (1 + al / a)], x, axis=0)


def shelf(x, hz, gain):
    """the top above `hz` by `gain` dB, gently (one pole)"""
    k = np.exp(-2 * np.pi * hz / SR)
    low = lfilter([1 - k], [1, -k], x, axis=0)
    return low + (x - low) * amp(gain)


def highpass(x, hz):
    w = np.tan(np.pi * hz / SR); q = .7071; a0 = 1 + w / q + w * w
    return lfilter(np.array([1, -2, 1]) / a0, [1, 2 * (w * w - 1) / a0, (1 - w / q + w * w) / a0], x, axis=0)


def pan(x, p, width):
    """a player at `p` (-1..1), the room of the recording `width` wide (0..1)"""
    if x.shape[1] == 1:
        x = np.repeat(x, 2, 1)
    m, s = x.mean(1), (x[:, 0] - x[:, 1]) / 2 * width
    a = (p + 1) * np.pi / 4
    return np.stack([m * np.cos(a) * 1.4142 + s, m * np.sin(a) * 1.4142 - s], 1)


def loudness(x, a=None, b=None):
    y = k_weighted(x)
    if y.shape[1] == 1:
        y = np.repeat(y, 2, 1)
    y = y[int((a or 0) * SR):int(b * SR) if b else None]
    return float(-.691 + 10 * np.log10((y ** 2).sum(1).mean() + 1e-14))


def read(path):
    x, sr = sf.read(path, always_2d=True)
    if sr != SR:
        r = Fraction(SR, sr)
        x = resample_poly(x, r.numerator, r.denominator, axis=0)
    return x - x.mean(0)


def write(path, x, seed):
    rng = np.random.default_rng(seed)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    y = np.round(x * 32767 + rng.random(x.shape) - rng.random(x.shape))
    top = float(np.abs(y).max() / 32767)
    sf.write(path, np.clip(y, -32768, 32767).astype(np.int16), SR, subtype='PCM_16')
    return top


def envelope(x, hz):
    """the loudness of a steady note's harmonics (dB), as a curve over frequency: what the instrument's body does"""
    y = x[int(.5 * SR):][:3 * SR].mean(1) if len(x) > 2 * SR else x.mean(1)
    s = np.abs(np.fft.rfft(y * np.hanning(len(y))))
    f = SR / len(y)
    k = np.arange(1, int(min(16000, SR / 2 - hz) / hz))
    top = np.array([s[int(h * hz * .985 / f):int(h * hz * 1.015 / f) + 2].max() for h in k])
    d = db(top)
    d = np.convolve(np.pad(d, 1, 'edge'), [.25, .5, .25], 'valid')
    return k * hz, d


def moved(x, midi, semis):
    """Repitched; from three semitones on the instrument's body stays where it was, so that it doesn't grow or shrink."""
    y = repitch(x, semis)
    if abs(semis) < 2.5:
        return y
    f, d = envelope(x, 440 * 2 ** ((midi - 69) / 12))
    r = 2 ** (semis / 12)
    n = len(y)
    q = np.fft.rfftfreq(n, 1 / SR)
    want = np.interp(q, f, d) - np.interp(q / r, f, d)
    want = np.clip(want, -15, 15) * np.clip((14000 - q) / 4000, 0, 1)
    want = np.interp(q, np.arange(0, SR / 2, 60), np.convolve(np.pad(np.interp(np.arange(0, SR / 2, 60), q, want), 3, 'edge'), np.ones(7) / 7, 'valid'))
    return np.fft.irfft(np.fft.rfft(y, axis=0) * amp(want)[:, None], n, axis=0)


def mono_safe(x, most):
    """no more width than costs `most` dB when both sides go to one speaker"""
    if x.shape[1] == 1:
        return x
    m, s = x.mean(1), (x[:, 0] - x[:, 1]) / 2
    mm, ss = (m ** 2).mean(), (s ** 2).mean()
    k = min(1.0, np.sqrt((10 ** (most / 10) - 1) * mm / (ss + 1e-14)))
    return np.stack([m + s * k, m - s * k], 1)
