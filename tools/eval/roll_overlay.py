import argparse
import json
import subprocess
from pathlib import Path

import cv2
import numpy as np


def load(path):
    b = Path(path).read_bytes()
    assert b[:4] == b"KFRI", "not a roll image dump"
    n = int.from_bytes(b[4:8], "little")
    h = json.loads(b[8:8 + n])
    a = {e["name"]: np.frombuffer(b, e["dtype"], int(np.prod(e["shape"])), e["offset"]).reshape(e["shape"]) for e in h["arrays"]}
    return h, a


def oklab_to_srgb(lab):
    L, A, B = lab[..., 0], lab[..., 1], lab[..., 2]
    l_ = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
    m_ = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
    s_ = (L - 0.0894841775 * A - 1.2914855480 * B) ** 3
    r = 4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_
    g = -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_
    bb = -0.0041960863 * l_ - 0.7034186147 * m_ + 1.7076147010 * s_
    rgb = np.stack([r, g, bb], -1)
    rgb = np.where(rgb <= 0.0031308, 12.92 * rgb, 1.055 * np.clip(rgb, 0, None) ** (1 / 2.4) - 0.055)
    return np.nan_to_num(np.clip(rgb, 0, 1) * 255, nan=0).astype(np.uint8)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dump")
    ap.add_argument("out")
    ap.add_argument("--truth")
    ap.add_argument("--video")
    ap.add_argument("--at", type=float, default=10.0)
    ap.add_argument("--t0", type=float, default=0.0)
    ap.add_argument("--t1", type=float, default=None)
    ap.add_argument("--ffmpeg", default="ffmpeg")
    ap.add_argument("--px", type=int, default=2, help="image rows per bin")
    a = ap.parse_args()
    h, arr = load(a.dump)
    dt, nk = h["dt"], h["nKeys"]
    u0 = max(0, int(a.t0 / dt))
    u1 = min(h["bins"], int((a.t1 if a.t1 is not None else h["bins"] * dt) / dt))
    cw, kw = 8, 2
    lane = oklab_to_srgb(arr["lab"][u0:u1].astype(np.float64))
    key = oklab_to_srgb(arr["keyLab"][u0:u1].astype(np.float64))
    obs = arr["observed"][u0:u1]
    rows = (u1 - u0) * a.px
    img = np.zeros((rows, nk * (cw + kw), 3), np.uint8)
    for k in range(nk):
        x = k * (cw + kw)
        col = lane[:, k] * np.clip(obs[:, k], 0.25, 1)[:, None]
        img[:, x:x + cw] = np.repeat(col, a.px, 0)[:, None, :]
        img[:, x + cw:x + cw + kw] = np.repeat(key[:, k], a.px, 0)[:, None, :]
    img = img[::-1].copy()
    midi = h["midi"]
    col_of = {m: i for i, m in enumerate(midi)}

    def box(notes, color, inset):
        for n in notes:
            k = col_of.get(n["pitch"])
            if k is None or n["offset"] < u0 * dt or n["onset"] > u1 * dt:
                continue
            y0 = rows - int((n["offset"] / dt - u0) * a.px)
            y1 = rows - int((n["onset"] / dt - u0) * a.px)
            x = k * (cw + kw)
            cv2.rectangle(img, (x - inset, max(0, y0)), (x + cw + kw - 1 + inset, min(rows - 1, y1)), color, 1)

    if a.truth:
        box(json.loads(Path(a.truth).read_text(encoding="utf-8"))["notes"], (0, 255, 0), 1)
    box(h.get("notes", []), (255, 0, 255), 0)
    for t in range(int(u0 * dt), int(u1 * dt) + 1):
        y = rows - int((t / dt - u0) * a.px)
        if 0 <= y < rows:
            cv2.line(img, (0, y), (6, y), (255, 255, 255), 1)
            cv2.putText(img, f"{t}", (0, max(10, y - 2)), cv2.FONT_HERSHEY_PLAIN, 0.8, (255, 255, 255), 1)
    cv2.imwrite(a.out + "-roll.png", cv2.cvtColor(img, cv2.COLOR_RGB2BGR))
    if a.video:
        W, H = h["width"], h["height"]
        raw = subprocess.run([a.ffmpeg, "-v", "error", "-ss", str(a.at), "-i", a.video, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "bgr24", "-"],
                             capture_output=True, check=True).stdout
        fr = np.frombuffer(raw, np.uint8)[: W * H * 3].reshape(H, W, 3).copy()
        cal = h["calibration"]
        hit = int(round(cal["hitY"]))
        cv2.line(fr, (0, hit), (W, hit), (0, 255, 0), 1)
        cz = h.get("cleanZone")
        if cz:
            for y in (cz["y0"], cz["y1"]):
                cv2.line(fr, (0, int(y)), (W, int(y)), (0, 255, 255), 1)
        wf = cal["waterfall"]
        cv2.rectangle(fr, (int(wf["x"]), int(wf["y"])), (int(wf["x"] + wf["w"]), int(wf["y"] + wf["h"])), (255, 128, 0), 1)
        ww = cal["whiteWidth"]
        x0 = cal["keyboard"]["x"]
        for i in range(int(round(cal["keyboard"]["w"] / ww)) + 1):
            x = int(round(x0 + i * ww))
            cv2.line(fr, (x, hit + 2), (x, hit + 12), (0, 0, 255), 1)
        cv2.imwrite(a.out + "-frame.png", fr)


if __name__ == "__main__":
    main()
