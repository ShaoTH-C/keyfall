import argparse
import hashlib
import json
import math
import sys
import threading
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from queue import Queue

import numpy as np
import torch
import torch.nn.functional as F_

sys.path.insert(0, str(Path(__file__).parent))
from features import BLACK, F, features, time_unit, group_ids, sort_order  # noqa: E402
from model import HandNet, params  # noqa: E402

PACKS = Path(__file__).resolve().parents[3] / "_scratch" / "hand-split-ml" / "packs"
ASAP_COMPOSERS = {"bach", "balakirev", "beethoven", "brahms", "chopin", "debussy", "glinka", "haydn", "liszt", "mozart", "prokofiev",
                  "rachmaninoff", "rachmaninov", "ravel", "schubert", "schumann", "scriabin"}
NEVER_VAL = {"unknown", "trad", "anon"}


def split_key(key, pct):
    if key in NEVER_VAL or key in ASAP_COMPOSERS or key.startswith("corpus"):
        return "train"
    h = int(hashlib.md5(key.encode()).hexdigest()[:8], 16) % 100
    return "val" if h < pct else "train"


def load_sets(paths):
    pieces = []
    for path in paths:
        z = np.load(path, allow_pickle=False)
        # every z[key] reads the whole array from the zip again
        off, pitch, onset, dur, hand, names, comps = z["off"], z["pitch"], z["onset"], z["dur"], z["hand"], z["name"], z["composer"]
        for i in range(len(off) - 1):
            s, e = off[i], off[i + 1]
            pieces.append({"pitch": pitch[s:e], "onset": onset[s:e], "dur": dur[s:e], "hand": hand[s:e],
                           "name": str(names[i]), "composer": str(comps[i]), "set": Path(path).stem})
    return pieces


def featurize(args):
    pitch, onset, dur, hand, mode, seed = args
    onset = onset.astype(np.float64)
    tol = 0.0
    if mode != "plain":
        rng = np.random.default_rng(seed)
        order = sort_order(pitch, onset)
        gid = group_ids(onset[order], 0.0)
        starts = np.flatnonzero(np.diff(gid, prepend=-1))
        u = time_unit(onset[order][starts])
        onset = onset + rng.normal(0, 0.04 * u, len(onset))
        if mode == "tol":
            tol = 0.08 * u
    order, p, x = features(pitch, onset, dur, tol=tol)
    return p.astype(np.int16), x.astype(np.float16), hand[order].astype(np.int8)


def pack(pieces, tag, workers, augment, seed):
    key = hashlib.md5((tag + "|" + str(F) + "|" + str(augment) + "|" + str(seed) + "|" + "|".join(p["name"] + str(len(p["pitch"])) for p in pieces)).encode()).hexdigest()[:12]
    d = PACKS / key
    if (d / "meta.json").exists():
        meta = json.loads((d / "meta.json").read_text())
        return {"feat": np.load(d / "feat.npy", mmap_mode="r"), "pitch": np.load(d / "pitch.npy"), "hand": np.load(d / "hand.npy"),
                "off": np.load(d / "off.npy"), "meta": meta}
    d.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(seed)
    jobs = []
    for i, p in enumerate(pieces):
        jobs.append((i, "plain"))
        if augment:
            r = rng.random()
            if r < 0.3:
                jobs.append((i, "jitter"))
            elif r < 0.4:
                jobs.append((i, "tol"))
    total = sum(len(pieces[i]["pitch"]) for i, _ in jobs)
    feat = np.lib.format.open_memmap(d / "feat.npy", mode="w+", dtype=np.float16, shape=(total, F))
    pitch = np.zeros(total, np.int16)
    hand = np.zeros(total, np.int8)
    off = np.zeros(len(jobs) + 1, np.int64)
    t0 = time.time()
    with ProcessPoolExecutor(workers) as ex:
        args = [(pieces[i]["pitch"], pieces[i]["onset"], pieces[i]["dur"], pieces[i]["hand"], mode, seed * 100003 + k) for k, (i, mode) in enumerate(jobs)]
        for k, (p, x, h) in enumerate(ex.map(featurize, args, chunksize=8)):
            n = len(p)
            off[k + 1] = off[k] + n
            feat[off[k]:off[k + 1]] = x
            pitch[off[k]:off[k + 1]] = p
            hand[off[k]:off[k + 1]] = h
    feat.flush()
    np.save(d / "pitch.npy", pitch)
    np.save(d / "hand.npy", hand)
    np.save(d / "off.npy", off)
    meta = {"pieces": len(pieces), "sequences": len(jobs), "notes": int(total), "modes": {m: sum(1 for _, mm in jobs if mm == m) for m in ("plain", "jitter", "tol")},
            "seconds": round(time.time() - t0, 1)}
    (d / "meta.json").write_text(json.dumps(meta))
    return {"feat": np.load(d / "feat.npy", mmap_mode="r"), "pitch": pitch, "hand": hand, "off": off, "meta": meta}


