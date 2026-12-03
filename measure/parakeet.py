# Parakeet (today's) on the noise, the pauses and the soft speech, cut as Chord cuts them (main/dictation/audio.ts).
import json, os, sys, wave, numpy as np, sherpa_onnx
E = os.path.dirname(os.path.abspath(__file__)); R = 16000; P = 10 * R; PAUSE = R // 5; STEP = PAUSE // 4
f = lambda n: f'{sys.argv[1]}/{n}'
r = sherpa_onnx.OfflineRecognizer.from_transducer(tokens=f('tokens.txt'), encoder=f('encoder.int8.onnx'), decoder=f('decoder.int8.onnx'), joiner=f('joiner.int8.onnx'), num_threads=3, model_type='nemo_transducer', decoding_method='greedy_search')
def pieces(x):
    at = 0
    while at < len(x):
        end = len(x)
        if end - at > P:
            spots = range(at + P // 2, at + P - PAUSE + 1, STEP)
            end = min(spots, key=lambda s: float((x[s:s + PAUSE:4].astype(np.float64) ** 2).sum())) + PAUSE // 2
        yield x[at:end]; at = end
out = []
for m in json.load(open(E + '/noise/list.json')):
    with wave.open(f"{E}/{m['file']}") as w: x = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
    words = []
    for p in pieces(x):
        if np.abs(p.astype(np.int32)).max() / 32768 < 1e-4: continue
        s = r.create_stream(); s.accept_waveform(R, p.astype(np.float32) / 32768); r.decode_stream(s); words.append(s.result.text.strip())
    out.append(dict(file=m['file'], set=m['set'], ref=m['ref'], text=' '.join(t for t in words if t)))
json.dump(out, open(E + '/live/parakeet.json', 'w')); print(len(out))
