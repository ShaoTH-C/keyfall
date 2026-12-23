# PDF reader helper

A small local program that turns PDF, PNG and JPEG sheet music into MusicXML with
[copisteria](https://github.com/kobimusic/copisteria) and serves it on `http://127.0.0.1:47831`. Nothing leaves the
machine. The request and answer types are in `src/web/omr/api.ts`.

## Setup, once

```
tools\omr\setup-helper.cmd            (double-click, or run from a console)
tools\omr\setup-helper.cmd -Cpu       CPU build of torch even with an NVIDIA GPU
```

This builds a Python 3.12 of its own in `tools/omr/.venv`, with conda when it finds one, else from an installed Python
3.12. It installs `requirements.txt` and torch 2.14.1 (the CUDA 12.6 build when `nvidia-smi` answers), then downloads
copisteria and its three weight files at the versions pinned in `pins.json` and checks each sha256.

The CUDA environment takes 4.51 GB, the CPU one 0.92 GB, the models 0.12 GB. Run the setup again to repair it or to
switch between GPU and CPU. `tools/omr/.work` holds the downloads and can be deleted afterwards.

## Start

Double-click `start-helper.cmd` in the project folder and keep its window open. The models load with the first file, in
10 to 21 s. Reading needs up to 2.0 GB of memory.

Options, after `start-helper.cmd` or `python -I tools/omr/helper.py`:

- `--port N`, default 47831
- `--allow-origin https://example.github.io` to serve a page from a public origin, repeatable
- `--batch manifest.json --out DIR` reads a list of files without the server, `--no-check` skips the second reading
- `--fake` answers with canned pages and needs no torch

```json
{ "cases": [ { "id": "bach-invention-01", "file": "tests/media/omr/bach-invention-01.pdf", "pages": "1-2", "check": true } ] }
```

`tests/omr` is skipped unless `KEYFALL_OMR_PYTHON` is the full path to `tools/omr/.venv/python.exe`.
`KEYFALL_OMR_REAL=1` adds the real engine.

## HTTP API

| Request | Answer |
|---|---|
| `GET /health` | `HealthInfo` |
| `POST /jobs?pages=a-b&check=1` | body: the file itself, `Content-Type` `application/pdf`, `image/png` or `image/jpeg`. 202 `JobCreated` |
| `GET /jobs/<id>` | `JobStatus` |
| `GET /jobs/<id>/result` | `JobResult` once `state` is `done`, else 409 |
| `DELETE /jobs/<id>` | 202 `JobStatus`. Cancels a queued or running job, forgets a finished one |

- `pages` is `3` or `2-5`, counted from 1, and every page without it. `check=1` adds a second reading with the small
  detector and takes about as long again.
- One job at a time, a second POST gets 409. A cancelled job stops after 0.25 to 6.4 s.
- A page without music is skipped with a warning. The job fails only when no page has music.
- At most 100 MB per file, 60 pages per job and 60 MP per image.
- Errors come back as `{ error }` with 400, 403, 404, 409, 411, 413, 415 or 422.
- `Host` must be `127.0.0.1` or `localhost`. An `Origin` has to be local or given with `--allow-origin`.

## Measured

Seconds per page on a laptop (i7-14650HX, RTX 4060 8 GB), median and range, first page left out:

| | main reading | with the check reading |
|---|---|---|
| GPU | 5.5 (3.7-8.3) | 11.7 (8.2-15.3) |
| CPU | 23.9 (22.1-33.2) | 31.1 (28.2-42.9) |

| File | F1 of the printed notes |
|---|---|
| Bach, Invention 1, 2 vector pages | 0.999 |
| Burgmüller Op. 100 No. 2, Peters scan | 0.993 |
| the same piece, Mutopia's PDF | 0.991 |
| simulated photo, JPEG | 1.000 |

## Troubleshooting

- `port 47831 is taken by another program`: start with `--port` and another number.
- `... is missing or damaged`: run the setup again.
- `no usable GPU` or `the GPU failed`: the CPU takes over, about 5 times slower. Running the setup again repairs a
  broken CUDA install.

## Licences

copisteria (code and weights) by KobiMusic is Apache-2.0, its `NOTICE` is kept in `tools/omr/models/NOTICE`. pypdfium2
and PDFium are BSD-3-Clause and Apache-2.0, torch and torchvision BSD-3-Clause. The setup installs them, keyfall
bundles none.
