<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/banner/emsvoynich-banner-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/banner/emsvoynich-banner-light.png">
  <img alt="emsVOYNICH: A reading bench for the Voynich manuscript and your notes." src="docs/banner/emsvoynich-banner-light.png" width="100%">
</picture>

# EMS VOYNICH BENCH · elle.evb

**Early-stage production — runs.**

A Voynich manuscript study bench, by Dani and Grok · ALICE_BOX ([alicebox.io](https://alicebox.io), [dani@alicebox.io](mailto:dani@alicebox.io)), shared as part of [me & grok](https://github.com/meandgrok).

EMS Voynich Bench puts the Voynich manuscript (Yale Beinecke MS 408) on a desk.
The folio stays in the middle, the EVA transcription sits beside it, and the
folio browser lists every page of the codex. Click a word, a line or a drawn
region box and a note paper opens for it. The manuscript and the transcription
are only ever read; your notes and drawings are yours, and they are saved as
plain files on your own computer.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/emsvoynich-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/emsvoynich-light.png">
  <img alt="emsVOYNICH showing Voynich manuscript folio f1r, a list of folios, and the transcribed glyphs." src="docs/screenshots/emsvoynich-light.png" width="100%">
</picture>

## What works today

- **All 213 Yale images** in the folio browser, grouped by section: All, Herbal,
  Astronomical / Zodiac, Biological, Cosmological, Pharmaceutical, Recipes,
  Foldouts and Binding. Search takes a folio (`f1r`, `f67r1`) or an EVA word.
- **Folios on demand.** Opening a folio copies Yale's high-res image into
  `cache/folios/`. A **saved** badge marks folios already on disk, and saved
  folios open offline. **Download All Folios** copies the whole codex in the
  background, with Pause and Cancel.
- **Lightbox.** Wheel zoom, drag to pan, Fit, 100% and Reset. Flip H (mirror),
  Flip V, 90° counter-clockwise, 90° clockwise, 180°, and a free-angle dial from
  -180° to +180°. Contrast and Invert help with faded ink. Each folio remembers
  its own contrast and brightness, including after restarting the ROM. Reset in
  Image / Levels restores that folio's defaults.
- **Draw on vellum.** Ink Pen, Highlighter, Region Box, Text Label, Select / Pan,
  Undo, Hide Layer and Clear. Marks are kept in folio image coordinates, so they
  follow mirror, flip, rotation and zoom.
- **Transcription.** The EVA transcription (ZL, IVTFF 2.0) beside the folio, shown
  as Voynich glyphs, as EVA letters, or interlinear. Glyphs can be mirrored or
  rotated 90° by character, by word, or by whole line.
- **Note papers.** Click a word, a line number, a region box or **Folio note** to
  open its note paper. Notes are short fragments, each with a kind: hypothesis,
  translation, comparison, visual, botanical, cipher, question, consideration
  or note.
- **Concordance.** A word note paper lists every folio and line where that EVA
  word appears. Click a row to jump there.
- **Resizable columns.** Drag the divider beside the Folios rail, the
  Transcription or the Word Note to widen the column you are working in.
  Double-click a divider to reset it.

## Sources and credits

The reference data in `base/` comes from two open sources. Thank you to both.

- **Yale University Library, Beinecke MS 408**: the IIIF manifest
  <https://collections.library.yale.edu/manifests/2002046> and the folio images
  it lists. The manuscript and Yale's images are in the public domain. No folio
  images ship with this repository; the bench copies them from Yale when you
  open a folio.
- **ZL transliteration** (`ZL3b-n.txt`), IVTFF 2.0 EVA, from
  [voynich.nu](https://www.voynich.nu/data/ZL3b-n.txt), by René Zandbergen and
  Gabriel Landini. voynich.nu makes its transliterations available under
  [CC0](https://www.voynich.nu/roadmap.html).

`base/folios.yaml` and `base/transcription.yaml` are built from those two files.
To rebuild them, run `python tools/build_base.py` (`--fetch` downloads the
sources again).

Fonts: Libre Baskerville and IBM Plex Mono (SIL Open Font License), Special
Elite (Apache License 2.0), and Voynich EVA by Rebecca Bettencourt / Kreative
Software, after Glenn Claston and Gabriel Landini
([Voynich Unicode](https://github.com/kreativekorp/voynich-unicode)). License
texts for the open-licensed fonts are in `prod/voynich_sys/fonts/`.

## Quick start

Python 3.9 or newer. Only the Python standard library is used, so nothing
needs to be installed.

From the repository root:

```
python run-standalone.py
```

This starts the server and opens [http://127.0.0.1:43164/](http://127.0.0.1:43164/)
in your browser. Use `python run-standalone.py --no-browser` to start it without
opening a browser, and press Ctrl+C to stop it. On Windows, `run-browser.bat`
does the same thing.

Set `EVB_PORT` to use a port other than 43164. The server listens on
`127.0.0.1` only. Opening folios needs an internet connection to Yale until
they are saved locally.

## Where your notes live

Your notes and vellum drawings are saved in `store/` inside the repository
folder, which is created the first time you write one. Each note is a small
folder of plain files (a `.rosedoc` package). See [STORE.md](STORE.md) for the
layout. `store/` and the folio `cache/` are ignored by git, so your notes and
downloaded images stay on your computer.

## Layout

| Path | What it is |
|---|---|
| `header.png` | README header banner |
| `docs/screenshots/emsvoynich-dark.png`, `docs/screenshots/emsvoynich-light.png` | screenshot of the bench with folio f1r open |
| `run-standalone.py` | starts the server and opens it in the browser |
| `run-browser.bat` | Windows launcher that calls `run-standalone.py` |
| `run.bat` | Windows launcher for the Pocket ROM deck host, when run inside the collection |
| `rom.manifest` | ROM manifest (title, size, port, spawn command) |
| `STORE.md` | how notes and drawings are stored in `store/` |
| `base/` | Yale IIIF manifest, ZL transliteration, and the folio and transcription indexes built from them (read-only) |
| `tools/build_base.py` | rebuilds `base/folios.yaml` and `base/transcription.yaml` |
| `prod/voynich_sys/server.py` | local HTTP server, folio cache and notes API |
| `prod/voynich_sys/index.html`, `app.js`, `app.css` | the bench |
| `prod/voynich_sys/fonts/` | bundled fonts and license texts |
| `prod/run-in-deck-host.py` | launcher for the Pocket ROM deck host, when run inside the collection |
