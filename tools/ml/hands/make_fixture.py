import argparse
import json
import sys
from fractions import Fraction
from pathlib import Path

import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).parent))
from export import round_fp16  # noqa: E402
from features import features  # noqa: E402
from model import from_state  # noqa: E402

TPQ = 960


def run(m, pitch, onset, dur, tol):
    order, p, x = features(pitch, onset, dur, tol=tol)
    with torch.no_grad():
        logit = m(torch.from_numpy(p)[None], torch.from_numpy(x)[None])[0].numpy()
    prob = np.empty(len(pitch), np.float32)
    prob[order] = 1 / (1 + np.exp(-logit))
    feat = np.empty_like(x)
    feat[order] = x
    return prob, feat


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ckpt")
    ap.add_argument("piece")
    ap.add_argument("out")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--fp16", action="store_true")
    a = ap.parse_args()
    d = json.loads(Path(a.piece).read_text(encoding="utf8"))
    rng = np.random.default_rng(a.seed)
    notes = d["notes"]
    rng.shuffle(notes)
    pitch = np.array([n["pitch"] for n in notes], np.int16)
    onset = np.array([round(float(Fraction(n["beat"])) * TPQ) for n in notes], np.float32)
    dur = np.array([max(1, round(float(Fraction(n["dur"])) * TPQ)) for n in notes], np.float32)
    hand = [1 if n["hand"] == "R" else 0 for n in notes]
    m = from_state(torch.load(a.ckpt, map_location="cpu", weights_only=False)).eval()
    if a.fp16:
        round_fp16(m)
    prob, feat = run(m, pitch, onset, dur, 0.0)
    out = {"piece": Path(a.piece).name, "notes": [[int(p), float(o), float(o + du)] for p, o, du in zip(pitch, onset, dur)], "hand": hand,
           "feat": np.round(feat, 6).tolist(), "prob": np.round(prob, 7).tolist()}
    if all("onset" in n and "offset" in n for n in notes):
        on = np.array([n["onset"] for n in notes], np.float32)
        off = np.array([n["offset"] for n in notes], np.float32)
        pp, ff = run(m, pitch, on, np.maximum(off - on, 1e-3), 0.03)
        out["perf"] = {"tol": 0.03, "notes": [[int(p), float(x), float(y)] for p, x, y in zip(pitch, on, off)], "feat": np.round(ff, 6).tolist(), "prob": np.round(pp, 7).tolist()}
    Path(a.out).write_text(json.dumps(out))
    acc = float(((prob >= 0.5) == (np.array(hand) == 1)).mean())
    print(json.dumps({"notes": len(notes), "acc": acc, "bytes": Path(a.out).stat().st_size}))


if __name__ == "__main__":
    main()