def dump_val(val, path):
    off = np.zeros(len(val) + 1, np.int64)
    for i, p in enumerate(val):
        off[i + 1] = off[i] + len(p["pitch"])
    cat = lambda k, dt: np.concatenate([p[k] for p in val]).astype(dt) if val else np.zeros(0, dt)
    np.savez(path, pitch=cat("pitch", np.int16), onset=cat("onset", np.float32), dur=cat("dur", np.float32), hand=cat("hand", np.int8), off=off,
             name=np.array([p["name"] for p in val]), composer=np.array([p["composer"] for p in val]), meta=json.dumps({"source": "held-out composers"}))


def transpose(pitch, feat, shift):
    p = np.clip(pitch.astype(np.int64) + shift, 0, 127)
    feat[:, 0] = (p - 60) / 24
    feat[:, 1] = BLACK[p % 12]
    return p


MIN_SEQ = 96


class Batches:
    # equal-length crops, packed sequences cost 200 ms a step instead of 15

    def __init__(self, pk, batch, crop, seed):
        self.pk = pk
        self.batch = batch
        self.crop = crop
        self.rng = np.random.default_rng(seed)
        lens = np.diff(pk["off"]).astype(np.float64)
        lens[lens < MIN_SEQ] = 0
        self.w = lens / lens.sum()
        self.q = Queue(maxsize=6)
        self.t = threading.Thread(target=self.loop, daemon=True)
        self.t.start()

    def one(self):
        pk = self.pk
        idx = self.rng.choice(len(self.w), self.batch, p=self.w)
        B = self.batch
        L = int(min(self.crop, min(pk["off"][k + 1] - pk["off"][k] for k in idx)))
        pitch = np.zeros((B, L), np.int64)
        feat = np.zeros((B, L, F), np.float32)
        hand = np.zeros((B, L), np.float32)
        for b, k in enumerate(idx):
            s, e = pk["off"][k], pk["off"][k + 1]
            s = s + self.rng.integers(0, e - s - L + 1)
            x = pk["feat"][s:s + L].astype(np.float32)
            shift = int(self.rng.integers(-6, 7))
            pitch[b] = transpose(pk["pitch"][s:s + L], x, shift)
            feat[b] = x
            hand[b] = pk["hand"][s:s + L]
        return torch.from_numpy(pitch), torch.from_numpy(feat), torch.from_numpy(hand)

    def loop(self):
        while True:
            self.q.put(self.one())

    def get(self):
        return self.q.get()


