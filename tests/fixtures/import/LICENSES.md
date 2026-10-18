# tests/fixtures/import: origin

All files were written for keyfall's import tests on 2026-10-17. No third-party score or recording
is included; the music is invented test material (scales, arpeggios and cadences). The layout
mimics the MusicXML that MuseScore 4 exports (header, `print`, `default-x`, voice 5 on staff 2), but
no file was exported by MuseScore.

| File | Origin |
|---|---|
| `pickup-ties.musicxml` | hand-written |
| `voices-chords.musicxml` | hand-written |
| `parts.musicxml` | hand-written |
| `merged-repeats.musicxml` | hand-written |
| `repeats-jumps.musicxml` | hand-written |
| `two-endings.musicxml` | hand-written |
| `double-repeat.musicxml` | hand-written |
| `parts.timewise.musicxml` | generated from `parts.musicxml` (partwise -> timewise regrouping, same content) |
| `pickup-ties.mxl` | generated: `pickup-ties.musicxml` zipped with fflate as `score/pickup-ties.xml` plus `META-INF/container.xml` |

Licence: same as the repository (MIT).
