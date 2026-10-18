# features mirror src/core/vision/ml/features.ts, the decoder is a cut-down mask-notes.ts
import math

import numpy as np
import torch
import torch.nn.functional as F
from torch import nn

R = 100.0  # input bins per second
OUT_STRIDE = 2
C_IN = 13
MEDIAN_SAMPLES = 4096
LAB_SCALE = np.array([1.0, 3.0, 3.0], np.float32)
SIGMA_OUT = 1.0


def median_step(T):
    return max(1, T // MEDIAN_SAMPLES)


def key_medians(x, valid):
    T, K, C = x.shape
    step = median_step(T)
    xs = x[::step]
    vs = valid[::step]
    out = np.zeros((K, C), np.float32)
    for k in range(K):
        v = xs[vs[:, k], k].astype(np.float32)
        if len(v):
            out[k] = np.sort(v, 0)[(len(v) - 1) // 2]
    return out


def piece_stats(lab, observed, key_lab):
    o = (observed > 0) & np.isfinite(lab[..., 0])
    kv = np.isfinite(key_lab[..., 0])
    return key_medians(lab, o), key_medians(key_lab, kv)


def features(lab, observed, key_lab, black, occluded, bg, bk):
    # lab and key_lab (T, K, 3), observed (T, K) -> (C_IN, T, K)
    T, K, _ = lab.shape
    o = (observed > 0) & np.isfinite(lab[..., 0])
    kv = np.isfinite(key_lab[..., 0])
    lab0 = np.where(o[..., None], lab, 0).astype(np.float32)
    key0 = np.where(kv[..., None], key_lab, 0).astype(np.float32)
    of = o.astype(np.float32)[..., None]
    kf = kv.astype(np.float32)[..., None]
    x = np.zeros((T, K, C_IN), np.float32)
    x[..., 0:3] = (lab0 - bg[None]) * LAB_SCALE * of
    x[..., 3:6] = (key0 - bk[None]) * LAB_SCALE * kf
    x[..., 6] = np.clip(observed, 0, 1) * o
    x[..., 7] = kv
    x[..., 8] = (lab0[..., 0] - 0.5) * o
    x[..., 9:11] = lab0[..., 1:3] * 3.0 * of
    x[..., 11] = black[None, :]
    x[..., 12] = occluded[None, :]
    return np.ascontiguousarray(x.transpose(2, 0, 1))


def targets_out(notes, t0, n_out, K, dt):
    y = np.zeros((3, n_out, K), np.float32)
    h = int(math.ceil(3 * SIGMA_OUT))
    for k, a, b in notes:
        k = int(k)
        ua, ub = (a - t0) / dt, (b - t0) / dt
        if ub < -h or ua > n_out + h:
            continue
        i0, i1 = max(0, int(math.floor(ua))), min(n_out, int(math.ceil(ub)))
        for i in range(i0, i1):
            y[0, i, k] = min(1.0, y[0, i, k] + max(0.0, min(i + 1, ub) - max(i, ua)))
        for ch, u in ((1, ua), (2, ub)):
            c = int(math.floor(u))
            lo, hi = max(0, c - h), min(n_out, c + h + 1)
            if lo < hi:
                i = np.arange(lo, hi)
                y[ch, lo:hi, k] = np.maximum(y[ch, lo:hi, k], np.exp(-((i + 0.5 - u) ** 2) / (2 * SIGMA_OUT ** 2)))
    return y


def cbr(cin, cout, k=3, s=1, d=1):
    kt, kk = (k, k) if isinstance(k, int) else k
    st = (s, s) if isinstance(s, int) else s
    return nn.Sequential(
        nn.Conv2d(cin, cout, (kt, kk), st, ((kt - 1) // 2 * d, (kk - 1) // 2), dilation=(d, 1), bias=False),
        nn.BatchNorm2d(cout), nn.ReLU(inplace=True))


class RollNet(nn.Module):
    # (N, C_IN, T, K) -> (N, 3, T/2, K), T a multiple of 8 and K of 4

    def __init__(self, w=(16, 32, 64), deep=3, up="bilinear"):
        super().__init__()
        a, b, c = w
        self.up = up
        self.stem = cbr(C_IN, a, (5, 3), (2, 1))
        self.e1 = cbr(a, a)
        self.d1 = cbr(a, b, 3, 2)
        self.e2 = cbr(b, b)
        self.d2 = cbr(b, c, 3, 2)
        self.e3 = nn.Sequential(*[cbr(c, c, d=2 ** (i + 1)) for i in range(deep)])
        self.r2 = nn.Conv2d(c, b, 1)
        self.u2 = cbr(b, b)
        self.r1 = nn.Conv2d(b, a, 1)
        self.u1 = cbr(a, a)
        self.head = nn.Conv2d(a, 3, 1)

    def _up(self, x):
        if self.up == "nearest":
            return F.interpolate(x, scale_factor=2.0, mode="nearest")
        return F.interpolate(x, scale_factor=2.0, mode="bilinear", align_corners=False)

    def forward(self, x):
        s0 = self.e1(self.stem(x))
        s1 = self.e2(self.d1(s0))
        y = self.e3(self.d2(s1))
        y = self.u2(self._up(self.r2(y)) + s1)
        y = self.u1(self._up(self.r1(y)) + s0)
        return self.head(y)


def from_state(state):
    arch = state.get("arch", {"deep": 2, "up": "nearest"})
    m = RollNet(tuple(state["width"]), **arch)
    m.load_state_dict(state["model"])
    return m


def params(m):
    return sum(p.numel() for p in m.parameters())


ON_PEAK = 0.35
SPLIT_PEAK = 0.5
LONE_PEAK = 0.7
OCC = 0.5
MERGE_GAP = 2
CONT_GAP = 15
RUN_BINS = 5
RUN_OCC = 0.65
MIN_BINS = 1.5


def sub_peak(y, i):
    a = max(y[i - 1], 1e-4) if i > 0 else 1e-4
    b = max(y[i], 1e-4)
    c = max(y[i + 1], 1e-4) if i + 1 < len(y) else 1e-4
    la, lb, lc = math.log(a), math.log(b), math.log(c)
    den = la - 2 * lb + lc
    d = 0.5 * (la - lc) / den if den < -1e-6 else 0.0
    return i + 0.5 + max(-0.5, min(0.5, d))


def peaks(y, thr):
    keep = []
    for i in range(len(y)):
        if y[i] < thr or (i > 0 and y[i] < y[i - 1]) or (i + 1 < len(y) and y[i] <= y[i + 1]):
            continue
        if keep and i - keep[-1] < 2:
            if y[i] > y[keep[-1]]:
                keep[-1] = i
            continue
        keep.append(i)
    return keep


def crossing(o, i, rising):
    if i <= 0 or i >= len(o):
        return float(i)
    p, q = o[i - 1], o[i]
    if abs(q - p) < 1e-6:
        return float(i)
    return i - 0.5 + max(0.0, min(1.0, (OCC - p) / (q - p)))


def decode_key(occ, on, off):
    T = len(occ)
    runs = []
    i = 0
    while i < T:
        if occ[i] > OCC:
            j = i
            while j < T and occ[j] > OCC:
                j += 1
            runs.append([i, j])
            i = j
        else:
            i += 1
    pk = peaks(on, ON_PEAK)
    merged = []
    for r in runs:
        if merged and r[0] - merged[-1][1] <= MERGE_GAP and not any(r[0] - 2 <= p <= r[0] + 2 for p in pk):
            merged[-1][1] = r[1]
        else:
            merged.append(r)
    out = []
    used = set()
    for a, b in merged:
        inside = [p for p in pk if a - 2 <= p < b]
        starts = []
        cont = None
        if inside and inside[0] <= a + 2:
            starts.append(sub_peak(on, inside[0]))
            used.add(inside[0])
            rest = inside[1:]
        else:
            rest = inside
            if out and a - out[-1][1] <= CONT_GAP:
                cont = len(out) - 1
            elif a == 0 or (b - a >= RUN_BINS and float(np.mean(occ[a:b])) >= RUN_OCC):
                starts.append(crossing(occ, a, True))
        for p in rest:
            x = sub_peak(on, p)
            if on[p] >= SPLIT_PEAK and x - (starts[-1] if starts else a) >= 2:
                starts.append(x)
                used.add(p)
        end = crossing(occ, b, False)
        offp = [p for p in peaks(off, ON_PEAK) if b - 3 <= p <= b + 2]
        if offp:
            end = sub_peak(off, max(offp, key=lambda p: off[p]))
        if cont is not None:
            out[cont] = (out[cont][0], starts[0] if starts else end)
        for s, e in zip(starts, starts[1:] + [end]):
            if e - s >= MIN_BINS or on[min(T - 1, int(s))] >= LONE_PEAK:
                out.append((s, max(e, s + 1)))
    for p in pk:
        if p in used or on[p] < LONE_PEAK:
            continue
        s = sub_peak(on, p)
        if any(a - 1 <= s <= b + 1 for a, b in out):
            continue
        offp = [q for q in peaks(off, ON_PEAK) if p < q <= p + 10]
        out.append((s, sub_peak(off, offp[0]) if offp else s + 2))
    return sorted(out)


def decode(prob, dt, t0=0.0):
    notes = []
    for k in range(prob.shape[2]):
        for s, e in decode_key(prob[0, :, k], prob[1, :, k], prob[2, :, k]):
            notes.append((k, t0 + s * dt, t0 + e * dt))
    return notes


def note_f1(ref, est, tol=0.05):
    by = {}
    for k, a, _ in est:
        by.setdefault(int(k), []).append(a)
    hit = 0
    for k, a, _ in ref:
        c = by.get(int(k))
        if not c:
            continue
        j = int(np.argmin([abs(x - a) for x in c]))
        if abs(c[j] - a) <= tol:
            hit += 1
            c.pop(j)
    p = hit / max(1, len(est))
    r = hit / max(1, len(ref))
    return 2 * p * r / max(1e-9, p + r), p, r
