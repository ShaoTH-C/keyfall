import argparse
import json
import math
import sys
import zlib
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "synth"))
import compose  # noqa: E402

R = 100.0  # bins per second, as in src/core/vision/ml/features.ts
SS = 10
SUB = 10  # sub-columns per lane
WHITE = {0, 2, 4, 5, 7, 9, 11}
BLACK_OFFSET = {1: -0.12, 3: 0.12, 6: -0.15, 8: 0.0, 10: 0.15}
RANGES = [(21, 108)] * 7 + [(36, 96)] * 2 + [(28, 103)]

_M1 = np.array([[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566],
                [0.0883024619, 0.2817188376, 0.6299787005]])
_M2 = np.array([[0.2104542553, 0.793617785, -0.0040720468], [1.9779984951, -2.428592205, 0.4505937099],
                [0.0259040371, 0.7827717662, -0.808675766]])
_I2 = np.array([[1, 0.3963377774, 0.2158037573], [1, -0.1055613458, -0.0638541728], [1, -0.0894841775, -1.291485548]])
_I1 = np.array([[4.0767416621, -3.3077115913, 0.2309699292], [-1.2684380046, 2.6097574011, -0.3413193965],
                [-0.0041960863, -0.7034186147, 1.707614701]])


def is_black(m):
    return (m % 12) not in WHITE


def to_oklab(rgb):
    c = np.clip(rgb, 0.0, 1.0)
    lin = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    return np.cbrt(lin @ _M1.T) @ _M2.T


def to_srgb(lab):
    lin = np.clip(((np.asarray(lab, float) @ _I2.T) ** 3) @ _I1.T, 0.0, 1.0)
    return np.where(lin <= 0.0031308, 12.92 * lin, 1.055 * lin ** (1 / 2.4) - 0.055)


def lch(L, C, h):
    r = math.radians(h)
    return to_srgb([L, C * math.cos(r), C * math.sin(r)])


def gauss_kernel(sigma):
    if sigma < 0.3:
        return np.ones(1)
    h = int(math.ceil(3 * sigma))
    x = np.arange(-h, h + 1)
    k = np.exp(-x * x / (2 * sigma * sigma))
    return k / k.sum()


def blur_t(a, sigma):
    k = gauss_kernel(sigma)
    if len(k) == 1:
        return a
    h = len(k) // 2
    pad = np.concatenate([np.repeat(a[:1], h, 0), a, np.repeat(a[-1:], h, 0)])
    out = np.zeros_like(a)
    for i, w in enumerate(k):
        out += w * pad[i:i + len(a)]
    return out


def erf(x):
    return np.vectorize(math.erf)(x)


def compose_piece(rng, preset=None):
    for _ in range(20):
        try:
            return _compose(rng, preset)
        except ValueError:
            continue
    raise RuntimeError("compose failed 20 times")


def _compose(rng, preset=None):
    seams = preset == "seams"
    a = argparse.Namespace(
        seed=int(rng.integers(1000, 10 ** 9)), measures=int(rng.integers(5, 13)), tempo=float(rng.uniform(56, 180)),
        time=str(rng.choice(["4/4", "4/4", "3/4", "2/4", "6/8"])), key=str(rng.choice(list(compose.KEYS))),
        minor=bool(rng.random() < 0.3), pickup=0.0, complexity=int(rng.integers(1, 4)), triplets=bool(rng.random() < 0.3),
        humanize=float(rng.choice([0, 0, 0, 8, 20])),
        legato=1.0 if seams else float(rng.choice([1.0, 1.0, 1.0, 0.97, 0.92, 0.85, 0.7, 0.5])),
        tempo_drift=float(rng.choice([0, 0, 0.03, 0.06])), lh=str(rng.choice(["block", "block", "bass-chord", "octaves"])) if seams else None)
    return [{"pitch": n["pitch"], "onset": n["onset"], "offset": n["offset"], "hand": n["hand"]} for n in compose.build(a)["notes"]]


