# keyfall architecture

Everything runs in the browser (Chrome or Edge) and nothing is uploaded.

```
tab or window capture ---+
local video file --------+--> analysis worker --> notes + loudness
(with the sound of either)                              |
                                                        v
MIDI / MusicXML file ---------------------------> notation engine (worker)
                                                    |            |
                                                    v            v
                                             Verovio worker   MIDI writer
                                             SVG pages, PDF   .mid (score + raw)
```

`src/core` is plain TypeScript without a DOM. The same code runs in the worker, in the tests and in `tools/eval`.

## Folders

```
src/core/contracts.ts   types shared between the folders, with their units
src/core/frame.ts       I420, NV12, RGBA and BGRA frames
src/core/vision         calibration, colours, scroll timeline, notes
src/core/vision/ml      learned roll segmenter (ONNX)
src/core/notation       notes to ScoreModel to MusicXML, a folder per stage
src/core/arrange        difficulty rating and simplification
src/core/import         MIDI, MusicXML and MXL files
src/core/midi           Standard MIDI File reader and writer
src/core/audio          transcription from sound (Transkun), run by tools/eval
src/web/capture         tab capture
src/web/decode          video files, mediabunny and WebCodecs
src/web/worker          analysis worker, messages are in src/web/protocol.ts
src/web/render          Verovio worker, PDF
src/web/player          waterfall and playback
src/web/ui              React page, English and Chinese
tools/synth             random pieces with known scores, rendered as falling-notes videos
tools/eval              accuracy on those videos
tools/ml                training of the segmenter and the hand model
tools/omr               local helper, PDF sheet music to MusicXML
tools/marks-eval        score marks against 235 ASAP editions
tools/hands-loop        54 Mutopia pieces rendered in one colour, tests the hand split
tools/grades            calibration of the difficulty score
```

## From video to notes

1. Calibrate on the median of several frames: black band, white band, key grid, pitch of each key, octave from the
   standard keyboard sizes.
2. Read the colour of every key and of its lane in each frame.
3. Get the scroll timeline by correlating the lanes. Pauses are removed.
4. Learn the rest colour of each key and the lit colours of the hands.
5. Join the lit keys and the waterfall (time-delay integration) into notes.
6. Assign hands by colour. With one colour the notation engine splits them by pitch.

Under 45 fps a key struck twice can look like one long bar. There a small U-Net, trained on synthetic rolls, splits the
notes of step 5 where it sees a second start.

Frames are read with `VideoFrame.copyTo(rect)`. For video files a software decoder is preferred: 772-1690 fps at 720p.
Hardware decoding reaches 58-87 fps because every rect copy is a GPU readback. The budget is under 4 ms per frame at
60 fps, and `VisionConfig.maxSeconds` caps the length.

## From notes to a score

`prepareScore` finds the beats, the metre and the pickup, quantises each beat and splits the staves. An imported file
keeps its own bars and hands.

`renderDraft` transposes, simplifies, adds chord symbols, voices, key, spelling, clefs, ottavas and marks, and engraves.
It writes MusicXML 4.0, a score MIDI with fermatas as tempo changes, and a raw MIDI with the source timing. The worker
caches the draft between the two, so a new level or an edited note is redrawn in about 0.3 s.

- Simplification follows fixed rules with caps per level: chord size, span, accompaniment rate.
- A small GRU helps to split hands that have no colour. On 230 ASAP pieces it raises the share of notes on the
  correct staff from 92.2 to 94.2 %.
- Dynamics from file velocities are absolute. From sound they are relative.

The piano samples are FluidR3_GM (CC BY 3.0), served with the app.
