# npz: flat arrays over all pieces, off holds the piece offsets, hand 1 is right
import argparse
import csv
import hashlib
import json
import os
import re
import sys
import tarfile
import time
import unicodedata
from concurrent.futures import ProcessPoolExecutor
from fractions import Fraction
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parent))
import mxlparse  # noqa: E402

MIN_NOTES = 50
MIN_SHARE = 0.02
NGRAM = 10
DUP_FRACTION = 0.25

DROP_WORDS = {"composed", "by", "arr", "arranged", "arrangement", "transcribed", "transcription", "music", "words", "lyrics", "and",
              "band", "coll", "the", "of", "from", "for", "piano", "solo", "version", "edit", "edited"}
UNKNOWN = {"", "na", "n/a", "none", "unknown", "composer", "unattributed", "various"}


def composer_key(name):
    s = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode().lower()
    s = re.split(r"\b(?:arr|arranged|arrangement|transcr|transcribed)\b|/|,|;|\(|\[|&", s)[0]
    if re.search(r"\btrad", s) or "traditional" in s or "tradicional" in s or "folk" in s:
        return "trad"
    if "anon" in s:
        return "anon"
    toks = [t for t in re.findall(r"[a-z]+", s) if t not in DROP_WORDS and len(t) >= 3]
    if not toks or s.strip() in UNKNOWN:
        return "unknown"
    return toks[-1]


def piece_arrays(notes):
    if len(notes) < MIN_NOTES:
        return None, "few notes"
    a = np.array([(n[0], n[1], n[2], n[3]) for n in notes], dtype=np.float64)
    if a[:, 3].max() > 2:
        return None, "staff > 2"
    order = np.lexsort((a[:, 2], a[:, 0]))
    a = a[order]
    hand = (a[:, 3] == 1).astype(np.int8)
    share = hand.mean()
    if share < MIN_SHARE or share > 1 - MIN_SHARE:
        return None, "one staff nearly empty"
    if a[hand == 1, 2].mean() <= a[hand == 0, 2].mean():
        return None, "staff 2 above staff 1"
    return {"pitch": a[:, 2].astype(np.int16), "onset": a[:, 0].astype(np.float32), "dur": a[:, 1].astype(np.float32), "hand": hand}, ""


def parse_one(args):
    path, name = args
    try:
        score = mxlparse.parse_file(path)
    except Exception as e:
        return name, None, f"parse error: {type(e).__name__}", {}
    part, why = mxlparse.pick_grand_staff(score)
    if part is None:
        return name, None, why, {}
    arrays, reason = piece_arrays(part["notes"])
    info = {"composer": score["composer"], "title": score["title"], "software": score["software"][:24], "other": why}
    return name, arrays, reason, info


def ngrams(pitch):
    p = pitch.astype(np.int64)
    if len(p) < NGRAM:
        return set()
    out = set()
    for i in range(len(p) - NGRAM + 1):
        out.add(hash(p[i:i + NGRAM].tobytes()))
    return out


def write_npz(out, pieces, meta):
    off = np.zeros(len(pieces) + 1, np.int64)
    for i, p in enumerate(pieces):
        off[i + 1] = off[i] + len(p["pitch"])
    cat = lambda k, dt: np.concatenate([p[k] for p in pieces]).astype(dt) if pieces else np.zeros(0, dt)
    np.savez(out, pitch=cat("pitch", np.int16), onset=cat("onset", np.float32), dur=cat("dur", np.float32), hand=cat("hand", np.int8), off=off,
             name=np.array([p["name"] for p in pieces]), composer=np.array([p["composer"] for p in pieces]), meta=json.dumps(meta))
    print(json.dumps({"out": str(out), "pieces": len(pieces), "notes": int(off[-1]), **{k: v for k, v in meta.items() if k != "composers"}}))


def collect(items, workers, exclude=None, group=None):
    pieces = []
    drops = {}
    hints = {name: comp for _, name, comp in items}
    with ProcessPoolExecutor(workers) as ex:
        for name, arrays, reason, info in ex.map(parse_one, [(p, n) for p, n, _ in items], chunksize=16):
            if arrays is None:
                drops[reason] = drops.get(reason, 0) + 1
                continue
            if exclude is not None:
                g = ngrams(arrays["pitch"])
                if g and len(g & exclude) / len(g) >= DUP_FRACTION:
                    drops["overlaps the excluded set"] = drops.get("overlaps the excluded set", 0) + 1
                    continue
            comp = hints.get(name) or info["composer"]
            key = group(name, comp) if group else composer_key(comp)
            pieces.append({**arrays, "name": name, "composer": key, "info": info})
    return pieces, drops


def load_exclude(path):
    z = np.load(path, allow_pickle=False)
    pitch, off = z["pitch"], z["off"]
    out = set()
    for i in range(len(off) - 1):
        out |= ngrams(pitch[off[i]:off[i + 1]])
    return out


