# EMS-VOYNICH-BENCH store (elle.evb)

The bench keeps two kinds of data, and they are kept apart on purpose.

## base/: read-only reference core
`manifest-2002046.json` (Yale IIIF v3 manifest), `ZL3b-n.txt` (ZL transliteration), `folios.yaml` (213 canvases: label, section, foldout, EVA pages, image URLs) and `transcription.yaml` (EVA pages, lines and word tokens). The bench only reads these.

## cache/: local copies of Yale images
`cache/folios/<folio>.jpg` high-res, `cache/thumbs/<folio>.jpg` thumbnails. Written when a folio is opened or by Download All Folios. Safe to delete; gitignored.

## store/: your authored material
Notes are rosedoc packages, the same shape as EMS-TECH-BENCH:

```
store/
  word/<eva-word>.rosedoc        notes on an EVA word, across the codex   ^EVB-W.DAIIN
  line/<page>-l<n>.rosedoc       notes on one transcription line         ^EVB-F1R.L4
  folio/<folio>.rosedoc          notes on a whole folio image            ^EVB-F1R
  region/<folio>-<box>.rosedoc   notes on a drawn region box             ^EVB-F1R.R<box>
  vellum/<folio>.yaml            drawings, highlights, boxes, labels on that folio
  paper-settings.json            remembered contrast and brightness, by folio id
```

Each `.rosedoc` holds `rosedoc.yaml` (identity: crate, title, created, kind, cite, plus an `evb:` block), `file.md` (fragments as `### kind` headings), `meta.yaml`, `cu-tags.yaml`, `cabinet.notes`.

`store/vellum/<folio>.yaml` lists items in folio image pixel coordinates: `ink` and `highlight` (points, color, width), `box` (x, y, w, h, label), `label` (x, y, text).

Each folio remembers its own contrast and brightness. Missing entries use 100% for both.
Reset in Image / Levels saves the defaults for the current folio only.

Writes are atomic (temp file + rename) under one lock. `store/` is gitignored.
