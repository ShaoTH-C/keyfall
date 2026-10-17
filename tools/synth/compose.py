import argparse
import bisect
import json
import math
from fractions import Fraction as F

import numpy as np

MAJOR = [0, 2, 4, 5, 7, 9, 11]
MINOR = [0, 2, 3, 5, 7, 8, 10]
KEYS = {"C": 0, "G": 7, "D": 2, "A": 9, "E": 4, "B": 11, "F#": 6, "F": 5, "Bb": 10, "Eb": 3, "Ab": 8, "Db": 1, "Gb": 6}
FIFTHS = {"C": 0, "G": 1, "D": 2, "A": 3, "E": 4, "B": 5, "F#": 6, "F": -1, "Bb": -2, "Eb": -3, "Ab": -4, "Db": -5, "Gb": -6}
STEPS = "CDEFGAB"
STEP_PC = [0, 2, 4, 5, 7, 9, 11]


def spell(pitch, key_fifths):
    order_sharps = "FCGDAEB"
    alters = {s: 0 for s in STEPS}
    if key_fifths > 0:
        for s in order_sharps[:key_fifths]:
            alters[s] = 1
    elif key_fifths < 0:
        for s in order_sharps[::-1][: -key_fifths]:
            alters[s] = -1
    pc = pitch % 12
    for s in STEPS:
        if (STEP_PC[STEPS.index(s)] + alters[s]) % 12 == pc:
            alt = alters[s]
            octave = (pitch - alt) // 12 - 1
            return s, alt, octave
    # naturals first (G natural in F# major)
    for alt in ([0, 1, -1] if key_fifths >= 0 else [0, -1, 1]):
        for i, s in enumerate(STEPS):
            if alt == 0 and alters[s] == 0:
                continue
            if (STEP_PC[i] + alt) % 12 == pc:
                return s, alt, (pitch - alt) // 12 - 1
    raise ValueError(pitch)


def name(step, alt, octave):
    return step + {-2: "bb", -1: "b", 0: "", 1: "#", 2: "##"}[alt] + str(octave)


PROGRESSIONS_MAJOR = [[0, 4, 5, 3], [0, 5, 3, 4], [0, 3, 4, 0], [1, 4, 0, 0], [0, 3, 1, 4], [5, 3, 0, 4]]
PROGRESSIONS_MINOR = [[0, 5, 2, 6], [0, 3, 4, 0], [0, 6, 5, 4], [0, 3, 6, 2]]

BEAT_PATTERNS = {
    1: [[F(1)], [F(1)], [F(1, 2), F(1, 2)]],
    2: [[F(1)], [F(1, 2), F(1, 2)], [F(1, 2), F(1, 2)], [F(3, 4), F(1, 4)], [F(1, 4)] * 4, [F(1, 2), F(1, 4), F(1, 4)]],
    3: [[F(1, 2), F(1, 2)], [F(1, 4)] * 4, [F(3, 4), F(1, 4)], [F(1, 4), F(1, 4), F(1, 2)], [F(1, 4), F(3, 4)],
        [F(1, 2), F(1, 4), F(1, 4)], [F(1)]],
}
TRIPLET = [F(1, 3)] * 3


