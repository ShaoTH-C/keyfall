# -*- coding: utf-8 -*-
# writes knots.json, the source of the constants in src/core/arrange/grades.ts
import io, json, os, csv, glob, collections, random, statistics, math
import os
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "_scratch", "grades", "data")
COMPS = ["speed", "chord", "span", "leap", "reading", "indep", "rhythm"]
rows = []
for f in glob.glob(os.path.join(root, "scores-*.csv")):
    for r in csv.DictReader(io.open(f, encoding="utf-8")):
        if r["status"] != "ok":
            continue
        try:
            x = [float(r["c_" + c]) for c in COMPS]
            notes = int(r["notes"]); secs = max(1, int(r["seconds"] or 1))
            x += [math.log(1 + notes), math.log(secs), notes / secs]
            rows.append({"composer": r["composer"], "ps": int(r["ps"]), "score": float(r["score"]), "x": x})
        except ValueError:
            pass
print("rows", len(rows))

def solve(A, b):
    n = len(A)
    M = [A[i][:] + [b[i]] for i in range(n)]
    for i in range(n):
        p = max(range(i, n), key=lambda k: abs(M[k][i]))
        M[i], M[p] = M[p], M[i]
        if abs(M[i][i]) < 1e-12:
            continue
        for k in range(n):
            if k != i:
                f = M[k][i] / M[i][i]
                for j in range(i, n + 1):
                    M[k][j] -= f * M[i][j]
    return [M[i][n] / M[i][i] if abs(M[i][i]) > 1e-12 else 0.0 for i in range(n)]

def fit_linear(train, ridge=1e-3):
    d = len(train[0]["x"]) + 1
    A = [[0.0] * d for _ in range(d)]
    b = [0.0] * d
    for r in train:
        v = r["x"] + [1.0]
        for i in range(d):
            b[i] += v[i] * r["ps"]
            for j in range(d):
                A[i][j] += v[i] * v[j]
    for i in range(d - 1):
        A[i][i] += ridge * len(train)
    return solve(A, b)

def pred_linear(w, x):
    return sum(wi * xi for wi, xi in zip(w, x + [1.0]))

def pav(pairs):
    blocks = []
    for x, y in pairs:
        blocks.append([x, x, y, 1])
        while len(blocks) >= 2 and blocks[-2][2] > blocks[-1][2]:
            a, bb = blocks[-2], blocks[-1]
            n = a[3] + bb[3]
            blocks[-2] = [a[0], bb[1], (a[2] * a[3] + bb[2] * bb[3]) / n, n]
            blocks.pop()
    return [(bl[0], bl[1], bl[2]) for bl in blocks]

def fitted(blocks, x):
    lo, hi = 0, len(blocks) - 1
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if blocks[mid][0] <= x:
            lo = mid
        else:
            hi = mid - 1
    return blocks[lo][2]

composers = sorted(set(r["composer"] for r in rows))
random.seed(7)
random.shuffle(composers)
fold = {c: i % 5 for i, c in enumerate(composers)}

def cv(predictor_fit):
    exact = within = within2 = n = 0
    mae = 0.0
    for k in range(5):
        train = [r for r in rows if fold[r["composer"]] != k]
        test = [r for r in rows if fold[r["composer"]] == k]
        pred = predictor_fit(train)
        for r in test:
            p = max(0, min(10, round(pred(r))))
            n += 1
            exact += p == r["ps"]
            within += abs(p - r["ps"]) <= 1
            within2 += abs(p - r["ps"]) <= 2
            mae += abs(p - r["ps"])
    return f"exact {exact/n:.3f} within1 {within/n:.3f} within2 {within2/n:.3f} MAE {mae/n:.2f}"

def score_iso(train):
    blocks = pav(sorted(((r["score"], r["ps"]) for r in train), key=lambda t: t[0]))
    return lambda r: fitted(blocks, r["score"])

def linear_iso(train):
    w = fit_linear(train)
    pairs = sorted(((pred_linear(w, r["x"]), r["ps"]) for r in train), key=lambda t: t[0])
    blocks = pav(pairs)
    return lambda r: fitted(blocks, pred_linear(w, r["x"]))

print("score -> isotonic      :", cv(score_iso))
print("linear(10) -> isotonic :", cv(linear_iso))
w = fit_linear(rows)
print("weights", {k: round(v, 3) for k, v in zip(COMPS + ["log_notes", "log_secs", "nps", "bias"], w)})
pairs = sorted(((pred_linear(w, r["x"]), r["ps"]) for r in rows), key=lambda t: t[0])
blocks = pav(pairs)
knots = []
last = None
for a, b, y in blocks:
    if last is None or y - last >= 0.1:
        knots.append((round(a, 3), round(y, 3)))
        last = y
knots.append((round(blocks[-1][1], 3), round(blocks[-1][2], 3)))
spread = collections.defaultdict(list)
for r in rows:
    spread[max(0, min(10, round(fitted(blocks, pred_linear(w, r["x"])))))].append(r["ps"])
interval = {}
for p in sorted(spread):
    v = sorted(spread[p])
    lo = v[int(0.1 * len(v))]
    hi = v[min(len(v) - 1, int(0.9 * len(v)))]
    interval[p] = [lo, hi]
    print(f"pred {p:2d}: n={len(v):4d} 80% interval {lo}-{hi} median {statistics.median(v)}")
json.dump({"weights": w, "features": COMPS + ["log_notes", "log_secs", "nps"], "knots": knots, "interval": interval}, io.open(os.path.join(root, "knots.json"), "w", encoding="utf-8"), indent=1)
print("knots", len(knots))