def augment(notes, lo, hi, rng, restrike=0.15):
    shift = int(rng.choice([0, 0, 0, -12, 12, -5, 7, -24, 24]))
    out = []
    for n in notes:
        p = n["pitch"] + shift
        while p < lo:
            p += 12
        while p > hi:
            p -= 12
        out.append(dict(n, pitch=p))
    if restrike > 0.15 or rng.random() < 0.5:
        extra = []
        for n in out:
            d = n["offset"] - n["onset"]
            if d >= 0.16 and rng.random() < restrike:
                k = int(rng.integers(2, 5))
                step = d / k
                for i in range(k):
                    extra.append(dict(n, onset=n["onset"] + i * step, offset=n["onset"] + (i + 1) * step))
            else:
                extra.append(n)
        out = extra
    if rng.random() < 0.5:
        f = rng.uniform(1.5, 4.0)
        for n in out:
            if n["hand"] == "L" and rng.random() < 0.5:
                n["offset"] = n["onset"] + (n["offset"] - n["onset"]) * f
    if rng.random() < 0.3:
        for n in list(out):
            if n["hand"] == "R" and rng.random() < 0.06:
                d = rng.uniform(0.03, 0.08)
                p = int(np.clip(n["pitch"] + rng.choice([-2, -1, 1, 2]), lo, hi))
                out.append({"pitch": p, "onset": n["onset"] - d, "offset": n["onset"], "hand": "R"})
    if rng.random() < 0.15:
        for n in out:
            n["offset"] = n["onset"] + (n["offset"] - n["onset"]) * rng.uniform(1.0, 2.5)
    out.sort(key=lambda n: (n["pitch"], n["onset"]))
    clean = []
    for n in out:
        if clean and clean[-1]["pitch"] == n["pitch"] and n["onset"] < clean[-1]["offset"]:
            prev = clean[-1]
            if n["onset"] - prev["onset"] < 0.04:
                prev["offset"] = max(prev["offset"], n["offset"])
                continue
            prev["offset"] = n["onset"]
        clean.append(n)
    clean = [n for n in clean if n["offset"] - n["onset"] >= 0.025]
    t0 = min(n["onset"] for n in clean)
    lead = rng.uniform(0.2, 2.0)
    for n in clean:
        n["onset"] += lead - t0
        n["offset"] += lead - t0
    return sorted(clean, key=lambda n: (n["onset"], n["pitch"]))


def random_colour(rng, Lr=(0.45, 0.95), Cr=(0.06, 0.26), hue=None):
    h = rng.uniform(0, 360) if hue is None else hue
    return lch(rng.uniform(*Lr), rng.uniform(*Cr), h), h


def note_colours(notes, rng):
    mode = rng.choice(["hands"] * 6 + ["single"] * 2 + ["pitch", "tracks"])
    odd = rng.random() < 0.15
    Lr, Cr = ((0.25, 0.98), (0.0, 0.08)) if odd else ((0.45, 0.95), (0.06, 0.26))
    cols = []
    if mode == "hands":
        c1, h1 = random_colour(rng, Lr, Cr)
        c2, _ = random_colour(rng, Lr, Cr, hue=(h1 + rng.choice([-1, 1]) * rng.uniform(45, 180)) % 360)
        if rng.random() < 0.15:
            c2 = np.clip(c1 * rng.uniform(0.45, 0.7), 0, 1)
        cols = [c1 if n["hand"] == "R" else c2 for n in notes]
    elif mode == "single":
        c, _ = random_colour(rng, Lr, Cr)
        cols = [c for _ in notes]
    elif mode == "pitch":
        ph = rng.uniform(0, 360)
        cols = [lch(0.75, 0.15, (n["pitch"] % 12 * 30 + ph) % 360) for n in notes]
    else:
        tc = [random_colour(rng, Lr, Cr)[0] for _ in range(int(rng.integers(3, 5)))]
        cut = rng.uniform(0.3, 0.7)
        cols = [tc[((0 if n["hand"] == "R" else 2) + (1 if rng.random() < cut else 0)) % len(tc)] for n in notes]
    shade = rng.uniform(0.55, 1.0)
    jit = rng.uniform(0.0, 0.04)
    out = []
    for n, c in zip(notes, cols):
        c = np.clip(np.asarray(c, float) * (1 + rng.normal(0, jit)), 0, 1)
        out.append(c * shade if is_black(n["pitch"]) else c)
    return out, str(mode)


