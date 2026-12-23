# tools/ml

Trains the two small models the page loads from `public/vendor/keyfall-ml/`: `roll-seg-v1.onnx` finds the notes in the
roll image (`src/core/vision/ml`), `hands-v1.onnx` guesses the hand of each note (`src/core/notation/pitch/ml/hands.ts`).

Python 3.11 with torch 2.14.1+cu126, numpy 2.4, onnx 1.23, onnxruntime 1.31 and onnxscript. Run it with `-s` and `PYTHONNOUSERSITE=1` so packages in the user site directory stay out.
Run everything from the repo root. Scratch data goes to `_scratch/` (gitignored).

```powershell
$env:PYTHONNOUSERSITE = "1"
$py = "python"
```

## Roll segmenter

Trained on synthetic roll images. The second run fine-tunes the first with faint seams between notes added, and the
shipped weights are the average of both.

```powershell
& $py -s tools/ml/synth_roll.py _scratch/vision-ml/data3 --pieces 1200 --seed 3 --workers 4 --png 3
& $py -s tools/ml/synth_roll.py _scratch/vision-ml/data4s --pieces 400 --seed 4 --workers 4 --preset seams
& $py -s tools/ml/train.py _scratch/vision-ml/data3 _scratch/vision-ml/ckpt-v3 --steps 14000 --val 120 --width 16,32,64 --pos-weight 5
& $py -s tools/ml/train.py "_scratch/vision-ml/data3,_scratch/vision-ml/data4s" _scratch/vision-ml/ckpt-v4 --steps 5000 --val 120 --every 1000 --pos-weight 5 --init _scratch/vision-ml/ckpt-v3/best.pt --lr 6e-4 --warm 100 --mix 1,1
& $py -s tools/ml/soup.py _scratch/vision-ml/ckpt-v5/best.pt _scratch/vision-ml/ckpt-v3/best.pt _scratch/vision-ml/ckpt-v4/best.pt --alpha 0.5
& $py -s tools/ml/export.py _scratch/vision-ml/ckpt-v5/best.pt public/vendor/keyfall-ml/roll-seg-v1.onnx
& $py -s tools/ml/make_fixture.py _scratch/vision-ml/ckpt-v5/best.pt tests/core/vision/ml/fixtures/parity.bin
```

Create `_scratch/vision-ml/ckpt-v5` before `soup.py`. The 1200 pieces take 6-8 min with 4 workers, training needs less
than 1 GB of VRAM.

To score it, dump the roll image of each test video and compare the notes with the truth:

```powershell
$env:KEYFALL_FFMPEG = "ffmpeg"
node tools/eval/dump-roll.ts tests/media/corpus/bili-A.mp4 _scratch/vision-ml/dumps/corpus/bili-A.bin
node tools/ml/eval.ts --model public/vendor/keyfall-ml/roll-seg-v1.onnx --dumps _scratch/vision-ml/dumps/corpus
```

## Hand split

Trained on 15,760 scores from [PDMX](https://zenodo.org/records/15571083) v9 (scores public domain and CC0, the
compilation CC BY 4.0), with the staff as the hand label. ASAP (CC BY-NC-SA 4.0) and 54 Mutopia pieces (public domain
and CC BY-SA) are for evaluation only, and scores that overlap with them are left out of the training set.

`PDMX.csv` and `mxl.tar.gz` go into `_scratch/hand-split-ml/data/pdmx/` first (225 MB + 1.9 GB).

```powershell
$d = "_scratch/hand-split-ml/data"
& $py -s tools/ml/hands/prep.py asap --root _scratch/marks-eval/asap/asap-dataset-master --out $d/asap.npz
& $py -s tools/ml/hands/prep.py hands --root tests/media/hands --out $d/hands.npz --perf $d/hands-perf.npz
& $py -s tools/ml/hands/prep.py corpus --root tests/media/corpus --out $d/corpus.npz --perf $d/corpus-perf.npz
& $py -s tools/ml/hands/prep.py pdmx --csv $d/pdmx/PDMX.csv --tar $d/pdmx/mxl.tar.gz --mxl-dir $d/pdmx/mxl --out $d/pdmx.npz --max 45000 --exclude $d/asap.npz --workers 8
& $py -s tools/ml/hands/exclude.py $d/pdmx.npz $d/pdmx-train.npz --csv $d/pdmx/PDMX.csv --like $d/hands.npz,$d/asap.npz
& $py -s tools/ml/hands/train.py $d/pdmx-train.npz _scratch/hand-split-ml/runs/r3 --steps 30000 --every 2000
& $py -s tools/ml/hands/eval.py --ckpt _scratch/hand-split-ml/runs/r3/best.pt --sets _scratch/hand-split-ml/runs/r3/val.npz,$d/asap.npz,$d/hands.npz,$d/corpus.npz
& $py -s tools/ml/hands/export.py _scratch/hand-split-ml/runs/r3/best.pt public/vendor/keyfall-ml/hands-v1.onnx --fp16
& $py -s tools/ml/hands/make_fixture.py _scratch/hand-split-ml/runs/r3/best.pt tests/media/corpus/piece-C.json tests/core/notation/pitch/ml/fixtures/hands-parity.json --fp16
```

Note accuracy, with a running median as the baseline and the rules in `staff.ts`:

| Set | baseline | model | rules | rules + model |
|---|---|---|---|---|
| held-out PDMX composers (272 pieces) | 0.8403 | 0.9695 | 0.9516 | 0.9696 |
| ASAP (230) | 0.8471 | 0.9409 | 0.9224 | 0.9416 |
| Mutopia (54) | 0.8620 | 0.9693 | 0.9542 | 0.9697 |
| composed corpus (8) | 0.9432 | 0.9982 | 0.9958 | 0.9964 |

3,000 notes take 84 ms on one thread.

Rerun the `make_fixture.py` line whenever a model changes.
