# Transkun V2 on numpy and onnxruntime, ported from the C# decoder in
# https://github.com/TuesdayCrowd/audio-claudio (Unlicense)
# jobs.json: [{"audio": file, "out": json}]
import argparse
import hashlib
import json
import math
import os
import subprocess
import sys
import time
from pathlib import Path

ap = argparse.ArgumentParser()
ap.add_argument("mode", choices=["validate", "transcribe"])
ap.add_argument("model")
ap.add_argument("jobs", nargs="?")
ap.add_argument("--fixtures")
ap.add_argument("--threads", type=int, default=4)
ap.add_argument("--ffmpeg", default=os.environ.get("KEYFALL_FFMPEG", "ffmpeg"))
A = ap.parse_args()
# numpy's BLAS reads these at import
for k in ("OMP_NUM_THREADS", "OPENBLAS_NUM_THREADS", "MKL_NUM_THREADS"):
    os.environ[k] = str(A.threads)

import numpy as np  # noqa: E402
import onnxruntime as ort  # noqa: E402

D = Path(A.model)
P = json.load(open(D / 'params.json'))
FS, WIN, HOP, NM, NW, EPS = P['fs'], P['windowSize'], P['hopSize'], P['nMels'], P['nWindows'], P['eps']
F2M = np.fromfile(D / 'freq2mels.f32', np.float32).reshape(P['rfftBins'], NM).astype(np.float64)
WINS = np.fromfile(D / 'windows.f32', np.float32).reshape(NW, WIN).astype(np.float64)
SYM = np.fromfile(D / 'symbols.i32', np.int32)
LOGEPS = math.log(EPS)


def frontend(audio):
    n = len(audio)
    nf = math.ceil(n / HOP) + 1
    lpad = WIN // 2
    rpad = (nf - 1) * HOP + WIN // 2 - n
    x = np.concatenate([np.zeros(lpad), audio.astype(np.float64), np.zeros(rpad)])
    idx = HOP * np.arange(nf)[:, None] + np.arange(WIN)[None, :]
    fr = x[idx]
    mean = fr.mean()
    std = fr.std(ddof=1)
    fr = (fr - mean) / (std + 1e-8)
    out = np.empty((nf, NM, NW), np.float32)
    for w in range(NW):
        spec = np.fft.rfft(fr * WINS[w], axis=1)
        power = (spec.real ** 2 + spec.imag ** 2) / WIN
        mel = power @ F2M
        out[:, :, w] = ((np.log(mel + EPS) - LOGEPS) / (-LOGEPS)).astype(np.float32)
    return out


def viterbi(S, start=None):
    T, _, K = S.shape
    q = np.zeros((T, K), np.float32)
    d = S[T - 1, T - 1, :]
    q[T - 1] = np.where(d > 0, d, 0)
    ptr = np.zeros((max(T - 1, 0), K), np.int32)
    ks = np.arange(K)
    for i in range(1, T):
        begin = T - i - 1
        skip = q[T - i]
        cand = q[T - i:T] + S[T - i:T, begin, :]
        am = np.argmax(cand, axis=0)
        mx = cand[am, ks]
        take = mx > skip
        best = np.where(take, mx, skip)
        ptr[i - 1] = np.where(take, am + 1, 0) - 1
        diag = S[begin, begin, :]
        q[begin] = best + np.where(diag > 0, diag, np.float32(0))
    res = []
    for k in range(K):
        j = 0 if start is None else int(start[k])
        iv = []
        while j < T - 1:
            cur = ptr[T - j - 2, k]
            if S[j, j, k] > 0:
                iv.append((j, j))
            if cur < 0:
                j += 1
            else:
                e = int(cur) + j + 1
                iv.append((j, e))
                j = e
        if S[T - 1, T - 1, k] > 0:
            iv.append((T - 1, T - 1))
        res.append(iv)
    return res


