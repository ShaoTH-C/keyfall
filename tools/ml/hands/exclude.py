import argparse
import csv
import json
import re
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
from prep import DUP_FRACTION, load_exclude, ngrams, write_npz  # noqa: E402

BWV = re.compile(r"\bbwv\.?\s*(77[2-9]|78[0-9]|79[0-9]|80[01])\b", re.I)
INVENTION = re.compile(r"inventio|invention|sinfonia|two[- ]part|three[- ]part", re.I)
BACH = re.compile(r"bach", re.I)
WORKS = [
    (re.compile(r"burgm", re.I), re.compile(r"op\.?\s*100|arabesque|pastorale|innocence|progr", re.I)),
    (re.compile(r"kuhlau", re.I), re.compile(r"sonatin|op\.?\s*55", re.I)),
    (re.compile(r"schumann", re.I), re.compile(r"op\.?\s*68|album|jugend|young|melod|soldat|march|wild|reiter|rider|farmer|laboureur|bauer|etude|chagrin|first loss|erster verlust", re.I)),
    (re.compile(r"chopin", re.I), re.compile(r"op\.?\s*28|prelud", re.I)),
    (re.compile(r"mozart", re.I), re.compile(r"k\.?v?\.?\s*545|facile|sonata\s*(no\.?\s*)?16\b", re.I)),
    (re.compile(r"beethoven", re.I), re.compile(r"op\.?\s*49|sonatin|sonata\s*(no\.?\s*)?20\b", re.I)),
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("inp")
    ap.add_argument("out")
    ap.add_argument("--csv")
    ap.add_argument("--like", default="")
    ap.add_argument("--title-regex", default="")
    a = ap.parse_args()
    z = np.load(a.inp, allow_pickle=False)
    titles = {}
    if a.csv:
        csv.field_size_limit(10 ** 9)
        with open(a.csv, encoding="utf8", newline="") as f:
            for row in csv.DictReader(f):
                titles[row["mxl"][2:]] = " | ".join((row["title"], row["song_name"], row["composer_name"], row["artist_name"]))
    extra = re.compile(a.title_regex, re.I) if a.title_regex else None
    like = set()
    for path in [p for p in a.like.split(",") if p]:
        like |= load_exclude(path)
    off = z["off"]
    # every z[key] reads the whole array from the zip again
    pitch, onset, dur, hand, names, comps = z["pitch"], z["onset"], z["dur"], z["hand"], z["name"], z["composer"]
    kept = []
    dropped = {"bwv 772-801": 0, "invention/sinfonia + bach": 0, "test-set work": 0, "title regex": 0, "overlaps a test set": 0}
    examples = []
    for i in range(len(off) - 1):
        s, e = off[i], off[i + 1]
        name = str(names[i])
        comp = str(comps[i])
        t = titles.get(name, "")
        ct = t + " | " + comp
        why = None
        if BWV.search(t):
            why = "bwv 772-801"
        elif INVENTION.search(t) and BACH.search(ct):
            why = "invention/sinfonia + bach"
        elif any(c.search(ct) and w.search(t) for c, w in WORKS):
            why = "test-set work"
        elif extra and extra.search(t):
            why = "title regex"
        elif like:
            g = ngrams(pitch[s:e])
            if g and len(g & like) / len(g) >= DUP_FRACTION:
                why = "overlaps a test set"
        if why:
            dropped[why] += 1
            if len(examples) < 40:
                examples.append((why, t[:80]))
            continue
        kept.append({"pitch": pitch[s:e], "onset": onset[s:e], "dur": dur[s:e], "hand": hand[s:e], "name": name, "composer": comp})
    meta = json.loads(str(z["meta"]))
    meta["excluded"] = dropped
    write_npz(a.out, kept, meta)
    print(json.dumps({"dropped": dropped, "examples": examples}))


if __name__ == "__main__":
    main()
