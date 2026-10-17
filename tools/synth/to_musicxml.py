import argparse
import json
from fractions import Fraction

from music21 import clef, key, layout, meter, metadata, note, chord, stream, tempo


def build(piece, title):
    sc = piece["score"]
    num, den = map(int, sc["time"].split("/"))
    pickup = Fraction(sc["pickup_quarters"])
    s = stream.Score()
    s.metadata = metadata.Metadata(title=title)
    rh, lh = stream.PartStaff(), stream.PartStaff()
    for part, cl in ((rh, clef.TrebleClef()), (lh, clef.BassClef())):
        part.insert(0, cl)
        part.insert(0, key.KeySignature(sc["fifths"]))
        part.insert(0, meter.TimeSignature(sc["time"]))
    rh.insert(0, tempo.MetronomeMark(number=sc["tempo"]))
    groups = {}
    for n in piece["notes"]:
        off = Fraction(n["beat"]) + pickup
        groups.setdefault((n["hand"], off, Fraction(n["dur"])), []).append(n)
    for (hand, off, dur), ns in sorted(groups.items(), key=lambda kv: (kv[0][0], kv[0][1])):
        part = rh if hand == "R" else lh
        if len(ns) == 1:
            el = note.Note(ns[0]["name"].replace("b", "-") if len(ns[0]["name"]) > 2 and ns[0]["name"][1] == "b" else ns[0]["name"])
        else:
            el = chord.Chord([x["name"].replace("b", "-") if len(x["name"]) > 2 and x["name"][1] == "b" else x["name"] for x in ns])
        el.quarterLength = dur
        part.insert(off, el)
    s.insert(0, rh)
    s.insert(0, lh)
    s.insert(0, layout.StaffGroup([rh, lh], name="Piano", abbreviation="Pno.", symbol="brace"))
    for part in (rh, lh):
        part.makeVoices(inPlace=True, fillGaps=True)
    s = s.makeNotation()
    return s


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("piece")
    ap.add_argument("out")
    ap.add_argument("--title", default="keyfall test piece")
    a = ap.parse_args()
    piece = json.load(open(a.piece, encoding="utf-8"))
    s = build(piece, a.title)
    s.write("musicxml", fp=a.out)
    print("wrote", a.out)


if __name__ == "__main__":
    main()