def ofv(logit):
    p = 1.0 / (1.0 + math.exp(-float(logit)))
    if p < 0.499 or p > 0.501:
        mean = p / (2.0 * p - 1.0) + 1.0 / (math.log(1.0 - p) - math.log(p))
    else:
        x = p - 0.5
        mean = 0.5 + (1.0 / 3.0 + 16.0 / 45.0 * x * x) * x
    return min(0.5, max(-0.5, (mean - 0.5) / 0.99))


def merge(cur, by):
    for e in cur:
        lst = by.setdefault(e[0], [])
        if lst and e[1] < lst[-1][2]:
            if e[3]:
                lst[-1] = e
            else:
                lst[-1][2] = max(e[2], lst[-1][2])
                lst[-1][4] = e[4]
            continue
        if e[3]:
            lst.append(e)


def resolve(evs):
    evs.sort(key=lambda z: (z[1], z[2], z[0]))
    last = {}
    for e in evs:
        p = last.get(e[0])
        if p is not None and e[1] < p[2]:
            p[2] = e[1]
        last[e[0]] = e
    kept = [e for e in evs if e[1] < e[2]]
    kept.sort(key=lambda z: (z[1], z[2], z[0]))
    return kept


def transcribe(audio, sess, heads):
    pad_s = P['segmentSizeSeconds'] - P['segmentHopSeconds']
    padn = math.ceil(pad_s * FS)
    start_idx = math.floor(pad_s * FS / HOP)
    stepn = math.ceil(P['segmentHopSeconds'] * FS / HOP) * HOP
    stepf = stepn // HOP
    segn = math.ceil(P['segmentSizeSeconds'] * FS)
    last_idx = round(segn / HOP)
    fd = HOP / FS
    x = np.concatenate([np.zeros(padn, np.float32), audio.astype(np.float32), np.zeros(padn, np.float32)])
    n = len(x)
    start = [start_idx] * len(SYM)
    by = {}
    tm = {'mel': 0.0, 'onnx': 0.0, 'viterbi': 0.0, 'heads': 0.0, 'segments': 0}
    hin = heads.get_inputs()[0].name
    for i in range(0, n, stepn):
        seg = np.zeros(segn, np.float32)
        L = min(segn, n - i)
        seg[:L] = x[i:i + L]
        begin_time = i / FS - pad_s
        t0 = time.perf_counter()
        f = frontend(seg)
        t1 = time.perf_counter()
        S, ctx = sess.run(['S', 'ctx'], {'featuresBatch': f[None]})
        t2 = time.perf_counter()
        ivs = viterbi(S, start)
        t3 = time.perf_counter()
        rows = [(k, b, e) for k in range(len(SYM)) for (b, e) in ivs[k]]
        vel = ofr = None
        if rows:
            ka = np.array([r[0] for r in rows])
            ba = np.array([r[1] for r in rows])
            ea = np.array([r[2] for r in rows])
            Aa = ctx[ka, ba]
            Bb = ctx[ka, ea]
            attr = np.concatenate([Aa, Bb, Aa * Bb], axis=1).astype(np.float32)
            vel, ofr = heads.run(['velLogits', 'ofRaw'], {hin: attr})
        cur = []
        c = 0
        for k in range(len(SYM)):
            pitch = int(SYM[k])
            last_end = 0.0
            last_closed = 0
            for (b, e) in ivs[k]:
                v = int(min(127, max(1, int(np.argmax(vel[c])))))
                of0, of1 = ofv(ofr[c, 0]), ofv(ofr[c, 1])
                p0, p1 = bool(ofr[c, 2] > 0), bool(ofr[c, 3] > 0)
                c += 1
                s0 = (b + of0) * fd
                e0 = (e + of1) * fd
                s0 = max(s0, last_end)
                e0 = max(e0, s0 + 1e-8)
                last_end = e0
                has_on = b > 0 or p0
                has_off = e < last_idx or p1
                if has_off:
                    last_closed = e
                ss = max(s0 + begin_time, 0.0)
                cur.append([pitch, ss, max(e0 + begin_time, ss), has_on, has_off, v])
            start[k] = max(last_closed - stepf, 0)
        cur.sort(key=lambda z: (z[1], z[2], z[0]))
        merge(cur, by)
        t4 = time.perf_counter()
        tm['mel'] += t1 - t0
        tm['onnx'] += t2 - t1
        tm['viterbi'] += t3 - t2
        tm['heads'] += t4 - t3
        tm['segments'] += 1
    allv = []
    for lst in by.values():
        if lst:
            lst[-1][4] = True
        allv += [z for z in lst if z[4]]
    return resolve(allv), tm


