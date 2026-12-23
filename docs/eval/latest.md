# Accuracy

Measured on 2026-12-23 with [tools/eval](../../tools/eval/README.md). Every value is in [latest.json](latest.json). Columns in % give the share of notes that are right.

## Notes read from video

21 videos rendered by tools/synth, where every note is known. A note counts when its pitch is right and it starts within 50 ms. v1 has common player styles, v2 styles modelled on real uploads, v3 artwork behind translucent bars. Start errors are the median, and the 95th percentile after the slash.

| Set | Videos | Notes | F1 | Lowest F1 | Start error, ms | Hand % | Repeated notes |
|---|---|---|---|---|---|---|---|
| v1 | 10 | 2196 | 0.999 | 0.991 | 0.4 to 4.7 | 99.8 | 336 of 340 |
| v2 | 7 | 1550 | 0.988 | 0.915 | 0.3 to 6.1 | 99.9 | 175 of 207 |
| v3 | 4 | 929 | 0.993 | 0.984 | 2.1 to 6.5 | 100.0 | 96 of 101 |

| Video | Size | fps | F1 | Precision | Recall | Start error, ms | Hand % | Repeated notes |
|---|---|---|---|---|---|---|---|---|
| bili-A | 1280x720 | 30 | 1.000 | 1.000 | 1.000 | 4.7 / 7.4 | 100.0 | 22 of 22 |
| bili-E | 1280x720 | 30 | 1.000 | 1.000 | 1.000 | 4.4 / 6.8 | 100.0 | 17 of 17 |
| synthesia-B | 1280x720 | 60 | 0.994 | 1.000 | 0.987 | 0.5 / 1.5 | 98.7 | 41 of 43 |
| synthesia-C | 1280x720 | 60 | 1.000 | 1.000 | 1.000 | 0.4 / 1.4 | 100.0 | 19 of 19 |
| mono-nolit-F | 1280x720 | 30 | 1.000 | 1.000 | 1.000 | 2.5 / 3.6 | one colour | 127 of 127 |
| lowres-D | 854x480 | 30 | 0.991 | 0.994 | 0.988 | 4.1 / 6.2 | 98.8 | 17 of 19 |
| danmaku-G | 1280x720 | 30 | 1.000 | 1.000 | 1.000 | 3.8 / 6.6 | 100.0 | 9 of 9 |
| overlay-A | 1280x720 | 30 | 1.000 | 1.000 | 1.000 | 4.4 / 6.6 | 100.0 | 22 of 22 |
| keys61-H | 1280x720 | 30 | 0.997 | 0.994 | 1.000 | 4.5 / 8.2 | 100.0 | 43 of 43 |
| rainbow-C | 1280x720 | 60 | 1.000 | 1.000 | 1.000 | 4.6 / 6.3 | one colour | 19 of 19 |
| real-P | 1280x720 | 30 | 1.000 | 1.000 | 1.000 | 5.2 / 6.9 | 100.0 | 18 of 18 |
| real-Q | 1280x720 | 30 | 0.997 | 1.000 | 0.994 | 2.8 / 5.6 | 99.4 | 43 of 44 |
| real-S | 1280x720 | 30 | 0.915 | 0.975 | 0.863 | 2.1 / 5.8 | 100.0 | 43 of 74 |
| measured-synthesia-R | 1280x720 | 60 | 1.000 | 1.000 | 1.000 | 0.3 / 1.0 | 100.0 | 16 of 16 |
| measured-synthesia-T | 1280x720 | 60 | 1.000 | 1.000 | 1.000 | 0.3 / 0.9 | 100.0 | 22 of 22 |
| real-lowres-U | 854x480 | 30 | 1.000 | 1.000 | 1.000 | 6.1 / 8.1 | 100.0 | 15 of 15 |
| real-danmaku-P | 1280x720 | 30 | 1.000 | 1.000 | 1.000 | 5.3 / 7.2 | 100.0 | 18 of 18 |
| art-V | 1920x1080 | 30 | 0.998 | 0.996 | 1.000 | 2.1 / 3.7 | 100.0 | 15 of 15 |
| art60-W | 1280x720 | 60 | 0.994 | 0.988 | 1.000 | 4.4 / 8.1 | 100.0 | 22 of 22 |
| art-mono-X | 1920x1080 | 30 | 1.000 | 1.000 | 1.000 | 3.3 / 4.9 | one colour | 14 of 14 |
| art-heavy-Y | 1920x1080 | 30 | 0.984 | 0.989 | 0.978 | 6.5 / 9.4 | 100.0 | 45 of 50 |

