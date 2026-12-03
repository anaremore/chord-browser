"""Moves the speech encoder's weights to a file of their own (S21, webassembly.md). No weight is changed.

WebAssembly then copies them once, not twice: about 1 GB of memory less. Run in a folder with the four files of
sherpa-onnx's Parakeet TDT 0.6b v3 int8 model (pins.mjs says where they are), with onnx 1.19.1:

    python3 -m venv .venv && .venv/bin/pip install onnx==1.19.1 && .venv/bin/python convert.py

The same files come out every time, so anyone can check the ones Chord downloads.
"""
import onnx

onnx.save_model(
    onnx.load("encoder.int8.onnx"),
    "encoder.onnx",
    save_as_external_data=True,
    all_tensors_to_one_file=True,
    location="encoder.data",
    size_threshold=1024,
)
