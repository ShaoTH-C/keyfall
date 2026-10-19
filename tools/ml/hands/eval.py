import argparse
import json
import sys
import time
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from features import baseline, features, group_ids, sort_order, time_unit  # noqa: E402


def classes(pitch, onset, hand):
    order = sort_order(pitch, onset)
    p = pitch[order].astype(np.int64)
    on = onset[order].astype(np.float64)
    h = hand[order].astype(np.int64)
    n = len(p)
    gid = group_ids(on, 0.0)
    starts = np.flatnonzero(np.diff(gid, prepend=-1))
    u = time_unit(on[starts])
    near = np.zeros(n, bool)
    cross = np.zeros(n, bool)
    alt = np.zeros(n, bool)
    last_hand = {}
    last_time = {}
    lo = 0
    for i in range(n):
        while on[i] - on[lo] > u:
            lo += 1
        j = lo
        while j < n and on[j] - on[i] <= u:
            if h[j] != h[i]:
                d = p[j] - p[i]
                if abs(d) <= 12:
                    near[i] = True
                if (h[i] == 1 and d >= 0) or (h[i] == 0 and d <= 0):
                    cross[i] = True
            j += 1
        k = int(p[i])
        if k in last_hand and on[i] - last_time[k] <= 2 * u and last_hand[k] != h[i]:
            alt[i] = True
        last_hand[k] = h[i]
        last_time[k] = on[i]
    out = np.zeros((3, n), bool)
    out[0, order], out[1, order], out[2, order] = near, cross, alt
    return out


class TorchModel:
    def __init__(self, ckpt):
        import torch
        from model import from_state
        self.torch = torch
        self.dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
        self.m = from_state(torch.load(ckpt, map_location="cpu", weights_only=False)).to(self.dev).eval()

    def __call__(self, p, x):
        with self.torch.no_grad():
            y = self.m(self.torch.from_numpy(p)[None].to(self.dev), self.torch.from_numpy(x)[None].to(self.dev))
        return y[0].float().cpu().numpy()


class OnnxModel:
    def __init__(self, path):
        import onnxruntime as ort
        self.s = ort.InferenceSession(path, providers=["CPUExecutionProvider"])

    def __call__(self, p, x):
        return self.s.run(None, {"pitch": p[None], "feat": x[None]})[0][0]


def predict(model, pitch, onset, dur, tol):
    order, p, x = features(pitch, onset, dur, tol=tol)
    logit = model(p, x)
    out = np.empty(len(pitch), np.float32)
    out[order] = 1 / (1 + np.exp(-logit))
    return out


def summarize(rows, systems):
    def acc(pred, truth, mask=None):
        if mask is not None:
            pred, truth = pred[mask], truth[mask]
        return (float(((pred >= 0.5) == (truth == 1)).mean()) if len(truth) else float("nan")), int(len(truth))
    out = {}
    for which in systems:
        if rows[0].get(which) is None:
            continue
        preds = np.concatenate([r[which] for r in rows])
        truth = np.concatenate([r["truth"] for r in rows])
        per_piece = np.array([acc(r[which], r["truth"])[0] for r in rows])
        res = {"notes": acc(preds, truth)[0], "piece_mean": float(per_piece.mean()), "piece_median": float(np.median(per_piece)),
               "piece_ge95": float((per_piece >= 0.95).mean()), "piece_ge99": float((per_piece >= 0.99).mean()), "worst": float(per_piece.min())}
        masks = np.concatenate([r["masks"] for r in rows], axis=1)
        for k, name in enumerate(("near", "cross", "alt")):
            a, n = acc(preds, truth, masks[k])
            res[name] = a
            res[name + "_n"] = n
        out[which] = res
    out["pieces"] = len(rows)
    out["notes_total"] = int(sum(len(r["truth"]) for r in rows))
    return out


