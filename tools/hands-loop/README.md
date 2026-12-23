# hands loop

Real pieces with known hands, rendered as one-colour waterfall videos, pushed through the keyfall pipeline
(decode, AnalysisSession, prepareScore with no hand labels) and scored staff vs hand.

Inputs are Mutopia MIDIs (one track per staff), listed in `pieces.json`. Download them to
`_scratch/hands-loop/data/mutopia/<id>.mid` (and the `.ly` to `_scratch/hands-loop/data/mutopia-ly/` for the
licence line):

```
curl -L -o _scratch/hands-loop/data/mutopia/<id>.mid https://www.mutopiaproject.org/ftp/<path>/<id>.mid
```

Every step runs through `run.ps1`, at low priority on the upper cores. `KEYFALL_ENV` points at the conda env that
has python, ffmpeg and the synth packages, without it they come from PATH.

```
$env:KEYFALL_ENV = '<path of the conda env>'
powershell -NoProfile -File tools/hands-loop/run.ps1 -Step prepare
powershell -NoProfile -File tools/hands-loop/run.ps1 -Step render -ScriptArgs "--variants main"
powershell -NoProfile -File tools/hands-loop/run.ps1 -Step render -ScriptArgs "--variants hz60 --hz60 bach-invention-01,bwv787"
powershell -NoProfile -File tools/hands-loop/run.ps1 -Step pipeline
```

To end a render run after the current video, create the file `_scratch/hands-loop/stop`.

- `prepare.ts` turns the MIDIs into `tests/media/hands/<id>.notes.json` and a `pieces.json` with the note classes of
  each piece (`classes.ts`).
- `render_all.py` renders every piece with `tools/synth/render.py`. `main` is the artwork-mono style at 1080p30, `hz60`
  the same at 60 fps, `nolit` mono-nolit scaled to 1080p. Existing videos are skipped, so a stopped run resumes.
- `pipeline.ts` writes the scores to `_scratch/hands-loop/results/<video>.<finish>.json`, finish being classical or
  learned, and the tables to `summary.md` next to them. `--no-video` runs only the MIDI paths, `--fresh` ignores the
  vision cache, `--ml-prior <onnx>` adds the learned hand model.
- `vision-report.ts` sorts misses and false positives into causes, with example frames, in
  `_scratch/hands-loop/results/vision-report.md`.

`tests/media/` is gitignored, the set is about 0.5 GB for 54 pieces.
