# python -I tools/eval/mir_eval_check.py tests/eval/fixtures/mir_eval.json
import json
import sys

import mir_eval
import numpy as np


def notes(rng, n, pitches, span):
    on = np.sort(rng.uniform(0, span, n))
    dur = rng.uniform(0.03, 0.4, n)
    p = rng.choice(pitches, n)
    return [[round(float(a), 3), round(float(a + d), 3), int(q)] for a, d, q in zip(on, dur, p)]


def perturb(rng, ref, jitter, drop, insert, pitches, span):
    out = []
    for on, off, p in ref:
        if rng.random() < drop:
            continue
        j = float(rng.normal(0, jitter))
        out.append([round(max(0.0, on + j), 3), round(off + j + float(rng.normal(0, jitter)), 3), p])
    out += notes(rng, int(len(ref) * insert), pitches, span)
    for n in out:
        if n[1] <= n[0]:
            n[1] = round(n[0] + 0.01, 3)
    return sorted(out)


def score(ref, est, offset_ratio):
    ri = np.array([[a, b] for a, b, _ in ref])
    ei = np.array([[a, b] for a, b, _ in est])
    rp = mir_eval.util.midi_to_hz(np.array([p for _, _, p in ref], float))
    ep = mir_eval.util.midi_to_hz(np.array([p for _, _, p in est], float))
    p, r, f, _ = mir_eval.transcription.precision_recall_f1_overlap(
        ri, rp, ei, ep, onset_tolerance=0.05, pitch_tolerance=50.0, offset_ratio=offset_ratio, offset_min_tolerance=0.05)
    m = mir_eval.transcription.match_notes(ri, rp, ei, ep, onset_tolerance=0.05, pitch_tolerance=50.0, offset_ratio=offset_ratio,
                                           offset_min_tolerance=0.05)
    return {"precision": p, "recall": r, "f1": f, "matched": len(m)}


def main():
    rng = np.random.default_rng(20261017)
    cases = []
    for k, (n, pitches, span, jitter, drop, insert) in enumerate([
        (80, [60, 61, 62], 6.0, 0.03, 0.05, 0.05),
        (120, [60, 64], 5.0, 0.04, 0.1, 0.1),
        (60, [48, 60, 72], 3.0, 0.02, 0.0, 0.2),
        (150, list(range(55, 67)), 10.0, 0.025, 0.08, 0.08),
        (100, [70], 8.0, 0.035, 0.05, 0.15),
    ]):
        ref = notes(rng, n, pitches, span)
        est = perturb(rng, ref, jitter, drop, insert, pitches, span)
        cases.append({"name": f"case{k}", "ref": ref, "est": est, "onset": score(ref, est, None), "offset": score(ref, est, 0.2)})
    # 0.15 - 0.1 is 0.04999999999999999 in float64
    ref = [[0.1, 0.5, 60], [1.25, 1.5, 60], [2.0, 2.2, 61]]
    est = [[0.15, 0.5, 60], [1.3, 1.6, 60], [2.0500001, 2.2, 61]]
    cases.append({"name": "boundary", "ref": ref, "est": est, "onset": score(ref, est, None), "offset": score(ref, est, 0.2)})
    ref = [[0.0, 0.4, 60], [0.0, 0.4, 62], [1.0, 1.2, 64]]
    est = [[0.05005, 0.4, 60], [0.05015, 0.4, 62], [1.00125, 1.25005, 64]]
    cases.append({"name": "half-even", "ref": ref, "est": est, "onset": score(ref, est, None), "offset": score(ref, est, 0.2)})
    with open(sys.argv[1], "w", encoding="utf-8") as f:
        json.dump({"mir_eval": mir_eval.__version__, "cases": cases}, f, separators=(",", ":"))
    for c in cases:
        print(c["name"], len(c["ref"]), len(c["est"]), c["onset"], c["offset"])


if __name__ == "__main__":
    main()
