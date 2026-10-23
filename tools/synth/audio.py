# FluidR3 piano samples from public/vendor/soundfont, CC BY 3.0
import argparse
import hashlib
import json
import os
import subprocess
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
SAMPLES = ROOT / "public" / "vendor" / "soundfont" / "FluidR3_GM" / "acoustic_grand_piano-mp3"
NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
SR = 44100
RELEASE = 0.15
PEAK = 0.9
RECIPE = 1  # bump when the sound changes
EXT = {"fluid": ".flac", "hall": ".m4a"}
BITEXACT = ["-map_metadata", "-1", "-fflags", "+bitexact", "-flags:a", "+bitexact"]


def ffmpeg():
    return os.environ.get("KEYFALL_FFMPEG", "ffmpeg")


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


_samples = {}


def sample(pitch):
    if pitch not in _samples:
        f = SAMPLES / f"{NAMES[pitch % 12]}{pitch // 12 - 1}.mp3"
        p = subprocess.run([ffmpeg(), "-v", "error", "-nostdin", "-i", str(f), "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                           capture_output=True, check=True)
        _samples[pitch] = np.frombuffer(p.stdout, np.float32)
    return _samples[pitch]


def dry(notes, seconds):
    out = np.zeros(int(round(seconds * SR)), np.float32)
    for n in notes:
        s = sample(n["pitch"])
        st = int(round(n["onset"] * SR))
        hold = max(0.02, n["offset"] - n["onset"])
        length = min(len(s), int((hold + RELEASE) * SR))
        env = np.ones(length, np.float32)
        r0 = int(hold * SR)
        if r0 < length:
            env[r0:] = np.linspace(1, 0, length - r0, dtype=np.float32)
        e = min(len(out), st + length)
        if e > st:
            out[st:e] += (s[:length] * env * np.float32((n.get("velocity", 80) / 127.0) ** 2))[: e - st]
    return out


def hall(x, seed, rt60=1.8, wet=0.35, predelay=0.01):
    rng = np.random.default_rng(seed)
    n = int(rt60 * SR)
    t = np.arange(n) / SR
    ir = rng.standard_normal(n) * np.exp(-6.91 * t / rt60)
    ir[: int(predelay * SR)] = 0
    ir /= np.sqrt((ir ** 2).sum())
    size = 1 << int(np.ceil(np.log2(len(x) + n - 1)))
    y = np.fft.irfft(np.fft.rfft(x.astype(np.float64), size) * np.fft.rfft(ir, size), size)[: len(x)]
    gain = np.sqrt((x.astype(np.float64) ** 2).mean()) / max(1e-12, np.sqrt((y ** 2).mean()))
    return (x + wet * gain * y).astype(np.float32)


def normalize(x):
    peak = float(np.abs(x).max())
    return x * np.float32(PEAK / peak) if peak > 0 else x


def encode(x, path, variant):
    if variant == "fluid":
        pcm = np.clip(np.round(x * 32767), -32768, 32767).astype("<i2").tobytes()
        args = ["-f", "s16le", "-ar", str(SR), "-ac", "1", "-i", "-", "-c:a", "flac"]
    else:
        pcm = x.astype("<f4").tobytes()
        args = ["-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "-", "-c:a", "aac", "-b:a", "128k"]
    subprocess.run([ffmpeg(), "-v", "error", "-y"] + args + BITEXACT + [str(path)], input=pcm, check=True)


def mux(video, audio, out):
    subprocess.run([ffmpeg(), "-v", "error", "-nostdin", "-y", "-i", str(video), "-i", str(audio), "-map", "0:v:0", "-map", "1:a:0",
                    "-c", "copy", "-movflags", "+faststart", "-fflags", "+bitexact", str(out)], check=True)


def case_seconds(truth):
    st = truth.get("style", {})
    if truth.get("frames") and st.get("fps"):
        return truth["frames"] / st["fps"]
    return max((n["offset"] for n in truth["notes"]), default=0.0) + st.get("tail", 2.0)


def render_case(truth_path, variants, seed=7, mux_variant=None, force=False):
    name = truth_path.name[: -len(".truth.json")]
    d = truth_path.parent
    side = d / f"{name}.audio.json"
    old = json.loads(side.read_text(encoding="utf-8")) if side.exists() else {}
    truth_hash = sha256(truth_path)
    stale = old.get("recipe") != RECIPE or old.get("truth") != truth_hash or old.get("seed") != seed
    files = {} if stale else dict(old.get("files", {}))
    truth = json.loads(truth_path.read_text(encoding="utf-8"))
    seconds = case_seconds(truth)
    done = {}
    mix = None
    for v in variants:
        out = d / f"{name}.audio-{v}{EXT[v]}"
        rec = files.get(v)
        if not force and rec and out.exists() and sha256(out) == rec["sha256"]:
            done[v] = "kept"
            continue
        if mix is None:
            mix = dry(truth["notes"], seconds)
        encode(normalize(hall(mix, seed) if v == "hall" else mix), out, v)
        files[v] = {"file": out.name, "sha256": sha256(out)}
        done[v] = "rendered"
    record = {"recipe": RECIPE, "truth": truth_hash, "seed": seed, "sampleRate": SR, "seconds": round(seconds, 6), "files": files}
    av = old.get("av")
    if mux_variant or av:
        video = d / f"{name}.mp4"
        out = d / f"{name}.av.mp4"
        variant = mux_variant or av["variant"]
        a = files.get(variant)
        video_hash = sha256(video)
        current = bool(av and a and av["variant"] == variant and av["audio"] == a["sha256"] and av.get("video") == video_hash
                       and out.exists() and sha256(out) == av["sha256"])
        if mux_variant and (force or not current):
            mux(video, d / a["file"], out)
            av = {"file": out.name, "variant": variant, "audio": a["sha256"], "video": video_hash, "sha256": sha256(out)}
            done["av"] = "muxed"
        elif current:
            done["av"] = "kept"
        else:
            out.unlink(missing_ok=True)
            av = None
            done["av"] = "dropped"
    if av:
        record["av"] = av
    side.write_text(json.dumps(record, indent=1) + "\n", encoding="utf-8")
    return record, done


def truth_files(paths, only):
    out = []
    for p in map(Path, paths):
        if p.is_dir():
            man = p / "corpus.json"
            names = [c["name"] for c in json.loads(man.read_text(encoding="utf-8"))] if man.exists() else \
                sorted(f.name[: -len(".truth.json")] for f in p.glob("*.truth.json"))
            out += [p / f"{n}.truth.json" for n in names]
        else:
            out.append(p)
    return [t for t in out if not only or t.name[: -len(".truth.json")] in only]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--variants", default="fluid,hall")
    ap.add_argument("--only")
    ap.add_argument("--mux", help="variant whose sound goes into <case>.av.mp4")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--force", action="store_true")
    a = ap.parse_args()
    variants = [v for v in a.variants.split(",") if v]
    if a.mux and a.mux not in variants:
        variants.append(a.mux)
    bad = [v for v in variants if v not in EXT]
    if bad:
        raise SystemExit(f"unknown variants {', '.join(bad)}; known: {', '.join(EXT)}")
    only = set(a.only.split(",")) if a.only else None
    for t in truth_files(a.paths, only):
        rec, done = render_case(t, variants, a.seed, a.mux, a.force)
        print(f"{t.name[: -len('.truth.json')]}: {rec['seconds']:.2f} s, " + ", ".join(f"{k} {v}" for k, v in done.items()), flush=True)


if __name__ == "__main__":
    main()
