# notes.json: {"notes": [{"pitch": 60, "onset": 0.5, "offset": 1.0, "velocity": 80, "hand": "R"}, ...]}
# a .mid works too when mido is installed
import argparse
import json
import math
import os
import subprocess
import sys
from pathlib import Path

import cv2
import numpy as np

WHITE_PCS = {0, 2, 4, 5, 7, 9, 11}

DEFAULT_STYLE = {
    "width": 1280,
    "height": 720,
    "fps": 60,
    "lowest": 21,
    "highest": 108,
    "keyboard_frac": 0.17,        # of the frame height
    "black_len": 0.62,
    "black_width": 0.58,
    "black_offsets": None,
    "speed": 260.0,               # px/s
    "lead_in": 2.0,
    "tail": 2.0,
    "rh_color": [70, 170, 255],
    "lh_color": [255, 220, 60],
    "black_note_shade": 0.8,
    "color_mode": "hand",         # hand | single | pitchclass
    "note_core": 0.45,
    "note_border": 0.55,
    "note_radius": 3,
    "note_radius_frac": None,     # of the white key width, overrides note_radius
    "note_alpha": 1.0,
    "rounded_mask": False,
    "bar_gap_px": 0,
    "glow": 0.9,
    "glow_sigma": 6.0,
    "hit_glow": [120, 255, 200],
    "hit_glow_strength": 0.8,
    "hit_band_px": 0,
    "hit_band_alpha": 0.9,
    "key_glow": 0.0,
    "key_glow_px": 90,
    "key_glow_sigma": 0.5,
    "lit_keys": "full",           # full | tint | none
    "lit_mix": 0.85,
    "particles": 60.0,
    "background": "anime",        # black | gradient | anime | artwork | <image path>
    "bg_motion": 6.0,             # px/s
    "bg_brightness": 0.55,
    "bg_text": ["so good!", "bravo!"],
    "bg_text_count": 0,
    "overlay_icon": None,
    "watermark": "keyfall-synth",
    "danmaku": 0,
    "crf": 23,
    "preset": "veryfast",
    "audio": False,
    "seed": 1,
}


def is_black(m):
    return (m % 12) not in WHITE_PCS


# in white-key widths
BLACK_OFFSET = {1: -0.12, 3: 0.12, 6: -0.15, 8: 0.0, 10: 0.15}


def key_layout(lo, hi, width, black_width, offsets=None):
    whites = [m for m in range(lo, hi + 1) if not is_black(m)]
    ww = width / len(whites)
    xs = {}
    for i, m in enumerate(whites):
        xs[m] = (i * ww, (i + 1) * ww)
    bw = ww * black_width
    for m in range(lo, hi + 1):
        if is_black(m):
            b = xs[m - 1][1]
            off = offsets[m % 12] if offsets else BLACK_OFFSET[m % 12]
            c = b + off * ww
            xs[m] = (c - bw / 2, c + bw / 2)
    return xs, ww


def load_notes(path):
    p = Path(path)
    if p.suffix.lower() in (".mid", ".midi"):
        import mido

        mid = mido.MidiFile(str(p))
        notes = []
        tracks_with_notes = []
        for ti, track in enumerate(mid.tracks):
            if any(msg.type == "note_on" for msg in track):
                tracks_with_notes.append(ti)
        tempo_events = []
        abs_ticks = 0
        for msg in mido.merge_tracks(mid.tracks):
            abs_ticks += msg.time
            if msg.type == "set_tempo":
                tempo_events.append((abs_ticks, msg.tempo))
        if not tempo_events or tempo_events[0][0] != 0:
            tempo_events.insert(0, (0, 500000))

        def tick2sec(tick):
            sec = 0.0
            for i, (tk, tempo) in enumerate(tempo_events):
                nxt = tempo_events[i + 1][0] if i + 1 < len(tempo_events) else None
                if nxt is not None and tick > nxt:
                    sec += (nxt - tk) * tempo / 1e6 / mid.ticks_per_beat
                else:
                    sec += (tick - tk) * tempo / 1e6 / mid.ticks_per_beat
                    break
            return sec

        for order, ti in enumerate(tracks_with_notes):
            hand = "R" if order == 0 else "L"
            abs_ticks = 0
            active = {}
            for msg in mid.tracks[ti]:
                abs_ticks += msg.time
                if msg.type == "note_on" and msg.velocity > 0:
                    active.setdefault(msg.note, []).append((abs_ticks, msg.velocity))
                elif msg.type in ("note_off", "note_on"):
                    if active.get(msg.note):
                        st, vel = active[msg.note].pop(0)
                        notes.append({"pitch": msg.note, "onset": tick2sec(st), "offset": tick2sec(abs_ticks),
                                      "velocity": vel, "hand": hand})
        if len(tracks_with_notes) == 1:
            for n in notes:
                n["hand"] = "R" if n["pitch"] >= 60 else "L"
        return sorted(notes, key=lambda n: (n["onset"], n["pitch"]))
    data = json.loads(p.read_text(encoding="utf-8"))
    return sorted(data["notes"], key=lambda n: (n["onset"], n["pitch"]))


