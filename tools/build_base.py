#!/usr/bin/env python3
"""EMS Voynich Bench - build the read-only source data in base/.

Reads the cached Yale Beinecke MS 408 IIIF v3 manifest (base/manifest-2002046.json)
and the ZL transliteration in IVTFF 2.0 / EVA (base/ZL3b-n.txt) and writes:
  base/folios.yaml         one entry per IIIF canvas (213): label, section, foldout, EVA pages, image URLs
  base/transcription.yaml  folio -> line -> EVA word tokens (read-only reference)

  python tools/build_base.py            rebuild from the cached files
  python tools/build_base.py --fetch    re-download both sources first, then rebuild
"""
from __future__ import annotations

import json
import re
import sys
import urllib.request
from pathlib import Path

ROM = Path(__file__).resolve().parents[1]
BASE = ROM / "base"
MANIFEST = BASE / "manifest-2002046.json"
ZL = BASE / "ZL3b-n.txt"
MANIFEST_URL = "https://collections.library.yale.edu/manifests/2002046"
ZL_URL = "https://www.voynich.nu/data/ZL3b-n.txt"
UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) EMS-Voynich-Bench/1.0"

# IVTFF $I illustration code -> section
I_SECTION = {"H": "herbal", "A": "astro", "Z": "astro", "B": "bio", "C": "cosmo", "P": "pharma", "S": "recipes"}


def fetch(url: str, dest: Path) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=60) as r:
        dest.write_bytes(r.read())


def q(v) -> str:
    return json.dumps("" if v is None else str(v), ensure_ascii=False)


# ------------------------------------------------------------------ ZL / EVA
LIGATURE = re.compile(r"\{([^{}]*)\}")
ALT = re.compile(r"\[([^\[\]:]*)(?::([^\[\]]*))?\]")
COMMENT = re.compile(r"<![^>]*>")


def clean_word(raw: str) -> str:
    w = COMMENT.sub("", raw)
    w = LIGATURE.sub(lambda m: re.sub(r"@\d+;", "?", m.group(1)), w)
    w = ALT.sub(lambda m: m.group(1), w)
    w = re.sub(r"@\d+;", "?", w)
    w = w.replace("<%>", "").replace("<$>", "")
    return w.strip()


def split_words(text: str) -> list[tuple[str, str]]:
    """Return [(word, sep_after)] where sep_after is '.', ',' or '' ."""
    t = COMMENT.sub("", text)
    t = t.replace("<%>", "").replace("<$>", "").replace("<~>", " ")
    t = t.replace("<->", " . ")
    parts = re.split(r"([.,\s]+)", t)
    out: list[tuple[str, str]] = []
    for i in range(0, len(parts), 2):
        raw = parts[i]
        sep = parts[i + 1] if i + 1 < len(parts) else ""
        w = clean_word(raw)
        if not w:
            continue
        out.append((w, "," if "," in sep else "."))
    if out:
        out[-1] = (out[-1][0], "")
    return out


LOCUS_KIND = {"P": "paragraph", "L": "label", "C": "circle", "R": "radial", "S": "star label"}


def parse_zl(path: Path) -> tuple[dict, list[str]]:
    pages: dict[str, dict] = {}
    order: list[str] = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if not line or line.startswith("#"):
            continue
        m = re.match(r"^<([^>]+)>\s*(.*)$", line)
        if not m:
            continue
        loc, text = m.group(1), m.group(2)
        if "," not in loc:
            vars_ = dict(re.findall(r"\$(\w)=([^\s>]+)", text))
            pages[loc] = {"vars": vars_, "lines": []}
            order.append(loc)
            continue
        left, rest = loc.split(",", 1)
        page, _, lineno = left.rpartition(".")
        if not page:
            page, lineno = left, ""
        if page not in pages:
            pages[page] = {"vars": {}, "lines": []}
            order.append(page)
        num = lineno
        kind = LOCUS_KIND.get(rest[1:2].upper(), "text")
        clock = ""
        cm = re.match(r"\s*<!([^>]*)>", text)
        if cm and re.match(r"^(\d\d:\d\d|[NSEW]|star|gap)$", cm.group(1).strip()):
            clock = cm.group(1).strip()
        pages[page]["lines"].append({
            "n": num, "locus": rest, "kind": kind, "clock": clock,
            "raw": text.strip(), "words": split_words(text),
        })
    return pages, order


# ------------------------------------------------------------------ Yale IIIF
def canvas_pages(label: str, zl_pages: list[str]) -> list[str]:
    if label.startswith("["):
        return []
    if label.startswith("85v and 86r"):
        return ["fRos"] if "fRos" in zl_pages else []
    hits: list[str] = []
    for n, s in re.findall(r"(\d+)([rv])", label):
        for p in zl_pages:
            if re.fullmatch("f" + n + s + r"\d*", p) and p not in hits:
                hits.append(p)
    return hits


