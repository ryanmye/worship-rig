#!/usr/bin/env python3
"""Makes Surround's head table (native/core/src/surround/head_table.inc) and the reference its test measures against
(native/core/tests/surround_reference.inc).

    python3 tools/surround/make-head-table.py <D1_48K_24bit_256tap_FIR_SOFA.sofa | .npz> [--repo <root>]

Source: the SADIE II database, subject D1 (Neumann KU 100 dummy head), University of York, Apache License 2.0
(doi 10.5281/zenodo.12092466; Armstrong, Thresh, Murphy, Kearney, "A Perceptual Evaluation of Individual and
Non-Individual HRTFs", Applied Sciences 8(11), 2018). The file is not in this repository; nor is any audio.
Needs numpy, and pyfive for a .sofa file. What is changed in the data:

  1. corrected so that sound from all sides together keeps its colour (diffuse-field equalisation, 1/3 octave)
  2. left and right made symmetric, so one ear is enough: the right ear at az is the left ear at -az
  3. 60 % of each direction's own colour (both ears together, 1/2 octave) removed; the difference between the ears
     stays whole
  4. flat and equal in both ears below 140 Hz
  5. split into a minimum-phase filter (128 taps at 48 kHz) and the delay between the ears
  6. every direction equally loud (K-weighted, for a pink spectrum above 160 Hz), as equal power: |L|^2 + |R|^2 = 1
  7. taken every 10 degrees round (0 = front, + = right) and every 15 from -30 to 75 up, as 16-bit integers
"""
import argparse
import pathlib

import numpy as np

SR, NF, TAPS = 48000, 1024, 128
AZ, EL = 36, 8  # every 10 degrees; -30..75 every 15
F = np.fft.rfftfreq(NF, 1 / SR)


def unit(az, el):
    a, e = np.radians(az), np.radians(el)
    return np.stack([np.cos(e) * np.cos(a), np.cos(e) * np.sin(a), np.sin(e) * np.ones_like(a)], -1)


def smooth(logm, frac):
    """1/frac octave smoothing of a log spectrum (last axis)."""
    k = np.arange(1, len(F))
    u = np.linspace(np.log2(F[1]), np.log2(F[-1]), 1200)
    y = np.apply_along_axis(lambda v: np.interp(u, np.log2(F[k]), v[k]), -1, np.atleast_2d(logm))
    s = (1 / frac) / 2.355 / (u[1] - u[0])
    w = np.exp(-.5 * (np.arange(-int(4 * s) - 1, int(4 * s) + 2) / s) ** 2)
    w /= w.sum()
    p = len(w) // 2
    y = np.apply_along_axis(lambda v: np.convolve(np.pad(v, p, 'edge'), w, 'valid'), -1, y)
    out = np.apply_along_axis(lambda v: np.interp(np.log2(np.maximum(F, F[1])), u, v), -1, y)
    return out.reshape(np.shape(logm))


