import argparse
import json
import math
import time
from collections import OrderedDict
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from rollnet import OUT_STRIDE, R, RollNet, decode, note_f1, params, piece_stats, targets_out
from synth_roll import resample10

K_PAD = 88
DT_OUT = OUT_STRIDE / R
LAB_SCALE = torch.tensor([1.0, 3.0, 3.0])
# time axis first, so a crop is one read
PACKED = [("lab", np.float16, lambda T, To, K: (T, K, 3)), ("key", np.float16, lambda T, To, K: (T, K, 3)),
          ("obs", np.float16, lambda T, To, K: (T, K)), ("y", np.uint8, lambda T, To, K: (To, 3, K))]


def pack_piece(args):
    src, dst = args
    z = np.load(src)
    lab, obs, key = resample10(z["lab"].astype(np.float32), z["observed"].astype(np.float32), z["key_lab"].astype(np.float32), float(z["dt"]))
    T, K = lab.shape[:2]
    To = (T + OUT_STRIDE - 1) // OUT_STRIDE
    bg, bk = piece_stats(lab, obs, key)
    notes = z["notes"]
    y = (targets_out(notes, 0.0, To, K, DT_OUT) * 255).round().astype(np.uint8).transpose(1, 0, 2)
    arrays = {"lab": lab.astype(np.float16), "key": key.astype(np.float16), "obs": obs.astype(np.float16), "y": np.ascontiguousarray(y)}
    head = {"T": T, "K": K, "To": To, "bg": bg.tolist(), "bk": bk.tolist(), "black": z["black"].astype(int).tolist(),
            "occluded": z["occluded"].astype(int).tolist(), "notes": notes.tolist()}
    hb = json.dumps(head).encode()
    tmp = Path(str(dst) + ".tmp")
    with open(tmp, "wb") as f:
        f.write(len(hb).to_bytes(4, "little") + hb)
        for name, dtype, _ in PACKED:
            f.write(arrays[name].astype(dtype).tobytes())
    tmp.replace(dst)
    return str(dst)


def packed(data_dir, workers):
    src = sorted(Path(data_dir).glob("p*.npz"))
    cache = Path(str(Path(data_dir)) + ".cache10")
    cache.mkdir(exist_ok=True)
    out = [cache / (f.stem + ".bin") for f in src]
    todo = [(s, d) for s, d in zip(src, out) if not d.exists() or d.stat().st_mtime < s.stat().st_mtime]
    if todo:
        with ProcessPoolExecutor(workers) as ex:
            list(ex.map(pack_piece, todo, chunksize=4))
    return out


class Files:
    def __init__(self, size=256):
        self.size = size
        self.open = OrderedDict()

    def get(self, path):
        f = self.open.pop(path, None)
        if f is None:
            f = open(path, "rb")
            if len(self.open) >= self.size:
                self.open.popitem(last=False)[1].close()
        self.open[path] = f
        return f


FILES = Files()


class Piece:
    def __init__(self, path):
        self.path = path
        with open(path, "rb") as f:
            n = int.from_bytes(f.read(4), "little")
            h = json.loads(f.read(n))
        self.T, self.K, self.To = h["T"], h["K"], h["To"]
        self.bg = np.array(h["bg"], np.float32)
        self.bk = np.array(h["bk"], np.float32)
        self.black = np.array(h["black"], np.float32)
        self.occluded = np.array(h["occluded"], np.float32)
        self.notes = np.array(h["notes"], np.float64).reshape(-1, 3)
        self.where = {}
        off = 4 + n
        for name, dtype, shape in PACKED:
            s = shape(self.T, self.To, self.K)
            row = int(np.prod(s[1:])) * np.dtype(dtype).itemsize
            self.where[name] = (off, row, dtype, s)
            off += row * s[0]

    def rows(self, name, a, e):
        off, row, dtype, s = self.where[name]
        f = FILES.get(self.path)
        f.seek(off + a * row)
        return np.frombuffer(f.read((e - a) * row), dtype).reshape((e - a,) + tuple(s[1:]))


def features_t(lab, obs, key, black, occl, bg, bk):
    # rollnet.features on a batch
    S = LAB_SCALE.to(lab.device)
    o = (obs > 0) & torch.isfinite(lab[..., 0])
    kv = torch.isfinite(key[..., 0])
    of = o.float()[..., None]
    kf = kv.float()[..., None]
    lab0 = torch.where(o[..., None], lab, torch.zeros_like(lab))
    key0 = torch.where(kv[..., None], key, torch.zeros_like(key))
    N, T, K, _ = lab.shape
    x = torch.cat([
        (lab0 - bg[:, None]) * S * of,
        (key0 - bk[:, None]) * S * kf,
        (obs.clamp(0, 1) * o)[..., None],
        kf,
        (lab0[..., :1] - 0.5) * of,
        lab0[..., 1:3] * 3.0 * of,
        black[:, None, :, None].expand(N, T, K, 1),
        occl[:, None, :, None].expand(N, T, K, 1),
    ], -1)
    return x.permute(0, 3, 1, 2).contiguous()


