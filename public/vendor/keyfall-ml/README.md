# keyfall-ml

The two models the page loads, trained by `tools/ml`.

## roll-seg-v1.onnx

Finds the notes in the session's roll image (time bins x keys). `src/core/vision/ml` runs it and `mask-notes.ts` decodes
its maps of note occupancy, onset and offset into notes.

| | |
|---|---|
| Licence | MIT (same as keyfall); trained only on keyfall's own synthetic data |
| Format | ONNX opset 17, float32, input `x` (1, 13, T, K), output `y` (1, 3, T/2, K) logits; T % 8 == 0, K % 4 == 0, both dynamic |
| Input | 13 channels on 10 ms bins: lane OKLab minus the key's median (3), key ROI OKLab minus its median (3), observed, key valid, raw lane L - 0.5 / 3a / 3b, black key, lane occluded (`src/core/vision/ml/features.ts`) |
| Output | occupancy, onset, offset per 20 ms bin and key (apply a sigmoid) |
| Network | 2D U-Net, 3 levels (16/32/64 channels), strides (2,1), (2,2), (2,2), 3 dilated 3x3 convs (2, 4, 8 in time) at the bottom, bilinear upsampling |
| Size | 163,251 parameters, 656,263 bytes |
| Weights | average of two runs: 14k steps on 1080 synthetic pieces, and that run fine-tuned 5k steps with 400 extra "faint seam" pieces |
| Training data | `tools/ml/synth_roll.py`: random two-hand pieces from `tools/synth/compose.py` (seeds outside the test videos), simulated straight into roll images with a style randomiser (artwork backgrounds, translucent rounded bars, whitening, glow, hit bands, glowing keys, danmaku, overlays, spill masking, dropped frames, 1/60 s image bins) |
| Onset F1 of the model alone | 0.924 on held-out synthetic pieces; 0.998, 0.988 and 0.967 on the test videos v1, v2 and v3 |
| Speed | 5-minute roll, 88 keys: 2.3-2.7 s end to end in Node wasm, 1 thread |

## hands-v1.onnx

Gives every note the probability that the right hand plays it (`src/core/notation/pitch/ml/hands.ts`). The score uses it
for the notes whose hand neither a colour in the video nor the file gives.

| | |
|---|---|
| Format | ONNX opset 17, fp16 weights, inputs `pitch` int64 (1, N) and `feat` float32 (1, N, 24), output `logit` (1, N); N dynamic |
| Input | the notes sorted by start and pitch, with the features of `tools/ml/hands/features.py` |
| Output | logit of the right hand per note |
| Network | pitch embedding, a 1D convolution over 5 notes, 3 bidirectional GRU layers of 96 units |
| Size | 452,801 parameters, 913,721 bytes |
| Training data | 15,760 scores from PDMX v9 (public domain and CC0, the compilation CC BY 4.0), with the staff as the hand label |
| Accuracy of the model alone | 97.0 % of the notes on held-out PDMX composers, 94.1 % on ASAP |