def minphase(mag):
    c = np.fft.irfft(np.log(np.maximum(mag, 1e-6)), NF, axis=-1)
    w = np.zeros(NF)
    w[0] = w[NF // 2] = 1
    w[1:NF // 2] = 2
    return np.exp(np.fft.rfft(c * w, axis=-1))


class Head:
    def __init__(self, pos, ir, colour=.6):
        self.colour = colour
        self.v = unit(-pos[:, 0], pos[:, 1])  # the set counts azimuth to the left
        H = np.fft.rfft(ir.astype(np.float64), NF, axis=-1)
        m = np.abs(H)
        X = H * np.conj(minphase(m))  # delay: the lag of the response against its minimum-phase twin, at 8 x the rate
        X[..., (F > 5000) | (F < 200)] = 0
        up, dl = 8, np.zeros(X.shape[:2])
        for a in range(0, len(X), 500):
            Z = np.zeros((len(X[a:a + 500]), 2, NF * up // 2 + 1), complex)
            Z[..., :NF // 2 + 1] = X[a:a + 500]
            dl[a:a + 500] = np.fft.irfft(Z, axis=-1)[..., :NF * up // 2].argmax(-1) / (up * SR)
        self.itd = dl[:, 0] - dl[:, 1]  # + : the left ear hears it later, the source is on the right
        L = np.log(np.maximum(m, 1e-6))
        w = np.empty(len(self.v))  # solid angle of each direction, by counting its neighbours
        for a in range(0, len(self.v), 1000):
            w[a:a + 1000] = 1 / ((self.v[a:a + 1000] @ self.v.T) > np.cos(np.radians(8))).sum(1)
        w /= w.sum()
        L = L - smooth(.5 * np.log(np.einsum('i,ijk->k', w, m ** 2) / 2), 3)
        self.L = L * (1 - 1 / (1 + (F / 140) ** 4))

    def get(self, az, el):
        """Log magnitudes (left, right) and the delay (s) between the 3 nearest measured directions of this side and
        its mirror image."""
        def near(a):
            c = self.v @ unit(np.float64(a), np.float64(el))
            i = np.argpartition(-c, 3)[:3]
            w = 1 / (np.arccos(np.clip(c[i], -1, 1)) + 1e-3)
            return i, w / w.sum()
        i, w = near(az)
        j, q = near(-az)
        L = .5 * (np.einsum('i,ijk->jk', w, self.L[i]) + np.einsum('i,ijk->jk', q, self.L[j])[::-1])
        d = .5 * (w @ self.itd[i] - q @ self.itd[j])
        L = L - self.colour * smooth(.5 * np.log(.5 * np.exp(2 * L).sum(0)), 2)
        return L - .5 * np.log((WEIGHT * np.exp(2 * L).sum(0)).sum()), d


def _weight():
    z = np.exp(-2j * np.pi * F / SR)
    k = ((1.53512485958697 - 2.69169618940638 * z + 1.19839281085285 * z * z)
         / (1 - 1.69065929318241 * z + .73248077421585 * z * z)
         * (1 - 2 * z + z * z) / (1 - 1.99004745483398 * z + .99007225036621 * z * z))
    w = np.abs(k) ** 2 / np.maximum(F, 1) * ((F >= 160) & (F <= 16000))
    return w / w.sum()


WEIGHT = _weight()


def taps(L):
    h = np.fft.irfft(minphase(np.exp(L)), NF, axis=-1)[..., :TAPS].copy()
    n = TAPS // 8
    h[..., -n:] *= .5 + .5 * np.cos(np.pi * (np.arange(n) + 1) / (n + 1))
    return h


def rows(v, fmt, per):
    v = [fmt % x for x in v]
    return ',\n'.join(','.join(v[i:i + per]) for i in range(0, len(v), per)) + '\n'


def main():
    p = argparse.ArgumentParser()
    p.add_argument('data')
    p.add_argument('--repo', default=str(pathlib.Path(__file__).resolve().parents[2]))
    a = p.parse_args()
    if a.data.endswith('.npz'):
        d = np.load(a.data)
        pos, ir = d['pos'], d['ir']
    else:
        import pyfive
        f = pyfive.File(a.data)
        pos, ir = np.array(f['SourcePosition'][:]), np.array(f['Data.IR'][:])
    head = Head(pos, ir)
    H, D = np.zeros((EL, AZ, TAPS)), np.zeros((EL, AZ))
    for e in range(EL):
        for z in range(AZ):
            L, d = head.get((z * 10 + 180) % 360 - 180, e * 15 - 30)
            H[e, z], D[e, z] = taps(L)[0], d
    scale = np.abs(H).max() / 32767
    note = '// GENERATED by tools/surround/make-head-table.py. Do not edit. SADIE II, subject D1, University of York,\n' \
           '// Apache License 2.0, changed as that file says; LICENSE.sadie is the licence.\n'
    core = pathlib.Path(a.repo) / 'native/core'
    (core / 'src/surround/head_table.inc').write_text(
        note + f'constexpr float kTableScale = {scale:.9g}f;\n'
        '// the left ear\'s delay less the right one\'s, nanoseconds: [elevation][azimuth]\n'
        f'constexpr std::int32_t kTableDelay[{EL * AZ}] = {{\n' + rows(np.round(D.ravel() * 1e9), '%d', 18) + '};\n'
        '// the left ear\'s filter: [elevation][azimuth][tap]\n'
        f'constexpr std::int16_t kTableTaps[{EL * AZ * TAPS}] = {{\n'
        + rows(np.round(H.ravel() / scale), '%d', 24) + '};\n')
    # the reference: directions between the table's, third-octave levels of both ears (dB) and the lag between them (us)
    fc = 250 * 2 ** (np.arange(0, 17) / 3)
    out = []
    for az, el in ((0, 0), (18, 4), (-28, 0), (48, 40), (62, 5), (-62, 5), (78, 22), (95, 32), (-112, 28), (118, 18),
                   (-140, 10), (148, 0), (180, 0), (-90, 0), (35, 52), (-5, -12)):
        L, d = head.get(az, el)
        P = np.exp(2 * L)
        lev = [10 * np.log10(P[k][(F >= c / 1.122) & (F < c * 1.122)].mean()) for k in (0, 1) for c in fc]
        # what arrives: the delay with what the filters themselves add to it, by cross-correlation at 8 times the rate
        n = 4096
        f = np.fft.rfftfreq(n, 1 / SR)
        s = np.fft.rfft(np.fft.irfft(minphase(np.exp(L)), NF, axis=-1)[:, :NF // 2], n, axis=-1)
        z = np.exp(-2j * np.pi * f / SR)
        p = .17 / (1 - .83 * z)  # the test's own low-pass: two one-poles at about 1.4 kHz
        s = s * p * p * np.exp(-2j * np.pi * f * (.001 + np.array([[.5], [-.5]]) * d))
        c = np.fft.irfft(np.concatenate([s[0] * np.conj(s[1]), np.zeros(7 * n // 2)]))
        k = np.concatenate([c[-512:], c[:512]]).argmax() - 512
        out.append(f'{{{az}, {el}, {k / 8 / SR * 1e6:.1f}f, {{' + ', '.join(f'{x:.2f}f' for x in lev) + '}},\n')
    (core / 'tests/surround_reference.inc').write_text(
        note + '// azimuth, elevation, lag between the ears (us, + = left later), then the left and the right ear\'s level (dB) in the\n'
        '// 17 third octaves from 250 Hz: the full filters, before the table\n' + ''.join(out))
    print('scale', scale, 'delay', D.min() * 1e6, D.max() * 1e6)


if __name__ == '__main__':
    main()
