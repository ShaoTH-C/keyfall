# roll-seg-v1.onnx

Learned roll segmenter for keyfall (`src/core/vision/ml`): turns the session's roll image (time bins x keys)
into per-bin maps of note occupancy, onset and offset, which `mask-notes.ts` decodes into notes.

| | |
|---|---|
| Licence | MIT (same as keyfall); trained only on keyfall's own synthetic data |
| Format | ONNX opset 17, float32, input `x` (1, 13, T, K), output `y` (1, 3, T/2, K) logits; T % 8 == 0, K % 4 == 0, both dynamic |
| Input | 13 channels on 10 ms bins: lane OKLab minus the key's median (3), key ROI OKLab minus its median (3), observed, key valid, raw lane L - 0.5 / 3a / 3b, black key, lane occluded (`src/core/vision/ml/features.ts`) |
| Output | occupancy, onset, offset per 20 ms bin and key (apply a sigmoid) |
| Network | 2D U-Net, 3 levels (16/32/64 channels), strides (2,1), (2,2), (2,2), 3 dilated 3x3 convs (2, 4, 8 in time) at the bottom, bilinear upsampling |
| Size | 163,251 parameters, 656,263 bytes |
| Weights | average of two runs: 14k steps on 1080 synthetic pieces, and that run fine-tuned 5k steps with 400 extra "faint seam" pieces |
| Training data | `tools/ml/synth_roll.py`: random two-hand pieces from `tools/synth/compose.py` (seeds outside the eval corpora), simulated straight into roll images with a style randomiser (artwork backgrounds, translucent rounded bars, whitening, glow, hit bands, glowing keys, danmaku, overlays, spill masking, dropped frames, 1/60 s image bins) |
| Metrics (onset F1, mir_eval-exact, with the decoder in `mask-notes.ts`) | held-out synthetic 0.924; corpus v1 0.998 (classical 0.999); corpus v2 0.988 (classical 0.983); corpus v3 0.967 (classical 0.815) |
| Speed | 5-minute roll, 88 keys: 2.3-2.7 s end to end in Node wasm, 1 thread |

Rebuild: `tools/ml/README.md`.
