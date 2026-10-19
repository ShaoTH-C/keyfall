# mirrors src/core/notation/pitch/ml/hands.ts, keep both in step
import numpy as np

F = 24
RUN = 16
BLACK = np.array([0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0], np.float32)


def sort_order(pitch, onset):
    return np.lexsort((pitch, onset))


def group_ids(onset_sorted, tol):
    n = len(onset_sorted)
    gid = np.zeros(n, np.int64)
    g = 0
    start = onset_sorted[0] if n else 0.0
    for i in range(1, n):
        if onset_sorted[i] - start > tol:
            g += 1
            start = onset_sorted[i]
        gid[i] = g
    return gid


def time_unit(group_onsets):
    d = np.diff(group_onsets)
    d = d[d > 0]
    return float(np.median(d)) if len(d) else 1.0


def running_median(p, half=RUN):
    n = len(p)
    out = np.empty(n, np.float32)
    for i in range(n):
        lo = max(0, i - half)
        hi = min(n, i + half + 1)
        out[i] = np.median(p[lo:hi])
    return out


def features(pitch, onset, dur, tol=0.0, unit=None, piece_median=None):
    order = sort_order(pitch, onset)
    p = pitch[order].astype(np.float32)
    on = onset[order].astype(np.float64)
    du = np.maximum(dur[order].astype(np.float64), 0.0)
    n = len(p)
    gid = group_ids(on, tol)
    G = int(gid[-1]) + 1 if n else 0
    gstart = np.zeros(G, np.int64)
    gcount = np.zeros(G, np.int64)
    np.add.at(gcount, gid, 1)
    gstart[1:] = np.cumsum(gcount)[:-1]
    gon = on[gstart]
    u = time_unit(gon) if unit is None else float(unit)
    pm = float(np.median(p)) if piece_median is None else float(piece_median)
    gmin = np.minimum.reduceat(p, gstart)
    gmax = np.maximum.reduceat(p, gstart)
    gmean = np.add.reduceat(p, gstart) / gcount
    gend = np.maximum.reduceat(on + du, gstart)
    x = np.zeros((n, F), np.float32)
    x[:, 0] = (p - 60) / 24
    x[:, 1] = BLACK[(p.astype(np.int64) % 12)]
    has_prev = gid > 0
    has_next = gid < G - 1
    dtp = np.where(has_prev, gon[gid] - gon[np.maximum(gid - 1, 0)], 0.0)
    dtn = np.where(has_next, gon[np.minimum(gid + 1, G - 1)] - gon[gid], 0.0)
    x[:, 2] = np.minimum(np.log1p(dtp / u), 6) / 3
    x[:, 3] = np.minimum(np.log1p(dtn / u), 6) / 3
    x[:, 4] = np.minimum(np.log1p(du / u), 6) / 3
    cnt = gcount[gid]
    rank = np.arange(n) - gstart[gid]
    x[:, 5] = np.minimum(cnt, 10) / 10
    x[:, 6] = rank / np.maximum(cnt - 1, 1)
    x[:, 7] = (cnt > 1) & (rank == 0)
    x[:, 8] = (cnt > 1) & (rank == cnt - 1)
    x[:, 9] = (p - gmean[gid]) / 12
    x[:, 10] = (gmax[gid] - gmin[gid]) / 24
    x[:, 11] = (p - running_median(p)) / 12
    x[:, 12] = (p - pm) / 12
    clip = lambda v: np.clip(v / 12, -2, 2)
    for i in range(n):
        g = gid[i]
        if g > 0:
            a, b = gstart[g - 1], gstart[g]
            seg = p[a:b]
            near = seg[np.argmin(np.abs(seg - p[i]))]
            x[i, 13] = clip(near - p[i])
            x[i, 15] = float(np.any(seg == p[i]))
            x[i, 17] = clip(gmax[g - 1] - p[i])
            x[i, 18] = clip(gmin[g - 1] - p[i])
            x[i, 23] = float(gend[g - 1] > on[i] + 1e-9)
        if g < G - 1:
            a = gstart[g + 1]
            b = gstart[g + 2] if g + 2 < G else n
            seg = p[a:b]
            near = seg[np.argmin(np.abs(seg - p[i]))]
            x[i, 14] = clip(near - p[i])
            x[i, 16] = float(np.any(seg == p[i]))
            x[i, 19] = clip(gmax[g + 1] - p[i])
            x[i, 20] = clip(gmin[g + 1] - p[i])
    x[:, 21] = has_prev
    x[:, 22] = has_next
    return order, p.astype(np.int64), x


def baseline(pitch, onset):
    order = sort_order(pitch, onset)
    p = pitch[order].astype(np.float32)
    rm = running_median(p)
    pr = np.where(p > rm, 1.0, np.where(p < rm, 0.0, 0.5)).astype(np.float32)
    out = np.empty(len(p), np.float32)
    out[order] = pr
    return out