def batch(pieces, weights, n, crop, rng):
    lab = np.full((n, crop, K_PAD, 3), np.nan, np.float16)
    key = np.full((n, crop, K_PAD, 3), np.nan, np.float16)
    obs = np.zeros((n, crop, K_PAD), np.float16)
    black = np.zeros((n, K_PAD), np.float32)
    occl = np.zeros((n, K_PAD), np.float32)
    bg = np.zeros((n, K_PAD, 3), np.float32)
    bk = np.zeros((n, K_PAD, 3), np.float32)
    co = crop // OUT_STRIDE
    y = np.zeros((n, 3, co, K_PAD), np.uint8)
    mask = np.zeros((n, K_PAD), np.float32)
    for b, i in enumerate(rng.choice(len(pieces), n, p=weights)):
        p = pieces[i]
        s = int(rng.integers(-crop // 4, max(1, p.T - crop // 2))) // OUT_STRIDE * OUT_STRIDE
        a, e = max(0, s), min(p.T, s + crop)
        K = p.K
        lab[b, a - s:e - s, :K] = p.rows("lab", a, e)
        key[b, a - s:e - s, :K] = p.rows("key", a, e)
        obs[b, a - s:e - s, :K] = p.rows("obs", a, e)
        black[b, :K] = p.black
        occl[b, :K] = p.occluded
        bg[b, :K] = p.bg
        bk[b, :K] = p.bk
        oa, oe = a // OUT_STRIDE, min(p.To, e // OUT_STRIDE)
        y[b, :, oa - s // OUT_STRIDE:oe - s // OUT_STRIDE, :K] = p.rows("y", oa, oe).transpose(1, 0, 2)
        mask[b, :K] = 1
        if rng.random() < 0.5:
            for arr in (lab, key, obs):
                arr[b, :, :K] = arr[b, :, :K][:, ::-1]
            for arr in (black, occl, bg, bk):
                arr[b, :K] = arr[b, :K][::-1]
            y[b, :, :, :K] = y[b, :, :, :K][:, :, ::-1]
    return lab, key, obs, black, occl, bg, bk, y, mask


def to_dev(arrs, dev):
    return [torch.from_numpy(np.ascontiguousarray(a)).to(dev, non_blocking=True).float() for a in arrs]


def loss_fn(logits, y, mask, pos_w):
    m = mask[:, None, :]
    tot = m.sum() * logits.shape[2]
    occ_l, on_l, off_l = logits[:, 0], logits[:, 1], logits[:, 2]
    occ_y, on_y, off_y = y[:, 0], y[:, 1], y[:, 2]
    bce = (F.binary_cross_entropy_with_logits(occ_l, occ_y, reduction="none") * m).sum() / tot
    p = torch.sigmoid(occ_l) * m
    dice = 1 - (2 * (p * occ_y).sum() + 1) / (p.sum() + (occ_y * m).sum() + 1)
    w_on = 1 + (pos_w - 1) * on_y
    w_off = 1 + (pos_w - 1) * off_y
    on = (F.binary_cross_entropy_with_logits(on_l, on_y, reduction="none") * w_on * m).sum() / tot
    off = (F.binary_cross_entropy_with_logits(off_l, off_y, reduction="none") * w_off * m).sum() / tot
    return bce + dice + on + off, {"bce": bce.item(), "dice": dice.item(), "on": on.item(), "off": off.item()}


@torch.no_grad()
def validate(model, pieces, dev, limit=None):
    model.eval()
    f1s, ps, rs = [], [], []
    hit = ref = est = 0
    for p in pieces[:limit]:
        T8 = (p.T + 7) // 8 * 8
        K4 = (p.K + 3) // 4 * 4
        lab = np.full((1, T8, K4, 3), np.nan, np.float32)
        key = np.full((1, T8, K4, 3), np.nan, np.float32)
        obs = np.zeros((1, T8, K4), np.float32)
        lab[0, :p.T, :p.K] = p.rows("lab", 0, p.T)
        key[0, :p.T, :p.K] = p.rows("key", 0, p.T)
        obs[0, :p.T, :p.K] = p.rows("obs", 0, p.T)
        black = np.zeros((1, K4), np.float32)
        occl = np.zeros((1, K4), np.float32)
        bg = np.zeros((1, K4, 3), np.float32)
        bk = np.zeros((1, K4, 3), np.float32)
        black[0, :p.K] = p.black
        occl[0, :p.K] = p.occluded
        bg[0, :p.K] = p.bg
        bk[0, :p.K] = p.bk
        t = to_dev([lab, obs, key, black, occl, bg, bk], dev)
        x = features_t(t[0], t[1], t[2], t[3], t[4], t[5], t[6])
        with torch.autocast("cuda", dtype=torch.bfloat16):
            prob = torch.sigmoid(model(x).float())[0, :, :, :p.K].cpu().numpy()
        notes = decode(prob, DT_OUT)
        truth = [tuple(r) for r in p.notes]
        f, pr, rc = note_f1(truth, notes)
        f1s.append(f)
        hit += round(rc * len(truth))
        ref += len(truth)
        est += len(notes)
    model.train()
    P = hit / max(1, est)
    Rr = hit / max(1, ref)
    return {"f1": 2 * P * Rr / max(1e-9, P + Rr), "p": P, "r": Rr, "min_f1": float(np.min(f1s)), "pieces": len(f1s)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("data")
    ap.add_argument("out")
    ap.add_argument("--steps", type=int, default=8000)
    ap.add_argument("--batch", type=int, default=16)
    ap.add_argument("--crop", type=int, default=768)
    ap.add_argument("--val", type=int, default=80)
    ap.add_argument("--lr", type=float, default=2e-3)
    ap.add_argument("--width", default="16,32,64")
    ap.add_argument("--every", type=int, default=1000)
    ap.add_argument("--seed", type=int, default=0)
    ap.add_argument("--pos-weight", type=float, default=5.0, help="onset/offset positives vs negatives")
    ap.add_argument("--mix", default="", help="per-directory sampling weights")
    ap.add_argument("--init", default="", help="start from this checkpoint")
    ap.add_argument("--warm", type=int, default=300)
    ap.add_argument("--workers", type=int, default=4, help="processes that build the 10 ms pack files")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    dev = torch.device("cuda")
    torch.cuda.set_per_process_memory_fraction(0.45)
    torch.backends.cudnn.benchmark = True
    dirs = a.data.split(",")
    mix = [float(v) for v in a.mix.split(",")] if a.mix else [1.0] * len(dirs)
    t0 = time.time()
    first = [Piece(f) for f in packed(dirs[0], a.workers)]
    train, val = first[:-a.val], first[-a.val:]
    w = [p.T * mix[0] for p in train]
    for d, m in zip(dirs[1:], mix[1:]):
        more = [Piece(f) for f in packed(d, a.workers)]
        train += more
        w += [p.T * m for p in more]
    w = np.array(w, float)
    w /= w.sum()
    print(json.dumps({"train": len(train), "val": len(val), "load_s": round(time.time() - t0, 1),
                      "train_bins": int(sum(p.T for p in train)), "train_notes": int(sum(len(p.notes) for p in train))}), flush=True)
    width = tuple(int(v) for v in a.width.split(","))
    arch = {"deep": 3, "up": "bilinear"}
    model = RollNet(width, **arch).to(dev)
    if a.init:
        init = torch.load(a.init, map_location="cpu", weights_only=False)
        width, arch = tuple(init["width"]), init.get("arch", {"deep": 2, "up": "nearest"})
        model = RollNet(width, **arch).to(dev)
        model.load_state_dict(init["model"])
    opt = torch.optim.AdamW(model.parameters(), lr=a.lr, weight_decay=1e-4)
    warm = a.warm
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: min(1, (s + 1) / warm) * 0.5 * (1 + math.cos(math.pi * min(1, s / a.steps))))
    rng = np.random.default_rng(a.seed)
    log = open(out / "log.jsonl", "a", encoding="utf-8")
    best = -1.0
    tl = time.time()
    run = {}
    for step in range(1, a.steps + 1):
        lab, key, obs, black, occl, bg, bk, y, mask = batch(train, w, a.batch, a.crop, rng)
        t = to_dev([lab, obs, key, black, occl, bg, bk, y, mask], dev)
        x = features_t(t[0], t[1], t[2], t[3], t[4], t[5], t[6])
        yt = t[7] / 255.0
        with torch.autocast("cuda", dtype=torch.bfloat16):
            logits = model(x)
        loss, parts = loss_fn(logits.float(), yt, t[8], a.pos_weight)
        opt.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        opt.step()
        sched.step()
        for k, v in parts.items():
            run[k] = run.get(k, 0) + v
        if step % 100 == 0:
            row = {"step": step, "lr": sched.get_last_lr()[0], "s_per_100": round(time.time() - tl, 2), **{k: round(v / 100, 4) for k, v in run.items()}}
            run = {}
            tl = time.time()
            print(json.dumps(row), flush=True)
            log.write(json.dumps(row) + "\n")
        if step % a.every == 0 or step == a.steps:
            v = validate(model, val, dev, limit=None if step == a.steps else 40)
            v["step"] = step
            v["vram_peak_mb"] = round(torch.cuda.max_memory_allocated() / 2 ** 20)
            print(json.dumps({"val": v}), flush=True)
            log.write(json.dumps({"val": v}) + "\n")
            log.flush()
            state = {"model": model.state_dict(), "width": list(width), "arch": arch, "step": step, "val": v, "params": params(model),
                     "pos_weight": a.pos_weight, "data": str(a.data)}
            torch.save(state, out / "last.pt")
            if v["f1"] > best:
                best = v["f1"]
                torch.save(state, out / "best.pt")
    print(json.dumps({"done": True, "best_f1": best, "minutes": round((time.time() - t0) / 60, 1)}), flush=True)


if __name__ == "__main__":
    main()