def load_iv(path):
    j = json.load(open(path))
    if 'intervals' in j:
        return j['forcedStartPos'], {int(k): [tuple(x) for x in v] for k, v in j['intervals'].items()}
    return None, {int(k): [tuple(x) for x in v] for k, v in j.items()}


def validate(fx):
    a = np.fromfile(fx / 'ref3b_audio.f32', np.float32)
    ref = np.fromfile(fx / 'ref3b_features.f32', np.float32).reshape(66, 229, 6)
    got = frontend(a)
    print('front end ref3b: shape', got.shape, 'max abs diff', float(np.abs(got - ref).max()))
    for sname, iname, T in [('ref3c_S.f32', 'ref3c_intervals.json', 66), ('ref3c_syn_S.f32', 'ref3c_syn_intervals.json', 6),
                            ('ref3c_syn_S.f32', 'ref3c_forced_intervals.json', 6)]:
        S = np.fromfile(fx / sname, np.float32).reshape(T, T, 90)
        fsp, want = load_iv(fx / iname)
        got = viterbi(S, fsp)
        same = all(got[k] == want.get(k, []) for k in range(90))
        print('viterbi', iname, 'identical' if same else 'DIFFERENT', sum(len(v) for v in got), 'intervals')


def decode(path):
    p = subprocess.run([A.ffmpeg, '-v', 'error', '-nostdin', '-i', str(path), '-map', '0:a:0', '-ac', '1', '-ar', str(FS), '-f', 'f32le', '-'],
                       capture_output=True, check=True)
    return p.stdout


def run_jobs(jobs):
    so = ort.SessionOptions()
    so.intra_op_num_threads = A.threads
    so.inter_op_num_threads = 1
    sess = ort.InferenceSession(str(D / 'transkun.onnx'), so, providers=['CPUExecutionProvider'])
    heads = ort.InferenceSession(str(D / 'transkun-heads.onnx'), so, providers=['CPUExecutionProvider'])
    for job in jobs:
        raw = decode(job['audio'])
        audio = np.frombuffer(raw, np.float32)
        t0 = time.perf_counter()
        evs, tm = transcribe(audio, sess, heads)
        total = time.perf_counter() - t0
        out = {
            'seconds': len(audio) / FS,
            'pcmSha256': hashlib.sha256(raw).hexdigest(),
            'threads': A.threads,
            'totalS': total,
            'timing': tm,
            'notes': [{'pitch': e[0], 'onset': e[1], 'offset': e[2], 'velocity': e[5]} for e in evs if e[0] > 0],
            'pedal': [{'on': e[1], 'off': e[2]} for e in evs if e[0] == -64],
            'soft': [{'on': e[1], 'off': e[2]} for e in evs if e[0] == -67],
        }
        Path(job['out']).write_text(json.dumps(out), encoding='utf-8')
        print(json.dumps({'audio': Path(job['audio']).name, 'audioS': round(out['seconds'], 1), 'totalS': round(total, 1),
                          'notes': len(out['notes']), 'pedalSpans': len(out['pedal'])}), flush=True)


if A.mode == 'validate':
    validate(Path(A.fixtures) if A.fixtures else D)
else:
    if not A.jobs:
        sys.exit('transcribe needs a jobs file')
    run_jobs(json.load(open(A.jobs, encoding='utf-8')))
