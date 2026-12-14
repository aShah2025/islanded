"""Synthesize a quiet ambient music bed for the demo video (no samples, no licensing).

    .venv/bin/python video/music.py <seconds> <out.wav>
"""
import sys
import wave

import numpy as np
from scipy.signal import fftconvolve, butter, sosfilt

SR = 48000
dur = float(sys.argv[1]) if len(sys.argv) > 1 else 120
out = sys.argv[2] if len(sys.argv) > 2 else "music.wav"
n = int(SR * dur)
t = np.arange(n) / SR
rng = np.random.default_rng(7)

hz = lambda midi: 440.0 * 2 ** ((midi - 69) / 12)
# Am9 -> Fmaj7 -> C(add9) -> G6, 8 seconds each
CHORDS = [[45, 57, 60, 64, 71], [41, 57, 60, 64, 69], [48, 55, 60, 62, 67], [43, 55, 59, 62, 64]]
BAR = 8.0


def pad_voice(f, length):
    tt = np.arange(length) / SR
    sig = np.zeros(length)
    for det in (-0.12, 0.0, 0.13):  # three slightly detuned oscillators: chorus
        ff = f * 2 ** (det / 12)
        ph = rng.uniform(0, 2 * np.pi)
        for k in range(1, 7):  # soft saw: few harmonics, falling fast
            sig += np.sin(2 * np.pi * ff * k * tt + ph * k) / (k ** 1.6)
    return sig / 3


left = np.zeros(n)
right = np.zeros(n)
seg = int(BAR * SR)
fade = int(2.4 * SR)
for i, start in enumerate(range(0, n, seg)):
    chord = CHORDS[i % len(CHORDS)]
    length = min(seg + fade, n - start)
    env = np.ones(length)
    a = min(fade, length)
    env[:a] = np.linspace(0, 1, a) ** 1.5
    if length > seg:
        env[seg:] = np.linspace(1, 0, length - seg) ** 1.5
    for j, m in enumerate(chord):
        v = pad_voice(hz(m), length) * env * (0.55 if j == 0 else 0.32)
        pan = 0.5 + (j - 2) * 0.12
        left[start:start + length] += v * (1 - pan)
        right[start:start + length] += v * pan

# slow brightness swell and a soft high-cut so it sits under speech
sos = butter(2, 1800, "low", fs=SR, output="sos")
left, right = sosfilt(sos, left), sosfilt(sos, right)
lfo = 0.85 + 0.15 * np.sin(2 * np.pi * t / 16)
left *= lfo
right *= lfo

# gentle bell arpeggio on eighth notes (92 bpm), very quiet, enters after 6 s
step = 60 / 92 / 2
bell = np.zeros(n)
for k, st in enumerate(np.arange(6.0, dur - 2, step)):
    chord = CHORDS[int(st // BAR) % len(CHORDS)]
    m = chord[1:][[0, 2, 1, 3][k % 4]] + 12
    s0 = int(st * SR)
    L = min(int(1.6 * SR), n - s0)
    tt = np.arange(L) / SR
    note = (np.sin(2 * np.pi * hz(m) * tt) + 0.25 * np.sin(2 * np.pi * hz(m) * 3.01 * tt)) * np.exp(-tt * 3.2)
    bell[s0:s0 + L] += note * (0.10 if k % 4 == 0 else 0.065)

# reverb: exponentially decaying stereo noise impulse
irl = int(2.6 * SR)
decay = np.exp(-np.arange(irl) / SR * 2.4)
ir_l = rng.standard_normal(irl) * decay
ir_r = rng.standard_normal(irl) * decay
ir_l /= np.sqrt((ir_l ** 2).sum())
ir_r /= np.sqrt((ir_r ** 2).sum())
dry_l, dry_r = left + bell * 0.9, right + bell * 1.1
wet_l = fftconvolve(dry_l, ir_l)[:n]
wet_r = fftconvolve(dry_r, ir_r)[:n]
L = 0.55 * dry_l + 0.75 * wet_l
R = 0.55 * dry_r + 0.75 * wet_r

# master fade in/out and level (RMS about -22 dBFS, peaks below -3 dBFS)
master = np.ones(n)
fi, fo = int(2.5 * SR), int(4.0 * SR)
master[:fi] = np.linspace(0, 1, fi) ** 2
master[-fo:] = np.linspace(1, 0, fo) ** 2
L *= master
R *= master
rms = np.sqrt(np.mean(np.concatenate([L, R]) ** 2))
g = 10 ** (-22 / 20) / rms
peak = max(np.abs(L).max(), np.abs(R).max()) * g
if peak > 10 ** (-3 / 20):
    g *= 10 ** (-3 / 20) / peak
pcm = (np.stack([L, R], axis=1) * g * 32767).astype(np.int16)
with wave.open(out, "wb") as w:
    w.setnchannels(2)
    w.setsampwidth(2)
    w.setframerate(SR)
    w.writeframes(pcm.tobytes())
print(f"wrote {out}: {dur:.1f} s")