def evaluate(m, pk, dev):
    m.eval()
    off = pk["off"]
    correct = 0
    total = 0
    per_piece = []
    with torch.no_grad():
        for k in range(len(off) - 1):
            s, e = off[k], off[k + 1]
            pitch = torch.from_numpy(pk["pitch"][s:e].astype(np.int64))[None].to(dev)
            feat = torch.from_numpy(pk["feat"][s:e].astype(np.float32))[None].to(dev)
            pred = m(pitch, feat)[0].cpu().numpy() > 0
            c = int((pred == (pk["hand"][s:e] == 1)).sum())
            correct += c
            total += e - s
            per_piece.append(c / (e - s))
    m.train()
    return {"acc": correct / max(int(total), 1), "piece_mean": float(np.mean(per_piece)), "piece_ge99": float(np.mean(np.array(per_piece) >= 0.99)), "notes": int(total)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("sets")
    ap.add_argument("out")
    ap.add_argument("--steps", type=int, default=8000)
    ap.add_argument("--batch", type=int, default=64)
    ap.add_argument("--crop", type=int, default=768)
    ap.add_argument("--lr", type=float, default=2e-3)
    ap.add_argument("--val-pct", type=int, default=8)
    ap.add_argument("--hidden", type=int, default=96)
    ap.add_argument("--layers", type=int, default=3)
    ap.add_argument("--width", type=int, default=64)
    ap.add_argument("--emb", type=int, default=16)
    ap.add_argument("--dropout", type=float, default=0.1)
    ap.add_argument("--max-pieces", type=int, default=0)
    ap.add_argument("--every", type=int, default=500)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--workers", type=int, default=8)
    ap.add_argument("--init")
    a = ap.parse_args()
    torch.manual_seed(a.seed)
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    pieces = load_sets(a.sets.split(","))
    rng = np.random.default_rng(a.seed)
    if a.max_pieces and len(pieces) > a.max_pieces:
        pieces = [pieces[i] for i in sorted(rng.choice(len(pieces), a.max_pieces, replace=False))]
    train = [p for p in pieces if split_key(p["composer"], a.val_pct) == "train"]
    val = [p for p in pieces if split_key(p["composer"], a.val_pct) == "val"]
    if not val:
        val = train[: max(1, len(train) // 10)]
        print("warning: no held-out composers, validating on training pieces", flush=True)
    val_comp = {}
    for p in val:
        val_comp[p["composer"]] = val_comp.get(p["composer"], 0) + 1
    print(json.dumps({"pieces": len(pieces), "train": len(train), "val": len(val), "train_notes": int(sum(len(p["pitch"]) for p in train)),
                      "val_notes": int(sum(len(p["pitch"]) for p in val)), "val_composers": len(val_comp),
                      "val_top": dict(sorted(val_comp.items(), key=lambda kv: -kv[1])[:25])}), flush=True)
    dump_val(val, out / "val.npz")
    if a.steps <= 0:
        return
    tag = a.sets + f"|max{a.max_pieces}|val{a.val_pct}"
    pk_train = pack(train, tag + "|train", a.workers, True, a.seed)
    pk_val = pack(val, tag + "|val", a.workers, False, a.seed)
    print(json.dumps({"train_pack": pk_train["meta"], "val_pack": pk_val["meta"]}), flush=True)

    dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    if dev.type == "cuda":
        torch.cuda.set_per_process_memory_fraction(0.45)
    m = HandNet(emb=a.emb, width=a.width, hidden=a.hidden, layers=a.layers, dropout=a.dropout).to(dev)
    if a.init:
        m.load_state_dict(torch.load(a.init, map_location=dev, weights_only=False)["model"])
    print(json.dumps({"params": params(m), "cfg": m.cfg, "device": str(dev)}), flush=True)
    opt = torch.optim.AdamW(m.parameters(), lr=a.lr, weight_decay=0.01)
    warm = min(200, a.steps // 10)
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1.0, (s + 1) / warm) * 0.5 * (1 + math.cos(math.pi * min(1.0, s / a.steps))))
    batches = Batches(pk_train, a.batch, a.crop, a.seed)
    log = open(out / "log.jsonl", "a")
    best = -1.0
    t0 = time.time()
    run_loss = 0.0
    run_acc = 0.0
    seen = 0
    for step in range(1, a.steps + 1):
        pitch, feat, hand = batches.get()
        pitch, feat, hand = pitch.to(dev), feat.to(dev), hand.to(dev)
        logit = m(pitch, feat)
        loss = F_.binary_cross_entropy_with_logits(logit, hand)
        opt.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(m.parameters(), 1.0)
        opt.step()
        sched.step()
        run_loss += loss.item()
        run_acc += ((logit > 0) == (hand > 0.5)).float().mean().item()
        seen += 1
        if step % 100 == 0:
            rec = {"step": step, "loss": run_loss / seen, "acc": run_acc / seen, "lr": sched.get_last_lr()[0], "s": round(time.time() - t0)}
            print(json.dumps(rec), flush=True)
            log.write(json.dumps(rec) + "\n")
            run_loss = run_acc = 0.0
            seen = 0
        if step % a.every == 0 or step == a.steps:
            v = evaluate(m, pk_val, dev)
            rec = {"step": step, "val": v, "s": round(time.time() - t0), "vram_mb": round(torch.cuda.max_memory_allocated() / 2 ** 20) if dev.type == "cuda" else 0}
            print(json.dumps(rec), flush=True)
            log.write(json.dumps(rec) + "\n")
            log.flush()
            state = {"model": m.state_dict(), "cfg": m.cfg, "step": step, "val": v, "args": vars(a)}
            torch.save(state, out / "last.pt")
            if v["acc"] > best:
                best = v["acc"]
                torch.save(state, out / "best.pt")
    print(json.dumps({"best_val_acc": best, "minutes": round((time.time() - t0) / 60, 1)}), flush=True)


if __name__ == "__main__":
    main()
