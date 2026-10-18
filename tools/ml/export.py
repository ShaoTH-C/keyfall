import argparse
import json
import struct
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch

from rollnet import C_IN, RollNet, from_state, params


def load(ckpt, width):
    if ckpt:
        state = torch.load(ckpt, map_location="cpu", weights_only=False)
        return from_state(state), state
    return RollNet(width), {"width": list(width)}


def export(m, out):
    m.eval()
    x = torch.randn(1, C_IN, 256, 88)
    torch.onnx.export(m, (x,), out, opset_version=17, input_names=["x"], output_names=["y"],
                      dynamic_axes={"x": {2: "T", 3: "K"}, "y": {2: "To", 3: "K"}}, dynamo=False)
    model = onnx.load(out)
    onnx.checker.check_model(model)
    return model


def parity(m, out, T=320, K=88, seed=0):
    rng = np.random.default_rng(seed)
    x = rng.normal(0, 1, (1, C_IN, T, K)).astype(np.float32)
    with torch.no_grad():
        ref = m(torch.from_numpy(x)).numpy()
    sess = ort.InferenceSession(out, providers=["CPUExecutionProvider"])
    got = sess.run(None, {"x": x})[0]
    return float(np.abs(ref - got).max()), ref.shape


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ckpt", nargs="?")
    ap.add_argument("out")
    ap.add_argument("--random", action="store_true")
    ap.add_argument("--width", default="16,32,48")
    a = ap.parse_args()
    width = tuple(int(v) for v in a.width.split(","))
    m, state = load(None if a.random else a.ckpt, width)
    m.eval()
    export(m, a.out)
    d, shape = parity(m, a.out)
    size = Path(a.out).stat().st_size
    print(json.dumps({"params": params(m), "bytes": size, "parity_max_abs": d, "out_shape": list(shape), "width": state["width"]}))


if __name__ == "__main__":
    main()
