# usage: m21_export.py <out_dir> chorales|piano [limit]
import json
import os
import sys
import warnings
from fractions import Fraction

from music21 import chord, corpus, key as m21key, meter, stream

PIANO = ["joplin/maple_leaf_rag.mxl", "mozart/k545/movement1_exposition.mxl", "schumann_clara/polonaise_op1n1.mxl",
         "schumann_clara/polonaise_op1n2.mxl", "schumann_clara/polonaise_op1n3.mxl", "schumann_clara/polonaise_op1n4.mxl",
         "chopin/mazurka06-2.krn", "schubert/Lindenbaum.xml", "schumann_robert/dichterliebe_no2.xml",
         "beach/prayer_of_a_tired_child.musicxml", "liliuokalani/aloha_oe.mxl", "cpebach/h186.mxl"]
ACC = {-2: "bb", -1: "b", 0: "", 1: "#", 2: "##"}


def export(path, staves_of, out_path):
    s = corpus.parse(path)
    sel = staves_of(list(s.parts))
    if sel is None:
        return "skip: parts"
    tss = {(ts.numerator, ts.denominator) for ts in s.recurse().getElementsByClass(meter.TimeSignature)}
    if len(tss) != 1:
        return "skip: metre changes"
    num, den = next(iter(tss))
    bar_q = Fraction(num * 4, den)
    measures = list(s.parts[0].getElementsByClass(stream.Measure))
    first_q = Fraction(measures[0].duration.quarterLength).limit_denominator(96)
    pickup = first_q if first_q < bar_q else Fraction(0)
    keys = []
    for mi, m in enumerate(measures):
        for ks in m.getElementsByClass(m21key.KeySignature):
            if not keys or keys[-1]["fifths"] != ks.sharps:
                keys.append({"bar": mi, "fifths": ks.sharps})
    keys = keys or [{"bar": 0, "fifths": 0}]
    notes = []
    for part, hand in sel:
        for n in part.stripTies().flatten().notes:
            if n.duration.isGrace or n.quarterLength == 0:
                continue
            off = Fraction(n.offset).limit_denominator(96)
            dur = Fraction(n.quarterLength).limit_denominator(96)
            for p in n.pitches if isinstance(n, chord.Chord) else [n.pitch]:
                alt = int(p.accidental.alter) if p.accidental is not None else 0
                if abs(alt) <= 2:
                    name = p.step + ACC[alt] + str(p.octave)
                    notes.append({"pitch": int(p.midi), "hand": hand, "beat": str(off - pickup), "dur": str(dur), "name": name})
    if not notes:
        return "skip: empty"
    for n in notes:
        b = Fraction(n["beat"])
        bar = 0 if pickup and b < 0 else (1 if pickup else 0) + int(b // bar_q)
        n["fifths"] = next((k["fifths"] for k in reversed(keys) if k["bar"] <= bar), keys[0]["fifths"])
    last = max(Fraction(n["beat"]) + Fraction(n["dur"]) for n in notes)
    piece = {"score": {"tempo": 100, "time": f"{num}/{den}", "key": "m21", "fifths": keys[0]["fifths"],
                       "pickup_quarters": str(pickup), "measures": int(-(-last // bar_q)), "source": path},
             "keys": keys, "notes": notes}
    with open(out_path, "w", encoding="utf-8") as f:
        json.dump(piece, f)
    return f"ok {len(notes)} notes {num}/{den}"


def chorale_parts(parts):
    return [(parts[0], "R"), (parts[1], "R"), (parts[2], "L"), (parts[3], "L")] if len(parts) == 4 else None


def piano_parts(parts):
    ps = [p for p in parts if isinstance(p, stream.PartStaff)]
    if len(ps) >= 2:
        return [(ps[-2], "R"), (ps[-1], "L")]
    return [(parts[0], "R"), (parts[1], "L")] if len(parts) == 2 else None


def main():
    warnings.filterwarnings("ignore")
    out_dir, which = sys.argv[1], sys.argv[2]
    limit = int(sys.argv[3]) if len(sys.argv) > 3 else 10**9
    os.makedirs(out_dir, exist_ok=True)
    if which == "chorales":
        jobs = [(str(p), chorale_parts, "bach-" + os.path.splitext(os.path.basename(str(p)))[0])
                for p in corpus.getComposer("bach") if str(p).endswith(".mxl")]
    else:
        jobs = [(p, piano_parts, p.replace("/", "_").rsplit(".", 1)[0]) for p in PIANO]
    done = 0
    for path, staves_of, label in jobs:
        if done >= limit:
            break
        r = export(path, staves_of, os.path.join(out_dir, label + ".json"))
        done += r.startswith("ok")
        print(label, r)


if __name__ == "__main__":
    main()
