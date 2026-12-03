# NVIDIA's streaming model (Nemotron 3.5 ASR Streaming 0.6b, OpenMDW-1.1) in sherpa-onnx, on the same clips as Parakeet: its words, when each
# shows, and what it costs, for two chunk sizes and 1 to 4 threads.
import json, sys, time, resource, wave, os
import numpy as np, sherpa_onnx
E = os.path.dirname(os.path.abspath(__file__)); every = json.load(open(E + '/noise/list.json')); out = {}
def wav(f):
    with wave.open(f) as w: return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768
def rec(folder, threads):
    f = lambda n: f'{folder}/{n}'
    return sherpa_onnx.OnlineRecognizer.from_transducer(tokens=f('tokens.txt'), encoder=f('encoder.int8.onnx'), decoder=f('decoder.int8.onnx'), joiner=f('joiner.int8.onnx'), num_threads=threads, provider='cpu', decoding_method='greedy_search', enable_endpoint_detection=False)
def run(r, x, language):
    s = r.create_stream(); folder_is_one = None if getattr(r, 'one', False) else s.set_option('language', language)
    shown, cost, last, changed = [], [], '', 0
    step = 1600; t = 0.0
    for at in range(0, len(x), step):
        s.accept_waveform(16000, x[at:at + step]); t = (at + step) / 16000
        began = time.perf_counter()
        while r.is_ready(s): r.decode_stream(s)
        took = time.perf_counter() - began
        text = r.get_result(s)
        text = text if isinstance(text, str) else text.text
        if text != last:
            if not text.startswith(last): changed += 1
            shown.append([round(t + took, 3), text]); last = text
        if took > 0.005: cost.append(took)
    s.accept_waveform(16000, np.zeros(int(16000 * 1.3), dtype=np.float32)); s.input_finished()
    began = time.perf_counter()
    while r.is_ready(s): r.decode_stream(s)
    tail = time.perf_counter() - began
    text = r.get_result(s); text = text if isinstance(text, str) else text.text
    return text, shown, changed, sum(cost), tail, len(x) / 16000, max(cost or [0])
for folder in sys.argv[1:]:
    for threads in (2,):
        began = time.perf_counter(); r = rec(folder, threads); r.one = folder.startswith('e'); load = time.perf_counter() - began
        res, busy, sec, changed, tails, worst = [], 0, 0, 0, [], 0
        clips = every if folder.startswith('e') else [m for m in every if m['set'] in ('noise', 'long', 'soft20', 'soft30')]
        for m in clips:
            for language in ('en',):
                text, shown, c, b, tail, d, w = run(r, wav(f"{E}/{m['file']}"), language)
                res.append(dict(file=m['file'], set=m['set'], ref=m['ref'], language=language, text=text, shown=shown, tail=round(tail, 3)))
                busy += b; sec += d; changed += c; tails.append(tail); worst = max(worst, w)
        tails.sort(); row = dict(folder=folder, threads=threads, load=round(load, 1), busyPercent=round(100 * busy / sec, 1), worstChunkMs=round(worst * 1000), changedShown=changed, tail50=round(tails[len(tails) // 2], 2), tail90=round(tails[int(len(tails) * .9)], 2), rssMB=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024)
        print(json.dumps(row), flush=True); out[f'{folder}-{threads}'] = dict(row=row, res=res); json.dump(out, open(E + '/live/stream.json', 'w')); del r