def slug_for(label: str, seen: dict) -> str:
    if label.startswith("["):
        s = re.sub(r"[^a-z0-9]+", "-", label.strip("[]").lower()).strip("-")
    else:
        s = "f" + re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-")
    if s in seen:
        seen[s] += 1
        s = s + "-" + str(seen[s])
    else:
        seen[s] = 1
    return s


def section_for(pages: list[str], zl: dict, label: str) -> str:
    if label.startswith("["):
        return "binding"
    codes = [zl.get(p, {}).get("vars", {}).get("I") for p in pages]
    for c in codes:
        if c in I_SECTION:
            return I_SECTION[c]
    if "T" in codes:  # text-only pages: herbal quires, f76r, else recipes/stars
        m = re.match(r"f(\d+)", pages[0] if pages else "")
        n = int(m.group(1)) if m else 0
        if n <= 66:
            return "herbal"
        if n <= 84:
            return "bio"
        if n >= 103:
            return "recipes"
        return "cosmo"
    return "cosmo"


def is_foldout(label: str) -> bool:
    return ("foldout" in label) or ("part" in label) or (" and " in label)


def build() -> dict:
    zl, zl_order = parse_zl(ZL)
    man = json.loads(MANIFEST.read_text(encoding="utf-8"))
    seen: dict = {}
    folios = []
    for i, c in enumerate(man["items"]):
        label = c["label"]["none"][0]
        body = c["items"][0]["items"][0]["body"]
        img = body["id"]
        thumb = (c.get("thumbnail") or [{}])[0].get("id") or img.replace("/full/full/", "/full/!300,300/")
        pages = canvas_pages(label, zl_order)
        folios.append({
            "id": slug_for(label, seen),
            "n": i,
            "label": label,
            "section": section_for(pages, zl, label),
            "foldout": is_foldout(label),
            "pages": pages,
            "width": c.get("width"),
            "height": c.get("height"),
            "image": img,
            "thumb": thumb,
        })

    out = ["# EMS Voynich Bench - folio index, built from the Yale Beinecke MS 408 IIIF v3 manifest",
           "# by tools/build_base.py. Read-only source data; do not edit by hand.",
           "source: " + q(MANIFEST_URL),
           "canvases: " + str(len(folios)),
           "folios:"]
    for f in folios:
        out.append("  - id: " + q(f["id"]))
        for k in ("n", "label", "section", "width", "height"):
            out.append("    " + k + ": " + (str(f[k]) if isinstance(f[k], int) else q(f[k])))
        out.append("    foldout: " + ("true" if f["foldout"] else "false"))
        out.append("    pages: [" + ", ".join(q(p) for p in f["pages"]) + "]")
        out.append("    image: " + q(f["image"]))
        out.append("    thumb: " + q(f["thumb"]))
    (BASE / "folios.yaml").write_text("\n".join(out) + "\n", encoding="utf-8", newline="\n")

    tl = ["# EMS Voynich Bench - ZL transliteration (IVTFF 2.0, EVA) parsed to folio / line / word tokens",
          "# by tools/build_base.py. Read-only source data; do not edit by hand.",
          "# words: tokens separated by a space; a comma after a token marks an uncertain word space.",
          "source: " + q(ZL_URL),
          "alphabet: \"Eva-\"",
          "pages:"]
    nlines = nwords = 0
    vocab = set()
    for p in zl_order:
        pg = zl[p]
        v = pg["vars"]
        tl.append("  - page: " + q(p))
        tl.append("    vars: " + q(" ".join("$" + k + "=" + val for k, val in v.items())))
        tl.append("    lines:")
        for ln in pg["lines"]:
            nlines += 1
            nwords += len(ln["words"])
            vocab.update(w for w, _ in ln["words"])
            ws = "".join(w + ("," if s == "," else "") + " " for w, s in ln["words"]).strip()
            tl.append("      - n: " + q(ln["n"]))
            tl.append("        locus: " + q(ln["locus"]))
            tl.append("        kind: " + q(ln["kind"]))
            if ln["clock"]:
                tl.append("        at: " + q(ln["clock"]))
            tl.append("        words: " + q(ws))
            tl.append("        raw: " + q(ln["raw"]))
    (BASE / "transcription.yaml").write_text("\n".join(tl) + "\n", encoding="utf-8", newline="\n")
    mapped = {p for f in folios for p in f["pages"]}
    return {"canvases": len(folios), "eva_pages": len(zl_order), "lines": nlines, "words": nwords,
            "vocab": len(vocab), "unmapped_pages": sorted(set(zl_order) - mapped)}


if __name__ == "__main__":
    if "--fetch" in sys.argv:
        fetch(MANIFEST_URL, MANIFEST)
        fetch(ZL_URL, ZL)
    print(json.dumps(build(), indent=1))