def make_background(style, w, h, rng):
    # twice the frame so they can pan
    kind = style["background"]
    if kind == "black":
        return np.zeros((h * 2, w * 2, 3), np.float32)
    if kind == "gradient":
        yy = np.linspace(0, 1, h * 2, dtype=np.float32)[:, None]
        bg = np.zeros((h * 2, w * 2, 3), np.float32)
        bg[..., 0] = 20 + 40 * yy
        bg[..., 1] = 10 + 20 * yy
        bg[..., 2] = 40 + 60 * (1 - yy)
        return bg
    if kind == "anime":
        small = rng.random((9, 16, 3)).astype(np.float32)
        small[..., 2] = small[..., 2] * 0.6 + 0.4
        bg = cv2.resize(small, (w * 2, h * 2), interpolation=cv2.INTER_CUBIC)
        for _ in range(14):
            cx, cy = rng.integers(0, w * 2), rng.integers(0, h * 2)
            r = int(rng.integers(30, 220))
            col = rng.random(3).astype(np.float32)
            cv2.circle(bg, (int(cx), int(cy)), r, tuple(float(c) for c in col), -1)
        for _ in range(10):
            p1 = (int(rng.integers(0, w * 2)), int(rng.integers(0, h * 2)))
            p2 = (int(rng.integers(0, w * 2)), int(rng.integers(0, h * 2)))
            cv2.line(bg, p1, p2, tuple(float(c) for c in rng.random(3)), int(rng.integers(2, 12)))
        bg = cv2.GaussianBlur(bg, (0, 0), 3)
        return np.clip(bg * 255 * style["bg_brightness"], 0, 255).astype(np.float32)
    if kind == "artwork":
        return artwork(style, w * 2, h * 2, w / 1280, rng)
    img = cv2.imread(kind, cv2.IMREAD_COLOR)
    if img is None:
        raise SystemExit(f"cannot read background {kind}")
    img = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
    img = cv2.resize(img, (w * 2, h * 2), interpolation=cv2.INTER_AREA).astype(np.float32)
    return img * style["bg_brightness"]


