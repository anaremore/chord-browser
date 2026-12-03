import onnxruntime as ort, sys
for n in ('encoder', 'decoder', 'joiner'):
    s = ort.InferenceSession(f'{sys.argv[1]}/{n}.int8.onnx', providers=['CPUExecutionProvider'])
    print(n, [(i.name, i.type, i.shape) for i in s.get_inputs()], [(o.name, o.shape) for o in s.get_outputs()], {k: v[:200] for k, v in s.get_modelmeta().custom_metadata_map.items()})
