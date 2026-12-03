# Dictations with someone thinking in them: sentences, pauses of 1 to 8 s, and a room under all of it. Added to noise/list.json.
import json, os, numpy as np, soundfile as sf
E = os.path.dirname(os.path.abspath(__file__)); R = 16000; rng = np.random.default_rng(724); every = [m for m in json.load(open(E + '/q/every.json')) if m['set'] in ('read', 'accent')]; L = json.load(open(E + '/noise/list.json'))
for i in range(25):
    parts, refs = [], []
    for j in range(5):
        m = every[rng.integers(len(every))]; x, _ = sf.read(f"{E}/q/clips/{m['file']}", dtype='float64'); parts += [x, np.zeros(int(R * (1 + 7 * rng.random() ** 2)))]; refs.append(m['ref'])
    x = np.concatenate(parts); f = np.fft.rfft(rng.standard_normal(len(x))); z = np.fft.irfft(f / np.maximum(np.fft.rfftfreq(len(x), 1 / R), 40) ** .5, len(x)); x = x + z / np.sqrt((z ** 2).mean()) * 10 ** (-58 / 20)
    sf.write(f'{E}/noise/clips/long-{i}.wav', np.clip(x, -1, 1), R, subtype='PCM_16'); L.append(dict(file=f'noise/clips/long-{i}.wav', set='long', ref=' '.join(refs)))
json.dump(L, open(E + '/noise/list.json', 'w')); print(len(L))
