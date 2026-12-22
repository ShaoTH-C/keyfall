# first 16 bars of the Minuet in G by Christian Petzold (BWV Anh. 114), public domain
import json
import sys
import tempfile
from pathlib import Path

import audio
import render

BPM = 116
HELD = 0.94  # of the written value
STEP = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}

RIGHT = """
D5 G4/ A4/ B4/ C5/ | D5 G4 G4 | E5 C5/ D5/ E5/ F#5/ | G5 G4 G4
C5 D5/ C5/ B4/ A4/ | B4 C5/ B4/ A4/ G4/ | F#4 G4/ A4/ B4/ G4/ | A4...
D5 G4/ A4/ B4/ C5/ | D5 G4 G4 | E5 C5/ D5/ E5/ F#5/ | G5 G4 G4
C5 D5/ C5/ B4/ A4/ | B4 C5/ B4/ A4/ G4/ | A4 B4/ A4/ G4/ F#4/ | G4...
"""
LEFT = """
G3+B3+D4.. A3 | B3... | C4... | B3...
A3... | G3... | D4 B3 G3 | D4 D3/ C4/ B3/ A3/
B3.. A3 | G3 B3 G3 | C4... | B3 C4/ B3/ A3/ G3/
A3.. F#3 | G3.. B3 | C4 D4 D3 | G3.. G2
"""
VELOCITY = {"R": 84, "L": 66}

STYLE = {
    "width": 960,
    "height": 540,
    "fps": 60,
    "speed": 200.0,
    "background": "black",
    "rh_color": [88, 214, 141],
    "lh_color": [84, 160, 255],
    "note_core": 0.12,
    "note_border": 0.8,
    "note_radius": 4,
    "hit_glow": [255, 236, 200],
    "hit_glow_strength": 0.5,
    "glow": 0.5,
    "particles": 24.0,
    "watermark": "",
    "lead_in": 1.5,
    "tail": 1.5,
    "crf": 24,
    "preset": "medium",
}


# "G4" one beat, "G4/" half, "G4.." two, "G4..." three, "+" joins a chord
def read(part, hand):
    notes = []
    for i, bar in enumerate(part.replace("\n", "|").replace("||", "|").strip("|").split("|")):
        at = 0.0
        for word in bar.split():
            names = word.rstrip("./")
            beats = 0.5 if word.endswith("/") else max(1, word.count("."))
            for name in names.split("+"):
                pitch = 12 * (int(name[-1]) + 1) + STEP[name[0]] + ("#" in name)
                onset = (3 * i + at) * 60 / BPM
                notes.append({"pitch": pitch, "onset": round(onset, 6), "offset": round(onset + beats * HELD * 60 / BPM, 6), "velocity": VELOCITY[hand], "hand": hand})
            at += beats
        if at != 3:
            raise SystemExit(f"{hand} bar {i + 1} has {at} beats")
    return notes


def main():
    out = Path(sys.argv[1]) if len(sys.argv) > 1 else audio.ROOT / "public" / "example" / "minuet-in-g.mp4"
    out.parent.mkdir(parents=True, exist_ok=True)
    notes = sorted(read(RIGHT, "R") + read(LEFT, "L"), key=lambda n: (n["onset"], n["pitch"]))
    style = {**render.DEFAULT_STYLE, **STYLE}
    with tempfile.TemporaryDirectory() as tmp:
        video, sound = Path(tmp) / "v.mp4", Path(tmp) / "a.m4a"
        render.render(notes, video, style)
        heard = [{**n, "onset": n["onset"] + style["lead_in"], "offset": n["offset"] + style["lead_in"]} for n in notes]
        seconds = max(n["offset"] for n in heard) + style["tail"]
        audio.encode(audio.normalize(audio.hall(audio.dry(heard, seconds), 7)), sound, "hall")
        audio.mux(video, sound, out)
    print(json.dumps({"file": out.name, "notes": len(notes), "seconds": round(seconds, 2), "bytes": out.stat().st_size}))


if __name__ == "__main__":
    main()