def build(args):
    rng = np.random.default_rng(args.seed)
    num, den = map(int, args.time.split("/"))
    compound = den == 8 and num % 3 == 0
    bar_q = F(num * 4, den)
    tonic = KEYS[args.key]
    mode = MINOR if args.minor else MAJOR
    key_fifths = FIFTHS[args.key] - (3 if args.minor else 0)
    scale = [(tonic + s) % 12 for s in mode]
    progs = PROGRESSIONS_MINOR if args.minor else PROGRESSIONS_MAJOR
    prog = progs[int(rng.integers(len(progs)))]

    def chord_pcs(degree):
        pcs = [scale[(degree + i) % 7] for i in (0, 2, 4)]
        if args.minor and degree == 4:
            pcs[1] = (pcs[1] + 1) % 12
        return pcs

    def nearest(pcs, around, lo, hi):
        cands = [p for p in range(lo, hi + 1) if p % 12 in pcs]
        return min(cands, key=lambda p: (abs(p - around), p))

    notes = []
    pickup = F(args.pickup)
    bars = args.measures

    beat_unit = F(3, 2) if compound else F(1)
    scale_pitches = [q for q in range(55, 96) if q % 12 in scale]
    mel = nearest(scale, 72, 64, 79)
    start = -pickup
    t = start
    end = F(bars) * bar_q
    while t < end:
        bar = int(math.floor(t / bar_q)) if t >= 0 else -1
        degree = prog[(bar if bar >= 0 else 0) % len(prog)]
        pcs = chord_pcs(degree)
        off_beat = t % beat_unit
        if off_beat:
            pat = [beat_unit - off_beat]
        elif compound:
            pat = [F(1, 2)] * 3 if rng.random() < 0.6 else [F(1), F(1, 2)] if rng.random() < 0.5 else [F(3, 2)]
        elif args.triplets and rng.random() < 0.15:
            pat = TRIPLET
        else:
            pat = BEAT_PATTERNS[args.complexity][int(rng.integers(len(BEAT_PATTERNS[args.complexity])))]
        if not off_beat and not compound and rng.random() < 0.12 and t + 2 <= end:
            pat = [F(2)]
        for d in pat:
            if t >= end:
                break
            d = min(d, end - t)
            strong = (t % beat_unit) == 0
            r = rng.random()
            if r < 0.12 and notes and notes[-1]["hand"] == "R":
                p = notes[-1]["pitch"]
            else:
                i = bisect.bisect_left(scale_pitches, mel)
                step = int(rng.choice([-3, -2, -1, 1, 2, 3, 4, -4], p=[.07, .16, .25, .25, .14, .07, .03, .03]))
                lo_i = bisect.bisect_left(scale_pitches, 62)
                hi_i = bisect.bisect_right(scale_pitches, 88) - 1
                j = i + step
                if j < lo_i or j > hi_i:
                    j = i - step
                p = scale_pitches[min(max(j, lo_i), hi_i)]
                if strong and p % 12 not in pcs:
                    p = nearest(pcs, p + (1 if step > 0 else -1), p - 4, p + 4)
                if not strong and rng.random() < 0.06:
                    p = p + int(rng.choice([-1, 1]))
            mel = p
            notes.append({"pitch": int(p), "hand": "R", "voice": 1, "beat": t, "dur": d})
            if strong and rng.random() < 0.18:
                lower = nearest(pcs, p - 4, 55, p - 3)
                notes.append({"pitch": int(lower), "hand": "R", "voice": 1, "beat": t, "dur": d})
            t += d

    lh_styles = ["block", "alberti", "broken", "bass-chord", "octaves"]
    if compound:
        lh_styles = ["broken", "bass-chord"]
    lh_style = args.lh or lh_styles[int(rng.integers(len(lh_styles)))]
    for bar in range(bars):
        degree = prog[bar % len(prog)]
        pcs = chord_pcs(degree)
        root = nearest([pcs[0]], 43, 36, 50)
        third = nearest([pcs[1]], root + 4, root + 1, root + 9)
        fifth = nearest([pcs[2]], root + 7, root + 2, root + 11)
        b0 = F(bar) * bar_q
        if lh_style == "block":
            for p in (root, third, fifth):
                notes.append({"pitch": int(p), "hand": "L", "voice": 1, "beat": b0, "dur": bar_q / 2 if num % 2 == 0 else bar_q})
            if num % 2 == 0:
                for p in (root, third, fifth):
                    notes.append({"pitch": int(p), "hand": "L", "voice": 1, "beat": b0 + bar_q / 2, "dur": bar_q / 2})
        elif lh_style == "alberti":
            seq = [root, fifth, third, fifth]
            k = 0
            t = b0
            while t < b0 + bar_q:
                notes.append({"pitch": int(seq[k % 4]), "hand": "L", "voice": 1, "beat": t, "dur": F(1, 2)})
                t += F(1, 2)
                k += 1
        elif lh_style == "broken":
            seq = [root, fifth, root + 12, third + 12, root + 12, fifth]
            k = 0
            t = b0
            while t < b0 + bar_q:
                notes.append({"pitch": int(seq[k % len(seq)]), "hand": "L", "voice": 1, "beat": t, "dur": F(1, 2)})
                t += F(1, 2)
                k += 1
        elif lh_style == "bass-chord":
            notes.append({"pitch": int(root), "hand": "L", "voice": 1, "beat": b0, "dur": beat_unit})
            t = b0 + beat_unit
            while t < b0 + bar_q:
                for p in (third + 12 if third + 12 < 60 else third, fifth + 12 if fifth + 12 < 62 else fifth):
                    notes.append({"pitch": int(p), "hand": "L", "voice": 1, "beat": t, "dur": beat_unit})
                t += beat_unit
        else:
            t = b0
            while t < b0 + bar_q:
                for p in (root, root + 12):
                    notes.append({"pitch": int(p), "hand": "L", "voice": 1, "beat": t, "dur": beat_unit})
                t += beat_unit

    notes = [n for n in notes if n["beat"] < (bars - 1) * bar_q]
    tb = F(bars - 1) * bar_q
    tpcs = chord_pcs(0)
    rtop = nearest([tpcs[0]], mel, 64, 84)
    for p in (rtop, nearest([tpcs[2]], rtop - 5, rtop - 9, rtop - 1)):
        notes.append({"pitch": int(p), "hand": "R", "voice": 1, "beat": tb, "dur": bar_q})
    lroot = nearest([tpcs[0]], 43, 36, 50)
    for p in (lroot, lroot + 7 if (lroot + 7) % 12 == tpcs[2] else nearest([tpcs[2]], lroot + 7, lroot + 2, lroot + 11), lroot + 12):
        notes.append({"pitch": int(p), "hand": "L", "voice": 1, "beat": tb, "dur": bar_q})

    # beat 0 is the first full bar, a pickup is negative
    spb = 60.0 / args.tempo

    def b2s(b):
        # spb * (1 + D sin(2 pi b / 16)), integrated
        b = float(b) + float(pickup)
        d = args.tempo_drift
        return spb * (b + d * 16 / (2 * math.pi) * (1 - math.cos(2 * math.pi * b / 16)))

    lead = 0.0
    out = []
    for n in notes:
        on = b2s(n["beat"])
        off = b2s(n["beat"] + n["dur"])
        dur_s = (off - on) * args.legato
        if args.humanize:
            on = max(0.0, on + float(rng.normal(0, args.humanize / 1000)))
            dur_s *= float(rng.uniform(0.85, 1.05))
        step, alt, octave = spell(n["pitch"], key_fifths)
        out.append({
            "pitch": n["pitch"], "hand": n["hand"], "voice": n["voice"],
            "beat": str(n["beat"]), "dur": str(n["dur"]), "name": name(step, alt, octave),
            "onset": round(on + lead, 6), "offset": round(on + lead + max(0.03, dur_s), 6),
            "velocity": int(np.clip(rng.normal(78 if n["hand"] == "R" else 64, 8), 30, 120)),
        })
    out.sort(key=lambda n: (n["onset"], n["pitch"]))
    score = {"tempo": args.tempo, "time": args.time, "key": args.key + (" minor" if args.minor else ""), "fifths": key_fifths,
             "pickup_quarters": str(pickup), "measures": bars, "lh_style": lh_style, "seed": args.seed,
             "humanize_ms": args.humanize, "tempo_drift": args.tempo_drift, "legato": args.legato}
    return {"score": score, "notes": out}