## Score written from those notes

Where a value differs from the composed one, that one is in brackets.

| Video | Tempo | Time | Key | Bar and beat % | Length % | Staff % | Spelling % |
|---|---|---|---|---|---|---|---|
| bili-A | 96 | 4/4 | C major | 100.0 | 100.0 | 100.0 | 98.9 |
| bili-E | 104 (108) | 4/4 | A minor | 100.0 | 100.0 | 100.0 | 100.0 |
| synthesia-B | 120 | 3/4 | F major | 100.0 | 98.7 | 98.7 | 100.0 |
| synthesia-C | 72 | 4/4 | G major | 100.0 | 100.0 | 100.0 | 99.6 |
| mono-nolit-F | 84 | 4/4 | Eb major | 100.0 | 100.0 | 100.0 | 99.3 |
| lowres-D | 99 | 6/8 | D major | 100.0 | 99.4 | 98.8 | 100.0 |
| danmaku-G | 132 | 2/4 | E major | 100.0 | 100.0 | 100.0 | 100.0 |
| overlay-A | 96 | 4/4 | C major | 100.0 | 100.0 | 100.0 | 98.9 |
| keys61-H | 100 | 4/4 | Bb major | 100.0 | 100.0 | 100.0 | 100.0 |
| rainbow-C | 72 | 4/4 | G major | 100.0 | 100.0 | 100.0 | 99.6 |
| real-P | 80 | 4/4 | F# major | 100.0 | 100.0 | 100.0 | 100.0 |
| real-Q | 138 | 3/4 | Eb major | 100.0 | 99.4 | 99.4 | 100.0 |
| real-S | 66 | 4/4 | A major | 100.0 | 89.7 | 100.0 | 99.5 |
| measured-synthesia-R | 150 | 4/4 | D minor | 100.0 | 100.0 | 100.0 | 98.8 |
| measured-synthesia-T | 108 | 6/8 | G major | 100.0 | 100.0 | 100.0 | 100.0 |
| real-lowres-U | 87 (85 to 99) | 4/4 | Ab major | 95.7 | 95.7 | 100.0 | 99.6 |
| real-danmaku-P | 80 | 4/4 | F# major | 100.0 | 100.0 | 100.0 | 100.0 |
| art-V | 88 | 4/4 | F# major | 100.0 | 100.0 | 100.0 | 100.0 |
| art60-W | 126 | 4/4 | E minor | 100.0 | 100.0 | 100.0 | 99.6 |
| art-mono-X | 100 | 3/4 | Bb major | 100.0 | 100.0 | 100.0 | 100.0 |
| art-heavy-Y | 76 | 4/4 | Db major | 100.0 | 98.2 | 100.0 | 99.6 |

## Score written from known notes

The notes of 26 composed pieces, as they are and with the errors a video adds.

| Notes | Tempo, time and key right | Bar and beat % | Length % | Staff % | Spelling % |
|---|---|---|---|---|---|
| exact | 24 of 26 | 99.8 | 99.8 | 100.0 | 99.7 |
| on the frames of a 60 fps video | 24 of 26 | 99.8 | 99.9 | 100.0 | 99.7 |
| on the frames of a 30 fps video | 24 of 26 | 99.8 | 99.7 | 100.0 | 99.7 |
| 30 fps, 8 ms of random shift | 24 of 26 | 98.7 | 99.1 | 100.0 | 99.7 |
| 30 fps, 3 % of the notes missing | 24 of 26 | 96.4 | 96.4 | 97.0 | 96.6 |
| 30 fps, half of the repeated notes joined | 24 of 26 | 91.8 | 85.7 | 92.5 | 92.2 |
| 30 fps, 5 % in the wrong hand | 24 of 26 | 99.8 | 99.7 | 99.8 | 99.7 |
| 30 fps, no hands | 24 of 26 | 99.6 | 99.5 | 99.5 | 99.6 |
| 30 fps, 8 ms of shift, 2 % missing, 30 % of the repeats joined, 3 % in the wrong hand | 24 of 26 | 93.7 | 90.1 | 93.9 | 93.7 |