def artwork(style, W, H, s, rng):
    small = (rng.random((5, 8, 3)) * 0.35 + 0.6).astype(np.float32)
    bg = cv2.resize(small, (W, H), interpolation=cv2.INTER_CUBIC)
    for _ in range(4):
        cx, cy = rng.uniform(0.1, 0.9) * W, rng.uniform(0.2, 1.0) * H
        pts = np.array([[cx + rng.normal(0, 0.12) * W, cy + rng.normal(0, 0.18) * H] for _ in range(7)], np.int32)
        cv2.fillPoly(bg, [cv2.convexHull(pts)], tuple(float(c) for c in (0.08, 0.09, 0.16) + rng.random(3) * 0.06))
    for _ in range(40):
        c = (int(rng.integers(0, W)), int(rng.integers(0, H)))
        col = tuple(float(v) for v in rng.random(3) * 0.4 + 0.6)
        cv2.circle(bg, c, int(rng.integers(20, 160) * s), col, -1)
    bg = cv2.GaussianBlur(bg, (0, 0), 6 * s)
    for _ in range(90):
        x, y = rng.uniform(0, W), rng.uniform(0, H)
        a, ln = rng.uniform(0, math.pi), rng.uniform(60, 360) * s
        pts = []
        for i in range(12):
            u = i / 11
            pts.append([x + math.cos(a) * ln * u + 25 * s * math.sin(u * 5 + a), y + math.sin(a) * ln * u])
        g = float(rng.uniform(0.75, 0.97))
        cv2.polylines(bg, [np.array(pts, np.int32)], False, (g, g, min(1.0, g + 0.04)), max(1, int(rng.integers(1, 4) * s)), cv2.LINE_AA)
    for _ in range(int(220 * s * s)):
        c = (int(rng.integers(0, W)), int(rng.integers(0, H)))
        ax = (max(2, int(rng.uniform(4, 14) * s)), max(1, int(rng.uniform(2, 6) * s)))
        red = (float(rng.uniform(0.75, 0.95)), float(rng.uniform(0.05, 0.2)), float(rng.uniform(0.1, 0.25)))
        cv2.ellipse(bg, c, ax, float(rng.uniform(0, 180)), 0, 360, red, -1, cv2.LINE_AA)
    bg = cv2.GaussianBlur(bg, (0, 0), 0.8 * s)
    bg = np.clip(bg * 255 * style["bg_brightness"], 0, 255).astype(np.uint8)
    texts = style["bg_text"]
    for _ in range(style["bg_text_count"]):
        t = texts[int(rng.integers(0, len(texts)))]
        org = (int(rng.integers(0, W - 200 * s)), int(rng.integers(40 * s, H)))
        sc = float(rng.uniform(0.8, 1.8) * s)
        dark = rng.random() < 0.5
        cv2.putText(bg, t, org, cv2.FONT_HERSHEY_SIMPLEX, sc, (255, 255, 255) if dark else (20, 20, 30), max(2, int(5 * s)), cv2.LINE_AA)
        cv2.putText(bg, t, org, cv2.FONT_HERSHEY_SIMPLEX, sc, (20, 20, 30) if dark else (255, 255, 255), max(1, int(2 * s)), cv2.LINE_AA)
    return bg.astype(np.float32)