def sample_style(rng):
    s = {
        "v": float(rng.uniform(140, 650)),
        "ww": float(rng.uniform(9, 40)),
        "bw": float(rng.uniform(0.5, 0.68)),
        "pad": float(rng.uniform(0.02, 0.14)),
        "border": float(rng.choice([0, 1, 1.5, 2, 3])),
        "border_dark": float(rng.uniform(0.35, 0.95)),
        "radius": float(rng.choice([0, 2, 3, 5, 8, 12])),
        "core": float(rng.uniform(0, 0.85)),
        "alpha": 1.0 if rng.random() < 0.45 else float(rng.uniform(0.45, 0.95)),
        "glow": 0.0 if rng.random() < 0.3 else float(rng.uniform(0.2, 2.0)),
        "glow_sigma": float(rng.uniform(3, 25)),
        "gap": float(rng.choice([0, 0, 0, 1, 2, 3])),
        "hitband": 0.0 if rng.random() < 0.6 else float(rng.uniform(0.05, 0.35)),
        "particles": 0.0 if rng.random() < 0.5 else float(rng.uniform(0.01, 0.06)),
        "danmaku": 0.0 if rng.random() < 0.65 else float(rng.uniform(0.1, 1.5)),
        "noise": float(rng.uniform(0.002, 0.02)),
        "edge_blur": float(rng.choice([0, 0, 0.4, 0.8, 1.5])),
        "fps": float(rng.choice([30, 30, 60, 29.97, 59.94, 25])),
        "lag": float(rng.uniform(-0.01, 0.035)),
        "lit": str(rng.choice(["full", "full", "full", "tint", "none", "glow", "glow"])),
        "blink": float(rng.uniform(0, 1)),
        "decay": rng.random() < 0.2,
        "gaps": float(rng.choice([0, 0, 0.5, 1.5, 4])),
        "overlay": rng.random() < 0.15,
        "bg": str(rng.choice(["black", "dark", "gradient", "anime", "anime", "bright", "bright", "busy"])),
        "pan": float(rng.choice([0, 0, rng.uniform(0, 0.4)])),
        "anim": 0.0 if rng.random() < 0.6 else float(rng.uniform(0.02, 0.12)),
        "zorder": str(rng.choice(["onset", "black"])),
        "spill": rng.random() < 0.7,
        "levels": rng.random() < 0.2,
        "img_dt": float(rng.choice([1 / 60] * 7 + [0.01] * 2 + [1 / 30])),
        "beat": 0.0 if rng.random() < 0.4 else float(rng.uniform(0.005, 0.03)),
    }
    return s


def seam_style(s, rng):
    s.update({
        "glow": float(rng.uniform(0.8, 2.0)), "glow_sigma": float(rng.uniform(5, 15)), "core": float(rng.uniform(0.4, 0.85)),
        "border": float(rng.choice([0, 1, 1.5])), "radius": float(rng.choice([0, 2, 3])), "gap": 0.0,
        "noise": float(rng.uniform(0.001, 0.006)), "edge_blur": float(rng.choice([0, 0, 0.4])),
        "img_dt": float(rng.choice([1 / 60] * 4 + [0.01])), "fps": float(rng.choice([30, 30, 29.97, 60])),
        "lit": str(rng.choice(["full", "full", "glow", "tint"])), "blink": float(rng.uniform(0, 0.3)),
        "bg": str(rng.choice(["anime", "anime", "dark", "bright", "busy"])), "alpha": 1.0 if rng.random() < 0.7 else float(rng.uniform(0.7, 0.95)),
    })
    return s


def layout(keys, s, rng):
    K = len(keys)
    x0 = np.zeros(K)
    x1 = np.zeros(K)
    wi = 0
    for i, m in enumerate(keys):
        if not is_black(m):
            x0[i], x1[i] = wi, wi + 1
            wi += 1
    offs = {pc: o + rng.normal(0, 0.02) for pc, o in BLACK_OFFSET.items()}
    for i, m in enumerate(keys):
        if is_black(m):
            c = x1[i - 1] + offs[m % 12]
            x0[i], x1[i] = c - s["bw"] / 2, c + s["bw"] / 2
    return x0, x1


def background_profile(s, width, rng):
    xs = np.linspace(-40, width + 40, int((width + 80) * 20))
    kind = s["bg"]
    if kind == "black":
        return xs, np.full((len(xs), 3), rng.uniform(0, 0.05)) + rng.uniform(0, 0.02, 3)
    if kind == "dark":
        base = random_colour(rng, (0.08, 0.3), (0.0, 0.08))[0]
        return xs, np.clip(base + 0.03 * np.sin(xs[:, None] / rng.uniform(3, 20) + rng.uniform(0, 6, 3)), 0, 1)
    if kind == "gradient":
        a = random_colour(rng, (0.1, 0.6), (0.02, 0.15))[0]
        b = random_colour(rng, (0.1, 0.6), (0.02, 0.15))[0]
        f = np.clip((xs - xs[0]) / (xs[-1] - xs[0]), 0, 1)[:, None]
        return xs, a * (1 - f) + b * f
    bright = kind in ("bright", "busy")
    Lr = (0.45, 0.92) if bright else (0.12, 0.6)
    prof = np.tile(random_colour(rng, Lr, (0.02, 0.2))[0], (len(xs), 1))
    nb = int(rng.integers(6, 30 if kind == "busy" else 14))
    for _ in range(nb):
        c = random_colour(rng, Lr, (0.03, 0.3))[0]
        cx = rng.uniform(xs[0], xs[-1])
        w = rng.uniform(0.3, 2.0 if kind == "busy" else 8.0)
        g = np.exp(-((xs - cx) / w) ** 2)[:, None] * rng.uniform(0.3, 1.0)
        prof = prof * (1 - g) + c * g
    for _ in range(int(rng.integers(0, 8))):
        cx = rng.uniform(xs[0], xs[-1])
        w = rng.uniform(0.2, 6)
        c = random_colour(rng, Lr, (0.0, 0.25))[0]
        m = ((xs > cx) & (xs < cx + w))[:, None] * rng.uniform(0.4, 1.0)
        prof = prof * (1 - m) + c * m
    if kind == "busy":
        prof = np.clip(prof + rng.normal(0, 0.04, prof.shape), 0, 1)
    return xs, np.clip(prof, 0, 1)