def cmd_pdmx(a):
    csv.field_size_limit(10 ** 9)
    rows = []
    with open(a.csv, encoding="utf8", newline="") as f:
        for row in csv.DictReader(f):
            if row["n_tracks"] != "1" or row["tracks"] != "0" or row["subset:no_license_conflict"] != "True":
                continue
            try:
                n = int(row["n_notes"])
            except ValueError:
                continue
            if n < 80:
                continue
            rows.append((row["subset:deduplicated"] != "True", row["is_best_unique_arrangement"] != "True", -n, row["mxl"][2:], row["composer_name"], row["license"], row["genres"]))
    rows.sort()
    rows = rows[:a.max]
    want = {r[3]: r for r in rows}
    print(json.dumps({"candidates": len(rows), "deduplicated": sum(1 for r in rows if not r[0]), "licences": {k: sum(1 for r in rows if r[5] == k) for k in {r[5] for r in rows}}}))
    mxl_dir = Path(a.mxl_dir)
    missing = [n for n in want if not (mxl_dir / n).exists()]
    if missing:
        t0 = time.time()
        wanted = set(missing)
        got = 0
        with tarfile.open(a.tar, "r|gz") as tar:
            for m in tar:
                name = m.name[2:] if m.name.startswith("./") else m.name
                if name not in wanted or not m.isfile():
                    continue
                dst = mxl_dir / name
                dst.parent.mkdir(parents=True, exist_ok=True)
                with tar.extractfile(m) as src, open(dst, "wb") as f:
                    f.write(src.read())
                got += 1
        print(json.dumps({"extracted": got, "seconds": round(time.time() - t0)}))
    items = [(str(mxl_dir / n), n, r[4]) for n, r in want.items() if (mxl_dir / n).exists()]
    exclude = load_exclude(a.exclude) if a.exclude else None
    t0 = time.time()
    pieces, drops = collect(items, a.workers, exclude)
    comps = {}
    for p in pieces:
        comps[p["composer"]] = comps.get(p["composer"], 0) + 1
    genres = {}
    for p in pieces:
        g = want[p["name"]][6]
        genres[g] = genres.get(g, 0) + 1
    meta = {"source": "PDMX v9 (Zenodo 15571083), solo piano-program scores without licence conflict", "licences": {k: sum(1 for p in pieces if want[p["name"]][5] == k) for k in {r[5] for r in rows}},
            "drops": drops, "parse_seconds": round(time.time() - t0), "composers": comps, "genres": dict(sorted(genres.items(), key=lambda kv: -kv[1])[:20]),
            "deduplicated": sum(1 for p in pieces if not want[p["name"]][0])}
    write_npz(a.out, pieces, meta)


def cmd_dir(a, source):
    root = Path(a.root)
    files = sorted(p for p in root.rglob("*") if p.suffix.lower() in (".musicxml", ".xml", ".mxl"))
    items = [(str(p), str(p.relative_to(root)).replace(os.sep, "/"), "") for p in files]
    if source == "asap":
        group = lambda name, comp: name.split("/")[0].lower()
    else:
        group = None
    pieces, drops = collect(items, a.workers, None, group)
    write_npz(a.out, pieces, {"source": source, "drops": drops, "files": len(files)})


def frac(s):
    return float(Fraction(s))


def cmd_corpus(a):
    root = Path(a.root)
    pieces, perf = [], []
    for f in sorted(root.glob("piece-*.json")):
        d = json.loads(f.read_text(encoding="utf8"))
        notes = [(frac(n["beat"]), frac(n["dur"]), n["pitch"], 1 if n["hand"] == "R" else 2, 1) for n in d["notes"]]
        arrays, reason = piece_arrays(notes)
        if arrays is None:
            print("drop", f.name, reason)
            continue
        key = f"corpus-{d['score'].get('lh_style', 'x')}"
        pieces.append({**arrays, "name": f.name, "composer": key})
        if all("onset" in n and "offset" in n for n in d["notes"]):
            pn = [(n["onset"], max(1e-3, n["offset"] - n["onset"]), n["pitch"], 1 if n["hand"] == "R" else 2, 1) for n in d["notes"]]
            arr, _ = piece_arrays(pn)
            if arr is not None:
                perf.append({**arr, "name": f.name, "composer": key})
    write_npz(a.out, pieces, {"source": "keyfall composed pieces (tests/media/corpus), quantised"})
    if a.perf:
        write_npz(a.perf, perf, {"source": "keyfall composed pieces, performance onsets in seconds"})


def cmd_hands(a):
    root = Path(a.root)
    man = json.loads((root / "pieces.json").read_text(encoding="utf8"))
    pieces, perf = [], []
    for item in man["pieces"]:
        d = json.loads((root / item["notes"]).read_text(encoding="utf8"))
        key = item["composer"].lower()
        q = [(n["tick"], max(1, n["tickEnd"] - n["tick"]), n["pitch"], 1 if n["hand"] == "R" else 2, 1) for n in d["notes"]]
        arrays, reason = piece_arrays(q)
        if arrays is None:
            print("drop", item["id"], reason)
            continue
        pieces.append({**arrays, "name": item["id"], "composer": key})
        s = [(n["onset"], max(1e-3, n["offset"] - n["onset"]), n["pitch"], 1 if n["hand"] == "R" else 2, 1) for n in d["notes"]]
        arr, _ = piece_arrays(s)
        if arr is not None:
            perf.append({**arr, "name": item["id"], "composer": key})
    write_npz(a.out, pieces, {"source": "keyfall hands test set (tests/media/hands), ticks", "groups": {g: sum(1 for p in man["pieces"] if p["group"] == g) for g in {p["group"] for p in man["pieces"]}}})
    if a.perf:
        write_npz(a.perf, perf, {"source": "keyfall hands test set, onsets in seconds"})


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("source", choices=["pdmx", "asap", "corpus", "dir", "hands"])
    ap.add_argument("--csv")
    ap.add_argument("--tar")
    ap.add_argument("--mxl-dir")
    ap.add_argument("--root")
    ap.add_argument("--out", required=True)
    ap.add_argument("--perf")
    ap.add_argument("--max", type=int, default=45000)
    ap.add_argument("--exclude")
    ap.add_argument("--workers", type=int, default=8)
    a = ap.parse_args()
    if a.source == "pdmx":
        cmd_pdmx(a)
    elif a.source == "corpus":
        cmd_corpus(a)
    elif a.source == "hands":
        cmd_hands(a)
    else:
        cmd_dir(a, a.source)


if __name__ == "__main__":
    main()
