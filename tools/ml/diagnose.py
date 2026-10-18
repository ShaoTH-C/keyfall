import argparse
import itertools
import json
from pathlib import Path

import numpy as np
import torch

import rollnet
from train import DT_OUT, Piece, features_t, packed, to_dev


def predict(model, p, dev):
    T8 = (p.T + 7) // 8 * 8
    K4 = (p.K + 3) // 4 * 4
    lab = np.full((1, T8, K4, 3), np.nan, np.float32)
    key = np.full((1, T8, K4, 3), np.nan, np.float32)
    obs = np.zeros((1, T8, K4), np.float32)
    lab[0, :p.T, :p.K] = p.rows("lab", 0, p.T)
    key[0, :p.T, :p.K] = p.rows("key", 0, p.T)
    obs[0, :p.T, :p.K] = p.rows("obs", 0, p.T)
    z = lambda *s: np.zeros(s, np.float32)  # noqa: E731
    black, occl, bg, bk = z(1, K4), z(1, K4), z(1, K4, 3), z(1, K4, 3)
    black[0, :p.K], occl[0, :p.K], bg[0, :p.K], bk[0, :p.K] = p.black, p.occluded, p.bg, p.bk
    t = to_dev([lab, obs, key, black, occl, bg, bk], dev)
    with torch.no_grad():
        x = features_t(*t)
        return torch.sigmoid(model(x).float())[0, :, :, :p.K].cpu().numpy()


def categorise(truth, est, tol=0.05):
    by_t = {}
    for k, a, b in truth:
        by_t.setdefault(int(k), []).append((a, b))
    by_e = {}
    for k, a, b in est:
        by_e.setdefault(int(k), []).append((a, b))
    cats = {"tp": 0, "fp_inside": 0, "fp_bleed": 0, "fp_other": 0, "fn_restrike": 0, "fn_other": 0}
    matched_t = set()
    for k, es in by_e.items():
        ts = by_t.get(k, [])
        for a, b in es:
            j = min(range(len(ts)), key=lambda i: abs(ts[i][0] - a), default=None)
            if j is not None and abs(ts[j][0] - a) <= tol and (k, j) not in matched_t:
                matched_t.add((k, j))
                cats["tp"] += 1
            elif any(ta < a < tb for ta, tb in ts):
                cats["fp_inside"] += 1
            elif any(abs(ta - a) <= tol for kk in (k - 1, k + 1, k - 2, k + 2) for ta, _ in by_t.get(kk, [])):
                cats["fp_bleed"] += 1
            else:
                cats["fp_other"] += 1
    for k, ts in by_t.items():
        for j, (a, b) in enumerate(ts):
            if (k, j) in matched_t:
                continue
            if any(abs(tb - a) < 0.005 for ta, tb in ts):
                cats["fn_restrike"] += 1
            else:
                cats["fn_other"] += 1
    return cats


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("ckpt")
    ap.add_argument("data")
    ap.add_argument("--val", type=int, default=80)
    ap.add_argument("--sweep", action="store_true")
    a = ap.parse_args()
    dev = torch.device("cuda")
    model = rollnet.from_state(torch.load(a.ckpt, map_location="cpu", weights_only=False)).to(dev)
    model.eval()
    files = sorted(Path(a.data).glob("p*.npz"))[-a.val:]
    pieces = [Piece(f) for f in packed(a.data, 4)[-a.val:]]
    probs = [predict(model, p, dev) for p in pieces]
    grid = [(rollnet.ON_PEAK, rollnet.SPLIT_PEAK, rollnet.OCC)]
    if a.sweep:
        grid = list(itertools.product([0.3, 0.4, 0.5], [0.5, 0.6, 0.7, 0.8], [0.4, 0.5, 0.6]))
    rows = []
    for on_peak, split, occ in grid:
        rollnet.ON_PEAK, rollnet.SPLIT_PEAK, rollnet.OCC = on_peak, split, occ
        tot = {}
        for p, pr in zip(pieces, probs):
            c = categorise([tuple(r) for r in p.notes], rollnet.decode(pr, DT_OUT))
            for k, v in c.items():
                tot[k] = tot.get(k, 0) + v
        n_est = tot["tp"] + tot["fp_inside"] + tot["fp_bleed"] + tot["fp_other"]
        n_ref = tot["tp"] + tot["fn_restrike"] + tot["fn_other"]
        P, R = tot["tp"] / max(1, n_est), tot["tp"] / max(1, n_ref)
        rows.append({"on_peak": on_peak, "split": split, "occ": occ, "f1": round(2 * P * R / max(1e-9, P + R), 4), "p": round(P, 4), "r": round(R, 4), **tot})
    rows.sort(key=lambda r: -r["f1"])
    for r in rows[:8]:
        print(json.dumps(r))
    styles = {}
    rollnet.ON_PEAK, rollnet.SPLIT_PEAK, rollnet.OCC = rows[0]["on_peak"], rows[0]["split"], rows[0]["occ"]
    for f, p, pr in zip(files, pieces, probs):
        meta = json.loads(str(np.load(f)["meta"]))
        f1, P, R = rollnet.note_f1([tuple(r) for r in p.notes], rollnet.decode(pr, DT_OUT))
        styles[f.stem] = {"f1": round(f1, 3), "p": round(P, 3), "r": round(R, 3), "bg": meta["style"]["bg"], "alpha": round(meta["style"]["alpha"], 2),
                          "lit": meta["style"]["lit"], "glow": round(meta["style"]["glow"], 2), "coarse": meta["style"]["coarse"], "scheme": meta["style"]["scheme"]}
    worst = sorted(styles.items(), key=lambda kv: kv[1]["f1"])[:10]
    for k, v in worst:
        print(k, json.dumps(v))


if __name__ == "__main__":
    main()
