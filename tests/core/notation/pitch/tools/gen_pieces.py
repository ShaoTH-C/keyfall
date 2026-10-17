import argparse
import json
import os
import sys
from types import SimpleNamespace

MAJ = ["C", "G", "D", "A", "E", "B", "F#", "F", "Bb", "Eb", "Ab", "Db", "Gb"]
MIN = ["A", "E", "B", "F#", "D", "G", "C", "F", "Bb", "Eb"]
VARIANTS = [
    dict(time="4/4", complexity=2, pickup=0, triplets=False, measures=16),
    dict(time="3/4", complexity=1, pickup=1, triplets=False, measures=16),
    dict(time="6/8", complexity=2, pickup=0, triplets=False, measures=16),
    dict(time="4/4", complexity=3, pickup=0.5, triplets=True, measures=12),
    dict(time="2/4", complexity=2, pickup=0, triplets=False, measures=16),
    dict(time="4/4", complexity=1, pickup=0, triplets=False, measures=8),
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("repo")
    ap.add_argument("out")
    ap.add_argument("--per-key", type=int, default=6)
    ap.add_argument("--seed0", type=int, default=100)
    a = ap.parse_args()
    sys.path.insert(0, os.path.join(a.repo, "tools", "synth"))
    import compose

    os.makedirs(a.out, exist_ok=True)
    made = skipped = 0
    seed = a.seed0
    for minor, keys in ((False, MAJ), (True, MIN)):
        for k in keys:
            for v in range(a.per_key):
                var = VARIANTS[v % len(VARIANTS)]
                for _ in range(40):
                    seed += 1
                    ns = SimpleNamespace(seed=seed, measures=var["measures"], tempo=96, time=var["time"], key=k, minor=minor,
                                         pickup=var["pickup"], complexity=var["complexity"], triplets=var["triplets"],
                                         humanize=0, legato=0.95, tempo_drift=0.0, lh=None)
                    try:
                        piece = compose.build(ns)
                    except ValueError:
                        skipped += 1
                        continue
                    tag = k.replace("#", "s") + ("m" if minor else "")
                    name = f"{tag}-{v}-{var['time'].replace('/', '')}-s{seed}.json"
                    with open(os.path.join(a.out, name), "w", encoding="utf-8") as f:
                        json.dump(piece, f, ensure_ascii=False)
                    made += 1
                    break
    print(f"{made} pieces, {skipped} seeds skipped (compose.spell ValueError)")


if __name__ == "__main__":
    main()
