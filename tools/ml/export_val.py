import argparse
import json
import struct
from pathlib import Path

import numpy as np

WHITE = {0, 2, 4, 5, 7, 9, 11}


def pad16(n):
    return (n + 15) // 16 * 16


def encode(lab, observed, key, occluded, dt, midi, truth, name):
    parts = [("lab", "float32", list(lab.shape), lab), ("observed", "float32", list(observed.shape), observed),
             ("keyLab", "float32", list(key.shape), key), ("laneOccluded", "uint8", list(occluded.shape), occluded)]

    def header(entries):
        return json.dumps({"format": "keyfall-roll-image", "version": 1, "nKeys": len(midi), "bins": int(lab.shape[0]), "t0": 0.0, "dt": dt,
                           "video": name, "midi": midi, "black": [0 if m % 12 in WHITE else 1 for m in midi], "truth": truth,
                           "arrays": entries}).encode()

    def layout(start):
        off, out = start, []
        for n, d, s, a in parts:
            out.append({"name": n, "dtype": d, "shape": s, "offset": off, "bytes": a.nbytes})
            off = pad16(off + a.nbytes)
        return out

    start = pad16(8 + len(header(layout(0))))
    entries = layout(start)
    for _ in range(4):
        s = pad16(8 + len(header(entries)))
        if s == start:
            break
        start, entries = s, layout(s)
    h = header(entries)
    buf = bytearray(pad16(entries[-1]["offset"] + entries[-1]["bytes"]))
    buf[0:4] = b"KFRI"
    buf[4:8] = struct.pack("<I", len(h))
    buf[8:8 + len(h)] = h
    for (n, d, s, a), e in zip(parts, entries):
        buf[e["offset"]:e["offset"] + a.nbytes] = np.ascontiguousarray(a).tobytes()
    return bytes(buf)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("data")
    ap.add_argument("out")
    ap.add_argument("--val", type=int, default=100)
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    files = sorted(Path(a.data).glob("p*.npz"))[-a.val:]
    for f in files:
        z = np.load(f)
        meta = json.loads(str(z["meta"]))
        lo, hi = meta["keys"]
        midi = list(range(lo, hi + 1))
        truth = [[lo + int(k), float(on), float(off)] for k, on, off in z["notes"]]
        b = encode(z["lab"].astype(np.float32), z["observed"].astype(np.float32), z["key_lab"].astype(np.float32), z["occluded"].astype(np.uint8),
                   float(z["dt"]), midi, truth, f.stem)
        (out / f"{f.stem}.bin").write_bytes(b)
    print(f"{len(files)} dumps -> {out}")


if __name__ == "__main__":
    main()
