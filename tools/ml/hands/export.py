import argparse
import json
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch
from onnx import TensorProto, helper, numpy_helper

from features import F
from model import HandNet, from_state, params


def round_fp16(m):
    with torch.no_grad():
        for p in m.parameters():
            p.copy_(p.half().float())
    return m


def weights_to_fp16(model, min_size=1024):
    casts = []
    for init in model.graph.initializer:
        if init.data_type != TensorProto.FLOAT:
            continue
        arr = numpy_helper.to_array(init)
        if arr.size < min_size:
            continue
        name = init.name
        half = numpy_helper.from_array(arr.astype(np.float16), name + "_fp16")
        init.CopyFrom(half)
        casts.append(helper.make_node("Cast", [name + "_fp16"], [name], to=TensorProto.FLOAT, name="cast_" + name))
    for c in reversed(casts):
        model.graph.node.insert(0, c)
    return len(casts)


def export(m, out, fp16=False):
    m.eval()
    pitch = torch.randint(21, 108, (1, 200))
    feat = torch.randn(1, 200, F)
    torch.onnx.export(m, (pitch, feat), out, opset_version=17, input_names=["pitch", "feat"], output_names=["logit"],
                      dynamic_axes={"pitch": {1: "N"}, "feat": {1: "N"}, "logit": {1: "N"}}, dynamo=False)
    model = onnx.load(out)
    if fp16:
        weights_to_fp16(model)
        onnx.save(model, out)
    onnx.checker.check_model(model)


def parity(m, out, n=1500, seed=0):
    rng = np.random.default_rng(seed)
    pitch = rng.integers(21, 108, (1, n)).astype(np.int64)
    feat = rng.normal(0, 1, (1, n, F)).astype(np.float32)
    with torch.no_grad():
        ref = m(torch.from_numpy(pitch), torch.from_numpy(feat)).numpy()
    sess = ort.InferenceSession(out, providers=["CPUExecutionProvider"])
    got = sess.run(None, {"pitch": pitch, "feat": feat})[0]
    return float(np.abs(ref - got).max())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ckpt", nargs="?")
    ap.add_argument("out")
    ap.add_argument("--random", action="store_true")
    ap.add_argument("--fp16", action="store_true")
    a = ap.parse_args()
    if a.random:
        m, cfg = HandNet(), HandNet().cfg
    else:
        state = torch.load(a.ckpt, map_location="cpu", weights_only=False)
        m, cfg = from_state(state), state["cfg"]
    m.eval()
    if a.fp16:
        round_fp16(m)
    export(m, a.out, a.fp16)
    print(json.dumps({"params": params(m), "bytes": Path(a.out).stat().st_size, "parity_max_abs": parity(m, a.out), "fp16": a.fp16, "cfg": cfg}))


if __name__ == "__main__":
    main()