def simulate(notes, lo, hi, rng, s=None):
    s = s or sample_style(rng)
    keys = list(range(lo, hi + 1))
    K = len(keys)
    black = np.array([is_black(m) for m in keys], np.uint8)
    t_end = max(n["offset"] for n in notes) + rng.uniform(0.5, 2.0)
    T = int(math.ceil(t_end * R))
    x0, x1 = layout(keys, s, rng)
    cx = (x0 + x1) / 2
    width = float(x1.max())
    colours, scheme = note_colours(notes, rng)
    v, ww = s["v"], s["ww"]

    cov = np.zeros((T, K))
    col = np.zeros((T, K, 3))
    ons = np.full((T, K), -1e9)
    half = (x1 - x0) / 2
    bar_half = np.maximum(half - s["pad"], 0.05)
    lane_half = 0.6 * half
    kidx = {m: i for i, m in enumerate(keys)}
    for n, c in zip(notes, colours):
        k = kidx[n["pitch"]]
        on = n["onset"]
        off = max(on + 0.01, n["offset"] - s["gap"] / v)
        a = max(0, int(math.floor(on * R * SS)))
        b = min(T * SS, int(math.ceil(off * R * SS)))
        if b <= a:
            continue
        tf = (np.arange(a, b) + 0.5) / (R * SS)
        inside = (tf >= on) & (tf < off)
        d = np.minimum(tf - on, off - tf) * v
        rim = d < s["border"]
        core = c * (1 - s["core"]) + s["core"]
        cf = np.where(rim[:, None], c * s["border_dark"], core)
        r = s["radius"]
        shrink = np.where(d < r, r - np.sqrt(np.maximum(0, r * r - (r - d) ** 2)), 0) / ww
        frac = np.clip((bar_half[k] - shrink) / max(lane_half[k], 1e-3), 0, 1)
        alpha = np.clip(s["alpha"] + rng.normal(0, 0.03), 0.3, 1.0)
        w = inside * frac * alpha
        ia = a // SS
        nb = (b - 1) // SS - ia + 1
        lead = a - ia * SS
        wpad = np.zeros(nb * SS)
        wpad[lead:lead + len(w)] = w
        cpad = np.zeros((nb * SS, 3))
        cpad[lead:lead + len(w)] = cf * w[:, None]
        wb = wpad.reshape(nb, SS).mean(1)
        cb = cpad.reshape(nb, SS, 3).mean(1)
        sl = slice(ia, ia + nb)
        cov[sl, k] += wb
        col[sl, k] += cb
        later = wb > 0
        ons[sl, k] = np.where(later, on, ons[sl, k])
    covc = np.clip(cov, 0, 1)
    colm = np.where(cov[..., None] > 1e-6, col / np.maximum(cov[..., None], 1e-6), 0)

    glow = np.zeros((T, K, 3))
    if s["glow"] > 0:
        sx = s["glow_sigma"] / ww
        P = blur_t(colm * covc[..., None], s["glow_sigma"] / v * R)
        for dk in range(-3, 4):
            j = np.arange(K) + dk
            ok = (j >= 0) & (j < K)
            jj = np.clip(j, 0, K - 1)
            wx = 0.5 * (erf((x0[jj] + s["pad"] - cx) / (sx * math.sqrt(2))) * -1 + erf((x1[jj] - s["pad"] - cx) / (sx * math.sqrt(2))))
            glow += P[:, jj] * (wx * ok)[None, :, None]
        glow *= s["glow"]

    xs, prof = background_profile(s, width, rng)
    tt = (np.arange(T) + 0.5) / R
    pan = s["pan"] * tt
    mod = 1 + rng.uniform(0, 0.08) * np.sin(2 * math.pi * tt / rng.uniform(8, 60) + rng.uniform(0, 6))
    anim = None
    if s["anim"] > 0:
        coarse = rng.normal(0, 1, (int(T / R / 0.5) + 3, int(width / 3) + 3, 3))
        ti = np.clip(tt / 0.5, 0, coarse.shape[0] - 1.001)
        xi = np.clip(cx / 3, 0, coarse.shape[1] - 1.001)
        t0i = ti.astype(int)
        x0i = xi.astype(int)
        ft = (ti - t0i)[:, None, None]
        fx = (xi - x0i)[None, :, None]
        g = (coarse[t0i][:, x0i] * (1 - ft) * (1 - fx) + coarse[t0i + 1][:, x0i] * ft * (1 - fx)
             + coarse[t0i][:, x0i + 1] * (1 - ft) * fx + coarse[t0i + 1][:, x0i + 1] * ft * fx)
        anim = s["anim"] * g
    hit = s["hitband"] * random_colour(rng, (0.75, 1.0), (0.0, 0.15))[0]

    lane = np.zeros((T, K, 3))
    for q in range(SUB):
        xq = x0 + 0.2 * (x1 - x0) + (q + 0.5) / SUB * 0.6 * (x1 - x0)
        own = (xq >= x0 + s["pad"]) & (xq <= x1 - s["pad"])
        nbr = np.full(K, -1)
        for dk in (-1, 1):
            j = np.arange(K) + dk
            jj = np.clip(j, 0, K - 1)
            hitn = (j >= 0) & (j < K) & (xq >= x0[jj] + s["pad"]) & (xq <= x1[jj] - s["pad"])
            nbr = np.where(hitn & (nbr < 0), jj, nbr)
        bgq = np.stack([np.interp((xq[None, :] - pan[:, None]).ravel(), xs, prof[:, ch]).reshape(T, K) for ch in range(3)], -1)
        bgq *= mod[:, None, None]
        if anim is not None:
            bgq = bgq + anim
        cq = bgq
        cov_own = covc * own[None, :]
        has_n = nbr >= 0
        nj = np.where(has_n, nbr, 0)
        cov_n = covc[:, nj] * has_n[None, :]
        col_n = colm[:, nj]
        own_first = ons <= ons[:, nj] if s["zorder"] == "onset" else np.broadcast_to(~black.astype(bool), (T, K))
        c1 = np.where(own_first[..., None], colm, col_n)
        w1 = np.where(own_first, cov_own, cov_n)
        c2 = np.where(own_first[..., None], col_n, colm)
        w2 = np.where(own_first, cov_n, cov_own)
        cq = cq * (1 - w1[..., None]) + c1 * w1[..., None]
        cq = cq * (1 - w2[..., None]) + c2 * w2[..., None]
        cq = cq + glow + hit
        lane += np.clip(cq, 0, 1)
    lane /= SUB

    if s["particles"] > 0:
        for n, c in zip(notes, colours):
            k = kidx[n["pitch"]]
            a = int(n["onset"] * R)
            L = int(rng.uniform(0.4, 1.5) * R)
            for dk in (-1, 0, 1):
                j = k + dk
                if 0 <= j < K and a < T:
                    b = min(T, a + L)
                    sp = (rng.random(b - a) < 0.25) * rng.uniform(0, s["particles"], b - a)
                    lane[a:b, j] += sp[:, None] * (0.5 + 0.5 * c)
    if s["danmaku"] > 0:
        for _ in range(rng.poisson(s["danmaku"] * T / R)):
            t0 = int(rng.integers(0, T))
            w = int(rng.integers(1, 6))
            k0 = int(rng.integers(0, K))
            k1 = min(K, k0 + int(rng.integers(8, 60)))
            amp = rng.uniform(0.1, 0.6)
            dark = rng.random() < 0.3
            lane[t0:t0 + w, k0:k1] = lane[t0:t0 + w, k0:k1] * (1 - amp) + (0.0 if dark else 1.0) * amp
        for _ in range(rng.poisson(s["danmaku"] * T / R * 0.5)):
            t0 = rng.uniform(0, T / R)
            dur = rng.uniform(1, 4)
            spd = rng.uniform(4, 15) * rng.choice([-1, 1])
            klen = rng.uniform(5, 15)
            amp = rng.uniform(0.02, 0.15) * rng.choice([-1, 1])
            kk = rng.uniform(0, K)
            for i in range(int(t0 * R), min(T, int((t0 + dur) * R))):
                ka = int(kk + spd * (i / R - t0))
                lo_k, hi_k = max(0, ka), min(K, int(ka + klen))
                if lo_k < hi_k:
                    lane[i, lo_k:hi_k] += amp
    occluded = np.zeros(K, np.uint8)
    if s["overlay"]:
        k0 = int(rng.integers(0, K - 2))
        k1 = min(K, k0 + int(rng.integers(2, 10)))
        a = rng.uniform(0.3, 1.0)
        ov = random_colour(rng, (0.6, 0.95), (0.0, 0.05))[0]
        lane[:, k0:k1] = lane[:, k0:k1] * (1 - a) + ov * a
        if a > 0.6 and rng.random() < 0.5:
            occluded[k0:k1] = 1

    observed = np.ones(T)
    ramp = int(rng.uniform(0.2, 1.5) * R)
    observed[:ramp] = np.linspace(rng.uniform(0.1, 0.6), 1, ramp)
    observed[T - ramp // 2:] = np.linspace(1, rng.uniform(0.1, 0.6), T - (T - ramp // 2))
    gaps = []
    for _ in range(rng.poisson(s["gaps"] * T / R / 60)):
        g0 = int(rng.integers(0, T))
        g1 = min(T, g0 + int(rng.uniform(0.05, 1.0) * R))
        observed[g0:g1] = 0
        gaps.append((g0, g1))
    if rng.random() < 0.3:
        for _ in range(int(rng.integers(1, 6))):
            g0 = int(rng.integers(0, T))
            g1 = min(T, g0 + int(rng.uniform(0.2, 3) * R))
            observed[g0:g1] *= rng.uniform(0.4, 0.95)

    lane = blur_t(lane, s["edge_blur"])
    sig = s["noise"] / np.sqrt(np.maximum(observed, 0.05))
    lane = lane + rng.normal(0, 1, lane.shape) * sig[:, None, None] + rng.normal(0, s["noise"] * 0.5, (1, K, 3))
    if s["levels"]:  # limited-range video read as full range
        lane = 16 / 255 + np.clip(lane, 0, 1) * (219 / 255)
    obs = np.repeat(observed[:, None], K, 1)
    if s["spill"]:  # maskSpill in foreground.ts
        under = np.zeros((T, K), bool)
        for dk in (-1, 1):
            j = np.clip(np.arange(K) + dk, 0, K - 1)
            ok = (np.arange(K) + dk >= 0) & (np.arange(K) + dk < K) & black.astype(bool) & ~black[j].astype(bool)
            under |= (covc[:, j] >= 0.25) & ok[None, :]
        under = under | np.roll(under, 1, 0) | np.roll(under, -1, 0)
        obs[under] = 0
    lab10 = to_oklab(lane)
    lab10[obs <= 0] = np.nan
    frames, ftimes = key_series(notes, colours, keys, black, s, T, gaps, rng)
    lab, obs_img, key_lab = to_image(lab10, obs, frames, ftimes, s["img_dt"])
    if s["beat"] > 0:
        med = np.nanmedian(lab[..., 0], 0)
        w = np.clip(np.abs(np.nan_to_num(lab[..., 0] - med[None], nan=0.0)) / 0.3, 0, 1)
        sign = np.where(np.arange(len(lab)) % 2 == 0, 1.0, -1.0)[:, None]
        lab[..., 0] += (s["beat"] * sign * w).astype(np.float32)
    truth = [(kidx[n["pitch"]], n["onset"], n["offset"]) for n in notes]
    return {
        "lab": lab, "observed": obs_img, "key_lab": key_lab, "dt": s["img_dt"],
        "black": black, "occluded": occluded,
        "notes": truth, "keys": keys, "style": {**{k: (v if not isinstance(v, (np.floating, np.integer, np.bool_)) else v.item()) for k, v in s.items()}, "scheme": scheme},
    }


def to_image(lab10, obs10, frames, ftimes, dt):
    # same binning as signal/image.ts
    T, K, _ = lab10.shape
    bins = int(math.floor(T / R / dt))
    starts = np.arange(bins) * dt
    acc = np.zeros((bins, K, 3))
    w = np.zeros((bins, K))
    lab0 = np.nan_to_num(lab10, nan=0.0)
    for o in range(int(math.ceil(dt * R)) + 1):
        i = np.floor(starts * R).astype(int) + o
        lo = np.maximum(starts, i / R)
        hi = np.minimum(starts + dt, (i + 1) / R)
        ov = np.clip(hi - lo, 0, None) * (i < T)
        ii = np.clip(i, 0, T - 1)
        wo = ov[:, None] * obs10[ii] * np.isfinite(lab10[ii, :, 0])
        acc += wo[..., None] * lab0[ii]
        w += wo
    lab = np.where(w[..., None] > 0, acc / np.maximum(w[..., None], 1e-12), np.nan).astype(np.float32)
    observed = np.clip(w / dt, 0, 1).astype(np.float32)
    nF = len(ftimes)
    gaps = np.diff(ftimes)
    reach = max(dt, 1.5 * float(np.median(gaps)) if len(gaps) else dt)
    key = np.full((bins, K, 3), np.nan, np.float32)
    valid = np.isfinite(frames[:, 0, 0])
    vt = ftimes[valid]
    vf = frames[valid]
    if len(vt):
        a = np.searchsorted(vt, starts)
        b = np.searchsorted(vt, starts + dt)
        cs = np.concatenate([np.zeros((1, K, 3)), np.cumsum(vf, 0)])
        has = b > a
        key[has] = ((cs[b[has]] - cs[a[has]]) / (b - a)[has][:, None, None]).astype(np.float32)
        mid = starts + dt / 2
        j = np.clip(np.searchsorted(vt, mid), 0, len(vt) - 1)
        jm = np.clip(j - 1, 0, len(vt) - 1)
        best = np.where(np.abs(vt[jm] - mid) <= np.abs(vt[j] - mid), jm, j)
        near = ~has & (np.abs(vt[best] - mid) <= reach)
        key[near] = vf[best[near]]
    return lab, observed, key


def resample10(lab, observed, key, dt):
    # copy of resampleRoll in src/core/vision/ml/features.ts
    if abs(dt - 1 / R) < 1e-9:
        return lab, observed, key
    n_in = lab.shape[0]
    n = max(1, int(math.floor((n_in * dt) / 0.01 + 0.5)))
    pos = np.clip(((np.arange(n) + 0.5) * 0.01) / dt - 0.5, 0, n_in - 1)
    i0 = np.floor(pos).astype(int)
    i1 = np.minimum(n_in - 1, i0 + 1)
    f = pos - i0
    near = np.where(f < 0.5, i0, i1)
    l64 = lab.astype(np.float64)
    o64 = observed.astype(np.float64)
    oa = (o64[i0] > 0) & np.isfinite(l64[i0, :, 0])
    ob = (o64[i1] > 0) & np.isfinite(l64[i1, :, 0])
    fr = f[:, None]
    both = oa & ob
    out = np.full((n, lab.shape[1], 3), np.nan)
    obs = np.zeros((n, lab.shape[1]))
    lerp = l64[i0] * (1 - fr[..., None]) + l64[i1] * fr[..., None]
    out[both] = lerp[both]
    obs[both] = (o64[i0] * (1 - fr) + o64[i1] * fr)[both]
    only_a = oa & ~ob
    out[only_a] = l64[i0][only_a]
    obs[only_a] = (o64[i0] * (1 - fr))[only_a]
    only_b = ob & ~oa
    out[only_b] = l64[i1][only_b]
    obs[only_b] = (o64[i1] * fr)[only_b]
    return out.astype(np.float32), obs.astype(np.float32), key[near].astype(np.float32)


def key_series(notes, colours, keys, black, s, T, gaps, rng):
    K = len(keys)
    fps = s["fps"]
    phase = rng.uniform(0, 1 / fps)
    nF = int((T / R - phase) * fps)
    ft = phase + np.arange(nF) / fps
    wl = rng.uniform(0.8, 1.0)
    idle = np.where(black[:, None], rng.uniform(0.02, 0.25), wl) * np.ones((K, 3))
    idle = np.clip(idle + rng.normal(0, 0.015, (K, 3)) + rng.normal(0, 0.02, 3), 0, 1)
    mix = {"full": rng.uniform(0.6, 0.95), "tint": rng.uniform(0.15, 0.45), "none": 0.0, "glow": rng.uniform(0.7, 1.0)}[s["lit"]]
    amount = np.zeros((nF, K))
    colour = np.zeros((nF, K, 3))
    kidx = {m: i for i, m in enumerate(keys)}
    last_off = {}
    for n, c in sorted(zip(notes, colours), key=lambda x: x[0]["onset"]):
        k = kidx[n["pitch"]]
        a = int(np.searchsorted(ft, n["onset"] + s["lag"]))
        b = int(np.searchsorted(ft, n["offset"] + s["lag"]))
        if a >= nF:
            continue
        if b <= a:
            b = a + 1
        if k in last_off and abs(last_off[k] - n["onset"]) < 1.5 / fps and rng.random() < s["blink"]:
            a = min(a + 1, b)
        m = np.full(b - a, mix)
        if s["decay"]:
            m = mix * (0.3 + 0.7 * np.exp(-np.arange(b - a) / fps / rng.uniform(0.2, 1.0)))
        b2 = min(b, nF)
        amount[a:b2, k] = m[:b2 - a]
        colour[a:b2, k] = c
        last_off[k] = n["offset"]
    rgb = idle[None] * (1 - amount[..., None]) + colour * amount[..., None]
    if s["lit"] == "glow":
        rgb = rgb + amount[..., None] * rng.uniform(0.1, 0.5)
        w = rng.uniform(0.05, 0.35)
        bleed = np.zeros_like(rgb)
        for dk, g in ((-1, 1.0), (1, 1.0), (-2, 0.4), (2, 0.4)):
            src = np.roll(amount[..., None] * colour, dk, axis=1)
            if dk > 0:
                src[:, :dk] = 0
            else:
                src[:, dk:] = 0
            bleed += g * src
        rgb = rgb + w * bleed
    rgb = rgb + rng.normal(0, rng.uniform(0.003, 0.02), rgb.shape)
    if s["levels"]:
        rgb = 16 / 255 + np.clip(rgb, 0, 1) * (219 / 255)
    klab = to_oklab(rgb)
    for g0, g1 in gaps:
        klab[(ft >= g0 / R) & (ft < g1 / R)] = np.nan
    if rng.random() < 0.1:
        for _ in range(int(rng.integers(1, 4))):
            t0 = rng.uniform(0, T / R)
            klab[(ft >= t0) & (ft < t0 + rng.uniform(0.05, 0.4))] = np.nan
    return klab, ft


def png(path, rgb):
    h, w, _ = rgb.shape
    raw = b"".join(b"\x00" + bytes(row) for row in np.clip(rgb * 255, 0, 255).astype(np.uint8).reshape(h, w * 3))

    def chunk(t, d):
        c = t + d
        return len(d).to_bytes(4, "big") + c + zlib.crc32(c).to_bytes(4, "big")

    data = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", w.to_bytes(4, "big") + h.to_bytes(4, "big") + bytes([8, 2, 0, 0, 0]))
    Path(path).write_bytes(data + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b""))


