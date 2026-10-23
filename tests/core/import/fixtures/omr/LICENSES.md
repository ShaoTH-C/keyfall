# tests/core/import/fixtures/omr: origin

Optical readings (OMR) of printed pages for the importer's OMR mode (`omr.test.ts`), from the PDF-import spike
(2026-10-17) and the survey of 2026-10-22. The engines' MusicXML is unchanged except in one place: Audiveris writes the
absolute path of the PDF it read into `<source>` and `<miscellaneous-field name="source-file">`, and only the file name
is kept there (the importer reads neither). Plain MusicXML was zipped with fflate into `.mxl` (`mimetype`,
`META-INF/container.xml`, `score.musicxml`) to keep the files small; the Audiveris archives keep their own entries.

| File | What | Page | Licence of the page |
|---|---|---|---|
| `xk-photo.audiveris.mxl` | Audiveris 5.11.0 output | keyfall's test piece xK (compose.py), engraved by Verovio, photo-degraded | MIT (this repository) |
| `xk.truth.mxl` | the score the page was engraved from | same | MIT |
| `burg-raster300.audiveris.mxl`, `burg-photo.audiveris.mxl` | Audiveris 5.11.0 output | Burgmüller Op. 100 No. 2, Mutopia 25EF-02 A4 PDF (typeset by Bas Wassink), rendered at 300 dpi and photo-degraded | public domain (Mutopia) |
| `burg-peters.audiveris.mxl` | Audiveris 5.11.0 output | the same piece, Peters edition (ed. Ruthardt), IMSLP #57500 page 5, a scan | public domain (IMSLP) |
| `burg.truth.mxl` | Mutopia 25EF-02 MIDI through keyfall's engraver, with the repeat signs and endings of the page | Mutopia 25EF-02 | public domain |
| `peters-p5.copisteria-28m.mxl`, `peters-p5.copisteria-2m.mxl` | copisteria 1.3.4 (commit fbc5ab6) with the 28m and the 2m detector, CPU | IMSLP #57500 page 5 at 300 dpi | public domain |
| `demo.copisteria-28m.mxl`, `demo.copisteria-2m.mxl` | the same two detectors on two pages, joined the way the helper joins pages: part 1 of page 2 appended, measures renumbered, a new-page print where page 2 starts | keyfall's demo piece (compose.py), engraved by Verovio, 300 dpi | MIT |

The survey also read Bach's Invention 1 from its Mutopia PDF; that engraving is CC BY-SA 3.0, so its readings are
not kept here.
