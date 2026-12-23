# keyfall

Turns falling-notes piano videos into sheet music and MIDI, in the browser.

<p>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/reading-dark.webp">
  <img src="docs/reading.webp" width="900" alt="keyfall reads a video of the Minuet in G and plays the score it wrote">
</picture>
</p>

* [Live page](https://shaoth-c.github.io/keyfall/) with a 28-second example
* [Accuracy report](docs/eval/latest.md)
* [Architecture](ARCHITECTURE.md)

Give it a Synthesia-style video, playing in another tab or as a file. keyfall finds the keyboard in the picture, follows
the falling bars and the keys that light up, and writes a grand-staff score with key, time signature, tempo, hands and
chord symbols. You can fix it, make it easier, play it back and download it. The video stays on your computer.

## Getting started

1. Open the [live page](https://shaoth-c.github.io/keyfall/) in Chrome or Edge on a computer.
2. Press **Example**, choose the tab a video plays in, or drop a file on the page.
3. When the score comes up, save it under **Download** as PDF, MusicXML or MIDI.

Video files can be MP4, MOV, MKV or WebM. The picture has to show a flat keyboard from the front, with 25 to 88 keys. If
there is a 60 fps version, take that one.

MIDI and MusicXML files open too, for the score, the player and the easier versions.

### Running it yourself

With Node 24:

```
git clone https://github.com/ShaoTH-C/keyfall
cd keyfall
npm install
npm run dev
```

On Windows, `start.cmd` installs, builds and opens the page in one go.

## The score

![The score of the example with the falling-notes player open](docs/score.png)

* Two staves with separate voices, ties, triplets, pickup bars, clef changes and 8va lines
* Chord symbols, dynamics from pp to ff, hairpins, slurs, staccato, accents and arpeggios
* Playback on a sampled piano at 50 to 150 % speed, with or without the falling notes
* PDF in A4, MusicXML 4.0, and MIDI as written or with the timing of the video

In the **Correct** tab you can halve or double the tempo, swap the hands, and set time signature, bar lines, key, shortest
note and octave. The score is drawn again from the same notes.

The **Simplify** tab estimates the grade on the ABRSM scale and writes versions from Advanced down to Beginner. Octave
doublings, inner chord notes and busy accompaniment go, the melody stays. It also transposes. Click a note in the score to
take it out or put it back.

| Version | First four bars |
|---|---|
| As written | <img src="docs/level-original.png" width="700" alt="Four bars in F sharp major with broken chords in the left hand"> |
| Beginner, moved to F major | <img src="docs/level-beginner.png" width="700" alt="The same bars in F major with half notes in the left hand"> |

## How it works

1. A worker decodes the video and copies only the keys and the lanes above them out of each frame.
2. The edges of the black and white keys give the pitch of every column.
3. Comparing the lanes from one frame to the next gives the scroll speed, and with it the start and end of every bar.
4. Bars and lit keys are joined into notes, one hand per colour. Under 45 fps a small U-Net adds the gaps between
   repeated notes.
5. The notation engine finds the beats, the metre and the key, separates voices, and hands when the video has only one
   colour. It writes MusicXML, and [Verovio](https://www.verovio.org) engraves it.

`src/core` is TypeScript without a DOM, so the page, the tests and the accuracy scripts run the same code.

## Accuracy

`tools/synth` composes pieces and renders them as falling-notes videos in 16 styles, so every note is known. Four of them:

![Test videos: plain bars on black, one colour per pitch, glowing bars on a picture, translucent bars on artwork](docs/styles.webp)

A note counts when its pitch is right and it starts within 50 ms.

| Test videos | Number | F1 | Lowest F1 | Repeated notes found |
|---|---|---|---|---|
| Common player styles, 480p and 61 keys included | 10 | 0.999 | 0.991 | 99 % |
| Styles modelled on real uploads | 7 | 0.988 | 0.915 | 85 % |
| Artwork behind translucent bars | 4 | 0.993 | 0.984 | 95 % |

Given the notes of 26 composed pieces, the notation engine finds time signature, key and tempo in 24 of them and puts
99.8 % of the notes on the right beat of the right bar. Two uploads of the same 5.6-minute song, one at 30 fps and one at
60, agree with an F1 of 0.988.

## Development

```
npm test          # no videos needed
npm run build     # type check, then dist/
```

| Folder | |
|---|---|
| `src/core` | video to notes, notes to score, difficulty, file import |
| `src/web` | the page, its workers and the player |
| `tools/synth` | composes pieces and renders them as videos |
| `tools/eval` | measures the accuracy |
| `tools/ml` | trains the note model and the hand model |
| `tools/omr` | a local helper that turns PDF sheet music into MusicXML |

## License

[MIT](LICENSE). The page ships with Verovio (LGPL-3.0), the FluidR3 piano samples (CC BY 3.0) and onnxruntime-web (MIT).
All packages and their licenses are listed on the page under About.