def preview(r, path, seconds=12.0):
    dt = r["dt"]
    bins = min(len(r["lab"]), int(seconds / dt))
    lab = np.nan_to_num(r["lab"][:bins], nan=0.0)
    key = np.nan_to_num(r["key_lab"][:bins], nan=0.0)
    rgb = to_srgb(lab.reshape(-1, 3)).reshape(lab.shape)
    krgb = to_srgb(key.reshape(-1, 3)).reshape(key.shape)
    truth = np.zeros_like(rgb)
    for k, a, b in r["notes"]:
        ia, ib = int(a / dt), min(bins, int(math.ceil(b / dt)))
        if ia < bins:
            truth[ia:ib, k] = 0.5
            truth[ia, k] = [1.0, 0.2, 0.2]
    gap = np.zeros((bins, 2, 3))
    img = np.concatenate([rgb, gap, krgb, gap, truth], 1)
    png(path, np.repeat(img[::-1], 3, 1))


def make_one(args):
    i, seed, out, want_png, preset = args
    rng = np.random.default_rng(seed)
    lo, hi = RANGES[int(rng.integers(len(RANGES)))]
    seams = preset == "seams"
    notes = augment(compose_piece(rng, preset), lo, hi, rng, restrike=0.3 if seams else 0.15)
    s = sample_style(rng)
    r = simulate(notes, lo, hi, rng, seam_style(s, rng) if seams else s)
    f16 = np.float16
    np.savez_compressed(
        Path(out) / f"p{i:05d}.npz", lab=r["lab"].astype(f16), observed=r["observed"].astype(f16), key_lab=r["key_lab"].astype(f16),
        black=r["black"], occluded=r["occluded"], dt=np.float64(r["dt"]),
        notes=np.array(r["notes"], np.float64).reshape(-1, 3), meta=json.dumps({"keys": [lo, hi], "style": r["style"], "seed": seed}))
    if want_png:
        preview(r, Path(out) / f"p{i:05d}.png")
    return {"i": i, "bins": int(r["lab"].shape[0]), "keys": [lo, hi], "notes": len(r["notes"]), "style": r["style"]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--pieces", type=int, default=600)
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--start", type=int, default=0)
    ap.add_argument("--workers", type=int, default=4, help="at most 4 next to other jobs (~300 MB each)")
    ap.add_argument("--png", type=int, default=0, help="write previews for the first N pieces")
    ap.add_argument("--preset", choices=["seams"], help="seams: legato block chords with faint zero-gap seams")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    ss = np.random.SeedSequence(a.seed)
    seeds = [int(x.generate_state(1)[0]) for x in ss.spawn(a.start + a.pieces)][a.start:]
    jobs = [(a.start + j, seeds[j], str(out), j < a.png, a.preset) for j in range(a.pieces)]
    rows = []
    with ProcessPoolExecutor(a.workers) as ex:
        for r in ex.map(make_one, jobs, chunksize=2):
            rows.append(r)
    idx = out / "index.json"
    old = json.loads(idx.read_text()) if idx.exists() else []
    keep = {r["i"]: r for r in old}
    keep.update({r["i"]: r for r in rows})
    idx.write_text(json.dumps([keep[k] for k in sorted(keep)], indent=0))
    print(f"{len(rows)} pieces, {sum(r['bins'] for r in rows)} bins, {sum(r['notes'] for r in rows)} notes -> {out}")


if __name__ == "__main__":
    main()
