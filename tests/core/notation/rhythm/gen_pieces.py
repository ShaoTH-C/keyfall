import argparse
import json
import random
import sys
from argparse import Namespace
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "tools" / "synth"))
from compose import KEYS, build  # noqa: E402

TIMES = ["4/4"] * 4 + ["3/4"] * 2 + ["2/4"] + ["6/8"] * 2 + ["12/8"]
# whole beats only, compose.py lays the right hand out from -pickup
PICKUPS = {"4/4": [0, 0, 0, 1, 2, 3], "3/4": [0, 0, 1, 2], "2/4": [0, 0, 1], "6/8": [0, 0, 0, 1.5], "12/8": [0, 0, 1.5, 3]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--n", type=int, default=100)
    ap.add_argument("--seed", type=int, default=5000)
    ap.add_argument("--human", action="store_true")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    for i in range(a.n):
        piece = None
        for attempt in range(20):
            try:
                piece = build(draw(random.Random(a.seed + i + 7919 * attempt), a.seed + i + 7919 * attempt, a.human))
                break
            except ValueError:  # compose.spell cannot spell every chromatic note
                continue
        if piece is None:
            raise SystemExit(f"piece {i}: no spellable draw")
        name = ("hum" if a.human else "gen") + f"-{i:03d}.json"
        with open(out / name, "w", encoding="utf-8") as f:
            json.dump(piece, f, ensure_ascii=False)
    print(f"{a.n} pieces in {out}")


def draw(r, seed, human):
    keys = [k for k in KEYS if k != "Gb"]
    time = r.choice(TIMES)
    compound = time.endswith("/8")
    return Namespace(
        seed=seed,
        measures=r.choice([12, 16, 16, 24]),
        tempo=float(r.randrange(60, 161)),
        time=time,
        key=r.choice(keys),
        minor=r.random() < 0.3,
        pickup=float(r.choice(PICKUPS[time])),
        complexity=r.choice([1, 2, 2, 3]),
        triplets=(not compound) and r.random() < 0.3,
        humanize=r.choice([15.0, 20.0, 25.0]) if human else 0.0,
        legato=round(r.uniform(0.8, 1.0), 2),
        tempo_drift=r.choice([0.0, 0.0, 0.01]) if human else 0.0,
        lh=None,
        midi=None,
    )


if __name__ == "__main__":
    main()
