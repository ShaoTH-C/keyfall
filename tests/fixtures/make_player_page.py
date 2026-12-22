# needs ffmpeg on PATH
import subprocess
import sys
import tempfile
from pathlib import Path

import cv2
import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "tools" / "synth"))
import example  # noqa: E402
import render  # noqa: E402

VIDEO = (1, 110, 835, 470)  # x, y, w, h in the page


def main():
    notes = [n for n in example.read(example.RIGHT, "R") + example.read(example.LEFT, "L") if n["onset"] < 4]
    style = {**render.DEFAULT_STYLE, "fps": 4, "keyboard_frac": 0.2234, "bg_brightness": 0.4, "watermark": "", "overlay_icon": [0.86, 0.6, 0.09, 0.13],
             "rh_color": [70, 150, 245], "lh_color": [245, 200, 66], "lead_in": 0.0}
    with tempfile.TemporaryDirectory() as tmp:
        clip, still = Path(tmp) / "v.mp4", Path(tmp) / "f.png"
        render.render(notes, clip, style)
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-ss", "1.75", "-i", str(clip), "-frames:v", "1", str(still)], check=True)
        frame = cv2.imdecode(np.fromfile(str(still), np.uint8), cv2.IMREAD_COLOR)
    x, y, w, h = VIDEO
    page = np.full((633, 855, 3), 255, np.uint8)
    cv2.rectangle(page, (0, 0), (855, 44), (244, 242, 241), -1)
    cv2.circle(page, (30, 22), 11, (190, 188, 186), -1)
    cv2.rectangle(page, (300, 10), (560, 34), (226, 224, 222), -1)
    cv2.rectangle(page, (10, 60), (420, 78), (60, 56, 52), -1)
    cv2.rectangle(page, (10, 88), (230, 98), (176, 172, 168), -1)
    page[y:y + h, x:x + w] = cv2.resize(frame, (w, h), interpolation=cv2.INTER_AREA)
    for i in range(5):
        cv2.rectangle(page, (10 + 90 * i, 596), (70 + 90 * i, 612), (206, 203, 200), -1)
    cv2.imencode(".png", page)[1].tofile(str(HERE / "player-page.png"))


if __name__ == "__main__":
    main()
