"""Makes features.json: what librosa and numpy make of the test's clip, with NVIDIA NeMo's recipe for Parakeet.

    python3 -m venv .tmp/venv && .tmp/venv/bin/pip install librosa==0.11.0 && .tmp/venv/bin/python apps/desktop/test/fixtures/dictation/features.py

The clip is a formula, so no recording of anyone is here (renderer/dictation-engine/features.ts, dictation-features.test.ts).
"""
import json
import math
import os

import librosa
import numpy as np

RATE = 16000
LENGTH = RATE + 77  # Not a whole number of frames.
FRAMES = [0, 1, 2, 37, 60, 98, 99, 100]


def clip():
    out, seed = [], 11
    for i in range(LENGTH):
        seed = (seed * 16807) % 2147483647
        t = i / RATE
        loud = 1 if t % 0.5 < 0.3 else 0.01
        sweep = math.sin(2 * math.pi * (120 * t + 1800 * t * t))
        out.append(math.floor(loud * (9000 * sweep + 4000 * (seed / 2147483647 * 2 - 1))))
    return np.array(out, dtype=np.float64) / 32768


x = clip()
x = np.concatenate([x[:1], x[1:] - 0.97 * x[:-1]])
window = np.hanning(400)
power = np.abs(librosa.stft(x, n_fft=512, hop_length=160, win_length=400, window=window, center=True, pad_mode="constant")) ** 2
mel = np.log(librosa.filters.mel(sr=RATE, n_fft=512, n_mels=128, fmin=0, fmax=8000, norm="slaney", dtype=np.float64) @ power + 2**-24)
used = len(x) // 160
mel = (mel - mel[:, :used].mean(axis=1, keepdims=True)) / (mel[:, :used].std(axis=1, ddof=1, keepdims=True) + 1e-5)
mel[:, used:] = 0
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "features.json"), "w") as f:
    rows = ",\n".join(f'    "{t}": ' + json.dumps([round(float(v), 4) for v in mel[:, t]], separators=(",", ":")) for t in FRAMES)
    f.write(f'{{\n  "frames": {mel.shape[1]},\n  "used": {used},\n  "at": {{\n{rows}\n  }}\n}}\n')
