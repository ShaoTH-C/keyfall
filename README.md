# keyfall

keyfall reads a falling-notes piano video and writes a two-staff score, MusicXML and MIDI in the browser.
It estimates when each falling bar will reach the keyboard. If the keys light up, it uses those flashes to check the timing.
All processing stays on your computer.

[Run locally](#run-locally) · [Accuracy report](docs/eval/latest.md) · [Model specifications](public/vendor/keyfall-ml/README.md) · [Architecture](ARCHITECTURE.md)

![The U-Net separates repeated strikes, the GRU helps split the hands, and the arranger reuses a cached score draft.](docs/transcription.svg)

The [analysis worker](src/web/worker/host.ts) caches the beat grid and staff assignments. Changing difficulty
or editing a note reuses that draft. Changing the metre rebuilds the grid from the timed notes, without reading
the video again.

## From pixels to note times

### Calibrating the keyboard

The [keyboard detector](src/core/vision/keyboard.ts) takes the median of several frames to suppress passing bars.
It estimates the white-key spacing, then tries the seven possible alignments of the black-key pattern.
The result gives each pitch two sampling regions, one on the key and one in the lane above it.
A cropped keyboard can leave the octave ambiguous even when the spacing is right.

### Projecting motion onto a piano roll

For a bar falling towards the keyboard, its predicted arrival time is `t_hit = t_frame + distance / speed`.
Suppose an edge moves at 300 pixels per second. At 1.00 s it sits 90 pixels above the keys. At 1.10 s it sits
60 pixels above them. Both observations predict a strike at **1.30 s**. The same edge contributes evidence across many frames.

The [speed estimator](src/core/vision/signal/speed.ts) fits lines to edge tracks, rejects poor fits and takes
a weighted median of the speeds moving in the dominant direction. If no clean tracks survive, the detector
falls back to frame matching. The [roll accumulator](src/core/vision/signal/roll.ts) projects each lane sample
into a bin indexed by key and time. The [note detector](src/core/vision/notes/index.ts) combines the resulting
intervals with key lights and clusters colours to find hand labels.

### Separating repeated strikes

At 30 fps, a release and a second strike can happen between frames. One long bar then looks plausible.
A small U-Net reads 13 channels of colour, visibility and keyboard geometry at 10 ms intervals.
It estimates note activity, starts and ends every 20 ms.

Below 45 effective fps, the [hybrid detector](src/core/vision/hybrid.ts) lets the model split an existing note
into shorter notes of the same pitch. Each part must span at least 1.5 frames. The detector rejects split scores
below 0.85. For a visible bar, scores in `[0.85, 0.92)` also need supporting evidence within two frames,
such as a gap between bars or a flicker on the key. At 45 fps and above it keeps the original boundaries.

**What a missed strike costs.** In a [controlled test](docs/eval/latest.md#score-written-from-known-notes)
on 26 composed pieces, rounding note times to 30 fps left 99.7% of durations correct. Giving each close repeat
a 50% chance of merging with the preceding note dropped that to 85.7%. This measures how the notation engine
responds to [simulated input errors](tools/eval/degrade.ts).

![Correct bar and beat positions and durations under five input conditions. At a 50% repeat merge rate, position accuracy fell to 91.8% and duration accuracy to 85.7%.](docs/repeat-errors.svg)

## From note times to notation

**Beat and metre.** [Autocorrelation](src/core/notation/rhythm/track.ts) finds likely pulse periods in the
onsets. A beat tracker refines the pulse against local timing. The engine tests metre and bar-line placements,
then uses [dynamic programming](src/core/notation/rhythm/quantize.ts) to pick subdivisions beat by beat.
The cost balances timing error against rhythmic complexity and switching between straight and tuplet grids.
A slightly late note can stay on a simple grid.

**Hands and voices.** For a chord, a [beam search](src/core/notation/pitch/staff.ts) tries several ways to
divide the pitches between the staves. It tracks hand span, movement, crossings and notes still held from
earlier chords. Where colour or file labels are missing, a bidirectional GRU supplies a right-hand probability
for each note. A [second search](src/core/notation/pitch/voices.ts) separates voices so that a held note can
continue under a moving line. Verovio engraves the resulting MusicXML.

The hand model learned from 15,760 PDMX scores using staff assignments as labels. On 230 ASAP pieces,
the rules alone matched 92.24% of note labels, the model alone 94.09%, and the combination 94.16%.
These [measurements](tools/ml/README.md#hand-split) describe agreement with the written staves.
A pianist can choose a different hand.

**Simplification.** The [arranger](src/core/arrange/rules.ts) limits chord size and reach by difficulty.
At Beginner level it can shift a left-hand attack onto a beat by up to an eighth note. It checks for new
collisions between hands and retries conflicting moves. Chord symbols come from the full texture before pruning.

| Version | First four bars |
|---|---|
| As written | <img src="docs/level-original.png" width="700" alt="Four bars in F sharp major with broken chords in the left hand"> |
| Beginner, moved to F major | <img src="docs/level-beginner.png" width="700" alt="The same bars in F major with half notes in the left hand"> |

## Evaluation

[The test renderer](tools/synth/make_corpus.py) generates videos from known notes. A detection counts when its pitch matches
and its onset is within 50 ms. F1 pools detections across each set. The last column counts repeats recovered
when a key is struck again within 60 ms of release.

| Rendered videos | Clips | Reference notes | Onset F1 | Lowest clip F1 | Repeats found |
|---|---:|---:|---:|---:|---:|
| Common players, including 480p and 61 keys | 10 | 2,196 | 0.999 | 0.991 | 336 / 340 |
| Styles modelled on real uploads | 7 | 1,550 | 0.988 | 0.915 | 175 / 207 |
| Translucent bars over artwork | 4 | 929 | 0.993 | 0.984 | 96 / 101 |

On the hardest rendered clip, `real-S`, keyfall recovered only 43 of 74 repeats.
[Examples of the visual styles](docs/styles.webp) show how varied the backgrounds and key lights are.

- **Notation in isolation.** Given exact note times, the engine got tempo (within 2%), time signature and key
  signature right together on 24 of 26 pieces. It placed 99.8% of notes on the correct beat in the correct bar.
- **Consistency on real video.** Two uploads of one 5.6-minute performance at 30 and 60 fps agreed at
  0.988 onset F1. Neither upload provides ground truth.

[Per-clip results](docs/eval/latest.md) · [Machine-readable results](docs/eval/latest.json) · [Reproduce the tests](tools/eval/README.md)

## Run locally

With Node.js 24, run these commands in the repository root.

```sh
npm ci
npm run dev
```

Open the local URL in desktop Chrome or Edge. Try **Example**, capture a playing tab, or drop an MP4, MOV,
MKV or WebM file. Use a straight-on view of 25 to 88 keys, preferably at 60 fps. MIDI and MusicXML files
skip video analysis. On Windows, `start.cmd` installs dependencies, builds and opens the app.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/reading-dark.webp">
  <img src="docs/reading.webp" width="900" alt="keyfall reads the example video and displays the resulting piano score">
</picture>

Use **Correct** to change tempo, bar lines, key, hands or octave without decoding the video again.
**Simplify** adjusts the difficulty and key. **Download** exports PDF, MusicXML 4.0 or MIDI with either
the written rhythm or the performance timing. [Score and playback view](docs/score.png)

Run `npm test` for the test suite and `npm run build` for type checking and a production build.
The browser workers and the evaluation tools share the same TypeScript engine in `src/core`.

## License

[MIT](LICENSE). The page ships with Verovio (LGPL-3.0-or-later), FluidR3 piano samples by Frank Wen
(CC BY 3.0) and onnxruntime-web (MIT). See **About** for the component list and license texts.