def write_midi(piece, path, tempo):
    import mido

    mid = mido.MidiFile(type=1, ticks_per_beat=480)
    meta = mido.MidiTrack()
    meta.append(mido.MetaMessage("set_tempo", tempo=int(60e6 / tempo), time=0))
    mid.tracks.append(meta)
    for hand in ("R", "L"):
        tr = mido.MidiTrack()
        tr.append(mido.MetaMessage("track_name", name="Right" if hand == "R" else "Left", time=0))
        evs = []
        for n in piece["notes"]:
            if n["hand"] != hand:
                continue
            evs.append((n["onset"], 1, n["pitch"], n["velocity"]))
            evs.append((n["offset"], 0, n["pitch"], 0))
        evs.sort(key=lambda e: (e[0], e[1]))
        last = 0
        for sec, on, p, vel in evs:
            tick = int(round(sec / (60.0 / tempo) * 480))
            tr.append(mido.Message("note_on" if on else "note_off", note=p, velocity=vel, time=tick - last))
            last = tick
        mid.tracks.append(tr)
    mid.save(path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--seed", type=int, default=1)
    ap.add_argument("--measures", type=int, default=16)
    ap.add_argument("--tempo", type=float, default=96)
    ap.add_argument("--time", default="4/4")
    ap.add_argument("--key", default="C")
    ap.add_argument("--minor", action="store_true")
    ap.add_argument("--pickup", type=float, default=0)
    ap.add_argument("--complexity", type=int, default=2, choices=[1, 2, 3])
    ap.add_argument("--triplets", action="store_true")
    ap.add_argument("--humanize", type=float, default=0, help="onset jitter sd in ms")
    ap.add_argument("--legato", type=float, default=0.95)
    ap.add_argument("--tempo-drift", type=float, default=0.0)
    ap.add_argument("--lh", choices=["block", "alberti", "broken", "bass-chord", "octaves"])
    ap.add_argument("--midi")
    a = ap.parse_args()
    piece = build(a)
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(piece, f, indent=1, ensure_ascii=False)
    if a.midi:
        write_midi(piece, a.midi, a.tempo)
    print(f"{a.out}: {len(piece['notes'])} notes, {piece['score']}")


if __name__ == "__main__":
    main()