def beat_ticks(stem):
    if not stem.startswith("hands") or stem.endswith("-perf"):
        return {}
    man = Path(__file__).resolve().parents[3] / "tests" / "media" / "hands" / "pieces.json"
    if not man.exists():
        return {}
    out = {}
    for p in json.loads(man.read_text(encoding="utf8"))["pieces"]:
        num, den = p.get("timeSignature", [4, 4])
        out[p["id"]] = 1.5 * 960 if den == 8 and num % 3 == 0 and num >= 6 else 960 * 4 / den
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sets", required=True)
    ap.add_argument("--ckpt")
    ap.add_argument("--onnx")
    ap.add_argument("--json")
    ap.add_argument("--worst", type=int, default=0, help="list the N worst pieces per set")
    ap.add_argument("--export-json", help="directory: write <set>.json (pieces) and <set>.prob.json (model P(right)) for heuristic.ts")
    ap.add_argument("--pred", action="append", default=[], help="name=FILE: P(right) per piece from heuristic.ts, scored as another system; FILE may use {set}")
    a = ap.parse_args()
    model = TorchModel(a.ckpt) if a.ckpt else OnnxModel(a.onnx) if a.onnx else None
    systems = ["base", "model"] + [p.split("=", 1)[0] for p in a.pred]
    report = {}
    for spec in a.sets.split(","):
        path, _, tol = spec.partition(":")
        tol = float(tol) if tol else 0.0
        z = np.load(path, allow_pickle=False)
        off, pitch_all, onset_all, dur_all, hand_all, names = z["off"], z["pitch"], z["onset"], z["dur"], z["hand"], z["name"]
        stem = Path(path).stem
        key = stem + (f":{tol}" if tol else "")
        preds = {}
        for spec_p in a.pred:
            name, _, file = spec_p.partition("=")
            file = file.replace("{set}", stem)
            preds[name] = json.loads(Path(file).read_text()) if Path(file).exists() else None
        beats = beat_ticks(stem)
        rows = []
        t0 = time.time()
        for i in range(len(off) - 1):
            s, e = off[i], off[i + 1]
            pitch, onset, dur, hand = pitch_all[s:e], onset_all[s:e], dur_all[s:e], hand_all[s:e]
            row = {"name": str(names[i]), "truth": hand.astype(np.int64), "base": baseline(pitch, onset),
                   "model": predict(model, pitch, onset, dur, tol) if model else None, "masks": classes(pitch, onset, hand),
                   "pitch": pitch, "onset": onset, "dur": dur, "beat": beats.get(str(names[i]), 1.0)}
            for name, table in preds.items():
                row[name] = np.array(table[row["name"]], np.float32) if table and row["name"] in table else None
            rows.append(row)
        report[key] = summarize(rows, systems)
        report[key]["seconds"] = round(time.time() - t0, 1)
        if a.worst and model:
            per = sorted(rows, key=lambda r: float(((r["model"] >= 0.5) == (r["truth"] == 1)).mean()))[: a.worst]
            report[key]["worst_pieces"] = [(r["name"], round(float(((r["model"] >= 0.5) == (r["truth"] == 1)).mean()), 4), len(r["truth"])) for r in per]
        if a.export_json:
            d = Path(a.export_json)
            d.mkdir(parents=True, exist_ok=True)
            (d / f"{stem}.json").write_text(json.dumps({"pieces": [{"name": r["name"], "pitch": r["pitch"].tolist(), "onset": r["onset"].tolist(), "dur": r["dur"].tolist(),
                                                                     "hand": r["truth"].tolist(), "beat": r["beat"]} for r in rows]}))
            if model:
                (d / f"{stem}.prob.json").write_text(json.dumps({r["name"]: np.round(r["model"], 5).tolist() for r in rows}))
    for key, r in report.items():
        print(f"\n{key}: {r['pieces']} pieces, {r['notes_total']} notes")
        print(f"{'':8}{'notes':>8}{'piece':>8}{'>=.95':>8}{'>=.99':>8}{'worst':>8}{'near':>8}{'cross':>8}{'alt':>8}")
        for which in systems:
            if which in r:
                x = r[which]
                print(f"{which:8}{x['notes']:8.4f}{x['piece_mean']:8.4f}{x['piece_ge95']:8.3f}{x['piece_ge99']:8.3f}{x['worst']:8.3f}{x['near']:8.4f}{x['cross']:8.4f}{x['alt']:8.4f}")
        print(f"{'support':8}{r['notes_total']:8d}{'':32}{r['base']['near_n']:8d}{r['base']['cross_n']:8d}{r['base']['alt_n']:8d}")
        for w in r.get("worst_pieces", []):
            print("   worst", w)
    if a.json:
        Path(a.json).write_text(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