def rounded_rect(img, x0, y0, x1, y1, color, r):
    x0, y0, x1, y1 = int(round(x0)), int(round(y0)), int(round(x1)), int(round(y1))
    if x1 <= x0 or y1 <= y0:
        return
    r = max(0, min(r, (x1 - x0) // 2, (y1 - y0) // 2))
    c = tuple(float(v) for v in color)
    cv2.rectangle(img, (x0 + r, y0), (x1 - r, y1), c, -1)
    cv2.rectangle(img, (x0, y0 + r), (x1, y1 - r), c, -1)
    if r > 0:
        for cx, cy in ((x0 + r, y0 + r), (x1 - r, y0 + r), (x0 + r, y1 - r), (x1 - r, y1 - r)):
            cv2.circle(img, (cx, cy), r, c, -1)


def synth_audio(notes, duration, sr=22050):
    out = np.zeros(int(duration * sr) + sr, np.float32)
    for n in notes:
        f0 = 440.0 * 2 ** ((n["pitch"] - 69) / 12)
        st = int(n["onset"] * sr)
        dur = max(0.05, n["offset"] - n["onset"]) + 0.25
        L = int(dur * sr)
        t = np.arange(L, dtype=np.float32) / sr
        env = np.exp(-t * (1.5 + n["pitch"] / 60)) * np.minimum(1, t / 0.004)
        rel = np.clip((n["offset"] - n["onset"] + 0.25 - t) / 0.25, 0, 1)
        env *= rel
        sig = np.zeros(L, np.float32)
        for h in range(1, 7):
            if f0 * h < sr / 2:
                sig += (0.6 ** (h - 1)) * np.sin(2 * np.pi * f0 * h * t)
        amp = (n.get("velocity", 80) / 127.0) ** 1.6 * 0.12
        end = min(len(out), st + L)
        out[st:end] += (sig * env * amp)[: end - st]
    peak = np.abs(out).max() or 1.0
    return (out / max(peak, 1.0) * 0.9 * 32767).astype(np.int16), sr


def render(notes, out_path, style):
    rng = np.random.default_rng(style["seed"])
    W, H, fps = style["width"], style["height"], style["fps"]
    kb_h = int(round(H * style["keyboard_frac"]))
    hit_y = H - kb_h
    lo, hi = style["lowest"], style["highest"]
    offsets = {int(k): float(v) for k, v in style["black_offsets"].items()} if style["black_offsets"] else None
    xs, ww = key_layout(lo, hi, W, style["black_width"], offsets)
    black_h = int(round(kb_h * style["black_len"]))
    v = style["speed"]
    lead, tail = style["lead_in"], style["tail"]
    for n in notes:
        if n["pitch"] < lo or n["pitch"] > hi:
            raise SystemExit(f"note {n['pitch']} outside keyboard {lo}-{hi}")
    t_end = max((n["offset"] for n in notes), default=0.0) + tail
    n_frames = int(math.ceil((t_end + lead) * fps))
    bg_big = make_background(style, W, H, rng)
    rh = np.array(style["rh_color"], np.float32)
    lh = np.array(style["lh_color"], np.float32)
    shade = style["black_note_shade"]
    radius = int(round(style["note_radius_frac"] * ww)) if style["note_radius_frac"] else style["note_radius"]

    def note_color(n):
        if style["color_mode"] == "single":
            c = rh
        elif style["color_mode"] == "pitchclass":
            hsv = np.uint8([[[int(n["pitch"] % 12 * 15), 200, 255]]])
            c = cv2.cvtColor(hsv, cv2.COLOR_HSV2RGB)[0, 0].astype(np.float32)
        else:
            c = rh if n.get("hand", "R") == "R" else lh
        return c * shade if is_black(n["pitch"]) else c

    particles = np.zeros((0, 6), np.float32)
    p_col = np.zeros((0, 3), np.float32)

    cmd = [os.environ.get("KEYFALL_FFMPEG", "ffmpeg"), "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(fps), "-i", "-"]
    if style["audio"]:
        pcm, sr = synth_audio([dict(n, onset=n["onset"] + lead, offset=n["offset"] + lead) for n in notes], t_end + lead)
        wav_path = str(Path(out_path).with_suffix(".synth.wav"))
        import wave

        with wave.open(wav_path, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(sr)
            wf.writeframes(pcm.tobytes())
        cmd += ["-i", wav_path, "-c:a", "aac", "-b:a", "160k", "-shortest"]
    cmd += ["-c:v", "libx264", "-preset", style["preset"], "-crf", str(style["crf"]), "-pix_fmt", "yuv420p", str(out_path)]
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)

    sorted_notes = sorted(notes, key=lambda n: n["onset"])
    max_dur = max((n["offset"] - n["onset"] for n in notes), default=0.0)
    first = 0
    danmaku = []
    for i in range(style["danmaku"]):
        danmaku.append({"y": int(H * (0.08 + 0.07 * i)), "x": float(rng.uniform(0, W)), "speed": float(rng.uniform(90, 160)),
                        "text": "".join(rng.choice(list("hahaha 666 wow nice piano 好听 前方高能"), size=int(rng.integers(6, 16))))})

    for f in range(n_frames):
        t = f / fps - lead
        ox = int((style["bg_motion"] * (f / fps)) % W)
        oy = int((style["bg_motion"] * 0.5 * (f / fps)) % H)
        frame = bg_big[oy:oy + H, ox:ox + W].copy()
        notes_layer = np.zeros((H, W, 3), np.float32)
        mask = np.zeros((H, W), np.float32)
        sounding = []
        horizon = t + hit_y / v
        while first < len(sorted_notes) and sorted_notes[first]["onset"] + max_dur < t:
            first += 1
        for n in sorted_notes[first:]:
            if n["onset"] > horizon:
                break
            if n["offset"] <= t:
                continue
            if n["onset"] <= t < n["offset"]:
                sounding.append(n)
            yb = hit_y - (n["onset"] - t) * v
            yt = hit_y - (n["offset"] - t) * v + style["bar_gap_px"]
            yb = min(yb, hit_y)
            yt = max(yt, 0)
            if yb <= yt:
                continue
            x0, x1 = xs[n["pitch"]]
            pad = ww * 0.06
            col = note_color(n)
            rounded_rect(notes_layer, x0 + pad, yt, x1 - pad, yb, col * style["note_border"], radius)
            core = col * (1 - style["note_core"]) + 255 * style["note_core"]
            rounded_rect(notes_layer, x0 + pad + 1.5, yt + 1.5, x1 - pad - 1.5, yb - 1.5, core, max(0, radius - 1))
            if style["rounded_mask"]:
                rounded_rect(mask, x0 + pad, yt, x1 - pad, yb, (1.0,), radius)
            else:
                cv2.rectangle(mask, (int(x0 + pad), int(yt)), (int(x1 - pad), int(yb)), 1.0, -1)
        m3 = mask[..., None] * style["note_alpha"]
        frame = frame * (1 - m3) + notes_layer * m3
        if style["glow"] > 0:
            small = cv2.resize(notes_layer, (W // 4, H // 4), interpolation=cv2.INTER_AREA)
            small = cv2.GaussianBlur(small, (0, 0), style["glow_sigma"] / 4 * 2)
            glow = cv2.resize(small, (W, H), interpolation=cv2.INTER_LINEAR)
            frame += glow * style["glow"]
        if style["particles"] > 0 and sounding:
            spawn = []
            cols = []
            for n in sounding:
                k = rng.poisson(style["particles"] / fps)
                if k:
                    x0, x1 = xs[n["pitch"]]
                    px = rng.uniform(x0, x1, k)
                    py = hit_y - rng.uniform(0, 4, k)
                    vx = rng.normal(0, 25, k)
                    vy = -rng.uniform(40, 160, k)
                    life = rng.uniform(0.3, 1.0, k)
                    spawn.append(np.stack([px, py, vx, vy, life, life], 1))
                    cols.append(np.repeat(note_color(n)[None] * 0.5 + 127, k, 0))
            if spawn:
                particles = np.concatenate([particles] + spawn).astype(np.float32)
                p_col = np.concatenate([p_col] + cols).astype(np.float32)
        if len(particles):
            particles[:, 0] += particles[:, 2] / fps
            particles[:, 1] += particles[:, 3] / fps
            particles[:, 3] += 30 / fps
            particles[:, 4] -= 1 / fps
            keep = particles[:, 4] > 0
            particles, p_col = particles[keep], p_col[keep]
            for (px, py, _, _, life, life0), c in zip(particles, p_col):
                if 0 <= px < W and 0 <= py < hit_y:
                    a = life / life0
                    cv2.circle(frame, (int(px), int(py)), 1, tuple(float(x) for x in (frame[int(py), int(px)] * (1 - a) + c * a)), -1)
        band = style["hit_band_px"]
        g = np.array(style["hit_glow"], np.float32)
        if band > 0:
            a = style["hit_band_alpha"]
            frame[hit_y - band:hit_y] = frame[hit_y - band:hit_y] * (1 - a) + g * a
        if style["hit_glow_strength"] > 0:
            for dy in range(0, 10):
                a = style["hit_glow_strength"] * math.exp(-dy / 3.0)
                y = hit_y - band - 1 - dy
                if y >= 0:
                    frame[y] = frame[y] * (1 - a) + g * a
        kb = np.zeros((kb_h, W, 3), np.float32)
        kb[:] = 245
        shade_rows = np.linspace(1.0, 0.92, kb_h, dtype=np.float32)[:, None, None]
        kb *= shade_rows
        lit = {}
        for n in sounding:
            lit[n["pitch"]] = note_color(n)
        mix = style["lit_mix"]
        for m in range(lo, hi + 1):
            if is_black(m):
                continue
            x0, x1 = xs[m]
            if m in lit and style["lit_keys"] != "none":
                a = mix if style["lit_keys"] == "full" else mix * 0.4
                kb[:, int(x0):int(x1)] = kb[:, int(x0):int(x1)] * (1 - a) + lit[m] * a
            kb[:, int(round(x1)) - 1:int(round(x1)) + 1] = 60
        for m in range(lo, hi + 1):
            if not is_black(m):
                continue
            x0, x1 = xs[m]
            col = np.array([18, 18, 22], np.float32)
            if m in lit and style["lit_keys"] != "none":
                a = mix if style["lit_keys"] == "full" else mix * 0.4
                col = col * (1 - a) + lit[m] * a
            kb[:black_h, int(round(x0)):int(round(x1))] = col
            kb[black_h - 3:black_h, int(round(x0)):int(round(x1))] *= 0.7
        kb[:2] = 40
        frame[hit_y:] = kb
        if style["key_glow"] > 0 and lit and style["lit_keys"] != "none":
            q = 4
            ys = (np.arange(H // q, dtype=np.float32) + 0.5) * q
            up = max(1.0, style["key_glow_px"] / 3)
            prof = np.where(ys < hit_y, np.exp(-(hit_y - ys) / up), np.exp(-(ys - hit_y) / max(1.0, kb_h / 2)))
            gl = np.zeros((H // q, W // q, 3), np.float32)
            for m, c in lit.items():
                x0, x1 = xs[m]
                a, b = int(x0 / q), max(int(x0 / q) + 1, int(round(x1 / q)))
                gl[:, a:b] += prof[:, None, None] * c
            gl = cv2.GaussianBlur(gl, (0, 0), sigmaX=max(0.5, style["key_glow_sigma"] * ww / q), sigmaY=1.0)
            frame += cv2.resize(gl, (W, H), interpolation=cv2.INTER_LINEAR) * style["key_glow"]
        if style["overlay_icon"]:
            fx, fy, fw, fh = style["overlay_icon"]
            x0, y0 = int(fx * W), int(fy * H)
            x1, y1 = x0 + int(fw * W), y0 + int(fh * H)
            ov = frame.copy()
            rounded_rect(ov, x0, y0, x1, y1, (230, 230, 230), 10)
            frame = frame * 0.35 + ov * 0.65
        frame = np.clip(frame, 0, 255).astype(np.uint8)
        if style["watermark"]:
            cv2.putText(frame, style["watermark"], (W - 260, 40), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (200, 200, 200), 2, cv2.LINE_AA)
        for d in danmaku:
            d["x"] -= d["speed"] / fps
            if d["x"] < -400:
                d["x"] = W + rng.uniform(0, 200)
            cv2.putText(frame, d["text"], (int(d["x"]), d["y"]), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (0, 0, 0), 4, cv2.LINE_AA)
            cv2.putText(frame, d["text"], (int(d["x"]), d["y"]), cv2.FONT_HERSHEY_SIMPLEX, 0.8, (255, 255, 255), 2, cv2.LINE_AA)
        proc.stdin.write(frame.tobytes())
    proc.stdin.close()
    if proc.wait() != 0:
        raise SystemExit("ffmpeg failed")
    truth = {
        "notes": [dict(n, onset=n["onset"] + lead, offset=n["offset"] + lead) for n in notes],
        "style": style,
        "geometry": {"width": W, "height": H, "hit_y": hit_y, "keyboard_height": kb_h, "black_height": black_h,
                     "white_width": ww, "keys": {str(m): xs[m] for m in range(lo, hi + 1)}},
        "frames": n_frames,
    }
    Path(out_path).with_suffix(".truth.json").write_text(json.dumps(truth, indent=1), encoding="utf-8")
    return truth


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("notes")
    ap.add_argument("out")
    ap.add_argument("--style")
    ap.add_argument("--set", action="append", default=[], help="key=json_value")
    a = ap.parse_args()
    style = dict(DEFAULT_STYLE)
    if a.style:
        style.update(json.loads(Path(a.style).read_text(encoding="utf-8")))
    for kv in a.set:
        k, val = kv.split("=", 1)
        if k not in DEFAULT_STYLE:
            raise SystemExit(f"unknown style key {k}")
        try:
            style[k] = json.loads(val)
        except json.JSONDecodeError:
            style[k] = val
    notes = load_notes(a.notes)
    t = render(notes, a.out, style)
    print(f"wrote {a.out}: {t['frames']} frames, {len(notes)} notes")


if __name__ == "__main__":
    sys.exit(main())
