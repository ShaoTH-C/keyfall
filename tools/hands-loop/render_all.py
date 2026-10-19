import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SYNTH = ROOT / "tools" / "synth"
OUT = ROOT / "tests" / "media" / "hands"
SCRATCH = ROOT / "_scratch" / "hands-loop"

VARIANTS = {
    "main": {"style": "artwork-mono", "set": {}},
    "hz60": {"style": "artwork-mono", "set": {"fps": 60}},
    "nolit": {"style": "mono-nolit", "set": {"width": 1920, "height": 1080, "speed": 390}},
}


def entry_from_truth(p, variant, spec, video, mp4, truth, dt):
    t = json.loads(truth.read_text(encoding="utf-8"))
    st = t["style"]
    return {
        "id": p["id"], "variant": variant, "video": video, "truth": truth.name, "notes": p["notes"],
        "style": spec["style"], "set": spec["set"], "width": st["width"], "height": st["height"], "fps": st["fps"],
        "speed": st["speed"], "litKeys": st["lit_keys"], "colorMode": st["color_mode"], "leadIn": st["lead_in"],
        "frames": t["frames"], "seconds": t["frames"] / st["fps"], "bytes": mp4.stat().st_size,
        "renderSeconds": None if dt is None else round(dt, 1), "notesCount": len(t["notes"]),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only")
    ap.add_argument("--variants", default="main")
    ap.add_argument("--hz60", default="", help="piece ids rendered at 60 fps too (variant hz60)")
    ap.add_argument("--nolit", default="", help="piece ids rendered in mono-nolit too")
    a = ap.parse_args()
    pieces = json.loads((OUT / "pieces.json").read_text(encoding="utf-8"))["pieces"]
    only = set(a.only.split(",")) if a.only else None
    subsets = {"main": None, "hz60": set(filter(None, a.hz60.split(","))) or None, "nolit": set(filter(None, a.nolit.split(","))) or None}
    manifest_path = OUT / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {"videos": []}
    done = {v["video"] for v in manifest["videos"]}
    pids = SCRATCH / "pids.txt"
    stop = SCRATCH / "stop"
    for variant in a.variants.split(","):
        spec = VARIANTS[variant]
        for p in pieces:
            pid = p["id"]
            if only and pid not in only:
                continue
            if stop.exists():
                print("stop file found, ending", flush=True)
                stop.unlink()
                return
            if subsets[variant] is not None and pid not in subsets[variant]:
                continue
            video = f"{pid}-{variant}.mp4"
            mp4 = OUT / video
            truth = mp4.with_suffix(".truth.json")
            if video in done and mp4.exists() and truth.exists():
                continue
            # render.py writes the truth last, so it marks a finished video
            if mp4.exists() and truth.exists() and truth.stat().st_mtime >= mp4.stat().st_mtime - 5:
                manifest["videos"] = [v for v in manifest["videos"] if v["video"] != video] + [entry_from_truth(p, variant, spec, video, mp4, truth, None)]
                manifest_path.write_text(json.dumps(manifest, indent=1), encoding="utf-8")
                done.add(video)
                print(f"{video}: already rendered, added to the manifest", flush=True)
                continue
            cmd = [sys.executable, "-I", str(SYNTH / "render.py"), str(OUT / p["notes"]), str(mp4), "--style", str(SYNTH / "styles" / f"{spec['style']}.json")]
            for k, v in spec["set"].items():
                cmd += ["--set", f"{k}={json.dumps(v)}"]
            t0 = time.time()
            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            with pids.open("a", encoding="utf-8") as f:
                f.write(f"{time.strftime('%Y-%m-%dT%H:%M:%S')} render {video} pid {proc.pid}\n")
            out, _ = proc.communicate()
            dt = time.time() - t0
            if proc.returncode != 0 or not truth.exists():
                print(f"FAILED {video} ({dt:.0f} s): {out.strip()}", flush=True)
                for f in (mp4, truth):
                    if f.exists():
                        f.unlink()
                continue
            entry = entry_from_truth(p, variant, spec, video, mp4, truth, dt)
            manifest["videos"] = [v for v in manifest["videos"] if v["video"] != video] + [entry]
            manifest_path.write_text(json.dumps(manifest, indent=1), encoding="utf-8")
            done.add(video)
            print(f"{video}: {entry['frames']} frames, {entry['notesCount']} notes, {entry['bytes'] / 1e6:.1f} MB, {dt:.0f} s ({entry['frames'] / dt:.1f} fps)", flush=True)
    total = sum(v["bytes"] for v in manifest["videos"])
    print(f"{len(manifest['videos'])} videos, {total / 1e9:.2f} GB", flush=True)


if __name__ == "__main__":
    main()
