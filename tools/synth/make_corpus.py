import argparse
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent

PIECES = {
    "A": ["--seed", "11", "--time", "4/4", "--key", "C", "--tempo", "96", "--complexity", "2", "--lh", "alberti"],
    "B": ["--seed", "12", "--time", "3/4", "--key", "F", "--tempo", "120", "--complexity", "2", "--lh", "bass-chord"],
    "C": ["--seed", "13", "--time", "4/4", "--key", "G", "--tempo", "72", "--complexity", "3", "--triplets", "--lh", "broken"],
    "D": ["--seed", "14", "--time", "6/8", "--key", "D", "--tempo", "99", "--lh", "broken"],
    "E": ["--seed", "15", "--time", "4/4", "--key", "A", "--minor", "--tempo", "108", "--humanize", "15", "--tempo-drift", "0.05",
          "--legato", "0.9", "--lh", "block"],
    "F": ["--seed", "16", "--time", "4/4", "--key", "Eb", "--tempo", "84", "--pickup", "1", "--complexity", "3", "--lh", "octaves"],
    "G": ["--seed", "17", "--time", "2/4", "--key", "E", "--tempo", "132", "--complexity", "2", "--lh", "alberti"],
    "H": ["--seed", "18", "--time", "4/4", "--key", "Bb", "--tempo", "100", "--complexity", "1", "--lh", "block"],
}

PIECES_V2 = {
    "P": ["--seed", "31", "--time", "4/4", "--key", "F#", "--tempo", "80", "--complexity", "3", "--lh", "broken"],
    "Q": ["--seed", "32", "--time", "3/4", "--key", "Eb", "--tempo", "138", "--complexity", "2", "--lh", "bass-chord"],
    "R": ["--seed", "33", "--time", "4/4", "--key", "D", "--minor", "--tempo", "150", "--complexity", "3", "--triplets", "--lh", "alberti"],
    "S": ["--seed", "34", "--time", "4/4", "--key", "A", "--tempo", "66", "--legato", "1.0", "--complexity", "2", "--lh", "block"],
    "T": ["--seed", "35", "--time", "6/8", "--key", "G", "--tempo", "108", "--pickup", "1.5", "--lh", "broken"],
    "U": ["--seed", "36", "--time", "4/4", "--key", "Ab", "--tempo", "92", "--humanize", "20", "--tempo-drift", "0.08", "--legato", "0.85", "--lh", "octaves"],
}

CASES_V2 = [
    ("real-P", "P", "real-like"),
    ("real-Q", "Q", "real-like"),
    ("real-S", "S", "real-like"),
    ("measured-synthesia-R", "R", "synthesia-measured"),
    ("measured-synthesia-T", "T", "synthesia-measured"),
    ("real-lowres-U", "U", "real-like-lowres"),
    ("real-danmaku-P", "P", "real-like-danmaku"),
]

PIECES_V3 = {
    "V": ["--seed", "41", "--time", "4/4", "--key", "F#", "--tempo", "88", "--complexity", "3", "--lh", "broken"],
    "W": ["--seed", "42", "--time", "4/4", "--key", "E", "--minor", "--tempo", "126", "--complexity", "2", "--lh", "alberti"],
    "X": ["--seed", "43", "--time", "3/4", "--key", "Bb", "--tempo", "100", "--legato", "0.95", "--complexity", "2", "--lh", "block"],
    "Y": ["--seed", "44", "--time", "4/4", "--key", "Db", "--tempo", "76", "--humanize", "12", "--complexity", "3", "--lh", "octaves"],
}

CASES_V3 = [
    ("art-V", "V", "artwork-translucent"),
    ("art60-W", "W", "artwork-translucent-60"),
    ("art-mono-X", "X", "artwork-mono"),
    ("art-heavy-Y", "Y", "artwork-heavy"),
]

CASES = [
    ("bili-A", "A", "bili"),
    ("bili-E", "E", "bili"),
    ("synthesia-B", "B", "synthesia"),
    ("synthesia-C", "C", "synthesia"),
    ("mono-nolit-F", "F", "mono-nolit"),
    ("lowres-D", "D", "lowres"),
    ("danmaku-G", "G", "danmaku"),
    ("overlay-A", "A", "overlay"),
    ("keys61-H", "H", "keys61"),
    ("rainbow-C", "C", "rainbow"),
]


def run(args):
    r = subprocess.run([sys.executable] + args, capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit(f"failed: {' '.join(args)}\n{r.stdout}\n{r.stderr}")
    return r.stdout.strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--only")
    ap.add_argument("--measures", default="16")
    ap.add_argument("--set", choices=["v1", "v2", "v3"], default="v1")
    ap.add_argument("--audio")
    ap.add_argument("--mux", nargs="?", const="hall")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    only = set(a.only.split(",")) if a.only else None
    man = out / "corpus.json"
    # --only must not drop the other cases from the manifest
    kept = {m["name"]: m for m in json.loads(man.read_text(encoding="utf-8"))} if man.exists() else {}
    done = {}
    cases, pieces = {"v1": (CASES, PIECES), "v2": (CASES_V2, PIECES_V2), "v3": (CASES_V3, PIECES_V3)}[a.set]
    for name, piece, style in cases:
        if only and name not in only:
            continue
        pj = out / f"piece-{piece}.json"
        if not pj.exists():
            run([str(HERE / "compose.py"), str(pj), "--measures", a.measures, "--midi", str(out / f"piece-{piece}.mid")] + pieces[piece])
            run([str(HERE / "to_musicxml.py"), str(pj), str(out / f"piece-{piece}.musicxml"), "--title", f"Test piece {piece}"])
        mp4 = out / f"{name}.mp4"
        if not mp4.exists():
            print(run([str(HERE / "render.py"), str(pj), str(mp4), "--style", str(HERE / "styles" / f"{style}.json")]), flush=True)
        done[name] = {"name": name, "piece": piece, "style": style, "video": mp4.name, "truth": f"{name}.truth.json",
                      "score": f"piece-{piece}.json", "musicxml": f"piece-{piece}.musicxml"}
    if a.audio or a.mux:
        args = [str(HERE / "audio.py")] + [str(out / f"{n}.truth.json") for n in done] + ["--variants", a.audio or a.mux]
        print(run(args + (["--mux", a.mux] if a.mux else [])), flush=True)
    for name, m in done.items():
        side = out / f"{name}.audio.json"
        if side.exists():
            rec = json.loads(side.read_text(encoding="utf-8"))
            m["audio"] = {v: f["file"] for v, f in rec["files"].items()}
            if rec.get("av"):
                m["av"] = rec["av"]["file"]
    manifest = [done.get(name) or kept[name] for name, _, _ in cases if name in done or name in kept]
    man.write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    print(f"{len(manifest)} cases in {out}")


if __name__ == "__main__":
    main()