<details>
<summary>Every piece, exact notes</summary>

| Piece | Tempo | Time | Key | Bar and beat % | Length % | Staff % | Spelling % |
|---|---|---|---|---|---|---|---|
| A | 96 | 4/4 | C major | 100.0 | 100.0 | 100.0 | 98.9 |
| B | 120 | 3/4 | F major | 100.0 | 100.0 | 100.0 | 100.0 |
| C | 72 | 4/4 | G major | 100.0 | 100.0 | 100.0 | 99.6 |
| D | 99 | 6/8 | D major | 100.0 | 100.0 | 100.0 | 100.0 |
| E | 104 (108) | 4/4 | A minor | 100.0 | 100.0 | 100.0 | 100.0 |
| F | 84 | 4/4 | Eb major | 100.0 | 100.0 | 100.0 | 99.3 |
| G | 132 | 2/4 | E major | 100.0 | 100.0 | 100.0 | 100.0 |
| H | 100 | 4/4 | Bb major | 100.0 | 100.0 | 100.0 | 100.0 |
| P | 80 | 4/4 | F# major | 100.0 | 100.0 | 100.0 | 100.0 |
| Q | 138 | 3/4 | Eb major | 100.0 | 100.0 | 100.0 | 100.0 |
| R | 150 | 4/4 | D minor | 100.0 | 100.0 | 100.0 | 98.8 |
| S | 66 | 4/4 | A major | 100.0 | 100.0 | 100.0 | 99.6 |
| T | 108 | 6/8 | G major | 100.0 | 100.0 | 100.0 | 100.0 |
| U | 88 (85 to 99) | 4/4 | Ab major | 95.7 | 95.7 | 100.0 | 99.6 |
| V | 88 | 4/4 | F# major | 100.0 | 100.0 | 100.0 | 100.0 |
| W | 126 | 4/4 | E minor | 100.0 | 100.0 | 100.0 | 99.6 |
| X | 100 | 3/4 | Bb major | 100.0 | 100.0 | 100.0 | 100.0 |
| xI | 80 | 4/4 | F# major | 100.0 | 100.0 | 100.0 | 100.0 |
| xJ | 75 | 12/8 | Bb major | 100.0 | 100.0 | 100.0 | 99.1 |
| xK | 132 | 3/4 | D minor | 100.0 | 100.0 | 100.0 | 100.0 |
| xL | 88 | 4/4 | Ab major | 100.0 | 100.0 | 100.0 | 99.2 |
| xM | 90 | 9/8 | E minor | 100.0 | 100.0 | 100.0 | 99.5 |
| xN | 66 | 2/4 | Db major | 100.0 | 100.0 | 100.0 | 100.0 |
| xO | 100 | 4/4 | C minor | 99.6 | 98.7 | 100.0 | 100.0 |
| xP | 120 | 6/8 | G major | 100.0 | 100.0 | 100.0 | 100.0 |
| Y | 76 | 4/4 | Db major | 100.0 | 100.0 | 100.0 | 99.6 |

</details>

## One song, two uploads

The same 5.6-minute performance read from two uploads. F1 between the two readings is 0.988, and 99.9 % of the common notes are in the same hand.

| Upload | Notes | Tempo | Time | Key |
|---|---|---|---|---|
| 1920x1080, 30 fps | 2950 | 80 | 4/4 | F# major |
| 1920x1080, 60 fps | 2963 | 80 | 4/4 | F# major |

## Files

257 of 257 MusicXML files are valid against the MusicXML 4.0 schema. Verovio loads 257 of 257 without a warning.
