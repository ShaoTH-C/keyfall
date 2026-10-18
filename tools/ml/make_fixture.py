import argparse
import json
import struct

import numpy as np
import torch

import synth_roll
from rollnet import features, from_state, piece_stats

CTX = 64
DT = 1 / 60


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ckpt")
    ap.add_argument("out")
    ap.add_argument("--seed", type=int, default=5)
    ap.add_argument("--seconds", type=float, default=4.0)
    ap.add_argument("--keys", default="36,96")
    a = ap.parse_args()
    lo, hi = (int(v) for v in a.keys.split(","))
    rng = np.random.default_rng(a.seed)
    notes = synth_roll.augment(synth_roll.compose_piece(rng), lo, hi, rng, restrike=0.0)
    s = synth_roll.sample_style(rng)
    s.update({"bg": "anime", "lit": "full", "danmaku": 0.0, "gaps": 0.0, "overlay": False, "img_dt": DT, "spill": True, "levels": False,
              "noise": min(s["noise"], 0.008)})
    r = synth_roll.simulate(notes, lo, hi, rng, s)
    B = int(round(a.seconds / DT))
    K = hi - lo + 1
    lab = r["lab"][:B].astype(np.float16)
    key = r["key_lab"][:B].astype(np.float16)
    obs = r["observed"][:B].astype(np.float16)
    occl = r["occluded"].astype(np.uint8)
    black = r["black"].astype(np.float32)
    l10, o10, k10 = synth_roll.resample10(lab.astype(np.float32), obs.astype(np.float32), key.astype(np.float32), DT)
    T = l10.shape[0]
    bg, bk = piece_stats(l10, o10, k10)
    T8 = (T + 7) // 8 * 8
    L = T8 + 2 * CTX
    Kp = (K + 3) // 4 * 4
    plab = np.full((L, Kp, 3), np.nan, np.float32)
    pkey = np.full((L, Kp, 3), np.nan, np.float32)
    pobs = np.zeros((L, Kp), np.float32)
    plab[CTX:CTX + T, :K] = l10
    pkey[CTX:CTX + T, :K] = k10
    pobs[CTX:CTX + T, :K] = o10
    pb, po = np.zeros(Kp, np.float32), np.zeros(Kp, np.float32)
    pb[:K], po[:K] = black, occl
    pbg, pbk = np.zeros((Kp, 3), np.float32), np.zeros((Kp, 3), np.float32)
    pbg[:K], pbk[:K] = bg, bk
    x = features(plab, pobs, pkey, pb, po, pbg, pbk)
    m = from_state(torch.load(a.ckpt, map_location="cpu", weights_only=False))
    m.eval()
    with torch.no_grad():
        y = m(torch.from_numpy(x)[None]).numpy()[0]
    n = (T + 1) // 2
    core = np.ascontiguousarray(y[:, CTX // 2:CTX // 2 + n, :K]).astype(np.float32)
    truth = [[lo + int(k), float(on), float(off)] for k, on, off in r["notes"] if on < B * DT]
    head = {"bins": B, "K": K, "t0": 0.0, "dt": DT, "lowest": lo, "black": [int(v) for v in black], "truth": truth,
            "logits": list(core.shape), "style": r["style"], "seed": a.seed}
    hb = json.dumps(head).encode()
    with open(a.out, "wb") as f:
        f.write(b"KFML" + struct.pack("<I", len(hb)) + hb)
        f.write(lab.tobytes() + key.tobytes() + obs.tobytes() + occl.tobytes() + core.tobytes())
    print(json.dumps({"bins": B, "K": K, "notes": len(truth), "bytes": 8 + len(hb) + lab.nbytes + key.nbytes + obs.nbytes + occl.nbytes + core.nbytes}))


if __name__ == "__main__":
    main()
