# tools/eval: how accuracy is measured

Results are in `docs/eval/latest.md` and `docs/eval/latest.json`. Every run also writes `docs/eval/details.md`
(git-ignored) with the calibration, missed notes and errors of each video.

```bash
node tools/eval/notation.ts     # notes -> score round trip on composed pieces, no video needed
python tools/synth/make_corpus.py tests/media/corpus --set v1      # render the test videos first (git-ignored)
python tools/synth/make_corpus.py tests/media/corpus-v2 --set v2
python tools/synth/make_corpus.py tests/media/corpus-v3 --set v3
node tools/eval/corpus.ts --corpus corpus,corpus-v2,corpus-v3      # video -> notes -> score against the truth
node tools/eval/corpus.ts --corpus corpus,corpus-v2,corpus-v3 --learned   # the path the page uses
node tools/eval/ladder.ts       # the same videos re-encoded at lower quality
node tools/eval/real.ts         # two uploads of one real video against each other
```

The Python scripts run on 3.11 with `pip install numpy mido opencv-python music21`.

`KEYFALL_FFMPEG` and `KEYFALL_PYTHON` point at ffmpeg and Python when they are not on the PATH. `real.ts` reads the pair
of videos named in `PAIRS` from `tests/media/real`.

Useful flags: `--only a,b` (cases or pieces), `--reuse-vision` (score cached notes again after a change to the notation
code), `--max-seconds N`, `--every 2` (feed every second frame), `--out dir`. Runs lower their own priority,
`--no-throttle` turns that off.

## What the numbers mean

- Note F1: a detected note counts when its pitch is right and it starts within 50 ms of the true note. Matching follows
  mir_eval, and the counts agree with mir_eval 0.8.2 (`mir_eval_check.py`).
- Repeated notes: notes that start at most 60 ms after the same key was released. Reported as recall.
- Hand: share of the matched notes that go to the correct hand.
- Score rows compare bar, position in the bar, duration, staff and spelling with the composed piece. A piece is all right
  when time signature, key and tempo (within 2 %) are.
- For the two uploads, F1 is the agreement between the two readings of one performance.
- Pieces E and U are composed with a drifting tempo, U between 85 and 99 bpm.

`audio.ts` and `audio-labels.ts` run a sound transcription model (Transkun, `npm run vendor` downloads it) against the
same videos. `--engine py` runs the reference decoder instead and needs `KEYFALL_TRANSKUN_PYTHON`, a Python with numpy and
onnxruntime.
